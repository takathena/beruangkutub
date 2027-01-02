// Background jobs ringan (60 detik): offline sweep, expiry sweep, command timeout, BMKG weather, smart alerts, webhook retries, bot Telegram.
package main

import (
	"context"
	"fmt"
	"log"
	"time"
)

func runJobs(s *AppState) {
	tick := func() {
		ctx := context.Background()
		_ = jobSweepOffline(ctx, s)
		_ = jobSweepExpiry(ctx, s)
		_ = jobSweepCommands(ctx, s)
		_, _ = webhookPoll(ctx, s)
		if _, err := pollAll(ctx, s); err != nil {
			log.Printf("[jobs] bot tick: %v", err)
		}
		now := time.Now().UTC()
		s.mu.Lock()
		needWeather := now.Sub(s.LastWeatherAt) >= 60*time.Minute
		if needWeather {
			s.LastWeatherAt = now
		}
		needClean := now.Sub(s.LastCleanAt) >= 24*time.Hour
		if needClean {
			s.LastCleanAt = now
		}
		s.LastJobTickMs = now.UnixMilli()
		s.mu.Unlock()
		if needWeather {
			n := refreshAllWeather(s)
			_ = jobSinkDailyWeather(ctx, s)
			if n > 0 {
				log.Printf("[jobs] cuaca BMKG refreshed untuk %d lokasi", n)
			}
		}
		if _, err := runSmartChecks(ctx, s); err != nil {
			log.Printf("[jobs] smart rules: %v", err)
		}
		if needClean {
			_ = jobCleanupTables(ctx, s)
			_ = jobComputeBatteryHealth(ctx, s)
		}
	}

	log.Printf("[jobs] background jobs started (60s tick)")
	go func() {
		tick()
		t := time.NewTicker(60 * time.Second)
		defer t.Stop()
		for range t.C {
			tick()
		}
	}()
}

func jobSweepOffline(ctx context.Context, s *AppState) error {
	cutoff := time.Now().UTC().Add(-15 * time.Minute)
	rows, err := s.Pool.Query(ctx,
		"SELECT id, name, owner_user_id FROM devices WHERE status = 'online' AND (last_seen_at IS NULL OR last_seen_at < $1)", cutoff)
	if err != nil {
		return err
	}
	type dev struct {
		id, name string
		owner    *string
	}
	var list []dev
	for rows.Next() {
		var d dev
		if rows.Scan(&d.id, &d.name, &d.owner) == nil {
			list = append(list, d)
		}
	}
	rows.Close()
	for _, d := range list {
		_, _ = s.Pool.Exec(ctx, "UPDATE devices SET status = 'offline' WHERE id = $1", d.id)
		if d.owner != nil {
			var ls *string
			ls, _ = queryStrPtr(ctx, s.Pool, "SELECT to_char(last_seen_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS\"Z\"') FROM devices WHERE id = $1", d.id)
			webhookEnqueue(ctx, s, *d.owner, whEvOffline, payloadDeviceOffline(d.id, d.name, ls))
		}
		cnt, _ := queryCount(ctx, s.Pool,
			"SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = 'device_offline' AND ts >= now() - interval '6 hours'", d.id)
		if cnt == 0 {
			deliv := notifyDeviceEvent(ctx, s, d.id, EVOffline, "tidak ada data > 15 menit").Delivered
			_, _ = s.Pool.Exec(ctx,
				"INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,'device_offline','critical',$3,$4)",
				genID(), d.id, "Gateway offline — tidak ada data lebih dari 15 menit.", deliv)
		}
	}
	return nil
}

func jobSweepExpiry(ctx context.Context, s *AppState) error {
	rows, err := s.Pool.Query(ctx,
		"SELECT id, name, owner_user_id FROM devices WHERE NOT is_disabled AND expires_at IS NOT NULL AND expires_at <= now() AND NOT EXISTS (SELECT 1 FROM alerts a WHERE a.device_id = devices.id AND a.type = 'device_expired' AND a.ts >= now() - interval '24 hours')")
	if err != nil {
		return err
	}
	type dev struct {
		id, name string
		owner    *string
	}
	var list []dev
	for rows.Next() {
		var d dev
		if rows.Scan(&d.id, &d.name, &d.owner) == nil {
			list = append(list, d)
		}
	}
	rows.Close()
	for _, d := range list {
		deliv := notifyDeviceEvent(ctx, s, d.id, EVSubExpired, "masa aktif berakhir").Delivered
		_, _ = s.Pool.Exec(ctx,
			"INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,'device_expired','warning',$3,$4)",
			genID(), d.id, fmt.Sprintf("Masa aktif perangkat %s sudah berakhir. Perpanjang di menu Admin.", d.name), deliv)
		if d.owner != nil {
			webhookEnqueue(ctx, s, *d.owner, whEvSubExpired, payloadDeviceExpired(d.id, d.name, "expired"))
		}
	}
	return nil
}

func jobSweepCommands(ctx context.Context, s *AppState) error {
	cutoff := time.Now().UTC().Add(-5 * time.Minute)
	rows, err := s.Pool.Query(ctx,
		"SELECT id, device_id, key FROM commands WHERE status IN ('pending','sent') AND created_at < $1", cutoff)
	if err != nil {
		return err
	}
	type cmd struct {
		id, devID string
		key       *string
	}
	var list []cmd
	for rows.Next() {
		var c cmd
		if rows.Scan(&c.id, &c.devID, &c.key) == nil {
			list = append(list, c)
		}
	}
	rows.Close()
	for _, c := range list {
		_, _ = s.Pool.Exec(ctx, "UPDATE commands SET status = 'expired', result_at = now(), result_detail = 'timeout > 5 menit' WHERE id = $1", c.id)
		if c.key != nil {
			_, _ = s.Pool.Exec(ctx, "UPDATE device_settings SET desired = (COALESCE(desired::jsonb,'{}'::jsonb) - $2)::text WHERE device_id = $1", c.devID, *c.key)
		}
	}
	return nil
}

func jobSinkDailyWeather(ctx context.Context, s *AppState) error {
	_, err := s.Pool.Exec(ctx,
		`UPDATE daily_energy de SET weather_condition = w.condition, cloud_pct = w.cloud_pct
		 FROM devices dv JOIN weather_days w ON w.loc_key = dv.loc_key
		 WHERE de.device_id = dv.id AND w.day = to_char(de.day, 'YYYY-MM-DD') AND de.day >= current_date - 2`)
	return err
}

func jobCleanupTables(ctx context.Context, s *AppState) error {
	_, _ = s.Pool.Exec(ctx, "DELETE FROM sessions WHERE expires_at < now()")
	_, _ = s.Pool.Exec(ctx, "DELETE FROM ingest_dedupe WHERE ts < now() - interval '7 days'")
	_, _ = s.Pool.Exec(ctx, "DELETE FROM webhook_deliveries WHERE created_at < now() - interval '30 days'")
	return nil
}

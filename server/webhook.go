// Webhook eksternal dengan HMAC-SHA256 & SSRF guard (untuk integrasi agent eksternal).
package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	whEvOffline    = "device_offline"
	whEvFault      = "fault"
	whEvSubExpired = "device_expired"
	whEvDailyGoal  = "daily_goal"
	whEvReading    = "reading"
)

func hmacSHA256Hex(key, data []byte) string {
	m := hmac.New(sha256.New, key)
	m.Write(data)
	return hex.EncodeToString(m.Sum(nil))
}

func isPrivateOrReservedIP(ip net.IP) bool {
	if ip == nil {
		return true
	}
	if ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() || ip.IsUnspecified() {
		return true
	}
	return false
}

func validateWebhookURL(raw string, allowPrivate bool) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("URL webhook harus diawali http:// atau https://")
	}
	if allowPrivate {
		return nil
	}
	host := u.Hostname()
	if strings.EqualFold(host, "localhost") {
		return fmt.Errorf("URL localhost tidak diizinkan")
	}
	if ip := net.ParseIP(host); ip != nil && isPrivateOrReservedIP(ip) {
		return fmt.Errorf("IP privat/lokal tidak diizinkan")
	}
	return nil
}

func payloadDeviceOffline(id, name string, lastSeen *string) Obj {
	return Obj{"event": whEvOffline, "deviceId": id, "deviceName": name, "lastSeenAt": lastSeen, "ts": iso(time.Now().UTC())}
}

func payloadDeviceFault(id, name string, fault int64) Obj {
	return Obj{"event": whEvFault, "deviceId": id, "deviceName": name, "fault": fault, "ts": iso(time.Now().UTC())}
}

func payloadDeviceExpired(id, name, reason string) Obj {
	return Obj{"event": whEvSubExpired, "deviceId": id, "deviceName": name, "reason": reason, "ts": iso(time.Now().UTC())}
}

func webhookEnqueue(ctx context.Context, s *AppState, userID, event string, payload Obj) {
	rows, err := s.Pool.Query(ctx,
		"SELECT id, events FROM webhook_endpoints WHERE user_id = $1 AND active = true", userID)
	if err != nil {
		return
	}
	defer rows.Close()
	type ep struct{ id, events string }
	var eps []ep
	for rows.Next() {
		var item ep
		if rows.Scan(&item.id, &item.events) == nil {
			eps = append(eps, item)
		}
	}
	rows.Close()
	js, _ := json.Marshal(payload)
	for _, e := range eps {
		evs := strings.Split(e.events, ",")
		match := false
		for _, v := range evs {
			v = strings.TrimSpace(v)
			if v == event || v == "*" || v == "all" {
				match = true
				break
			}
		}
		if !match {
			continue
		}
		_, _ = s.Pool.Exec(ctx,
			"INSERT INTO webhook_deliveries (id, endpoint_id, event, payload, status) VALUES ($1,$2,$3,$4,'pending')",
			genID(), e.id, event, string(js))
	}
}

func webhookPoll(ctx context.Context, s *AppState) (int64, error) {
	rows, err := s.Pool.Query(ctx,
		`SELECT d.id, d.event, d.payload, d.attempts, e.url, e.secret
		 FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
		 WHERE d.status = 'pending' AND d.next_attempt_at <= now() AND e.active = true
		 ORDER BY d.next_attempt_at ASC LIMIT 20`)
	if err != nil {
		return 0, err
	}
	type item struct {
		id, event, payload, url, secret string
		attempts                        int32
	}
	var list []item
	for rows.Next() {
		var it item
		if rows.Scan(&it.id, &it.event, &it.payload, &it.attempts, &it.url, &it.secret) == nil {
			list = append(list, it)
		}
	}
	rows.Close()

	var sent int64
	client := &http.Client{Timeout: 8 * time.Second}
	for _, it := range list {
		req, err := http.NewRequestWithContext(ctx, "POST", it.url, bytes.NewBufferString(it.payload))
		if err != nil {
			_, _ = s.Pool.Exec(ctx, "UPDATE webhook_deliveries SET status='failed', last_error=$2 WHERE id=$1", it.id, err.Error())
			continue
		}
		sig := hmacSHA256Hex([]byte(it.secret), []byte(it.payload))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("X-BeruangKutub-Event", it.event)
		req.Header.Set("X-BeruangKutub-Signature", "sha256="+sig)

		resp, err := client.Do(req)
		code := 0
		errMsg := ""
		if err != nil {
			errMsg = err.Error()
		} else {
			code = resp.StatusCode
			_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
			resp.Body.Close()
		}
		attempts := it.attempts + 1
		if err == nil && code >= 200 && code < 300 {
			_, _ = s.Pool.Exec(ctx,
				"UPDATE webhook_deliveries SET status='delivered', attempts=$2, last_code=$3, last_error=NULL WHERE id=$1",
				it.id, attempts, code)
			sent++
		} else if attempts >= 4 {
			if errMsg == "" {
				errMsg = fmt.Sprintf("HTTP %d", code)
			}
			_, _ = s.Pool.Exec(ctx,
				"UPDATE webhook_deliveries SET status='failed', attempts=$2, last_code=$3, last_error=$4 WHERE id=$1",
				it.id, attempts, code, errMsg)
		} else {
			waitMin := attempts * attempts * 2
			_, _ = s.Pool.Exec(ctx,
				"UPDATE webhook_deliveries SET attempts=$2, last_code=$3, last_error=$4, next_attempt_at = now() + ($5 || ' minutes')::interval WHERE id=$1",
				it.id, attempts, code, errMsg, fmt.Sprintf("%d", waitMin))
		}
	}
	if sent > 0 {
		log.Printf("[webhook] delivered=%d", sent)
	}
	return sent, nil
}

// POST /api/ingest — kompatibel 100% dengan firmware ESP32 PolarBear main.py.
package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type IngestOutcome struct {
	Status int
	Body   Obj
}

func ingOutcome(status int, body Obj) IngestOutcome {
	return IngestOutcome{Status: status, Body: body}
}

func ingVF64(b Obj, key string, def float64) float64 {
	if f, ok := jFloat(b, key); ok && !math.IsNaN(f) && !math.IsInf(f, 0) {
		return f
	}
	return def
}

func ingVArrI64(b Obj, key string) ([]int64, bool) {
	arr, ok := jGet(b, key).([]any)
	if !ok {
		return nil, false
	}
	out := make([]int64, len(arr))
	for i, x := range arr {
		f, ok := numFloat(x)
		if ok && !math.IsNaN(f) && !math.IsInf(f, 0) {
			out[i] = int64(f)
		}
	}
	return out, true
}

func extractRoomTemp(body Obj) *float64 {
	for _, k := range []string{
		"room_temp", "roomTemp", "room_temp_c", "roomTempC",
		"dht_temp", "dhtTemp", "dht22_temp", "dht22Temp",
		"ambient_temp", "ambientTemp", "suhu_ruangan", "suhuRuangan",
		"env_temp", "envTemp",
	} {
		if v, ok := jFloat(body, k); ok && !math.IsNaN(v) && !math.IsInf(v, 0) && v >= -40.0 && v <= 100.0 {
			out := jsRound(v*10.0) / 10.0
			return &out
		}
	}
	for _, okKey := range []string{"dht22", "dht"} {
		if sub := jObj(body, okKey); sub != nil {
			for _, k := range []string{"temp", "temp_c", "tempC", "temperature", "suhu"} {
				if v, ok := jFloat(sub, k); ok && !math.IsNaN(v) && !math.IsInf(v, 0) && v >= -40.0 && v <= 100.0 {
					out := jsRound(v*10.0) / 10.0
					return &out
				}
			}
		}
	}
	return nil
}

// ingestFreshSeenAt mentoleransi NTP clock skew +5 menit dan meng-clamp last_seen_at ke nowT.
func ingestFreshSeenAt(ts, nowT time.Time) (time.Time, bool) {
	if ts.Before(nowT.Add(-15*time.Minute)) || ts.After(nowT.Add(5*time.Minute)) {
		return time.Time{}, false
	}
	if ts.After(nowT) {
		return nowT, true
	}
	return ts, true
}

type ingAlertCfg struct {
	LowSoc    float64
	HighTemp  float64
	OverloadW *float64
}

func ingAlertCfgFromObj(m Obj) ingAlertCfg {
	cfg := ingAlertCfg{LowSoc: 20.0, HighTemp: 50.0}
	if f, ok := jFloat(m, "low_soc_pct"); ok {
		cfg.LowSoc = f
	}
	if f, ok := jFloat(m, "high_temp_c"); ok {
		cfg.HighTemp = f
	}
	if f, ok := jFloat(m, "overload_w"); ok {
		v := f
		cfg.OverloadW = &v
	}
	return cfg
}

func ingResolveAlertCfg(ctx context.Context, s *AppState, deviceAlertJSON *string) ingAlertCfg {
	if deviceAlertJSON != nil {
		if m := parseObjText(*deviceAlertJSON); m != nil && len(m) > 0 {
			return ingAlertCfgFromObj(m)
		}
	}
	var global *string
	_ = s.Pool.QueryRow(ctx, "SELECT value FROM app_settings WHERE key = 'alert_thresholds'").Scan(&global)
	var m Obj
	if global != nil {
		m = parseObjText(*global)
	}
	return ingAlertCfgFromObj(m)
}

func ingAlertRecent(ctx context.Context, s *AppState, deviceID, atype string, hours int64) bool {
	var n int64
	err := s.Pool.QueryRow(ctx,
		"SELECT COUNT(1) FROM alerts WHERE device_id = $1 AND type = $2 AND ts >= now() - ($3 || ' hours')::interval",
		deviceID, atype, strconv.FormatInt(hours, 10)).Scan(&n)
	return err == nil && n > 0
}

func ingRaiseAlert(ctx context.Context, s *AppState, deviceID, deviceName, atype, severity, message string, dedupHours int64, notifyEv *string) {
	if ingAlertRecent(ctx, s, deviceID, atype, dedupHours) {
		return
	}
	delivered := false
	if notifyEv != nil {
		delivered = notifyDeviceEvent(ctx, s, deviceID, *notifyEv, message).Delivered
	}
	_, _ = s.Pool.Exec(ctx,
		"INSERT INTO alerts (id, device_id, type, severity, message, delivered) VALUES ($1,$2,$3,$4,$5,$6)",
		genID(), deviceID, atype, severity, message, delivered)
	_ = deviceName
}

func ingestInner(s *AppState, ctx context.Context, token string, body Obj) IngestOutcome {
	if token == "" {
		return ingOutcome(401, Obj{"error": "missing_token"})
	}

	// Rate limit per token
	{
		now := nowMs()
		win := uint64(now / 60_000)
		s.mu.Lock()
		if s.ingestRL == nil {
			s.ingestRL = map[string]rlEntry{}
		}
		e := s.ingestRL[token]
		if e.Window != win {
			e = rlEntry{Count: 0, Window: win}
		}
		e.Count++
		s.ingestRL[token] = e
		s.mu.Unlock()
		if int(e.Count) > s.Cfg.IngestRatePerMin {
			return ingOutcome(429, Obj{"error": "rate_limited"})
		}
	}

	tokenHash := sha256Hex(token)
	var deviceID, deviceName, profileKey string
	var locKey, alertConfig, ownerID *string
	var isDisabled bool
	var expiresAt *time.Time
	err := s.Pool.QueryRow(ctx,
		`SELECT id, name, profile_key, loc_key, alert_config::text, owner_user_id, is_disabled, expires_at
		 FROM devices WHERE token_hash = $1`, tokenHash).
		Scan(&deviceID, &deviceName, &profileKey, &locKey, &alertConfig, &ownerID, &isDisabled, &expiresAt)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return ingOutcome(401, Obj{"error": "invalid_token"})
		}
		return ingOutcome(500, Obj{"error": "internal", "detail": err.Error()})
	}

	// Gate masa aktif perangkat (fleksibel tanpa tabel langganan)
	nowGate := time.Now().UTC()
	if isDisabled || (expiresAt != nil && !expiresAt.After(nowGate)) {
		return ingOutcome(402, Obj{
			"error":   "device_inactive",
			"message": "HTTP 402 — perangkat nonaktif atau masa aktif habis. Gateway memasuki mode buffer offline.",
		})
	}

	// Idempotensi payload_id
	payloadID := strings.TrimSpace(jStr(body, "payload_id"))
	if payloadID != "" {
		tag, err := s.Pool.Exec(ctx,
			"INSERT INTO ingest_dedupe (device_id, payload_id, ts) VALUES ($1,$2,now()) ON CONFLICT DO NOTHING",
			deviceID, payloadID)
		if err == nil && tag.RowsAffected() == 0 {
			return ingOutcome(200, Obj{
				"ok": true, "readingId": nil, "duplicate": true,
				"ts": iso(time.Now().UTC()), "bufferedMode": true, "commands": []any{},
			})
		}
	}

	// Decode register
	decoderJSON, writableJSON := "{}", "[]"
	if err := s.Pool.QueryRow(ctx,
		"SELECT decoder_json::text, writable_json::text FROM profiles WHERE key = $1", profileKey).
		Scan(&decoderJSON, &writableJSON); err != nil {
		decoderJSON, writableJSON = "{}", "[]"
	}

	intervalSec := clamp(ingVF64(body, "interval_sec", 300.0), 1.0, 3600.0)
	kw := intervalSec / 3600.0

	inputRaw, hasInput := ingVArrI64(body, "input_raw")
	holdingRaw, hasHolding := ingVArrI64(body, "holding_raw")
	var holdingForDecode []int64
	if hasHolding {
		holdingForDecode = holdingRaw
	}

	var r DerivedReading
	if hasInput {
		dec := parseDecoder(decoderJSON)
		decoded := decodeRegisters(dec, inputRaw, holdingForDecode)
		r = deriveReading(decoded.Fields)
		if hasHolding && len(holdingRaw) > len(inputRaw) &&
			r.PvW == 0 && r.LoadW == 0 && r.BattW == 0 && r.Soc == 0 && r.GridW == 0 {
			r2 := deriveReading(decodeRegisters(dec, holdingRaw, holdingForDecode).Fields)
			if r2.PvW != 0 || r2.LoadW != 0 || r2.BattW != 0 || r2.Soc != 0 || r2.GridW != 0 {
				r = r2
			}
		}
		if okv, isBool := jGet(body, "ok").(bool); isBool && !okv && r.Fault == 0 {
			r.Fault = 1
		}
	} else {
		faultF := math.Max(jsRound(ingVF64(body, "fault", 0.0)), 0)
		r = DerivedReading{
			PvW:   ingVF64(body, "pvW", 0.0),
			Pv1W:  ingVF64(body, "pv1W", 0.0),
			Pv2W:  ingVF64(body, "pv2W", 0.0),
			LoadW: ingVF64(body, "loadW", 0.0),
			BattW: ingVF64(body, "battW", 0.0),
			Soc:   clamp(ingVF64(body, "soc", 50.0), 0.0, 100.0),
			GridW: ingVF64(body, "gridW", 0.0),
			TempC: ingVF64(body, "tempC", 28.0),
			Fault: int64(faultF),
			BatV:  ingVF64(body, "batV", 0.0),
			GridV: ingVF64(body, "gridV", 0.0),
		}
	}

	// Waktu baca
	nowT := time.Now().UTC()
	nowMsI := nowT.UnixMilli()
	ts := nowT
	tsSource := "server"
	if dts, ok := jFloat(body, "device_ts"); ok {
		ms := dts
		if ms > 1e12 {
			ms /= 1000.0
		} else {
			ms *= 1000.0
		}
		devMs := int64(ms)
		if devMs >= nowMsI-24*3600*1000 && devMs <= nowMsI+24*3600*1000 {
			ts = time.UnixMilli(devMs).UTC()
			tsSource = "device"
		}
	}

	// Delta energi
	pvWh, loadWh := fin(r.PvW*kw), fin(r.LoadW*kw)
	battChargeWh, battDischargeWh, gridImportWh := 0.0, 0.0, 0.0
	if r.BattW < 0.0 {
		battChargeWh = fin(-r.BattW * kw)
	}
	if r.BattW > 0.0 {
		battDischargeWh = fin(r.BattW * kw)
	}
	if r.GridW > 0.0 {
		gridImportWh = fin(r.GridW * kw)
	}

	// Simpan reading
	roomTempC := extractRoomTemp(body)
	readingID := genID()
	var returnedID string
	err = s.Pool.QueryRow(ctx,
		"INSERT INTO readings "+
			"(id, device_id, ts, ts_source, pv_w, pv1_w, pv2_w, load_w, batt_w, soc, grid_w, grid_v, bat_v, temp_c, room_temp_c, fault, warning, "+
			"pv_wh, load_wh, batt_charge_wh, batt_discharge_wh, grid_import_wh) "+
			"VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) "+
			"ON CONFLICT (device_id, ts) DO NOTHING RETURNING id",
		readingID, deviceID, ts, tsSource,
		fin(r.PvW), fin(r.Pv1W), fin(r.Pv2W), fin(r.LoadW), fin(r.BattW), fin(r.Soc), fin(r.GridW),
		fin(r.GridV), fin(r.BatV), fin(r.TempC), ptrVal(roomTempC),
		int32(r.Fault), int32(r.Warning),
		pvWh, loadWh, battChargeWh, battDischargeWh, gridImportWh).Scan(&returnedID)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return ingOutcome(500, Obj{"error": "internal", "detail": err.Error()})
	}
	if errors.Is(err, pgx.ErrNoRows) {
		return ingOutcome(200, Obj{
			"ok": true, "readingId": nil, "duplicate": true,
			"ts": iso(ts), "intervalSec": intervalSec, "bufferedMode": true, "commands": []any{},
		})
	}

	// Update online status + last_seen_at (dengan toleransi clock skew +5m)
	if seenAt, ok := ingestFreshSeenAt(ts, nowT); ok {
		_, _ = s.Pool.Exec(ctx, "UPDATE devices SET status = 'online', last_seen_at = $2 WHERE id = $1", deviceID, seenAt)
	}

	// Agregasi harian atomik
	dayStr := jakartaDayString(ts)
	dayT, _ := parseDate(dayStr)
	hematKwh := pvWh + battDischargeWh - battChargeWh
	if hematKwh < 0 {
		hematKwh = 0
	}
	_, _ = s.Pool.Exec(ctx,
		"INSERT INTO daily_energy "+
			"(device_id, day, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh) "+
			"VALUES ($1,$2,$3,$4,$5,$6,$7,$8) "+
			"ON CONFLICT (device_id, day) DO UPDATE SET "+
			"pv_kwh = daily_energy.pv_kwh + EXCLUDED.pv_kwh, "+
			"load_kwh = daily_energy.load_kwh + EXCLUDED.load_kwh, "+
			"batt_charge_kwh = daily_energy.batt_charge_kwh + EXCLUDED.batt_charge_kwh, "+
			"batt_discharge_kwh = daily_energy.batt_discharge_kwh + EXCLUDED.batt_discharge_kwh, "+
			"grid_import_kwh = daily_energy.grid_import_kwh + EXCLUDED.grid_import_kwh, "+
			"hemat_kwh = GREATEST(0, daily_energy.pv_kwh + EXCLUDED.pv_kwh + daily_energy.batt_discharge_kwh + EXCLUDED.batt_discharge_kwh - daily_energy.batt_charge_kwh - EXCLUDED.batt_charge_kwh), "+
			"updated_at = now()",
		deviceID, dayT, pvWh/1000.0, loadWh/1000.0, battChargeWh/1000.0, battDischargeWh/1000.0, gridImportWh/1000.0, hematKwh/1000.0)

	// Sinkron kondisi cuaca harian BMKG jika lokasi diset
	if locKey != nil {
		_, _ = s.Pool.Exec(ctx,
			"UPDATE daily_energy de SET weather_condition = COALESCE(w.condition, '-'), cloud_pct = COALESCE(w.cloud_pct, 50) "+
				"FROM devices dv LEFT JOIN weather_days w ON w.loc_key = dv.loc_key AND w.day = to_char(de.day, 'YYYY-MM-DD') "+
				"WHERE de.device_id = $1 AND de.day = $2 AND de.device_id = dv.id",
			deviceID, dayT)
	}

	// Alert ambang + webhook
	if r.Fault > 0 {
		ev := EVFault
		ingRaiseAlert(ctx, s, deviceID, deviceName, "fault", "critical",
			fmt.Sprintf("Inverter melaporkan fault kode %d (pv=%.0f W, grid=%.0f V).", r.Fault, r.PvW, r.GridV), 1, &ev)
		if ownerID != nil {
			webhookEnqueue(ctx, s, *ownerID, whEvFault, payloadDeviceFault(deviceID, deviceName, r.Fault))
		}
	}
	if r.Warning > 0 {
		ev := EVWarning
		ingRaiseAlert(ctx, s, deviceID, deviceName, "warning", "warning",
			fmt.Sprintf("Inverter melaporkan warning kode %d.", r.Warning), 1, &ev)
	}
	cfg := ingResolveAlertCfg(ctx, s, alertConfig)
	if r.Soc < cfg.LowSoc && r.Soc > 0.0 {
		ev := EVLowSoc
		ingRaiseAlert(ctx, s, deviceID, deviceName, "low_soc", "warning",
			fmt.Sprintf("SOC baterai %.0f%% — di bawah ambang %.0f%%.", r.Soc, cfg.LowSoc), 1, &ev)
	}
	if r.TempC > cfg.HighTemp {
		ev := EVHighTemp
		ingRaiseAlert(ctx, s, deviceID, deviceName, "high_temp", "warning",
			fmt.Sprintf("Suhu inverter %.1f°C — di atas ambang %.0f°C.", r.TempC, cfg.HighTemp), 1, &ev)
	}
	if cfg.OverloadW != nil && r.LoadW > *cfg.OverloadW {
		ev := EVOverLoad
		ingRaiseAlert(ctx, s, deviceID, deviceName, "over_load", "warning",
			fmt.Sprintf("Beban %.0f W — di atas ambang %.0f W.", jsRound(r.LoadW), jsRound(*cfg.OverloadW)), 1, &ev)
	}
	// Enqueue webhook `reading` jika pemilik berlangganan event `reading` atau `*`
	if ownerID != nil {
		webhookEnqueue(ctx, s, *ownerID, whEvReading, Obj{
			"event": whEvReading, "deviceId": deviceID, "deviceName": deviceName, "ts": iso(ts),
			"pvW": round2(r.PvW), "pv1W": round2(r.Pv1W), "pv2W": round2(r.Pv2W),
			"loadW": round2(r.LoadW), "battW": round2(r.BattW),
			"soc": round2(r.Soc), "gridW": round2(r.GridW), "tempC": round2(r.TempC),
			"roomTempC": ptrVal(roomTempC), "fault": r.Fault,
		})
	}

	// Ack cmd_results dari ESP32
	if arr, ok := jGet(body, "cmd_results").([]any); ok {
		for _, item := range arr {
			resObj, ok := item.(Obj)
			if !ok {
				continue
			}
			cid := jStr(resObj, "id")
			if cid == "" {
				continue
			}
			var reg int32
			var value int32
			var label string
			var cmdKey, oldShown *string
			if err := s.Pool.QueryRow(ctx,
				"SELECT reg, value, label, key, old_shown FROM commands WHERE id = $1 AND device_id = $2",
				cid, deviceID).Scan(&reg, &value, &label, &cmdKey, &oldShown); err != nil {
				continue
			}
			okResult := jBool(resObj, "ok")
			readbackStr := "-"
			if rb, ok := jFloat(resObj, "readback"); ok {
				readbackStr = strconv.FormatInt(int64(rb), 10)
			}
			detail := fmt.Sprintf("read-back OK (%s)", readbackStr)
			cmdStatus := "ack_ok"
			if !okResult {
				errTxt := jStr(resObj, "error")
				if errTxt == "" {
					errTxt = "gagal"
				}
				detail = fmt.Sprintf("gagal: %s (read-back: %s)", errTxt, readbackStr)
				cmdStatus = "ack_fail"
			}
			_, _ = s.Pool.Exec(ctx,
				"UPDATE commands SET status = $2, result_at = $3, result_detail = $4 WHERE id = $1",
				cid, cmdStatus, time.Now().UTC(), detail)
			if !okResult && cmdKey != nil {
				_, _ = s.Pool.Exec(ctx,
					"UPDATE device_settings SET desired = (COALESCE(desired::jsonb,'{}'::jsonb) - $2)::text WHERE device_id = $1",
					deviceID, *cmdKey)
			}
			stTxt := "ok"
			if !okResult {
				stTxt = "fail"
			}
			nv := strconv.Itoa(int(value))
			audit(ctx, s.Pool, AuditEntry{
				DeviceID: &deviceID, Actor: "device", Action: "command_result",
				Target: strPtr(fmt.Sprintf("%s (reg %d)", label, reg)),
				OldVal: oldShown, NewVal: &nv, Status: &stTxt, Detail: &detail,
			})
		}
	}

	// Sinkron nilai AKTUAL setting dari holding_raw
	if hasHolding && len(holdingRaw) > 0 {
		writable := parseWritable(writableJSON)
		reported := Obj{}
		for _, spec := range writable {
			if spec.Reg < 0 || spec.Reg >= int64(len(holdingRaw)) {
				continue
			}
			raw := holdingRaw[spec.Reg]
			var v any
			if spec.Options != nil {
				if len(spec.Options) > 0 {
					v = spec.Options[int(uint64(raw)%uint64(len(spec.Options)))]
				}
			} else if spec.Type != nil && *spec.Type == "bool" {
				v = raw == 1
			} else if spec.Choices != nil {
				v = raw
			} else {
				scale := 1.0
				if spec.Scale != nil {
					scale = *spec.Scale
				}
				v = fin(float64(raw) * scale)
			}
			reported[spec.ID] = v
		}
		if len(reported) > 0 {
			jsBytes, _ := json.Marshal(reported)
			_, _ = s.Pool.Exec(ctx,
				"INSERT INTO device_settings (device_id, values, synced_at) VALUES ($1,$2,now()) "+
					"ON CONFLICT (device_id) DO UPDATE SET "+
					"values = (COALESCE(device_settings.values::jsonb,'{}'::jsonb) || $2::jsonb)::text, "+
					"synced_at = now()",
				deviceID, string(jsBytes))
		}
	}

	// Antrean write commands
	type ingPendingCmd struct {
		ID    string
		Reg   int32
		Value int32
	}
	var pending []ingPendingCmd
	rows, qerr := s.Pool.Query(ctx,
		"SELECT id, reg, value FROM commands WHERE device_id = $1 AND status = 'pending' ORDER BY created_at ASC LIMIT 5",
		deviceID)
	if qerr == nil {
		for rows.Next() {
			var p ingPendingCmd
			if rows.Scan(&p.ID, &p.Reg, &p.Value) == nil {
				pending = append(pending, p)
			}
		}
		rows.Close()
	}
	if len(pending) > 0 {
		ids := make([]string, len(pending))
		for i, p := range pending {
			ids[i] = p.ID
		}
		_, _ = s.Pool.Exec(ctx, "UPDATE commands SET status = 'sent', sent_at = $2 WHERE id = ANY($1)", ids, time.Now().UTC())
	}

	writable := parseWritable(writableJSON)
	commands := []any{}
	for _, p := range pending {
		o := Obj{"id": p.ID, "reg": p.Reg, "value": p.Value}
		var spec *WritableSpec
		for i := range writable {
			if writable[i].Reg == int64(p.Reg) {
				spec = &writable[i]
				break
			}
		}
		if spec != nil {
			scale := 1.0
			if spec.Scale != nil {
				scale = *spec.Scale
			}
			mn, mx := spec.Min, spec.Max
			if spec.Options != nil {
				z, t := 0.0, float64(max(0, len(spec.Options)-1))
				mn, mx = &z, &t
			} else if spec.Type != nil && *spec.Type == "bool" {
				z, one := 0.0, 1.0
				mn, mx = &z, &one
			} else if spec.Choices != nil && len(spec.Choices) > 0 {
				lo := float64(spec.Choices[0].Value)
				hi := lo
				for _, c := range spec.Choices[1:] {
					if fv := float64(c.Value); fv < lo {
						lo = fv
					} else if fv > hi {
						hi = fv
					}
				}
				mn, mx = &lo, &hi
			}
			if mn != nil {
				o["min"] = int64(jsRound(*mn / scale))
			}
			if mx != nil {
				o["max"] = int64(jsRound(*mx / scale))
			}
		}
		commands = append(commands, o)
	}

	return ingOutcome(200, Obj{
		"ok":           true,
		"readingId":    readingID,
		"ts":           iso(ts),
		"intervalSec":  intervalSec,
		"bufferedMode": false,
		"commands":     commands,
	})
}

func ingParseBodyObj(r *http.Request) (Obj, error) {
	data, err := io.ReadAll(r.Body)
	if err != nil {
		return nil, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, fmt.Errorf("empty body")
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var m Obj
	if err := dec.Decode(&m); err != nil || m == nil {
		return nil, fmt.Errorf("bad json")
	}
	return m, nil
}

func ingestHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	token := strings.TrimSpace(r.Header.Get("X-Device-Token"))
	body, err := ingParseBodyObj(r)
	if err != nil {
		return resJSON(400, Obj{"error": "bad_json"}), nil
	}
	out := ingestInner(s, r.Context(), token, body)
	return resJSON(out.Status, out.Body), nil
}

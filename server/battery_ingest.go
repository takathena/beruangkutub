package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func batteryStatusText(code int) string {
	switch code {
	case 0:
		return "charge"
	case 1:
		return "discharge"
	case 2:
		return "online"
	case 3:
		return "outline"
	default:
		return "unknown"
	}
}

type batGatewayState struct {
	CurrentSign       int
	Calibrated        bool
	SignSamples       int
	SignPosVotes      int
	SignNegVotes      int
	ConsecutiveMisses map[string]int
	MismatchSince     *time.Time
}

func batteryIngestHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	token := strings.TrimSpace(r.Header.Get("X-Device-Token"))
	if token == "" {
		return resJSON(401, Obj{"error": "missing_device_token"}), nil
	}
	body, err := ingParseBodyObj(r)
	if err != nil {
		return resJSON(400, Obj{"error": "invalid_json"}), nil
	}
	ctx := r.Context()
	out := processBatteryIngest(ctx, s, token, body, time.Now().UTC())
	return resJSON(out.Status, out.Body), nil
}

func processBatteryIngest(ctx context.Context, s *AppState, token string, body Obj, nowT time.Time) IngestOutcome {
	// Rate limit per token
	{
		win := uint64(nowT.UnixMilli() / 60_000)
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
		if s.Cfg != nil && s.Cfg.IngestRatePerMin > 0 && int(e.Count) > s.Cfg.IngestRatePerMin {
			return ingOutcome(429, Obj{"error": "rate_limited"})
		}
	}

	var deviceID, deviceName, devType string
	var isDisabled bool
	var expiresAt *time.Time
	var parentID, alertCfgJSON *string
	var expectedModules int
	err := s.Pool.QueryRow(ctx,
		"SELECT id, name, device_type, is_disabled, expires_at, parent_device_id, expected_modules, alert_config::text FROM devices WHERE token_hash = $1",
		sha256Hex(token)).
		Scan(&deviceID, &deviceName, &devType, &isDisabled, &expiresAt, &parentID, &expectedModules, &alertCfgJSON)
	if errors.Is(err, pgx.ErrNoRows) {
		return ingOutcome(401, Obj{"error": "invalid_token"})
	}
	if err != nil {
		return ingOutcome(500, Obj{"error": "internal"})
	}
	if devType != "battery" {
		return ingOutcome(400, Obj{"error": "not_a_battery_gateway"})
	}
	if isDisabled || (expiresAt != nil && !expiresAt.After(nowT)) {
		reason := "expired"
		if isDisabled {
			reason = "disabled"
		}
		return ingOutcome(402, Obj{"error": "device_inactive", "reason": reason})
	}

	payloadID := jStr(body, "payload_id")
	if payloadID != "" {
		tag, derr := s.Pool.Exec(ctx,
			"INSERT INTO ingest_dedupe (device_id, payload_id) VALUES ($1,$2) ON CONFLICT DO NOTHING",
			deviceID, payloadID)
		if derr == nil && tag.RowsAffected() == 0 {
			return ingOutcome(200, Obj{"ok": true, "duplicate": true, "intervalSec": 10})
		}
	}

	ts := nowT
	if dts, ok := jFloat(body, "device_ts"); ok {
		ms := dts
		if ms > 1e12 {
			ms /= 1000.0
		} else {
			ms *= 1000.0
		}
		devMs := int64(ms)
		nowMsI := nowT.UnixMilli()
		if devMs >= nowMsI-24*3600*1000 && devMs <= nowMsI+24*3600*1000 {
			ts = time.UnixMilli(devMs).UTC()
		}
	} else if dtsStr := jStr(body, "device_ts"); dtsStr != "" {
		if parsed, perr := time.Parse(time.RFC3339, dtsStr); perr == nil {
			if math.Abs(parsed.Sub(nowT).Hours()) <= 24 {
				ts = parsed.UTC()
			}
		}
	}

	if seenAt, ok := ingestFreshSeenAt(ts, nowT); ok {
		_, _ = s.Pool.Exec(ctx, "UPDATE devices SET status = 'online', last_seen_at = $2 WHERE id = $1", deviceID, seenAt)
	}

	// Ensure battery_gateway row exists and load it
	_, _ = s.Pool.Exec(ctx, "INSERT INTO battery_gateway (device_id) VALUES ($1) ON CONFLICT DO NOTHING", deviceID)
	gw := batGatewayState{CurrentSign: 1, ConsecutiveMisses: map[string]int{}}
	var missesRaw string
	_ = s.Pool.QueryRow(ctx,
		"SELECT current_sign, calibrated, sign_samples, sign_pos_votes, sign_neg_votes, consecutive_misses::text, mismatch_since FROM battery_gateway WHERE device_id = $1",
		deviceID).Scan(&gw.CurrentSign, &gw.Calibrated, &gw.SignSamples, &gw.SignPosVotes, &gw.SignNegVotes, &missesRaw, &gw.MismatchSince)
	if missesRaw != "" {
		_ = json.Unmarshal([]byte(missesRaw), &gw.ConsecutiveMisses)
		if gw.ConsecutiveMisses == nil {
			gw.ConsecutiveMisses = map[string]int{}
		}
	}

	// A3: Scan verification
	var foundAddrs []int64
	scanStable := false
	if scanObj := jObj(body, "scan"); scanObj != nil {
		if arr, ok := ingVArrI64(scanObj, "found"); ok {
			foundAddrs = arr
		}
		if st, ok := jGet(scanObj, "stable").(bool); ok {
			scanStable = st
		}
		if scanStable && expectedModules > 0 {
			if len(foundAddrs) < expectedModules {
				msg := fmt.Sprintf("%s: terdeteksi %d dari %d modul baterai yang diharapkan", deviceName, len(foundAddrs), expectedModules)
				ev := EVFault
				ingRaiseAlert(ctx, s, deviceID, deviceName, "battery_module_missing", "critical", msg, 1, &ev)
			} else if len(foundAddrs) > expectedModules {
				msg := fmt.Sprintf("%s: terdeteksi %d modul (diharapkan %d), kemungkinan alamat DIP ganda", deviceName, len(foundAddrs), expectedModules)
				ev := EVWarning
				ingRaiseAlert(ctx, s, deviceID, deviceName, "battery_module_unexpected", "warning", msg, 1, &ev)
			}
		}
	}

	alertCfg := resolveBatteryAlertCfg(alertCfgJSON)
	catalog := loadBatteryAlarms()
	dayStr := jakartaDayString(ts)
	dayT, _ := parseDate(dayStr)
	sampleTs := ts.Truncate(time.Minute)

	modsRaw, _ := jGet(body, "modules").([]any)
	totalOnlinePowerW := 0.0
	onlineCount := 0

	for _, item := range modsRaw {
		m, ok := item.(Obj)
		if !ok {
			continue
		}
		addrF, ok := jFloat(m, "addr")
		if !ok {
			continue
		}
		addr := int(addrF)
		addrKey := strconv.Itoa(addr)

		// Upsert active battery_modules
		var moduleID string
		err := s.Pool.QueryRow(ctx,
			"SELECT id FROM battery_modules WHERE device_id = $1 AND addr = $2 AND is_active = true ORDER BY generation DESC LIMIT 1",
			deviceID, addr).Scan(&moduleID)
		if errors.Is(err, pgx.ErrNoRows) {
			moduleID = genID()
			defLabel := fmt.Sprintf("Modul #%d", addr-230)
			if addr <= 230 {
				defLabel = fmt.Sprintf("Modul %d", addr)
			}
			var maxGen int
			_ = s.Pool.QueryRow(ctx, "SELECT COALESCE(MAX(generation), 0) FROM battery_modules WHERE device_id = $1 AND addr = $2", deviceID, addr).Scan(&maxGen)
			_, _ = s.Pool.Exec(ctx,
				"INSERT INTO battery_modules (id, device_id, addr, generation, label, capacity_ah, is_active) VALUES ($1,$2,$3,$4,$5,100,true)",
				moduleID, deviceID, addr, maxGen+1, defLabel)
		} else if err != nil {
			continue
		}

		isOnline := true
		if ov, ok := jGet(m, "online").(bool); ok {
			isOnline = ov
		}

		if !isOnline {
			gw.ConsecutiveMisses[addrKey]++
			if gw.ConsecutiveMisses[addrKey] >= 3 {
				_, _ = s.Pool.Exec(ctx,
					`INSERT INTO battery_latest (module_id, device_id, addr, online, updated_at)
					 VALUES ($1,$2,$3,false,now())
					 ON CONFLICT (module_id) DO UPDATE SET online = false, updated_at = now()`,
					moduleID, deviceID, addr)
				msg := fmt.Sprintf("%s (Alamat %d): modul offline setelah 3 ingest gagal", deviceName, addr)
				ev := EVOffline
				ingRaiseAlert(ctx, s, deviceID, deviceName, fmt.Sprintf("battery_offline_%d", addr), "critical", msg, 6, &ev)
			}
			continue
		}
		gw.ConsecutiveMisses[addrKey] = 0

		// Load previous latest for energy delta and alarm diff
		var prevKwh *float64
		var prevSeenAt *time.Time
		var prevAlarms []string
		_ = s.Pool.QueryRow(ctx,
			"SELECT discharge_kwh_total, last_seen_at, alarms FROM battery_latest WHERE module_id = $1",
			moduleID).Scan(&prevKwh, &prevSeenAt, &prevAlarms)

		packV := ingVF64(m, "voltage", 0)
		busV := ingVF64(m, "busVoltage", 0)
		envTemp := ingVF64(m, "envTemp", 0)
		rawCurr := ingVF64(m, "current", 0)
		soc := ingVF64(m, "soc", 0)
		soh := ingVF64(m, "soh", 100)
		cycles := int(ingVF64(m, "cycles", 0))
		statusCode := int(ingVF64(m, "status", 2))
		statusText := batteryStatusText(statusCode)

		var kwhPtr *float64
		if kv, ok := jFloat(m, "kwh"); ok && !math.IsNaN(kv) {
			kwhPtr = &kv
		}

		// K1: Auto-calibration of current sign from status register
		if math.Abs(rawCurr) >= 0.5 && (statusCode == 0 || statusCode == 1) {
			gw.SignSamples++
			if (statusCode == 0 && rawCurr > 0) || (statusCode == 1 && rawCurr < 0) {
				gw.SignPosVotes++
			} else {
				gw.SignNegVotes++
			}
			totalVotes := gw.SignPosVotes + gw.SignNegVotes
			if totalVotes >= 50 {
				maxVotes := gw.SignPosVotes
				bestSign := 1
				if gw.SignNegVotes > maxVotes {
					maxVotes = gw.SignNegVotes
					bestSign = -1
				}
				agreement := float64(maxVotes) / float64(totalVotes)
				if agreement >= 0.90 {
					gw.Calibrated = true
					gw.CurrentSign = bestSign
				} else {
					gw.Calibrated = false
					msg := fmt.Sprintf("%s: tanda arus tidak stabil (kesepakatan %.0f%% < 90%%)", deviceName, agreement*100)
					ev := EVWarning
					ingRaiseAlert(ctx, s, deviceID, deviceName, "battery_sign_unstable", "warning", msg, 6, &ev)
				}
			}
		}

		var signedCurrPtr *float64
		powerW := jsRound(packV * rawCurr)
		if gw.Calibrated {
			sc := jsRound(rawCurr * float64(gw.CurrentSign))
			signedCurrPtr = &sc
			powerW = jsRound(packV * sc)
		}
		onlineCount++
		totalOnlinePowerW += powerW

		// Cells & Temps
		cellsMv, _ := ingVArrI64(m, "cellMv")
		var cellMin, cellMax, cellDiff float64
		if len(cellsMv) > 0 {
			cellMin = float64(cellsMv[0])
			cellMax = float64(cellsMv[0])
			for _, cv := range cellsMv {
				fv := float64(cv)
				if fv < cellMin {
					cellMin = fv
				}
				if fv > cellMax {
					cellMax = fv
				}
			}
			cellDiff = cellMax - cellMin
		}

		var temps []float64
		if arr, ok := jGet(m, "cellTemp").([]any); ok {
			for _, x := range arr {
				if fv, ok := numFloat(x); ok && !math.IsNaN(fv) {
					temps = append(temps, fv)
				}
			}
		}
		tempMin, tempMax := envTemp, envTemp
		if len(temps) > 0 {
			tempMin, tempMax = temps[0], temps[0]
			for _, tv := range temps {
				if tv < tempMin {
					tempMin = tv
				}
				if tv > tempMax {
					tempMax = tv
				}
			}
		}

		// K2: Decode alarmWords if present and non-null
		activeAlarms := prevAlarms
		if activeAlarms == nil {
			activeAlarms = []string{}
		}
		alarmWordsJSON := "[]"
		if rawAW, hasAW := m["alarmWords"]; hasAW && rawAW != nil {
			if words, ok := ingVArrI64(m, "alarmWords"); ok && len(words) > 0 {
				bAW, _ := json.Marshal(words)
				alarmWordsJSON = string(bAW)
				newAlarms := decodeAlarmWords(words)

				prevSet := map[string]bool{}
				for _, c := range prevAlarms {
					prevSet[c] = true
				}
				newSet := map[string]bool{}
				for _, c := range newAlarms {
					newSet[c] = true
				}

				// Newly raised
				for _, code := range newAlarms {
					if !prevSet[code] {
						def, ok := catalog[code]
						aName := code
						aSev := "warning"
						aKind := "alarm"
						if ok {
							aName = def.Name
							aSev = def.Severity
							aKind = def.Kind
						}
						_, _ = s.Pool.Exec(ctx,
							"INSERT INTO battery_alarm_events (id, module_id, device_id, alarm_code, alarm_name, severity, kind, raised_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
							genID(), moduleID, deviceID, code, aName, aSev, aKind, ts)
						ev := EVWarning
						if aSev == "critical" {
							ev = EVFault
						}
						msg := fmt.Sprintf("%s (Addr %d): %s", deviceName, addr, aName)
						ingRaiseAlert(ctx, s, deviceID, deviceName, fmt.Sprintf("bat_alarm_%d_%s", addr, code), aSev, msg, 1, &ev)
					}
				}
				// Cleared
				for _, code := range prevAlarms {
					if !newSet[code] {
						_, _ = s.Pool.Exec(ctx,
							"UPDATE battery_alarm_events SET cleared_at = $3 WHERE module_id = $1 AND alarm_code = $2 AND cleared_at IS NULL",
							moduleID, code, ts)
					}
				}
				activeAlarms = newAlarms
			}
		}

		cellsJSON, _ := json.Marshal(cellsMv)
		tempsJSON, _ := json.Marshal(temps)

		_, _ = s.Pool.Exec(ctx,
			`INSERT INTO battery_latest (
				module_id, device_id, addr, online, status_code, status_text,
				pack_v, bus_v, current_a, current_signed_a, power_w, soc, soh, cycles,
				discharge_kwh_total, cells_mv, cell_min_mv, cell_max_mv, cell_diff_mv,
				temps_c, env_temp_c, temp_min_c, temp_max_c, alarm_words, alarms, last_seen_at, updated_at
			 ) VALUES ($1,$2,$3,true,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,$16,$17,$18,$19::jsonb,$20,$21,$22,$23::jsonb,$24,$25,now())
			 ON CONFLICT (module_id) DO UPDATE SET
				online = true, status_code = EXCLUDED.status_code, status_text = EXCLUDED.status_text,
				pack_v = EXCLUDED.pack_v, bus_v = EXCLUDED.bus_v, current_a = EXCLUDED.current_a,
				current_signed_a = EXCLUDED.current_signed_a, power_w = EXCLUDED.power_w,
				soc = EXCLUDED.soc, soh = EXCLUDED.soh, cycles = EXCLUDED.cycles,
				discharge_kwh_total = COALESCE(EXCLUDED.discharge_kwh_total, battery_latest.discharge_kwh_total),
				cells_mv = EXCLUDED.cells_mv, cell_min_mv = EXCLUDED.cell_min_mv, cell_max_mv = EXCLUDED.cell_max_mv, cell_diff_mv = EXCLUDED.cell_diff_mv,
				temps_c = EXCLUDED.temps_c, env_temp_c = EXCLUDED.env_temp_c, temp_min_c = EXCLUDED.temp_min_c, temp_max_c = EXCLUDED.temp_max_c,
				alarm_words = CASE WHEN $26 THEN EXCLUDED.alarm_words ELSE battery_latest.alarm_words END,
				alarms = EXCLUDED.alarms, last_seen_at = EXCLUDED.last_seen_at, updated_at = now()`,
			moduleID, deviceID, addr, statusCode, statusText,
			packV, busV, rawCurr, ptrVal(signedCurrPtr), powerW, soc, soh, cycles,
			ptrVal(kwhPtr), string(cellsJSON), cellMin, cellMax, cellDiff,
			string(tempsJSON), envTemp, tempMin, tempMax, alarmWordsJSON, activeAlarms, ts,
			alarmWordsJSON != "[]")

		// A6: 1-minute sample bucket
		_, _ = s.Pool.Exec(ctx,
			`INSERT INTO battery_samples (
				id, module_id, device_id, ts, pack_v, current_a, current_signed_a, power_w, soc, soh, cell_diff_mv, temp_max_c, discharge_kwh_total
			 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
			 ON CONFLICT (module_id, ts) DO NOTHING`,
			genID(), moduleID, deviceID, sampleTs, packV, rawCurr, ptrVal(signedCurrPtr), powerW, soc, soh, cellDiff, tempMax, ptrVal(kwhPtr))

		// A9 + K3: Daily energy delta
		disDelta := 0.0
		if kwhPtr != nil && prevKwh != nil && *kwhPtr >= *prevKwh {
			d := *kwhPtr - *prevKwh
			if d <= 50.0 { // sanity cap per 10s sample
				disDelta = d
			}
		}
		chgDelta := 0.0
		if gw.Calibrated && signedCurrPtr != nil && *signedCurrPtr > 0 && prevSeenAt != nil {
			gapSec := ts.Sub(*prevSeenAt).Seconds()
			if gapSec > 0 && gapSec <= 60.0 {
				chgDelta = (packV * (*signedCurrPtr) / 1000.0) * (gapSec / 3600.0)
			}
		}
		_, _ = s.Pool.Exec(ctx,
			`INSERT INTO battery_daily (module_id, device_id, day, soc_min, soc_max, soh_avg, cycles_max, discharge_kwh, charge_kwh_est, updated_at)
			 VALUES ($1,$2,$3,$4,$4,$5,$6,$7,$8,now())
			 ON CONFLICT (module_id, day) DO UPDATE SET
				soc_min = LEAST(COALESCE(battery_daily.soc_min, EXCLUDED.soc_min), EXCLUDED.soc_min),
				soc_max = GREATEST(COALESCE(battery_daily.soc_max, EXCLUDED.soc_max), EXCLUDED.soc_max),
				soh_avg = EXCLUDED.soh_avg,
				cycles_max = GREATEST(COALESCE(battery_daily.cycles_max, 0), EXCLUDED.cycles_max),
				discharge_kwh = battery_daily.discharge_kwh + EXCLUDED.discharge_kwh,
				charge_kwh_est = battery_daily.charge_kwh_est + EXCLUDED.charge_kwh_est,
				updated_at = now()`,
			moduleID, deviceID, dayT, soc, soh, cycles, disDelta, chgDelta)

		// K5: Threshold alerts
		if packV > 0 && packV < alertCfg.PackVLow {
			ev := EVWarning
			ingRaiseAlert(ctx, s, deviceID, deviceName, fmt.Sprintf("bat_v_low_%d", addr), "warning",
				fmt.Sprintf("%s (Addr %d): tegangan pack rendah %.2f V (< %.1f V)", deviceName, addr, packV, alertCfg.PackVLow), 1, &ev)
		} else if packV > alertCfg.PackVHigh {
			ev := EVWarning
			ingRaiseAlert(ctx, s, deviceID, deviceName, fmt.Sprintf("bat_v_high_%d", addr), "warning",
				fmt.Sprintf("%s (Addr %d): tegangan pack tinggi %.2f V (> %.1f V)", deviceName, addr, packV, alertCfg.PackVHigh), 1, &ev)
		}
		if cellDiff >= alertCfg.CellDiffCritMv {
			ev := EVFault
			ingRaiseAlert(ctx, s, deviceID, deviceName, fmt.Sprintf("bat_cell_diff_%d", addr), "critical",
				fmt.Sprintf("%s (Addr %d): selisih sel kritis %.0f mV (>= %.0f mV)", deviceName, addr, cellDiff, alertCfg.CellDiffCritMv), 1, &ev)
		} else if cellDiff >= alertCfg.CellDiffWarnMv {
			ev := EVWarning
			ingRaiseAlert(ctx, s, deviceID, deviceName, fmt.Sprintf("bat_cell_diff_%d", addr), "warning",
				fmt.Sprintf("%s (Addr %d): selisih sel tinggi %.0f mV (>= %.0f mV)", deviceName, addr, cellDiff, alertCfg.CellDiffWarnMv), 1, &ev)
		}
		if tempMax >= alertCfg.TempCritC {
			ev := EVFault
			ingRaiseAlert(ctx, s, deviceID, deviceName, fmt.Sprintf("bat_temp_%d", addr), "critical",
				fmt.Sprintf("%s (Addr %d): suhu sel kritis %.1f °C (>= %.0f °C)", deviceName, addr, tempMax, alertCfg.TempCritC), 1, &ev)
		} else if tempMax >= alertCfg.TempWarnC {
			ev := EVWarning
			ingRaiseAlert(ctx, s, deviceID, deviceName, fmt.Sprintf("bat_temp_%d", addr), "warning",
				fmt.Sprintf("%s (Addr %d): suhu sel tinggi %.1f °C (>= %.0f °C)", deviceName, addr, tempMax, alertCfg.TempWarnC), 1, &ev)
		}
		if soc < alertCfg.LowSocPct {
			ev := EVLowSoc
			ingRaiseAlert(ctx, s, deviceID, deviceName, fmt.Sprintf("bat_low_soc_%d", addr), "warning",
				fmt.Sprintf("%s (Addr %d): SOC baterai rendah %.0f%% (< %.0f%%)", deviceName, addr, soc, alertCfg.LowSocPct), 1, &ev)
		}
	}

	// A11: Cross-check battery power vs parent inverter batt_w
	if parentID != nil && gw.Calibrated && onlineCount > 0 {
		var invBattW float64
		var invTs time.Time
		err := s.Pool.QueryRow(ctx,
			"SELECT batt_w, ts FROM readings WHERE device_id = $1 ORDER BY ts DESC LIMIT 1",
			*parentID).Scan(&invBattW, &invTs)
		if err == nil && ts.Sub(invTs).Abs() <= 2*time.Minute {
			absBat := math.Abs(totalOnlinePowerW)
			absInv := math.Abs(invBattW)
			maxW := math.Max(absBat, absInv)
			if maxW >= 100.0 && math.Abs(absBat-absInv)/maxW > 0.15 {
				if gw.MismatchSince == nil {
					t0 := ts
					gw.MismatchSince = &t0
				} else if ts.Sub(*gw.MismatchSince) >= 10*time.Minute {
					ev := EVWarning
					ingRaiseAlert(ctx, s, deviceID, deviceName, "battery_power_mismatch", "warning",
						fmt.Sprintf("%s: selisih daya baterai (%.0f W) vs inverter induk (%.0f W) > 15%% selama >= 10 menit", deviceName, absBat, absInv), 6, &ev)
				}
			} else {
				gw.MismatchSince = nil
			}
		}
	}

	foundJSON, _ := json.Marshal(foundAddrs)
	missesJSON, _ := json.Marshal(gw.ConsecutiveMisses)
	_, _ = s.Pool.Exec(ctx,
		`UPDATE battery_gateway
		 SET current_sign = $2, calibrated = $3, sign_samples = $4, sign_pos_votes = $5, sign_neg_votes = $6,
		     last_found = $7::jsonb, scan_stable = $8, consecutive_misses = $9::jsonb, mismatch_since = $10, updated_at = now()
		 WHERE device_id = $1`,
		deviceID, gw.CurrentSign, gw.Calibrated, gw.SignSamples, gw.SignPosVotes, gw.SignNegVotes,
		string(foundJSON), scanStable, string(missesJSON), ptrVal(gw.MismatchSince))

	return ingOutcome(200, Obj{"ok": true, "intervalSec": 10, "calibrated": gw.Calibrated})
}

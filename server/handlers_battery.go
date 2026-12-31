package main

import (
	"archive/zip"
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func listBatteryGatewaysHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	devices, err := listAccessibleDevices(ctx, s.Pool, user)
	if err != nil {
		return nil, errDB(err)
	}
	now := time.Now().UTC()
	out := []any{}
	for _, d := range devices {
		if d.DeviceType != "battery" {
			continue
		}
		var calibrated bool
		var currentSign int
		var scanStable bool
		_ = s.Pool.QueryRow(ctx,
			"SELECT calibrated, current_sign, scan_stable FROM battery_gateway WHERE device_id = $1", d.ID).
			Scan(&calibrated, &currentSign, &scanStable)

		rows, qerr := s.Pool.Query(ctx,
			`SELECT l.online, l.pack_v, l.current_a, l.current_signed_a, l.power_w, l.soc, l.soh, l.last_seen_at
			 FROM battery_modules m
			 LEFT JOIN battery_latest l ON l.module_id = m.id
			 WHERE m.device_id = $1 AND m.is_active = true`, d.ID)
		var totalMod, onlineMod int
		var sumV, sumI, sumW, sumSoc, sumSoh float64
		var latestSeen *time.Time
		if qerr == nil {
			for rows.Next() {
				totalMod++
				var online *bool
				var pv, ca, csa, pw, soc, soh *float64
				var lsa *time.Time
				if rows.Scan(&online, &pv, &ca, &csa, &pw, &soc, &soh, &lsa) == nil {
					isOn := online != nil && *online && lsa != nil && now.Sub(*lsa) <= 60*time.Second
					if isOn {
						onlineMod++
						if pv != nil {
							sumV += *pv
						}
						if csa != nil {
							sumI += *csa
						} else if ca != nil {
							sumI += *ca
						}
						if pw != nil {
							sumW += *pw
						}
						if soc != nil {
							sumSoc += *soc
						}
						if soh != nil {
							sumSoh += *soh
						}
					}
					if lsa != nil && (latestSeen == nil || lsa.After(*latestSeen)) {
						t := *lsa
						latestSeen = &t
					}
				}
			}
			rows.Close()
		}

		var avgV, avgSoc, avgSoh float64
		if onlineMod > 0 {
			avgV = math.Round((sumV/float64(onlineMod))*100.0) / 100.0
			avgSoc = math.Round((sumSoc/float64(onlineMod))*10.0) / 10.0
			avgSoh = math.Round((sumSoh/float64(onlineMod))*10.0) / 10.0
		}
		var lsAny any
		if latestSeen != nil {
			lsAny = iso(*latestSeen)
		} else if d.LastSeenAt != nil {
			lsAny = iso(*d.LastSeenAt)
		}
		st := "offline"
		if latestSeen != nil && now.Sub(*latestSeen) <= 60*time.Second {
			st = "online"
		}
		out = append(out, Obj{
			"id": d.ID, "name": d.Name, "profileKey": d.ProfileKey,
			"parentDeviceId": d.ParentDeviceID, "expectedModules": d.ExpectedModules,
			"status": st, "lastSeenAt": lsAny,
			"calibrated": calibrated, "currentSign": currentSign, "scanStable": scanStable,
			"moduleCount": totalMod, "onlineCount": onlineMod,
			"packV": avgV, "totalCurrentA": math.Round(sumI*100.0) / 100.0,
			"totalPowerW": math.Round(sumW), "avgSoc": avgSoc, "avgSoh": avgSoh,
		})
	}
	return resOk(Obj{"gateways": out}), nil
}

func batteryDashboardHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	deviceID := r.URL.Query().Get("deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	ctx := r.Context()
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	device := deviceVisibleTo(user, dev)
	if device == nil || device.DeviceType != "battery" {
		return nil, errNotFound()
	}

	now := time.Now().UTC()
	var calibrated, scanStable bool
	var currentSign, signSamples int
	var lastFoundJSON string
	_ = s.Pool.QueryRow(ctx,
		"SELECT current_sign, calibrated, sign_samples, last_found::text, scan_stable FROM battery_gateway WHERE device_id = $1",
		deviceID).Scan(&currentSign, &calibrated, &signSamples, &lastFoundJSON, &scanStable)
	var lastFound []int
	_ = json.Unmarshal([]byte(lastFoundJSON), &lastFound)

	catalog := loadBatteryAlarms()

	rows, qerr := s.Pool.Query(ctx,
		`SELECT m.id, m.addr, m.generation, m.label, m.capacity_ah, m.serial,
		        l.online, l.status_code, l.status_text, l.pack_v, l.bus_v,
		        l.current_a, l.current_signed_a, l.power_w, l.soc, l.soh, l.cycles,
		        l.discharge_kwh_total, l.cells_mv::text, l.cell_min_mv, l.cell_max_mv, l.cell_diff_mv,
		        l.temps_c::text, l.env_temp_c, l.temp_min_c, l.temp_max_c,
		        l.alarm_words::text, l.alarms, l.last_seen_at
		 FROM battery_modules m
		 LEFT JOIN battery_latest l ON l.module_id = m.id
		 WHERE m.device_id = $1 AND m.is_active = true
		 ORDER BY m.addr ASC`, deviceID)
	if qerr != nil {
		return nil, errDB(qerr)
	}
	defer rows.Close()

	modsOut := []any{}
	var onlineCount int
	var sumV, sumI, sumW, sumSoc, sumSoh float64
	var latestSeen *time.Time

	for rows.Next() {
		var mID, label string
		var addr, gen int
		var capAh float64
		var serial, statusText, cellsJSON, tempsJSON, awJSON *string
		var online *bool
		var statusCode, cycles *int
		var packV, busV, currA, currSignedA, powerW, soc, soh, kwhTotal *float64
		var cellMin, cellMax, cellDiff, envTemp, tempMin, tempMax *float64
		var alarms []string
		var lsa *time.Time
		if serr := rows.Scan(
			&mID, &addr, &gen, &label, &capAh, &serial,
			&online, &statusCode, &statusText, &packV, &busV,
			&currA, &currSignedA, &powerW, &soc, &soh, &cycles,
			&kwhTotal, &cellsJSON, &cellMin, &cellMax, &cellDiff,
			&tempsJSON, &envTemp, &tempMin, &tempMax,
			&awJSON, &alarms, &lsa,
		); serr != nil {
			return nil, errDB(serr)
		}

		isOn := online != nil && *online && lsa != nil && now.Sub(*lsa) <= 60*time.Second
		if isOn {
			onlineCount++
			if packV != nil {
				sumV += *packV
			}
			if currSignedA != nil {
				sumI += *currSignedA
			} else if currA != nil {
				sumI += *currA
			}
			if powerW != nil {
				sumW += *powerW
			}
			if soc != nil {
				sumSoc += *soc
			}
			if soh != nil {
				sumSoh += *soh
			}
		}
		if lsa != nil && (latestSeen == nil || lsa.After(*latestSeen)) {
			t := *lsa
			latestSeen = &t
		}

		var cells []int
		if cellsJSON != nil {
			_ = json.Unmarshal([]byte(*cellsJSON), &cells)
		}
		var temps []float64
		if tempsJSON != nil {
			_ = json.Unmarshal([]byte(*tempsJSON), &temps)
		}
		alarmDetails := []any{}
		hasCrit := false
		hasWarn := false
		for _, code := range alarms {
			if def, ok := catalog[code]; ok {
				if def.Severity == "critical" {
					hasCrit = true
				} else {
					hasWarn = true
				}
				alarmDetails = append(alarmDetails, Obj{"code": code, "name": def.Name, "severity": def.Severity, "kind": def.Kind})
			} else {
				hasWarn = true
				alarmDetails = append(alarmDetails, Obj{"code": code, "name": code, "severity": "warning", "kind": "alarm"})
			}
		}

		// Latest health score if computed
		var hScore *int
		var hGrade *string
		_ = s.Pool.QueryRow(ctx,
			"SELECT score, grade FROM battery_health WHERE module_id = $1 ORDER BY day DESC LIMIT 1", mID).
			Scan(&hScore, &hGrade)

		healthStatus := "normal"
		if !isOn {
			healthStatus = "offline"
		} else if hasCrit || (cellDiff != nil && *cellDiff >= 100) || (tempMax != nil && *tempMax >= 55) {
			healthStatus = "critical"
		} else if hasWarn || (cellDiff != nil && *cellDiff >= 50) || (tempMax != nil && *tempMax >= 45) || (soc != nil && *soc < 20) {
			healthStatus = "warning"
		}

		var lsaStr any
		if lsa != nil {
			lsaStr = iso(*lsa)
		}
		modsOut = append(modsOut, Obj{
			"id": mID, "addr": addr, "generation": gen, "label": label, "capacityAh": capAh, "serial": serial,
			"online": isOn, "healthStatus": healthStatus,
			"statusCode": statusCode, "statusText": statusText,
			"packV": packV, "busV": busV, "currentA": currA, "currentSignedA": currSignedA,
			"powerW": powerW, "soc": soc, "soh": soh, "cycles": cycles,
			"dischargeKwhTotal": kwhTotal, "cellsMv": cells, "cellMinMv": cellMin, "cellMaxMv": cellMax, "cellDiffMv": cellDiff,
			"tempsC": temps, "envTempC": envTemp, "tempMinC": tempMin, "tempMaxC": tempMax,
			"alarms": alarmDetails, "lastSeenAt": lsaStr,
			"healthScore": hScore, "healthGrade": hGrade,
		})
	}

	// Daily energy (last 14 days)
	dailyRows, derr := s.Pool.Query(ctx,
		`SELECT to_char(day, 'YYYY-MM-DD') as d,
		        COALESCE(SUM(discharge_kwh), 0), COALESCE(SUM(charge_kwh_est), 0),
		        COALESCE(MIN(soc_min), 0), COALESCE(MAX(soc_max), 0)
		 FROM battery_daily WHERE device_id = $1 AND day >= current_date - 14
		 GROUP BY day ORDER BY day ASC`, deviceID)
	dailyOut := []any{}
	if derr == nil {
		for dailyRows.Next() {
			var d string
			var dis, chg, smin, smax float64
			if dailyRows.Scan(&d, &dis, &chg, &smin, &smax) == nil {
				dailyOut = append(dailyOut, Obj{
					"day": d, "dischargeKwh": math.Round(dis*100.0) / 100.0,
					"chargeKwhEst": math.Round(chg*100.0) / 100.0,
					"socMin": smin, "socMax": smax,
				})
			}
		}
		dailyRows.Close()
	}

	var parentObj any
	if device.ParentDeviceID != nil {
		if pDev, _ := fetchDevice(ctx, s.Pool, *device.ParentDeviceID); pDev != nil {
			parentObj = Obj{"id": pDev.ID, "name": pDev.Name, "status": pDev.Status}
		}
	}

	var avgV, avgSoc, avgSoh float64
	if onlineCount > 0 {
		avgV = math.Round((sumV/float64(onlineCount))*100.0) / 100.0
		avgSoc = math.Round((sumSoc/float64(onlineCount))*10.0) / 10.0
		avgSoh = math.Round((sumSoh/float64(onlineCount))*10.0) / 10.0
	}
	var lsAny any
	if latestSeen != nil {
		lsAny = iso(*latestSeen)
	} else if device.LastSeenAt != nil {
		lsAny = iso(*device.LastSeenAt)
	}

	return resOk(Obj{
		"gateway": Obj{
			"id": device.ID, "name": device.Name, "profileKey": device.ProfileKey,
			"expectedModules": device.ExpectedModules, "lastFound": lastFound, "scanStable": scanStable,
			"calibrated": calibrated, "currentSign": currentSign, "signSamples": signSamples,
			"lastSeenAt": lsAny, "parent": parentObj,
		},
		"summary": Obj{
			"moduleCount": len(modsOut), "onlineCount": onlineCount,
			"packV": avgV, "totalCurrentA": math.Round(sumI*100.0) / 100.0,
			"totalPowerW": math.Round(sumW), "avgSoc": avgSoc, "avgSoh": avgSoh,
		},
		"modules": modsOut,
		"daily":   dailyOut,
	}), nil
}

func batteryModuleHistoryHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	moduleID := r.PathValue("id")
	ctx := r.Context()
	var devID string
	var addr int
	err := s.Pool.QueryRow(ctx, "SELECT device_id, addr FROM battery_modules WHERE id = $1", moduleID).Scan(&devID, &addr)
	if err != nil {
		return nil, errNotFound()
	}
	dev, _ := fetchDevice(ctx, s.Pool, devID)
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}

	metric := r.URL.Query().Get("metric")
	if metric == "" {
		metric = "soc"
	}
	colMap := map[string]string{
		"soc":       "soc",
		"soh":       "soh",
		"voltage":   "pack_v",
		"current":   "COALESCE(current_signed_a, current_a)",
		"power":     "power_w",
		"cell_diff": "cell_diff_mv",
		"temp":      "temp_max_c",
	}
	col, ok := colMap[metric]
	if !ok {
		return nil, errBad("invalid_metric")
	}

	rng := r.URL.Query().Get("range")
	interval := "24 hours"
	bucket := ""
	switch rng {
	case "7d":
		interval = "7 days"
		bucket = "date_trunc('hour', ts)"
	case "30d":
		interval = "30 days"
		bucket = "date_trunc('hour', ts)"
	default:
		rng = "24h"
	}

	var q string
	if bucket == "" {
		q = fmt.Sprintf("SELECT ts, %s FROM battery_samples WHERE module_id = $1 AND ts >= now() - interval '%s' ORDER BY ts ASC", col, interval)
	} else {
		q = fmt.Sprintf("SELECT %s AS bts, AVG(%s) FROM battery_samples WHERE module_id = $1 AND ts >= now() - interval '%s' GROUP BY bts ORDER BY bts ASC", bucket, col, interval)
	}
	rows, qerr := s.Pool.Query(ctx, q, moduleID)
	if qerr != nil {
		return nil, errDB(qerr)
	}
	defer rows.Close()

	points := []any{}
	for rows.Next() {
		var ts time.Time
		var val *float64
		if rows.Scan(&ts, &val) == nil && val != nil {
			points = append(points, Obj{"ts": iso(ts), "v": math.Round((*val)*100.0) / 100.0})
		}
	}

	// A13: replacement markers on same addr
	repRows, _ := s.Pool.Query(ctx,
		"SELECT replaced_at, replace_reason FROM battery_modules WHERE device_id = $1 AND addr = $2 AND replaced_at IS NOT NULL ORDER BY replaced_at ASC",
		devID, addr)
	replacements := []any{}
	if repRows != nil {
		for repRows.Next() {
			var rt time.Time
			var reason *string
			if repRows.Scan(&rt, &reason) == nil {
				replacements = append(replacements, Obj{"ts": iso(rt), "reason": reason})
			}
		}
		repRows.Close()
	}

	return resOk(Obj{"metric": metric, "range": rng, "points": points, "replacements": replacements}), nil
}

func patchBatteryModuleHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuthWritable(s, r)
	if e != nil {
		return nil, e
	}
	moduleID := r.PathValue("id")
	ctx := r.Context()
	var devID, oldLabel string
	var oldCap float64
	err := s.Pool.QueryRow(ctx, "SELECT device_id, label, capacity_ah FROM battery_modules WHERE id = $1", moduleID).Scan(&devID, &oldLabel, &oldCap)
	if err != nil {
		return nil, errNotFound()
	}
	dev, _ := fetchDevice(ctx, s.Pool, devID)
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	label := strings.TrimSpace(jStr(b, "label"))
	if label == "" {
		label = oldLabel
	}
	capAh := oldCap
	if cv, ok := jFloat(b, "capacityAh"); ok && cv > 0 && cv <= 10000 {
		capAh = cv
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE battery_modules SET label = $2, capacity_ah = $3 WHERE id = $1", moduleID, label, capAh); err != nil {
		return nil, errDB(err)
	}
	actor := metaActorStr(user)
	oldS := fmt.Sprintf("%s (%.0f Ah)", oldLabel, oldCap)
	newS := fmt.Sprintf("%s (%.0f Ah)", label, capAh)
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: &devID, UserID: &user.ID, Actor: actor, Action: "battery_module_update",
		Target: &moduleID, OldVal: &oldS, NewVal: &newS,
	})
	return resOk(Obj{"ok": true, "id": moduleID, "label": label, "capacityAh": capAh}), nil
}

func replaceBatteryModuleHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	moduleID := r.PathValue("id")
	ctx := r.Context()
	var devID, label string
	var addr, gen int
	var capAh float64
	err := s.Pool.QueryRow(ctx,
		"SELECT device_id, addr, generation, label, capacity_ah FROM battery_modules WHERE id = $1 AND is_active = true",
		moduleID).Scan(&devID, &addr, &gen, &label, &capAh)
	if err != nil {
		return nil, errNotFound()
	}
	b, _ := decodeObj(r)
	reason := strings.TrimSpace(jStr(b, "reason"))
	if reason == "" {
		reason = "diganti"
	}
	var newSerial *string
	if sp := jStrPtr(b, "serial"); sp != nil && strings.TrimSpace(*sp) != "" {
		v := strings.TrimSpace(*sp)
		newSerial = &v
	}
	replacedAt := time.Now().UTC()
	if rtStr := jStr(b, "replacedAt"); rtStr != "" {
		if parsed, perr := time.Parse(time.RFC3339, rtStr); perr == nil {
			replacedAt = parsed.UTC()
		} else if parsedD, perr := time.Parse("2006-01-02", rtStr); perr == nil {
			replacedAt = parsedD.UTC()
		}
	}

	_, err = s.Pool.Exec(ctx,
		"UPDATE battery_modules SET is_active = false, replaced_at = $2, replace_reason = $3 WHERE id = $1",
		moduleID, replacedAt, reason)
	if err != nil {
		return nil, errDB(err)
	}
	newID := genID()
	_, err = s.Pool.Exec(ctx,
		"INSERT INTO battery_modules (id, device_id, addr, generation, label, capacity_ah, serial, is_active) VALUES ($1,$2,$3,$4,$5,$6,$7,true)",
		newID, devID, addr, gen+1, label, capAh, ptrVal(newSerial))
	if err != nil {
		return nil, errDB(err)
	}
	admAudit(ctx, s, admin.ID, &devID, "battery_module_replace", &label, &moduleID, &newID, nil, &reason)
	return resOk(Obj{"ok": true, "oldModuleId": moduleID, "newModuleId": newID, "generation": gen + 1}), nil
}

func batteryAlarmsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	q := r.URL.Query()
	deviceID := q.Get("deviceId")
	moduleID := q.Get("moduleId")
	status := q.Get("status")
	limit := clamp(int64(atoiDef(q.Get("limit"), 100)), 1, 500)
	ctx := r.Context()

	if deviceID != "" {
		dev, _ := fetchDevice(ctx, s.Pool, deviceID)
		if deviceVisibleTo(user, dev) == nil {
			return nil, errNotFound()
		}
	}

	sqlStr := `SELECT e.id, e.module_id, e.device_id, m.addr, m.label, e.alarm_code, e.alarm_name, e.severity, e.kind, e.raised_at, e.cleared_at
	           FROM battery_alarm_events e
	           JOIN battery_modules m ON m.id = e.module_id
	           JOIN devices d ON d.id = e.device_id
	           WHERE 1=1`
	var binds []any
	n := 0
	if user.Role != "admin" {
		n++
		sqlStr += fmt.Sprintf(" AND d.owner_user_id = $%d", n)
		binds = append(binds, user.ID)
	}
	if deviceID != "" {
		n++
		sqlStr += fmt.Sprintf(" AND e.device_id = $%d", n)
		binds = append(binds, deviceID)
	}
	if moduleID != "" {
		n++
		sqlStr += fmt.Sprintf(" AND e.module_id = $%d", n)
		binds = append(binds, moduleID)
	}
	if status == "active" {
		sqlStr += " AND e.cleared_at IS NULL"
	} else if status == "cleared" {
		sqlStr += " AND e.cleared_at IS NOT NULL"
	}
	sqlStr += fmt.Sprintf(" ORDER BY e.raised_at DESC LIMIT %d", limit)

	rows, err := s.Pool.Query(ctx, sqlStr, binds...)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()

	out := []any{}
	for rows.Next() {
		var id, mID, dID, mLabel, code, name, sev, kind string
		var addr int
		var raised time.Time
		var cleared *time.Time
		if rows.Scan(&id, &mID, &dID, &addr, &mLabel, &code, &name, &sev, &kind, &raised, &cleared) == nil {
			var clearedStr any
			if cleared != nil {
				clearedStr = iso(*cleared)
			}
			out = append(out, Obj{
				"id": id, "moduleId": mID, "deviceId": dID, "addr": addr, "moduleLabel": mLabel,
				"alarmCode": code, "alarmName": name, "severity": sev, "kind": kind,
				"raisedAt": iso(raised), "clearedAt": clearedStr,
			})
		}
	}
	return resOk(Obj{"alarms": out}), nil
}

// batteryRegisterGuideHandler: dokumentasi register Modbus BMS ZXESM R311 yang
// dibaca firmware gateway + katalog alarm/proteksi (battery_alarms.json).
func batteryRegisterGuideHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAuth(s, r); e != nil {
		return nil, e
	}

	catalog := loadBatteryAlarms()
	type alarmEnt struct {
		Code     string `json:"code"`
		Name     string `json:"name"`
		Severity string `json:"severity"`
		Kind     string `json:"kind"`
		Status   int    `json:"status"`
		Bit      int    `json:"bit"`
	}
	ents := make([]alarmEnt, 0, len(catalog))
	for code, def := range catalog {
		ents = append(ents, alarmEnt{
			Code: code, Name: def.Name, Severity: def.Severity,
			Kind: def.Kind, Status: def.Status, Bit: def.Bit,
		})
	}
	sort.Slice(ents, func(i, j int) bool {
		if ents[i].Status != ents[j].Status {
			return ents[i].Status < ents[j].Status
		}
		return ents[i].Bit > ents[j].Bit
	})

	regs := []any{
		Obj{"addr": "0x0080", "count": 1, "name": "Tegangan Pack", "scale": "/100", "unit": "V", "desc": "Tegangan terminal pack baterai"},
		Obj{"addr": "0x0081", "count": 1, "name": "Tegangan Bus", "scale": "/100", "unit": "V", "desc": "Tegangan bus internal BMS"},
		Obj{"addr": "0x0082", "count": 1, "name": "Suhu Lingkungan", "scale": "/10", "unit": "°C", "desc": "Suhu sekitar BMS (bertanda, komplemen 2)"},
		Obj{"addr": "0x0083", "count": 1, "name": "Arus Pack", "scale": "/100", "unit": "A", "desc": "Arus charge/discharge pack (bertanda)"},
		Obj{"addr": "0x0084–0x0092", "count": 15, "name": "Tegangan Sel 1–15", "scale": "raw", "unit": "mV", "desc": "Tegangan tiap sel (15 sel), presisi 0,001 V"},
		Obj{"addr": "0x0093–0x0096", "count": 4, "name": "Suhu Sel 1–4", "scale": "/10", "unit": "°C", "desc": "Sensor suhu 4 zona sel (bertanda); tiap sensor mengawasi sekelompok sel"},
		Obj{"addr": "0x0097", "count": 1, "name": "Arus Bus", "scale": "/100", "unit": "A", "desc": "Arus bus internal (bertanda)"},
		Obj{"addr": "0x0098", "count": 1, "name": "SOC", "scale": "raw", "unit": "%", "desc": "State of Charge — level muatan tersisa"},
		Obj{"addr": "0x0099", "count": 1, "name": "SOH", "scale": "raw", "unit": "%", "desc": "State of Health — kondisi baterai dibanding baru"},
		Obj{"addr": "0x009A", "count": 1, "name": "Jumlah Siklus", "scale": "raw", "unit": "siklus", "desc": "Akumulasi siklus charge/discharge penuh"},
		Obj{"addr": "0x009E", "count": 1, "name": "Status BMS", "scale": "bitmask", "unit": "—", "desc": "Status operasi BMS (kerja, seimbang, proteksi aktif)"},
		Obj{"addr": "0x045A–0x045B", "count": 2, "name": "Energi Discharge Total", "scale": "raw", "unit": "kWh", "desc": "Energi discharge kumulatif, gabungan register 32-bit (hi+lo)"},
		Obj{"addr": "0x0668…0x06E8", "count": 9, "name": "Status Alarm 1–9", "scale": "bitmask", "unit": "—", "desc": "9 register × 16 bit; tiap bit = satu alarm/proteksi (lihat katalog di bawah)"},
	}

	return resOk(Obj{
		"protocol": Obj{
			"mode":     "Modbus RTU",
			"fc":       "0x04 (Read Input Registers)",
			"serial":   "9600 8E1",
			"bus":      "RS485",
			"slaves":   "Alamat slave = DIP switch gateway + 230 (modul pertama biasanya 231)",
			"pollRate": "Data real-time tiap siklus poll (~5 dtk); register alarm tiap ~30 dtk",
		},
		"registers":    regs,
		"alarmCatalog": ents,
	}), nil
}

func batteryModuleHealthHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	moduleID := r.PathValue("id")
	ctx := r.Context()
	var devID string
	if err := s.Pool.QueryRow(ctx, "SELECT device_id FROM battery_modules WHERE id = $1", moduleID).Scan(&devID); err != nil {
		return nil, errNotFound()
	}
	dev, _ := fetchDevice(ctx, s.Pool, devID)
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}

	todayStr := jakartaDayString(time.Now().UTC())
	dayT, _ := parseDate(todayStr)
	res, err := computeModuleHealthForDate(ctx, s, moduleID, devID, dayT)
	if err != nil {
		return nil, errDB(err)
	}

	rows, qerr := s.Pool.Query(ctx,
		"SELECT to_char(day, 'YYYY-MM-DD'), score, grade FROM battery_health WHERE module_id = $1 AND day >= current_date - 90 ORDER BY day ASC",
		moduleID)
	hist := []any{}
	if qerr == nil {
		for rows.Next() {
			var d, g string
			var sc int
			if rows.Scan(&d, &sc, &g) == nil {
				hist = append(hist, Obj{"day": d, "score": sc, "grade": g})
			}
		}
		rows.Close()
	}

	return resOk(Obj{
		"health":     res,
		"history":    hist,
		"disclaimer": "perkiraan berdasarkan tren SOH yang dilaporkan BMS, bukan jaminan.",
	}), nil
}

func recalibrateBatteryGatewayHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	deviceID := r.PathValue("id")
	ctx := r.Context()
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil || dev == nil || dev.DeviceType != "battery" {
		return nil, errNotFound()
	}
	_, err = s.Pool.Exec(ctx,
		"UPDATE battery_gateway SET calibrated = false, current_sign = 1, sign_samples = 0, sign_pos_votes = 0, sign_neg_votes = 0, updated_at = now() WHERE device_id = $1",
		deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	admAudit(ctx, s, admin.ID, &deviceID, "battery_recalibrate", &dev.Name, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

func batteryReportsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	deviceID := r.URL.Query().Get("deviceId")
	month := r.URL.Query().Get("month")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	if month == "" {
		month = time.Now().UTC().Format("2006-01")
	}
	ctx := r.Context()
	dev, _ := fetchDevice(ctx, s.Pool, deviceID)
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}
	rows, err := s.Pool.Query(ctx,
		`SELECT m.id, m.addr, m.label,
		        COALESCE(MIN(bd.soc_min), 0), COALESCE(MAX(bd.soc_max), 0),
		        COALESCE(MAX(bd.cycles_max), 0), COALESCE(SUM(bd.discharge_kwh), 0),
		        COALESCE(SUM(bd.charge_kwh_est), 0), COUNT(bd.day)
		 FROM battery_modules m
		 LEFT JOIN battery_daily bd ON bd.module_id = m.id AND to_char(bd.day, 'YYYY-MM') = $2
		 WHERE m.device_id = $1 AND m.is_active = true
		 GROUP BY m.id, m.addr, m.label ORDER BY m.addr ASC`,
		deviceID, month)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	out := []any{}
	for rows.Next() {
		var mID, label string
		var addr, cycles, days int
		var socMin, socMax, disKwh, chgKwh float64
		if rows.Scan(&mID, &addr, &label, &socMin, &socMax, &cycles, &disKwh, &chgKwh, &days) == nil {
			var alarmCnt int
			_ = s.Pool.QueryRow(ctx,
				"SELECT COUNT(1) FROM battery_alarm_events WHERE module_id = $1 AND to_char(raised_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM') = $2",
				mID, month).Scan(&alarmCnt)
			out = append(out, Obj{
				"moduleId": mID, "addr": addr, "label": label,
				"socMin": socMin, "socMax": socMax, "cycles": cycles,
				"dischargeKwh": math.Round(disKwh*100.0) / 100.0,
				"chargeKwhEst": math.Round(chgKwh*100.0) / 100.0,
				"alarmCount":   alarmCnt, "daysActive": days,
			})
		}
	}
	return resOk(Obj{"month": month, "deviceId": deviceID, "modules": out}), nil
}

func batteryExportCsvHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	res, ae := batteryReportsHandler(s, r)
	if ae != nil {
		return nil, ae
	}
	body := res.Body.(Obj)
	month := body["month"].(string)
	mods := body["modules"].([]any)
	var buf bytes.Buffer
	buf.WriteString("addr,label,soc_min_pct,soc_max_pct,cycles,discharge_kwh,charge_kwh_est,alarm_count,days_active\n")
	for _, item := range mods {
		m := item.(Obj)
		buf.WriteString(fmt.Sprintf("%v,%q,%.1f,%.1f,%v,%.2f,%.2f,%v,%v\n",
			m["addr"], m["label"], m["socMin"], m["socMax"], m["cycles"], m["dischargeKwh"], m["chargeKwhEst"], m["alarmCount"], m["daysActive"]))
	}
	return &Res{
		Status:      200,
		ContentType: "text/csv; charset=utf-8",
		Header:      http.Header{"Content-Disposition": []string{fmt.Sprintf("attachment; filename=\"battery_report_%s.csv\"", month)}},
		Body:        buf.Bytes(),
	}, nil
}

func batteryReportSendHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuthWritable(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	deviceID := jStr(b, "deviceId")
	month := jStr(b, "month")
	if month == "" {
		month = time.Now().UTC().Format("2006-01")
	}
	ctx := r.Context()
	dev, _ := fetchDevice(ctx, s.Pool, deviceID)
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}
	msg := fmt.Sprintf("Laporan Bulanan Baterai %s (%s) berhasil dibuat.", dev.Name, month)
	_ = notifyDeviceEvent(ctx, s, deviceID, EVWarning, msg)
	return resOk(Obj{"ok": true, "message": msg}), nil
}

// A2: GET /api/admin/devices/{id}/package
func adminDevicePackageHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	deviceID := r.PathValue("id")
	ctx := r.Context()
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil || dev == nil {
		return nil, errNotFound()
	}
	var tokenEnc string
	if err := s.Pool.QueryRow(ctx, "SELECT token_enc FROM devices WHERE id = $1", deviceID).Scan(&tokenEnc); err != nil {
		if err == pgx.ErrNoRows {
			return nil, errNotFound()
		}
		return nil, errDB(err)
	}
	token := decryptToken(s.Cfg.AppSecret, tokenEnc)
	if token == "" {
		return nil, errBad("token_unavailable_regenerate_required")
	}

	serverURL := s.Cfg.ServerURL
	var dbServerURL string
	if s.Pool.QueryRow(ctx, "SELECT value FROM app_settings WHERE key = 'server_url'").Scan(&dbServerURL) == nil && strings.TrimSpace(dbServerURL) != "" {
		serverURL = strings.TrimSpace(dbServerURL)
	}

	cfgObj := Obj{
		"wifi_ssid":        "",
		"wifi_pass":        "",
		"server_url":       serverURL,
		"device_token":     token,
		"expected_modules": dev.ExpectedModules,
	}
	cfgBytes, _ := json.MarshalIndent(cfgObj, "", "  ")

	readme := fmt.Sprintf(
		"BeruangKutub Battery Gateway (%s)\n"+
			"Profil: %s\n"+
			"Expected Modules: %d\n\n"+
			"Langkah pemasangan singkat:\n"+
			"1. Flash MicroPython ke ESP32.\n"+
			"2. Upload main.py dan config.json ke root filesystem ESP32.\n"+
			"3. Nyalakan ESP32. Jika WiFi belum diisi di config.json, tahan tombol BOOT 3 detik untuk membuka portal AP (PolarBear-xxxx, 192.168.4.1).\n"+
			"4. Hubungkan RS485 ke port COM baterai pertama (9600 8E1).\n",
		dev.Name, dev.ProfileKey, dev.ExpectedModules,
	)

	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	if f, err := zw.Create("main.py"); err == nil {
		_, _ = f.Write(firmwareR311Py)
	}
	if f, err := zw.Create("config.json"); err == nil {
		_, _ = f.Write(cfgBytes)
	}
	if f, err := zw.Create("README.txt"); err == nil {
		_, _ = f.Write([]byte(readme))
	}
	_ = zw.Close()

	admAudit(ctx, s, admin.ID, &deviceID, "package_download", &dev.Name, nil, nil, nil, nil)

	safeName := strings.ReplaceAll(strings.ToLower(dev.Name), " ", "-")
	return &Res{
		Status:      200,
		ContentType: "application/zip",
		Header:      http.Header{"Content-Disposition": []string{fmt.Sprintf("attachment; filename=\"polarbear-%s.zip\"", safeName)}},
		Body:        buf.Bytes(),
	}, nil
}

// GET /api/devices + GET /api/dashboard + POST /api/device-location + POST /api/device-image.
package main

import (
	"math"
	"net/http"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type devLatest struct {
	ts                       time.Time
	pvW, pv1W, pv2W          float64
	loadW, battW, soc, gridW float64
	tempC                    float64
	roomTempC                *float64
}

type devHourly struct {
	ts                                    time.Time
	pvWh, loadWh, battChargeWh, battDisWh float64
	socAvg                                float64
}

type devDailyRow struct {
	day                                            string
	pvKwh, loadKwh, hematKwh                       float64
	battChargeKwh, battDischargeKwh, gridImportKwh float64
	weatherCondition                               string
}

func latestJSON(ts time.Time, pv, pv1, pv2, load, batt, soc, grid, temp float64, roomTemp *float64) Obj {
	o := Obj{
		"ts":    iso(ts),
		"pvW":   jsRound(pv),
		"loadW": jsRound(load),
		"battW": jsRound(batt),
		"soc":   math.Round(soc*10.0) / 10.0,
		"gridW": jsRound(grid),
		"tempC": math.Round(temp*10.0) / 10.0,
	}
	// Split per-MPPT hanya dikirim jika ada data (reading lama / profil tanpa PV2 = null).
	if pv1+pv2 > 0 {
		o["pv1W"] = jsRound(pv1)
		o["pv2W"] = jsRound(pv2)
	} else {
		o["pv1W"] = nil
		o["pv2W"] = nil
	}
	if roomTemp != nil {
		o["roomTempC"] = math.Round(*roomTemp*10.0) / 10.0
	} else {
		o["roomTempC"] = nil
	}
	return o
}

// deviceLiveStatus menjaga status online & lastSeenAt konsisten antara /api/devices dan /api/dashboard.
func deviceLiveStatus(latest *devLatest, fallbackLastSeen *time.Time, now time.Time) (string, any) {
	if latest != nil {
		if _, ok := ingestFreshSeenAt(latest.ts, now); ok {
			return "online", iso(latest.ts)
		}
		return "offline", iso(latest.ts)
	}
	if fallbackLastSeen != nil {
		// Gateway baterai tidak menulis ke tabel readings — last_seen_at di-refresh
		// langsung oleh /api/battery/ingest, jadi jadikan acuan status online.
		if seen, ok := ingestFreshSeenAt(*fallbackLastSeen, now); ok {
			return "online", iso(seen)
		}
		return "offline", iso(*fallbackLastSeen)
	}
	return "offline", nil
}

func listDevicesHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	devices, err := listAccessibleDevices(ctx, s.Pool, user)
	if err != nil {
		return nil, errDB(err)
	}
	ids := make([]string, 0, len(devices))
	for _, d := range devices {
		ids = append(ids, d.ID)
	}
	latestMap := map[string]devLatest{}
	if len(ids) > 0 {
		lr, qerr := s.Pool.Query(ctx,
			"SELECT DISTINCT ON (device_id) device_id, ts, pv_w, pv1_w, pv2_w, load_w, batt_w, soc, grid_w, temp_c, room_temp_c FROM readings WHERE device_id = ANY($1) ORDER BY device_id, ts DESC",
			ids)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for lr.Next() {
			var id string
			var l devLatest
			if serr := lr.Scan(&id, &l.ts, &l.pvW, &l.pv1W, &l.pv2W, &l.loadW, &l.battW, &l.soc, &l.gridW, &l.tempC, &l.roomTempC); serr != nil {
				lr.Close()
				return nil, errDB(serr)
			}
			latestMap[id] = l
		}
		lr.Close()
		if err := lr.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	now := time.Now().UTC()

	// Ringkasan modul gateway baterai — kartu di halaman Perangkat menampilkan
	// SOC/daya/tegangan agregat karena gateway tidak punya baris di tabel readings.
	type batAgg struct {
		onCnt, totCnt              int
		avgV, sumW, avgSoc, avgSoh float64
	}
	batAggMap := map[string]batAgg{}
	batIDs := make([]string, 0)
	for _, d := range devices {
		if d.DeviceType == "battery" {
			batIDs = append(batIDs, d.ID)
		}
	}
	if len(batIDs) > 0 {
		cutoff := now.Add(-60 * time.Second)
		br, qerr := s.Pool.Query(ctx,
			`SELECT m.device_id,
			        COUNT(*) FILTER (WHERE l.online AND l.last_seen_at >= $2),
			        COUNT(*),
			        COALESCE(AVG(l.pack_v)  FILTER (WHERE l.online AND l.last_seen_at >= $2), 0),
			        COALESCE(SUM(l.power_w) FILTER (WHERE l.online AND l.last_seen_at >= $2), 0),
			        COALESCE(AVG(l.soc)     FILTER (WHERE l.online AND l.last_seen_at >= $2), 0),
			        COALESCE(AVG(l.soh)     FILTER (WHERE l.online AND l.last_seen_at >= $2), 0)
			 FROM battery_modules m
			 LEFT JOIN battery_latest l ON l.module_id = m.id
			 WHERE m.device_id = ANY($1) AND m.is_active = true
			 GROUP BY m.device_id`, batIDs, cutoff)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for br.Next() {
			var id string
			var a batAgg
			if serr := br.Scan(&id, &a.onCnt, &a.totCnt, &a.avgV, &a.sumW, &a.avgSoc, &a.avgSoh); serr != nil {
				br.Close()
				return nil, errDB(serr)
			}
			batAggMap[id] = a
		}
		br.Close()
		if err := br.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	out := make([]any, 0, len(devices))
	tokenMask := "pb_" + strings.Repeat("\u2022", 32)
	for _, d := range devices {
		l, hasLatest := latestMap[d.ID]
		var lPtr *devLatest
		if hasLatest {
			lPtr = &l
		}
		status, lastSeen := deviceLiveStatus(lPtr, d.LastSeenAt, now)
		var latestAny any
		if hasLatest {
			latestAny = latestJSON(l.ts, l.pvW, l.pv1W, l.pv2W, l.loadW, l.battW, l.soc, l.gridW, l.tempC, l.roomTempC)
		}
		var batAny any
		if d.DeviceType == "battery" {
			if a, ok := batAggMap[d.ID]; ok {
				batAny = Obj{
					"onlineCount": a.onCnt,
					"moduleCount": a.totCnt,
					"avgV":        math.Round(a.avgV*100) / 100,
					"powerW":      jsRound(a.sumW),
					"avgSoc":      math.Round(a.avgSoc*10) / 10,
					"avgSoh":      math.Round(a.avgSoh*10) / 10,
				}
			}
		}
		out = append(out, Obj{
			"id": d.ID, "name": d.Name, "serial": d.Serial, "profileKey": d.ProfileKey,
			"deviceType": d.DeviceType, "parentDeviceId": d.ParentDeviceID, "expectedModules": d.ExpectedModules,
			"ratedW":          d.RatedW,
			"tokenMask": tokenMask,
			"location":  d.Location, "lat": d.Lat, "lon": d.Lon, "imageUrl": d.ImageURL,
			"status":     status,
			"lastSeenAt": lastSeen,
			"createdAt":  iso(d.CreatedAt),
			"owner":      devOwnerObj(d),
			"access":     deviceAccessObj(d, now),
			"latest":     latestAny,
			"battery":    batAny,
		})
	}
	return resOk(Obj{"devices": out}), nil
}

func dashboardHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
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
	if device == nil {
		return nil, errNotFound()
	}

	now := time.Now().UTC()
	todayStr := jakartaDayString(now)
	todayStart := startOfJakartaDay(jakartaDateOf(now))
	yesterdayDayStr := jakartaDayString(todayStart.Add(-24 * time.Hour))

	var latest *devLatest
	{
		var l devLatest
		err := s.Pool.QueryRow(ctx,
			"SELECT ts, pv_w, pv1_w, pv2_w, load_w, batt_w, soc, grid_w, temp_c, room_temp_c FROM readings WHERE device_id = $1 ORDER BY ts DESC LIMIT 1",
			deviceID).Scan(&l.ts, &l.pvW, &l.pv1W, &l.pv2W, &l.loadW, &l.battW, &l.soc, &l.gridW, &l.tempC, &l.roomTempC)
		if err == nil {
			latest = &l
		} else if err != pgx.ErrNoRows {
			return nil, errDB(err)
		}
	}

	var t [5]float64
	if err := s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(pv_wh),0), COALESCE(SUM(load_wh),0), COALESCE(SUM(batt_charge_wh),0), COALESCE(SUM(batt_discharge_wh),0), COALESCE(SUM(grid_import_wh),0) FROM readings WHERE device_id = $1 AND ts >= $2",
		deviceID, todayStart).Scan(&t[0], &t[1], &t[2], &t[3], &t[4]); err != nil {
		return nil, errDB(err)
	}
	for i := range t {
		t[i] /= 1000.0
	}
	todayHemat := math.Max(t[0]+t[3]-t[2], 0.0)

	dailyYearRows := []devDailyRow{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, hemat_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, weather_condition FROM daily_energy WHERE device_id = $1 ORDER BY day DESC LIMIT 366",
			deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var d devDailyRow
			if serr := rows.Scan(&d.day, &d.pvKwh, &d.loadKwh, &d.hematKwh, &d.battChargeKwh, &d.battDischargeKwh, &d.gridImportKwh, &d.weatherCondition); serr != nil {
				rows.Close()
				return nil, errDB(serr)
			}
			dailyYearRows = append(dailyYearRows, d)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	curMonthPrefix := todayStr[:7]
	prevMonthPrefix := prevMonthStr(curMonthPrefix)
	var yesterdayDaily any
	var avg7Sum, monthHematKwh, monthPrevHematKwh, monthLoadKwh, monthGridKwh float64
	avg7Count := 0
	clearDays := []float64{}
	for i, d := range dailyYearRows {
		if d.day == yesterdayDayStr {
			yesterdayDaily = Obj{"pvKwh": round2(d.pvKwh), "loadKwh": round2(d.loadKwh), "hematKwh": round2(d.hematKwh)}
		}
		if strings.HasPrefix(d.day, curMonthPrefix) {
			monthHematKwh += d.hematKwh
			monthLoadKwh += d.loadKwh
			monthGridKwh += d.gridImportKwh
		} else if strings.HasPrefix(d.day, prevMonthPrefix) {
			monthPrevHematKwh += d.hematKwh
		}
		if i < 7 {
			avg7Sum += d.hematKwh
			avg7Count++
		}
		if i < 60 && d.weatherCondition == "clear" {
			clearDays = append(clearDays, d.hematKwh)
		}
	}
	avg7dHemat := 0.0
	if avg7Count > 0 {
		avg7dHemat = avg7Sum / float64(avg7Count)
	}
	sort.Float64s(clearDays)
	var sunnyPotentialKwh *float64
	if len(clearDays) > 0 {
		v := clearDays[len(clearDays)/2]
		sunnyPotentialKwh = &v
	}

	devDailyObj := func(d devDailyRow) Obj {
		return Obj{
			"day": d.day, "pvKwh": round2(d.pvKwh), "loadKwh": round2(d.loadKwh), "hematKwh": round2(d.hematKwh),
			"battChargeKwh": round2(d.battChargeKwh), "battDischargeKwh": round2(d.battDischargeKwh),
			"gridImportKwh": round2(d.gridImportKwh), "weatherCondition": d.weatherCondition,
		}
	}
	n30 := min(len(dailyYearRows), 30)
	daily30 := make([]any, 0, n30)
	for i := n30 - 1; i >= 0; i-- {
		daily30 = append(daily30, devDailyObj(dailyYearRows[i]))
	}
	dailyYear := make([]any, 0, len(dailyYearRows))
	for i := len(dailyYearRows) - 1; i >= 0; i-- {
		dailyYear = append(dailyYear, devDailyObj(dailyYearRows[i]))
	}

	// Agregasi per jam dari readings (PostgreSQL polos tanpa TimescaleDB)
	hourly7d := []devHourly{}
	{
		rows, qerr := s.Pool.Query(ctx,
			`SELECT date_trunc('hour', ts),
			        COALESCE(SUM(pv_wh),0), COALESCE(SUM(load_wh),0),
			        COALESCE(SUM(batt_charge_wh),0), COALESCE(SUM(batt_discharge_wh),0),
			        COALESCE(AVG(soc),0)
			 FROM readings WHERE device_id = $1 AND ts >= $2
			 GROUP BY 1 ORDER BY 1 ASC`,
			deviceID, now.Add(-7*24*time.Hour))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var h devHourly
			if serr := rows.Scan(&h.ts, &h.pvWh, &h.loadWh, &h.battChargeWh, &h.battDisWh, &h.socAvg); serr != nil {
				rows.Close()
				return nil, errDB(serr)
			}
			hourly7d = append(hourly7d, h)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	hourNow := jakartaHourF64(now)
	var byHour [24]float64
	total7 := 0.0
	for _, h := range hourly7d {
		hh := h.ts.Add(7 * time.Hour).Hour()
		byHour[hh] += h.pvWh
		total7 += h.pvWh
	}
	harvestedByNow := 0.0
	for hh, wh := range byHour {
		if float64(hh) <= hourNow {
			harvestedByNow += wh
		}
	}
	var projHematKwh *float64
	if harvestedByNow > 0.0 && total7 > 0.0 {
		v := math.Max(todayHemat, (todayHemat/(harvestedByNow/total7))*0.999)
		projHematKwh = &v
	}

	type devSeries struct {
		ts                     time.Time
		pvW, loadW, battW, soc float64
	}
	series24h := []devSeries{}
	{
		rows, qerr := s.Pool.Query(ctx,
			"SELECT ts, pv_w, load_w, batt_w, soc FROM readings WHERE device_id = $1 AND ts >= $2 ORDER BY ts ASC",
			deviceID, now.Add(-24*time.Hour))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var sr devSeries
			if serr := rows.Scan(&sr.ts, &sr.pvW, &sr.loadW, &sr.battW, &sr.soc); serr != nil {
				rows.Close()
				return nil, errDB(serr)
			}
			series24h = append(series24h, sr)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return nil, errDB(err)
		}
	}

	// Cuaca BMKG (dengan bmkgDesc & bmkgSlug untuk GIF custom per kondisi)
	weather := []any{}
	weatherHourly := []any{}
	if device.Lat != nil && device.Lon != nil && device.LocKey != nil {
		lk := *device.LocKey
		rows, qerr := s.Pool.Query(ctx,
			"SELECT day, cloud_pct, condition, bmkg_desc, temp_min_c, temp_max_c, humidity, precip_mm, forecast FROM weather_days WHERE loc_key = $1 AND day >= $2 ORDER BY day ASC LIMIT 7",
			lk, todayStr)
		if qerr == nil {
			for rows.Next() {
				var day, cond, bdesc string
				var cloudPct, tempMin, tempMax, humidity, precip float64
				var forecast bool
				if rows.Scan(&day, &cloudPct, &cond, &bdesc, &tempMin, &tempMax, &humidity, &precip, &forecast) == nil {
					weather = append(weather, Obj{
						"day": day, "cloudPct": cloudPct, "condition": cond,
						"bmkgDesc": bdesc, "bmkgSlug": bmkgSlug(bdesc),
						"tempMinC": tempMin, "tempMaxC": tempMax, "humidity": humidity,
						"precipMm": precip, "forecast": forecast,
					})
				}
			}
			rows.Close()
		}
		hrows, qerr := s.Pool.Query(ctx,
			"SELECT hour_ts, temp_c, cloud_pct, precip_mm, condition, bmkg_desc FROM weather_hourly WHERE loc_key = $1 AND hour_ts >= date_trunc('hour', now() AT TIME ZONE 'Asia/Jakarta') ORDER BY hour_ts ASC LIMIT 7",
			lk)
		if qerr == nil {
			for hrows.Next() {
				var ts time.Time
				var tempC, cloudPct, precip float64
				var cond, bdesc string
				if hrows.Scan(&ts, &tempC, &cloudPct, &precip, &cond, &bdesc) == nil {
					weatherHourly = append(weatherHourly, Obj{
						"ts": ts.Format("2006-01-02T15:04:05"), "tempC": tempC,
						"cloudPct": cloudPct, "precipMm": precip, "condition": cond,
						"bmkgDesc": bdesc, "bmkgSlug": bmkgSlug(bdesc),
					})
				}
			}
			hrows.Close()
		}
	}

	if len(weather) > 0 && sunnyPotentialKwh != nil {
		cond, _ := weather[0].(Obj)["condition"].(string)
		factor := 1.0
		switch cond {
		case "partly":
			factor = 0.75
		case "cloudy":
			factor = 0.45
		case "rain":
			factor = 0.25
		}
		v := *sunnyPotentialKwh * factor
		sunnyPotentialKwh = &v
	}

	pendingOut := []any{}
	{
		rows, qerr := s.Pool.Query(ctx, "SELECT id, reg, value, label FROM commands WHERE device_id = $1 AND status = 'pending'", deviceID)
		if qerr == nil {
			for rows.Next() {
				var id, label string
				var reg, val int32
				if rows.Scan(&id, &reg, &val, &label) == nil {
					pendingOut = append(pendingOut, Obj{"id": id, "reg": reg, "value": val, "label": label})
				}
			}
			rows.Close()
		}
	}

	var latestAny any
	if latest != nil {
		latestAny = latestJSON(latest.ts, latest.pvW, latest.pv1W, latest.pv2W, latest.loadW, latest.battW, latest.soc, latest.gridW, latest.tempC, latest.roomTempC)
	}
	devStatus, lastSeenAny := deviceLiveStatus(latest, device.LastSeenAt, now)
	var projAny, sunnyAny any
	if projHematKwh != nil {
		projAny = round2(*projHematKwh)
	}
	if sunnyPotentialKwh != nil {
		sunnyAny = round2(*sunnyPotentialKwh)
	}
	seriesOut := make([]any, 0, len(series24h))
	for _, sr := range series24h {
		seriesOut = append(seriesOut, Obj{"ts": iso(sr.ts), "pvW": sr.pvW, "loadW": sr.loadW, "battW": sr.battW, "soc": sr.soc})
	}
	hourlyOut := make([]any, 0, len(hourly7d))
	for _, h := range hourly7d {
		hourlyOut = append(hourlyOut, Obj{
			"hourTs": iso(h.ts), "pvWh": round2(h.pvWh), "loadWh": round2(h.loadWh),
			"hematWh": round2(math.Max(h.pvWh+h.battChargeWh-h.loadWh, 0.0)), "socAvg": round2(h.socAvg),
		})
	}

	childBatteries := []any{}
	if device.DeviceType == "inverter" {
		cRows, cerr := s.Pool.Query(ctx,
			`SELECT d.id, d.name,
			        COUNT(m.id) FILTER (WHERE l.online = true AND l.last_seen_at >= now() - interval '60 seconds') AS online_cnt,
			        COUNT(m.id) AS total_cnt,
			        COALESCE(AVG(l.soc) FILTER (WHERE l.online = true AND l.last_seen_at >= now() - interval '60 seconds'), 0) AS avg_soc
			 FROM devices d
			 LEFT JOIN battery_modules m ON m.device_id = d.id AND m.is_active = true
			 LEFT JOIN battery_latest l ON l.module_id = m.id
			 WHERE d.parent_device_id = $1 AND d.device_type = 'battery'
			 GROUP BY d.id, d.name ORDER BY d.created_at ASC`, deviceID)
		if cerr == nil {
			for cRows.Next() {
				var cid, cname string
				var onCnt, totCnt int
				var avgSoc float64
				if cRows.Scan(&cid, &cname, &onCnt, &totCnt, &avgSoc) == nil {
					childBatteries = append(childBatteries, Obj{
						"id": cid, "name": cname, "onlineCount": onCnt, "moduleCount": totCnt, "avgSoc": math.Round(avgSoc*10.0) / 10.0,
					})
				}
			}
			cRows.Close()
		}
	}

	return resOk(Obj{
		"device": Obj{
			"id": device.ID, "name": device.Name, "serial": device.Serial, "profileKey": device.ProfileKey,
			"deviceType": device.DeviceType, "parentDeviceId": device.ParentDeviceID, "expectedModules": device.ExpectedModules,
			"ratedW": device.RatedW,
			"location": device.Location, "lat": device.Lat, "lon": device.Lon, "imageUrl": device.ImageURL,
			"status": devStatus, "lastSeenAt": lastSeenAny, "createdAt": iso(device.CreatedAt),
			"owner": devOwnerObj(device), "access": deviceAccessObj(device, now), "latest": latestAny,
		},
		"rate": user.RateRpPerKwh,
		"now":  latestAny,
		"today": Obj{
			"pvKwh": round2(t[0]), "loadKwh": round2(t[1]),
			"battChargeKwh": round2(t[2]), "battDischargeKwh": round2(t[3]),
			"gridImportKwh": round2(t[4]), "hematKwh": round2(todayHemat),
		},
		"yesterday":         yesterdayDaily,
		"avg7dHemat":        round2(avg7dHemat),
		"monthHematKwh":     round2(monthHematKwh),
		"monthPrevHematKwh": round2(monthPrevHematKwh),
		"monthLoadKwh":      round2(monthLoadKwh),
		"monthGridKwh":      round2(monthGridKwh),
		"projHematKwh":      projAny,
		"sunnyPotentialKwh": sunnyAny,
		"series24h":         seriesOut,
		"hourly7d":          hourlyOut,
		"daily30":           daily30,
		"dailyYear":         dailyYear,
		"weather":           weather,
		"weatherHourly":     weatherHourly,
		"pendingCommands":   pendingOut,
		"childBatteries":    childBatteries,
	}), nil
}

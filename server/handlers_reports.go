// GET /api/reports (jam / harian / bulanan) + GET /api/compare + GET /api/export + POST /api/report/send.
package main

import (
	"fmt"
	"net/http"
	"strings"
	"time"
)

func repCSVEscape(s string) string {
	s = strings.Trim(s, "\"")
	if strings.ContainsAny(s, "\"\n,") {
		return "\"" + strings.ReplaceAll(s, "\"", "\"\"") + "\""
	}
	return s
}

func getReportsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	q := r.URL.Query()
	deviceID := q.Get("deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	ctx := r.Context()
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}

	now := time.Now().UTC()
	period := q.Get("period")
	if period != "hourly" && period != "monthly" {
		period = "daily"
	}
	month := q.Get("month")
	if len(month) != 7 {
		month = currentJakartaMonth(now)
	}
	dayParam := q.Get("day")
	if len(dayParam) != 10 {
		dayParam = jakartaDayString(now)
	}
	rate := user.RateRpPerKwh

	months := []string{}
	if rows, err := s.Pool.Query(ctx,
		"SELECT DISTINCT to_char(day, 'YYYY-MM') FROM daily_energy WHERE device_id = $1 ORDER BY 1 DESC", deviceID); err == nil {
		for rows.Next() {
			var m string
			if rows.Scan(&m) == nil {
				months = append(months, m)
			}
		}
		rows.Close()
	}

	type sumRow struct {
		label                                           string
		pvKwh, loadKwh, battChargeKwh, battDischargeKwh float64
		gridImportKwh, hematKwh                         float64
		weather                                         string
	}
	rowsOut := []any{}
	var totPv, totLoad, totCharge, totDis, totGrid, totHemat float64

	switch period {
	case "hourly":
		dayT, _ := parseDate(dayParam)
		dStart := startOfJakartaDay(dayT)
		dEnd := dStart.Add(24 * time.Hour)
		rows, qerr := s.Pool.Query(ctx,
			`SELECT to_char(date_trunc('hour', ts AT TIME ZONE 'Asia/Jakarta'), 'YYYY-MM-DD HH24:00'),
			        COALESCE(SUM(pv_wh),0)/1000.0, COALESCE(SUM(load_wh),0)/1000.0,
			        COALESCE(SUM(batt_charge_wh),0)/1000.0, COALESCE(SUM(batt_discharge_wh),0)/1000.0,
			        COALESCE(SUM(grid_import_wh),0)/1000.0
			 FROM readings WHERE device_id = $1 AND ts >= $2 AND ts < $3
			 GROUP BY 1 ORDER BY 1 ASC`, deviceID, dStart, dEnd)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var sr sumRow
			if rows.Scan(&sr.label, &sr.pvKwh, &sr.loadKwh, &sr.battChargeKwh, &sr.battDischargeKwh, &sr.gridImportKwh) == nil {
				sr.hematKwh = sr.pvKwh + sr.battDischargeKwh - sr.battChargeKwh
				if sr.hematKwh < 0 {
					sr.hematKwh = 0
				}
				totPv += sr.pvKwh
				totLoad += sr.loadKwh
				totCharge += sr.battChargeKwh
				totDis += sr.battDischargeKwh
				totGrid += sr.gridImportKwh
				totHemat += sr.hematKwh
				rowsOut = append(rowsOut, Obj{
					"label": sr.label, "pvKwh": round2(sr.pvKwh), "loadKwh": round2(sr.loadKwh),
					"battChargeKwh": round2(sr.battChargeKwh), "battDischargeKwh": round2(sr.battDischargeKwh),
					"gridImportKwh": round2(sr.gridImportKwh), "hematKwh": round2(sr.hematKwh),
					"hematRp": round2(sr.hematKwh * rate),
				})
			}
		}
		rows.Close()
	case "monthly":
		rows, qerr := s.Pool.Query(ctx,
			`SELECT to_char(day, 'YYYY-MM'), COALESCE(SUM(pv_kwh),0), COALESCE(SUM(load_kwh),0),
			        COALESCE(SUM(batt_charge_kwh),0), COALESCE(SUM(batt_discharge_kwh),0),
			        COALESCE(SUM(grid_import_kwh),0), COALESCE(SUM(hemat_kwh),0)
			 FROM daily_energy WHERE device_id = $1 GROUP BY 1 ORDER BY 1 ASC LIMIT 24`, deviceID)
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var sr sumRow
			if rows.Scan(&sr.label, &sr.pvKwh, &sr.loadKwh, &sr.battChargeKwh, &sr.battDischargeKwh, &sr.gridImportKwh, &sr.hematKwh) == nil {
				totPv += sr.pvKwh
				totLoad += sr.loadKwh
				totCharge += sr.battChargeKwh
				totDis += sr.battDischargeKwh
				totGrid += sr.gridImportKwh
				totHemat += sr.hematKwh
				rowsOut = append(rowsOut, Obj{
					"label": sr.label, "pvKwh": round2(sr.pvKwh), "loadKwh": round2(sr.loadKwh),
					"battChargeKwh": round2(sr.battChargeKwh), "battDischargeKwh": round2(sr.battDischargeKwh),
					"gridImportKwh": round2(sr.gridImportKwh), "hematKwh": round2(sr.hematKwh),
					"hematRp": round2(sr.hematKwh * rate),
				})
			}
		}
		rows.Close()
	default:
		mStart, mEnd := monthBounds(month)
		rows, qerr := s.Pool.Query(ctx,
			`SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh, hemat_kwh, weather_condition
			 FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC`,
			deviceID, mStart.Format("2006-01-02"), mEnd.Format("2006-01-02"))
		if qerr != nil {
			return nil, errDB(qerr)
		}
		for rows.Next() {
			var sr sumRow
			if rows.Scan(&sr.label, &sr.pvKwh, &sr.loadKwh, &sr.battChargeKwh, &sr.battDischargeKwh, &sr.gridImportKwh, &sr.hematKwh, &sr.weather) == nil {
				totPv += sr.pvKwh
				totLoad += sr.loadKwh
				totCharge += sr.battChargeKwh
				totDis += sr.battDischargeKwh
				totGrid += sr.gridImportKwh
				totHemat += sr.hematKwh
				rowsOut = append(rowsOut, Obj{
					"label": sr.label, "day": sr.label, "pvKwh": round2(sr.pvKwh), "loadKwh": round2(sr.loadKwh),
					"battChargeKwh": round2(sr.battChargeKwh), "battDischargeKwh": round2(sr.battDischargeKwh),
					"gridImportKwh": round2(sr.gridImportKwh), "hematKwh": round2(sr.hematKwh),
					"hematRp": round2(sr.hematKwh * rate), "weather": sr.weather,
				})
			}
		}
		rows.Close()
	}

	return resOk(Obj{
		"device": Obj{"id": dev.ID, "name": dev.Name},
		"period": period, "month": month, "day": dayParam, "months": months, "rate": rate,
		"summary": Obj{
			"pvKwh": round2(totPv), "loadKwh": round2(totLoad),
			"battChargeKwh": round2(totCharge), "battDischargeKwh": round2(totDis),
			"gridImportKwh": round2(totGrid), "hematKwh": round2(totHemat),
			"hematRp": round2(totHemat * rate),
		},
		"rows": rowsOut,
	}), nil
}

func getCompareHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	q := r.URL.Query()
	deviceID := q.Get("deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	vis := deviceVisibleTo(user, dev)
	if vis == nil {
		return nil, errNotFound()
	}

	today := jakartaDateOf(time.Now().UTC())
	month := q.Get("month")
	if len(month) != 7 {
		month = today.Format("2006-01")
	}
	vs := q.Get("vs")
	if len(vs) != 7 {
		vs = prevMonthStr(month)
	}

	type cmpRow struct {
		day                   string
		pv, load, grid, hemat float64
	}
	fetchMon := func(m string) ([]cmpRow, Obj, error) {
		ms, me := monthBounds(m)
		rows, err := s.Pool.Query(ctx,
			"SELECT to_char(day, 'YYYY-MM-DD'), pv_kwh, load_kwh, grid_import_kwh, hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
			deviceID, ms.Format("2006-01-02"), me.Format("2006-01-02"))
		if err != nil {
			return nil, nil, err
		}
		defer rows.Close()
		out := []cmpRow{}
		var tpv, tload, tgrid, themat float64
		for rows.Next() {
			var cr cmpRow
			if err := rows.Scan(&cr.day, &cr.pv, &cr.load, &cr.grid, &cr.hemat); err != nil {
				return nil, nil, err
			}
			tpv += cr.pv
			tload += cr.load
			tgrid += cr.grid
			themat += cr.hemat
			out = append(out, cr)
		}
		return out, Obj{
			"month": m, "daysCount": len(out),
			"pvKwh": round2(tpv), "loadKwh": round2(tload), "gridImportKwh": round2(tgrid), "hematKwh": round2(themat),
		}, rows.Err()
	}

	curRows, curSum, err := fetchMon(month)
	if err != nil {
		return nil, errDB(err)
	}
	vsRows, vsSum, err := fetchMon(vs)
	if err != nil {
		return nil, errDB(err)
	}

	curSeries := make([]any, 0, len(curRows))
	for _, x := range curRows {
		curSeries = append(curSeries, Obj{"day": x.day, "pvKwh": round2(x.pv), "loadKwh": round2(x.load), "hematKwh": round2(x.hemat)})
	}
	vsSeries := make([]any, 0, len(vsRows))
	for _, x := range vsRows {
		vsSeries = append(vsSeries, Obj{"day": x.day, "pvKwh": round2(x.pv), "loadKwh": round2(x.load), "hematKwh": round2(x.hemat)})
	}

	return resOk(Obj{
		"device": Obj{"id": vis.ID, "name": vis.Name},
		"current": curSum, "previous": vsSum,
		"currentDays": curSeries, "previousDays": vsSeries,
	}), nil
}

func exportCsvHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	res, ae := getReportsHandler(s, r)
	if ae != nil {
		return nil, ae
	}
	m, _ := res.Body.(Obj)
	rows, _ := m["rows"].([]any)
	period, _ := m["period"].(string)

	var sb strings.Builder
	sb.WriteString("Periode,PV (kWh),Beban (kWh),Cas Baterai (kWh),Pakai Baterai (kWh),Impor PLN (kWh),Hemat (kWh),Estimasi Hemat (Rp)\n")
	for _, it := range rows {
		o, _ := it.(Obj)
		sb.WriteString(fmt.Sprintf("%s,%v,%v,%v,%v,%v,%v,%v\n",
			repCSVEscape(fmt.Sprintf("%v", o["label"])),
			o["pvKwh"], o["loadKwh"], o["battChargeKwh"], o["battDischargeKwh"],
			o["gridImportKwh"], o["hematKwh"], o["hematRp"]))
	}
	return &Res{
		Status:      http.StatusOK,
		ContentType: "text/csv; charset=utf-8",
		Header:      http.Header{"Content-Disposition": []string{fmt.Sprintf(`attachment; filename="beruangkutub-%s.csv"`, period)}},
		Body:        sb.String(),
	}, nil
}

func postReportSendHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	deviceID := jStr(b, "deviceId")
	month := jStr(b, "month")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	if len(month) != 7 {
		month = currentJakartaMonth(time.Now().UTC())
	}
	ctx := r.Context()
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}
	ms, me := monthBounds(month)
	var pv, load, grid, hemat float64
	_ = s.Pool.QueryRow(ctx,
		"SELECT COALESCE(SUM(pv_kwh),0), COALESCE(SUM(load_kwh),0), COALESCE(SUM(grid_import_kwh),0), COALESCE(SUM(hemat_kwh),0) FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3",
		deviceID, ms.Format("2006-01-02"), me.Format("2006-01-02")).Scan(&pv, &load, &grid, &hemat)
	rp := round2(hemat * user.RateRpPerKwh)
	msg := fmt.Sprintf("Laporan Bulanan (%s)\nPV: %.2f kWh\nBeban: %.2f kWh\nPLN: %.2f kWh\nHemat: %.2f kWh (~Rp %.0f)",
		month, round2(pv), round2(load), round2(grid), round2(hemat), rp)
	res := notifyDeviceEvent(ctx, s, deviceID, EVInfo, msg)
	return resOk(Obj{"ok": true, "delivered": res.Delivered, "reason": res.Reason}), nil
}

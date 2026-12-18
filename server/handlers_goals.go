// GET /api/goals, GET /api/goals/year, POST /api/goals â€” khusus Streak & Kalender Streak (tanpa badge).
package main

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"time"

	"github.com/jackc/pgx/v5"
)

func effectiveGoal(ctx context.Context, s *AppState, deviceID string) (float64, bool, error) {
	var userGoal *float64
	err := s.Pool.QueryRow(ctx, "SELECT monthly_kwh FROM device_goals WHERE device_id = $1", deviceID).Scan(&userGoal)
	if err != nil && err != pgx.ErrNoRows {
		return 0, false, err
	}
	if userGoal != nil && *userGoal > 0 {
		return *userGoal, false, nil
	}
	var auto *float64
	_ = s.Pool.QueryRow(ctx,
		"SELECT AVG(m.h) FROM (SELECT date_trunc('month', day) AS mo, SUM(hemat_kwh) AS h "+
			"FROM daily_energy WHERE device_id = $1 "+
			"AND day >= (now() + interval '7 hours')::date - interval '3 months' "+
			"AND day < (now() + interval '7 hours')::date GROUP BY mo) m", deviceID).Scan(&auto)
	v := 30.0
	if auto != nil && *auto > 30.0 {
		v = *auto
	}
	return v, true, nil
}

func getGoalsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	user, errA := requireAuth(s, r)
	if errA != nil {
		return nil, errA
	}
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

	today := jakartaToday()
	monthStr := today.Format("2006-01")
	if m := q.Get("month"); len(m) == 7 {
		monthStr = m
	}
	goalKwh, goalAuto, err := effectiveGoal(ctx, s, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	dailyTarget := goalKwh / 30.0
	start, end := monthBounds(monthStr)

	type dayRow struct {
		day                                       time.Time
		hemat, pv, load, battC, battD, gridImport float64
	}
	var rows []dayRow
	qrows, err := s.Pool.Query(ctx,
		"SELECT day, hemat_kwh, pv_kwh, load_kwh, batt_charge_kwh, batt_discharge_kwh, grid_import_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
		deviceID, start, end)
	if err != nil {
		return nil, errDB(err)
	}
	for qrows.Next() {
		var r dayRow
		if err := qrows.Scan(&r.day, &r.hemat, &r.pv, &r.load, &r.battC, &r.battD, &r.gridImport); err != nil {
			qrows.Close()
			return nil, errDB(err)
		}
		rows = append(rows, r)
	}
	qrows.Close()

	var monthTotal, todayHemat float64
	todayStr := today.Format("2006-01-02")
	for _, r := range rows {
		monthTotal += r.hemat
		if r.day.Format("2006-01-02") == todayStr {
			todayHemat = r.hemat
		}
	}

	type sRow struct {
		day   time.Time
		hemat float64
	}
	var streakRows []sRow
	srQ, err := s.Pool.Query(ctx,
		"SELECT day, hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= (now() + interval '7 hours')::date - INTERVAL '400 days' ORDER BY day ASC",
		deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	for srQ.Next() {
		var sr sRow
		if srQ.Scan(&sr.day, &sr.hemat) == nil {
			streakRows = append(streakRows, sr)
		}
	}
	srQ.Close()

	byDay := map[string]float64{}
	for _, r := range streakRows {
		byDay[r.day.Format("2006-01-02")] = r.hemat
	}
	var streak, bestStreak int64
	cursor := today
	skippedToday := false
	for {
		h, ok := byDay[cursor.Format("2006-01-02")]
		if !ok {
			break
		}
		if h >= dailyTarget {
			streak++
		} else if cursor.Equal(today) && !skippedToday {
			skippedToday = true
		} else {
			break
		}
		cursor = cursor.AddDate(0, 0, -1)
	}
	{
		var run int64
		var prev *time.Time
		for _, r := range streakRows {
			if prev != nil && int64(r.day.Sub(*prev).Hours()/24) != 1 {
				run = 0
			}
			if r.hemat >= dailyTarget {
				run++
				if run > bestStreak {
					bestStreak = run
				}
			} else {
				run = 0
			}
			d := r.day
			prev = &d
		}
	}

	days := []any{}
	for _, r := range rows {
		ratio := 0.0
		if dailyTarget > 0 {
			ratio = r.hemat / dailyTarget
		}
		state := "gray"
		if ratio >= 1.0 {
			state = "green"
		} else if ratio >= 0.8 {
			state = "yellow"
		}
		days = append(days, Obj{
			"day": r.day.Format("2006-01-02"),
			"hematKwh": round2(r.hemat), "pvKwh": round2(r.pv), "loadKwh": round2(r.load),
			"battChargeKwh": round2(r.battC), "battDischargeKwh": round2(r.battD),
			"gridImportKwh": round2(r.gridImport), "targetKwh": round2(dailyTarget),
			"state": state,
		})
	}

	return resOk(Obj{
		"device":         Obj{"id": deviceID, "name": vis.Name},
		"goalKwh":        round2(goalKwh),
		"goalAuto":       goalAuto,
		"dailyTargetKwh": round2(dailyTarget),
		"monthTotalKwh":  round2(monthTotal),
		"todayHematKwh":  round2(todayHemat),
		"streak":         streak,
		"bestStreak":     bestStreak,
		"days":           days,
	}), nil
}

func getGoalsYearHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	user, errA := requireAuth(s, r)
	if errA != nil {
		return nil, errA
	}
	q := r.URL.Query()
	deviceID := q.Get("deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}
	todayYear, _ := strconv.Atoi(jakartaDayString(time.Now().UTC())[0:4])
	year := todayYear
	if v, err := strconv.Atoi(q.Get("year")); err == nil && v >= 2020 && v <= 2100 {
		year = v
	}
	goalKwh, _, err := effectiveGoal(ctx, s, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	dailyTarget := goalKwh / 30.0
	start := time.Date(year, 1, 1, 0, 0, 0, 0, time.UTC)
	end := time.Date(year+1, 1, 1, 0, 0, 0, 0, time.UTC)

	type row struct {
		day   time.Time
		hemat float64
	}
	var rows []row
	qrows, err := s.Pool.Query(ctx,
		"SELECT day, hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
		deviceID, start, end)
	if err != nil {
		return nil, errDB(err)
	}
	for qrows.Next() {
		var it row
		if qrows.Scan(&it.day, &it.hemat) == nil {
			rows = append(rows, it)
		}
	}
	qrows.Close()

	months := []any{}
	for m := 1; m <= 12; m++ {
		ms, me := monthBounds(fmt.Sprintf("%d-%02d", year, m))
		dim := int(me.Sub(ms).Hours() / 24)
		chars := make([]byte, dim)
		for i := range chars {
			chars[i] = '.'
		}
		total := 0.0
		for _, r := range rows {
			if r.day.Before(ms) || !r.day.Before(me) {
				continue
			}
			total += r.hemat
			idx := int(r.day.Sub(ms).Hours() / 24)
			if idx < len(chars) {
				ratio := 0.0
				if dailyTarget > 0 {
					ratio = r.hemat / dailyTarget
				}
				if ratio >= 1.0 {
					chars[idx] = 'g'
				} else if ratio >= 0.8 {
					chars[idx] = 'y'
				} else {
					chars[idx] = 'm'
				}
			}
		}
		months = append(months, Obj{"month": fmt.Sprintf("%d-%02d", year, m), "totalKwh": round2(total), "days": string(chars)})
	}
	return resOk(Obj{"year": year, "goalKwh": round2(goalKwh), "dailyTargetKwh": round2(dailyTarget), "months": months}), nil
}

func postGoalsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	ctx := r.Context()
	user, errA := requireAuth(s, r)
	if errA != nil {
		return nil, errA
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	deviceID := jStr(b, "deviceId")
	if deviceID == "" {
		return nil, errBad("missing_deviceId")
	}
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if deviceVisibleTo(user, dev) == nil {
		return nil, errNotFound()
	}
	if jStr(b, "action") == "reset" {
		_, _ = s.Pool.Exec(ctx, "DELETE FROM device_goals WHERE device_id = $1", deviceID)
		v, _, _ := effectiveGoal(ctx, s, deviceID)
		return resOk(Obj{"ok": true, "goalAuto": true, "monthlyKwh": round2(v)}), nil
	}
	goal, ok := jFloat(b, "monthlyKwh")
	if !ok || goal < 5 || goal > 10000 {
		return nil, errBad("bad_goal")
	}
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO device_goals (device_id, monthly_kwh, updated_at) VALUES ($1,$2,now()) ON CONFLICT (device_id) DO UPDATE SET monthly_kwh = EXCLUDED.monthly_kwh, updated_at = now()",
		deviceID, goal); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"ok": true, "goalAuto": false, "monthlyKwh": round2(goal)}), nil
}

type GamifySnapshot struct {
	GoalKwh, GoalAuto                           any
	DailyTarget, MonthTotal, TodayHemat         float64
	Streak, BestStreak                          int64
	Days                                        []any
}

func gamifySnapshot(ctx context.Context, s *AppState, deviceID string, month *string) (*GamifySnapshot, error) {
	today := jakartaToday()
	monthStr := today.Format("2006-01")
	if month != nil && len(*month) == 7 {
		monthStr = *month
	}
	goalKwh, goalAuto, err := effectiveGoal(ctx, s, deviceID)
	if err != nil {
		return nil, err
	}
	dailyTarget := goalKwh / 30.0
	start, end := monthBounds(monthStr)
	rows, err := s.Pool.Query(ctx,
		"SELECT day, hemat_kwh FROM daily_energy WHERE device_id = $1 AND day >= $2 AND day < $3 ORDER BY day ASC",
		deviceID, start, end)
	if err != nil {
		return nil, err
	}
	days := []any{}
	for rows.Next() {
		var d time.Time
		var h float64
		if rows.Scan(&d, &h) == nil {
			st := "gray"
			if dailyTarget > 0 && h/dailyTarget >= 1.0 {
				st = "green"
			} else if dailyTarget > 0 && h/dailyTarget >= 0.8 {
				st = "yellow"
			}
			days = append(days, Obj{"day": d.Format("2006-01-02"), "state": st})
		}
	}
	rows.Close()
	return &GamifySnapshot{GoalKwh: goalKwh, GoalAuto: goalAuto, DailyTarget: dailyTarget, Days: days}, nil
}

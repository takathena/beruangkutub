package main

import (
	"context"
	"encoding/json"
	"math"
	"sort"
	"time"
)

type HealthComponents struct {
	Capacity    float64 `json:"capacity"`
	Balance     float64 `json:"balance"`
	Temperature float64 `json:"temperature"`
	Cycles      float64 `json:"cycles"`
	Protection  float64 `json:"protection"`
}

type HealthResult struct {
	Score           int              `json:"score"`
	Grade           string           `json:"grade"`
	Components      HealthComponents `json:"components"`
	SohSlopePerYear float64          `json:"sohSlopePerYear"`
	SohR2           float64          `json:"sohR2"`
	EolDate         *string          `json:"eolDate"`
	Confidence      string           `json:"confidence"`
	DaysOfData      int              `json:"daysOfData"`
}

func clampF(v, lo, hi float64) float64 {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

func computeHealthScoreFromInputs(soh float64, cellDiffP95 float64, tempOver45Pct float64, cycles int, protectionCount int, sohDaily []float64, today time.Time) HealthResult {
	capScore := clampF((soh-60.0)*2.5, 0, 100)
	balScore := clampF(100.0*(100.0-cellDiffP95)/80.0, 0, 100)
	tempScore := clampF(100.0*(5.0-tempOver45Pct)/5.0, 0, 100)
	cycScore := clampF(100.0*(1.0-float64(cycles)/3500.0), 0, 100)
	protScore := clampF(100.0-float64(protectionCount)*20.0, 0, 100)

	score := int(math.Round((40.0*capScore + 20.0*balScore + 15.0*tempScore + 15.0*cycScore + 10.0*protScore) / 100.0))
	grade := "kritis"
	if score >= 80 {
		grade = "baik"
	} else if score >= 60 {
		grade = "perlu_perhatian"
	}

	days := len(sohDaily)
	slopePerDay, r2, intercept := linearRegression(sohDaily)
	slopePerYear := math.Round(slopePerDay*365.25*100.0) / 100.0
	r2 = math.Round(r2*1000.0) / 1000.0

	confidence := "rendah"
	if days >= 180 && r2 >= 0.7 {
		confidence = "tinggi"
	} else if days >= 90 && r2 >= 0.5 {
		confidence = "sedang"
	}

	var eolDate *string
	if days >= 90 && slopePerDay < 0 {
		// y = intercept + slopePerDay * x; solve for y = 80
		// current x is days - 1
		currentSohPred := intercept + slopePerDay*float64(days-1)
		if currentSohPred > 80.0 {
			daysTo80 := (80.0 - currentSohPred) / slopePerDay
			if daysTo80 > 0 && daysTo80 < 36500 {
				dt := today.Add(time.Duration(daysTo80*24) * time.Hour).Format("2006-01-02")
				eolDate = &dt
			}
		} else {
			dt := today.Format("2006-01-02")
			eolDate = &dt
		}
	}

	return HealthResult{
		Score: score,
		Grade: grade,
		Components: HealthComponents{
			Capacity:    math.Round(capScore*10.0) / 10.0,
			Balance:     math.Round(balScore*10.0) / 10.0,
			Temperature: math.Round(tempScore*10.0) / 10.0,
			Cycles:      math.Round(cycScore*10.0) / 10.0,
			Protection:  math.Round(protScore*10.0) / 10.0,
		},
		SohSlopePerYear: slopePerYear,
		SohR2:           r2,
		EolDate:         eolDate,
		Confidence:      confidence,
		DaysOfData:      days,
	}
}

func linearRegression(ys []float64) (slope, r2, intercept float64) {
	n := float64(len(ys))
	if len(ys) < 2 {
		if len(ys) == 1 {
			return 0, 0, ys[0]
		}
		return 0, 0, 100
	}
	var sumX, sumY, sumXY, sumXX float64
	for i, y := range ys {
		x := float64(i)
		sumX += x
		sumY += y
		sumXY += x * y
		sumXX += x * x
	}
	denom := n*sumXX - sumX*sumX
	if math.Abs(denom) < 1e-9 {
		return 0, 0, sumY / n
	}
	slope = (n*sumXY - sumX*sumY) / denom
	meanY := sumY / n
	meanX := sumX / n
	intercept = meanY - slope*meanX

	var ssTot, ssRes float64
	for i, y := range ys {
		pred := intercept + slope*float64(i)
		ssTot += (y - meanY) * (y - meanY)
		ssRes += (y - pred) * (y - pred)
	}
	if ssTot < 1e-9 {
		return slope, 0, intercept
	}
	r2 = clampF(1.0-ssRes/ssTot, 0, 1)
	return slope, r2, intercept
}

func computeModuleHealthForDate(ctx context.Context, s *AppState, moduleID, deviceID string, dayT time.Time) (*HealthResult, error) {
	var soh float64
	var cycles int
	err := s.Pool.QueryRow(ctx, "SELECT COALESCE(soh, 100), COALESCE(cycles, 0) FROM battery_latest WHERE module_id = $1", moduleID).Scan(&soh, &cycles)
	if err != nil {
		// Fallback to battery_daily
		_ = s.Pool.QueryRow(ctx, "SELECT COALESCE(soh_avg, 100), COALESCE(cycles_max, 0) FROM battery_daily WHERE module_id = $1 AND day <= $2 ORDER BY day DESC LIMIT 1", moduleID, dayT).Scan(&soh, &cycles)
	}

	// 7-day 95th percentile cell_diff_mv from battery_samples
	var diffs []float64
	rows, err := s.Pool.Query(ctx,
		"SELECT cell_diff_mv FROM battery_samples WHERE module_id = $1 AND ts >= $2::timestamptz - interval '7 days' AND ts <= $2::timestamptz + interval '1 day' AND cell_diff_mv IS NOT NULL",
		moduleID, dayT)
	if err == nil {
		for rows.Next() {
			var v float64
			if rows.Scan(&v) == nil {
				diffs = append(diffs, v)
			}
		}
		rows.Close()
	}
	p95 := 0.0
	if len(diffs) > 0 {
		sort.Float64s(diffs)
		idx := int(math.Ceil(0.95*float64(len(diffs)))) - 1
		if idx < 0 {
			idx = 0
		}
		if idx >= len(diffs) {
			idx = len(diffs) - 1
		}
		p95 = diffs[idx]
	}

	// 30-day % of samples with temp_max_c > 45
	var totalTemp, hotTemp int64
	_ = s.Pool.QueryRow(ctx,
		"SELECT COUNT(1), COUNT(1) FILTER (WHERE temp_max_c > 45.0) FROM battery_samples WHERE module_id = $1 AND ts >= $2::timestamptz - interval '30 days' AND ts <= $2::timestamptz + interval '1 day' AND temp_max_c IS NOT NULL",
		moduleID, dayT).Scan(&totalTemp, &hotTemp)
	tempOver45Pct := 0.0
	if totalTemp > 0 {
		tempOver45Pct = float64(hotTemp) * 100.0 / float64(totalTemp)
	}

	// 90-day protection alarm count
	var protCount int
	_ = s.Pool.QueryRow(ctx,
		"SELECT COUNT(1) FROM battery_alarm_events WHERE module_id = $1 AND kind = 'protection' AND raised_at >= $2::timestamptz - interval '90 days'",
		moduleID, dayT).Scan(&protCount)

	// 180-day daily SOH series
	var sohSeries []float64
	sRows, err := s.Pool.Query(ctx,
		"SELECT soh_avg FROM battery_daily WHERE module_id = $1 AND day <= $2 AND day >= $2 - 180 AND soh_avg IS NOT NULL ORDER BY day ASC",
		moduleID, dayT)
	if err == nil {
		for sRows.Next() {
			var v float64
			if sRows.Scan(&v) == nil {
				sohSeries = append(sohSeries, v)
			}
		}
		sRows.Close()
	}

	res := computeHealthScoreFromInputs(soh, p95, tempOver45Pct, cycles, protCount, sohSeries, dayT)
	compB, _ := json.Marshal(res.Components)
	var eolArg any
	if res.EolDate != nil {
		eolArg = *res.EolDate
	}
	_, err = s.Pool.Exec(ctx,
		`INSERT INTO battery_health (module_id, device_id, day, score, grade, components, soh_slope_per_year, soh_r2, eol_date, confidence, updated_at)
		 VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9::date,$10,now())
		 ON CONFLICT (module_id, day) DO UPDATE SET
			score = EXCLUDED.score, grade = EXCLUDED.grade, components = EXCLUDED.components,
			soh_slope_per_year = EXCLUDED.soh_slope_per_year, soh_r2 = EXCLUDED.soh_r2,
			eol_date = EXCLUDED.eol_date, confidence = EXCLUDED.confidence, updated_at = now()`,
		moduleID, deviceID, dayT, res.Score, res.Grade, string(compB), res.SohSlopePerYear, res.SohR2, eolArg, res.Confidence)
	return &res, err
}

func jobComputeBatteryHealth(ctx context.Context, s *AppState) error {
	rows, err := s.Pool.Query(ctx, "SELECT id, device_id FROM battery_modules WHERE is_active = true")
	if err != nil {
		return err
	}
	type modRef struct{ id, devID string }
	var mods []modRef
	for rows.Next() {
		var m modRef
		if rows.Scan(&m.id, &m.devID) == nil {
			mods = append(mods, m)
		}
	}
	rows.Close()
	todayStr := jakartaDayString(time.Now().UTC())
	dayT, _ := parseDate(todayStr)
	for _, m := range mods {
		_, _ = computeModuleHealthForDate(ctx, s, m.id, m.devID, dayT)
	}
	return nil
}

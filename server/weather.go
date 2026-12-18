// Cuaca BMKG ONLY (tanpa Open-Meteo). Menyimpan weather_desc asli dari BMKG
// serta slug kondisi agar tiap kondisi cuaca bisa dipasangkan GIF khusus.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

func bmkgCondition(code int, desc string) string {
	switch code {
	case 0, 1:
		return "clear"
	case 2:
		return "partly"
	case 3, 4, 5, 10, 45:
		return "cloudy"
	case 60, 61, 63, 80, 95, 97:
		return "rain"
	}
	low := strings.ToLower(desc)
	if strings.Contains(low, "hujan") || strings.Contains(low, "petir") {
		return "rain"
	} else if strings.Contains(low, "cerah berawan") {
		return "partly"
	} else if strings.Contains(low, "cerah") {
		return "clear"
	}
	return "cloudy"
}

// bmkgSlug mengubah teks deskripsi BMKG (mis. "Hujan Petir", "Cerah Berawan", "Berangin")
// menjadi slug nama file GIF (mis. "hujan-petir", "cerah-berawan", "berangin").
func bmkgSlug(desc string) string {
	s := strings.ToLower(strings.TrimSpace(desc))
	var b strings.Builder
	prevDash := false
	for _, r := range s {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
			prevDash = false
		} else if !prevDash {
			b.WriteByte('-')
			prevDash = true
		}
	}
	out := strings.Trim(b.String(), "-")
	if out == "" {
		return "berawan"
	}
	return out
}

type wxAdm4Point struct {
	code string
	lat  float64
	lon  float64
}

var (
	wxAdm4Once sync.Once
	wxAdm4Pts  []wxAdm4Point
)

func wxLoadAdm4() []wxAdm4Point {
	candidates := []string{"adm4.csv"}
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), "adm4.csv"))
	}
	for _, path := range candidates {
		f, err := os.Open(path)
		if err != nil {
			continue
		}
		pts := make([]wxAdm4Point, 0, 82500)
		sc := bufio.NewScanner(f)
		sc.Buffer(make([]byte, 64*1024), 1024*1024)
		for sc.Scan() {
			parts := strings.SplitN(sc.Text(), ",", 3)
			if len(parts) < 3 {
				continue
			}
			lat, err1 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
			lon, err2 := strconv.ParseFloat(strings.TrimSpace(parts[2]), 64)
			if err1 != nil || err2 != nil {
				continue
			}
			pts = append(pts, wxAdm4Point{code: parts[0], lat: lat, lon: lon})
		}
		f.Close()
		if len(pts) > 0 {
			return pts
		}
	}
	return nil
}

func wxNearestAdm4(lat, lon float64) (string, bool) {
	wxAdm4Once.Do(func() { wxAdm4Pts = wxLoadAdm4() })
	if len(wxAdm4Pts) == 0 {
		return "", false
	}
	cosLat := math.Cos(lat * math.Pi / 180.0)
	bestIdx := 0
	bestD2 := math.Inf(1)
	for i, p := range wxAdm4Pts {
		dlat := p.lat - lat
		dlon := (p.lon - lon) * cosLat
		d2 := dlat*dlat + dlon*dlon
		if d2 < bestD2 {
			bestD2 = d2
			bestIdx = i
		}
	}
	return wxAdm4Pts[bestIdx].code, true
}

func wxParseLocKey(locKeyStr string) (float64, float64, bool) {
	parts := strings.SplitN(locKeyStr, ",", 2)
	if len(parts) != 2 {
		return 0, 0, false
	}
	lat, e1 := strconv.ParseFloat(strings.TrimSpace(parts[0]), 64)
	lon, e2 := strconv.ParseFloat(strings.TrimSpace(parts[1]), 64)
	return lat, lon, e1 == nil && e2 == nil
}

func wxGetJSON(ctx context.Context, s *AppState, rawURL string) (any, bool) {
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, rawURL, nil)
	if err != nil {
		return nil, false
	}
	req.Header.Set("User-Agent", "BeruangKutub/1.0 (+https://github.com/takathena/beruangkutub)")
	resp, err := s.HTTP.Do(req)
	if err != nil {
		return nil, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != 200 {
		return nil, false
	}
	var out any
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, false
	}
	return out, true
}

type wxBmkgStep struct {
	ts   time.Time
	t    float64
	tcc  float64
	tp   float64
	hu   float64
	ws   float64
	cond string
	desc string
}

func wxTruncHours(d time.Duration) float64 { return float64(int64(d / time.Hour)) }

func refreshWeather(s *AppState, locKeyStr string) bool {
	lat, lon, ok := wxParseLocKey(locKeyStr)
	if !ok {
		return false
	}
	code, found := wxNearestAdm4(lat, lon)
	if !found {
		return false
	}
	ctx := context.Background()
	rawURL := fmt.Sprintf("https://api.bmkg.go.id/publik/prakiraan-cuaca?adm4=%s", code)
	raw, ok := wxGetJSON(ctx, s, rawURL)
	if !ok {
		return false
	}
	data, _ := raw.(map[string]any)
	if data == nil {
		return false
	}
	var steps []wxBmkgStep
	daysArr, _ := data["data"].([]any)
	for _, day := range daysArr {
		dayObj, _ := day.(map[string]any)
		cuacaArr, _ := dayObj["cuaca"].([]any)
		for _, g := range cuacaArr {
			grpArr, _ := g.([]any)
			for _, sv := range grpArr {
				st, _ := sv.(map[string]any)
				if st == nil {
					continue
				}
				dt, _ := st["local_datetime"].(string)
				ts, err := time.Parse("2006-01-02 15:04:05", dt)
				if err != nil {
					continue
				}
				desc, _ := st["weather_desc"].(string)
				desc = strings.TrimSpace(desc)
				if desc == "" {
					desc = "Berawan"
				}
				num := func(k string) float64 {
					f, _ := numFloat(st[k])
					return f
				}
				steps = append(steps, wxBmkgStep{
					ts: ts, t: num("t"), tcc: num("tcc"), tp: num("tp"), hu: num("hu"), ws: num("ws"),
					cond: bmkgCondition(int(num("weather")), desc), desc: desc,
				})
			}
		}
	}
	if len(steps) == 0 {
		return false
	}
	sort.SliceStable(steps, func(i, j int) bool { return steps[i].ts.Before(steps[j].ts) })
	deduped := steps[:1]
	for _, st := range steps[1:] {
		if !st.ts.Equal(deduped[len(deduped)-1].ts) {
			deduped = append(deduped, st)
		}
	}
	steps = deduped

	todayStr := jakartaDayString(time.Now().UTC())
	byDay := map[string][]*wxBmkgStep{}
	var dayKeys []string
	for i := range steps {
		key := steps[i].ts.Format("2006-01-02")
		if _, seen := byDay[key]; !seen {
			dayKeys = append(dayKeys, key)
		}
		byDay[key] = append(byDay[key], &steps[i])
	}
	sort.Strings(dayKeys)
	for _, day := range dayKeys {
		ss := byDay[day]
		n := float64(len(ss))
		tmin, tmax := math.Inf(1), math.Inf(-1)
		var cloudSum, precip, humSum, windMax float64
		descCounts := map[string]int{}
		for _, st := range ss {
			tmin = math.Min(tmin, st.t)
			tmax = math.Max(tmax, st.t)
			cloudSum += st.tcc
			precip += st.tp
			humSum += st.hu
			windMax = math.Max(windMax, st.ws)
			descCounts[st.desc]++
		}
		domCond, bestC := "clear", 0
		for _, c := range []string{"clear", "partly", "cloudy", "rain"} {
			cnt := 0
			for _, st := range ss {
				if st.cond == c {
					cnt++
				}
			}
			if cnt >= bestC {
				bestC = cnt
				domCond = c
			}
		}
		domDesc, bestD := ss[0].desc, 0
		for d, cnt := range descCounts {
			if cnt > bestD {
				bestD = cnt
				domDesc = d
			}
		}
		_, _ = s.Pool.Exec(ctx,
			`INSERT INTO weather_days (id, loc_key, day, cloud_pct, condition, bmkg_desc, temp_min_c, temp_max_c, humidity, wind_kph, precip_mm, forecast, updated_at)
			 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
			 ON CONFLICT (loc_key, day) DO UPDATE SET
			   cloud_pct=EXCLUDED.cloud_pct, condition=EXCLUDED.condition, bmkg_desc=EXCLUDED.bmkg_desc,
			   temp_min_c=EXCLUDED.temp_min_c, temp_max_c=EXCLUDED.temp_max_c, humidity=EXCLUDED.humidity,
			   wind_kph=EXCLUDED.wind_kph, precip_mm=EXCLUDED.precip_mm, forecast=EXCLUDED.forecast, updated_at=now()`,
			genID(), locKeyStr, day, jsRound(cloudSum/n), domCond, domDesc, tmin, tmax, jsRound(humSum/n), jsRound(windMax*36.0)/10.0, precip, day > todayStr)
	}

	cur := steps[0].ts
	last := steps[len(steps)-1].ts
	for !cur.After(last) {
		i := 0
		for j := len(steps) - 1; j >= 0; j-- {
			if !steps[j].ts.After(cur) {
				i = j
				break
			}
		}
		temp := steps[i].t
		if i+1 < len(steps) {
			a, b := steps[i], steps[i+1]
			span := wxTruncHours(b.ts.Sub(a.ts))
			frac := 0.0
			if span > 0 {
				frac = wxTruncHours(cur.Sub(a.ts)) / span
			}
			temp = a.t + (b.t-a.t)*frac
		}
		st := steps[i]
		_, _ = s.Pool.Exec(ctx,
			`INSERT INTO weather_hourly (loc_key, hour_ts, temp_c, cloud_pct, precip_mm, condition, bmkg_desc, updated_at)
			 VALUES ($1,$2::timestamp,$3,$4,$5,$6,$7,now())
			 ON CONFLICT (loc_key, hour_ts) DO UPDATE SET
			   temp_c=EXCLUDED.temp_c, cloud_pct=EXCLUDED.cloud_pct, precip_mm=EXCLUDED.precip_mm,
			   condition=EXCLUDED.condition, bmkg_desc=EXCLUDED.bmkg_desc, updated_at=now()`,
			locKeyStr, cur.Format("2006-01-02 15:04:05"), jsRound(temp*10.0)/10.0, jsRound(st.tcc), st.tp, st.cond, st.desc)
		cur = cur.Add(time.Hour)
	}
	_, _ = s.Pool.Exec(ctx, "DELETE FROM weather_hourly WHERE loc_key = $1 AND hour_ts < now() - interval '2 days'", locKeyStr)
	_, _ = s.Pool.Exec(ctx,
		"UPDATE weather_days wd SET temp_min_c = h.hmn, temp_max_c = h.hmx FROM (SELECT min(temp_c) AS hmn, max(temp_c) AS hmx FROM weather_hourly WHERE loc_key = $1 AND hour_ts::date = $2::date) h WHERE wd.loc_key = $1 AND wd.day = $2 AND h.hmn IS NOT NULL",
		locKeyStr, todayStr)
	return true
}

func refreshAllWeather(s *AppState) int {
	ctx := context.Background()
	rows, err := s.Pool.Query(ctx, "SELECT DISTINCT loc_key FROM devices WHERE loc_key IS NOT NULL AND loc_key <> ''")
	if err != nil {
		return 0
	}
	var keys []string
	for rows.Next() {
		var k string
		if rows.Scan(&k) == nil {
			keys = append(keys, k)
		}
	}
	rows.Close()
	ok := 0
	for _, k := range keys {
		if refreshWeather(s, k) {
			ok++
		}
	}
	return ok
}

// Pencarian wilayah Indonesia via OpenStreetMap Nominatim (tanpa Open-Meteo).
func geocode(s *AppState, q string) Obj {
	rawURL := "https://nominatim.openstreetmap.org/search?q=" + url.QueryEscape(q) + "&countrycodes=id&format=jsonv2&limit=6"
	raw, ok := wxGetJSON(context.Background(), s, rawURL)
	if !ok {
		return Obj{"results": []any{}}
	}
	arr, _ := raw.([]any)
	results := make([]any, 0, len(arr))
	for _, it := range arr {
		m, _ := it.(map[string]any)
		if m == nil {
			continue
		}
		latS, _ := m["lat"].(string)
		lonS, _ := m["lon"].(string)
		lat, e1 := strconv.ParseFloat(latS, 64)
		lon, e2 := strconv.ParseFloat(lonS, 64)
		if e1 != nil || e2 != nil {
			continue
		}
		disp, _ := m["display_name"].(string)
		name, _ := m["name"].(string)
		if name == "" {
			name = strings.Split(disp, ",")[0]
		}
		results = append(results, Obj{
			"id": m["place_id"], "name": name, "lat": lat, "lon": lon, "label": disp,
		})
	}
	return Obj{"results": results}
}

var (
	regCacheMu sync.Mutex
	regCache   = map[string]struct {
		exp  time.Time
		data []any
	}{}
)

// regionsLookup mengambil daftar wilayah Indonesia berjenjang (provinsi -> kab/kota -> kecamatan -> desa)
// dari wilayah.id dan melakukan lookup koordinat persis dari adm4.csv BMKG.
func regionsLookup(s *AppState, level, code string) Obj {
	if level == "resolve" && code != "" {
		pts := wxLoadAdm4()
		for _, pt := range pts {
			if pt.code == code {
				return Obj{"ok": true, "code": pt.code, "lat": pt.lat, "lon": pt.lon, "exact": true}
			}
		}
		// Fallback prefix match (kecamatan / kabupaten)
		prefix := code + "."
		for _, pt := range pts {
			if strings.HasPrefix(pt.code, prefix) {
				return Obj{"ok": true, "code": pt.code, "lat": pt.lat, "lon": pt.lon, "exact": false}
			}
		}
		return Obj{"ok": false}
	}

	var path string
	switch level {
	case "", "provinces":
		path = "provinces.json"
	case "regencies":
		if code == "" {
			return Obj{"items": []any{}}
		}
		path = "regencies/" + url.PathEscape(code) + ".json"
	case "districts":
		if code == "" {
			return Obj{"items": []any{}}
		}
		path = "districts/" + url.PathEscape(code) + ".json"
	case "villages":
		if code == "" {
			return Obj{"items": []any{}}
		}
		path = "villages/" + url.PathEscape(code) + ".json"
	default:
		return Obj{"items": []any{}}
	}

	regCacheMu.Lock()
	if c, ok := regCache[path]; ok && time.Now().Before(c.exp) {
		items := c.data
		regCacheMu.Unlock()
		return Obj{"items": items}
	}
	regCacheMu.Unlock()

	rawURL := "https://wilayah.id/api/" + path
	raw, ok := wxGetJSON(context.Background(), s, rawURL)
	if !ok {
		return Obj{"items": []any{}}
	}
	m, _ := raw.(map[string]any)
	arr, _ := m["data"].([]any)
	items := make([]any, 0, len(arr))
	for _, it := range arr {
		row, _ := it.(map[string]any)
		if row == nil {
			continue
		}
		items = append(items, Obj{
			"code": row["code"],
			"name": row["name"],
		})
	}
	if len(items) > 0 {
		regCacheMu.Lock()
		regCache[path] = struct {
			exp  time.Time
			data []any
		}{exp: time.Now().Add(24 * time.Hour), data: items}
		regCacheMu.Unlock()
	}
	return Obj{"items": items}
}

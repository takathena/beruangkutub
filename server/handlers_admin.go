// Admin, Onboarding Device (masa aktif hari manual), Users, Profiles, Audit, Settings, Notification Prefs, Impersonate.
package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

func admAudit(ctx context.Context, s *AppState, auditUserID string, deviceID *string, action string, target, oldVal, newVal, status, detail *string) {
	audit(ctx, s.Pool, AuditEntry{
		DeviceID: deviceID, UserID: &auditUserID, Actor: "admin", Action: action,
		Target: target, OldVal: oldVal, NewVal: newVal, Status: status, Detail: detail,
	})
}

func admAlert(ctx context.Context, s *AppState, deviceID, typ, sev, msg string) {
	_, _ = s.Pool.Exec(ctx,
		"INSERT INTO alerts (id, device_id, type, severity, message) VALUES ($1,$2,$3,$4,$5)",
		genID(), deviceID, typ, sev, msg)
}

func admDeviceJSON(d *DeviceFull, now time.Time) any {
	if d == nil {
		return nil
	}
	var lastSeen any
	if d.LastSeenAt != nil {
		lastSeen = iso(*d.LastSeenAt)
	}
	return Obj{
		"id": d.ID, "name": d.Name, "serial": d.Serial, "profileKey": d.ProfileKey,
		"deviceType": d.DeviceType, "parentDeviceId": d.ParentDeviceID, "expectedModules": d.ExpectedModules,
		"ratedW": d.RatedW,
		"location": d.Location, "lat": d.Lat, "lon": d.Lon, "imageUrl": d.ImageURL,
		"status":     d.Status,
		"lastSeenAt": lastSeen,
		"createdAt":  iso(d.CreatedAt),
		"owner":      devOwnerObj(d),
		"access":     deviceAccessObj(d, now),
	}
}

// GET /api/admin
func getAdminHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAdmin(s, r); e != nil {
		return nil, e
	}
	ctx := r.Context()
	q := r.URL.Query()

	if q.Has("audit") {
		limit := clamp(int64(atoiDef(q.Get("limit"), 50)), 1, 500)
		sqlStr := "SELECT id, device_id, actor, action, target, old_val, new_val, status, detail, ts FROM audits WHERE 1=1"
		var binds []any
		n := 0
		if v := q.Get("deviceId"); v != "" {
			n++
			sqlStr += fmt.Sprintf(" AND device_id = $%d", n)
			binds = append(binds, v)
		}
		if v := q.Get("actor"); v != "" {
			n++
			sqlStr += fmt.Sprintf(" AND actor LIKE $%d", n)
			binds = append(binds, "%"+v+"%")
		}
		if v := q.Get("action"); v != "" {
			n++
			sqlStr += fmt.Sprintf(" AND action = $%d", n)
			binds = append(binds, v)
		}
		if v := q.Get("q"); v != "" {
			n++
			sqlStr += fmt.Sprintf(" AND (detail ILIKE $%d OR target ILIKE $%d OR new_val ILIKE $%d)", n, n, n)
			binds = append(binds, "%"+v+"%")
		}
		sqlStr += fmt.Sprintf(" ORDER BY ts DESC LIMIT %d", limit)
		rows, err := s.Pool.Query(ctx, sqlStr, binds...)
		if err != nil {
			return nil, errDB(err)
		}
		out := []any{}
		for rows.Next() {
			var id, actor, action, status string
			var devID, target, oldVal, newVal, detail *string
			var ts time.Time
			if err := rows.Scan(&id, &devID, &actor, &action, &target, &oldVal, &newVal, &status, &detail, &ts); err != nil {
				rows.Close()
				return nil, errDB(err)
			}
			out = append(out, Obj{
				"id": id, "deviceId": devID, "actor": actor, "action": action,
				"target": target, "oldVal": oldVal, "newVal": newVal, "status": status, "detail": detail, "ts": iso(ts),
			})
		}
		rows.Close()
		return resOk(Obj{"audit": out}), nil
	}

	users, _ := queryCount(ctx, s.Pool, "SELECT COUNT(1) FROM users WHERE is_active = true")
	devices, _ := queryCount(ctx, s.Pool, "SELECT COUNT(1) FROM devices")
	activeDevices, _ := queryCount(ctx, s.Pool, "SELECT COUNT(1) FROM devices WHERE NOT is_disabled AND (expires_at IS NULL OR expires_at > now())")
	inactiveDevices, _ := queryCount(ctx, s.Pool, "SELECT COUNT(1) FROM devices WHERE is_disabled OR (expires_at IS NOT NULL AND expires_at <= now())")
	onlineDevices, _ := queryCount(ctx, s.Pool, "SELECT COUNT(1) FROM devices WHERE status = 'online'")

	expiring := []any{}
	rows, err := s.Pool.Query(ctx,
		"SELECT id, name, expires_at FROM devices WHERE NOT is_disabled AND expires_at IS NOT NULL AND expires_at <= now() + interval '14 days' ORDER BY expires_at ASC LIMIT 20")
	if err == nil {
		now := time.Now().UTC()
		for rows.Next() {
			var id, name string
			var exp time.Time
			if rows.Scan(&id, &name, &exp) == nil {
				dl := int64((exp.Sub(now).Hours() + 23.99) / 24.0)
				if dl < 0 {
					dl = 0
				}
				expiring = append(expiring, Obj{"deviceId": id, "deviceName": name, "expiresAt": iso(exp), "daysLeft": dl})
			}
		}
		rows.Close()
	}

	return resOk(Obj{
		"counts": Obj{
			"users": users, "devices": devices, "onlineDevices": onlineDevices,
			"activeDevices": activeDevices, "inactiveDevices": inactiveDevices,
		},
		"expiring": expiring,
	}), nil
}

// POST /api/admin
func postAdminHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	b, err := decodeObj(r)
	if err != nil {
		return nil, errBad("bad_json")
	}
	switch jStr(b, "action") {
	case "onboard":
		return admOnboardHandler(s, r, admin, b)
	case "extend-device":
		return admExtendDeviceHandler(s, r, admin, b)
	case "toggle-device":
		return admToggleDeviceHandler(s, r, admin, b)
	case "delete-device":
		return admDeleteDeviceHandler(s, r, admin, b)
	case "reveal-token":
		return admRevealTokenHandler(s, r, admin, b)
	case "regenerate-token":
		return admRegenerateTokenHandler(s, r, admin, b)
	case "assign-device":
		return admAssignDeviceHandler(s, r, admin, b)
	case "update-device":
		return admUpdateDeviceHandler(s, r, admin, b)
	case "set-device-location":
		return admSetDeviceLocationHandler(s, r, admin, b)
	case "profile-create":
		return admProfileSaveHandler(s, r, admin, b, true)
	case "profile-update":
		return admProfileSaveHandler(s, r, admin, b, false)
	case "profile-delete":
		return admProfileDeleteHandler(s, r, admin, b)
	case "create-user":
		return admCreateUserHandler(s, r, admin, b)
	case "reset-password":
		return admResetPasswordHandler(s, r, admin, b)
	case "set-user-active":
		return admSetUserActiveHandler(s, r, admin, b)
	case "update-user":
		return admUpdateUserHandler(s, r, admin, b)
	case "update-settings":
		return admUpdateSettingsHandler(s, r, admin, b)
	case "test-admin-telegram":
		return admTestAdminTelegramHandler(s, r, admin, b)
	}
	return nil, errBad("unknown_action")
}

func admOnboardHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	name := strings.TrimSpace(jStr(b, "name"))
	profileKey := jStr(b, "profileKey")
	if name == "" || profileKey == "" {
		return nil, errBad("missing_fields")
	}
	var serial, location, owner, lk *string
	if sp := jStrPtr(b, "serial"); sp != nil && strings.TrimSpace(*sp) != "" {
		v := strings.TrimSpace(*sp)
		serial = &v
	}
	if sp := jStrPtr(b, "location"); sp != nil && strings.TrimSpace(*sp) != "" {
		v := strings.TrimSpace(*sp)
		location = &v
	}
	if sp := jStrPtr(b, "ownerUserId"); sp != nil && strings.TrimSpace(*sp) != "" {
		v := strings.TrimSpace(*sp)
		owner = &v
	}
	var lat, lon *float64
	if f, ok := jFloat(b, "lat"); ok {
		lat = &f
	}
	if f, ok := jFloat(b, "lon"); ok {
		lon = &f
	}
	if lat != nil && lon != nil {
		k := locKey(*lat, *lon)
		lk = &k
	}
	if serial != nil {
		if ex, _ := queryStrPtr(ctx, s.Pool, "SELECT id FROM devices WHERE serial = $1", *serial); ex != nil {
			return nil, newApiError(http.StatusConflict, "serial_exists")
		}
	}

	var profType string
	if err := s.Pool.QueryRow(ctx, "SELECT device_type FROM profiles WHERE key = $1", profileKey).Scan(&profType); err != nil {
		return nil, errBad("invalid_profile")
	}
	if reqType := strings.TrimSpace(jStr(b, "deviceType")); reqType != "" && reqType != profType {
		return nil, errBad("profile_device_type_mismatch")
	}

	var parentID *string
	if sp := jStrPtr(b, "parentDeviceId"); sp != nil && strings.TrimSpace(*sp) != "" {
		v := strings.TrimSpace(*sp)
		parentID = &v
	}
	expectedModules := 0
	if profType == "battery" {
		if emF, ok := jFloat(b, "expectedModules"); ok {
			expectedModules = int(emF)
		}
		if expectedModules < 1 || expectedModules > 25 {
			return nil, errBad("invalid_expected_modules")
		}
		if parentID != nil {
			parent, perr := fetchDevice(ctx, s.Pool, *parentID)
			if perr != nil {
				return nil, errDB(perr)
			}
			if parent == nil || parent.DeviceType != "inverter" {
				return nil, errBad("invalid_parent_device")
			}
			ownerVal := ptrVal(owner)
			parentOwnerVal := ptrVal(parent.OwnerUserID)
			if ownerVal != parentOwnerVal {
				return nil, errBad("parent_owner_mismatch")
			}
		}
	} else {
		parentID = nil
	}

	// Masa aktif fleksibel dalam hari (input angka manual dari form admin; <=0 berarti tanpa batas)
	var expiresAt *time.Time
	if daysF, ok := jFloat(b, "activeDays"); ok && daysF > 0 {
		days := int64(daysF)
		if days > 36500 {
			days = 36500
		}
		t := time.Now().UTC().Add(time.Duration(days) * 24 * time.Hour)
		expiresAt = &t
	}

	// Daya rating inverter (watt), opsional — dipakai untuk % beban vs rating di dashboard.
	ratedW := 0
	if rwF, ok := jFloat(b, "ratedW"); ok {
		rw := int(rwF)
		if rw < 0 || rw > 10000000 {
			return nil, errBad("invalid_rated_w")
		}
		ratedW = rw
	}

	token := genDeviceToken()
	deviceID := genID()
	if _, err := s.Pool.Exec(ctx,
		`INSERT INTO devices (id, name, serial, token_hash, token_enc, profile_key, device_type, parent_device_id, expected_modules, rated_w, location, lat, lon, loc_key, owner_user_id, status, is_disabled, expires_at)
		 VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,'offline',false,$16)`,
		deviceID, name, ptrVal(serial), sha256Hex(token), encryptToken(s.Cfg.AppSecret, token),
		profileKey, profType, ptrVal(parentID), expectedModules, ratedW, ptrVal(location), ptrVal(lat), ptrVal(lon), ptrVal(lk), ptrVal(owner), ptrVal(expiresAt)); err != nil {
		return nil, errDB(err)
	}
	_, _ = s.Pool.Exec(ctx, "INSERT INTO device_settings (device_id, values) VALUES ($1, '{}')", deviceID)
	if profType == "battery" {
		_, _ = s.Pool.Exec(ctx, "INSERT INTO battery_gateway (device_id) VALUES ($1) ON CONFLICT DO NOTHING", deviceID)
	}
	admAlert(ctx, s, deviceID, "info", "info", fmt.Sprintf("Perangkat \"%s\" ditambahkan — siap diprovisioning ke ESP32.", name))
	expDesc := "tanpa batas"
	if expiresAt != nil {
		expDesc = fmt.Sprintf("sampai %s", expiresAt.Format("2006-01-02"))
	}
	admAudit(ctx, s, admin.ID, &deviceID, "onboard", &name, nil, &profileKey, nil, &expDesc)
	if lk != nil {
		go func() { _ = refreshWeather(s, *lk) }()
	}
	return resOk(Obj{
		"device": Obj{"id": deviceID, "name": name, "deviceType": profType, "expectedModules": expectedModules, "parentDeviceId": parentID, "expiresAt": ptrVal(expiresAt)},
		"token":  token,
	}), nil
}

func admExtendDeviceHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	daysF, ok := jFloat(b, "days")
	days := int64(daysF)
	if deviceID == "" || !ok || days < 1 || days > 36500 {
		return nil, errBad("invalid_days")
	}
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if dev == nil {
		return nil, errNotFound()
	}
	base := time.Now().UTC()
	if dev.ExpiresAt != nil && dev.ExpiresAt.After(base) {
		base = *dev.ExpiresAt
	}
	newExp := base.Add(time.Duration(days) * 24 * time.Hour)
	if _, err := s.Pool.Exec(ctx,
		"UPDATE devices SET expires_at = $2, is_disabled = false WHERE id = $1", deviceID, newExp); err != nil {
		return nil, errDB(err)
	}
	admAlert(ctx, s, deviceID, "info", "info", fmt.Sprintf("Masa aktif diperpanjang +%d hari — sampai %s.", days, newExp.Format("2006-01-02")))
	oldStr := "-"
	if dev.ExpiresAt != nil {
		oldStr = dev.ExpiresAt.Format("2006-01-02")
	}
	newStr := newExp.Format("2006-01-02")
	detail := fmt.Sprintf("+%d hari (manual)", days)
	admAudit(ctx, s, admin.ID, &deviceID, "device_extend", &dev.Name, &oldStr, &newStr, nil, &detail)
	updated, _ := fetchDevice(ctx, s.Pool, deviceID)
	return resOk(Obj{"device": admDeviceJSON(updated, time.Now().UTC())}), nil
}

func admToggleDeviceHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if dev == nil {
		return nil, errNotFound()
	}
	nextDisabled := !dev.IsDisabled
	if p := jBoolPtr(b, "disabled"); p != nil {
		nextDisabled = *p
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET is_disabled = $2 WHERE id = $1", deviceID, nextDisabled); err != nil {
		return nil, errDB(err)
	}
	stTxt := "aktif"
	if nextDisabled {
		stTxt = "nonaktif"
	}
	admAudit(ctx, s, admin.ID, &deviceID, "device_toggle", &dev.Name, nil, &stTxt, nil, nil)
	updated, _ := fetchDevice(ctx, s.Pool, deviceID)
	return resOk(Obj{"device": admDeviceJSON(updated, time.Now().UTC())}), nil
}

func admDeleteDeviceHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil {
		return nil, errDB(err)
	}
	if dev == nil {
		return nil, errNotFound()
	}
	admAudit(ctx, s, admin.ID, nil, "device_delete", &dev.Name, &dev.ID, nil, nil, nil)
	if _, err := s.Pool.Exec(ctx, "DELETE FROM devices WHERE id = $1", deviceID); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"ok": true}), nil
}

func admRevealTokenHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	var name, enc string
	if err := s.Pool.QueryRow(ctx, "SELECT name, token_enc FROM devices WHERE id = $1", deviceID).Scan(&name, &enc); err != nil {
		if err == pgx.ErrNoRows {
			return nil, errNotFound()
		}
		return nil, errDB(err)
	}
	tok := decryptToken(s.Cfg.AppSecret, enc)
	if tok == "" {
		return nil, errBad("token_unavailable")
	}
	admAudit(ctx, s, admin.ID, &deviceID, "token_reveal", &name, nil, nil, nil, nil)
	return resOk(Obj{"token": tok}), nil
}

func admRegenerateTokenHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	name, err := queryStrPtr(ctx, s.Pool, "SELECT name FROM devices WHERE id = $1", deviceID)
	if err != nil || name == nil {
		return nil, errNotFound()
	}
	tok := genDeviceToken()
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET token_hash = $2, token_enc = $3 WHERE id = $1",
		deviceID, sha256Hex(tok), encryptToken(s.Cfg.AppSecret, tok)); err != nil {
		return nil, errDB(err)
	}
	admAudit(ctx, s, admin.ID, &deviceID, "token_regenerate", name, nil, nil, nil, nil)
	return resOk(Obj{"token": tok}), nil
}

func admAssignDeviceHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	var owner *string
	if sp := jStrPtr(b, "ownerUserId"); sp != nil && strings.TrimSpace(*sp) != "" {
		v := strings.TrimSpace(*sp)
		owner = &v
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET owner_user_id = $2 WHERE id = $1", deviceID, ptrVal(owner)); err != nil {
		return nil, errDB(err)
	}
	admAudit(ctx, s, admin.ID, &deviceID, "device_assign", nil, nil, owner, nil, nil)
	updated, _ := fetchDevice(ctx, s.Pool, deviceID)
	return resOk(Obj{"device": admDeviceJSON(updated, time.Now().UTC())}), nil
}

func admUpdateDeviceHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	dev, err := fetchDevice(ctx, s.Pool, deviceID)
	if err != nil || dev == nil {
		return nil, errNotFound()
	}
	name := strings.TrimSpace(jStr(b, "name"))
	if name == "" {
		name = dev.Name
	}
	profile := jStr(b, "profileKey")
	if profile == "" {
		profile = dev.ProfileKey
	}
	serial := dev.Serial
	if sp := jStrPtr(b, "serial"); sp != nil {
		v := strings.TrimSpace(*sp)
		if v == "" {
			serial = nil
		} else {
			serial = &v
		}
	}
	expectedModules := dev.ExpectedModules
	if emF, ok := jFloat(b, "expectedModules"); ok && dev.DeviceType == "battery" {
		em := int(emF)
		if em < 1 || em > 25 {
			return nil, errBad("invalid_expected_modules")
		}
		expectedModules = em
	}
	ratedW := dev.RatedW
	if rwF, ok := jFloat(b, "ratedW"); ok {
		rw := int(rwF)
		if rw < 0 || rw > 10000000 {
			return nil, errBad("invalid_rated_w")
		}
		ratedW = rw
	}
	parentID := dev.ParentDeviceID
	if _, hasParent := b["parentDeviceId"]; hasParent && dev.DeviceType == "battery" {
		p := strings.TrimSpace(jStr(b, "parentDeviceId"))
		if p == "" {
			parentID = nil
		} else {
			parent, perr := fetchDevice(ctx, s.Pool, p)
			if perr != nil {
				return nil, errDB(perr)
			}
			if parent == nil || parent.DeviceType != "inverter" {
				return nil, errBad("invalid_parent_device")
			}
			if ptrVal(dev.OwnerUserID) != ptrVal(parent.OwnerUserID) {
				return nil, errBad("parent_owner_mismatch")
			}
			parentID = &p
		}
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET name = $2, serial = $3, profile_key = $4, expected_modules = $5, parent_device_id = $6, rated_w = $7 WHERE id = $1",
		deviceID, name, ptrVal(serial), profile, expectedModules, ptrVal(parentID), ratedW); err != nil {
		return nil, errDB(err)
	}
	admAudit(ctx, s, admin.ID, &deviceID, "device_update", &name, nil, &profile, nil, nil)
	updated, _ := fetchDevice(ctx, s.Pool, deviceID)
	return resOk(Obj{"device": admDeviceJSON(updated, time.Now().UTC())}), nil
}

func admSetDeviceLocationHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	deviceID := jStr(b, "deviceId")
	lat, ok1 := jFloat(b, "lat")
	lon, ok2 := jFloat(b, "lon")
	label := jStr(b, "label")
	if deviceID == "" || !ok1 || !ok2 {
		return nil, errBad("missing_fields")
	}
	lk := locKey(lat, lon)
	if _, err := s.Pool.Exec(ctx, "UPDATE devices SET location = $2, lat = $3, lon = $4, loc_key = $5 WHERE id = $1",
		deviceID, label, lat, lon, lk); err != nil {
		return nil, errDB(err)
	}
	go func() { _ = refreshWeather(s, lk) }()
	admAudit(ctx, s, admin.ID, &deviceID, "device_location", &label, nil, &lk, nil, nil)
	updated, _ := fetchDevice(ctx, s.Pool, deviceID)
	return resOk(Obj{"device": admDeviceJSON(updated, time.Now().UTC())}), nil
}

// GET /api/admin/profiles + CRUD
func getAdminProfilesHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAdmin(s, r); e != nil {
		return nil, e
	}
	rows, err := s.Pool.Query(r.Context(),
		"SELECT p.key, p.vendor, p.model, p.protocol, p.baudrate, p.description, p.decoder_json, p.writable_json, p.metrics_json, COUNT(d.id) FROM profiles p LEFT JOIN devices d ON d.profile_key = p.key GROUP BY p.key ORDER BY p.key")
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	out := []any{}
	for rows.Next() {
		var key, vendor, model, protocol, decoder, writable, metrics string
		var baud int32
		var desc *string
		var count int64
		if rows.Scan(&key, &vendor, &model, &protocol, &baud, &desc, &decoder, &writable, &metrics, &count) == nil {
			out = append(out, Obj{
				"key": key, "vendor": vendor, "model": model, "protocol": protocol, "baudrate": baud,
				"description": desc, "decoder": parseAnyJSON(decoder), "writable": parseAnyJSON(writable),
				"metrics": parseAnyJSON(metrics), "deviceCount": count,
			})
		}
	}
	return resOk(Obj{"profiles": out}), nil
}

func admProfileSaveHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj, isCreate bool) (*Res, *ApiError) {
	ctx := r.Context()
	key := strings.TrimSpace(jStr(b, "key"))
	vendor := strings.TrimSpace(jStr(b, "vendor"))
	model := strings.TrimSpace(jStr(b, "model"))
	if key == "" || vendor == "" || model == "" {
		return nil, errBad("missing_fields")
	}
	baud := int32(jFloatDef(b, "baudrate", 9600))
	desc := jStr(b, "description")
	decB, _ := json.Marshal(jGet(b, "decoder"))
	wriB, _ := json.Marshal(jGet(b, "writable"))
	metB, _ := json.Marshal(jGet(b, "metrics"))
	if string(decB) == "null" {
		decB = []byte("{}")
	}
	if string(wriB) == "null" {
		wriB = []byte("[]")
	}
	if string(metB) == "null" {
		metB = []byte("[]")
	}
	if isCreate {
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO profiles (key, vendor, model, protocol, baudrate, description, decoder_json, writable_json, metrics_json) VALUES ($1,$2,$3,'modbus-rtu',$4,$5,$6,$7,$8)",
			key, vendor, model, baud, desc, string(decB), string(wriB), string(metB)); err != nil {
			return nil, errDB(err)
		}
	} else {
		if _, err := s.Pool.Exec(ctx,
			"UPDATE profiles SET vendor=$2, model=$3, baudrate=$4, description=$5, decoder_json=$6, writable_json=$7, metrics_json=$8 WHERE key=$1",
			key, vendor, model, baud, desc, string(decB), string(wriB), string(metB)); err != nil {
			return nil, errDB(err)
		}
	}
	admAudit(ctx, s, admin.ID, nil, "profile_save", &key, nil, &model, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

func admProfileDeleteHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	key := strings.TrimSpace(jStr(b, "key"))
	used, _ := queryCount(ctx, s.Pool, "SELECT COUNT(1) FROM devices WHERE profile_key = $1", key)
	if used > 0 {
		return nil, newApiError(http.StatusConflict, "profile_in_use")
	}
	_, _ = s.Pool.Exec(ctx, "DELETE FROM profiles WHERE key = $1", key)
	admAudit(ctx, s, admin.ID, nil, "profile_delete", &key, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

// Users + Impersonate + Settings + Notification Prefs
func adminUsersHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAdmin(s, r); e != nil {
		return nil, e
	}
	ctx := r.Context()
	search := r.URL.Query().Get("search")
	rows, err := s.Pool.Query(ctx,
		"SELECT u.id, u.name, u.email, u.role, u.is_active, u.rate_rp_per_kwh, (SELECT COUNT(1) FROM devices d WHERE d.owner_user_id = u.id), u.created_at FROM users u WHERE ($1 = '' OR u.email ILIKE '%' || $1 || '%' OR u.name ILIKE '%' || $1 || '%') ORDER BY u.created_at ASC LIMIT 200",
		search)
	if err != nil {
		return nil, errDB(err)
	}
	defer rows.Close()
	users := []Obj{}
	for rows.Next() {
		var id, name, email, role string
		var isActive bool
		var rate float64
		var devices int64
		var createdAt time.Time
		if rows.Scan(&id, &name, &email, &role, &isActive, &rate, &devices, &createdAt) == nil {
			users = append(users, Obj{
				"id": id, "name": name, "email": email, "role": role,
				"isActive": isActive, "rateRpPerKwh": rate, "devices": devices, "createdAt": iso(createdAt),
			})
		}
	}
	return resOk(Obj{"users": users}), nil
}

func postAdminUsersHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	switch jStr(b, "action") {
	case "reset-password":
		return admResetPasswordHandler(s, r, admin, b)
	case "toggle-active":
		userID := jStr(b, "userId")
		var cur bool
		var email string
		if err := s.Pool.QueryRow(r.Context(), "SELECT is_active, email FROM users WHERE id = $1", userID).Scan(&cur, &email); err != nil {
			return nil, errNotFound()
		}
		if userID == admin.ID {
			return nil, errBad("cannot_disable_self")
		}
		_, _ = s.Pool.Exec(r.Context(), "UPDATE users SET is_active = $2 WHERE id = $1", userID, !cur)
		if cur {
			_, _ = s.Pool.Exec(r.Context(), "DELETE FROM sessions WHERE user_id = $1", userID)
		}
		admAudit(r.Context(), s, admin.ID, nil, "user_toggle_active", &email, nil, nil, nil, nil)
		return resOk(Obj{"ok": true, "isActive": !cur}), nil
	}
	return nil, errBad("unknown_action")
}

func admCreateUserHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	name := strings.TrimSpace(jStr(b, "name"))
	email := strings.ToLower(strings.TrimSpace(jStr(b, "email")))
	pw := jStr(b, "password")
	role := jStr(b, "role")
	if role != "admin" {
		role = "client"
	}
	rate := jFloatDef(b, "rateRpPerKwh", 1444.7)
	if name == "" || email == "" || len(pw) < 6 {
		return nil, errBad("missing_fields")
	}
	uid := genID()
	if _, err := s.Pool.Exec(ctx,
		"INSERT INTO users (id, name, email, password_hash, role, rate_rp_per_kwh) VALUES ($1,$2,$3,$4,$5,$6)",
		uid, name, email, hashPassword(pw), role, rate); err != nil {
		return nil, newApiError(http.StatusConflict, "email_exists")
	}
	admAudit(ctx, s, admin.ID, nil, "user_create", &email, nil, &role, nil, nil)
	return resOk(Obj{"user": Obj{"id": uid, "name": name, "email": email, "role": role}}), nil
}

func admResetPasswordHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	uid := jStr(b, "userId")
	var email string
	if err := s.Pool.QueryRow(ctx, "SELECT email FROM users WHERE id = $1", uid).Scan(&email); err != nil {
		return nil, errNotFound()
	}
	temp := genSessionToken()[:12]
	if pw := strings.TrimSpace(jStr(b, "password")); len(pw) >= 6 {
		temp = pw
	}
	if _, err := s.Pool.Exec(ctx, "UPDATE users SET password_hash = $2 WHERE id = $1", uid, hashPassword(temp)); err != nil {
		return nil, errDB(err)
	}
	_, _ = s.Pool.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1 AND impersonated_by IS NULL", uid)
	admAudit(ctx, s, admin.ID, nil, "admin_reset_password", &email, nil, nil, nil, nil)
	return resOk(Obj{"ok": true, "tempPassword": temp}), nil
}

func admSetUserActiveHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	uid := jStr(b, "userId")
	active := jBool(b, "isActive")
	if uid == admin.ID && !active {
		return nil, errBad("cannot_disable_self")
	}
	_, _ = s.Pool.Exec(ctx, "UPDATE users SET is_active = $2 WHERE id = $1", uid, active)
	if !active {
		_, _ = s.Pool.Exec(ctx, "DELETE FROM sessions WHERE user_id = $1", uid)
	}
	admAudit(ctx, s, admin.ID, nil, "user_set_active", &uid, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

func admUpdateUserHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	uid := jStr(b, "userId")
	name := strings.TrimSpace(jStr(b, "name"))
	role := jStr(b, "role")
	if uid == "" || name == "" {
		return nil, errBad("missing_fields")
	}
	if role != "admin" {
		role = "client"
	}
	rate := jFloatDef(b, "rateRpPerKwh", 1444.7)
	_, _ = s.Pool.Exec(ctx, "UPDATE users SET name = $2, role = $3, rate_rp_per_kwh = $4 WHERE id = $1", uid, name, role, rate)
	admAudit(ctx, s, admin.ID, nil, "user_update", &uid, nil, &role, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

func admUpdateSettingsHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	if thr, ok := b["alertThresholds"].(Obj); ok {
		raw, _ := json.Marshal(thr)
		_, _ = s.Pool.Exec(ctx,
			"INSERT INTO app_settings (key, value) VALUES ('alert_thresholds', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value",
			string(raw))
	}
	if tok := jStrPtr(b, "telegramBotToken"); tok != nil {
		t := strings.TrimSpace(*tok)
		if t == "" {
			_, _ = s.Pool.Exec(ctx, "DELETE FROM app_settings WHERE key = 'telegram_bot_token'")
		} else {
			_, _ = s.Pool.Exec(ctx,
				"INSERT INTO app_settings (key, value) VALUES ('telegram_bot_token', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value", t)
		}
	}
	admAudit(ctx, s, admin.ID, nil, "settings_update", nil, nil, nil, nil, nil)
	return resOk(Obj{"ok": true}), nil
}

func admTestAdminTelegramHandler(s *AppState, r *http.Request, admin *AuthUser, b Obj) (*Res, *ApiError) {
	ctx := r.Context()
	var bot, chat *string
	_ = s.Pool.QueryRow(ctx, "SELECT bot_token, chat_id FROM users WHERE id = $1", admin.ID).Scan(&bot, &chat)
	if bot == nil || *bot == "" {
		bot, _ = queryStrPtr(ctx, s.Pool, "SELECT value FROM app_settings WHERE key = 'telegram_bot_token'")
	}
	if chat == nil || *chat == "" {
		chat, _ = queryStrPtr(ctx, s.Pool, "SELECT chat_id FROM telegram_links WHERE user_id = $1", admin.ID)
	}
	if bot == nil || *bot == "" || chat == nil || *chat == "" {
		return resOk(Obj{"ok": false, "reason": "Bot token atau chat ID Telegram belum diisi"}), nil
	}
	ok := sendTelegram(ctx, s, *bot, *chat, "Tes notifikasi Telegram admin BeruangKutub OK.")
	reason := "ok"
	if !ok { reason = "gagal kirim ke Telegram" }
	return resOk(Obj{"ok": ok, "reason": reason}), nil
}

func impersonateStartHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	admin, e := requireAdmin(s, r)
	if e != nil {
		return nil, e
	}
	if admin.Impersonated {
		return nil, errBad("already_impersonating")
	}
	b, _ := decodeObj(r)
	targetID := jStr(b, "userId")
	var email string
	var active bool
	if err := s.Pool.QueryRow(r.Context(), "SELECT email, is_active FROM users WHERE id = $1", targetID).Scan(&email, &active); err != nil {
		return nil, errNotFound()
	}
	if !active {
		return nil, errBad("user_disabled")
	}
	origTok := extractSessionToken(r)
	newTok := genSessionToken()
	exp := time.Now().UTC().Add(2 * time.Hour)
	if _, err := s.Pool.Exec(r.Context(),
		"INSERT INTO sessions (id, user_id, impersonated_by, expires_at) VALUES ($1,$2,$3,$4)",
		newTok, targetID, origTok, exp); err != nil {
		return nil, errDB(err)
	}
	admAudit(r.Context(), s, admin.ID, nil, "impersonate_start", &email, nil, nil, nil, nil)
	return &Res{
		Status: http.StatusOK,
		Header: http.Header{"Set-Cookie": []string{sessionCookieValue(newTok, s.Cfg.CookieSecure)}},
		Body:   Obj{"ok": true},
	}, nil
}

func impersonateStopHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	if !user.Impersonated {
		return nil, errBad("not_impersonating")
	}
	curTok := extractSessionToken(r)
	origTok := ""
	_ = s.Pool.QueryRow(r.Context(), "SELECT COALESCE(impersonated_by,'') FROM sessions WHERE id = $1", curTok).Scan(&origTok)
	_, _ = s.Pool.Exec(r.Context(), "DELETE FROM sessions WHERE id = $1", curTok)
	return &Res{
		Status: http.StatusOK,
		Header: http.Header{"Set-Cookie": []string{sessionCookieValue(origTok, s.Cfg.CookieSecure)}},
		Body:   Obj{"ok": true},
	}, nil
}

func getNotificationPrefsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	var m, pv, nl, bat, gn bool
	err := s.Pool.QueryRow(r.Context(),
		"SELECT morning_on, pv_anomaly_on, night_load_on, battery_on, good_news_on FROM notification_prefs WHERE user_id = $1",
		user.ID).Scan(&m, &pv, &nl, &bat, &gn)
	if err == pgx.ErrNoRows {
		return resOk(Obj{"morningOn": false, "pvAnomalyOn": true, "nightLoadOn": true, "batteryOn": true, "goodNewsOn": true}), nil
	}
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"morningOn": m, "pvAnomalyOn": pv, "nightLoadOn": nl, "batteryOn": bat, "goodNewsOn": gn}), nil
}

func postNotificationPrefsHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	m := jBoolPtr(b, "morningOn")
	pv := jBoolPtr(b, "pvAnomalyOn")
	nl := jBoolPtr(b, "nightLoadOn")
	bat := jBoolPtr(b, "batteryOn")
	gn := jBoolPtr(b, "goodNewsOn")
	if _, err := s.Pool.Exec(r.Context(),
		`INSERT INTO notification_prefs (user_id, morning_on, pv_anomaly_on, night_load_on, battery_on, good_news_on, updated_at)
		 VALUES ($1, COALESCE($2,false), COALESCE($3,true), COALESCE($4,true), COALESCE($5,true), COALESCE($6,true), now())
		 ON CONFLICT (user_id) DO UPDATE SET
		   morning_on = COALESCE($2, notification_prefs.morning_on),
		   pv_anomaly_on = COALESCE($3, notification_prefs.pv_anomaly_on),
		   night_load_on = COALESCE($4, notification_prefs.night_load_on),
		   battery_on = COALESCE($5, notification_prefs.battery_on),
		   good_news_on = COALESCE($6, notification_prefs.good_news_on),
		   updated_at = now()`,
		user.ID, m, pv, nl, bat, gn); err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"ok": true}), nil
}

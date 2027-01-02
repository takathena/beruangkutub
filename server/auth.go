package main

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"math"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	sessionCookie = "pb_session"
	sessionDays   = 7
	lockWindowMs  = 5 * 60_000
	lockMaxFails  = 5
	lockMs        = 15 * 60_000
)

type AuthUser struct {
	ID              string  `json:"id"`
	Name            string  `json:"name"`
	Email           string  `json:"email"`
	Role            string  `json:"role"`
	RateRpPerKwh    float64 `json:"rateRpPerKwh"`
	Locale          string  `json:"locale"`
	BotToken        *string `json:"botToken"`
	ChatID          *string `json:"chatId"`
	TelegramEnabled bool    `json:"telegramEnabled"`
	TelegramEvents  string  `json:"telegramEvents"`
	Impersonated    bool    `json:"impersonated"`
	sessionID       string
}

type DeviceFull struct {
	ID              string
	Name            string
	Serial          *string
	ProfileKey      string
	DeviceType      string
	ParentDeviceID  *string
	ExpectedModules int
	RatedW          int
	Location        *string
	Lat             *float64
	Lon             *float64
	LocKey          *string
	ImageURL        *string
	OwnerUserID     *string
	Status          string
	IsDisabled      bool
	ExpiresAt       *time.Time
	LastSeenAt      *time.Time
	CreatedAt       time.Time
	Owner           *[3]string
}

func deviceAccessObj(d *DeviceFull, now time.Time) Obj {
	if d == nil {
		return nil
	}
	status := "active"
	var expAny, daysLeft any
	if d.ExpiresAt != nil {
		expAny = iso(*d.ExpiresAt)
		daysLeft = int64(math.Ceil(float64(d.ExpiresAt.Sub(now).Milliseconds()) / 86400000.0))
	}
	if d.IsDisabled {
		status = "disabled"
	} else if d.ExpiresAt != nil && !d.ExpiresAt.After(now) {
		status = "expired"
	}
	return Obj{"status": status, "isDisabled": d.IsDisabled, "expiresAt": expAny, "daysLeft": daysLeft}
}

func deviceIsActive(d *DeviceFull, now time.Time) bool {
	if d == nil || d.IsDisabled {
		return false
	}
	return d.ExpiresAt == nil || d.ExpiresAt.After(now)
}

func lockKey(email, ip string) string { return strings.ToLower(email) + "|" + ip }

func (s *AppState) checkLocked(email, ip string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if e, ok := s.LoginFails[lockKey(email, ip)]; ok {
		return e.LockedUntilMs > nowMs()
	}
	return false
}

func (s *AppState) recordFail(email, ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	k := lockKey(email, ip)
	now := nowMs()
	e, ok := s.LoginFails[k]
	if !ok {
		e = &LockEntry{FirstMs: now}
		s.LoginFails[k] = e
	}
	if now-e.FirstMs > lockWindowMs {
		e.Count = 1
		e.FirstMs = now
		e.LockedUntilMs = 0
	} else {
		e.Count++
		if e.Count >= lockMaxFails {
			e.LockedUntilMs = now + lockMs
		}
	}
}

func (s *AppState) clearFails(email, ip string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.LoginFails, lockKey(email, ip))
}

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		if ip := strings.TrimSpace(strings.Split(xff, ",")[0]); ip != "" {
			return ip
		}
	}
	return "local"
}

func sessionCookieValue(token string, secure bool) string {
	v := fmt.Sprintf("%s=%s; Path=/; HttpOnly; SameSite=Lax; Max-Age=%d", sessionCookie, token, sessionDays*86400)
	if secure {
		v += "; Secure"
	}
	return v
}

func clearCookieValue() string {
	return fmt.Sprintf("%s=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0", sessionCookie)
}

func extractSessionToken(r *http.Request) string {
	for _, part := range strings.Split(r.Header.Get("Cookie"), ";") {
		p := strings.TrimSpace(part)
		if strings.HasPrefix(p, sessionCookie+"=") {
			return strings.TrimSpace(strings.TrimPrefix(p, sessionCookie+"="))
		}
	}
	return ""
}

func createSession(ctx context.Context, pool *pgxpool.Pool, userID string) (string, error) {
	token := genSessionToken()
	expiresAt := time.Now().UTC().Add(sessionDays * 24 * time.Hour)
	_, err := pool.Exec(ctx, "INSERT INTO sessions (id, user_id, expires_at) VALUES ($1, $2, $3)", token, userID, expiresAt)
	return token, err
}

func userCredentials(ctx context.Context, pool *pgxpool.Pool, email string) (id, pwHash, role, name string, active, found bool) {
	err := pool.QueryRow(ctx,
		"SELECT id, password_hash, role, name, is_active FROM users WHERE LOWER(email) = LOWER($1)", email).
		Scan(&id, &pwHash, &role, &name, &active)
	if err != nil {
		return "", "", "", "", false, false
	}
	return id, pwHash, role, name, active, true
}

func getAuth(s *AppState, r *http.Request) *AuthUser {
	token := extractSessionToken(r)
	if token == "" {
		return nil
	}
	var uid, name, email, role, locale, tgEvents, sid string
	var isActive, tgEnabled bool
	var rate float64
	var bot, chat, impBy *string
	var expiresAt time.Time
	err := s.Pool.QueryRow(r.Context(),
		`SELECT u.id, u.name, u.email, u.is_active, u.role, u.locale, u.rate_rp_per_kwh,
		        u.bot_token, u.chat_id, u.telegram_enabled, u.telegram_events,
		        s.expires_at, s.id, s.impersonated_by
		 FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = $1`, token).
		Scan(&uid, &name, &email, &isActive, &role, &locale, &rate, &bot, &chat, &tgEnabled, &tgEvents, &expiresAt, &sid, &impBy)
	if err != nil {
		return nil
	}
	now := time.Now().UTC()
	if !isActive || expiresAt.Before(now) {
		_, _ = s.Pool.Exec(r.Context(), "DELETE FROM sessions WHERE id = $1", token)
		return nil
	}
	if expiresAt.Sub(now).Milliseconds() < sessionDays*86400_000/2 {
		_, _ = s.Pool.Exec(r.Context(), "UPDATE sessions SET expires_at = $2, last_seen_at = now() WHERE id = $1", sid, now.Add(sessionDays*24*time.Hour))
	}
	roleOut := "client"
	if role == "admin" {
		roleOut = "admin"
	}
	return &AuthUser{
		ID: uid, Name: name, Email: email, Role: roleOut, RateRpPerKwh: rate, Locale: "id",
		BotToken: bot, ChatID: chat, TelegramEnabled: tgEnabled, TelegramEvents: tgEvents,
		Impersonated: impBy != nil, sessionID: sid,
	}
}

func requireAuth(s *AppState, r *http.Request) (*AuthUser, *ApiError) {
	if u := getAuth(s, r); u != nil {
		return u, nil
	}
	return nil, errUnauthorized()
}

func requireAdmin(s *AppState, r *http.Request) (*AuthUser, *ApiError) {
	u, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	if u.Role != "admin" {
		return nil, errForbidden()
	}
	return u, nil
}

func requireAuthWritable(s *AppState, r *http.Request) (*AuthUser, *ApiError) {
	u, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	if u.Impersonated {
		return nil, newApiError(http.StatusForbidden, "impersonation_read_only")
	}
	return u, nil
}

type AuditEntry struct {
	DeviceID *string
	UserID   *string
	Actor    string
	Action   string
	Target   *string
	OldVal   *string
	NewVal   *string
	Status   *string
	Detail   *string
}

func audit(ctx context.Context, pool *pgxpool.Pool, e AuditEntry) {
	status := "ok"
	if e.Status != nil {
		status = *e.Status
	}
	if _, err := pool.Exec(ctx,
		"INSERT INTO audits (id, device_id, user_id, actor, action, target, old_val, new_val, status, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
		genID(), ptrVal(e.DeviceID), ptrVal(e.UserID), e.Actor, e.Action,
		ptrVal(e.Target), ptrVal(e.OldVal), ptrVal(e.NewVal), status, ptrVal(e.Detail)); err != nil {
		log.Printf("audit failed: %v", err)
	}
}

func parseAnyJSON(s string) any {
	var v any
	if json.Unmarshal([]byte(s), &v) != nil {
		return nil
	}
	return v
}

const deviceSelect = `SELECT
     d.id, d.name, d.serial, d.profile_key, d.device_type, d.parent_device_id, d.expected_modules, d.rated_w,
     d.location, d.lat, d.lon, d.loc_key, d.image_url,
     d.owner_user_id, d.status, d.is_disabled, d.expires_at, d.last_seen_at,
     d.created_at,
     o.id, o.name, o.email
   FROM devices d
   LEFT JOIN users o ON o.id = d.owner_user_id `

func scanDeviceFull(row pgx.Row) (*DeviceFull, error) {
	var d DeviceFull
	var oID, oName, oEmail *string
	err := row.Scan(
		&d.ID, &d.Name, &d.Serial, &d.ProfileKey, &d.DeviceType, &d.ParentDeviceID, &d.ExpectedModules, &d.RatedW,
		&d.Location, &d.Lat, &d.Lon, &d.LocKey, &d.ImageURL,
		&d.OwnerUserID, &d.Status, &d.IsDisabled, &d.ExpiresAt, &d.LastSeenAt,
		&d.CreatedAt,
		&oID, &oName, &oEmail,
	)
	if err != nil {
		return nil, err
	}
	if oID != nil && oName != nil && oEmail != nil {
		d.Owner = &[3]string{*oID, *oName, *oEmail}
	}
	return &d, nil
}

func fetchDevice(ctx context.Context, pool *pgxpool.Pool, deviceID string) (*DeviceFull, error) {
	row := pool.QueryRow(ctx, deviceSelect+" WHERE d.id = $1", deviceID)
	d, err := scanDeviceFull(row)
	if err == pgx.ErrNoRows {
		return nil, nil
	}
	return d, err
}

func deviceVisibleTo(user *AuthUser, device *DeviceFull) *DeviceFull {
	if device == nil || user == nil {
		return nil
	}
	if user.Role == "admin" || (device.OwnerUserID != nil && *device.OwnerUserID == user.ID) {
		return device
	}
	return nil
}

func devOwnerObj(d *DeviceFull) any {
	if d.Owner == nil {
		return nil
	}
	return Obj{"id": d.Owner[0], "name": d.Owner[1], "email": d.Owner[2]}
}

func listAccessibleDevices(ctx context.Context, pool *pgxpool.Pool, user *AuthUser) ([]*DeviceFull, error) {
	var rows pgx.Rows
	var err error
	if user.Role == "admin" {
		rows, err = pool.Query(ctx, deviceSelect+" ORDER BY d.created_at ASC")
	} else {
		rows, err = pool.Query(ctx, deviceSelect+" WHERE d.owner_user_id = $1 ORDER BY d.created_at ASC", user.ID)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*DeviceFull{}
	for rows.Next() {
		d, serr := scanDeviceFull(rows)
		if serr != nil {
			return nil, serr
		}
		out = append(out, d)
	}
	return out, rows.Err()
}

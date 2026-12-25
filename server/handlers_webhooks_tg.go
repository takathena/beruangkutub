// Webhooks + Telegram linking + Jobs trigger.
package main

import (
	"crypto/rand"
	"encoding/hex"
	"io"
	"net/http"
	"strings"
	"os"
	"sync"
	"time"
)

func getTelegramLinkHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	var chatID string
	var linkedAt time.Time
	linked := false
	if err := s.Pool.QueryRow(ctx, "SELECT chat_id, linked_at FROM telegram_links WHERE user_id = $1", user.ID).Scan(&chatID, &linkedAt); err == nil {
		linked = true
	}
	botTok, _ := queryStrPtr(ctx, s.Pool, "SELECT value FROM app_settings WHERE key = 'telegram_bot_token'")
	var codeOut *string
	var codeExp *time.Time
	var c string
	var exp time.Time
	if err := s.Pool.QueryRow(ctx,
		"SELECT code, expires_at FROM telegram_link_codes WHERE user_id = $1 AND used_at IS NULL AND expires_at > now() ORDER BY expires_at DESC LIMIT 1",
		user.ID).Scan(&c, &exp); err == nil {
		codeOut = &c
		codeExp = &exp
	}
	var linkedObj any
	if linked {
		linkedObj = Obj{"chatId": chatID, "linkedAt": iso(linkedAt)}
	}
	return resOk(Obj{
		"linked":        linked,
		"link":          linkedObj,
		"botConfigured": botTok != nil && *botTok != "",
		"pendingCode":   codeOut,
		"codeExpiresAt": ptrVal(codeExp),
	}), nil
}

func postTelegramLinkHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	code, err := makeLinkCode(r.Context(), s, user.ID)
	exp := time.Now().UTC().Add(15 * time.Minute)
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"code": code, "expiresAt": iso(exp)}), nil
}

func deleteTelegramLinkHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	_, _ = s.Pool.Exec(r.Context(), "DELETE FROM telegram_links WHERE user_id = $1", user.ID)
	return resOk(Obj{"ok": true}), nil
}

func postTelegramSimulateHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	text := jStr(b, "text")
	if text == "" {
		text = "/status"
	}
	var chatID string
	_ = s.Pool.QueryRow(r.Context(), "SELECT chat_id FROM telegram_links WHERE user_id = $1", user.ID).Scan(&chatID)
	if chatID == "" {
		return resOk(Obj{"reply": "Telegram belum terhubung. Buat kode lalu kirim /link KODE di bot."}), nil
	}
	reply, err := handleMessage(r.Context(), s, chatID, text, &user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	return resOk(Obj{"reply": reply}), nil
}

func getWebhooksHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	ctx := r.Context()
	rows, err := s.Pool.Query(ctx,
		"SELECT id, url, events, active, created_at FROM webhook_endpoints WHERE user_id = $1 ORDER BY created_at DESC", user.ID)
	if err != nil {
		return nil, errDB(err)
	}
	eps := []Obj{}
	for rows.Next() {
		var id, u, evs string
		var active bool
		var ca time.Time
		if rows.Scan(&id, &u, &evs, &active, &ca) == nil {
			eps = append(eps, Obj{"id": id, "url": u, "events": strings.Split(evs, ","), "active": active, "createdAt": iso(ca)})
		}
	}
	rows.Close()

	delRows, err := s.Pool.Query(ctx,
		`SELECT d.id, d.endpoint_id, d.event, d.status, d.attempts, d.last_code, d.last_error, d.created_at
		 FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
		 WHERE e.user_id = $1 ORDER BY d.created_at DESC LIMIT 30`, user.ID)
	delivs := []Obj{}
	if err == nil {
		for delRows.Next() {
			var id, eid, ev, st string
			var att int32
			var code *int32
			var lerr *string
			var ca time.Time
			if delRows.Scan(&id, &eid, &ev, &st, &att, &code, &lerr, &ca) == nil {
				delivs = append(delivs, Obj{
					"id": id, "endpointId": eid, "event": ev, "status": st,
					"attempts": att, "lastCode": code, "lastError": lerr, "createdAt": iso(ca),
				})
			}
		}
		delRows.Close()
	}
	return resOk(Obj{"endpoints": eps, "deliveries": delivs}), nil
}

func postWebhooksHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	user, e := requireAuth(s, r)
	if e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	action := jStr(b, "action")
	ctx := r.Context()

	switch action {
	case "delete":
		id := jStr(b, "id")
		_, _ = s.Pool.Exec(ctx, "DELETE FROM webhook_endpoints WHERE id = $1 AND user_id = $2", id, user.ID)
		return resOk(Obj{"ok": true}), nil
	case "toggle":
		id := jStr(b, "id")
		_, _ = s.Pool.Exec(ctx, "UPDATE webhook_endpoints SET active = NOT active WHERE id = $1 AND user_id = $2", id, user.ID)
		return resOk(Obj{"ok": true}), nil
	case "test":
		webhookEnqueue(ctx, s, user.ID, whEvReading, Obj{
			"event": "test", "message": "Uji webhook BeruangKutub", "ts": iso(time.Now().UTC()),
		})
		_, _ = webhookPoll(ctx, s)
		return resOk(Obj{"ok": true}), nil
	default: // create
		rawURL := strings.TrimSpace(jStr(b, "url"))
		if err := validateWebhookURL(rawURL, os.Getenv("ALLOW_PRIVATE_WEBHOOK") == "1"); err != nil {
			return nil, errBad("bad_url").with("detail", err.Error())
		}
		events := "device_offline,fault,reading"
		if arr, ok := b["events"].([]any); ok && len(arr) > 0 {
			parts := []string{}
			for _, v := range arr {
				if str, ok := v.(string); ok && strings.TrimSpace(str) != "" {
					parts = append(parts, strings.TrimSpace(str))
				}
			}
			if len(parts) > 0 {
				events = strings.Join(parts, ",")
			}
		}
		sb := make([]byte, 16)
		rand.Read(sb)
		secret := "whsec_" + hex.EncodeToString(sb)
		id := genID()
		if _, err := s.Pool.Exec(ctx,
			"INSERT INTO webhook_endpoints (id, user_id, url, secret, events, active) VALUES ($1,$2,$3,$4,$5,true)",
			id, user.ID, rawURL, secret, events); err != nil {
			return nil, errDB(err)
		}
		return resOk(Obj{"endpoint": Obj{"id": id, "url": rawURL, "secret": secret, "events": strings.Split(events, ",")}}), nil
	}
}

var (
	whEchoMu sync.Mutex
	whEchoes = map[string]string{}
)

func webhookEchoPostHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	nonce := r.PathValue("nonce")
	body, _ := io.ReadAll(io.LimitReader(r.Body, 64*1024))
	whEchoMu.Lock()
	whEchoes[nonce] = string(body)
	whEchoMu.Unlock()
	return resOk(Obj{"ok": true}), nil
}

func webhookEchoGetHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	nonce := r.PathValue("nonce")
	whEchoMu.Lock()
	val := whEchoes[nonce]
	whEchoMu.Unlock()
	return resOk(Obj{"payload": val}), nil
}

func adminJobsRunHandler(s *AppState, r *http.Request) (*Res, *ApiError) {
	if _, e := requireAdmin(s, r); e != nil {
		return nil, e
	}
	b, _ := decodeObj(r)
	job := jStr(b, "job")
	ctx := r.Context()
	switch job {
	case "weather":
		n := refreshAllWeather(s)
		return resOk(Obj{"ok": true, "refreshed": n}), nil
	case "offline":
		_ = jobSweepOffline(ctx, s)
		return resOk(Obj{"ok": true}), nil
	case "webhook":
		n, _ := webhookPoll(ctx, s)
		return resOk(Obj{"ok": true, "sent": n}), nil
	case "smart":
		_, _ = runSmartChecks(ctx, s)
		return resOk(Obj{"ok": true}), nil
	}
	return nil, errBad("unknown_job")
}

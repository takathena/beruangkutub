// Router API BeruangKutub Lite.
package main

import (
	"net/http"
	"time"
)

func adapt(s *AppState, fn HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if r.Body != nil {
			r.Body = http.MaxBytesReader(w, r.Body, 4*1024*1024)
		}
		res, ae := fn(s, r)
		if ae != nil {
			writeApiError(w, ae)
			return
		}
		if res == nil {
			res = resOk(Obj{})
		}
		for k, vs := range res.Header {
			for _, v := range vs {
				w.Header().Add(k, v)
			}
		}
		status := res.Status
		if status == 0 {
			status = http.StatusOK
		}
		switch body := res.Body.(type) {
		case []byte:
			ct := res.ContentType
			if ct == "" {
				ct = "application/octet-stream"
			}
			w.Header().Set("Content-Type", ct)
			w.WriteHeader(status)
			_, _ = w.Write(body)
		case string:
			ct := res.ContentType
			if ct == "" {
				ct = "text/plain; charset=utf-8"
			}
			w.Header().Set("Content-Type", ct)
			w.WriteHeader(status)
			_, _ = w.Write([]byte(body))
		default:
			writeJSON(w, status, body)
		}
	}
}

func buildRouter(s *AppState) http.Handler {
	mux := http.NewServeMux()
	h := func(fn HandlerFunc) http.HandlerFunc { return adapt(s, fn) }

	// Inti ESP32 & Telemetry
	mux.HandleFunc("POST /api/ingest", h(ingestHandler))
	mux.HandleFunc("POST /api/battery/ingest", h(batteryIngestHandler))
	mux.HandleFunc("GET /api/device/config", h(deviceConfigHandler))

	// Battery Monitoring (MVP, Fase 2, Fase 3 Health Score)
	mux.HandleFunc("GET /api/battery/gateways", h(listBatteryGatewaysHandler))
	mux.HandleFunc("GET /api/battery/dashboard", h(batteryDashboardHandler))
	mux.HandleFunc("GET /api/battery/modules/{id}/history", h(batteryModuleHistoryHandler))
	mux.HandleFunc("PATCH /api/battery/modules/{id}", h(patchBatteryModuleHandler))
	mux.HandleFunc("POST /api/battery/modules/{id}/replace", h(replaceBatteryModuleHandler))
	mux.HandleFunc("GET /api/battery/modules/{id}/health", h(batteryModuleHealthHandler))
	mux.HandleFunc("GET /api/battery/alarms", h(batteryAlarmsHandler))
	mux.HandleFunc("GET /api/battery/register-guide", h(batteryRegisterGuideHandler))
	mux.HandleFunc("POST /api/battery/gateways/{id}/recalibrate", h(recalibrateBatteryGatewayHandler))
	mux.HandleFunc("GET /api/battery/reports", h(batteryReportsHandler))
	mux.HandleFunc("GET /api/battery/export", h(batteryExportCsvHandler))
	mux.HandleFunc("POST /api/battery/report/send", h(batteryReportSendHandler))

	// Auth & Profile
	mux.HandleFunc("POST /api/auth/login", h(loginHandler))
	mux.HandleFunc("POST /api/auth/logout", h(logoutHandler))
	mux.HandleFunc("GET /api/auth/me", h(meHandler))
	mux.HandleFunc("PATCH /api/me", h(patchMeHandler))
	mux.HandleFunc("POST /api/me/password", h(changePasswordHandler))
	mux.HandleFunc("GET /api/meta", h(getMetaHandler))
	mux.HandleFunc("GET /api/geocode", h(geocodeRouteHandler))
	mux.HandleFunc("GET /api/regions", h(regionsRouteHandler))

	// Devices, Dashboard, Settings
	mux.HandleFunc("GET /api/devices", h(listDevicesHandler))
	mux.HandleFunc("GET /api/dashboard", h(dashboardHandler))
	mux.HandleFunc("POST /api/settings", h(queueSettingHandler))
	mux.HandleFunc("GET /api/device-settings", h(getDeviceSettingsHandler))
	mux.HandleFunc("POST /api/device-location", h(deviceLocationHandler))
	mux.HandleFunc("POST /api/device-image", h(deviceImageHandler))

	// Alerts, Notification Prefs, Telegram
	mux.HandleFunc("GET /api/alerts", h(listAlertsHandler))
	mux.HandleFunc("POST /api/alerts", h(postAlertsHandler))
	mux.HandleFunc("GET /api/notification-prefs", h(getNotificationPrefsHandler))
	mux.HandleFunc("POST /api/notification-prefs", h(postNotificationPrefsHandler))
	mux.HandleFunc("GET /api/telegram/link", h(getTelegramLinkHandler))
	mux.HandleFunc("POST /api/telegram/link", h(postTelegramLinkHandler))
	mux.HandleFunc("DELETE /api/telegram/link", h(deleteTelegramLinkHandler))
	mux.HandleFunc("POST /api/telegram/simulate", h(postTelegramSimulateHandler))

	// Laporan (Jam/Harian/Bulanan + Perbandingan + Ekspor CSV) & Progres Streak
	mux.HandleFunc("GET /api/reports", h(getReportsHandler))
	mux.HandleFunc("GET /api/compare", h(getCompareHandler))
	mux.HandleFunc("GET /api/export", h(exportCsvHandler))
	mux.HandleFunc("POST /api/report/send", h(postReportSendHandler))
	mux.HandleFunc("GET /api/goals", h(getGoalsHandler))
	mux.HandleFunc("POST /api/goals", h(postGoalsHandler))
	mux.HandleFunc("GET /api/goals/year", h(getGoalsYearHandler))

	// Webhooks (untuk agent eksternal)
	mux.HandleFunc("GET /api/webhooks", h(getWebhooksHandler))
	mux.HandleFunc("POST /api/webhooks", h(postWebhooksHandler))
	mux.HandleFunc("POST /api/webhook-echo/{nonce}", h(webhookEchoPostHandler))
	mux.HandleFunc("GET /api/webhook-echo/{nonce}", h(webhookEchoGetHandler))

	// Admin
	mux.HandleFunc("GET /api/admin", h(getAdminHandler))
	mux.HandleFunc("POST /api/admin", h(postAdminHandler))
	mux.HandleFunc("GET /api/admin/devices/{id}/package", h(adminDevicePackageHandler))
	mux.HandleFunc("GET /api/admin/profiles", h(getAdminProfilesHandler))
	mux.HandleFunc("GET /api/admin/users", h(adminUsersHandler))
	mux.HandleFunc("POST /api/admin/users", h(postAdminUsersHandler))
	mux.HandleFunc("POST /api/admin/impersonate", h(impersonateStartHandler))
	mux.HandleFunc("POST /api/admin/impersonate-stop", h(impersonateStopHandler))
	mux.HandleFunc("POST /api/admin/jobs/run", h(adminJobsRunHandler))

	mux.HandleFunc("GET /api/health", h(func(s *AppState, r *http.Request) (*Res, *ApiError) {
		dbOK := s.Pool.Ping(r.Context()) == nil
		return resOk(Obj{"ok": dbOK, "service": "beruangkutub", "time": iso(time.Now().UTC())}), nil
	}))

	return mux
}

# Referensi API & Integrasi BeruangKutub

Semua endpoint backend disajikan di prefix `/api/*`. Autentikasi pengguna memakai cookie sesi `HttpOnly`, sedangkan perangkat ESP32 memakai header `X-Device-Token`.

---

## 1. Integrasi ESP32 Gateway

### `POST /api/ingest`
Dikirim periodik oleh ESP32 (`firmware/main.py`).
- **Header:** `X-Device-Token: pb_...`
- **Body JSON:**
```json
{
  "ok": true,
  "slave": 1,
  "input_raw": [ ... ],
  "holding_raw": [ ... ],
  "room_temp": 29.4,
  "payload_id": "a1b2c3-1797500000-000012",
  "device_ts": 1797500042,
  "interval_sec": 10,
  "cmd_results": [
    { "id": "cmd_1", "ok": true, "readback": 2, "error": null }
  ]
}
```
- Field suhu ruangan menerima alias: `room_temp`, `roomTemp`, `room_temp_c`, `roomTempC`.
- **Respons:**
  - `200 OK`: `{ "ok": true, "readingId": "...", "ts": "...", "intervalSec": 10, "commands": [...] }`
  - `401 Unauthorized`: Token tidak ada atau tidak valid.
  - `402 Payment Required`: Perangkat dinonaktifkan admin (`is_disabled = true`) atau masa aktif habis (`expires_at <= now()`). Firmware ESP32 v5 menahan buffer offline tanpa menghapus data.
  - `429 Too Many Requests`: Melebihi batas `INGEST_RATE_PER_MIN` (default `120` req/menit/token).

### `GET /api/device/config`
Mengambil metadata profil & daftar register tulis yang diizinkan untuk perangkat (`X-Device-Token`).

---

## 2. Autentikasi & Profil Pengguna

| Method & Path | Fungsi |
|---|---|
| `POST /api/auth/login` | Login `{ email, password }` -> set session cookie |
| `POST /api/auth/logout` | Hapus sesi aktif |
| `GET /api/auth/me` | Ambil data user yang sedang login |
| `PATCH /api/me` | Ubah `{ rateRpPerKwh, telegramEnabled, chatId, telegramEvents }` |
| `POST /api/me/password` | Ubah password mandiri `{ oldPassword, newPassword }` |
| `GET /api/meta` | Daftar profil inverter, user (jika admin), dan pengaturan app |

---

## 3. Perangkat, Dashboard & Wilayah BMKG

| Method & Path | Fungsi |
|---|---|
| `GET /api/devices` | Daftar perangkat (termasuk status online, akses & pembacaan terakhir) |
| `GET /api/dashboard?deviceId=...` | Data lengkap Dashboard: live reading, akumulasi hari/bulan ini, 30 hari terakhir, prakiraan BMKG |
| `POST /api/settings` | Kirim perintah tulis Modbus `{ deviceId, key, value, confirmDanger? }` (`428` jika butuh konfirmasi pengaturan berisiko; rate limit 1 cmd/10 dtk/device) |
| `GET /api/device-settings?deviceId=...` | Nilai register inverter terakhir & riwayat 10 perintah terakhir |
| `POST /api/device-location` | Simpan `{ deviceId, label, lat, lon }` untuk cuaca BMKG |
| `POST /api/device-image` | Simpan `{ deviceId, imageUrl }` (kosongkan untuk ilustrasi bawaan) |
| `GET /api/regions?level=...&code=...` | Wilayah Indonesia berjenjang (`provinces`, `regencies`, `districts`, `villages`, `resolve` dari `adm4.csv`) |
| `GET /api/geocode?q=...` | Pencarian lokasi alternatif via Nominatim |

---

## 4. Laporan, Perbandingan & Progres Streak

| Method & Path | Fungsi |
|---|---|
| `GET /api/reports?deviceId=...&period=hourly\|daily\|monthly&month=YYYY-MM&day=YYYY-MM-DD` | Data laporan energi & daftar bulan tersedia |
| `GET /api/compare?deviceId=...&month=YYYY-MM&vs=YYYY-MM` | Perbandingan performa harian antara 2 bulan |
| `GET /api/export?deviceId=...&period=...&month=...&day=...` | Unduh CSV laporan |
| `POST /api/report/send` | Kirim ringkasan laporan bulanan ke Telegram pengguna |
| `GET /api/goals?deviceId=...&month=YYYY-MM` | Status streak aktif, best streak, target harian, dan kalender harian |
| `GET /api/goals/year?deviceId=...&year=YYYY` | Ringkasan kalender tahunan 12 bulan (`g`/`y`/`r`) |
| `POST /api/goals` | Atur target bulanan `{ deviceId, monthlyKwh }` atau `{ deviceId, action: "reset" }` |

---

## 5. Notifikasi, Telegram & Webhook

| Method & Path | Fungsi |
|---|---|
| `GET /api/alerts` | Daftar alert perangkat (parameter opsional `deviceId`, `unread=1`, `limit`) |
| `POST /api/alerts` | `{ action: "read" \| "read-all" \| "test", id?, deviceId? }` |
| `GET / POST /api/notification-prefs` | Kelola 5 aturan notifikasi cerdas (`morningOn`, `pvAnomalyOn`, `nightLoadOn`, `batteryOn`, `goodNewsOn`) |
| `GET / POST / DELETE /api/telegram/link` | Pairing bot Telegram via kode OTP `/start <kode>` |
| `GET /api/webhooks` | Daftar endpoint webhook & riwayat delivery |
| `POST /api/webhooks` | Tambah webhook `{ url, events }` (`reading`, `fault`, `warning`, `offline`, `low_soc`, `high_temp`, `over_load`, `setting_applied`, `test`), atau `{ action: "toggle" \| "delete" \| "test", id }` |

**Verifikasi Signature Webhook:**
Setiap request webhook POST menyertakan header `X-PolarBear-Signature: sha256=<hex_hmac>` (HMAC-SHA256 atas body JSON memakai `secret` endpoint).

---

## 6. Panel Admin (`role === "admin"`)

- **`GET /api/admin`:** Ringkasan jumlah user/device & perangkat yang akan habis masa aktifnya (<= 14 hari). Dengan `?audit=1`, mengembalikan audit log terfilter.
- **`POST /api/admin`:**
  - `onboard`: `{ name, serial, profileKey, ownerUserId?, location?, lat?, lon?, activeDays? }`
  - `extend-device`: `{ deviceId, days }`
  - `toggle-device`: `{ deviceId }`
  - `delete-device`: `{ deviceId }`
  - `assign-device`: `{ deviceId, ownerUserId }`
  - `reveal-token` / `regenerate-token`: `{ deviceId }`
  - `profile-create` / `profile-update` / `profile-delete`: Kelola profil Modbus
  - `create-user` / `update-user` / `set-user-active`: Kelola pengguna
  - `update-settings` / `test-admin-telegram`: Atur ambang alert (`low_soc_pct`, `high_temp_c`, `overload_w`) dan token bot Telegram global.
- **`GET / POST /api/admin/users`:** Cari pengguna, reset password, aktif/nonaktifkan akun.
- **`POST /api/admin/impersonate` & `impersonate-stop`:** Mode Bantu Klien sementara.

---

## 7. Format Profil Inverter Universal (Upload Admin)

Admin dapat mengunggah file `.json` maupun `.csv` pada menu **Admin -> Profil Inverter**:
- **JSON:** Memuat `key`, `vendor`, `model`, `baudrate`, `description`, `decoder: { input: [...], holding: [...] }`, `writable: [...]`, dan `metrics: [...]`.
- **CSV:** Kolom header `section,reg,key,type,scale,label,unit,min,max,options,danger` (`section` = `input`, `holding`, atau `writable`; opsi pilihan dipisah tanda `|`, misal `SBU|SOL|UTI`). Contoh template dapat diunduh langsung di UI Admin.

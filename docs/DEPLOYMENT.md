# Panduan Deployment & Operasional Server

Panduan ini mendokumentasikan konfigurasi produksi **BeruangKutub** di server Debian/Ubuntu dengan **PostgreSQL 17**, **Go (`beruangkutub.service`)**, dan **Caddy** di port `80`.

---

## 1. Environment Variables (`/etc/beruangkutub/env`)

| Variabel | Wajib | Default | Deskripsi |
|---|---|---|---|
| `DATABASE_URL` | Ya | - | URL PostgreSQL (`postgres://beruangkutub:pass@127.0.0.1:5432/beruangkutub?sslmode=disable`) |
| `APP_SECRET` | Ya | - | Secret minimal 16 karakter (`openssl rand -hex 32`) untuk enkripsi token & cookie |
| `PORT` | Tidak | `8080` | Port HTTP internal Go server |
| `SERVER_URL` | Tidak | `http://localhost:3000` | Base URL publik aplikasi |
| `FORCE_INSECURE_COOKIE` | Tidak | `0` | Set `1` jika diakses via HTTP LAN (tanpa HTTPS) agar cookie login tersimpan |
| `ALLOW_PRIVATE_WEBHOOK` | Tidak | `0` | Set `1` jika webhook Agent AI berjalan di IP LAN/lokal |
| `INGEST_RATE_PER_MIN` | Tidak | `120` | Batas maksimum request `POST /api/ingest` per menit per perangkat |
| `DISABLE_JOBS` | Tidak | `0` | Set `1` untuk menonaktifkan background jobs (tidak disarankan di produksi) |
| `CORS_ORIGIN` | Tidak | - | Daftar origin CORS dipisah koma jika dibutuhkan lintas domain |

> File `server/adm4.csv` dan folder `server/profiles/*.json` harus berada satu direktori kerja (WorkingDirectory) dengan binary server atau di dalam `/opt/beruangkutub/server`.

---

## 2. Build & Service Systemd

```bash
# Build binary Go
cd /opt/beruangkutub/server
go test -v ./...
go build -trimpath -o /usr/local/bin/beruangkutub-server .

# Build frontend React
cd /opt/beruangkutub/web
npm ci
npm run check
npm run build
```

Contoh unit `/etc/systemd/system/beruangkutub.service`:
```ini
[Unit]
Description=BeruangKutub Solar Monitor API Server
After=network.target postgresql.service
Requires=postgresql.service

[Service]
Type=simple
WorkingDirectory=/opt/beruangkutub/server
EnvironmentFile=/etc/beruangkutub/env
ExecStart=/usr/local/bin/beruangkutub-server
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
```

Aktifkan layanan:
```bash
systemctl daemon-reload
systemctl enable --now beruangkutub
systemctl status beruangkutub
```

---

## 3. Konfigurasi Caddy (`/etc/caddy/Caddyfile`)

```caddyfile
:80 {
	encode zstd gzip

	handle /api/* {
		reverse_proxy 127.0.0.1:8080
	}

	handle {
		root * /opt/beruangkutub/web/dist
		@assets path /assets/*
		header @assets Cache-Control "public, max-age=31536000, immutable"
		@no_cache not path /assets/* /flow/* /weather/*
		header @no_cache Cache-Control "no-cache, no-store, must-revalidate"
		try_files {path} /index.html
		file_server
	}
}
```
> Header `no-cache, no-store` pada `index.html` memastikan browser langsung mengambil file JS hash terbaru setiap kali aplikasi di-rebuild tanpa perlu hard refresh.

---

## 4. Menambahkan GIF Cuaca BMKG Kustom

Letakkan file `.gif` animasi Anda ke `/opt/beruangkutub/web/public/weather/` (atau langsung ke `web/dist/weather/` untuk produksi instan) dengan nama slug huruf kecil dan strip sesuai teks BMKG:
- Contoh: `hujan-ringan.gif`, `cerah-berawan.gif`, `hujan-petir.gif`, `berangin.gif`, `kabut.gif`.
- Jika slug spesifik belum tersedia, kartu cuaca otomatis jatuh ke aset fallback: `clear.gif`, `partly.gif`, `cloudy.gif`, atau `rain.gif`.

---

## 5. Pemeliharaan & Backup Database

```bash
# Cek log server & Caddy
journalctl -u beruangkutub -n 50 --no-pager
journalctl -u caddy -n 30 --no-pager

# Backup database PostgreSQL harian
pg_dump beruangkutub -Fc -f "/root/backup_beruangkutub_$(date +%F).dump"
```

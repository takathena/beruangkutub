# BeruangKutub (PolarBear Lite)

Sistem pemantauan dan kontrol inverter PLTS berbasis **ESP32 (MicroPython)**, **Go + PostgreSQL 17**, dan **React 19 + Hairline UI + Apache ECharts**. Dirancang ringan, cepat, berbahasa Indonesia, serta kompatibel penuh dengan gateway ESP32 di lapangan.

> **Dokumentasi Lanjutan:**
> - [Referensi API & Integrasi ESP32 / Webhook](docs/API.md)
> - [Panduan Deployment Server, Systemd & Caddy](docs/DEPLOYMENT.md)
> - [Firmware ESP32 v5 & Wiring RS485 + DHT22](firmware/README.md)

---

## Arsitektur Sistem

```
Inverter (Growatt FC04 / Deye FC03) + DHT22 (GPIO27)
        |  Modbus RTU RS485 (GPIO16/17/4)
        v
   ESP32 Gateway  --(POST /api/ingest tiap 10s)-->  Caddy (:80)
   (MicroPython v5)                                    |-- /api/*  --> Go Server (:8080) --> PostgreSQL 17
                                                       |-- /*      --> React Static Bundle (web/dist)
                                                                          |-- Background Jobs (60s tick):
                                                                              Cuaca BMKG, Alert, Telegram, Webhook
```

---

## Fitur Utama & Cara Kerjanya

### 1. Tampilan Terpisah per Ukuran Layar
Aplikasi tidak hanya mengandalkan grid responsif CSS, melainkan mendeteksi ukuran layar melalui `useViewportMode`:
- **Mobile (`< 768px`):** Header ringkas, bottom navigation bar (`Beranda`, `Inverter`, `Laporan`, `Alert`, `Lainnya`), WeatherCard horizontal di paling atas Dashboard, dan kartu preview inverter menyamping di paling bawah.
- **Tablet (`768 - 1199px`):** Rail ikon vertikal ramping di kiri dan grid 2 kolom.
- **Desktop (`>= 1200px`):** Sidebar penuh dengan pemilih inverter (`DeviceSelect`), layout 2 kolom Dashboard, serta grafik penuh di bagian bawah.

### 2. Dashboard Monitoring Real-Time
- **4 KPI Toggle Card (`PV`, `Beban`, `Baterai`, `PLN`):** Klik salah satu kartu untuk berganti antara nilai watt real-time dan akumulasi energi harian (`kWh`).
- **Diagram Aliran Energi SVG (`EnergyFlow`):** Garis siku 90 derajat tanpa node gateway, animasi aliran daya live saat inverter online, serta waktu pembaruan terakhir (`Diperbarui pukul HH.MM WIB`), `Suhu inverter`, `Suhu ruangan` (dari sensor DHT22 GPIO27 ESP32), `Kemandirian (%)`, dan `PV terpakai (%)`.
- **Ringkasan Bulan Ini & Proyeksi:** Klik kartu untuk berganti antara penghematan bulan berjalan vs proyeksi harian dan rata-rata 7 hari terakhir.
- **Hemat Bulan Ini (`ActivityRings`):** Lingkaran progres target bulanan & harian; klik untuk ganti satuan `kWh <-> Rp`, atau klik ikon menu (`...`) untuk mengubah target bulanan manual.
- **Cuaca BMKG & Slot GIF Kustom:** Mengambil prakiraan resmi BMKG (tanpa Open-Meteo) berdasarkan koordinat perangkat. GIF kondisi cuaca dimuat dari `web/public/weather/<bmkgSlug>.gif` (mis. `hujan-ringan.gif`, `cerah-berawan.gif`) dengan fallback ke `clear.gif`, `partly.gif`, `cloudy.gif`, dan `rain.gif`.
- **Neraca Energi Harian (Apache ECharts):** Grafik batang bertumpuk sumber daya harian (`PV langsung`, `Baterai`, `PLN`) dibanding kurva `Beban`.

### 3. Perangkat & Kontrol Inverter (Write Modbus)
- Kartu perangkat menampilkan 4 metrik utama (`PV`, `PLN`, `Beban`, `Baterai`).
- Panel detail dibagi menjadi 4 tab:
  1. **Live & Aliran:** Diagram aliran langsung, SOC ring baterai, status pengisian.
  2. **Info & Token:** Masa aktif perangkat, pemilik, lokasi, serta tombol Lihat/Buat Ulang `X-Device-Token` (khusus admin).
  3. **Atur Inverter:** Dikelompokkan menjadi **Utama**, **Jadwal TOU**, dan **Lanjutan (Berisiko)** (memerlukan modal konfirmasi sebelum perintah dikirim). Nilai ditulis ke antrean perintah server -> diambil ESP32 saat `POST /api/ingest` berikutnya -> diverifikasi lewat read-back Modbus. Rate limit perintah: 1 perintah/perangkat per 10 detik.
  4. **Lokasi & Foto:** Pemilihan wilayah Indonesia berjenjang (**Provinsi -> Kabupaten/Kota -> Kecamatan -> Desa/Kelurahan**) yang otomatis mengunci koordinat BMKG dari `server/adm4.csv`, plus URL foto perangkat.

### 4. Laporan, Ekspor CSV & Perbandingan
Menggabungkan laporan periodik dan perbandingan bulan dalam satu halaman:
- **Rentang Waktu:** `Hari Ini` (per jam dengan dropdown hari), `Bulanan` (per hari dengan dropdown bulan), dan `Tahunan` (ringkasan per bulan).
- **Semua KPI Menampilkan kWh & Nilai Rupiah:** Termasuk estimasi nilai produksi PV, nilai konsumsi beban, biaya impor PLN, dan total penghematan berdasarkan tarif `Rp/kWh` pengguna.
- **Tabel Sortable:** Klik judul kolom manapun (`Periode`, `PV`, `Beban`, `Charge`, `Discharge`, `Impor PLN`, `Hemat`) untuk mengurutkan naik/turun.
- **Ekspor & Telegram:** Unduh CSV (`/api/export`) atau kirim ringkasan ke Telegram.
- **Perbandingan:** Bandingkan performa dan biaya grid/penghematan antara dua bulan menggunakan dropdown pemilih bulan.

### 5. Progres (Streak & Kalender)
- **Cara Kerja Sistem Streak:**
  - Server menjumlahkan penghematan harian (`hemat_kwh`) di tabel `daily_energy` (zona waktu WIB / UTC+7).
  - **Target Harian** = `Target Bulanan / 30` (default otomatis `30 kWh/bulan` = `1,0 kWh/hari`, atau rata-rata 3 bulan terakhir bila lebih tinggi).
  - Hari dinyatakan **terpenuhi** apabila `hemat_kwh >= Target Harian`. Khusus hari ini, streak kemarin belum terputus sebelum pergantian hari (23:59 WIB); bar progres menunjukkan kekurangan kWh untuk menyalakan streak hari ini.
  - Saat memilih bulan lampau pada **Kalender Tahunan** (grid `3x4` bulan dengan dot `7x4` mingguan), kartu kiri otomatis menampilkan rekap bulan tersebut (**Streak terpanjang**, **Memenuhi target**, dan **Tidak memenuhi**).

### 6. Notifikasi, Telegram & Webhook untuk Agent AI
- **Notifikasi (`/api/alerts`):** Daftar peringatan dengan filter mengambang dan aksi geser (`Tandai dibaca`, `Buka perangkat`).
- **Bot Telegram & 5 Aturan Cerdas:** Tautkan chat Telegram via OTP `/start <kode>`, aktifkan alert real-time (`fault`, `warning`, `offline`, `low_soc`, `high_temp`, `over_load`) serta ringkasan cerdas harian.
- **Webhook (`Pengaturan -> Webhook Agent`):** Kirim JSON bertanda tangan HMAC-SHA256 ke endpoint eksternal (termasuk event `reading` tiap pembaruan telemetri) agar Agent AI atau sistem automasi Anda dapat membaca data secara real-time, lengkap dengan tombol uji ping dan riwayat pengiriman.

### 7. Panel Admin & Masa Aktif Fleksibel
- **Tambah & Kelola Perangkat:** Onboarding dengan input manual **Masa Aktif (Hari)** (kosongkan = tanpa batas, tanpa paket harga/trial), perpanjang hari manual, aktif/nonaktifkan perangkat, pindah pemilik, atau hapus perangkat. Perangkat nonaktif/kadaluwarsa otomatis menerima `HTTP 402` di endpoint `/api/ingest`.
- **Upload Profil Inverter Universal (Super Admin):** Unggah definisi register Modbus berformat `.json` atau `.csv` langsung dari tab **Profil Inverter** (tersedia tombol unduh contoh JSON & CSV) tanpa mengubah kode program.
- **Manajemen Pengguna & Bantu Klien:** Buat akun klien/admin, reset password, aktif/nonaktifkan user, dan fitur *Bantu Klien* (impersonate sementara).
- **Audit Log & Pengaturan Server:** Lacak semua perubahan sensitif serta atur ambang alert global (`low_soc_pct`, `high_temp_c`, `overload_w`) dan token bot Telegram.

---

## Kapasitas Data & Batas Ingest Server

| Parameter | Nilai Default | Keterangan |
|---|---|---|
| Rate limit per menit | **120 req/menit/token** | Dapat diubah via `INGEST_RATE_PER_MIN`. Kelebihan batas dibalas `HTTP 429`. |
| Interval default ESP32 | **10 detik (`6 req/menit`)** | Dapat diatur server per perangkat lewat field `intervalSec`. |
| Kapasitas per hari | **Tidak dibatasi (Unlimited)** | ~`8.640` data/hari pada interval 10 dtk; maks teoretis ~`172.800` req/hari/device. |
| Deduplikasi payload | **7 hari (`ingest_dedupe`)** | Mencegah duplikasi data buffer offline memakai `payload_id`. |
| Offline buffer ESP32 | **50 payload** | Data tetap disimpan di RAM ESP32 saat WiFi putus atau server membalas `HTTP 402`. |

---

## Struktur Direktori

```
beruangkutub/
|-- server/                  # Backend Go + PostgreSQL 17
|   |-- migrations/          # Skema SQL (001_init.sql)
|   |-- profiles/            # Profil Modbus bawaan (.json)
|   |-- adm4.csv             # Database 82.279 kode wilayah & koordinat BMKG
|   |-- main.go, routes.go   # Server HTTP & routing Go 1.22+ ServeMux
|   |-- ingest.go            # Endpoint telemetry ESP32, decoder, queue command
|   |-- weather.go           # BMKG forecast + wilayah.id cascade & adm4 lookup
|   |-- jobs.go, smart.go    # Worker 60s: offline/expiry sweep, weather, smart rules
|   |-- handlers_*.go        # Auth, Devices, Dashboard, Reports, Goals, Admin, Webhook
|   `-- main_test.go         # Unit tests Go
|-- web/                     # Frontend React 19 + TypeScript + Tailwind v4
|   |-- public/flow/         # Ikon diagram energi SVG/PNG
|   |-- public/weather/      # Aset GIF cuaca BMKG (clear, partly, cloudy, rain, dll)
|   `-- src/
|       |-- hooks/           # useViewportMode.ts (mobile / tablet / desktop)
|       |-- layouts/         # Shells.tsx (MobileShell, TabletShell, DesktopShell)
|       |-- components/      # Hairline UI, EChartBox, EnergyFlow, WeatherCard, UiSelect, dll
|       `-- pages/           # Login, Dashboard, Devices, Alerts, Reports, Progress, Settings, Admin
|-- firmware/                # Firmware ESP32 MicroPython tunggal (main.py + README)
`-- docs/                    # Dokumentasi API & Panduan Deployment
```

---

## Menjalankan Secara Lokal (Development)

### Prasyarat
- **Go** >= 1.24
- **PostgreSQL** >= 15 (disarankan PostgreSQL 17)
- **Node.js** >= 20 & `npm`

### 1. Database & Backend Go
```bash
createdb beruangkutub
export DATABASE_URL="postgres://user:pass@127.0.0.1:5432/beruangkutub?sslmode=disable"
export APP_SECRET="$(openssl rand -hex 32)"
export FORCE_INSECURE_COOKIE=1

cd server
go test -v ./...
go run .
# Server aktif di http://127.0.0.1:8080
# Admin awal dibuat otomatis: owner@polarbear.id / polarbear123
```

### 2. Frontend React + Vite
```bash
cd web
npm install
npm run dev      # dev server (proxy /api ke localhost:8080)
npm run check    # typecheck TypeScript
npm run build    # hasil produksi di web/dist/
```

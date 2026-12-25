# Firmware ESP32 PolarBear / BeruangKutub (v5)

File tunggal `main.py` untuk MicroPython di ESP32 (kompatibel penuh dengan server BeruangKutub & PolarBear).

## Fitur Utama
- **DHT22 di GPIO27:** Membaca suhu ruangan dan otomatis mengirimnya di payload `"room_temp"`.
- **Tombol `BOOT` (GPIO0) Dua Level:**
  - **Tahan 3 â€“ 7,9 detik** (LED GPIO2 berkedip cepat, lalu lepas): reset **WiFi saja** (`wifi_ssid` & `wifi_pass`), **Server URL & Device Token tetap tersimpan**, lalu masuk Captive Portal.
  - **Tahan â‰¥ 8 detik** (LED GPIO2 menyala solid): reset **penuh** (`WiFi` + `Server URL` + `Device Token`), lalu masuk Captive Portal Setup Lengkap.
- **Captive Portal Setup (`PolarBear-XXXX` / `http://192.168.4.1`):** Tersedia scan WiFi otomatis, input Server URL (default `http://10.10.66.11`), dan Device Token.
- **Dashboard Lokal ESP32 (`http://<IP-ESP32>/`):** Saat ESP32 terhubung WiFi rumah/kantor, buka IP lokal ESP32 di browser untuk melihat status sync, nilai live PV/Beban/Baterai/PLN/Suhu Inverter/Suhu Ruangan DHT22, serta ubah konfigurasi WiFi/Server/Token lewat jaringan lokal.

## Wiring RS485 & DHT22
| Modul / Sensor | Pin ESP32 |
|---|---|
| MAX485 `DI` | `GPIO17` (TX2) |
| MAX485 `RO` | `GPIO16` (RX2) |
| MAX485 `DE + RE` | `GPIO4` |
| Sensor `DHT22 DATA` | `GPIO27` (disarankan pull-up 4.7kâ€“10k ke 3.3V bila bukan modul 3-pin) |
| Tombol Reset | `GPIO0` (`BOOT` bawaan devkit) |
| LED Indikator | `GPIO2` (LED internal ESP32) |

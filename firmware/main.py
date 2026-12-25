# PolarBear Gateway â€” Firmware ESP32 (MicroPython) v5 â€” SATU FILE
# Kompatibel 100% dengan Server BeruangKutub (Go + PostgreSQL) & PolarBear
#
# Fitur v5:
#   - DHT22 GPIO27      : baca suhu ruangan -> dikirim sebagai field "room_temp"
#   - Tombol BOOT (GPIO0):
#       * Tahan 3 - 7.9 dtk (LED kedip cepat, lalu lepas) -> Reset WiFi saja (Server & Token tetap aman)
#       * Tahan >= 8 dtk (LED menyala solid)               -> Reset penuh (WiFi + Server URL + Token)
#   - Captive Portal (AP PolarBear-XXXX / 192.168.4.1): scan WiFi otomatis + setting Server URL & Token
#   - Mini Live Dashboard Lokal (http://<IP-ESP32>/): pantau PV, Beban, Baterai, PLN, Suhu Inv/DHT22 & ubah config via LAN
#   - Auto-deteksi Modbus: Growatt SPF (FC04) vs Deye/Sunsynk 1-phase/3-phase (FC03)
#   - Offline ring buffer 50 payload, NTP device_ts, payload_id dedupe, backoff HTTP 402

import network, socket, select, time, json, machine, gc, os, binascii
from machine import UART, Pin

try:
    import urequests as requests
except ImportError:
    import requests

try:
    import dht
except ImportError:
    dht = None

# ================== KONFIGURASI BAWAAN ==================
# Dapat diubah langsung lewat Captive Portal atau Dashboard Lokal tanpa edit kode.
DEFAULT_SERVER_URL = "http://10.10.66.11"
DEFAULT_DEVICE_TOKEN = ""                     # Opsional: isi token default atau atur lewat Portal UI

SLAVE_CANDIDATES = [1, 11]
POLL_MS = 10000                               # Interval kirim default (ms): 10 detik
POLL_MS_MIN = 5000
POLL_MS_MAX = 3600000
HOLDING_EVERY = 5

READ_MODE = "auto"                            # "auto" | "input" | "holding"
_mode = None
HOLDING_BLOCK_START = 0
HOLDING_BLOCK_COUNT = 280                     # Deye 1-phase: 0..279
HOLDING_BLOCK_COUNT_3PH = 731                 # Deye 3-phase: 0..730
INPUT_BLOCK_START = 0
INPUT_BLOCK_COUNT = 90
INPUT_HOLDING_COUNT = 45

DHT_PIN = 27                                  # Pin sensor DHT22 (suhu ruangan)
DHT_MIN_INTERVAL_MS = 3000
LED_PIN = 2                                   # LED internal ESP32
BTN_PIN = 0                                   # Tombol BOOT ESP32
WIFI_RESET_MS = 3000                          # Tahan 3 - 7.9 dtk: reset WiFi saja
FULL_RESET_MS = 8000                          # Tahan >= 8 dtk: reset WiFi + Server URL + Token

BUFFER_MAX = 50
NTP_SERVER = "pool.ntp.org"
NTP_RETRY_S = 600
NTP_REFRESH_S = 6 * 3600
BAUD = 9600
UART_TX = 17
UART_RX = 16
DE_RE_PIN = 4                                 # None bila modul RS485 auto-direction
MIN_GAP_MS = 900
HTTP_TIMEOUT = 8
PORTAL_TIMEOUT_MS = 15 * 60 * 1000
AP_PREFIX = "PolarBear-"
IP_BYTES = b"\xc0\xa8\x04\x01"                # 192.168.4.1
CONFIG_FILE = "config.json"
DEBUG = True
SELFTEST = False
# ========================================================

_payload_seq = 0
_boot_tag = None

# Status runtime untuk Dashboard Lokal ESP32
_rt = {
    "ok": False, "err": "Menunggu siklus pertama", "http": 0, "http_msg": "-",
    "mode": "-", "slave": SLAVE_CANDIDATES[0],
    "pv_w": 0, "load_w": 0, "batt_w": 0, "soc": 0, "grid_w": 0,
    "inv_temp": None, "room_temp": None, "last_ok_ms": 0,
}

WRITE_ALLOWED = {
    1: (0, 2), 2: (0, 2), 3: (0, 23), 4: (0, 23), 5: (0, 23), 6: (0, 23),
    22: (0, 1), 34: (10, 130), 35: (500, 580), 36: (500, 560), 37: (444, 514),
}


def log(*a):
    if DEBUG:
        print(*a)


# ---------- Watchdog & LED ----------
try:
    wdt = machine.WDT(timeout=60000)
except Exception:
    wdt = None


def feed():
    if wdt:
        wdt.feed()


try:
    _led = Pin(LED_PIN, Pin.OUT, value=0)
except Exception:
    _led = None


def led_set(v):
    if _led:
        try:
            _led.value(1 if v else 0)
        except Exception:
            pass


# ---------- Config Persistensi (WiFi + Server URL + Token + Portal Mode) ----------
def load_cfg():
    d = {}
    try:
        with open(CONFIG_FILE) as f:
            d = json.load(f) or {}
    except Exception:
        d = {}
    return {
        "wifi_ssid": str(d.get("wifi_ssid", "")).strip(),
        "wifi_pass": str(d.get("wifi_pass", "")),
        "server_url": str(d["server_url"] if "server_url" in d else DEFAULT_SERVER_URL).strip(),
        "device_token": str(d["device_token"] if "device_token" in d else DEFAULT_DEVICE_TOKEN).strip(),
        "portal_mode": str(d.get("portal_mode", "")).strip(),
    }


def save_cfg(cfg):
    with open(CONFIG_FILE, "w") as f:
        f.write(json.dumps(cfg))


def _apply_reset(kind):
    """kind = 'wifi' (reset SSID/Pass saja) | 'full' (reset WiFi + Server + Token)."""
    cfg = load_cfg()
    cfg["wifi_ssid"] = ""
    cfg["wifi_pass"] = ""
    if kind == "full":
        cfg["server_url"] = DEFAULT_SERVER_URL
        cfg["device_token"] = ""
        cfg["portal_mode"] = "full"
        log("FULL RESET (8 dtk): WiFi, Server URL & Token direset!")
    else:
        cfg["portal_mode"] = "wifi"
        log("WIFI RESET (3 dtk): WiFi direset, Server URL & Token dipertahankan.")
    save_cfg(cfg)
    led_set(0)
    time.sleep_ms(300)
    machine.reset()


# ---------- Tombol BOOT: 3 dtk Reset WiFi vs 8 dtk Full Reset ----------
_btn = Pin(BTN_PIN, Pin.IN, Pin.PULL_UP)
_press_start = None
_last_blink = 0


def poll_boot_button():
    """Deteksi tahan tombol BOOT dengan umpan balik LED:
       - < 3 dtk saat dilepas     : abaikan
       - 3..7.9 dtk saat dilepas  : reset WiFi saja ('wifi')
       - >= 8 dtk (ditahan)       : konfirmasi penuh -> langsung reset penuh ('full')
    """
    global _press_start, _last_blink
    now = time.ticks_ms()
    pressed = (_btn.value() == 0)

    if pressed:
        if _press_start is None:
            _press_start = now
            return None
        held = time.ticks_diff(now, _press_start)
        if held >= FULL_RESET_MS:
            led_set(1)
            _press_start = None
            _apply_reset("full")
            return "full"
        if held >= WIFI_RESET_MS:
            if time.ticks_diff(now, _last_blink) >= 120:
                _last_blink = now
                if _led:
                    led_set(1 - _led.value())
        return None
    else:
        if _press_start is not None:
            held = time.ticks_diff(now, _press_start)
            _press_start = None
            led_set(0)
            if held >= FULL_RESET_MS:
                _apply_reset("full")
                return "full"
            if held >= WIFI_RESET_MS:
                _apply_reset("wifi")
                return "wifi"
    return None


# ---------- Sensor Suhu Ruangan DHT22 (GPIO27) ----------
_dht_dev = None
_last_dht_ms = -10000
_last_room_temp = None


def read_room_temp():
    """Baca suhu DHT22 pada GPIO27 (non-fatal bila sensor belum terpasang)."""
    global _dht_dev, _last_dht_ms, _last_room_temp
    if dht is None or DHT_PIN is None:
        return None
    now = time.ticks_ms()
    if time.ticks_diff(now, _last_dht_ms) < DHT_MIN_INTERVAL_MS:
        return _last_room_temp
    _last_dht_ms = now
    try:
        if _dht_dev is None:
            _dht_dev = dht.DHT22(Pin(DHT_PIN))
        _dht_dev.measure()
        t = float(_dht_dev.temperature())
        if -20.0 <= t <= 85.0:
            _last_room_temp = round(t, 1)
    except Exception as e:
        log("DHT22 (pin %s) baca gagal:" % DHT_PIN, e)
    return _last_room_temp


# ---------- UART / RS485 Modbus ----------
_uart_kw = dict(baudrate=BAUD, tx=UART_TX, rx=UART_RX, bits=8, parity=None, stop=1)
try:
    uart = UART(2, rxbuf=1024, **_uart_kw)
except TypeError:
    uart = UART(2, **_uart_kw)

de_re = Pin(DE_RE_PIN, Pin.OUT, value=0) if DE_RE_PIN is not None else None
slave_id = SLAVE_CANDIDATES[0]
_last_cmd = time.ticks_ms()


def crc16(data):
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc


def _txrx(req, resp_len, timeout_ms=700):
    global _last_cmd
    wait = MIN_GAP_MS - time.ticks_diff(time.ticks_ms(), _last_cmd)
    if wait > 0:
        time.sleep_ms(wait)
    while uart.any():
        uart.read()

    frame = req + crc16(req).to_bytes(2, "little")
    if de_re is not None:
        de_re.value(1)
    uart.write(frame)
    try:
        uart.flush()
    except AttributeError:
        time.sleep_ms(len(frame) * 2 + 5)
    time.sleep_ms(2)
    if de_re is not None:
        de_re.value(0)

    buf = b""
    t0 = time.ticks_ms()
    while time.ticks_diff(time.ticks_ms(), t0) < timeout_ms:
        if uart.any():
            buf += uart.read() or b""
            if len(buf) >= resp_len:
                break
            if len(buf) >= 5 and buf[1] & 0x80:
                break
        time.sleep_ms(5)
    _last_cmd = time.ticks_ms()

    if len(buf) < 5:
        raise OSError("timeout modbus")
    if crc16(buf[:-2]) != int.from_bytes(buf[-2:], "little"):
        raise OSError("CRC salah")
    if buf[1] & 0x80:
        raise OSError("exception modbus %d" % buf[2])
    return buf


def read_regs(fc, addr, count):
    req = bytes([slave_id, fc, addr >> 8, addr & 0xFF, count >> 8, count & 0xFF])
    buf = _txrx(req, 5 + 2 * count)
    return [(buf[3 + 2 * i] << 8) | buf[4 + 2 * i] for i in range(count)]


def read_retry(fc, addr, count, tries=2):
    for i in range(tries):
        try:
            return read_regs(fc, addr, count)
        except OSError:
            if i == tries - 1:
                raise


def write_reg(addr, val):
    req = bytes([slave_id, 6, addr >> 8, addr & 0xFF, val >> 8, val & 0xFF])
    _txrx(req, 8)


def read_block(fc, start, count):
    out = []
    off = 0
    while off < count:
        n = min(45, count - off)
        out += read_retry(fc, start + off, n)
        off += n
    return out


def read_input_all():
    m = current_mode()
    if m is None:
        raise OSError("mode register belum terdeteksi")
    if m == "holding":
        return read_block(3, HOLDING_BLOCK_START, HOLDING_BLOCK_COUNT)
    first = min(45, INPUT_BLOCK_COUNT)
    out = read_retry(4, INPUT_BLOCK_START, first)
    off = first
    while off < INPUT_BLOCK_COUNT:
        n = min(45, INPUT_BLOCK_COUNT - off)
        try:
            out += read_retry(4, INPUT_BLOCK_START + off, n)
        except OSError:
            out += [0] * n
            break
        off += n
    return out


def read_holding_all():
    m = current_mode()
    if m is None:
        raise OSError("mode register belum terdeteksi")
    if m == "holding":
        return read_block(3, HOLDING_BLOCK_START, HOLDING_BLOCK_COUNT)
    return read_retry(3, 0, INPUT_HOLDING_COUNT)


def detect_slave():
    global slave_id
    for sid in SLAVE_CANDIDATES:
        slave_id = sid
        for fc in (3, 4):
            try:
                read_regs(fc, 0, 1)
                log("Inverter menjawab di alamat", sid, "FC", fc)
                return True
            except OSError:
                pass
        feed()
    slave_id = SLAVE_CANDIDATES[0]
    return False


def _probe(fc, addr, count, tries=3):
    for i in range(tries):
        try:
            return read_regs(fc, addr, count)
        except OSError:
            feed()
            if i + 1 < tries:
                time.sleep_ms(120)
    return None


def _looks_like_growatt(regs):
    if not regs or all(v == 0 or v == 0xFFFF for v in regs):
        return False
    if len(regs) > 1 and regs[1] > 7000:
        return False
    if len(regs) > 18 and regs[18] > 100:
        return False
    return True


def _holding_fingerprint_ok():
    fp = _probe(3, 150, 35, tries=2)
    if not fp:
        return False
    return (1500 <= fp[0] <= 2800 and 3000 <= fp[33] <= 6500 and fp[34] <= 100)


def detect_read_mode(force=False):
    global _mode, HOLDING_BLOCK_COUNT
    if READ_MODE in ("input", "holding"):
        _mode = READ_MODE
        return _mode
    if _mode is not None and not force:
        return _mode

    prev = _mode
    if prev == "holding":
        dt = _probe(3, 0, 1, tries=2)
        if dt is not None:
            HOLDING_BLOCK_COUNT = HOLDING_BLOCK_COUNT_3PH if (dt[0] & 0xFF00) in (0x0500, 0x0600) else 280
            _mode = "holding"
            return _mode
    elif prev == "input":
        ir = _probe(4, INPUT_BLOCK_START, min(20, INPUT_BLOCK_COUNT), tries=2)
        if ir is not None and _looks_like_growatt(ir):
            _mode = "input"
            return _mode

    ir = _probe(4, INPUT_BLOCK_START, min(20, INPUT_BLOCK_COUNT), tries=3)
    if ir is not None and _looks_like_growatt(ir):
        _mode = "input"
        return _mode

    dt = _probe(3, 0, 1, tries=3)
    if dt is None:
        _mode = None
        return _mode

    val = dt[0]
    top = val & 0xFF00
    deye_type = top in (0x0100, 0x0300, 0x0500, 0x0600)
    if deye_type or _holding_fingerprint_ok():
        HOLDING_BLOCK_COUNT = HOLDING_BLOCK_COUNT_3PH if top in (0x0500, 0x0600) else 280
        _mode = "holding"
        return _mode

    _mode = None
    return _mode


def current_mode():
    global _mode
    if READ_MODE in ("input", "holding"):
        return READ_MODE
    if _mode is None:
        detect_read_mode()
    return _mode


# ---------- Helper Angka & Ringkasan Telemetri Lokal ----------
def u32(h, l):
    return (h << 16) | l


def s16(v):
    return v - 0x10000 if v & 0x8000 else v


def s32(h, l):
    v = u32(h, l)
    return v - (1 << 32) if v & 0x80000000 else v


def _update_rt_telemetry(ir, room_t):
    m = current_mode()
    _rt["mode"] = "Deye FC03" if m == "holding" else ("Growatt FC04" if m == "input" else "-")
    _rt["slave"] = slave_id
    _rt["room_temp"] = room_t
    if not ir:
        return
    try:
        if m == "holding" and len(ir) > 190:
            _rt["pv_w"] = int(ir[186] + ir[187])
            _rt["load_w"] = int(s16(ir[178]))
            _rt["batt_w"] = int(s16(ir[190]))
            _rt["soc"] = int(ir[184])
            _rt["grid_w"] = int(s16(ir[169])) if len(ir) > 169 else 0
            _rt["inv_temp"] = round(ir[91] * 0.1 - 100.0, 1)
        elif m == "input" and len(ir) > 78:
            _rt["pv_w"] = round(u32(ir[3], ir[4]) * 0.1)
            _rt["load_w"] = round(u32(ir[9], ir[10]) * 0.1)
            _rt["batt_w"] = round(s32(ir[77], ir[78]) * 0.1)
            _rt["soc"] = int(ir[18])
            _rt["grid_w"] = round(s32(ir[36], ir[37]) * 0.1)
            _rt["inv_temp"] = round(ir[25] * 0.1, 1)
    except Exception:
        pass


# ---------- Waktu NTP ----------
_time_synced = False
_last_ntp = 0


def sync_time(force=False):
    global _time_synced, _last_ntp
    now = time.ticks_ms()
    if not force and _time_synced and time.ticks_diff(now, _last_ntp) < NTP_REFRESH_S * 1000:
        return True
    try:
        import ntptime
        ntptime.host = NTP_SERVER
        ntptime.settime()
        _time_synced = True
        _last_ntp = now
        return True
    except Exception:
        _last_ntp = now
        return False


def _epoch_from_utc(tm):
    y, mo, d, hh, mm, ss = tm[0], tm[1], tm[2], tm[3], tm[4], tm[5]
    y2 = y - (1 if mo <= 2 else 0)
    era = (y2 if y2 >= 0 else y2 - 399) // 400
    yoe = y2 - era * 400
    doy = (153 * (mo + (-3 if mo > 2 else 9)) + 2) // 5 + d - 1
    doe = yoe * 365 + yoe // 4 - yoe // 100 + doy
    days = era * 146097 + doe - 719468
    return days * 86400 + hh * 3600 + mm * 60 + ss


def device_ts():
    if not _time_synced:
        return None
    try:
        tm = time.gmtime()
        if tm[0] >= 2020:
            return _epoch_from_utc(tm)
    except Exception:
        pass
    return None


# ---------- WiFi ----------
_wlan_sta = network.WLAN(network.STA_IF)


def wifi_connect(ssid, password, timeout_ms=15000):
    _wlan_sta.active(True)
    if _wlan_sta.isconnected():
        return _wlan_sta
    log("Konek WiFi ke", ssid, "...")
    try:
        _wlan_sta.connect(ssid, password)
    except Exception as e:
        log("wlan.connect gagal:", e)
    t0 = time.ticks_ms()
    while not _wlan_sta.isconnected():
        if time.ticks_diff(time.ticks_ms(), t0) > timeout_ms:
            log("WiFi gagal tersambung.")
            return _wlan_sta
        feed()
        poll_boot_button()
        time.sleep_ms(250)
    log("WiFi OK:", _wlan_sta.ifconfig())
    return _wlan_sta


def scan_wifi_list():
    """Scan SSID sekitar dengan aman untuk UI Captive Portal / Dashboard Lokal."""
    out = []
    try:
        _wlan_sta.active(True)
        nets = _wlan_sta.scan()
        seen = set()
        for row in sorted(nets, key=lambda r: r[3], reverse=True):
            s = row[0].decode("utf-8", "ignore").strip()
            if s and s not in seen:
                seen.add(s)
                out.append({"ssid": s, "rssi": int(row[3]), "open": int(row[4]) == 0})
            if len(out) >= 14:
                break
    except Exception as e:
        log("WiFi scan error:", e)
    return out


# ---------- HTTP Post Ingest ke Server BeruangKutub ----------
def _api_url(server_url):
    u = (server_url or DEFAULT_SERVER_URL).rstrip("/")
    return u if u.endswith("/api/ingest") else u + "/api/ingest"


def post_ingest(payload, cfg):
    headers = {"Content-Type": "application/json", "X-Device-Token": cfg["device_token"]}
    body = json.dumps(payload)
    url = _api_url(cfg["server_url"])
    try:
        r = requests.post(url, data=body, headers=headers, timeout=HTTP_TIMEOUT)
    except TypeError:
        r = requests.post(url, data=body, headers=headers)
    try:
        status = r.status_code
        try:
            obj = json.loads(r.text or "{}")
        except Exception:
            obj = None
        return status, obj
    finally:
        r.close()


offline_buffer = []


def enqueue(payload):
    if len(offline_buffer) >= BUFFER_MAX:
        offline_buffer.pop(0)
    offline_buffer.append(payload)
    gc.collect()


def run_cmd(c):
    res = {"id": c.get("id"), "ok": False, "readback": None, "error": None}
    try:
        reg = int(c["reg"])
        val = int(c["value"])
        if c.get("min") is not None and c.get("max") is not None:
            lo, hi = int(c["min"]), int(c["max"])
        else:
            lo, hi = WRITE_ALLOWED.get(reg, (0, 65535))
        if reg not in WRITE_ALLOWED and c.get("min") is None:
            raise ValueError("register %d tidak diizinkan" % reg)
        if not lo <= val <= hi:
            raise ValueError("nilai %d di luar rentang %d-%d" % (val, lo, hi))

        write_reg(reg, val)
        feed()
        time.sleep_ms(1000)

        ok = False
        rb = None
        for _ in range(3):
            feed()
            rb = read_retry(3, reg, 1)[0]
            res["readback"] = rb
            if rb == val:
                ok = True
                break
            time.sleep_ms(500)
        res["ok"] = ok
        if not ok:
            res["error"] = "read-back %s != %d" % (rb, val)
    except Exception as e:
        res["error"] = str(e)
    return res


# ---------- Web UI Ringan (Captive Portal Setup + Mini Live Dashboard Lokal) ----------
# Ukuran HTML+CSS+JS < 7 KB, 0 library eksternal, aman untuk heap ESP32 tanpa PSRAM.
WEB_HTML = """<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PolarBear ESP32 Gateway</title><style>
:root{--bg:#121316;--card:#1b1d22;--bd:#2c303a;--fg:#f1f3f5;--mut:#9098a7;--ac:#22c55e;--bl:#3b82f6;--wr:#f59e0b;--rd:#ef4444}
*{box-sizing:border-box}body{margin:0;padding:16px;font-family:system-ui,-apple-system,sans-serif;background:var(--bg);color:var(--fg);font-size:14px}
.w{max-width:520px;margin:0 auto;display:grid;gap:12px}
.c{background:var(--card);border:1px solid var(--bd);border-radius:14px;padding:16px}
.row{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap}
h1{font-size:17px;margin:0}.sub{font-size:11.5px;color:var(--mut);margin-top:2px}
.bg{font-size:11px;font-weight:600;padding:3px 9px;border-radius:99px;background:#262a33;color:var(--fg)}
.ok{background:rgba(34,197,94,.16);color:#4ade80}.err{background:rgba(239,68,68,.16);color:#f87171}.warn{background:rgba(245,158,11,.16);color:#fbbf24}
.g{display:grid;grid-template-columns:repeat(2,1fr);gap:8px;margin-top:10px}
.k{background:#15171b;border:1px solid var(--bd);border-radius:10px;padding:10px}
.kl{font-size:10.5px;color:var(--mut);text-transform:uppercase;letter-spacing:.05em}
.kv{font-size:19px;font-weight:700;font-variant-numeric:tabular-nums;margin-top:3px}
label{display:block;font-size:11.5px;color:var(--mut);margin:10px 0 4px}
input{width:100%;height:38px;padding:0 11px;border:1px solid var(--bd);border-radius:9px;background:#121316;color:var(--fg);font-size:13px;outline:none}
input:focus{border-color:var(--bl)}
.bt{height:38px;padding:0 14px;border:0;border-radius:9px;font-size:13px;font-weight:600;cursor:pointer;background:var(--bl);color:#fff}
.bs{background:#252932;color:var(--fg);border:1px solid var(--bd);height:32px;padding:0 10px;font-size:12px}
.sc{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}
.chip{font-size:11.5px;padding:5px 10px;border-radius:99px;background:#15171b;border:1px solid var(--bd);color:var(--fg);cursor:pointer}
.chip:hover{border-color:var(--bl)}
.hid{display:none}
</style></head><body><div class="w">
<div class="c">
 <div class="row">
  <div><h1>PolarBear Gateway</h1><div class="sub" id="sub">ESP32 Modbus &amp; DHT22</div></div>
  <span class="bg" id="st">Memuat...</span>
 </div>
 <div class="g" id="liveBox">
  <div class="k"><div class="kl">PLTS / PV</div><div class="kv" style="color:#fbbf24" id="pv">- W</div></div>
  <div class="k"><div class="kl">Beban</div><div class="kv" style="color:#4ade80" id="ld">- W</div></div>
  <div class="k"><div class="kl">Baterai</div><div class="kv" style="color:#a78bfa" id="bt">-</div></div>
  <div class="k"><div class="kl">PLN</div><div class="kv" style="color:#60a5fa" id="pl">- W</div></div>
  <div class="k"><div class="kl">Suhu Inverter</div><div class="kv" id="ti">- &deg;C</div></div>
  <div class="k"><div class="kl">Suhu Ruangan (DHT22)</div><div class="kv" id="tr">- &deg;C</div></div>
 </div>
 <div class="sub" style="margin-top:10px" id="meta">-</div>
</div>

<div class="c">
 <div class="row">
  <div><h1 style="font-size:15px" id="fttl">Konfigurasi Perangkat</h1><div class="sub" id="fsub">WiFi, Server URL &amp; Token Device</div></div>
  <button class="bt bs" type="button" onclick="scan()">Scan WiFi</button>
 </div>
 <div class="sc hid" id="nets"></div>
 <form id="frm" onsubmit="return save(event)">
  <label>Nama WiFi (SSID)</label>
  <input id="ssid" required placeholder="Klik Scan WiFi atau ketik SSID">
  <label>Password WiFi</label>
  <input id="pass" type="password" placeholder="Kosongkan jika tetap / WiFi terbuka">
  <label>Server URL</label>
  <input id="srv" required placeholder="http://10.10.66.11">
  <label>Device Token (X-Device-Token)</label>
  <div class="row" style="flex-wrap:nowrap">
   <input id="tok" placeholder="pb_...">
   <button class="bt bs" type="button" onclick="tglTok()">Lihat</button>
  </div>
  <div class="row" style="margin-top:14px">
   <button class="bt" type="submit" style="flex:1">Simpan &amp; Reboot</button>
   <button class="bt bs hid" id="rbtBtn" type="button" onclick="rbt()">Reboot</button>
  </div>
 </form>
 <div class="sub" style="margin-top:10px">Tombol BOOT fisik: tahan <b>3 dtk</b> (LED kedip) reset WiFi &middot; tahan <b>8 dtk</b> reset penuh.</div>
</div>
</div><script>
const $=id=>document.getElementById(id);
function tglTok(){const e=$('tok');e.type=e.type==='password'?'text':'password'}
async function load(){
 try{
  const r=await fetch('/api/local');const d=await r.json();
  $('sub').textContent=(d.ap?'Mode Setup Portal ('+d.ap_ssid+')':'IP '+d.ip+' \u00b7 RSSI '+d.rssi+' dBm');
  const st=$('st');
  if(d.ap){
   st.textContent=d.portal_mode==='wifi'?'Reset WiFi (3s)':d.portal_mode==='full'?'Reset Penuh (8s)':'Portal Setup';
   st.className='bg warn';$('liveBox').classList.add('hid');$('fttl').textContent='Setup PolarBear Gateway';
  }else{
   $('liveBox').classList.remove('hid');$('rbtBtn').classList.remove('hid');
   st.textContent=d.http===200?'Sync OK (200)':d.http?('HTTP '+d.http):'Menghubungkan';
   st.className='bg '+(d.http===200?'ok':d.http>=400?'err':'warn');
   $('pv').textContent=d.pv_w+' W';$('ld').textContent=d.load_w+' W';
   $('bt').textContent=d.soc+'% \u00b7 '+d.batt_w+' W';$('pl').textContent=d.grid_w+' W';
   $('ti').textContent=(d.inv_temp!=null?d.inv_temp+' \u00b0C':'-');
   $('tr').textContent=(d.room_temp!=null?d.room_temp+' \u00b0C':'-');
   $('meta').textContent='Mode: '+d.mode+' (Slave '+d.slave+') \u00b7 Buffer: '+d.buf+'/'+d.buf_max+' \u00b7 '+d.http_msg;
  }
  if(!$('ssid').dataset.init){
   $('ssid').dataset.init='1';$('ssid').value=d.ssid||'';$('srv').value=d.server_url||'';
   $('tok').value=d.token||'';$('tok').type=d.ap?'text':'password';
  }
 }catch(e){}
}
async function scan(){
 const bx=$('nets');bx.classList.remove('hid');bx.textContent='Memindai WiFi...';
 try{
  const r=await fetch('/api/scan');const j=await r.json();
  bx.innerHTML='';
  if(!j.nets||!j.nets.length){bx.textContent='Tidak ada WiFi terdeteksi';return}
  j.nets.forEach(n=>{
   const b=document.createElement('button');b.type='button';b.className='chip';
   b.textContent=n.ssid+' ('+n.rssi+' dBm)'+(n.open?' (Terbuka)':' (Terkunci)');
   b.onclick=()=>{$('ssid').value=n.ssid;$('pass').focus()};
   bx.appendChild(b);
  });
 }catch(e){bx.textContent='Gagal scan WiFi'}
}
async function save(ev){
 ev.preventDefault();
 const body={wifi_ssid:$('ssid').value.trim(),wifi_pass:$('pass').value,server_url:$('srv').value.trim(),device_token:$('tok').value.trim()};
 if(!body.wifi_ssid||!body.server_url){alert('SSID & Server URL wajib diisi');return false}
 const r=await fetch('/api/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 if(r.ok){$('st').textContent='Reboot...';alert('Konfigurasi tersimpan! Device akan reboot.');}else{alert('Gagal menyimpan');}
 return false;
}
async function rbt(){if(confirm('Reboot ESP32?')){await fetch('/api/reboot',{method:'POST'});}}
load();setInterval(load,4000);
</script></body></html>"""


def _send_http(conn, status, ctype, body, extra=""):
    is_str = isinstance(body, str)
    b = body.encode("utf-8") if is_str else body
    hdr = ("HTTP/1.1 %s\r\nContent-Type: %s; charset=utf-8\r\n"
           "Content-Length: %d\r\nConnection: close\r\nCache-Control: no-store\r\n%s\r\n"
           % (status, ctype, len(b), extra)).encode()
    conn.send(hdr)
    off = 0
    while off < len(b):
        conn.send(b[off:off + 512])
        off += 512


def _local_status_json(ap_mode, ap_ssid=""):
    cfg = load_cfg()
    rssi = 0
    ip = "192.168.4.1" if ap_mode else "0.0.0.0"
    if not ap_mode and _wlan_sta.isconnected():
        try:
            ip = _wlan_sta.ifconfig()[0]
            rssi = _wlan_sta.status("rssi")
        except Exception:
            pass
    return json.dumps({
        "ap": ap_mode,
        "ap_ssid": ap_ssid,
        "portal_mode": cfg["portal_mode"],
        "ip": ip,
        "rssi": rssi,
        "ssid": cfg["wifi_ssid"],
        "server_url": cfg["server_url"],
        "token": cfg["device_token"],
        "http": _rt["http"],
        "http_msg": _rt["http_msg"],
        "mode": _rt["mode"],
        "slave": _rt["slave"],
        "pv_w": _rt["pv_w"],
        "load_w": _rt["load_w"],
        "batt_w": _rt["batt_w"],
        "soc": _rt["soc"],
        "grid_w": _rt["grid_w"],
        "inv_temp": _rt["inv_temp"],
        "room_temp": _rt["room_temp"],
        "buf": len(offline_buffer),
        "buf_max": BUFFER_MAX,
    })


def _handle_web_client(conn, ap_mode=False, ap_ssid="", portal_ip="192.168.4.1"):
    conn.settimeout(2)
    data = b""
    try:
        while b"\r\n\r\n" not in data and len(data) < 2048:
            chunk = conn.recv(512)
            if not chunk:
                break
            data += chunk
        head, _, rest = data.partition(b"\r\n\r\n")
        lines = head.split(b"\r\n")
        if not lines or not lines[0]:
            return
        parts = lines[0].split()
        if len(parts) < 2:
            return
        method = parts[0].decode()
        path = parts[1].decode().split("?")[0]
        clen = 0
        for ln in lines[1:]:
            if ln.lower().startswith(b"content-length:"):
                try:
                    clen = min(2048, int(ln.split(b":")[1].strip()))
                except Exception:
                    clen = 0
        while len(rest) < clen:
            chunk = conn.recv(512)
            if not chunk:
                break
            rest += chunk
        body = rest[:clen].decode("utf-8", "ignore")

        if method == "GET" and path == "/api/local":
            _send_http(conn, "200 OK", "application/json", _local_status_json(ap_mode, ap_ssid))
        elif method == "GET" and path == "/api/scan":
            _send_http(conn, "200 OK", "application/json", json.dumps({"nets": scan_wifi_list()}))
        elif method == "POST" and path == "/api/save":
            form = json.loads(body or "{}")
            ssid = str(form.get("wifi_ssid", "")).strip()
            srv = str(form.get("server_url", "")).strip()
            if not ssid or not srv:
                _send_http(conn, "400 Bad Request", "application/json", '{"error":"missing_fields"}')
                return
            cur = load_cfg()
            pw = str(form.get("wifi_pass", ""))
            tok = str(form.get("device_token", "")).strip()
            cur["wifi_ssid"] = ssid
            if pw != "" or cur["portal_mode"] in ("wifi", "full"):
                cur["wifi_pass"] = pw
            cur["server_url"] = srv.rstrip("/")
            cur["device_token"] = tok
            cur["portal_mode"] = ""
            save_cfg(cur)
            _send_http(conn, "200 OK", "application/json", '{"ok":true}')
            log("Config disimpan -> reboot...")
            time.sleep_ms(600)
            machine.reset()
        elif method == "POST" and path == "/api/reboot" and not ap_mode:
            _send_http(conn, "200 OK", "application/json", '{"ok":true}')
            time.sleep_ms(400)
            machine.reset()
        elif ap_mode and path in ("/generate_204", "/gen_204", "/hotspot-detect.html",
                                  "/connecttest.txt", "/ncsi.txt", "/canonical.html", "/success.txt"):
            _send_http(conn, "302 Found", "text/plain", "", extra="Location: http://%s/\r\n" % portal_ip)
        else:
            _send_http(conn, "200 OK", "text/html", WEB_HTML)
    except Exception as e:
        log("[web] error:", e)
    finally:
        try:
            conn.close()
        except Exception:
            pass
        gc.collect()


def _dns_reply(data):
    if len(data) < 12:
        return b""
    i = 12
    while i < len(data) and data[i] != 0:
        i += 1 + data[i]
    qend = i + 5
    if qend > len(data):
        return b""
    qtype = (data[qend - 4] << 8) | data[qend - 3]
    question = data[12:qend]
    if qtype != 1:
        return data[0:2] + b"\x81\x80\x00\x01\x00\x00\x00\x00\x00\x00" + question
    return (data[0:2] + b"\x81\x80\x00\x01\x00\x01\x00\x00\x00\x00"
            + question + b"\xc0\x0c\x00\x01\x00\x01\x00\x00\x00\x3c\x00\x04" + IP_BYTES)


def _bind_http_server():
    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("0.0.0.0", 80))
    srv.listen(2)
    srv.setblocking(False)
    return srv


def start_portal():
    """Buka AP + Captive Portal Setup (WiFi + Server URL + Token)."""
    try:
        _wlan_sta.active(False)
    except Exception:
        pass
    ap = network.WLAN(network.AP_IF)
    ap.active(True)
    uid = binascii.hexlify(machine.unique_id()).decode()[-4:].upper()
    ap_ssid = AP_PREFIX + uid
    try:
        ap.config(essid=ap_ssid, authmode=0)
    except Exception:
        ap.config(essid=ap_ssid)
    ip = ap.ifconfig()[0]

    print("")
    print("=== PORTAL SETUP POLARBEAR ===")
    print("WiFi AP :", ap_ssid, "(terbuka)")
    print("Buka    : http://%s" % ip)
    print("==============================")

    srv = _bind_http_server()
    dns = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    dns.bind(("0.0.0.0", 53))
    dns.setblocking(False)

    t0 = time.ticks_ms()
    blink = 0
    while True:
        feed()
        poll_boot_button()
        if time.ticks_diff(time.ticks_ms(), t0) > PORTAL_TIMEOUT_MS:
            log("[portal] timeout -> reboot.")
            machine.reset()

        now = time.ticks_ms()
        if time.ticks_diff(now, blink) > 500:
            blink = now
            if _led:
                led_set(1 - _led.value())

        try:
            r, _, _ = select.select([srv, dns], [], [], 1)
        except Exception:
            time.sleep_ms(150)
            continue

        for s in r:
            if s is dns:
                try:
                    data, addr = dns.recvfrom(512)
                    rep = _dns_reply(data)
                    if rep:
                        dns.sendto(rep, addr)
                except Exception:
                    pass
            else:
                try:
                    conn, _ = srv.accept()
                    _handle_web_client(conn, ap_mode=True, ap_ssid=ap_ssid, portal_ip=ip)
                except Exception:
                    pass


# ---------- Siklus Utama Gateway ----------
def _payload_tag():
    global _boot_tag
    if _boot_tag is None:
        ts = device_ts()
        if ts:
            _boot_tag = str(ts)
        else:
            try:
                _boot_tag = binascii.hexlify(os.urandom(3)).decode()
            except Exception:
                _boot_tag = str(time.ticks_ms())
    return _boot_tag


def build_payload(ok, input_raw, holding_raw, err, results, room_temp):
    global _payload_seq
    _payload_seq = (_payload_seq + 1) % 0xFFFF
    uid = binascii.hexlify(machine.unique_id()).decode()[-6:]
    p = {
        "ok": ok,
        "slave": slave_id,
        "input_raw": input_raw,
        "holding_raw": holding_raw if holding_raw else None,
        "error": err,
        "interval_sec": max(1, POLL_MS // 1000),
        "payload_id": "%s-%s-%06d" % (uid, _payload_tag(), _payload_seq),
    }
    ts = device_ts()
    if ts is not None:
        p["device_ts"] = ts
    if room_temp is not None:
        p["room_temp"] = room_temp
    if results:
        p["cmd_results"] = list(results)
    return p


def poll_wait(ms, web_srv=None):
    """Tunggu antar siklus sambil melayani tombol BOOT (3s/8s) & Dashboard Lokal HTTP."""
    left = ms
    while left > 0:
        feed()
        poll_boot_button()
        if web_srv is not None:
            try:
                r, _, _ = select.select([web_srv], [], [], 0)
                if r:
                    conn, _ = web_srv.accept()
                    _handle_web_client(conn, ap_mode=False)
            except Exception:
                pass
        chunk = 100 if left > 100 else left
        time.sleep_ms(chunk)
        left -= chunk


def run_selftest(loops=0):
    print("Selftest Modbus + DHT22 â€” baud %d, slave %s" % (BAUD, SLAVE_CANDIDATES))
    if not detect_slave():
        print("GAGAL: inverter tidak menjawab.")
        return
    detect_read_mode()
    i = 0
    while True:
        feed()
        ir = read_input_all()
        rt = read_room_temp()
        _update_rt_telemetry(ir, rt)
        print("Mode=%s PV=%sW Load=%sW Batt=%sW(%s%%) PLN=%sW Inv=%sC Room=%sC" % (
            _rt["mode"], _rt["pv_w"], _rt["load_w"], _rt["batt_w"], _rt["soc"],
            _rt["grid_w"], _rt["inv_temp"], _rt["room_temp"]))
        i += 1
        if loops and i >= loops:
            return
        time.sleep(3)


def main():
    global POLL_MS
    if SELFTEST:
        run_selftest()
        return

    cfg = load_cfg()
    if not cfg["wifi_ssid"] or not cfg["device_token"] or not cfg["server_url"]:
        start_portal()
        return

    wlan = wifi_connect(cfg["wifi_ssid"], cfg["wifi_pass"])
    if not wlan.isconnected():
        log("WiFi tidak tersambung -> membuka portal setup.")
        start_portal()
        return

    # Pastikan AP mati saat mode normal
    try:
        network.WLAN(network.AP_IF).active(False)
    except Exception:
        pass

    # Nyalakan Mini Live Dashboard Lokal di http://<IP-ESP32>/
    try:
        web_srv = _bind_http_server()
        log("Dashboard lokal ESP32 aktif di: http://%s/" % wlan.ifconfig()[0])
    except Exception as e:
        web_srv = None
        log("Web lokal gagal start:", e)

    sync_time(force=True)
    if not detect_slave():
        log("Inverter belum menjawab, akan dicoba ulang tiap siklus.")
    detect_read_mode()

    holding = None
    pending = []
    n = 0
    force_hr = True
    mode_fail = 0
    blocked_until = 0
    block_sample_ms = 30000
    last_block_sample = 0

    while True:
        feed()
        gc.collect()
        cfg = load_cfg()
        poll_boot_button()
        sync_time()
        now = time.ticks_ms()

        if blocked_until:
            if time.ticks_diff(blocked_until, now) > 0:
                if time.ticks_diff(now, last_block_sample) >= block_sample_ms:
                    last_block_sample = now
                    try:
                        ir = read_input_all()
                        rt = read_room_temp()
                        _update_rt_telemetry(ir, rt)
                        enqueue(build_payload(True, ir, None, None, [], rt))
                    except OSError:
                        pass
                if time.ticks_diff(now, blocked_until) < -5 * 60000 and offline_buffer:
                    blocked_until = now
                poll_wait(1000, web_srv)
                continue
            blocked_until = 0

        if not wlan.isconnected():
            wlan = wifi_connect(cfg["wifi_ssid"], cfg["wifi_pass"])

        if READ_MODE == "auto":
            detect_read_mode()

        ok = False
        err = None
        input_raw = []
        room_t = read_room_temp()
        try:
            input_raw = read_input_all()
            ok = True
            mode_fail = 0
            _update_rt_telemetry(input_raw, room_t)
            if current_mode() == "holding":
                holding = input_raw
            elif force_hr or n % HOLDING_EVERY == 0:
                try:
                    holding = read_holding_all()
                    force_hr = False
                except OSError:
                    pass
        except OSError as e:
            err = str(e)
            _rt["err"] = err
            mode_fail += 1
            log("Baca inverter gagal (%d/2):" % mode_fail, e)
            if mode_fail >= 2:
                mode_fail = 0
                detect_slave()
                if READ_MODE == "auto":
                    detect_read_mode(force=True)
        feed()

        if not ok:
            poll_wait(POLL_MS, web_srv)
            n += 1
            continue

        payload = build_payload(ok, input_raw, holding, err, pending, room_t)

        if wlan.isconnected():
            while offline_buffer:
                try:
                    st, _ = post_ingest(offline_buffer[0], cfg)
                except Exception:
                    break
                if st == 200:
                    offline_buffer.pop(0)
                    feed()
                elif st == 402:
                    _rt["http"] = 402
                    _rt["http_msg"] = "Perangkat nonaktif/expired (402)"
                    blocked_until = time.ticks_add(time.ticks_ms(), 3600_000)
                    last_block_sample = time.ticks_ms()
                    break
                else:
                    break

            if not blocked_until:
                try:
                    st, obj = post_ingest(payload, cfg)
                    _rt["http"] = st
                    if st == 200:
                        _rt["http_msg"] = "Terkirim OK"
                        _rt["ok"] = True
                        pending = []
                        cmds = (obj or {}).get("commands", [])
                        for c in cmds:
                            pending.append(run_cmd(c))
                            force_hr = True
                        try:
                            new_iv = int((obj or {}).get("intervalSec") or 0)
                            if new_iv:
                                POLL_MS = min(POLL_MS_MAX, max(POLL_MS_MIN, new_iv * 1000))
                        except Exception:
                            pass
                        log("Ingest OK  pv=%sW soc=%s%% room=%sC buf=%d" % (
                            _rt["pv_w"], _rt["soc"], _rt["room_temp"], len(offline_buffer)))
                    elif st == 402:
                        _rt["http_msg"] = "Langganan/Akses nonaktif (402)"
                        enqueue(payload)
                        pending = []
                        blocked_until = time.ticks_add(time.ticks_ms(), 3600_000)
                        last_block_sample = time.ticks_ms()
                    elif st == 401:
                        _rt["http_msg"] = "Token salah (401)"
                        enqueue(payload)
                        pending = []
                    else:
                        _rt["http_msg"] = "HTTP %d" % st
                        enqueue(payload)
                        pending = []
                except Exception as e:
                    _rt["http"] = 0
                    _rt["http_msg"] = str(e)
                    enqueue(payload)
                    pending = []
        else:
            _rt["http"] = 0
            _rt["http_msg"] = "WiFi terputus (buffer)"
            enqueue(payload)
            pending = []

        n += 1
        left = POLL_MS - time.ticks_diff(time.ticks_ms(), now)
        if left < 0:
            left = 0
        poll_wait(left, web_srv)


if __name__ == "__main__":
    main()

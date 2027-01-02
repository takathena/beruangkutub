# PolarBear R311 Gateway - firmware ESP32 (MicroPython) v2
# Membaca bus baterai ZTE ZXESM R311 (RS485 Modbus RTU, 9600 8E1) dan
# mengirim data ringkas ke server BeruangKutub: POST /api/battery/ingest
#
# Perubahan dari v1:
#   - Dashboard lokal DIHAPUS. ESP32 hanya membaca dan mengirim (lebih ringan).
#   - Tombol BOOT (GPIO0):
#       tahan 3 - 7,9 dtk  -> buka portal konfigurasi (WiFi, password, Server URL, Device Token)
#       tahan >= 8 dtk     -> hapus SEMUA konfigurasi, lalu buka portal
#   - Alarm dibaca dari 9 register status (0x0668..0x06E8), bukan FC02; nama alarm di server
#   - Deteksi jumlah baterai otomatis (alamat DIP + 230, berhenti setelah 2 alamat kosong berurutan)
#   - MODE BACA SAJA ke baterai: tidak ada perintah tulis.

import network, socket, select, time, json, machine, gc, os, binascii
from machine import UART, Pin

try:
    import urequests as requests
except ImportError:
    import requests

# ================= KONFIGURASI TETAP =================
CONFIG_FILE = "config.json"
DEFAULT_SERVER_URL = "http://10.10.66.11"
INGEST_PATH = "/api/battery/ingest"

ADDR_START = 231          # DIP 1 + offset 230
ADDR_MAX = 255            # batas alamat Modbus
MISS_STOP = 2             # berhenti deteksi setelah N alamat berturut-turut kosong
DETECT_ROUNDS = 3         # scan untuk konfirmasi
RESCAN_S = 600            # scan ulang tiap 10 menit (mendeteksi baterai yang baru ditambah)

BAUD = 9600
UART_TX = 17              # ke DI modul RS485
UART_RX = 16              # dari RO modul RS485
DE_RE_PIN = 4             # DE & RE modul RS485 (None jika auto-direction)
LED_PIN = 2
BTN_PIN = 0

POLL_MS = 5000            # baca semua modul tiap 5 dtk
SEND_S = 10               # kirim ke server tiap 10 dtk (bisa diubah server via intervalSec)
GAP_MS = 60
REPLY_TIMEOUT_MS = 400
FAIL_LIMIT = 3
BUFFER_MAX = 12           # payload offline yang disimpan (hemat RAM)
HTTP_TIMEOUT = 8

PORTAL_HOLD_MS = 3000
FULL_RESET_MS = 8000
PORTAL_TIMEOUT_MS = 15 * 60 * 1000
AP_PREFIX = "PolarBear-"
IP_BYTES = b"\xc0\xa8\x04\x01"   # 192.168.4.1
WDT_MS = 60000
DEBUG = True
# =====================================================

STATUS_TEXT = {0: "charge", 1: "discharge", 2: "online", 3: "outline"}


def log(*a):
    if DEBUG:
        print(*a)


def crc16(data):
    crc = 0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc = (crc >> 1) ^ 0xA001 if crc & 1 else crc >> 1
    return crc


# ---------- Watchdog & LED ----------
try:
    wdt = machine.WDT(timeout=WDT_MS)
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


# ---------- Konfigurasi tersimpan ----------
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
        "server_url": str(d.get("server_url", DEFAULT_SERVER_URL)).strip(),
        "device_token": str(d.get("device_token", "")).strip(),
    }


def save_cfg(cfg):
    with open(CONFIG_FILE, "w") as f:
        f.write(json.dumps(cfg))


def cfg_complete(cfg):
    return bool(cfg["wifi_ssid"] and cfg["server_url"] and cfg["device_token"])


def wipe_cfg():
    try:
        os.remove(CONFIG_FILE)
    except OSError:
        pass


# ---------- Tombol BOOT ----------
_btn = Pin(BTN_PIN, Pin.IN, Pin.PULL_UP)
_press_start = None
_last_blink = 0


def poll_button():
    """Kembalikan 'portal' (tahan 3-7,9 dtk saat dilepas), 'reset' (tahan >= 8 dtk), atau None."""
    global _press_start, _last_blink
    now = time.ticks_ms()
    pressed = (_btn.value() == 0)
    if pressed:
        if _press_start is None:
            _press_start = now
            return None
        held = time.ticks_diff(now, _press_start)
        if held >= FULL_RESET_MS:
            led_set(1)                       # solid = akan reset penuh
        elif held >= PORTAL_HOLD_MS:
            if time.ticks_diff(now, _last_blink) >= 150:
                _last_blink = now
                if _led:
                    led_set(1 - _led.value())
        return None
    if _press_start is None:
        return None
    held = time.ticks_diff(now, _press_start)
    _press_start = None
    led_set(0)
    if held >= FULL_RESET_MS:
        return "reset"
    if held >= PORTAL_HOLD_MS:
        return "portal"
    return None


# ---------- UART / RS485 ----------
# parity=0 = EVEN (sesuai dokumen ZTE: 9600, 8 data, even, 1 stop)
uart = UART(2, baudrate=BAUD, bits=8, parity=0, stop=1, tx=UART_TX, rx=UART_RX, rxbuf=512)
de_re = Pin(DE_RE_PIN, Pin.OUT, value=0) if DE_RE_PIN is not None else None


def txrx(addr, fc, start, count, resp_len):
    req = bytes([addr, fc, start >> 8, start & 0xFF, count >> 8, count & 0xFF])
    frame = req + crc16(req).to_bytes(2, "little")
    while uart.any():
        uart.read()
    if de_re:
        de_re.value(1)
    uart.write(frame)
    time.sleep_ms(12)
    if de_re:
        de_re.value(0)
    buf = b""
    t0 = time.ticks_ms()
    while time.ticks_diff(time.ticks_ms(), t0) < REPLY_TIMEOUT_MS:
        n = uart.any()
        if n:
            buf += uart.read(n)
            if len(buf) >= 5 and (buf[1] & 0x80):
                break
            if len(buf) >= resp_len:
                break
        time.sleep_ms(3)
    if len(buf) < 5:
        raise OSError("timeout")
    if crc16(buf[:-2]) != int.from_bytes(buf[-2:], "little"):
        raise OSError("crc")
    if buf[0] != addr:
        raise OSError("addr")
    if buf[1] & 0x80:
        raise OSError("exc%d" % buf[2])
    if buf[1] != fc:
        raise OSError("fc")
    return buf


def regs_from(buf):
    n = buf[2] // 2
    return [(buf[3 + 2 * i] << 8) | buf[4 + 2 * i] for i in range(n)]


def s16(v):
    return v - 65536 if v & 0x8000 else v


# Alamat awal tiap register status alarm (bagian 7 dokumen ZTE: status1..status9).
ALARM_WORD_ADDRS = [0x0668, 0x0678, 0x0688, 0x0698, 0x06A8, 0x06B8, 0x06C8, 0x06D8, 0x06E8]
ALARM_EVERY = 6          # baca alarm tiap 6 siklus poll (30 dtk)


def read_alarm_words(addr):
    """Baca 9 register status alarm. Mengembalikan list 9 integer (bit = 1 berarti alarm/proteksi aktif)."""
    words = []
    for a in ALARM_WORD_ADDRS:
        words.append(regs_from(txrx(addr, 4, a, 1, 7))[0])
        time.sleep_ms(GAP_MS)
    return words


def read_module(addr, with_alarm=True):
    """Baca data real-time dan energi (tiap siklus), alarm (tiap ALARM_EVERY siklus)."""
    buf = txrx(addr, 4, 0x0080, 31, 67)          # 0x0080..0x009E
    r = regs_from(buf)
    m = {
        "addr": addr,
        "online": True,
        "voltage": round(r[0] / 100, 2),
        "busVoltage": round(r[1] / 100, 2),
        "envTemp": round(s16(r[2]) / 10, 1),
        "current": round(s16(r[3]) / 100, 2),
        "busCurrent": round(s16(r[23]) / 100, 2),
        "cellMv": r[4:19],                       # 0x0084..0x0092, satuan mV (precision 0.001 V)
        "cellTemp": [round(s16(x) / 10, 1) for x in r[19:23]],
        "soc": r[24],
        "soh": r[25],
        "cycles": r[26],
        "status": r[30],
        "kwh": None,
    }
    try:
        e = regs_from(txrx(addr, 4, 0x045A, 2, 9))
        m["kwh"] = (e[0] << 16) | e[1]
    except OSError:
        pass
    if with_alarm:
        try:
            m["alarmWords"] = read_alarm_words(addr)
        except OSError:
            m["alarmWords"] = None        # None = dibaca tapi gagal (server mempertahankan nilai lama)
    # with_alarm=False: key "alarmWords" tidak dikirim; server tidak mengubah alarm
    return m


# ---------- Deteksi jumlah baterai ----------
def probe(addr):
    try:
        txrx(addr, 4, 0x0080, 1, 7)
        return True
    except OSError:
        return False


def scan_once():
    found = []
    misses = 0
    for a in range(ADDR_START, ADDR_MAX + 1):
        feed()
        if probe(a):
            found.append(a)
            misses = 0
        else:
            misses += 1
            if misses >= MISS_STOP:
                break
        time.sleep_ms(GAP_MS)
    return found


def detect_batteries():
    rounds = []
    for _ in range(DETECT_ROUNDS):
        rounds.append(scan_once())
    keys = [tuple(r) for r in rounds]
    best = max(set(keys), key=lambda t: (keys.count(t), len(t)))
    stable = keys.count(best) >= 2
    log("deteksi:", list(best), "stabil:", stable)
    return list(best), stable


# ---------- Portal konfigurasi (AP + captive portal) ----------
PORTAL_HTML = """<!doctype html><html lang="id"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>PolarBear R311 Setup</title><style>
body{font-family:system-ui,sans-serif;background:#121316;color:#f1f3f5;margin:0;padding:16px;font-size:15px}
.c{max-width:460px;margin:0 auto;background:#1b1d22;border:1px solid #2c303a;border-radius:14px;padding:16px}
h1{font-size:18px;margin:0 0 8px}small{color:#9098a7}
label{display:block;margin:12px 0 4px;color:#9098a7;font-size:12px}
input{width:100%;height:40px;box-sizing:border-box;padding:0 10px;border-radius:9px;border:1px solid #2c303a;background:#121316;color:#f1f3f5}
button{margin-top:16px;width:100%;height:42px;border:0;border-radius:9px;background:#3b82f6;color:#fff;font-weight:600}
.sc{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}.chip{padding:5px 10px;border-radius:99px;background:#15171b;border:1px solid #2c303a;font-size:12px}
</style></head><body><div class="c">
<h1>Setup PolarBear R311 Gateway</h1>
<small>Isi WiFi, password, Server URL, dan Device Token dari dashboard.</small>
<button type="button" style="background:#252932;margin-top:12px" onclick="scan()">Scan WiFi</button>
<div class="sc" id="nets"></div>
<form onsubmit="return save(event)">
<label>Nama WiFi (SSID)</label><input id="ssid" required>
<label>Password WiFi</label><input id="pass" type="password">
<label>Server URL</label><input id="srv" value="__SRV__" required>
<label>Device Token (X-Device-Token)</label><input id="tok" value="__TOK__" placeholder="pb_...">
<button type="submit">Simpan &amp; Restart</button>
</form></div>
<script>
async function scan(){const b=document.getElementById('nets');b.textContent='Memindai...';
 try{const r=await fetch('/api/scan');const j=await r.json();b.innerHTML='';
 j.nets.forEach(n=>{const c=document.createElement('span');c.className='chip';c.textContent=n.ssid+' ('+n.rssi+')';
 c.onclick=()=>{document.getElementById('ssid').value=n.ssid};b.appendChild(c);});}catch(e){b.textContent='Gagal scan'}}
async function save(ev){ev.preventDefault();
 const body={wifi_ssid:document.getElementById('ssid').value.trim(),wifi_pass:document.getElementById('pass').value,
  server_url:document.getElementById('srv').value.trim(),device_token:document.getElementById('tok').value.trim()};
 const r=await fetch('/api/save',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
 alert(r.ok?'Tersimpan. Gateway restart.':'Gagal menyimpan');return false;}
</script></body></html>"""


def scan_wifi():
    out = []
    try:
        w = network.WLAN(network.STA_IF)
        w.active(True)
        for row in sorted(w.scan(), key=lambda r: r[3], reverse=True)[:12]:
            s = row[0].decode("utf-8", "ignore").strip()
            if s:
                out.append({"ssid": s, "rssi": int(row[3])})
    except Exception as e:
        log("scan error:", e)
    return out


def _send(conn, status, ctype, body, extra=""):
    b = body.encode("utf-8") if isinstance(body, str) else body
    hdr = ("HTTP/1.1 %s\r\nContent-Type: %s\r\nContent-Length: %d\r\n"
           "Connection: close\r\n%s\r\n" % (status, ctype, len(b), extra)).encode()
    conn.send(hdr)
    off = 0
    while off < len(b):
        conn.send(b[off:off + 512])
        off += 512


def _dns_reply(data):
    if len(data) < 12:
        return b""
    i = 12
    while i < len(data) and data[i] != 0:
        i += 1 + data[i]
    qend = i + 5
    if qend > len(data):
        return b""
    return (data[0:2] + b"\x81\x80\x00\x01\x00\x01\x00\x00\x00\x00"
            + data[12:qend] + b"\xc0\x0c\x00\x01\x00\x01\x00\x00\x00\x3c\x00\x04" + IP_BYTES)


def _handle_portal_client(conn, portal_ip):
    conn.settimeout(2)
    try:
        data = b""
        while b"\r\n\r\n" not in data and len(data) < 2048:
            chunk = conn.recv(512)
            if not chunk:
                break
            data += chunk
        head, _, rest = data.partition(b"\r\n\r\n")
        lines = head.split(b"\r\n")
        parts = lines[0].split() if lines else []
        if len(parts) < 2:
            return
        method, path = parts[0].decode(), parts[1].decode().split("?")[0]
        clen = 0
        for ln in lines[1:]:
            if ln.lower().startswith(b"content-length:"):
                clen = min(2048, int(ln.split(b":")[1].strip()))
        while len(rest) < clen:
            chunk = conn.recv(512)
            if not chunk:
                break
            rest += chunk
        body = rest[:clen].decode("utf-8", "ignore")

        if method == "GET" and path == "/api/scan":
            _send(conn, "200 OK", "application/json", json.dumps({"nets": scan_wifi()}))
        elif method == "POST" and path == "/api/save":
            f = json.loads(body or "{}")
            cfg = {
                "wifi_ssid": str(f.get("wifi_ssid", "")).strip(),
                "wifi_pass": str(f.get("wifi_pass", "")),
                "server_url": str(f.get("server_url", "")).strip().rstrip("/"),
                "device_token": str(f.get("device_token", "")).strip(),
            }
            if not cfg["wifi_ssid"] or not cfg["server_url"] or not cfg["device_token"]:
                _send(conn, "400 Bad Request", "application/json", '{"error":"missing_fields"}')
                return
            save_cfg(cfg)
            _send(conn, "200 OK", "application/json", '{"ok":true}')
            time.sleep_ms(500)
            machine.reset()
        elif path in ("/generate_204", "/hotspot-detect.html", "/connecttest.txt",
                      "/ncsi.txt", "/success.txt"):
            _send(conn, "302 Found", "text/plain", "", extra="Location: http://%s/\r\n" % portal_ip)
        else:
            cfg = load_cfg()
            html = PORTAL_HTML.replace("__SRV__", cfg["server_url"] or DEFAULT_SERVER_URL)\
                              .replace("__TOK__", cfg["device_token"])
            _send(conn, "200 OK", "text/html; charset=utf-8", html)
    except Exception as e:
        log("portal error:", e)
    finally:
        try:
            conn.close()
        except Exception:
            pass
        gc.collect()


def start_portal():
    """Buka AP PolarBear-XXXX + captive portal. Berakhir dengan reset setelah simpan atau timeout."""
    led_set(1)
    try:
        network.WLAN(network.STA_IF).active(False)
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
    log("PORTAL: sambungkan ke WiFi", ap_ssid, "lalu buka http://%s" % ip)

    srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    srv.bind(("0.0.0.0", 80))
    srv.listen(2)
    srv.setblocking(False)
    dns = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    dns.bind(("0.0.0.0", 53))
    dns.setblocking(False)

    t0 = time.ticks_ms()
    blink = 0
    while True:
        feed()
        if time.ticks_diff(time.ticks_ms(), t0) > PORTAL_TIMEOUT_MS:
            log("portal timeout -> restart")
            machine.reset()
        now = time.ticks_ms()
        if time.ticks_diff(now, blink) > 400:
            blink = now
            if _led:
                led_set(1 - _led.value())
        try:
            r, _, _ = select.select([srv, dns], [], [], 0.5)
        except Exception:
            time.sleep_ms(100)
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
                    _handle_portal_client(conn, ip)
                except Exception:
                    pass


# ---------- WiFi, waktu, dan pengiriman ----------
_wlan = network.WLAN(network.STA_IF)


def wifi_connect(ssid, password, timeout_ms=15000):
    _wlan.active(True)
    if _wlan.isconnected():
        return True
    try:
        _wlan.connect(ssid, password)
    except Exception as e:
        log("wifi connect error:", e)
    t0 = time.ticks_ms()
    while not _wlan.isconnected() and time.ticks_diff(time.ticks_ms(), t0) < timeout_ms:
        feed()
        b = poll_button()
        if b:
            return False
        time.sleep_ms(250)
    return _wlan.isconnected()


def sync_time():
    try:
        import ntptime
        ntptime.host = "pool.ntp.org"
        ntptime.settime()
        return True
    except Exception:
        return False


def device_ts():
    try:
        tm = time.gmtime()
        if tm[0] >= 2020:
            return time.mktime(tm)
    except Exception:
        pass
    return None


_boot_tag = None
_seq = 0


def new_payload_id():
    global _boot_tag, _seq
    if _boot_tag is None:
        try:
            _boot_tag = binascii.hexlify(os.urandom(3)).decode()
        except Exception:
            _boot_tag = str(time.ticks_ms())
    _seq = (_seq + 1) % 0xFFFFFF
    uid = binascii.hexlify(machine.unique_id()).decode()[-6:]
    return "%s-%s-%06d" % (uid, _boot_tag, _seq)


def post_json(cfg, payload):
    """Kirim satu payload. Kembalikan (status, obj)."""
    url = cfg["server_url"].rstrip("/") + INGEST_PATH
    headers = {"Content-Type": "application/json", "X-Device-Token": cfg["device_token"]}
    body = json.dumps(payload)
    r = requests.post(url, data=body, headers=headers)
    try:
        status = r.status_code
        try:
            obj = json.loads(r.text or "{}")
        except Exception:
            obj = {}
        return status, obj
    finally:
        r.close()


outbox = []   # payload yang belum terkirim (maks BUFFER_MAX)


def enqueue(p):
    if len(outbox) >= BUFFER_MAX:
        outbox.pop(0)
    outbox.append(p)


def flush_outbox(cfg):
    """Kirim antrian dari yang tertua. Berhenti di kegagalan pertama. Kembalikan interval server (atau None)."""
    interval = None
    while outbox:
        try:
            st, obj = post_json(cfg, outbox[0])
        except Exception as e:
            log("kirim gagal:", e)
            return interval
        if st == 200:
            outbox.pop(0)
            try:
                iv = int((obj or {}).get("intervalSec") or 0)
                if iv:
                    interval = max(5, min(3600, iv))
            except Exception:
                pass
        elif st == 402:
            log("perangkat nonaktif/expired (402): buffer dipertahankan")
            return interval
        elif st == 401:
            log("token salah (401). Buka portal (tahan BOOT 3 dtk) untuk mengganti token.")
            return interval
        else:
            log("server status", st)
            return interval
        feed()
    return interval


# ---------- Loop utama ----------
def main():
    global SEND_S
    cfg = load_cfg()
    if not cfg_complete(cfg):
        log("konfigurasi belum lengkap -> portal")
        start_portal()
        return

    ok = wifi_connect(cfg["wifi_ssid"], cfg["wifi_pass"])
    if not ok:
        log("WiFi gagal -> portal")
        start_portal()
        return
    log("WiFi:", _wlan.ifconfig())
    sync_time()

    found, stable = detect_batteries()
    last_scan = time.ticks_ms()
    modules = {}            # addr -> dict terakhir
    fails = {}              # addr -> jumlah gagal berturut-turut
    next_poll = time.ticks_ms()
    next_send = time.ticks_ms()
    send_every = SEND_S * 1000
    poll_no = 0

    while True:
        feed()
        act = poll_button()
        if act == "portal":
            log("tombol: buka portal")
            start_portal()
            return
        if act == "reset":
            log("tombol: reset konfigurasi penuh")
            wipe_cfg()
            start_portal()
            return

        now = time.ticks_ms()
        if not _wlan.isconnected():
            wifi_connect(cfg["wifi_ssid"], cfg["wifi_pass"], timeout_ms=5000)

        if time.ticks_diff(now, last_scan) >= RESCAN_S * 1000:
            found, stable = detect_batteries()
            last_scan = time.ticks_ms()
            for a in list(modules.keys()):
                if a not in found:
                    modules.pop(a, None)

        if found and time.ticks_diff(now, next_poll) >= 0:
            poll_no += 1
            for a in found:
                feed()
                try:
                    modules[a] = read_module(a, with_alarm=(poll_no % ALARM_EVERY == 1))
                    fails[a] = 0
                except OSError:
                    fails[a] = fails.get(a, 0) + 1
                    if fails[a] >= FAIL_LIMIT and a in modules:
                        modules[a] = {"addr": a, "online": False}
                time.sleep_ms(GAP_MS)
            gc.collect()
            next_poll = time.ticks_add(time.ticks_ms(), POLL_MS)

        if time.ticks_diff(now, next_send) >= 0:
            mods = []
            for a in found:
                m = modules.get(a)
                if m is None:
                    m = {"addr": a, "online": False}
                mods.append(m)
            payload = {
                "v": 2,
                "payload_id": new_payload_id(),
                "device_ts": device_ts(),
                "interval_sec": SEND_S,
                "scan": {"found": found, "stable": stable},
                "modules": mods,
            }
            enqueue(payload)
            iv = flush_outbox(cfg)
            if iv:
                SEND_S = iv
            send_every = SEND_S * 1000
            next_send = time.ticks_add(time.ticks_ms(), send_every)
            log("kirim: %d modul, antrian=%d, interval=%ds" % (len(found), len(outbox), SEND_S))

        time.sleep_ms(50)


if __name__ == "__main__":
    main()

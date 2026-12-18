import { useEffect, useState } from "react";
import {
  Bell,
  Check,
  Copy,
  Info,
  KeyRound,
  Moon,
  Plus,
  Send,
  Sun,
  Trash2,
  User,
  Webhook,
} from "lucide-react";
import { toast } from "sonner";
import { apiDelete, apiGet, apiPatch, apiPost, fmtDateTime } from "@/lib/api";
import { useApp } from "@/lib/store";
import { ActionButton } from "@/components/hairline/action-button";
import { LiquidTabs } from "@/components/hairline/liquid-tabs";
import { ButtonGroup } from "@/components/hairline/button-group";
import type { ViewportMode } from "@/hooks/useViewportMode";

interface TgLinkState {
  linked: boolean;
  link: { chatId: string; linkedAt: string } | null;
  botConfigured: boolean;
  pendingCode?: string | null;
  codeExpiresAt?: string | null;
}

interface SmartPrefs {
  morningOn: boolean;
  pvAnomalyOn: boolean;
  nightLoadOn: boolean;
  batteryOn: boolean;
  goodNewsOn: boolean;
}

interface WebhookEndpoint {
  id: string;
  url: string;
  events: string[];
  active: boolean;
  createdAt: string;
}

interface WebhookDelivery {
  id: string;
  endpointId: string;
  event: string;
  status: string;
  attempts: number;
  lastCode?: number | null;
  lastError?: string | null;
  createdAt: string;
}

const ALERT_EVENT_OPTS = [
  { key: "fault", label: "Gangguan (Fault)" },
  { key: "warning", label: "Peringatan" },
  { key: "offline", label: "Gateway Offline" },
  { key: "low_soc", label: "Baterai Lemah" },
  { key: "high_temp", label: "Suhu Tinggi" },
  { key: "over_load", label: "Beban Berlebih" },
];

const WEBHOOK_EVENT_OPTS = [
  { key: "reading", label: "Data Telemetri (reading)" },
  { key: "fault", label: "Fault" },
  { key: "warning", label: "Warning" },
  { key: "offline", label: "Offline" },
  { key: "low_soc", label: "Baterai Lemah" },
  { key: "high_temp", label: "Suhu Tinggi" },
  { key: "over_load", label: "Beban Berlebih" },
  { key: "setting_applied", label: "Pengaturan Terkirim" },
  { key: "test", label: "Test Ping" },
];

export function SettingsPage({ viewport }: { viewport: ViewportMode }) {
  const { session, dark, toggleDark, loadBootstrap } = useApp();

  const [tab, setTab] = useState("umum");
  const [rate, setRate] = useState(String(session?.rateRpPerKwh || 1444.7));
  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmPw, setConfirmPw] = useState("");

  // Telegram & Smart rules
  const [tgEnabled, setTgEnabled] = useState(Boolean(session?.telegramEnabled));
  const [tgEvents, setTgEvents] = useState<string[]>(
    (session?.telegramEvents || "fault,offline").split(",").map((s: string) => s.trim()).filter(Boolean)
  );
  const [chatIdInput, setChatIdInput] = useState(session?.chatId || "");
  const [tgLink, setTgLink] = useState<TgLinkState | null>(null);
  const [smartPrefs, setSmartPrefs] = useState<SmartPrefs>({
    morningOn: true,
    pvAnomalyOn: true,
    nightLoadOn: true,
    batteryOn: true,
    goodNewsOn: true,
  });

  // Webhooks
  const [webhooks, setWebhooks] = useState<WebhookEndpoint[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [whUrl, setWhUrl] = useState("");
  const [whEvents, setWhEvents] = useState<string[]>(["reading", "fault", "offline"]);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);

  useEffect(() => {
    if (session) {
      setRate(String(session.rateRpPerKwh || 1444.7));
      setTgEnabled(Boolean(session.telegramEnabled));
      setChatIdInput(session.chatId || "");
      setTgEvents((session.telegramEvents || "fault,offline").split(",").map((s: string) => s.trim()).filter(Boolean));
    }
  }, [session]);

  const loadNotificationsAndWebhooks = async () => {
    try {
      const [tgRes, prefsRes, whRes] = await Promise.all([
        apiGet<TgLinkState>("/api/telegram/link"),
        apiGet<SmartPrefs>("/api/notification-prefs"),
        apiGet<{ endpoints: WebhookEndpoint[]; deliveries: WebhookDelivery[] }>("/api/webhooks"),
      ]);
      setTgLink(tgRes);
      setSmartPrefs(prefsRes);
      setWebhooks(whRes.endpoints || []);
      setDeliveries(whRes.deliveries || []);
    } catch {
      // ignore initial error
    }
  };

  useEffect(() => {
    void loadNotificationsAndWebhooks();
  }, []);

  const saveRate = async () => {
    const val = Number(rate);
    if (!Number.isFinite(val) || val <= 0 || val >= 100000) {
      toast.error("Tarif Rp/kWh harus lebih dari 0 dan kurang dari 100.000.");
      throw new Error("invalid_rate");
    }
    await apiPatch("/api/me", { rateRpPerKwh: val });
    await loadBootstrap();
    toast.success("Tarif listrik diperbarui.");
  };

  const changePassword = async () => {
    if (newPw.length < 8) {
      toast.error("Password baru minimal 8 karakter.");
      throw new Error("short_pw");
    }
    if (newPw !== confirmPw) {
      toast.error("Konfirmasi password tidak cocok.");
      throw new Error("mismatch");
    }
    await apiPost("/api/me/password", { oldPassword: oldPw, newPassword: newPw });
    setOldPw("");
    setNewPw("");
    setConfirmPw("");
    toast.success("Password berhasil diubah.");
  };

  const saveTelegram = async () => {
    await apiPatch("/api/me", {
      telegramEnabled: tgEnabled,
      chatId: chatIdInput.trim(),
      telegramEvents: tgEvents.join(",") || "fault,offline",
    });
    await apiPost("/api/notification-prefs", smartPrefs);
    await loadBootstrap();
    await loadNotificationsAndWebhooks();
    toast.success("Pengaturan notifikasi & Telegram disimpan.");
  };

  const generatePairCode = async () => {
    try {
      const res = await apiPost<{ code: string; expiresAt: string }>("/api/telegram/link", {});
      setTgLink((prev) => ({
        linked: prev?.linked ?? false,
        link: prev?.link ?? null,
        botConfigured: prev?.botConfigured ?? true,
        pendingCode: res.code,
        codeExpiresAt: res.expiresAt,
      }));
      toast.success(`Kode tautan dibuat: ${res.code}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal membuat kode.");
    }
  };

  const unlinkTelegram = async () => {
    try {
      await apiDelete("/api/telegram/link");
      toast.success("Tautan Telegram dilepas.");
      await loadNotificationsAndWebhooks();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal melepas tautan.");
    }
  };

  const addWebhook = async () => {
    if (!whUrl.trim().startsWith("http")) {
      toast.error("URL webhook harus diawali http:// atau https://");
      throw new Error("bad_url");
    }
    const res = await apiPost<{ endpoint: WebhookEndpoint & { secret?: string } }>("/api/webhooks", {
      url: whUrl.trim(),
      events: whEvents.length ? whEvents : ["reading"],
    });
    setWhUrl("");
    if (res.endpoint?.secret) setNewSecret(res.endpoint.secret);
    await loadNotificationsAndWebhooks();
    toast.success("Webhook berhasil ditambahkan.");
  };

  const toggleWebhook = async (id: string) => {
    try {
      await apiPost("/api/webhooks", { action: "toggle", id });
      await loadNotificationsAndWebhooks();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal mengubah status webhook.");
    }
  };

  const testWebhook = async (id: string) => {
    try {
      await apiPost("/api/webhooks", { action: "test", id });
      toast.success("Permintaan uji webhook dikirim.");
      setTimeout(() => void loadNotificationsAndWebhooks(), 1000);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal menguji webhook.");
    }
  };

  const deleteWebhook = async (id: string) => {
    try {
      await apiPost("/api/webhooks", { action: "delete", id });
      await loadNotificationsAndWebhooks();
      toast.success("Webhook dihapus.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal menghapus webhook.");
    }
  };

  const toggleList = (list: string[], val: string, setter: (v: string[]) => void) => {
    setter(list.includes(val) ? list.filter((x) => x !== val) : [...list, val]);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight">Pengaturan</h1>
          <p className="text-[12px] text-[var(--muted-foreground)]">
            Preferensi tampilan, tarif listrik, notifikasi Telegram, dan webhook untuk agent AI.
          </p>
        </div>

        <LiquidTabs
          label="Tab Pengaturan"
          size="sm"
          value={tab}
          onValueChange={setTab}
          tabs={[
            { value: "umum", label: "Umum & Tarif", icon: <User className="size-3.5" /> },
            { value: "notifikasi", label: "Telegram & Cerdas", icon: <Bell className="size-3.5" /> },
            { value: "webhook", label: "Webhook Agent", icon: <Webhook className="size-3.5" /> },
            { value: "keamanan", label: "Password", icon: <KeyRound className="size-3.5" /> },
          ]}
        />
      </div>

      {/* TAB UMUM */}
      {tab === "umum" && (
        <div className={viewport === "mobile" ? "space-y-4" : "grid grid-cols-1 lg:grid-cols-2 gap-4"}>
          <div className="pb-card p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-[14px] font-semibold">Tema Tampilan</h2>
                <p className="text-[12px] text-[var(--muted-foreground)]">
                  Pilih mode terang atau gelap sesuai kenyamanan mata.
                </p>
              </div>
              {dark ? <Moon className="size-4 text-[var(--muted-foreground)]" /> : <Sun className="size-4 text-amber-500" />}
            </div>

            <ButtonGroup
              label="Pilih Tema"
              size="md"
              items={[
                {
                  id: "dark",
                  label: "Mode Gelap",
                  icon: <Moon className="size-3.5" />,
                  active: dark,
                  onClick: () => { if (!dark) toggleDark(); },
                },
                {
                  id: "light",
                  label: "Mode Terang",
                  icon: <Sun className="size-3.5" />,
                  active: !dark,
                  onClick: () => { if (dark) toggleDark(); },
                },
              ]}
            />

            <div className="pt-2 border-t border-[var(--border)] flex items-start gap-2.5 text-[12px] text-[var(--muted-foreground)]">
              <Info className="size-4 shrink-0 mt-0.5 text-[var(--accent-blue)]" />
              <span>
                BeruangKutub Lite Â· Mode layar aktif:{" "}
                <strong className="text-[var(--foreground)] uppercase">{viewport}</strong>
              </span>
            </div>
          </div>

          <div className="pb-card p-5 space-y-4">
            <div>
              <h2 className="text-[14px] font-semibold">Akun & Tarif Listrik</h2>
              <p className="text-[12px] text-[var(--muted-foreground)]">
                Dipakai untuk menghitung estimasi penghematan rupiah dari produksi PV.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3 text-[12.5px] rounded-xl bg-[var(--secondary)]/50 p-3 border border-[var(--border)]">
              <div>
                <div className="text-[10.5px] uppercase text-[var(--muted-foreground)]">Nama</div>
                <div className="font-medium mt-0.5">{session?.name}</div>
              </div>
              <div>
                <div className="text-[10.5px] uppercase text-[var(--muted-foreground)]">Email</div>
                <div className="font-medium mt-0.5 truncate">{session?.email}</div>
              </div>
            </div>

            <div>
              <label className="block text-[11px] font-medium text-[var(--muted-foreground)] mb-1">
                Tarif Listrik PLN (Rp / kWh)
              </label>
              <input
                type="number"
                step="0.1"
                value={rate}
                onChange={(e) => setRate(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px] stat-num"
              />
            </div>

            <ActionButton
              action={saveRate}
              label="Simpan Tarif"
              labels={{ idle: "Simpan Tarif", pending: "Menyimpan...", success: "Tersimpan", error: "Gagal" }}
              size="sm"
            />
          </div>
        </div>
      )}

      {/* TAB NOTIFIKASI */}
      {tab === "notifikasi" && (
        <div className={viewport === "mobile" ? "space-y-4" : "grid grid-cols-1 lg:grid-cols-2 gap-4"}>
          <div className="pb-card p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-[14px] font-semibold">Integrasi Bot Telegram</h2>
                <p className="text-[12px] text-[var(--muted-foreground)]">
                  Terima alert instan & ringkasan harian langsung di chat Telegram Anda.
                </p>
              </div>
              <label className="inline-flex items-center gap-2 text-[12px] font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={tgEnabled}
                  onChange={(e) => setTgEnabled(e.target.checked)}
                  className="size-4 accent-[var(--accent-green)]"
                />
                Aktif
              </label>
            </div>

            {tgLink?.linked && tgLink.link ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-[12.5px] flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-emerald-500">Terhubung ke Telegram</div>
                  <div className="text-[11px] text-[var(--muted-foreground)] mt-0.5">
                    Chat ID: <span className="stat-num">{tgLink.link.chatId}</span> Â· sejak {fmtDateTime(tgLink.link.linkedAt)}
                  </div>
                </div>
                <button
                  onClick={unlinkTelegram}
                  className="px-2.5 py-1 rounded-lg text-[11px] border border-[var(--border)] hover:bg-[var(--secondary)]"
                >
                  Putus
                </button>
              </div>
            ) : (
              <div className="rounded-xl border border-[var(--border)] bg-[var(--secondary)]/40 p-3 space-y-2 text-[12px]">
                <div className="flex items-center justify-between gap-2">
                  <span>Tautkan akun Telegram dengan kode OTP bot:</span>
                  <button
                    onClick={generatePairCode}
                    className="px-3 py-1 rounded-lg bg-[var(--foreground)] text-[var(--background)] font-medium text-[11.5px]"
                  >
                    Buat Kode
                  </button>
                </div>
                {tgLink?.pendingCode && (
                  <div className="rounded-lg bg-[var(--background)] border border-[var(--border)] p-2.5 text-[12px]">
                    Kirim perintah <code className="font-mono font-semibold text-emerald-500">/start {tgLink.pendingCode}</code> ke bot Telegram server.
                  </div>
                )}
              </div>
            )}

            <div>
              <label className="block text-[11px] font-medium text-[var(--muted-foreground)] mb-1">
                Chat ID Telegram (opsional / manual)
              </label>
              <input
                type="text"
                value={chatIdInput}
                onChange={(e) => setChatIdInput(e.target.value)}
                placeholder="Contoh: 123456789"
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px] stat-num"
              />
            </div>

            <div>
              <div className="text-[11px] font-medium text-[var(--muted-foreground)] mb-2">
                Jenis Peringatan Real-Time
              </div>
              <div className="grid grid-cols-2 gap-2">
                {ALERT_EVENT_OPTS.map((opt) => (
                  <label key={opt.key} className="flex items-center gap-2 text-[12px] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={tgEvents.includes(opt.key)}
                      onChange={() => toggleList(tgEvents, opt.key, setTgEvents)}
                      className="size-3.5 accent-[var(--accent-green)]"
                    />
                    {opt.label}
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="pb-card p-5 space-y-4">
            <div>
              <h2 className="text-[14px] font-semibold">5 Aturan Notifikasi Cerdas</h2>
              <p className="text-[12px] text-[var(--muted-foreground)]">
                Ringkasan proaktif otomatis berdasarkan pola produksi & konsumsi harian Anda.
              </p>
            </div>

            <div className="space-y-2.5">
              {(
                [
                  ["morningOn", "Ringkasan Pagi (06:30 WIB)", "Ringkasan target harian & prakiraan cuaca BMKG"],
                  ["pvAnomalyOn", "Anomali Produksi PV", "Peringatan bila PV turun drastis saat cuaca cerah"],
                  ["nightLoadOn", "Beban Malam Tinggi", "Peringatan saat konsumsi malam melebihi ambang normal"],
                  ["batteryOn", "Kesehatan & SOC Baterai", "Notifikasi batas rendah SOC & siklus penuh"],
                  ["goodNewsOn", "Kabar Baik & Rekor", "Info saat kemandirian atau target harian tercapai"],
                ] as const
              ).map(([key, title, desc]) => (
                <label
                  key={key}
                  className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border)] p-3 cursor-pointer hover:bg-[var(--secondary)]/30"
                >
                  <div>
                    <div className="text-[12.5px] font-medium">{title}</div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">{desc}</div>
                  </div>
                  <input
                    type="checkbox"
                    checked={smartPrefs[key]}
                    onChange={(e) => setSmartPrefs((p) => ({ ...p, [key]: e.target.checked }))}
                    className="size-4 mt-0.5 accent-[var(--accent-green)]"
                  />
                </label>
              ))}
            </div>

            <ActionButton
              action={saveTelegram}
              label="Simpan Pengaturan Notifikasi"
              labels={{ idle: "Simpan Pengaturan", pending: "Menyimpan...", success: "Tersimpan", error: "Gagal" }}
              size="sm"
            />
          </div>
        </div>
      )}

      {/* TAB WEBHOOK */}
      {tab === "webhook" && (
        <div className="space-y-4">
          <div className="pb-card p-5 space-y-4">
            <div>
              <h2 className="text-[14px] font-semibold">Tambah Webhook Baru</h2>
              <p className="text-[12px] text-[var(--muted-foreground)]">
                Kirim event JSON real-time (termasuk payload <code className="font-mono">reading</code> tiap update data) agar Agent AI atau sistem eksternal Anda dapat membaca data PLTS secara langsung.
              </p>
            </div>

            <div className={viewport === "mobile" ? "space-y-3" : "flex items-center gap-3"}>
              <input
                type="url"
                value={whUrl}
                onChange={(e) => setWhUrl(e.target.value)}
                placeholder="https://agent-anda.example.com/webhook/polarbear"
                className="flex-1 h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px]"
              />
              <ActionButton
                action={addWebhook}
                icon={<Plus className="size-3.5" />}
                label="Tambah Webhook"
                labels={{ idle: "Tambah Webhook", pending: "Menambahkan...", success: "Ditambahkan", error: "Gagal" }}
                size="sm"
              />
            </div>

            <div className="flex flex-wrap gap-3">
              {WEBHOOK_EVENT_OPTS.map((ev) => (
                <label key={ev.key} className="inline-flex items-center gap-1.5 text-[12px] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={whEvents.includes(ev.key)}
                    onChange={() => toggleList(whEvents, ev.key, setWhEvents)}
                    className="size-3.5 accent-[var(--accent-green)]"
                  />
                  {ev.label}
                </label>
              ))}
            </div>

            {newSecret && (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 flex items-center justify-between gap-2 text-[12px]">
                <div className="min-w-0">
                  <div className="font-semibold text-emerald-500">Signing Secret HMAC-SHA256 (disimpan sekali):</div>
                  <code className="font-mono text-[11.5px] break-all">{newSecret}</code>
                </div>
                <button
                  onClick={() => {
                    navigator.clipboard?.writeText(newSecret);
                    setCopiedSecret(true);
                    setTimeout(() => setCopiedSecret(false), 1800);
                  }}
                  className="px-2.5 py-1.5 rounded-lg border border-[var(--border)] bg-[var(--background)] shrink-0 inline-flex items-center gap-1 text-[11.5px]"
                >
                  {copiedSecret ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                  Salin
                </button>
              </div>
            )}
          </div>

          <div className={viewport === "mobile" ? "space-y-4" : "grid grid-cols-1 lg:grid-cols-2 gap-4"}>
            <div className="pb-card p-4 space-y-3">
              <h3 className="text-[13px] font-semibold">Endpoint Terdaftar ({webhooks.length})</h3>
              {webhooks.length === 0 ? (
                <p className="text-[12px] text-[var(--muted-foreground)] py-4 text-center">
                  Belum ada endpoint webhook.
                </p>
              ) : (
                <div className="space-y-2">
                  {webhooks.map((w) => (
                    <div key={w.id} className="rounded-xl border border-[var(--border)] p-3 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-[12.5px] font-medium truncate">{w.url}</div>
                          <div className="text-[11px] text-[var(--muted-foreground)] mt-0.5">
                            Event: {w.events.join(", ")}
                          </div>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium ${
                            w.active ? "bg-emerald-500/15 text-emerald-500" : "bg-[var(--secondary)] text-[var(--muted-foreground)]"
                          }`}
                        >
                          {w.active ? "Aktif" : "Jeda"}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 pt-1">
                        <button
                          onClick={() => testWebhook(w.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border)] text-[11px] hover:bg-[var(--secondary)]"
                        >
                          <Send className="size-3" /> Uji
                        </button>
                        <button
                          onClick={() => toggleWebhook(w.id)}
                          className="px-2.5 py-1 rounded-lg border border-[var(--border)] text-[11px] hover:bg-[var(--secondary)]"
                        >
                          {w.active ? "Nonaktifkan" : "Aktifkan"}
                        </button>
                        <button
                          onClick={() => deleteWebhook(w.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-red-500/30 text-red-500 text-[11px] hover:bg-red-500/10 ml-auto"
                        >
                          <Trash2 className="size-3" /> Hapus
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="pb-card p-4 space-y-3">
              <h3 className="text-[13px] font-semibold">Riwayat Pengiriman Terakhir</h3>
              {deliveries.length === 0 ? (
                <p className="text-[12px] text-[var(--muted-foreground)] py-4 text-center">
                  Belum ada pengiriman webhook tercatat.
                </p>
              ) : (
                <div className="space-y-1.5 max-h-[300px] overflow-y-auto pr-1">
                  {deliveries.map((d) => (
                    <div
                      key={d.id}
                      className="flex items-center justify-between gap-2 text-[11.5px] rounded-lg border border-[var(--border)] px-3 py-2"
                    >
                      <div className="min-w-0">
                        <span className="font-mono font-semibold">{d.event}</span>
                        <span className="text-[var(--muted-foreground)] ml-2">{fmtDateTime(d.createdAt)}</span>
                        {d.lastError && <div className="text-[10.5px] text-red-500 truncate">{d.lastError}</div>}
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium shrink-0 ${
                          d.status === "sent"
                            ? "bg-emerald-500/15 text-emerald-500"
                            : d.status === "failed"
                            ? "bg-red-500/15 text-red-500"
                            : "bg-amber-500/15 text-amber-500"
                        }`}
                      >
                        {d.status} {d.lastCode ? `(${d.lastCode})` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB KEAMANAN */}
      {tab === "keamanan" && (
        <div className="pb-card p-5 max-w-md space-y-4">
          <div>
            <h2 className="text-[14px] font-semibold">Ubah Password Akun</h2>
            <p className="text-[12px] text-[var(--muted-foreground)]">
              Mengubah password akan mengeluarkan sesi login lain yang sedang aktif.
            </p>
          </div>
          <div className="space-y-3">
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Password Saat Ini</label>
              <input
                type="password"
                value={oldPw}
                onChange={(e) => setOldPw(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Password Baru (min 8 karakter)</label>
              <input
                type="password"
                value={newPw}
                onChange={(e) => setNewPw(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Ulangi Password Baru</label>
              <input
                type="password"
                value={confirmPw}
                onChange={(e) => setConfirmPw(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px]"
              />
            </div>
          </div>
          <ActionButton
            action={changePassword}
            label="Perbarui Password"
            labels={{ idle: "Perbarui Password", pending: "Memproses...", success: "Berhasil", error: "Gagal" }}
            size="sm"
          />
        </div>
      )}
    </div>
  );
}

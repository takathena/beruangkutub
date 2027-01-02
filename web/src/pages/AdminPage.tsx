import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Check,
  Copy,
  Cpu,
  History,
  Key,
  Layers,
  Plus,
  Power,
  Search,
  Server,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
} from "lucide-react";
import { toast } from "sonner";
import { apiGet, apiPost, fmtDateTime } from "@/lib/api";
import { useApp } from "@/lib/store";
import { ActionButton } from "@/components/hairline/action-button";
import { LiquidTabs } from "@/components/hairline/liquid-tabs";
import type { ViewportMode } from "@/hooks/useViewportMode";
import { RegionCascadePicker } from "@/components/RegionCascadePicker";
import { ProfileUploader } from "@/components/ProfileUploader";
import { UiSelect } from "@/components/UiSelect";

interface AdminCounts {
  users: number;
  devices: number;
  onlineDevices: number;
  activeDevices: number;
  inactiveDevices: number;
}

interface ExpiringRow {
  deviceId: string;
  deviceName: string;
  expiresAt: string;
  daysLeft: number;
}

interface AdminUserRow {
  id: string;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
  rateRpPerKwh: number;
  devices: number;
  createdAt: string;
}

interface AdminProfileRow {
  key: string;
  vendor: string;
  model: string;
  protocol: string;
  baudrate: number;
  description: string;
  deviceCount: number;
}

interface AuditRow {
  id: string;
  deviceId?: string | null;
  actor: string;
  action: string;
  target?: string | null;
  oldVal?: string | null;
  newVal?: string | null;
  status: string;
  detail?: string | null;
  ts: string;
}

export function AdminPage({ viewport }: { viewport: ViewportMode }) {
  const { devices, profiles, users, loadBootstrap } = useApp();
  const [tab, setTab] = useState("ringkasan");

  const [counts, setCounts] = useState<AdminCounts | null>(null);
  const [expiring, setExpiring] = useState<ExpiringRow[]>([]);
  const [userRows, setUserRows] = useState<AdminUserRow[]>([]);
  const [userSearch, setUserSearch] = useState("");
  const [profileRows, setProfileRows] = useState<AdminProfileRow[]>([]);
  const [auditRows, setAuditRows] = useState<AuditRow[]>([]);
  const [auditFilter, setAuditFilter] = useState("");

  // Form Onboarding Perangkat (input hari manual)
  const [obDeviceType, setObDeviceType] = useState<"inverter" | "battery">("inverter");
  const [obName, setObName] = useState("");
  const [obSerial, setObSerial] = useState("");
  const [obOwnerId, setObOwnerId] = useState("");
  const [obProfileKey, setObProfileKey] = useState(profiles[0]?.key || "");
  const [obExpectedModules, setObExpectedModules] = useState("4");
  const [obParentId, setObParentId] = useState("");
  const [obLocation, setObLocation] = useState("");
  const [obLat, setObLat] = useState("");
  const [obLon, setObLon] = useState("");
  const [obActiveDays, setObActiveDays] = useState("30");
  const [obRatedW, setObRatedW] = useState("");
  const [createdToken, setCreatedToken] = useState<{ id: string; name: string; token: string; deviceType: string } | null>(null);
  const [copiedToken, setCopiedToken] = useState(false);

  // Perpanjang per device (map deviceId -> manual days input)
  const [extendDaysMap, setExtendDaysMap] = useState<Record<string, string>>({});

  // Daya rating inverter per device (map deviceId -> input watt)
  const [ratedWMap, setRatedWMap] = useState<Record<string, string>>({});

  // Create user
  const [newUserName, setNewUserName] = useState("");
  const [newUserEmail, setNewUserEmail] = useState("");
  const [newUserPw, setNewUserPw] = useState("");
  const [newUserRole, setNewUserRole] = useState("client");
  const [newUserRate, setNewUserRate] = useState("1444.7");
  const [tempPwInfo, setTempPwInfo] = useState<{ email: string; tempPassword: string } | null>(null);

  // Server settings
  const [lowSocPct, setLowSocPct] = useState("15");
  const [highTempC, setHighTempC] = useState("65");
  const [overloadW, setOverloadW] = useState("4500");
  const [tgBotToken, setTgBotToken] = useState("");

  const refreshOverview = useCallback(async () => {
    try {
      const [ov, metaRes] = await Promise.all([
        apiGet<{ counts: AdminCounts; expiring: ExpiringRow[] }>("/api/admin"),
        apiGet<{ appSettings?: { alert_thresholds?: { low_soc_pct?: number; high_temp_c?: number; overload_w?: number } } }>("/api/meta"),
      ]);
      setCounts(ov.counts);
      setExpiring(ov.expiring || []);
      const thr = metaRes.appSettings?.alert_thresholds;
      if (thr) {
        if (thr.low_soc_pct != null) setLowSocPct(String(thr.low_soc_pct));
        if (thr.high_temp_c != null) setHighTempC(String(thr.high_temp_c));
        if (thr.overload_w != null) setOverloadW(String(thr.overload_w));
      }
    } catch {
      // ignore
    }
  }, []);

  const refreshUsers = useCallback(async () => {
    try {
      const res = await apiGet<{ users: AdminUserRow[] }>(`/api/admin/users?search=${encodeURIComponent(userSearch)}`);
      setUserRows(res.users || []);
    } catch {
      // ignore
    }
  }, [userSearch]);

  const refreshProfiles = useCallback(async () => {
    try {
      const res = await apiGet<{ profiles: AdminProfileRow[] }>("/api/admin/profiles");
      setProfileRows(res.profiles || []);
    } catch {
      // ignore
    }
  }, []);

  const refreshAudit = useCallback(async () => {
    try {
      const res = await apiGet<{ audit: AuditRow[] }>(
        `/api/admin?audit=1&limit=80&q=${encodeURIComponent(auditFilter)}`
      );
      setAuditRows(res.audit || []);
    } catch {
      // ignore
    }
  }, [auditFilter]);

  useEffect(() => {
    void refreshOverview();
  }, [refreshOverview]);

  useEffect(() => {
    if (!obProfileKey && profiles.length) setObProfileKey(profiles[0].key);
    if (!obOwnerId && users.length) setObOwnerId(users[0].id);
  }, [profiles, users, obProfileKey, obOwnerId]);

  useEffect(() => {
    if (tab === "pengguna") void refreshUsers();
    if (tab === "profil") void refreshProfiles();
    if (tab === "audit") void refreshAudit();
  }, [tab, refreshUsers, refreshProfiles, refreshAudit]);

  const handleOnboard = async () => {
    if (!obName.trim() || !obSerial.trim() || !obProfileKey) {
      toast.error("Nama perangkat, serial, dan profil wajib diisi.");
      throw new Error("missing");
    }
    const daysNum = obActiveDays.trim() === "" ? 0 : Math.floor(Number(obActiveDays));
    if (obActiveDays.trim() !== "" && (!Number.isFinite(daysNum) || daysNum < 0)) {
      toast.error("Masa aktif (hari) harus berupa angka positif atau kosongkan untuk tanpa batas.");
      throw new Error("bad_days");
    }

    const body: Record<string, unknown> = {
      action: "onboard",
      deviceType: obDeviceType,
      name: obName.trim(),
      serial: obSerial.trim(),
      profileKey: obProfileKey,
      ownerUserId: obOwnerId || undefined,
      location: obLocation.trim() || "Indonesia",
    };
    if (obDeviceType === "battery") {
      const em = Math.floor(Number(obExpectedModules));
      if (!Number.isFinite(em) || em < 1 || em > 25) {
        toast.error("Jumlah modul yang diharapkan harus 1–25.");
        throw new Error("bad_expected_modules");
      }
      body.expectedModules = em;
      if (obParentId) body.parentDeviceId = obParentId;
    }
    if (obDeviceType === "inverter" && obRatedW.trim() !== "") {
      const rw = Math.floor(Number(obRatedW));
      if (!Number.isFinite(rw) || rw <= 0) {
        toast.error("Daya rating (W) harus berupa angka positif.");
        throw new Error("bad_rated_w");
      }
      body.ratedW = rw;
    }
    if (obLat.trim() && obLon.trim()) {
      body.lat = Number(obLat);
      body.lon = Number(obLon);
    }
    if (daysNum > 0) body.activeDays = daysNum;

    const res = await apiPost<{ device: { id: string; name: string; deviceType?: string }; token: string }>("/api/admin", body);

    setCreatedToken({ id: res.device.id, name: res.device.name, token: res.token, deviceType: res.device.deviceType || obDeviceType });
    setObName("");
    setObSerial("");
    setObRatedW("");
    toast.success(`Perangkat "${res.device.name}" dibuat.`);
    await Promise.all([loadBootstrap(), refreshOverview()]);
  };

  const extendDevice = async (deviceId: string, deviceName: string) => {
    const raw = extendDaysMap[deviceId] ?? "30";
    const days = Math.floor(Number(raw));
    if (!Number.isFinite(days) || days < 1 || days > 36500) {
      toast.error("Masukkan jumlah hari perpanjangan (1 - 36500).");
      return;
    }
    try {
      await apiPost("/api/admin", { action: "extend-device", deviceId, days });
      toast.success(`${deviceName} diperpanjang +${days} hari.`);
      await Promise.all([loadBootstrap(), refreshOverview()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal memperpanjang.");
    }
  };

  const saveRatedW = async (deviceId: string, deviceName: string) => {
    const raw = (ratedWMap[deviceId] ?? "").trim();
    const rw = raw === "" ? 0 : Math.floor(Number(raw));
    if (!Number.isFinite(rw) || rw < 0) {
      toast.error("Daya rating harus berupa angka Watt positif (kosongkan untuk menghapus).");
      return;
    }
    try {
      await apiPost("/api/admin", { action: "update-device", deviceId, ratedW: rw });
      toast.success(rw > 0 ? `Daya rating "${deviceName}" diset ke ${rw} W.` : `Daya rating "${deviceName}" dihapus.`);
      await Promise.all([loadBootstrap(), refreshOverview()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal menyimpan rating.");
    }
  };

  const toggleDevice = async (deviceId: string) => {
    try {
      const res = await apiPost<{ device?: { access?: { isDisabled?: boolean } } }>("/api/admin", { action: "toggle-device", deviceId });
      toast.success(res.device?.access?.isDisabled ? "Perangkat dinonaktifkan (ESP32 menerima HTTP 402)." : "Perangkat diaktifkan kembali.");
      await Promise.all([loadBootstrap(), refreshOverview()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal mengubah status.");
    }
  };

  const deleteDevice = async (deviceId: string, deviceName: string) => {
    if (!confirm(`Hapus permanen perangkat "${deviceName}" beserta seluruh riwayat reading-nya?`)) return;
    try {
      await apiPost("/api/admin", { action: "delete-device", deviceId });
      toast.success(`Perangkat "${deviceName}" dihapus.`);
      await Promise.all([loadBootstrap(), refreshOverview()]);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal menghapus perangkat.");
    }
  };

  const assignOwner = async (deviceId: string, ownerUserId: string) => {
    try {
      await apiPost("/api/admin", { action: "assign-device", deviceId, ownerUserId });
      toast.success("Pemilik perangkat diperbarui.");
      await loadBootstrap();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal memindahkan pemilik.");
    }
  };

  const createUser = async () => {
    if (!newUserName.trim() || !newUserEmail.trim() || newUserPw.length < 6) {
      toast.error("Nama, email, dan password (min 6 karakter) wajib diisi.");
      throw new Error("missing");
    }
    await apiPost("/api/admin", {
      action: "create-user",
      name: newUserName.trim(),
      email: newUserEmail.trim(),
      password: newUserPw,
      role: newUserRole,
      rateRpPerKwh: Number(newUserRate) || 1444.7,
    });
    setNewUserName("");
    setNewUserEmail("");
    setNewUserPw("");
    toast.success("Pengguna baru dibuat.");
    await Promise.all([refreshUsers(), loadBootstrap(), refreshOverview()]);
  };

  const impersonate = async (userId: string) => {
    try {
      await apiPost("/api/admin/impersonate", { userId });
      toast.success("Beralih ke tampilan klien...");
      await loadBootstrap();
      window.location.hash = "dashboard";
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal masuk ke akun klien.");
    }
  };

  const resetUserPw = async (userId: string, email: string) => {
    try {
      const res = await apiPost<{ tempPassword: string }>("/api/admin/users", { action: "reset-password", userId });
      setTempPwInfo({ email, tempPassword: res.tempPassword });
      toast.success(`Password sementara dibuat untuk ${email}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal reset password.");
    }
  };

  const toggleUserActive = async (userId: string) => {
    try {
      await apiPost("/api/admin/users", { action: "toggle-active", userId });
      await refreshUsers();
      toast.success("Status pengguna diperbarui.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal mengubah status.");
    }
  };

  const saveServerSettings = async () => {
    const body: Record<string, unknown> = {
      action: "update-settings",
      alertThresholds: {
        low_soc_pct: Number(lowSocPct) || 15,
        high_temp_c: Number(highTempC) || 65,
        overload_w: Number(overloadW) || 4500,
      },
    };
    if (tgBotToken.trim()) body.telegramBotToken = tgBotToken.trim();
    await apiPost("/api/admin", body);
    setTgBotToken("");
    toast.success("Pengaturan server diperbarui.");
  };

  const testAdminTg = async () => {
    try {
      await apiPost("/api/admin", { action: "test-admin-telegram" });
      toast.success("Pesan uji terkirim ke Telegram Anda.");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Gagal mengirim tes Telegram.");
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight">Panel Admin</h1>
          <p className="text-[12px] text-[var(--muted-foreground)]">
            Kelola perangkat, masa aktif fleksibel, klien, profil inverter, dan audit log.
          </p>
        </div>
      </div>

      <div className="overflow-x-auto pb-1">
        <LiquidTabs
          label="Navigasi Admin"
          size="sm"
          value={tab}
          onValueChange={setTab}
          tabs={[
            { value: "ringkasan", label: "Ringkasan", icon: <Activity className="size-3.5" /> },
            { value: "tambah", label: "Tambah Perangkat", icon: <Plus className="size-3.5" /> },
            { value: "perangkat", label: "Kelola Perangkat", icon: <Cpu className="size-3.5" /> },
            { value: "pengguna", label: "Pengguna", icon: <Users className="size-3.5" /> },
            { value: "profil", label: "Profil Inverter", icon: <Layers className="size-3.5" /> },
            { value: "audit", label: "Audit Log", icon: <History className="size-3.5" /> },
            { value: "server", label: "Server", icon: <Server className="size-3.5" /> },
          ]}
        />
      </div>

      {/* TAB RINGKASAN */}
      {tab === "ringkasan" && (
        <div className="space-y-4">
          <div className={viewport === "mobile" ? "grid grid-cols-2 gap-3" : "grid grid-cols-5 gap-3"}>
            {[
              ["Total Perangkat", counts?.devices ?? devices.length, "text-[var(--foreground)]"],
              ["Online", counts?.onlineDevices ?? 0, "text-emerald-500"],
              ["Aktif", counts?.activeDevices ?? 0, "text-sky-500"],
              ["Nonaktif / Expired", counts?.inactiveDevices ?? 0, "text-amber-500"],
              ["Pengguna Aktif", counts?.users ?? users.length, "text-[var(--foreground)]"],
            ].map(([label, val, cls]) => (
              <div key={String(label)} className="pb-card p-4">
                <div className="text-[11px] uppercase tracking-wider text-[var(--muted-foreground)]">{label}</div>
                <div className={`text-[24px] font-semibold stat-num mt-1 ${cls}`}>{val}</div>
              </div>
            ))}
          </div>

          <div className="pb-card p-4 space-y-3">
            <h2 className="text-[13.5px] font-semibold">Masa Aktif Segera Habis (&le; 14 Hari)</h2>
            {expiring.length === 0 ? (
              <p className="text-[12px] text-[var(--muted-foreground)]">
                Semua perangkat aktif aman — tidak ada yang habis dalam 14 hari ke depan.
              </p>
            ) : (
              <div className="space-y-2">
                {expiring.map((row) => (
                  <div
                    key={row.deviceId}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] px-3 py-2.5 text-[12.5px]"
                  >
                    <div>
                      <span className="font-medium">{row.deviceName}</span>
                      <span className="text-[var(--muted-foreground)] ml-2 text-[11.5px]">
                        Sisa {row.daysLeft} hari ({row.expiresAt.slice(0, 10)})
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <input
                        type="number"
                        min={1}
                        value={extendDaysMap[row.deviceId] ?? "30"}
                        onChange={(e) => setExtendDaysMap((m) => ({ ...m, [row.deviceId]: e.target.value }))}
                        className="w-20 h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2 text-[12px] stat-num"
                      />
                      <button
                        onClick={() => extendDevice(row.deviceId, row.deviceName)}
                        className="px-3 h-8 rounded-lg bg-[var(--foreground)] text-[var(--background)] text-[11.5px] font-medium"
                      >
                        Perpanjang
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB TAMBAH PERANGKAT */}
      {tab === "tambah" && (
        <div className="pb-card p-5 space-y-4 max-w-2xl">
          <div>
            <h2 className="text-[14px] font-semibold">Tambah Perangkat Baru (Onboarding)</h2>
            <p className="text-[12px] text-[var(--muted-foreground)]">
              Atur pemilik, profil inverter, lokasi BMKG, dan lama masa aktif dalam jumlah hari secara fleksibel (kosongkan untuk tanpa batas).
            </p>
          </div>

          <div className={viewport === "mobile" ? "space-y-3" : "grid grid-cols-2 gap-3"}>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Nama Perangkat</label>
              <input
                type="text"
                value={obName}
                onChange={(e) => setObName(e.target.value)}
                placeholder="Inverter Rumah / Kantor"
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Serial Number / ID Unik</label>
              <input
                type="text"
                value={obSerial}
                onChange={(e) => setObSerial(e.target.value)}
                placeholder="SN-DEYE-001"
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Pemilik</label>
              <UiSelect
                value={obOwnerId}
                onChange={setObOwnerId}
                className="h-9 text-[13px]"
                options={users.map((u) => ({ value: u.id, label: u.name }))}
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Jenis Perangkat</label>
              <UiSelect
                value={obDeviceType}
                onChange={(v) => {
                  const dt = v as "inverter" | "battery";
                  setObDeviceType(dt);
                  const first = profiles.find((p) => (p.deviceType || "inverter") === dt);
                  if (first) setObProfileKey(first.key);
                }}
                className="h-9 text-[13px]"
                options={[
                  { value: "inverter", label: "Inverter" },
                  { value: "battery", label: "Baterai" },
                ]}
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Profil {obDeviceType === "battery" ? "Baterai" : "Inverter"}</label>
              <UiSelect
                value={obProfileKey}
                onChange={setObProfileKey}
                className="h-9 text-[13px]"
                options={profiles
                  .filter((p) => (p.deviceType || "inverter") === obDeviceType)
                  .map((p) => ({ value: p.key, label: `${p.vendor} — ${p.model}` }))}
              />
            </div>
            {obDeviceType === "battery" && (
              <>
                <div>
                  <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Jumlah Modul Diharapkan (1–25)</label>
                  <input
                    type="number"
                    min={1}
                    max={25}
                    value={obExpectedModules}
                    onChange={(e) => setObExpectedModules(e.target.value)}
                    className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px] stat-num"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Inverter Induk (Parent — Opsional)</label>
                  <UiSelect
                    value={obParentId}
                    onChange={setObParentId}
                    className="h-9 text-[13px]"
                    options={[
                      { value: "", label: "Tanpa Parent (Berdiri Sendiri)" },
                      ...devices
                        .filter((d) => d.deviceType !== "battery" && (!obOwnerId || d.owner?.id === obOwnerId))
                        .map((d) => ({ value: d.id, label: d.name })),
                    ]}
                  />
                </div>
              </>
            )}
            {obDeviceType === "inverter" && (
              <div>
                <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">
                  Daya Rating Inverter (Watt) — opsional
                </label>
                <input
                  type="number"
                  min={0}
                  value={obRatedW}
                  onChange={(e) => setObRatedW(e.target.value)}
                  placeholder="6000"
                  className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px] stat-num"
                />
              </div>
            )}
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">
                Masa Aktif (Hari) — kosongkan = tanpa batas
              </label>
              <input
                type="number"
                min={0}
                value={obActiveDays}
                onChange={(e) => setObActiveDays(e.target.value)}
                placeholder="30"
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px] stat-num"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Label Lokasi</label>
              <input
                type="text"
                value={obLocation}
                onChange={(e) => setObLocation(e.target.value)}
                placeholder="Kecamatan, Kota/Kabupaten"
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px]"
              />
            </div>
          </div>

          <RegionCascadePicker
            initialLabel={obLocation || undefined}
            onSelect={(sel) => {
              if (sel.label) setObLocation(sel.label);
              if (sel.lat != null && sel.lon != null) {
                setObLat(sel.lat.toFixed(4));
                setObLon(sel.lon.toFixed(4));
              }
            }}
          />

          <ActionButton
            action={handleOnboard}
            icon={<Plus className="size-3.5" />}
            label="Buat Perangkat & Generate Token"
            labels={{ idle: "Buat Perangkat", pending: "Membuat...", success: "Dibuat", error: "Gagal" }}
            size="md"
          />

          {createdToken && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-4 space-y-2">
              {createdToken.deviceType === "battery" ? (
                <>
                  <div className="text-[12.5px] font-semibold text-emerald-500">
                    Gateway Baterai "{createdToken.name}" siap! Unduh paket firmware + config.json (token otomatis tersemat):
                  </div>
                  <a
                    href={`/api/admin/devices/${createdToken.id}/package`}
                    className="inline-flex items-center gap-2 rounded-lg bg-emerald-500 px-3.5 py-2 text-xs font-semibold text-black hover:bg-emerald-400"
                  >
                    Unduh Paket (.zip)
                  </a>
                </>
              ) : (
                <>
                  <div className="text-[12.5px] font-semibold text-emerald-500">
                    Token Perangkat "{createdToken.name}" (salin ke main.py ESP32):
                  </div>
                  <div className="flex items-center justify-between gap-2 bg-[var(--background)] border border-[var(--border)] rounded-lg px-3 py-2">
                    <code className="font-mono text-[12px] break-all">{createdToken.token}</code>
                    <button
                      onClick={() => {
                        navigator.clipboard?.writeText(createdToken.token);
                        setCopiedToken(true);
                        setTimeout(() => setCopiedToken(false), 1800);
                      }}
                      className="px-2.5 py-1 rounded-md border border-[var(--border)] text-[11px] inline-flex items-center gap-1 shrink-0"
                    >
                      {copiedToken ? <Check className="size-3.5 text-emerald-500" /> : <Copy className="size-3.5" />}
                      Salin
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB KELOLA PERANGKAT */}
      {tab === "perangkat" && (
        <div className="space-y-3">
          {devices.length === 0 ? (
            <div className="pb-card p-8 text-center text-[13px] text-[var(--muted-foreground)]">
              Belum ada perangkat. Klik tab "Tambah Perangkat" untuk memulai.
            </div>
          ) : (
            devices.map((d) => {
              const acc = d.access;
              const statusLabel = acc?.isDisabled
                ? "Dinonaktifkan"
                : acc?.status === "expired"
                ? "Masa Aktif Habis"
                : acc?.daysLeft != null
                ? `Aktif · Sisa ${acc.daysLeft} hari`
                : "Aktif · Tanpa Batas";
              const statusCls =
                acc?.isDisabled || acc?.status === "expired"
                  ? "bg-red-500/15 text-red-500"
                  : acc?.daysLeft != null && acc.daysLeft <= 7
                  ? "bg-amber-500/15 text-amber-500"
                  : "bg-emerald-500/15 text-emerald-500";

              return (
                <div key={d.id} className="pb-card p-4 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`size-2 rounded-full ${
                            d.status === "online" ? "bg-emerald-500" : "bg-zinc-400"
                          }`}
                        />
                        <span className="text-[14px] font-semibold">{d.name}</span>
                        <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium ${statusCls}`}>
                          {statusLabel}
                        </span>
                      </div>
                      <div className="text-[11.5px] text-[var(--muted-foreground)] mt-0.5">
                        {d.serial || "-"} · {d.profileKey} · Pemilik: {d.owner?.name || "-"}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <UiSelect
                        ariaLabel="Pindah Pemilik"
                        value={d.owner?.id || ""}
                        onChange={(v) => assignOwner(d.id, v)}
                        className="!w-44 h-8 text-[11.5px]"
                        options={users.map((u) => ({ value: u.id, label: u.name }))}
                      />

                      {d.deviceType === "battery" && (
                        <a
                          href={`/api/admin/devices/${d.id}/package`}
                          className="inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border border-emerald-500/40 text-emerald-400 text-[11.5px] hover:bg-emerald-500/10"
                        >
                          Unduh Paket
                        </a>
                      )}
                      <button
                        onClick={() => toggleDevice(d.id)}
                        className={`inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border text-[11.5px] ${
                          acc?.isDisabled
                            ? "border-emerald-500/40 text-emerald-500 hover:bg-emerald-500/10"
                            : "border-amber-500/40 text-amber-500 hover:bg-amber-500/10"
                        }`}
                      >
                        <Power className="size-3.5" />
                        {acc?.isDisabled ? "Aktifkan" : "Nonaktifkan"}
                      </button>

                      <button
                        onClick={() => deleteDevice(d.id, d.name)}
                        className="inline-flex items-center gap-1 px-2.5 h-8 rounded-lg border border-red-500/30 text-red-500 text-[11.5px] hover:bg-red-500/10"
                      >
                        <Trash2 className="size-3.5" /> Hapus
                      </button>
                    </div>
                  </div>

                  {/* Perpanjang manual input hari */}
                  <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border)]">
                    <span className="text-[11.5px] text-[var(--muted-foreground)]">
                      Perpanjang masa aktif (hari):
                    </span>
                    <input
                      type="number"
                      min={1}
                      value={extendDaysMap[d.id] ?? "30"}
                      onChange={(e) => setExtendDaysMap((m) => ({ ...m, [d.id]: e.target.value }))}
                      className="w-24 h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-[12px] stat-num"
                    />
                    <button
                      onClick={() => extendDevice(d.id, d.name)}
                      className="px-3 h-8 rounded-lg bg-[var(--foreground)] text-[var(--background)] text-[11.5px] font-medium"
                    >
                      Tambah Hari
                    </button>
                    {acc?.expiresAt && (
                      <span className="text-[11px] text-[var(--muted-foreground)] ml-auto">
                        Berakhir: {acc.expiresAt.slice(0, 10)}
                      </span>
                    )}
                  </div>

                  {/* Daya rating inverter (W) — untuk % beban vs rating di dashboard */}
                  {d.deviceType !== "battery" && (
                    <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[var(--border)]">
                      <span className="text-[11.5px] text-[var(--muted-foreground)]">
                        Daya rating (Watt):
                      </span>
                      <input
                        type="number"
                        min={0}
                        value={ratedWMap[d.id] ?? (d.ratedW ? String(d.ratedW) : "")}
                        onChange={(e) => setRatedWMap((m) => ({ ...m, [d.id]: e.target.value }))}
                        placeholder="6000"
                        className="w-24 h-8 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-[12px] stat-num"
                      />
                      <button
                        onClick={() => saveRatedW(d.id, d.name)}
                        className="px-3 h-8 rounded-lg bg-[var(--foreground)] text-[var(--background)] text-[11.5px] font-medium"
                      >
                        Simpan Rating
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB PENGGUNA */}
      {tab === "pengguna" && (
        <div className={viewport === "mobile" ? "space-y-4" : "grid grid-cols-1 lg:grid-cols-3 gap-4"}>
          <div className="pb-card p-4 space-y-3 h-fit">
            <h2 className="text-[13.5px] font-semibold flex items-center gap-1.5">
              <UserPlus className="size-4" /> Tambah Pengguna
            </h2>
            <input
              type="text"
              value={newUserName}
              onChange={(e) => setNewUserName(e.target.value)}
              placeholder="Nama Lengkap"
              className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[12.5px]"
            />
            <input
              type="email"
              value={newUserEmail}
              onChange={(e) => setNewUserEmail(e.target.value)}
              placeholder="Email"
              className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[12.5px]"
            />
            <input
              type="password"
              value={newUserPw}
              onChange={(e) => setNewUserPw(e.target.value)}
              placeholder="Password (min 6)"
              className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[12.5px]"
            />
            <div className="grid grid-cols-2 gap-2">
              <UiSelect
                value={newUserRole}
                onChange={setNewUserRole}
                className="h-9 text-[12.5px]"
                options={[
                  { value: "client", label: "Klien" },
                  { value: "admin", label: "Admin" },
                ]}
              />
              <input
                type="number"
                value={newUserRate}
                onChange={(e) => setNewUserRate(e.target.value)}
                placeholder="Rp/kWh"
                className="h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-[12.5px] stat-num"
              />
            </div>
            <ActionButton
              action={createUser}
              label="Buat Akun"
              labels={{ idle: "Buat Akun", pending: "Membuat...", success: "Dibuat", error: "Gagal" }}
              size="sm"
            />
          </div>

          <div className="lg:col-span-2 pb-card p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[13.5px] font-semibold">Daftar Pengguna ({userRows.length})</h2>
              <div className="flex items-center gap-1.5">
                <div className="relative">
                  <Search className="size-3.5 absolute left-2.5 top-2.5 text-[var(--muted-foreground)]" />
                  <input
                    type="text"
                    value={userSearch}
                    onChange={(e) => setUserSearch(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") void refreshUsers(); }}
                    placeholder="Cari nama/email..."
                    className="h-8 pl-8 pr-2.5 rounded-lg border border-[var(--border)] bg-[var(--background)] text-[12px]"
                  />
                </div>
                <button
                  onClick={refreshUsers}
                  className="h-8 px-2.5 rounded-lg border border-[var(--border)] text-[12px]"
                >
                  Cari
                </button>
              </div>
            </div>

            {tempPwInfo && (
              <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-[12px]">
                Password sementara untuk <strong>{tempPwInfo.email}</strong>:{" "}
                <code className="font-mono font-semibold">{tempPwInfo.tempPassword}</code>
              </div>
            )}

            <div className="space-y-2">
              {userRows.map((u) => (
                <div
                  key={u.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border)] p-3 text-[12px]"
                >
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-semibold">{u.name}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] bg-[var(--secondary)] uppercase">
                        {u.role}
                      </span>
                      {!u.isActive && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] bg-red-500/15 text-red-500">
                          Nonaktif
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[var(--muted-foreground)]">
                      {u.email} · {u.devices} perangkat · Rp {u.rateRpPerKwh}/kWh
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => impersonate(u.id)}
                      className="inline-flex items-center gap-1 px-2.5 h-7 rounded-lg border border-[var(--border)] hover:bg-[var(--secondary)] text-[11px]"
                    >
                      <UserCheck className="size-3" /> Bantu Klien
                    </button>
                    <button
                      onClick={() => resetUserPw(u.id, u.email)}
                      className="inline-flex items-center gap-1 px-2.5 h-7 rounded-lg border border-[var(--border)] hover:bg-[var(--secondary)] text-[11px]"
                    >
                      <Key className="size-3" /> Reset PW
                    </button>
                    <button
                      onClick={() => toggleUserActive(u.id)}
                      className="px-2.5 h-7 rounded-lg border border-[var(--border)] hover:bg-[var(--secondary)] text-[11px]"
                    >
                      {u.isActive ? "Nonaktifkan" : "Aktifkan"}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB PROFIL */}
      {tab === "profil" && (
        <div className="space-y-4">
          <ProfileUploader
            onSaved={async () => {
              await Promise.all([refreshProfiles(), loadBootstrap()]);
            }}
          />
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {profileRows.map((p) => (
              <div key={p.key} className="pb-card p-4 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[13.5px] font-semibold">{p.model}</div>
                  <span className="px-2 py-0.5 rounded-full text-[10.5px] bg-[var(--secondary)]">{p.vendor}</span>
                </div>
                <p className="text-[11.5px] text-[var(--muted-foreground)]">{p.description}</p>
                <div className="text-[11px] text-[var(--muted-foreground)] pt-2 border-t border-[var(--border)] flex items-center justify-between gap-2">
                  <span>Key: <code className="font-mono">{p.key}</code></span>
                  <div className="flex items-center gap-2">
                    <span>{p.deviceCount} perangkat · {p.baudrate} bps</span>
                    {p.deviceCount === 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!confirm(`Hapus profil "${p.model}"?`)) return;
                          try {
                            await apiPost("/api/admin", { action: "profile-delete", key: p.key });
                            toast.success("Profil dihapus.");
                            await Promise.all([refreshProfiles(), loadBootstrap()]);
                          } catch (err) {
                            toast.error(err instanceof Error ? err.message : "Gagal menghapus profil.");
                          }
                        }}
                        className="text-red-500 hover:underline text-[11px]"
                      >
                        Hapus
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB AUDIT */}
      {tab === "audit" && (
        <div className="pb-card p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-[13.5px] font-semibold">Audit Log Aktivitas</h2>
            <div className="flex items-center gap-1.5">
              <input
                type="text"
                value={auditFilter}
                onChange={(e) => setAuditFilter(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void refreshAudit(); }}
                placeholder="Filter detail / target..."
                className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--background)] text-[12px]"
              />
              <button onClick={refreshAudit} className="h-8 px-3 rounded-lg border border-[var(--border)] text-[12px]">
                Muat
              </button>
            </div>
          </div>
          <div className="space-y-1.5 max-h-[460px] overflow-y-auto pr-1">
            {auditRows.map((a) => (
              <div
                key={a.id}
                className="rounded-lg border border-[var(--border)] px-3 py-2 text-[11.5px] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <span className="font-mono font-semibold text-emerald-500">{a.action}</span>
                  <span className="mx-1.5 text-[var(--muted-foreground)]">·</span>
                  <span>{a.actor}</span>
                  {a.target && <span className="text-[var(--muted-foreground)] ml-1.5">[{a.target}]</span>}
                  {a.detail && <div className="text-[11px] text-[var(--muted-foreground)]">{a.detail}</div>}
                </div>
                <span className="text-[10.5px] text-[var(--muted-foreground)] shrink-0">
                  {fmtDateTime(a.ts)}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB SERVER */}
      {tab === "server" && (
        <div className="pb-card p-5 max-w-lg space-y-4">
          <h2 className="text-[14px] font-semibold">Ambang Alert & Bot Telegram Global</h2>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">SOC Rendah (%)</label>
              <input
                type="number"
                value={lowSocPct}
                onChange={(e) => setLowSocPct(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-[13px] stat-num"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Suhu Tinggi (°C)</label>
              <input
                type="number"
                value={highTempC}
                onChange={(e) => setHighTempC(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-[13px] stat-num"
              />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Overload (W)</label>
              <input
                type="number"
                value={overloadW}
                onChange={(e) => setOverloadW(e.target.value)}
                className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-2.5 text-[13px] stat-num"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">
              Token Bot Telegram Server (kosongkan bila tidak ingin mengubah)
            </label>
            <input
              type="password"
              value={tgBotToken}
              onChange={(e) => setTgBotToken(e.target.value)}
              placeholder="123456:ABC-DEF..."
              className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[13px]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <ActionButton
              action={saveServerSettings}
              label="Simpan Pengaturan Server"
              labels={{ idle: "Simpan Pengaturan", pending: "Menyimpan...", success: "Tersimpan", error: "Gagal" }}
              size="sm"
            />
            <button
              onClick={testAdminTg}
              className="px-3 h-8 rounded-lg border border-[var(--border)] text-[12px] hover:bg-[var(--secondary)]"
            >
              Uji Kirim Telegram
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

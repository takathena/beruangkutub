import { useEffect, useMemo, useState } from 'react';
import {
  Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight, Zap, User, MapPin,
  Search, X, KeyRound, Copy, Check, Eye, EyeOff, RefreshCw, Sliders, ShieldAlert, Image as ImgIcon,
} from 'lucide-react';
import { LiquidTabs } from '@/components/hairline/liquid-tabs';
import { RegionCascadePicker } from '@/components/RegionCascadePicker';
import { UiSelect } from '@/components/UiSelect';
import { EnergyFlow } from '@/components/EnergyFlow';
import { InverterArt, SocRing } from '@/components/DeviceVisuals';
import { apiGet, apiPost, cn, fmtDate, fmtDateTime, fmtW, timeAgo, type DeviceRow, type WritableField } from '@/lib/api';
import { useApp } from '@/lib/store';
import type { ViewportMode } from '@/hooks/useViewportMode';
import { toast } from 'sonner';

type DeviceSettingsRes = {
  values: Record<string, unknown>;
  desired: Record<string, unknown>;
  syncedAt: string | null;
  pending: Array<{ id: string; label: string; value: number; status: string; createdAt: string }>;
  recent: Array<{ id: string; label: string; value: number; status: string; oldShown?: string; resultDetail?: string; createdAt: string }>;
};

export function DevicesPage({ viewport }: { viewport: ViewportMode }) {
  const { devices, profiles, session, selectedDeviceId, setSelectedDeviceId, bumpRefresh, loadBootstrap } = useApp();
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'online' | 'offline'>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState<'live' | 'info' | 'settings' | 'media'>('live');
  const [settingsSub, setSettingsSub] = useState<'common' | 'tou' | 'danger'>('common');

  const [ds, setDs] = useState<DeviceSettingsRes | null>(null);
  const [drafts, setDrafts] = useState<Record<string, string | boolean | number>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmDangerSpec, setConfirmDangerSpec] = useState<{ w: WritableField; val: unknown } | null>(null);

  const [revealed, setRevealed] = useState<string | null>(null);
  const [copyOk, setCopyOk] = useState(false);
  const [tokenBusy, setTokenBusy] = useState(false);

  const [imgDraft, setImgDraft] = useState('');

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return devices.filter((d) => {
      if (statusFilter !== 'all' && d.status !== statusFilter) return false;
      if (!q) return true;
      return d.name.toLowerCase().includes(q) || (d.location ?? '').toLowerCase().includes(q) || (d.owner?.name ?? '').toLowerCase().includes(q);
    });
  }, [devices, query, statusFilter]);

  const openDev: DeviceRow | null = useMemo(() => devices.find((d) => d.id === openId) ?? null, [devices, openId]);
  const profile = useMemo(() => profiles.find((p) => p.key === openDev?.profileKey) ?? null, [profiles, openDev?.profileKey]);

  const loadSettings = (id: string) => {
    apiGet<DeviceSettingsRes>(`/api/device-settings?deviceId=${id}`)
      .then((res) => {
        setDs(res);
        const init: Record<string, string | boolean | number> = {};
        const merged = { ...(res.values ?? {}), ...(res.desired ?? {}) };
        for (const [k, v] of Object.entries(merged)) {
          if (typeof v === 'boolean' || typeof v === 'number' || typeof v === 'string') init[k] = v;
        }
        setDrafts(init);
      })
      .catch(() => setDs(null));
  };

  useEffect(() => {
    if (!openDev) return;
    setRevealed(null);
    setImgDraft(openDev.imageUrl ?? '');
    loadSettings(openDev.id);
  }, [openDev?.id]);

  // Escape menutup modal konfirmasi (paling depan) lalu drawer detail
  const drawerOpen = Boolean(openDev);
  const dangerOpen = Boolean(confirmDangerSpec);
  useEffect(() => {
    if (!drawerOpen && !dangerOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (dangerOpen) setConfirmDangerSpec(null);
      else setOpenId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, dangerOpen]);

  const writableGroups = useMemo(() => {
    const list = profile?.writable ?? [];
    const common: WritableField[] = [];
    const tou: WritableField[] = [];
    const danger: WritableField[] = [];
    for (const w of list) {
      if (w.danger) danger.push(w);
      else if (w.id.startsWith('tou_') || w.label.toLowerCase().includes('slot ')) tou.push(w);
      else common.push(w);
    }
    return { common, tou, danger };
  }, [profile]);

  const sendSetting = async (w: WritableField, val: unknown, confirmDanger = false) => {
    if (!openDev) return;
    setBusyKey(w.id);
    try {
      await apiPost('/api/settings', { deviceId: openDev.id, key: w.id, value: val, confirmDanger });
      toast.success(`Perintah "${w.label}" dikirim ke antrean ESP32`);
      setConfirmDangerSpec(null);
      loadSettings(openDev.id);
    } catch (err: unknown) {
      const e = err as { status?: number; data?: { detail?: string; error?: string } };
      if (e.status === 428) {
        setConfirmDangerSpec({ w, val });
      } else if (e.status === 429) {
        toast.error('Terlalu cepat — jeda 10 detik antar perintah');
      } else if (e.status === 409) {
        toast.error('Masih ada perintah sebelumnya yang belum selesai');
      } else {
        toast.error(e.data?.detail ?? e.data?.error ?? 'Gagal mengirim pengaturan');
      }
    } finally {
      setBusyKey(null);
    }
  };

  const revealToken = async () => {
    if (!openDev) return;
    setTokenBusy(true);
    try {
      const r = await apiPost<{ token: string }>('/api/admin', { action: 'reveal-token', deviceId: openDev.id });
      setRevealed(r.token);
    } catch {
      toast.error('Hanya admin yang dapat melihat token');
    } finally {
      setTokenBusy(false);
    }
  };

  const regenToken = async () => {
    if (!openDev || !window.confirm('Ganti token? Token lama langsung tidak berlaku!')) return;
    setTokenBusy(true);
    try {
      const r = await apiPost<{ token: string }>('/api/admin', { action: 'regenerate-token', deviceId: openDev.id });
      setRevealed(r.token);
      toast.success('Token baru dibuat');
    } catch {
      toast.error('Gagal mengganti token');
    } finally {
      setTokenBusy(false);
    }
  };

  const applyLocation = async (loc: { label: string; lat: number; lon: number }) => {
    if (!openDev) return;
    try {
      await apiPost('/api/device-location', { deviceId: openDev.id, label: loc.label, lat: loc.lat, lon: loc.lon });
      toast.success('Lokasi & cuaca BMKG diperbarui');
      await loadBootstrap();
      bumpRefresh();
    } catch {
      toast.error('Gagal memperbarui lokasi');
    }
  };

  const saveImage = async () => {
    if (!openDev) return;
    try {
      await apiPost('/api/device-image', { deviceId: openDev.id, imageUrl: imgDraft.trim() });
      toast.success('Foto perangkat diperbarui');
      await loadBootstrap();
      bumpRefresh();
    } catch {
      toast.error('URL foto tidak valid');
    }
  };

  const onlineCount = devices.filter((d) => d.status === 'online').length;
  const gridCols = viewport === 'mobile' ? 'grid-cols-1 gap-3' : viewport === 'tablet' ? 'grid-cols-2 gap-3.5' : 'grid-cols-2 xl:grid-cols-3 gap-4';

  const renderSettingRow = (w: WritableField) => {
    const val = drafts[w.id];
    const reported = ds?.values?.[w.id];
    const isPending = ds?.desired && w.id in ds.desired;
    return (
      <div key={w.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 flex-1 pr-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold">
            <span>{w.label}</span>
            {w.danger && <span className="rounded bg-destructive/15 px-1.5 py-0.5 text-[9px] font-bold text-destructive uppercase">Berisiko</span>}
            {isPending && <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-400">Menunggu read-back</span>}
          </div>
          {w.hint && <p className="mt-0.5 text-[11px] text-muted-foreground leading-snug">{w.hint}</p>}
          <div className="mt-0.5 text-[10px] text-muted-foreground">
            Nilai inverter: <span className="font-mono text-foreground">{reported !== undefined ? String(reported) : '–'}</span> · Reg {w.reg}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {w.options && w.options.length > 0 ? (
            <UiSelect
              value={String(val ?? reported ?? w.options[0])}
              onChange={(v) => setDrafts((p) => ({ ...p, [w.id]: v }))}
              className="!w-36 h-8 text-xs"
              options={w.options.map((opt) => ({ value: opt, label: opt }))}
            />
          ) : w.choices && w.choices.length > 0 ? (
            <UiSelect
              value={String(val ?? reported ?? w.choices[0].value)}
              onChange={(v) => setDrafts((p) => ({ ...p, [w.id]: Number(v) }))}
              className="!w-40 h-8 text-xs"
              options={w.choices.map((ch) => ({ value: String(ch.value), label: ch.label }))}
            />
          ) : w.type === 'bool' ? (
            <input
              type="checkbox"
              checked={Boolean(val ?? reported)}
              onChange={(e) => setDrafts((p) => ({ ...p, [w.id]: e.target.checked }))}
              className="h-4 w-4 accent-primary"
            />
          ) : (
            <input
              type="number"
              min={w.min}
              max={w.max}
              step={w.scale ?? 'any'}
              value={String(val ?? reported ?? '')}
              onChange={(e) => setDrafts((p) => ({ ...p, [w.id]: e.target.value }))}
              className="h-8 w-24 rounded-lg border border-input bg-background px-2 text-xs font-mono"
            />
          )}
          <button
            type="button"
            disabled={busyKey === w.id}
            onClick={() => void sendSetting(w, drafts[w.id] ?? reported)}
            className="h-8 rounded-lg border border-border bg-card px-2.5 text-xs font-semibold hover:bg-accent disabled:opacity-50"
          >
            {busyKey === w.id ? '…' : 'Terapkan'}
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4 fade-up">
      {/* Search + status filter bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Cari perangkat, lokasi, atau pemilik..."
            className="h-9 w-full rounded-full border border-input bg-card pl-9 pr-4 text-sm outline-none focus:ring-2 focus:ring-primary/40"
          />
        </div>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span><strong className="text-foreground">{onlineCount}</strong> online · {devices.length - onlineCount} offline</span>
          <UiSelect
            value={statusFilter}
            onChange={(v) => setStatusFilter(v as 'all' | 'online' | 'offline')}
            className="!w-40 h-9 rounded-full bg-card text-xs font-medium"
            options={[
              { value: 'all', label: 'Semua perangkat' },
              { value: 'online', label: 'Online saja' },
              { value: 'offline', label: 'Offline saja' },
            ]}
          />
        </div>
      </div>

      {/* Grid kartu perangkat — DIRAPIKAN hanya 4 data utama (PV, PLN, Beban, Baterai) */}
      <div className={`grid ${gridCols}`}>
        {visible.map((d) => {
          const isOnline = d.status === 'online';
          const prof = profiles.find((p) => p.key === d.profileKey);
          const lv = d.latest;
          const bat = d.deviceType === 'battery' ? d.battery : null;
          return (
            <button
              key={d.id}
              type="button"
              onClick={() => { setSelectedDeviceId(d.id); setOpenId(d.id); setDrawerTab('live'); }}
              className="group text-left h-full w-full"
            >
              <div className={cn('pb-card flex h-full overflow-hidden p-0', d.access?.status !== 'active' && 'opacity-85')}>
                <div className="relative w-28 sm:w-32 shrink-0 overflow-hidden bg-primary/80">
                  {d.imageUrl ? (
                    <img src={d.imageUrl} alt="" className="absolute inset-0 h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full items-center justify-center p-3">
                      <div className={cn('w-24', !isOnline && 'opacity-60 saturate-50')}>
                        <InverterArt soc={lv?.soc ?? bat?.avgSoc ?? 0} online={isOnline} />
                      </div>
                    </div>
                  )}
                  <span className={cn('absolute left-2.5 top-2.5 h-2.5 w-2.5 rounded-full', isOnline ? 'bg-emerald-400' : 'bg-zinc-400')} />
                </div>

                <div className="flex min-w-0 flex-1 flex-col justify-between p-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="stat-num truncate text-base font-semibold">{d.name}</div>
                      {d.access?.status !== 'active' && (
                        <span className="shrink-0 rounded-full bg-destructive/15 px-2 py-0.5 text-[9px] font-bold text-destructive uppercase">
                          {d.access?.status === 'disabled' ? 'Nonaktif' : 'Expired'}
                        </span>
                      )}
                    </div>
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Zap className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{prof ? `${prof.vendor} ${prof.model}` : d.profileKey}</span>
                    </p>
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <User className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{d.owner?.name ?? 'Tanpa pemilik'}</span>
                    </p>
                    <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
                      <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span className="line-clamp-1">{d.location ?? 'Lokasi belum diatur'}</span>
                    </p>
                  </div>

                  {/* RINGKAS: gateway baterai → SOC/Modul/Daya/Tegangan; inverter → PV, PLN, Beban, Baterai */}
                  <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 border-t border-border/60 pt-2.5 text-xs stat-num text-muted-foreground">
                    {bat ? (
                      <>
                        <span className="inline-flex items-center gap-1.5" title="State of Charge rata-rata">
                          <BatteryCharging className="h-3.5 w-3.5" style={{ color: 'var(--grid)' }} /> {bat.avgSoc.toFixed(0)}%
                        </span>
                        <span className="inline-flex items-center gap-1.5" title="Modul online">
                          <BatteryMedium className="h-3.5 w-3.5" style={{ color: 'var(--grid)' }} /> {bat.onlineCount}/{bat.moduleCount} modul
                        </span>
                        <span className="inline-flex items-center gap-1.5" title="Total daya pack">
                          <Zap className="h-3.5 w-3.5 text-energy" /> {fmtW(bat.powerW)} W
                        </span>
                        <span className="inline-flex items-center gap-1.5" title="Tegangan pack rata-rata">
                          <ArrowLeftRight className="h-3.5 w-3.5 text-solar" /> {bat.avgV.toFixed(1)} V
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="inline-flex items-center gap-1.5" title="PV">
                          <Sun className="h-3.5 w-3.5 text-solar" /> {lv ? `${fmtW(lv.pvW)} W` : '–'}
                        </span>
                        <span className="inline-flex items-center gap-1.5" title="PLN">
                          <ArrowLeftRight className="h-3.5 w-3.5 text-energy" /> {lv ? `${fmtW(lv.gridW)} W` : '–'}
                        </span>
                        <span className="inline-flex items-center gap-1.5" title="Beban">
                          <Home className="h-3.5 w-3.5 text-battery" /> {lv ? `${fmtW(lv.loadW)} W` : '–'}
                        </span>
                        <span className="inline-flex items-center gap-1.5" title="Baterai">
                          {lv && lv.battW < 0 ? <BatteryCharging className="h-3.5 w-3.5" style={{ color: 'var(--grid)' }} /> : <BatteryMedium className="h-3.5 w-3.5" style={{ color: 'var(--grid)' }} />}
                          {lv ? `${fmtW(Math.abs(lv.battW))} W` : '–'}
                        </span>
                      </>
                    )}
                  </div>
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Drawer Detail Perangkat — ditata rapi dalam Section / Tab */}
      {openDev && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <button type="button" aria-label="Tutup" className="absolute inset-0 bg-black/55 backdrop-blur-[1px]" onClick={() => setOpenId(null)} />
          <div className={cn('relative z-10 flex h-full flex-col border-l border-border bg-card shadow-2xl', viewport === 'mobile' ? 'w-full' : 'w-full max-w-[540px]')}>
            {/* Header Drawer */}
            <div className="flex items-start justify-between gap-3 border-b border-border/60 p-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h2 className="truncate text-base font-bold">{openDev.name}</h2>
                  <span className={cn('rounded-full px-2 py-0.5 text-[10px] font-semibold', openDev.status === 'online' ? 'bg-emerald-500/15 text-emerald-400' : 'bg-muted text-muted-foreground')}>
                    {openDev.status === 'online' ? 'Online' : 'Offline'}
                  </span>
                </div>
                <div className="mt-0.5 truncate text-xs text-muted-foreground">
                  {profile ? `${profile.vendor} ${profile.model}` : openDev.profileKey} {openDev.serial ? `· ${openDev.serial}` : ''}
                </div>
              </div>
              <button type="button" onClick={() => setOpenId(null)} className="grid h-8 w-8 place-items-center rounded-full hover:bg-accent">
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Section Tabs via Hairline UI LiquidTabs */}
            <div className="border-b border-border/60 px-4 py-2.5 overflow-x-auto">
              <LiquidTabs
                label="Tab Detail Perangkat"
                value={drawerTab}
                onValueChange={(v) => setDrawerTab(v as typeof drawerTab)}
                tabs={[
                  { value: 'live', label: 'Live & Aliran' },
                  { value: 'info', label: 'Info & Token' },
                  { value: 'settings', label: 'Atur Inverter' },
                  { value: 'media', label: 'Lokasi & Foto' },
                ]}
              />
            </div>

            {/* Content Drawer per Section */}
            <div className="flex-1 overflow-y-auto p-4 space-y-4">
              {drawerTab === 'live' && (
                <>
                  {openDev.latest ? (
                    <>
                      <div className="rounded-xl border border-border/60 bg-muted/20 p-2">
                        <EnergyFlow
                          online={openDev.status === 'online'}
                          pvW={openDev.latest.pvW} pv1W={openDev.latest.pv1W ?? null} pv2W={openDev.latest.pv2W ?? null}
                          loadW={openDev.latest.loadW}
                          battW={openDev.latest.battW} soc={openDev.latest.soc}
                          gridW={Math.max(0, openDev.latest.gridW)}
                        />
                      </div>
                      <div className="grid grid-cols-3 gap-2">
                        <div className="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                          <div className="text-[10px] text-muted-foreground">PV</div>
                          <div className="stat-num text-sm font-bold">{fmtW(openDev.latest.pvW)} W</div>
                        </div>
                        <div className="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                          <div className="text-[10px] text-muted-foreground">Beban</div>
                          <div className="stat-num text-sm font-bold">{fmtW(openDev.latest.loadW)} W</div>
                        </div>
                        <div className="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                          <div className="text-[10px] text-muted-foreground">PLN</div>
                          <div className="stat-num text-sm font-bold">{fmtW(openDev.latest.gridW)} W</div>
                        </div>
                        <div className="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                          <div className="text-[10px] text-muted-foreground">Baterai</div>
                          <div className="stat-num text-sm font-bold">{fmtW(openDev.latest.battW)} W</div>
                        </div>
                        <div className="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                          <div className="text-[10px] text-muted-foreground">Suhu Inv</div>
                          <div className="stat-num text-sm font-bold">{openDev.latest.tempC.toFixed(1)}°C</div>
                        </div>
                        <div className="rounded-xl border border-border/60 bg-muted/20 p-2.5">
                          <div className="text-[10px] text-muted-foreground">Suhu Ruang</div>
                          <div className="stat-num text-sm font-bold">{openDev.latest.roomTempC != null ? `${openDev.latest.roomTempC.toFixed(1)}°C` : '–'}</div>
                        </div>
                      </div>
                      <div className="flex items-center gap-4 rounded-xl border border-border/60 p-3">
                        <SocRing soc={openDev.latest.soc} size={72} />
                        <div className="text-xs space-y-1">
                          <div className="font-semibold">Status Baterai: {openDev.latest.battW < -1 ? 'Mengisi' : openDev.latest.battW > 1 ? 'Menguras' : 'Standby'}</div>
                          <div className="text-muted-foreground">Diperbarui {timeAgo(openDev.latest.ts)}</div>
                        </div>
                      </div>
                    </>
                  ) : (
                    <div className="rounded-xl border border-dashed border-border p-8 text-center text-xs text-muted-foreground">
                      {openDev.deviceType === 'battery'
                        ? 'Gateway baterai tidak mengirim telemetri inverter — detail modul live tersedia di halaman Baterai.'
                        : 'Belum ada data telemetri masuk dari ESP32.'}
                    </div>
                  )}
                </>
              )}

              {drawerTab === 'info' && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-border divide-y divide-border/60 text-xs">
                    <div className="flex justify-between p-3"><span className="text-muted-foreground">Pemilik</span><span className="font-semibold">{openDev.owner?.name ?? '–'}</span></div>
                    <div className="flex justify-between p-3"><span className="text-muted-foreground">Lokasi</span><span className="font-semibold text-right">{openDev.location ?? '–'}</span></div>
                    <div className="flex justify-between p-3"><span className="text-muted-foreground">Terakhir terlihat</span><span className="font-semibold">{openDev.lastSeenAt ? `${fmtDateTime(openDev.lastSeenAt)} WIB` : '–'}</span></div>
                    <div className="flex justify-between p-3">
                      <span className="text-muted-foreground">Status Masa Aktif</span>
                      <span className={cn('font-semibold', openDev.access?.status === 'active' ? 'text-emerald-400' : 'text-destructive')}>
                        {openDev.access?.status === 'disabled'
                          ? 'Dinonaktifkan'
                          : openDev.access?.expiresAt
                            ? `${openDev.access.status === 'active' ? 'Aktif' : 'Expired'} · s/d ${fmtDate(openDev.access.expiresAt)} (${openDev.access.daysLeft ?? 0} hari)`
                            : 'Aktif · Tanpa batas'}
                      </span>
                    </div>
                  </div>

                  {session?.role === 'admin' && (
                    <div className="rounded-xl border border-border p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold flex items-center gap-1.5"><KeyRound className="h-3.5 w-3.5" /> Token Perangkat</span>
                        <div className="flex items-center gap-1">
                          {revealed ? (
                            <>
                              <button
                                type="button"
                                onClick={() => { void navigator.clipboard.writeText(revealed); setCopyOk(true); setTimeout(() => setCopyOk(false), 1500); }}
                                className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2 text-[11px]"
                              >
                                {copyOk ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />} Salin
                              </button>
                              <button type="button" onClick={() => setRevealed(null)} className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2 text-[11px]">
                                <EyeOff className="h-3 w-3" /> Tutup
                              </button>
                            </>
                          ) : (
                            <button type="button" disabled={tokenBusy} onClick={() => void revealToken()} className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2 text-[11px]">
                              <Eye className="h-3 w-3" /> Lihat
                            </button>
                          )}
                          <button type="button" disabled={tokenBusy} onClick={() => void regenToken()} className="inline-flex h-7 items-center gap-1 rounded-lg border border-border px-2 text-[11px]">
                            <RefreshCw className="h-3 w-3" /> Baru
                          </button>
                        </div>
                      </div>
                      <code className="block rounded-lg bg-muted px-2.5 py-2 font-mono text-[11px] break-all select-all">
                        {revealed ?? openDev.tokenMask}
                      </code>
                    </div>
                  )}
                </div>
              )}

              {drawerTab === 'settings' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-1.5">
                    {[
                      { k: 'common', label: `Utama (${writableGroups.common.length})` },
                      { k: 'tou', label: `Jadwal TOU (${writableGroups.tou.length})` },
                      { k: 'danger', label: `Lanjutan / Berisiko (${writableGroups.danger.length})` },
                    ].map((s) => (
                      <button
                        key={s.k}
                        type="button"
                        onClick={() => setSettingsSub(s.k as typeof settingsSub)}
                        className={cn(
                          'rounded-full border px-3 py-1 text-xs font-medium transition',
                          settingsSub === s.k ? 'border-primary bg-primary text-primary-foreground' : 'border-border hover:bg-accent',
                        )}
                      >
                        {s.label}
                      </button>
                    ))}
                  </div>

                  {!ds?.syncedAt && (
                    <div className="rounded-xl border border-dashed border-border p-3 text-xs text-muted-foreground flex items-start gap-2">
                      <Sliders className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>Menunggu sinkronisasi nilai register dari ESP32. Tidak ada perubahan yang dikirim sampai Anda klik Terapkan.</span>
                    </div>
                  )}

                  <div className="rounded-xl border border-border px-3 divide-y divide-border/60">
                    {(settingsSub === 'common' ? writableGroups.common : settingsSub === 'tou' ? writableGroups.tou : writableGroups.danger).map(renderSettingRow)}
                    {(settingsSub === 'common' ? writableGroups.common : settingsSub === 'tou' ? writableGroups.tou : writableGroups.danger).length === 0 && (
                      <div className="py-6 text-center text-xs text-muted-foreground">Tidak ada pengaturan di kategori ini.</div>
                    )}
                  </div>

                  {ds && ds.recent.length > 0 && (
                    <div className="rounded-xl border border-border/70 p-3 space-y-1.5">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">Riwayat Perintah Terakhir</div>
                      {ds.recent.slice(0, 5).map((cmd) => (
                        <div key={cmd.id} className="flex items-center justify-between text-[11px] py-1 border-b border-border/40 last:border-0">
                          <span className="truncate pr-2">{cmd.label} → <strong>{cmd.value}</strong></span>
                          <span className={cn('shrink-0 font-medium', cmd.status === 'ack_ok' ? 'text-emerald-400' : 'text-destructive')}>
                            {cmd.resultDetail || cmd.status}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {drawerTab === 'media' && (
                <div className="space-y-4">
                  <div className="rounded-xl border border-border p-3.5 space-y-2.5">
                    <div className="text-xs font-semibold flex items-center gap-1.5"><MapPin className="h-3.5 w-3.5" /> Lokasi Perangkat (Cuaca BMKG)</div>
                    <RegionCascadePicker
                      initialLabel={openDev.location}
                      onSelect={(sel) => {
                        if (sel.lat != null && sel.lon != null) {
                          void applyLocation({ label: sel.label, lat: sel.lat, lon: sel.lon });
                        }
                      }}
                    />
                  </div>

                  <div className="rounded-xl border border-border p-3.5 space-y-2.5">
                    <div className="text-xs font-semibold flex items-center gap-1.5"><ImgIcon className="h-3.5 w-3.5" /> Foto Inverter</div>
                    <div className="flex gap-2">
                      <input
                        value={imgDraft}
                        onChange={(e) => setImgDraft(e.target.value)}
                        placeholder="https://... (kosongkan untuk ilustrasi bawaan)"
                        className="h-9 flex-1 rounded-lg border border-input bg-background px-3 text-xs"
                      />
                      <button type="button" onClick={() => void saveImage()} className="h-9 rounded-lg border border-border bg-card px-3 text-xs font-semibold hover:bg-accent">
                        Simpan
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Modal konfirmasi register berisiko (HTTP 428) */}
      {confirmDangerSpec && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60">
          <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 space-y-3 shadow-2xl">
            <div className="flex items-center gap-2 text-destructive font-bold text-sm">
              <ShieldAlert className="h-5 w-5" /> Konfirmasi Pengaturan Berisiko
            </div>
            <p className="text-xs text-muted-foreground leading-relaxed">
              Mengubah <strong>{confirmDangerSpec.w.label}</strong> memengaruhi batas kelistrikan/baterai inverter. Pastikan nilai sudah benar sebelum dikirim.
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setConfirmDangerSpec(null)} className="h-9 rounded-lg border border-border px-3 text-xs font-medium">Batal</button>
              <button type="button" onClick={() => void sendSetting(confirmDangerSpec.w, confirmDangerSpec.val, true)} className="h-9 rounded-lg bg-destructive px-3 text-xs font-semibold text-white">
                Ya, Kirim Perintah
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

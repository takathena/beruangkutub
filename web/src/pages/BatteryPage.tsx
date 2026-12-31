import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  BatteryCharging, RefreshCw, AlertTriangle, CheckCircle2, Edit3, Repeat,
  Download, Send, Activity, Thermometer, ShieldAlert, HeartPulse, BookOpen,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  apiGet, apiPatch, apiPost, cn, fmtClock, fmtDateTime, timeAgo,
  type BatteryAlarmEvent, type BatteryAlarmDoc, type BatteryHealthData,
  type BatteryModuleRow, type BatteryRegisterGuide,
} from '@/lib/api';
import { useApp } from '@/lib/store';
import { ActionButton } from '@/components/hairline/action-button';
import { ActivityRings } from '@/components/hairline/activity-rings';
import { ButtonGroup } from '@/components/hairline/button-group';
import { LiquidTabs } from '@/components/hairline/liquid-tabs';
import { NumberRoll } from '@/components/hairline/number-roll';
import { TextMorph } from '@/components/hairline/text-morph';

interface GatewayDashboardRes {
  gateway: {
    id: string;
    name: string;
    profileKey: string;
    expectedModules: number;
    lastFound: number[];
    scanStable: boolean;
    calibrated: boolean;
    currentSign: number;
    signSamples: number;
    lastSeenAt: string | null;
    parent: { id: string; name: string; status: string } | null;
  };
  summary: {
    moduleCount: number;
    onlineCount: number;
    packV: number;
    totalCurrentA: number;
    totalPowerW: number;
    avgSoc: number;
    avgSoh: number;
  };
  modules: BatteryModuleRow[];
  daily: Array<{ day: string; dischargeKwh: number; chargeKwhEst: number; socMin: number; socMax: number }>;
}

interface ModuleReportRow {
  moduleId: string;
  addr: number;
  label: string;
  socMin: number;
  socMax: number;
  cycles: number;
  dischargeKwh: number;
  chargeKwhEst: number;
  alarmCount: number;
  daysActive: number;
}

const STATUS_STYLE: Record<BatteryModuleRow['healthStatus'], string> = {
  normal: 'border-emerald-500/35 bg-emerald-500/5',
  warning: 'border-amber-500/45 bg-amber-500/10',
  critical: 'border-rose-500/50 bg-rose-500/10',
  offline: 'border-border/60 bg-muted/30 opacity-75',
};

const GRADE_STYLE: Record<string, string> = {
  baik: 'border-emerald-500/50 text-emerald-400 bg-emerald-500/10',
  perlu_perhatian: 'border-amber-500/50 text-amber-400 bg-amber-500/10',
  kritis: 'border-rose-500/50 text-rose-400 bg-rose-500/10',
};

const PROTOCOL_LABEL: Record<string, string> = {
  mode: 'Mode',
  fc: 'Function Code',
  serial: 'Serial',
  bus: 'Bus',
  slaves: 'Alamat Slave',
  pollRate: 'Rate Polling',
};

function statusRegAddr(status: number): string {
  return '0x' + (0x0668 + (status - 1) * 0x10).toString(16).toUpperCase().padStart(4, '0');
}

// Pembagian sel menjadi N kelompok kira-kira sama besar (suhu sensor mengawasi sekelompok sel).
// Contoh: 15 sel, 4 sensor -> [0-3], [4-7], [8-10], [11-14] (indeks inklusif).
function tempGroups(nCells: number, nTemps: number): Array<[number, number]> {
  if (nCells <= 0 || nTemps <= 0) return [];
  const out: Array<[number, number]> = [];
  let start = 0;
  for (let i = 0; i < nTemps; i++) {
    const end = Math.round(((i + 1) * nCells) / nTemps);
    out.push([start, Math.max(start, end - 1)]);
    start = end;
  }
  return out;
}

// Peta indeks sensor suhu untuk tiap sel (estimasi per-sel dari sensor zona).
function cellTempMap(nCells: number, nTemps: number): number[] {
  const map: number[] = [];
  tempGroups(nCells, nTemps).forEach(([from, to], sensorIdx) => {
    for (let c = from; c <= to; c++) map[c] = sensorIdx;
  });
  return map;
}

// Warna teks berdasarkan suhu sel: normal <38°C, hangat 38-45°C, panas >45°C.
function tempTextClass(t: number | undefined): string {
  if (t === undefined || Number.isNaN(t)) return 'text-muted-foreground';
  if (t >= 45) return 'text-rose-400';
  if (t >= 38) return 'text-amber-400';
  return 'text-sky-400';
}

export function BatteryPage() {
  const {
    session,
    batteryGateways: gateways,
    selectedBatteryGwId: selectedGwId,
    loadBatteryGateways,
  } = useApp();
  const isAdmin = session?.role === 'admin';

  const [dash, setDash] = useState<GatewayDashboardRes | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'modules' | 'energy' | 'alarms' | 'guide'>('modules');
  const [selectedModuleId, setSelectedModuleId] = useState<string | null>(null);

  // History state
  const [histMetric, setHistMetric] = useState<string>('soc');
  const [histRange, setHistRange] = useState<string>('24h');
  const [histPoints, setHistPoints] = useState<Array<{ ts: string; v: number }>>([]);
  const [histReplacements, setHistReplacements] = useState<Array<{ ts: string; reason: string | null }>>([]);

  // Health state
  const [healthData, setHealthData] = useState<BatteryHealthData | null>(null);

  // Edit / Replace module modal state
  const [editMod, setEditMod] = useState<{ id: string; label: string; capacityAh: string } | null>(null);
  const [replaceMod, setReplaceMod] = useState<{ id: string; label: string; reason: string; serial: string } | null>(null);

  // Tutup modal dengan tombol Escape
  const anyModalOpen = Boolean(editMod) || Boolean(replaceMod);
  useEffect(() => {
    if (!anyModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setEditMod(null);
        setReplaceMod(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anyModalOpen]);

  // Alarms state
  const [alarms, setAlarms] = useState<BatteryAlarmEvent[]>([]);
  const [alarmStatus, setAlarmStatus] = useState<'all' | 'active' | 'cleared'>('all');
  const [alarmModuleFilter, setAlarmModuleFilter] = useState<string>('');

  // Panduan register (dimuat malas saat tab dibuka)
  const [guide, setGuide] = useState<BatteryRegisterGuide | null>(null);
  useEffect(() => {
    if (tab !== 'guide' || guide) return;
    apiGet<BatteryRegisterGuide>('/api/battery/register-guide')
      .then(setGuide)
      .catch(() => {
        // biarkan kosong; tab tetap tampil tanpa data
      });
  }, [tab, guide]);

  // Monthly report state
  const [reportMonth, setReportMonth] = useState<string>(() => new Date().toISOString().slice(0, 7));
  const [reportMods, setReportMods] = useState<ModuleReportRow[]>([]);

  const loadDashboard = useCallback(async (gwId: string) => {
    if (!gwId) return;
    try {
      const res = await apiGet<GatewayDashboardRes>(`/api/battery/dashboard?deviceId=${encodeURIComponent(gwId)}`);
      setDash(res);
    } catch {
      // ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    void loadBatteryGateways().finally(() => setLoading(false));
  }, [loadBatteryGateways]);

  // Gateway diganti dari navbar -> reset modul yang terpilih
  useEffect(() => {
    setSelectedModuleId(null);
  }, [selectedGwId]);

  useEffect(() => {
    if (!selectedGwId) return;
    void loadDashboard(selectedGwId);
    const iv = window.setInterval(() => void loadDashboard(selectedGwId), 5000);
    return () => window.clearInterval(iv);
  }, [selectedGwId, loadDashboard]);

  const selectedModule = useMemo(
    () => dash?.modules.find((m) => m.id === selectedModuleId) ?? null,
    [dash, selectedModuleId],
  );

  // Waktu data ingest terakhir diterima (max lastSeen antar modul, fallback ke gateway)
  const latestTs = useMemo(() => {
    const times = (dash?.modules ?? [])
      .map((m) => m.lastSeenAt)
      .filter((t): t is string => !!t)
      .sort();
    return times.length > 0 ? times[times.length - 1] : dash?.gateway?.lastSeenAt ?? null;
  }, [dash]);

  // Ring 7 hari (tab Energi): discharge harian dibanding rata-rata seminggu.
  const ringDays = useMemo(() => {
    return (dash?.daily ?? []).slice(-7).map((d) => {
      const dt = new Date(d.day + 'T12:00:00');
      return {
        key: d.day,
        label: new Intl.DateTimeFormat('id-ID', { weekday: 'narrow' }).format(dt),
        title: new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }).format(dt),
        values: [d.dischargeKwh],
      };
    });
  }, [dash?.daily]);

  const ringGoals = useMemo(() => {
    const week = dash?.daily ?? [];
    const avg = week.length > 0 ? week.reduce((s, d) => s + d.dischargeKwh, 0) / week.length : 0;
    return [
      {
        id: 'discharge',
        label: 'Discharge vs rata-rata',
        goal: Math.max(0.1, Math.round(avg * 10) / 10),
        format: { minimumFractionDigits: 1, maximumFractionDigits: 1 },
      },
    ];
  }, [dash?.daily]);

  useEffect(() => {
    if (!selectedModuleId) return;
    apiGet<{ points: Array<{ ts: string; v: number }>; replacements: Array<{ ts: string; reason: string | null }> }>(
      `/api/battery/modules/${selectedModuleId}/history?metric=${histMetric}&range=${histRange}`,
    )
      .then((r) => {
        setHistPoints(r.points ?? []);
        setHistReplacements(r.replacements ?? []);
      })
      .catch(() => {});
  }, [selectedModuleId, histMetric, histRange]);

  useEffect(() => {
    if (!selectedModuleId) {
      setHealthData(null);
      return;
    }
    apiGet<BatteryHealthData>(`/api/battery/modules/${selectedModuleId}/health`)
      .then(setHealthData)
      .catch(() => setHealthData(null));
  }, [selectedModuleId]);

  useEffect(() => {
    if (tab !== 'alarms' || !selectedGwId) return;
    const params = new URLSearchParams({ deviceId: selectedGwId });
    if (alarmStatus !== 'all') params.set('status', alarmStatus);
    if (alarmModuleFilter) params.set('moduleId', alarmModuleFilter);
    apiGet<{ alarms: BatteryAlarmEvent[] }>(`/api/battery/alarms?${params.toString()}`)
      .then((r) => setAlarms(r.alarms ?? []))
      .catch(() => {});
  }, [tab, selectedGwId, alarmStatus, alarmModuleFilter]);

  useEffect(() => {
    if (tab !== 'energy' || !selectedGwId) return;
    apiGet<{ modules: ModuleReportRow[] }>(
      `/api/battery/reports?deviceId=${encodeURIComponent(selectedGwId)}&month=${encodeURIComponent(reportMonth)}`,
    )
      .then((r) => setReportMods(r.modules ?? []))
      .catch(() => {});
  }, [tab, selectedGwId, reportMonth]);

  const handleRecalibrate = async () => {
    if (!selectedGwId) return;
    try {
      await apiPost(`/api/battery/gateways/${selectedGwId}/recalibrate`);
      toast.success('Kalibrasi arus direset. Menunggu sampel baru.');
      void loadDashboard(selectedGwId);
    } catch (e) {
      toast.error('Gagal mereset kalibrasi');
      throw e;
    }
  };

  const handleSaveEdit = async () => {
    if (!editMod) return;
    try {
      await apiPatch(`/api/battery/modules/${editMod.id}`, {
        label: editMod.label,
        capacityAh: Number(editMod.capacityAh) || 100,
      });
      toast.success('Label & kapasitas modul diperbarui');
      setEditMod(null);
      void loadDashboard(selectedGwId);
    } catch (e) {
      toast.error('Gagal memperbarui modul');
      throw e;
    }
  };

  const handleReplace = async () => {
    if (!replaceMod) return;
    try {
      await apiPost(`/api/battery/modules/${replaceMod.id}/replace`, {
        reason: replaceMod.reason || 'diganti',
        serial: replaceMod.serial || undefined,
      });
      toast.success('Penggantian modul dicatat. Riwayat baru dimulai.');
      setReplaceMod(null);
      setSelectedModuleId(null);
      void loadDashboard(selectedGwId);
    } catch (e) {
      toast.error('Gagal mencatat penggantian modul');
      throw e;
    }
  };

  const handleSendReport = async () => {
    if (!selectedGwId) return;
    try {
      await apiPost('/api/battery/report/send', { deviceId: selectedGwId, month: reportMonth });
      toast.success('Laporan bulanan dikirim ke Telegram');
    } catch (e) {
      toast.error('Gagal mengirim laporan');
      throw e;
    }
  };

  if (loading) {
    return <div className="p-6 text-sm text-muted-foreground">Memuat data baterai...</div>;
  }

  if (gateways.length === 0) {
    return (
      <div className="rounded-2xl border border-border/70 bg-card/60 p-8 text-center">
        <BatteryCharging className="mx-auto h-10 w-10 text-muted-foreground/60" />
        <h2 className="mt-3 text-base font-semibold">Belum Ada Gateway Baterai</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          Tambahkan gateway baterai ZTE ZXESM R311 melalui menu Admin untuk mulai memantau modul baterai.
        </p>
      </div>
    );
  }

  const gw = dash?.gateway;
  const sum = dash?.summary;
  const staleOver60s = gw?.lastSeenAt ? (Date.now() - new Date(gw.lastSeenAt).getTime()) > 60_000 : true;

  // Waktu data ingest terakhir diterima (max lastSeen antar modul, fallback ke gateway)
  const latestFreshSecs = latestTs ? (Date.now() - new Date(latestTs).getTime()) / 1000 : Infinity;

  return (
    <div className="space-y-4">
      {/* Header + Gateway Picker */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[18px] font-semibold tracking-tight">Monitoring Baterai</h1>
          {gw && (
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{gw.name}</span>
              <span>•</span>
              <span>
                Modul: {sum?.onlineCount ?? 0}/{gw.expectedModules || sum?.moduleCount || 0} online
              </span>
              {gw.parent && (
                <>
                  <span>•</span>
                  <span>Induk: {gw.parent.name}</span>
                </>
              )}
              {staleOver60s && gw.lastSeenAt && (
                <span className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-400">
                  Terakhir terlihat: {timeAgo(gw.lastSeenAt)}
                </span>
              )}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isAdmin && gw && (
            <ActionButton
              size="md"
              variant="outline"
              icon={<RefreshCw className="h-3.5 w-3.5" />}
              labels={{ idle: 'Kalibrasi Ulang Arus', pending: 'Mengkalibrasi…', success: 'Terkalibrasi', error: 'Gagal' }}
              action={handleRecalibrate}
            />
          )}
          <span
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border bg-card px-3 text-xs font-semibold"
            title={latestTs ? `Data terakhir diterima pukul ${fmtDateTime(latestTs)} WIB` : 'Belum ada data yang diterima'}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                latestFreshSecs <= 120 ? 'bg-emerald-400' : latestTs ? 'bg-amber-400' : 'bg-muted-foreground/60'
              }`}
            />
            Data Terbaru
            <span className="stat-num text-muted-foreground">
              <TextMorph>{latestTs ? fmtClock(latestTs) : '—'}</TextMorph>
            </span>
          </span>
        </div>
      </div>

      {/* Summary KPIs */}
      {sum && gw && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-2xl border border-border/70 bg-card/70 p-3.5">
            <div className="text-[11px] text-muted-foreground">Tegangan Pack</div>
            <div className="mt-1 text-lg font-bold">
              <NumberRoll value={sum.packV} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} suffix=" V" from={0} duration={700} />
            </div>
          </div>
          <div className="rounded-2xl border border-border/70 bg-card/70 p-3.5">
            <div className="text-[11px] text-muted-foreground">
              Arus Total {!gw.calibrated && <span className="text-amber-400">(belum dikalibrasi)</span>}
            </div>
            <div className="mt-1 text-lg font-bold">
              <NumberRoll value={sum.totalCurrentA} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} suffix=" A" from={0} duration={700} />
            </div>
          </div>
          <div className="rounded-2xl border border-border/70 bg-card/70 p-3.5">
            <div className="text-[11px] text-muted-foreground">Daya Pack</div>
            <div className="mt-1 text-lg font-bold">
              <NumberRoll value={Math.round(sum.totalPowerW)} suffix=" W" from={0} duration={700} />
            </div>
          </div>
          <div className="rounded-2xl border border-border/70 bg-card/70 p-3.5">
            <div className="text-[11px] text-muted-foreground">SOC Rata-rata</div>
            <div className="mt-1 text-lg font-bold text-emerald-400">
              <NumberRoll value={sum.avgSoc} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} suffix="%" from={0} duration={700} />
            </div>
          </div>
          <div className="rounded-2xl border border-border/70 bg-card/70 p-3.5">
            <div className="text-[11px] text-muted-foreground">SOH Rata-rata</div>
            <div className="mt-1 text-lg font-bold">
              <NumberRoll value={sum.avgSoh} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} suffix="%" from={0} duration={700} />
            </div>
          </div>
          <div className="rounded-2xl border border-border/70 bg-card/70 p-3.5">
            <div className="text-[11px] text-muted-foreground">Modul Online</div>
            <div className="mt-1 text-lg font-bold">
              <NumberRoll value={sum.onlineCount} from={0} duration={700} /> / {gw.expectedModules || sum.moduleCount}
            </div>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="overflow-x-auto">
        <LiquidTabs
          label="Tab Halaman Baterai"
          size="sm"
          value={tab}
          onValueChange={(v) => setTab(v as typeof tab)}
          tabs={[
            { value: 'modules', label: 'Modul & Detail Sel', icon: <BatteryCharging className="size-3.5" /> },
            { value: 'energy', label: 'Energi Harian & Laporan', icon: <Activity className="size-3.5" /> },
            { value: 'alarms', label: 'Log Alarm', icon: <AlertTriangle className="size-3.5" /> },
            { value: 'guide', label: 'Panduan Register', icon: <BookOpen className="size-3.5" /> },
          ]}
        />
      </div>

      {/* TAB 1: MODULES */}
      {tab === 'modules' && dash && (
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {dash.modules.map((m) => (
              <div
                key={m.id}
                onClick={() => setSelectedModuleId(m.id)}
                className={cn(
                  'cursor-pointer rounded-2xl border p-4 transition-all hover:shadow-md',
                  STATUS_STYLE[m.healthStatus],
                  selectedModuleId === m.id && 'ring-2 ring-primary',
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="text-sm font-bold">{m.label}</div>
                    <div className="text-[11px] text-muted-foreground">
                      Alamat {m.addr} • {m.capacityAh} Ah • <TextMorph>{m.online ? (m.statusText ?? 'online') : 'offline'}</TextMorph>
                    </div>
                  </div>
                  {m.healthScore !== null && (
                    <div
                      className={cn(
                        'flex h-9 w-9 shrink-0 items-center justify-center rounded-full border text-xs font-bold',
                        GRADE_STYLE[m.healthGrade ?? 'baik'],
                      )}
                      title={`Health Score: ${m.healthScore}`}
                    >
                      <NumberRoll value={m.healthScore} duration={600} />
                    </div>
                  )}
                </div>

                <div className="mt-3 grid grid-cols-3 gap-2 text-xs">
                  <div>
                    <div className="text-[10px] text-muted-foreground">SOC</div>
                    <div className="font-bold">{m.soc != null ? <NumberRoll value={m.soc} suffix="%" duration={600} /> : '-'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">Tegangan</div>
                    <div className="font-bold">
                      {m.packV != null ? <NumberRoll value={m.packV} format={{ minimumFractionDigits: 2, maximumFractionDigits: 2 }} suffix=" V" duration={600} /> : '-'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">Arus</div>
                    <div className="font-bold">
                      {(m.currentSignedA ?? m.currentA) != null ? (
                        <NumberRoll value={m.currentSignedA ?? m.currentA ?? 0} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} suffix=" A" duration={600} />
                      ) : (
                        '-'
                      )}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">Selisih Sel</div>
                    <div className="font-bold">{m.cellDiffMv != null ? <NumberRoll value={Math.round(m.cellDiffMv)} suffix=" mV" duration={600} /> : '-'}</div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">Suhu Maks</div>
                    <div className="font-bold">
                      {m.tempMaxC != null ? <NumberRoll value={m.tempMaxC} format={{ minimumFractionDigits: 1, maximumFractionDigits: 1 }} suffix="°C" duration={600} /> : '-'}
                    </div>
                  </div>
                  <div>
                    <div className="text-[10px] text-muted-foreground">Siklus</div>
                    <div className="font-bold">{m.cycles != null ? <NumberRoll value={m.cycles} duration={600} /> : '-'}</div>
                  </div>
                </div>

                {m.alarms.length > 0 && (
                  <div className="mt-2.5 flex flex-wrap gap-1">
                    {m.alarms.slice(0, 3).map((a) => (
                      <span
                        key={a.code}
                        className={cn(
                          'inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px] font-semibold',
                          a.severity === 'critical'
                            ? 'bg-rose-500/20 text-rose-300'
                            : 'bg-amber-500/20 text-amber-300',
                        )}
                      >
                        <AlertTriangle className="h-2.5 w-2.5" />
                        {a.name}
                      </span>
                    ))}
                    {m.alarms.length > 3 && (
                      <span className="text-[10px] text-muted-foreground">+{m.alarms.length - 3}</span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* Selected Module Detail */}
          {selectedModule && (
            <div className="rounded-2xl border border-border/80 bg-card/80 p-5 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-3">
                <div>
                  <h2 className="text-base font-bold">{selectedModule.label} (Alamat {selectedModule.addr})</h2>
                  <p className="text-xs text-muted-foreground">
                    Kapasitas {selectedModule.capacityAh} Ah • SOH {selectedModule.soh ?? '-'}% • Siklus {selectedModule.cycles ?? '-'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <ActionButton
                    size="sm"
                    variant="outline"
                    icon={<Edit3 className="h-3.5 w-3.5" />}
                    label="Edit Label/Ah"
                    onClick={() =>
                      setEditMod({
                        id: selectedModule.id,
                        label: selectedModule.label,
                        capacityAh: String(selectedModule.capacityAh),
                      })
                    }
                  />
                  {isAdmin && (
                    <ActionButton
                      size="sm"
                      variant="destructive"
                      icon={<Repeat className="h-3.5 w-3.5" />}
                      label="Ganti Modul"
                      onClick={() =>
                        setReplaceMod({
                          id: selectedModule.id,
                          label: selectedModule.label,
                          reason: 'rusak',
                          serial: '',
                        })
                      }
                    />
                  )}
                </div>
              </div>

              {/* 15 Cell Voltages + Estimated Per-Cell Temperatures */}
              <div>
                <div className="mb-2 flex flex-wrap items-center justify-between gap-1 text-xs">
                  <span className="font-semibold">Tegangan &amp; Suhu 15 Sel</span>
                  <span className="text-muted-foreground">
                    Min: {selectedModule.cellMinMv ?? '-'} mV • Max: {selectedModule.cellMaxMv ?? '-'} mV • Selisih: {selectedModule.cellDiffMv ?? '-'} mV
                  </span>
                </div>
                <div className="grid grid-cols-5 gap-2 sm:grid-cols-15">
                  {(selectedModule.cellsMv ?? []).map((mv, idx) => {
                    const pct = Math.max(5, Math.min(100, ((mv - 2800) / (3650 - 2800)) * 100));
                    const isMin = selectedModule.cellMinMv === mv;
                    const isMax = selectedModule.cellMaxMv === mv;
                    const temps = selectedModule.tempsC ?? [];
                    const sensorIdx = cellTempMap((selectedModule.cellsMv ?? []).length, temps.length)[idx];
                    const estTemp = sensorIdx !== undefined ? temps[sensorIdx] : undefined;
                    return (
                      <div key={idx} className="flex flex-col items-center rounded-lg border border-border/50 bg-background/50 p-1.5">
                        <div className="text-[9px] text-muted-foreground">C{idx + 1}</div>
                        <div className="my-1 flex h-14 w-3 items-end rounded bg-muted overflow-hidden">
                          <div
                            className={cn(
                              'w-full rounded-t',
                              isMin ? 'bg-amber-400' : isMax ? 'bg-cyan-400' : 'bg-emerald-400',
                            )}
                            style={{ height: `${pct}%` }}
                          />
                        </div>
                        <div className="text-[10px] font-semibold">{mv}</div>
                        <div
                          className={cn('text-[9px] font-medium', tempTextClass(estTemp))}
                          title={
                            estTemp !== undefined
                              ? `Estimasi suhu sel ${idx + 1} (sensor T${sensorIdx + 1} zona sel ini)`
                              : 'Suhu sel tidak tersedia'
                          }
                        >
                          {estTemp !== undefined ? `${estTemp.toFixed(1)}°` : '—'}
                        </div>
                      </div>
                    );
                  })}
                </div>
                {(selectedModule.tempsC ?? []).length > 0 && (
                  <p className="mt-1.5 text-[10px] text-muted-foreground">
                    * Suhu per sel merupakan estimasi dari {selectedModule.tempsC.length} sensor NTC (setiap sensor
                    mengawasi zona beberapa sel) — bukan pengukuran individual per sel.
                  </p>
                )}
              </div>

              {/* Temperatures + Active Alarms */}
              <div className="grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-border/60 bg-background/40 p-3.5">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
                    <Thermometer className="h-4 w-4 text-orange-400" /> Suhu Sel & Lingkungan
                  </div>
                  <div className="grid grid-cols-5 gap-2 text-center text-xs">
                    {(selectedModule.tempsC ?? []).map((t, i) => {
                      const [from, to] = tempGroups((selectedModule.cellsMv ?? []).length, selectedModule.tempsC.length)[i] ?? [0, 0];
                      return (
                        <div key={i} className="rounded-lg bg-muted/40 p-2">
                          <div className="text-[10px] text-muted-foreground">T{i + 1}</div>
                          <div className={cn('font-bold', tempTextClass(t))}>{t.toFixed(1)}°C</div>
                          <div className="text-[9px] text-muted-foreground">Sel {from + 1}–{to + 1}</div>
                        </div>
                      );
                    })}
                    <div className="rounded-lg bg-muted/40 p-2">
                      <div className="text-[10px] text-muted-foreground">Env</div>
                      <div className="font-bold">{selectedModule.envTempC?.toFixed(1) ?? '-'}°C</div>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-border/60 bg-background/40 p-3.5">
                  <div className="mb-2 flex items-center gap-1.5 text-xs font-semibold">
                    <ShieldAlert className="h-4 w-4 text-rose-400" /> Alarm Aktif
                  </div>
                  {selectedModule.alarms.length === 0 ? (
                    <div className="flex items-center gap-1.5 text-xs text-emerald-400">
                      <CheckCircle2 className="h-4 w-4" /> Tidak ada alarm aktif
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-1.5">
                      {selectedModule.alarms.map((a) => (
                        <span
                          key={a.code}
                          className={cn(
                            'rounded-lg px-2 py-1 text-xs font-medium',
                            a.severity === 'critical' ? 'bg-rose-500/20 text-rose-300' : 'bg-amber-500/20 text-amber-300',
                          )}
                        >
                          [{a.code}] {a.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* History & Trends (A6) */}
              <div className="rounded-xl border border-border/60 bg-background/40 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold">
                    <Activity className="h-4 w-4 text-cyan-400" /> Riwayat & Grafik Modul
                  </div>
                  <div className="flex items-center gap-2">
                    <select
                      value={histMetric}
                      onChange={(e) => setHistMetric(e.target.value)}
                      className="h-8 rounded-lg border border-border bg-card px-2 text-xs"
                    >
                      <option value="soc">SOC (%)</option>
                      <option value="voltage">Tegangan (V)</option>
                      <option value="current">Arus (A)</option>
                      <option value="power">Daya (W)</option>
                      <option value="cell_diff">Selisih Sel (mV)</option>
                      <option value="temp">Suhu Maks (°C)</option>
                    </select>
                    <ButtonGroup
                      size="sm"
                      label="Rentang waktu grafik"
                      items={[
                        { id: '24h', label: '24 Jam', active: histRange === '24h', onClick: () => setHistRange('24h') },
                        { id: '7d', label: '7 Hari', active: histRange === '7d', onClick: () => setHistRange('7d') },
                        { id: '30d', label: '30 Hari', active: histRange === '30d', onClick: () => setHistRange('30d') },
                      ]}
                    />
                  </div>
                </div>
                {histReplacements.length > 0 && (
                  <div className="text-[11px] text-amber-400">
                    Catatan penggantian modul: {histReplacements.map((r) => `${fmtDateTime(r.ts)} (${r.reason ?? 'diganti'})`).join(', ')}
                  </div>
                )}
                {histPoints.length === 0 ? (
                  <div className="py-6 text-center text-xs text-muted-foreground">Belum ada data sampel untuk rentang ini.</div>
                ) : (
                  <div className="flex h-28 items-end gap-0.5 overflow-x-auto pt-2">
                    {(() => {
                      const slice = histPoints.slice(-60);
                      const vals = slice.map((p) => p.v);
                      const min = Math.min(...vals);
                      const max = Math.max(...vals);
                      const span = max - min || 1;
                      return slice.map((p, i) => {
                        const h = Math.max(8, ((p.v - min) / span) * 100);
                        return (
                          <div
                            key={i}
                            className="flex-1 min-w-[4px] rounded-t bg-cyan-400/75 hover:bg-cyan-300"
                            style={{ height: `${h}%` }}
                            title={`${fmtDateTime(p.ts)}: ${p.v}`}
                          />
                        );
                      });
                    })()}
                  </div>
                )}
              </div>

              {/* Phase 3: Health Score & EOL Prediction (A14) */}
              {healthData && (
                <div className="rounded-xl border border-border/60 bg-background/40 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-semibold">
                      <HeartPulse className="h-4 w-4 text-emerald-400" />
                      Health Score (Fase 3)
                    </div>
                    <span
                      className={cn(
                        'rounded-full border px-2.5 py-0.5 text-xs font-bold uppercase',
                        GRADE_STYLE[healthData.health.grade],
                      )}
                    >
                      <NumberRoll value={healthData.health.score} duration={700} /> / 100 — {healthData.health.grade.replace('_', ' ')}
                    </span>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-5 text-xs">
                    {[
                      { label: 'Kapasitas (40%)', v: healthData.health.components.capacity },
                      { label: 'Keseimbangan (20%)', v: healthData.health.components.balance },
                      { label: 'Beban Suhu (15%)', v: healthData.health.components.temperature },
                      { label: 'Beban Siklus (15%)', v: healthData.health.components.cycles },
                      { label: 'Proteksi (10%)', v: healthData.health.components.protection },
                    ].map((c) => (
                      <div key={c.label} className="rounded-lg border border-border/50 bg-card/50 p-2.5">
                        <div className="text-[10px] text-muted-foreground">{c.label}</div>
                        <div className="mt-1 font-bold">{c.v.toFixed(0)} / 100</div>
                        <div className="mt-1.5 h-1.5 w-full rounded bg-muted overflow-hidden">
                          <div className="h-full bg-emerald-400" style={{ width: `${c.v}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-2.5 text-xs">
                    <div>
                      <span className="text-muted-foreground">Perkiraan Akhir Umur (SOH 80%): </span>
                      <span className="font-semibold">
                        {healthData.health.eolDate
                          ? healthData.health.eolDate
                          : 'stabil, belum cukup tren'}
                      </span>
                      <span className="ml-2 text-muted-foreground">
                        (Kepercayaan: <strong>{healthData.health.confidence}</strong>, {healthData.health.daysOfData} hari data)
                      </span>
                    </div>
                    <div className="text-[11px] italic text-muted-foreground">{healthData.disclaimer}</div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 2: ENERGY & MONTHLY REPORTS (A9 + A12) */}
      {tab === 'energy' && dash && (
        <div className="space-y-4">
          {ringDays.length > 0 && (
            <div className="rounded-2xl border border-border/70 bg-card/70 p-4">
              <h3 className="text-sm font-bold">Tren Discharge 7 Hari</h3>
              <p className="mb-1 text-xs text-muted-foreground">
                Klik hari untuk melihat detail; cincian membandingkan discharge harian terhadap rata-rata mingguan.
              </p>
              <ActivityRings goals={ringGoals} days={ringDays} locales="id-ID" borderless />
            </div>
          )}
          <div className="rounded-2xl border border-border/70 bg-card/70 p-4">
            <h3 className="text-sm font-bold mb-3">Ringkasan Energi Harian (14 Hari Terakhir)</h3>
            {dash.daily.length === 0 ? (
              <div className="text-xs text-muted-foreground">Belum ada data energi harian.</div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border/60 text-left text-muted-foreground">
                      <th className="py-2 pr-3">Tanggal</th>
                      <th className="py-2 pr-3">Discharge (kWh)</th>
                      <th className="py-2 pr-3">Charge (perkiraan)</th>
                      <th className="py-2 pr-3">SOC Min–Max</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dash.daily.map((d) => (
                      <tr key={d.day} className="border-b border-border/40">
                        <td className="py-2 pr-3 font-medium">{d.day}</td>
                        <td className="py-2 pr-3">{d.dischargeKwh.toFixed(2)} kWh</td>
                        <td className="py-2 pr-3">
                          {dash.gateway.calibrated ? `${d.chargeKwhEst.toFixed(2)} kWh (perkiraan)` : 'belum tersedia'}
                        </td>
                        <td className="py-2 pr-3">{d.socMin.toFixed(0)}% – {d.socMax.toFixed(0)}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-border/70 bg-card/70 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-bold">Laporan Bulanan Baterai</h3>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="month"
                  value={reportMonth}
                  onChange={(e) => setReportMonth(e.target.value)}
                  className="h-8 rounded-lg border border-border bg-background px-2.5 text-xs"
                />
                <a
                  href={`/api/battery/export?deviceId=${encodeURIComponent(selectedGwId)}&month=${encodeURIComponent(reportMonth)}`}
                  className="inline-flex h-7 items-center gap-1.5 rounded-full border border-border px-3 text-[12px] font-medium hover:bg-accent"
                >
                  <Download className="h-3 w-3" /> Ekspor CSV
                </a>
                <ActionButton
                  size="sm"
                  variant="primary"
                  icon={<Send className="h-3.5 w-3.5" />}
                  labels={{ idle: 'Kirim Telegram', pending: 'Mengirim…', success: 'Terkirim', error: 'Gagal' }}
                  action={handleSendReport}
                />
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border/60 text-left text-muted-foreground">
                    <th className="py-2 pr-3">Modul</th>
                    <th className="py-2 pr-3">SOC Min/Max</th>
                    <th className="py-2 pr-3">Siklus</th>
                    <th className="py-2 pr-3">Discharge</th>
                    <th className="py-2 pr-3">Charge (perkiraan)</th>
                    <th className="py-2 pr-3">Alarm</th>
                  </tr>
                </thead>
                <tbody>
                  {reportMods.map((r) => (
                    <tr key={r.moduleId} className="border-b border-border/40">
                      <td className="py-2 pr-3 font-medium">{r.label} (Addr {r.addr})</td>
                      <td className="py-2 pr-3">{r.socMin.toFixed(0)}% – {r.socMax.toFixed(0)}%</td>
                      <td className="py-2 pr-3">{r.cycles}</td>
                      <td className="py-2 pr-3">{r.dischargeKwh.toFixed(2)} kWh</td>
                      <td className="py-2 pr-3">{dash.gateway.calibrated ? `${r.chargeKwhEst.toFixed(2)} kWh` : 'belum tersedia'}</td>
                      <td className="py-2 pr-3">{r.alarmCount}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: ALARM LOG (A7) */}
      {tab === 'alarms' && dash && (
        <div className="rounded-2xl border border-border/70 bg-card/70 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">Log Alarm Baterai</h3>
            <div className="flex items-center gap-2">
              <select
                value={alarmModuleFilter}
                onChange={(e) => setAlarmModuleFilter(e.target.value)}
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
              >
                <option value="">Semua Modul</option>
                {dash.modules.map((m) => (
                  <option key={m.id} value={m.id}>{m.label} (Addr {m.addr})</option>
                ))}
              </select>
              <select
                value={alarmStatus}
                onChange={(e) => setAlarmStatus(e.target.value as typeof alarmStatus)}
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
              >
                <option value="all">Semua Status</option>
                <option value="active">Aktif</option>
                <option value="cleared">Selesai</option>
              </select>
            </div>
          </div>
          {alarms.length === 0 ? (
            <div className="py-6 text-center text-xs text-muted-foreground">Belum ada riwayat alarm.</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-border/60 text-left text-muted-foreground">
                    <th className="py-2 pr-3">Waktu Muncul</th>
                    <th className="py-2 pr-3">Modul</th>
                    <th className="py-2 pr-3">Kode</th>
                    <th className="py-2 pr-3">Nama Alarm</th>
                    <th className="py-2 pr-3">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {alarms.map((a) => (
                    <tr key={a.id} className="border-b border-border/40">
                      <td className="py-2 pr-3">{fmtDateTime(a.raisedAt)}</td>
                      <td className="py-2 pr-3">{a.moduleLabel} (#{a.addr})</td>
                      <td className="py-2 pr-3 font-mono">{a.alarmCode}</td>
                      <td className="py-2 pr-3 font-medium">{a.alarmName}</td>
                      <td className="py-2 pr-3">
                        {a.clearedAt ? (
                          <span className="text-emerald-400">Selesai ({fmtDateTime(a.clearedAt)})</span>
                        ) : (
                          <span className="text-rose-400 font-semibold">Aktif</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: PANDUAN REGISTER */}
      {tab === 'guide' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-border/70 bg-card/70 p-4">
            <div className="flex items-center gap-2">
              <BookOpen className="size-4 text-primary" />
              <h3 className="text-sm font-bold">Panduan Register BMS (ZTE ZXESM R311)</h3>
            </div>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Semua data baterai dibaca gateway ESP32 dari bus RS485 lewat Modbus RTU. Tabel di bawah adalah acuan
              lengkap alamat register, skala, dan satuan yang dipetakan ke dashboard.
            </p>
            {guide && (
              <div className="mt-3 grid grid-cols-2 gap-2 text-[11px] sm:grid-cols-3 lg:grid-cols-6">
                {Object.entries(guide.protocol).map(([k, v]) => (
                  <div key={k} className="rounded-xl border border-border/60 bg-background/40 p-2.5">
                    <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{PROTOCOL_LABEL[k] ?? k}</div>
                    <div className="mt-0.5 font-medium">{v}</div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-border/70 bg-card/70 p-4">
            <h3 className="text-sm font-bold">Tabel Register Real-time</h3>
            {!guide ? (
              <div className="py-6 text-center text-xs text-muted-foreground">Memuat…</div>
            ) : (
              <div className="mt-2 overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-border/60 text-left text-muted-foreground">
                      <th className="py-2 pr-3">Alamat</th>
                      <th className="py-2 pr-3">Jml</th>
                      <th className="py-2 pr-3">Register</th>
                      <th className="py-2 pr-3">Skala</th>
                      <th className="py-2 pr-3">Satuan</th>
                      <th className="py-2 pr-3">Keterangan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {guide.registers.map((rg) => (
                      <tr key={rg.addr} className="border-b border-border/40">
                        <td className="py-2 pr-3 font-mono">{rg.addr}</td>
                        <td className="py-2 pr-3">{rg.count}</td>
                        <td className="py-2 pr-3 font-medium">{rg.name}</td>
                        <td className="py-2 pr-3 font-mono">{rg.scale}</td>
                        <td className="py-2 pr-3">{rg.unit}</td>
                        <td className="py-2 pr-3 text-muted-foreground">{rg.desc}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className="rounded-2xl border border-border/70 bg-card/70 p-4">
            <h3 className="text-sm font-bold">Katalog Alarm &amp; Proteksi (Register Status 1–9)</h3>
            <p className="mt-1 text-[11px] text-muted-foreground">
              Setiap register status berisi 16 bit; bit = 1 berarti aktif. <b>Alarm</b> = peringatan (masih beroperasi);
              <b> Proteksi</b> = BMS memutus kontaktor (kritis).
            </p>
            {!guide ? (
              <div className="py-6 text-center text-xs text-muted-foreground">Memuat…</div>
            ) : (
              <div className="mt-2 max-h-[30rem] overflow-auto rounded-xl border border-border/50">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 z-10 bg-card">
                    <tr className="border-b border-border/60 text-left text-muted-foreground">
                      <th className="py-2 pr-3">Register</th>
                      <th className="py-2 pr-3">Alamat</th>
                      <th className="py-2 pr-3">Bit</th>
                      <th className="py-2 pr-3">Kode</th>
                      <th className="py-2 pr-3">Nama</th>
                      <th className="py-2 pr-3">Tipe</th>
                      <th className="py-2 pr-3">Level</th>
                    </tr>
                  </thead>
                  <tbody>
                    {guide.alarmCatalog.map((a) => (
                      <tr key={a.code} className="border-b border-border/40">
                        <td className="py-2 pr-3">Status {a.status}</td>
                        <td className="py-2 pr-3 font-mono">{statusRegAddr(a.status)}</td>
                        <td className="py-2 pr-3 font-mono">b{a.bit}</td>
                        <td className="py-2 pr-3 font-mono">{a.code}</td>
                        <td className="py-2 pr-3 font-medium">{a.name}</td>
                        <td className="py-2 pr-3">{a.kind === 'protection' ? 'Proteksi' : 'Alarm'}</td>
                        <td className="py-2 pr-3">
                          <span
                            className={cn(
                              'rounded-full border px-2 py-0.5 text-[10px] font-semibold',
                              a.severity === 'critical'
                                ? 'border-rose-500/40 bg-rose-500/10 text-rose-400'
                                : 'border-amber-500/40 bg-amber-500/10 text-amber-400',
                            )}
                          >
                            {a.severity === 'critical' ? 'Kritis' : 'Waspada'}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Edit Label Modal */}
      {editMod && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 space-y-3">
            <h3 className="text-sm font-bold">Edit Label & Kapasitas Modul</h3>
            <div className="space-y-2 text-xs">
              <label className="block">
                <span className="text-muted-foreground">Label</span>
                <input
                  value={editMod.label}
                  onChange={(e) => setEditMod({ ...editMod, label: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-3"
                />
              </label>
              <label className="block">
                <span className="text-muted-foreground">Kapasitas (Ah)</span>
                <input
                  type="number"
                  value={editMod.capacityAh}
                  onChange={(e) => setEditMod({ ...editMod, capacityAh: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-3"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ActionButton size="sm" variant="ghost" label="Batal" onClick={() => setEditMod(null)} />
              <ActionButton
                size="sm"
                variant="primary"
                labels={{ idle: 'Simpan', pending: 'Menyimpan…', success: 'Tersimpan', error: 'Gagal' }}
                action={handleSaveEdit}
              />
            </div>
          </div>
        </div>
      )}

      {/* Replace Module Modal */}
      {replaceMod && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 space-y-3">
            <h3 className="text-sm font-bold">Ganti Modul: {replaceMod.label}</h3>
            <p className="text-xs text-muted-foreground">
              Riwayat modul lama akan ditutup dan riwayat baru dimulai pada alamat Modbus yang sama.
            </p>
            <div className="space-y-2 text-xs">
              <label className="block">
                <span className="text-muted-foreground">Alasan</span>
                <select
                  value={replaceMod.reason}
                  onChange={(e) => setReplaceMod({ ...replaceMod, reason: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-3"
                >
                  <option value="rusak">Rusak</option>
                  <option value="pensiun">Pensiun</option>
                  <option value="upgrade">Upgrade</option>
                </select>
              </label>
              <label className="block">
                <span className="text-muted-foreground">Nomor Seri Baru (opsional)</span>
                <input
                  value={replaceMod.serial}
                  onChange={(e) => setReplaceMod({ ...replaceMod, serial: e.target.value })}
                  className="mt-1 h-9 w-full rounded-lg border border-border bg-background px-3"
                />
              </label>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <ActionButton size="sm" variant="ghost" label="Batal" onClick={() => setReplaceMod(null)} />
              <ActionButton
                size="sm"
                variant="destructive"
                labels={{ idle: 'Konfirmasi Ganti', pending: 'Mencatat…', success: 'Tercatat', error: 'Gagal' }}
                action={handleReplace}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

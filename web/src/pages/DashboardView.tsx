import { useEffect, useMemo, useState } from 'react';
import {
  Sun, Home, BatteryCharging, BatteryMedium, ArrowLeftRight, Zap,
  Sparkles, Bell, ArrowUpRight, PiggyBank, BarChart3, MoreHorizontal, Save, MapPin, User,
} from 'lucide-react';
import { ActivityRings } from '@/components/hairline/activity-rings';
import { ActionButton } from '@/components/hairline/action-button';
import { EnergyFlow } from '@/components/EnergyFlow';
import { ToggleMetricCard } from '@/components/ToggleMetricCard';
import { WeatherCard } from '@/components/WeatherCard';
import { EChartBox } from '@/components/EChartBox';
import { InverterArt } from '@/components/DeviceVisuals';
import {
  apiGet, apiPost, fmtClock, fmtDateTime, fmtKwh, fmtKwh2, fmtRp, fmtW, timeAgo,
  type DashboardData,
} from '@/lib/api';
import { useApp } from '@/lib/store';
import type { ViewportMode } from '@/hooks/useViewportMode';
import type { EChartsCoreOption } from 'echarts/core';
import { toast } from 'sonner';

type AlertMini = { id: string; severity: string; message: string; ts: string; readAt: string | null; deviceName?: string };
type GoalsMini = { goalKwh: number; goalAuto: boolean };

function wibDayKey(ts: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ts));
}

function lastUpdatedLabel(ts: string | null | undefined): string {
  if (!ts) return 'menunggu data';
  return wibDayKey(ts) === wibDayKey(new Date().toISOString())
    ? `Diperbarui pukul ${fmtClock(ts)} WIB`
    : `Diperbarui ${fmtDateTime(ts)} WIB`;
}

export function DashboardView({ viewport }: { viewport: ViewportMode }) {
  const { selectedDeviceId, refreshTick, setView, dark } = useApp();
  const [data, setData] = useState<DashboardData | null>(null);
  const [alerts, setAlerts] = useState<AlertMini[]>([]);
  const [goals, setGoals] = useState<GoalsMini | null>(null);
  const [showLive, setShowLive] = useState(true);
  const [showSummaryAlt, setShowSummaryAlt] = useState(false);
  const [showHematRp, setShowHematRp] = useState(false);
  const [goalMenuOpen, setGoalMenuOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState('30');
  const [goalRpDraft, setGoalRpDraft] = useState('43341');

  const reload = (id: string) => {
    if (!id) return;
    apiGet<DashboardData>(`/api/dashboard?deviceId=${id}`).then(setData).catch(() => {});
    apiGet<{ alerts: AlertMini[] }>('/api/alerts?limit=8').then((d) => setAlerts(d.alerts ?? [])).catch(() => {});
    apiGet<GoalsMini>(`/api/goals?deviceId=${id}`).then(setGoals).catch(() => setGoals(null));
  };

  useEffect(() => {
    if (!selectedDeviceId) return;
    reload(selectedDeviceId);
    const iv = window.setInterval(() => reload(selectedDeviceId), 15000);
    return () => clearInterval(iv);
  }, [selectedDeviceId, refreshTick]);

  const view = data && data.device.id === selectedDeviceId ? data : null;
  const n = view?.now ?? null;
  const today = view?.today ?? { pvKwh: 0, loadKwh: 0, battChargeKwh: 0, battDischargeKwh: 0, gridImportKwh: 0, hematKwh: 0 };
  const ratedW = view?.device.ratedW ?? 0;
  const loadPct = ratedW > 0 && n ? ((n.loadW ?? 0) / ratedW) * 100 : null;
  const ratedKwStr = ratedW > 0 ? (ratedW / 1000).toFixed(ratedW % 1000 === 0 ? 0 : 1) : '';
  const rate = view?.rate || 1444.7;
  const online = !!view && view.device.status === 'online' && !!n;
  const latestTs = n?.ts ?? view?.device.lastSeenAt ?? null;
  const independence = today.loadKwh > 0 ? Math.max(0, Math.min(100, ((today.loadKwh - today.gridImportKwh) / today.loadKwh) * 100)) : 100;
  const selfUse = today.pvKwh > 0 ? Math.max(0, Math.min(100, ((today.pvKwh - today.battChargeKwh) / today.pvKwh) * 100)) : 0;
  const monthCover = (view?.monthLoadKwh ?? 0) > 0
    ? Math.max(0, Math.min(100, (((view?.monthLoadKwh ?? 0) - (view?.monthGridKwh ?? 0)) / (view?.monthLoadKwh ?? 1)) * 100))
    : independence;

  const fallbackDaily = view ? (view.avg7dHemat > 0 ? view.avg7dHemat : today.hematKwh) : 0;
  const monthDaysCount = new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate();
  const monthTarget = goals?.goalKwh && goals.goalKwh > 0 ? goals.goalKwh : Math.max(30, fallbackDaily * monthDaysCount);
  const dailyTarget = goals?.goalKwh && goals.goalKwh > 0 ? goals.goalKwh / 30 : Math.max(1, fallbackDaily);
  const remainingTarget = Math.max(0, monthTarget - (view?.monthHematKwh ?? 0));

  const ringDays = useMemo(() => {
    const daily = view?.daily30 ?? [];
    const mul = showHematRp ? rate : 1;
    return daily.slice(-7).map((d) => {
      const cum = daily.filter((x) => x.day.slice(0, 7) === d.day.slice(0, 7) && x.day <= d.day).reduce((s, x) => s + x.hematKwh, 0);
      const dt = new Date(d.day + 'T12:00:00');
      return {
        key: d.day,
        label: new Intl.DateTimeFormat('id-ID', { weekday: 'narrow' }).format(dt),
        title: new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }).format(dt),
        values: [cum * mul, d.hematKwh * mul],
      };
    });
  }, [view?.daily30, showHematRp, rate]);

  const ringGoals = useMemo(() => {
    const mul = showHematRp ? rate : 1;
    const fmt: Intl.NumberFormatOptions = showHematRp
      ? { style: 'currency', currency: 'IDR', maximumFractionDigits: 0 }
      : { minimumFractionDigits: 1, maximumFractionDigits: 1 };
    return [
      { id: 'month', label: 'Hemat bulan ini', goal: monthTarget * mul, format: fmt },
      { id: 'day', label: 'Hemat hari ini', goal: dailyTarget * mul, format: fmt },
    ];
  }, [showHematRp, rate, monthTarget, dailyTarget]);

  const echartOption: EChartsCoreOption = useMemo(() => {
    const days = (view?.daily30 ?? []).slice(-10);
    const labels = days.map((d) => d.day.slice(5));
    const txtColor = dark ? '#e4e4e7' : '#27272a';
    const axisColor = dark ? '#a1a1aa' : '#52525b';
    return {
      grid: { left: 40, right: 16, top: 38, bottom: 26 },
      legend: { data: ['PV langsung', 'Baterai', 'PLN', 'Beban'], top: 0, textStyle: { color: txtColor, fontSize: 11.5 } },
      xAxis: { type: 'category', data: labels, axisLabel: { fontSize: 11, color: axisColor } },
      yAxis: { type: 'value', name: 'kWh', nameTextStyle: { fontSize: 10, color: axisColor }, axisLabel: { fontSize: 11, color: axisColor }, splitLine: { lineStyle: { color: dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)' } } },
      series: [
        { name: 'PV langsung', type: 'bar', stack: 'src', itemStyle: { color: '#ffb110', borderRadius: [0, 0, 0, 0] }, data: days.map((d) => Math.max(0, +(d.pvKwh - d.battChargeKwh).toFixed(2))) },
        { name: 'Baterai', type: 'bar', stack: 'src', itemStyle: { color: '#9d8cff' }, data: days.map((d) => +d.battDischargeKwh.toFixed(2)) },
        { name: 'PLN', type: 'bar', stack: 'src', itemStyle: { color: '#14b8a6', borderRadius: [4, 4, 0, 0] }, data: days.map((d) => +d.gridImportKwh.toFixed(2)) },
        { name: 'Beban', type: 'line', smooth: true, symbolSize: 5, itemStyle: { color: '#35c24f' }, lineStyle: { width: 2 }, data: days.map((d) => +d.loadKwh.toFixed(2)) },
      ],
    };
  }, [view?.daily30, dark]);

  const saveGoal = async () => {
    const v = parseFloat(goalDraft.replace(',', '.'));
    if (!selectedDeviceId || !Number.isFinite(v) || v < 5 || v > 10000) {
      toast.error('Goal harus 5 sampai 10.000 kWh');
      throw new Error('invalid goal');
    }
    await apiPost('/api/goals', { deviceId: selectedDeviceId, monthlyKwh: v });
    toast.success('Goal diperbarui');
    setGoalMenuOpen(false);
    reload(selectedDeviceId);
  };

  const resetGoal = async () => {
    if (!selectedDeviceId) return;
    await apiPost('/api/goals', { deviceId: selectedDeviceId, action: 'reset' });
    toast.success('Goal kembali otomatis');
    setGoalMenuOpen(false);
    reload(selectedDeviceId);
  };

  if (!selectedDeviceId) {
    return (
      <div className="pb-card p-10 text-center text-sm text-muted-foreground">
        Belum ada perangkat. Silakan tambah perangkat di menu <strong>Admin</strong>.
      </div>
    );
  }

  if (!view) {
    return (
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <div key={i} className="h-[116px] rounded-xl bg-accent animate-pulse" />)}
        </div>
        <div className="h-[380px] rounded-xl bg-accent animate-pulse" />
      </div>
    );
  }

  // Reusable sections built from shared components
  const toggleStatCards = (
    <div className={viewport === 'mobile' ? 'grid grid-cols-2 gap-2.5' : 'grid grid-cols-2 gap-3 lg:grid-cols-4'}>
      <ToggleMetricCard
        icon={<Sun className="h-4 w-4" />}
        accentColor="var(--solar)"
        showSecondary={!showLive}
        headerRight={<ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/75 shrink-0" />}
        onToggle={() => setShowLive((v) => !v)}
        primary={{ label: 'PV saat ini', value: fmtW(n?.pvW ?? 0), unit: 'W', sub: `${fmtKwh(today.pvKwh)} kWh hari ini` }}
        secondary={{ label: 'PV hari ini', value: fmtKwh(today.pvKwh), unit: 'kWh', sub: `${fmtW(n?.pvW ?? 0)} W saat ini` }}
      />
      <ToggleMetricCard
        icon={<Home className="h-4 w-4" />}
        accentColor="var(--battery)"
        showSecondary={!showLive}
        headerRight={<ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/75 shrink-0" />}
        onToggle={() => setShowLive((v) => !v)}
        primary={{
          label: 'Beban', value: fmtW(n?.loadW ?? 0), unit: 'W',
          sub: `${fmtKwh(today.loadKwh)} kWh hari ini`,
          subAccent: loadPct != null ? `${loadPct.toFixed(1)}% dari rating ${ratedKwStr} kW` : undefined,
        }}
        secondary={{ label: 'Beban hari ini', value: fmtKwh(today.loadKwh), unit: 'kWh', sub: `${fmtW(n?.loadW ?? 0)} W saat ini` }}
      />
      <ToggleMetricCard
        icon={n && n.battW < 0 ? <BatteryCharging className="h-4 w-4" /> : <BatteryMedium className="h-4 w-4" />}
        accentColor="var(--grid)"
        showSecondary={!showLive}
        headerRight={<ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/75 shrink-0" />}
        onToggle={() => setShowLive((v) => !v)}
        primary={{
          label: 'Baterai',
          value: n ? `${Math.round(n.soc)}%` : '–',
          sub: n ? `${n.battW < -1 ? 'Mengisi' : n.battW > 1 ? 'Menguras' : 'Standby'} · ${fmtW(Math.abs(n.battW))} W` : 'Menunggu data',
        }}
        secondary={{
          label: 'Baterai hari ini',
          value: fmtKwh(today.battDischargeKwh),
          unit: 'kWh',
          sub: `masuk ${fmtKwh(today.battChargeKwh)} kWh hari ini`,
        }}
      />
      <ToggleMetricCard
        icon={<ArrowLeftRight className="h-4 w-4" />}
        accentColor="var(--energy)"
        showSecondary={!showLive}
        headerRight={<ArrowUpRight className="h-3.5 w-3.5 text-muted-foreground/75 shrink-0" />}
        onToggle={() => setShowLive((v) => !v)}
        primary={{ label: 'PLN', value: fmtW(n?.gridW ?? 0), unit: 'W', sub: `${fmtKwh(today.gridImportKwh)} kWh impor` }}
        secondary={{ label: 'PLN hari ini', value: fmtKwh(today.gridImportKwh), unit: 'kWh', sub: `${fmtW(n?.gridW ?? 0)} W saat ini` }}
      />
    </div>
  );

  const flowCard = (
    <div className="pb-card flex flex-col p-4 md:p-5">
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-energy"><Zap className="h-4 w-4" /></span>
          <h3 className="truncate text-sm font-semibold tracking-tight">Aliran energi langsung</h3>
        </div>
        <span className="inline-flex items-center gap-1.5 text-[11px] text-muted-foreground stat-num" title={latestTs ? `${fmtDateTime(latestTs)} WIB` : undefined}>
          <span className={`h-1.5 w-1.5 rounded-full ${online ? 'bg-emerald-400' : 'bg-muted-foreground'}`} />
          {lastUpdatedLabel(latestTs)}
        </span>
      </div>
      <div className="mx-auto mt-1 flex w-full max-w-[900px] flex-1 items-center">
        <EnergyFlow online={online} pvW={n?.pvW ?? 0} pv1W={n?.pv1W ?? null} pv2W={n?.pv2W ?? null} loadW={n?.loadW ?? 0} battW={n?.battW ?? 0} soc={n?.soc ?? 0} gridW={n?.gridW ?? 0} />
      </div>
      <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 border-t border-border/60 pt-3 text-center">
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Suhu inverter</div>
          <div className="stat-num text-sm font-semibold">{n ? `${n.tempC.toFixed(1)}°C` : '–'}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Suhu ruangan</div>
          <div className="stat-num text-sm font-semibold">{n?.roomTempC != null ? `${n.roomTempC.toFixed(1)}°C` : '–'}</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Kemandirian</div>
          <div className="stat-num text-sm font-semibold text-energy">{independence.toFixed(0)}%</div>
        </div>
        <div>
          <div className="text-[10px] uppercase tracking-wider text-muted-foreground">PV terpakai</div>
          <div className="stat-num text-sm font-semibold">{selfUse.toFixed(0)}%</div>
        </div>
      </div>
    </div>
  );

  const monthSummaryCard = (
    <ToggleMetricCard
      highlightBorder
      icon={<Sparkles className="h-4 w-4 text-emerald-400" />}
      accentColor="#10b981"
      headerRight={<ArrowUpRight className="h-4 w-4 text-muted-foreground" />}
      showSecondary={showSummaryAlt}
      onToggle={() => setShowSummaryAlt((v) => !v)}
      primary={{
        label: 'Ringkasan bulan ini',
        value: fmtKwh2(view.monthHematKwh),
        unit: 'kWh dihemat',
        subAccent: `≈ ${fmtRp(view.monthHematKwh * rate)}`,
        sub: `PLTS menutup ${Math.round(monthCover)}% kebutuhan listrik bulan ini. Sisa ${fmtKwh(view.monthGridKwh)} kWh masih dari PLN.`,
      }}
      secondary={{
        label: 'Proyeksi & kemarin',
        value: fmtKwh2(view.projHematKwh ?? today.hematKwh),
        unit: 'kWh proyeksi hari ini',
        subAccent: `Rata-rata 7 hari: ${fmtKwh2(view.avg7dHemat)} kWh/hari`,
        sub: view.yesterday ? `Kemarin hemat ${fmtKwh2(view.yesterday.hematKwh)} kWh · bulan lalu ${fmtKwh2(view.monthPrevHematKwh)} kWh.` : `Bulan lalu hemat ${fmtKwh2(view.monthPrevHematKwh)} kWh.`,
      }}
    />
  );

  const devicePreviewCard = viewport === 'mobile' ? (
    <div onClick={() => setView('devices')} role="button" tabIndex={0} className="pb-card flex overflow-hidden p-0 cursor-pointer">
      <div className="relative w-24 shrink-0 overflow-hidden bg-primary/80">
        {view.device.imageUrl ? (
          <img src={view.device.imageUrl} alt={view.device.name} className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <div className="flex h-full items-center justify-center p-2.5">
            <div className="w-16"><InverterArt soc={n?.soc ?? 0} online={online} /></div>
          </div>
        )}
        <span className={`absolute left-2 top-2 h-2 w-2 rounded-full ${online ? 'bg-emerald-400' : 'bg-zinc-400'}`} />
      </div>

      <div className="flex min-w-0 flex-1 flex-col justify-center p-3.5">
        <div className="space-y-1">
          <div className="truncate text-sm font-semibold">{view.device.name}</div>
          <p className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground truncate">
            <User className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{view.device.owner?.name ?? '–'}</span>
          </p>
          <p className="flex items-center gap-1.5 text-[11.5px] text-muted-foreground truncate">
            <MapPin className="h-3.5 w-3.5 shrink-0" />
            <span className="truncate">{view.device.location || 'Lokasi belum diset'}</span>
          </p>
        </div>
      </div>
    </div>
  ) : (
    <div onClick={() => setView('devices')} role="button" tabIndex={0} className="pb-card overflow-hidden cursor-pointer flex flex-col flex-1 min-h-0">
      <div className="relative flex flex-1 min-h-[160px] items-center justify-center bg-muted/30 overflow-hidden">
        {view.device.imageUrl ? (
          <img src={view.device.imageUrl} alt={view.device.name} className="absolute inset-0 h-full w-full object-cover" />
        ) : (
          <div className="w-24"><InverterArt soc={n?.soc ?? 0} online={online} /></div>
        )}
      </div>
      <div className="p-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="truncate text-sm font-semibold">{view.device.name}</div>
          <div className="truncate text-[11px] text-muted-foreground">{view.device.owner?.name ?? '–'}</div>
        </div>
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{view.device.location || 'Lokasi belum diset'}</div>
        <div className="mt-2 stat-num text-[11px] text-muted-foreground">
          SOC {n ? `${Math.round(n.soc)}%` : '–'} · Beban {n ? `${fmtW(n.loadW)} W` : '–'} · Baterai {n ? `${fmtW(Math.abs(n.battW))} W` : '–'}
        </div>
      </div>
    </div>
  );

  const alertsCard = (
    <div className="pb-card flex flex-col p-4 md:p-5">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <Bell className="h-4 w-4 text-muted-foreground" /> Peringatan terbaru
        </div>
        <button type="button" onClick={() => setView('alerts')} className="text-xs font-medium text-energy hover:underline">Lihat semua →</button>
      </div>
      {alerts.length === 0 ? (
        <div className="py-8 text-center text-xs text-muted-foreground">Belum ada peringatan.</div>
      ) : (
        <div className="divide-y divide-border/50">
          {alerts.slice(0, 4).map((a) => (
            <div key={a.id} className="flex items-start gap-3 pl-2 pr-1 py-2.5">
              <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${a.severity === 'critical' ? 'bg-destructive' : a.severity === 'warning' ? 'bg-amber-400' : 'bg-energy'}`} />
              <div className="min-w-0 flex-1">
                <div className="text-xs leading-snug">{a.message}</div>
                <div className="mt-0.5 text-[10px] text-muted-foreground">{a.deviceName ?? view.device.name} · {timeAgo(a.ts)}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const childBatteriesCard = (view.childBatteries?.length ?? 0) > 0 ? (
    <div className="pb-card p-4 md:p-5">
      <div className="flex items-center justify-between mb-3">
        <div className="text-sm font-semibold">Baterai Terhubung</div>
        <button type="button" onClick={() => setView('battery')} className="text-xs font-medium text-energy hover:underline">
          Buka Menu Baterai →
        </button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        {view.childBatteries!.map((cb) => (
          <div key={cb.id} onClick={() => setView('battery')} className="cursor-pointer rounded-xl border border-border/60 bg-background/40 p-3 hover:bg-muted/30">
            <div className="text-xs font-bold">{cb.name}</div>
            <div className="mt-1 flex items-center justify-between text-[11px] text-muted-foreground">
              <span>{cb.onlineCount}/{cb.moduleCount} modul online</span>
              <span className="font-semibold text-emerald-400">SOC {cb.avgSoc.toFixed(1)}%</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  ) : null;

  const hematCard = (
    <div
      role="button" tabIndex={0}
      onClick={() => setShowHematRp((v) => !v)}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setShowHematRp((v) => !v); }}
      title="Klik untuk ganti kWh / Rp"
      className="pb-card flex flex-col justify-between p-4 cursor-pointer"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold">
          <PiggyBank className="h-4 w-4 text-energy" /> Hemat Bulan Ini
        </div>
        <div className="relative" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            aria-label="Atur goal"
            onClick={() => {
              setGoalDraft(String(Math.round(monthTarget)));
              setGoalRpDraft(String(Math.round(monthTarget * rate)));
              setGoalMenuOpen((v) => !v);
            }}
            className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <MoreHorizontal className="h-4 w-4" />
          </button>
          {goalMenuOpen && (
            <>
              <button type="button" aria-label="Tutup" className="fixed inset-0 z-30 cursor-default" onClick={() => setGoalMenuOpen(false)} />
              <div className="absolute right-0 top-full z-40 mt-1 w-60 rounded-xl border border-border bg-card p-3 text-left shadow-lg">
                <label className="text-[11px] font-semibold text-muted-foreground">Goal bulanan (kWh)</label>
                <input
                  type="number" min={5} max={10000} step="any" value={goalDraft}
                  onChange={(e) => {
                    setGoalDraft(e.target.value);
                    const val = parseFloat(e.target.value);
                    setGoalRpDraft(Number.isFinite(val) ? String(Math.round(val * rate)) : '');
                  }}
                  className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
                />
                <label className="mt-2 block text-[11px] font-semibold text-muted-foreground">Goal bulanan (Rp)</label>
                <input
                  type="number" min={0} step="any" value={goalRpDraft}
                  onChange={(e) => {
                    setGoalRpDraft(e.target.value);
                    const val = parseFloat(e.target.value);
                    setGoalDraft(Number.isFinite(val) ? String(Math.round((val / rate) * 10) / 10) : '');
                  }}
                  className="mt-1 w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm"
                />
                <div className="mt-2.5 flex items-center gap-2">
                  <ActionButton size="sm" icon={<Save className="h-3.5 w-3.5" />} labels={{ idle: 'Simpan', pending: 'Menyimpan', success: 'Tersimpan', error: 'Gagal' }} action={saveGoal} />
                  {goals && !goals.goalAuto && (
                    <button type="button" onClick={() => void resetGoal()} className="text-[11px] text-muted-foreground hover:text-foreground">Otomatis</button>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="my-2">
        <ActivityRings goals={ringGoals} days={ringDays} locales="id-ID" borderless />
      </div>

      <div className="grid grid-cols-3 gap-2 border-t border-border/60 pt-2.5 text-center">
        <div>
          <div className="stat-num text-xs font-bold">{fmtKwh(dailyTarget)} kWh</div>
          <div className="text-[10px] text-muted-foreground">Target harian</div>
        </div>
        <div>
          <div className="stat-num text-xs font-bold">{fmtKwh(remainingTarget)} kWh</div>
          <div className="text-[10px] text-muted-foreground">Sisa target</div>
        </div>
        <div>
          <div className="stat-num text-xs font-bold">{fmtKwh(monthTarget)} kWh</div>
          <div className="text-[10px] text-muted-foreground">Target</div>
        </div>
      </div>
    </div>
  );

  const weatherCard = (
    <WeatherCard
      locationLabel={view.device.location || view.device.name}
      weather={view.weather ?? []}
      weatherHourly={view.weatherHourly ?? []}
      sunnyPotentialKwh={view.sunnyPotentialKwh}
      compact={viewport === 'mobile'}
    />
  );

  const chartCard = (
    <div className="pb-card p-4 md:p-5">
      <div className="flex items-center gap-2 mb-3">
        <span className="text-energy"><BarChart3 className="h-4 w-4" /></span>
        <div>
          <h3 className="text-sm font-semibold tracking-tight">Neraca energi harian</h3>
          <p className="text-[11px] text-muted-foreground">Sumber listrik tiap hari vs beban rumah (Apache ECharts)</p>
        </div>
      </div>
      <EChartBox option={echartOption} height={viewport === 'mobile' ? 230 : 280} />
    </div>
  );

  // =========================================================================
  // Dedicated Viewport Views (Mobile vs Tablet vs Desktop)
  // =========================================================================
  if (viewport === 'mobile') {
    return (
      <div className="space-y-3 fade-up">
        {weatherCard}
        {flowCard}
        {toggleStatCards}
        {monthSummaryCard}
        {hematCard}
        {chartCard}
        {alertsCard}
        {devicePreviewCard}
      </div>
    );
  }

  if (viewport === 'tablet') {
    return (
      <div className="space-y-3 fade-up">
        {toggleStatCards}
        {flowCard}
        <div className="grid grid-cols-2 gap-3">
          {monthSummaryCard}
          {weatherCard}
        </div>
        <div className="grid grid-cols-2 gap-3">
          {hematCard}
          {alertsCard}
        </div>
        {childBatteriesCard}
        {chartCard}
      </div>
    );
  }

  // DESKTOP (>= 1200px) — 100% layout PolarBear asli
  return (
    <div className="space-y-3 fade-up">
      <div className="grid gap-3 xl:grid-cols-[minmax(0,1fr)_340px]">
        <div className="flex min-w-0 flex-col gap-3">
          {toggleStatCards}
          {flowCard}
          <div className="grid gap-3 md:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)]">
            {alertsCard}
            {hematCard}
          </div>
          {childBatteriesCard}
        </div>
        <div className="flex flex-col gap-3">
          {monthSummaryCard}
          {devicePreviewCard}
          {weatherCard}
        </div>
      </div>
      {chartCard}
    </div>
  );
}

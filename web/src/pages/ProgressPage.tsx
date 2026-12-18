import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Flame, HelpCircle, MoreHorizontal, Save } from 'lucide-react';
import { StreakChain, type StreakDay } from '@/components/hairline/streak-chain';
import { ActionButton } from '@/components/hairline/action-button';
import { apiGet, apiPost, cn, fmtKwh } from '@/lib/api';
import { useApp } from '@/lib/store';
import { toast } from 'sonner';

type GoalsData = {
  goalKwh: number;
  goalAuto: boolean;
  dailyTargetKwh: number;
  monthTotalKwh: number;
  todayHematKwh: number;
  streak: number;
  bestStreak: number;
  days: Array<{ day: string; hematKwh: number; targetKwh: number; state: string }>;
};

type YearData = {
  year: number;
  months: Array<{ month: string; totalKwh: number; days: string }>;
};

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];

function localTodayStr(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function ProgressPage() {
  const { selectedDeviceId } = useApp();
  const todayKey = localTodayStr();
  const currentMonth = todayKey.slice(0, 7);

  const [selMonth, setSelMonth] = useState(currentMonth);
  const [data, setData] = useState<GoalsData | null>(null);
  const [yearData, setYearData] = useState<YearData | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState('30');

  const load = () => {
    if (!selectedDeviceId) return;
    apiGet<GoalsData>(`/api/goals?deviceId=${selectedDeviceId}&month=${selMonth}`).then(setData).catch(() => {});
  };

  useEffect(() => {
    load();
  }, [selectedDeviceId, selMonth]);

  useEffect(() => {
    if (!selectedDeviceId) return;
    apiGet<YearData>(`/api/goals/year?deviceId=${selectedDeviceId}&year=${selMonth.slice(0, 4)}`)
      .then(setYearData)
      .catch(() => setYearData(null));
  }, [selectedDeviceId, selMonth.slice(0, 4)]);

  const isCurrentMonth = selMonth === currentMonth;

  // Hitung statistik bulan terpilih (terpenuhi, gagal target, streak terpanjang di bulan ini)
  const monthStats = useMemo(() => {
    const days = (data?.days ?? []).filter((d) => d.day <= todayKey);
    let hit = 0;
    let miss = 0;
    let maxRun = 0;
    let run = 0;
    for (const d of days) {
      if (d.state === 'green') {
        hit++;
        run++;
        if (run > maxRun) maxRun = run;
      } else {
        if (!(isCurrentMonth && d.day === todayKey)) {
          miss++;
        }
        run = 0;
      }
    }
    return { hit, miss, maxRun };
  }, [data?.days, isCurrentMonth, todayKey]);

  const chainInfo = useMemo(() => {
    const days = data?.days ?? [];
    if (isCurrentMonth) {
      const map = new Map(days.map((d) => [d.day, d.state]));
      const out: StreakDay[] = [];
      for (let i = 6; i >= 1; i--) {
        const dt = new Date();
        dt.setDate(dt.getDate() - i);
        const key = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
        const st = map.get(key);
        out.push(st === 'green' ? 'done' : st === 'yellow' ? 'frozen' : 'missed');
      }
      const todayDone = map.get(todayKey) === 'green';
      return { history: out, todayDone, date: todayKey };
    }
    // Past month: tampilkan 7 hari terakhir yang tercatat pada bulan tersebut
    const recorded = days.filter((d) => d.day <= todayKey);
    const tail = recorded.slice(-7);
    const last = tail[tail.length - 1];
    const hist: StreakDay[] = tail.slice(0, -1).map((d) => (d.state === 'green' ? 'done' : d.state === 'yellow' ? 'frozen' : 'missed'));
    while (hist.length < 6) hist.unshift('missed');
    return {
      history: hist,
      todayDone: last?.state === 'green',
      date: last?.day ?? `${selMonth}-01`,
    };
  }, [data?.days, isCurrentMonth, selMonth, todayKey]);

  const calDays = useMemo(() => {
    const [y, m] = selMonth.split('-').map(Number);
    const dim = new Date(y, m, 0).getDate();
    const firstDow = (new Date(y, m - 1, 1).getDay() + 6) % 7;
    const byDay = new Map((data?.days ?? []).map((d) => [d.day, d]));
    const cells: Array<{ day: number; key: string; state?: string; hemat?: number }> = [];
    for (let i = 1; i <= dim; i++) {
      const key = `${y}-${String(m).padStart(2, '0')}-${String(i).padStart(2, '0')}`;
      const row = byDay.get(key);
      cells.push({ day: i, key, state: row?.state, hemat: row?.hematKwh });
    }
    return { firstDow, cells };
  }, [selMonth, data?.days]);

  const saveGoal = async () => {
    const v = parseFloat(goalDraft.replace(',', '.'));
    if (!selectedDeviceId || !Number.isFinite(v) || v < 5 || v > 10000) {
      toast.error('Target harus 5\u201310.000 kWh');
      throw new Error('bad goal');
    }
    await apiPost('/api/goals', { deviceId: selectedDeviceId, monthlyKwh: v });
    toast.success('Target bulanan diperbarui');
    setMenuOpen(false);
    load();
  };

  if (!selectedDeviceId) {
    return (
      <div className="pb-card p-10 text-center text-sm text-muted-foreground">
        Belum ada perangkat untuk menampilkan streak dan kalender.
      </div>
    );
  }
  if (!data) {
    return <div className="h-64 rounded-xl bg-accent animate-pulse" />;
  }

  const dailyTarget = Math.max(0.1, data.dailyTargetKwh);
  const deficit = Math.max(0, dailyTarget - data.todayHematKwh);
  const todayRatio = Math.min(1, data.todayHematKwh / dailyTarget);
  const heroStreak = isCurrentMonth ? data.streak : monthStats.maxRun;

  const progressLeft = isCurrentMonth
    ? `Hari ini: ${fmtKwh(data.todayHematKwh)} / ${fmtKwh(dailyTarget)} kWh`
    : `Bulan ${selMonth}: ${monthStats.hit} hari terpenuhi`;
  const progressRight = isCurrentMonth
    ? deficit > 0.05
      ? `Kurang ${fmtKwh(deficit)} kWh lagi`
      : 'Target hari ini menyala!'
    : `${monthStats.miss} hari belum capai target`;
  const progressBarRatio = isCurrentMonth
    ? todayRatio
    : monthStats.hit + monthStats.miss > 0
      ? monthStats.hit / (monthStats.hit + monthStats.miss)
      : 0;

  return (
    <div className="space-y-4 fade-up">
      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        {/* Card Streak mentok kiri atas tanpa judul 'Streak harian' dan tanpa 'Best 25' */}
        <div className="pb-card relative p-5">
          {/* Pojok kanan atas: ikon info cara kerja streak (hover/click) + menu ubah target */}
          <div className="absolute right-4 top-4 z-20 flex items-center gap-1">
            <div
              className="relative"
              onMouseEnter={() => setInfoOpen(true)}
              onMouseLeave={() => setInfoOpen(false)}
            >
              <button
                type="button"
                aria-label="Cara kerja streak"
                onClick={() => setInfoOpen((v) => !v)}
                className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <HelpCircle className="h-4 w-4" />
              </button>
              {infoOpen && (
                <div className="absolute right-0 top-full z-40 mt-1.5 w-72 rounded-xl border border-border bg-popover p-3 text-[11.5px] leading-relaxed text-popover-foreground shadow-xl">
                  <div className="font-semibold text-foreground mb-1">Cara Kerja Streak Harian</div>
                  <p className="text-muted-foreground">
                    Streak otomatis menyala setiap hari jika penghematan kWh Anda mencapai{' '}
                    <strong className="text-foreground">Target Harian</strong> (Target Bulanan {'\u00f7'} 30).
                    Hari berjalan tetap terbuka s/d 23:59 WIB tanpa memutus streak kemarin.
                  </p>
                </div>
              )}
            </div>

            <div className="relative">
              <button
                type="button"
                aria-label="Atur target bulanan"
                onClick={() => {
                  setGoalDraft(String(Math.round(data.goalKwh)));
                  setMenuOpen((v) => !v);
                }}
                className="grid h-7 w-7 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                <MoreHorizontal className="h-4 w-4" />
              </button>
              {menuOpen && (
                <>
                  <button type="button" aria-label="Tutup" className="fixed inset-0 z-30" onClick={() => setMenuOpen(false)} />
                  <div className="absolute right-0 top-full z-40 mt-1 w-56 rounded-xl border border-border bg-card p-3 shadow-lg space-y-2">
                    <label className="text-[11px] font-semibold text-muted-foreground">Target Bulanan (kWh)</label>
                    <input type="number" value={goalDraft} onChange={(e) => setGoalDraft(e.target.value)} className="w-full rounded-md border border-border bg-background px-2 py-1.5 text-sm" />
                    <ActionButton size="sm" icon={<Save className="h-3.5 w-3.5" />} labels={{ idle: 'Simpan', pending: 'Menyimpan', success: 'Tersimpan', error: 'Gagal' }} action={saveGoal} />
                  </div>
                </>
              )}
            </div>
          </div>

          <StreakChain
            title={isCurrentMonth ? 'Streak hemat target harian' : `Rekap streak bulan ${selMonth}`}
            history={chainInfo.history}
            today={chainInfo.todayDone}
            streakCount={heroStreak}
            date={chainInfo.date}
            locale="id-ID"
            showAction={false}
            borderless
            progressLeft={progressLeft}
            progressRight={progressRight}
            progressRatio={progressBarRatio}
          />

          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-border/60 pt-3 text-center">
            {isCurrentMonth ? (
              <>
                <div><div className="stat-num text-sm font-bold">{data.streak} hari</div><div className="text-[10px] text-muted-foreground">Streak saat ini</div></div>
                <div><div className="stat-num text-sm font-bold">{monthStats.hit} hari</div><div className="text-[10px] text-muted-foreground">Terpenuhi bulan ini</div></div>
                <div><div className="stat-num text-sm font-bold">{fmtKwh(data.dailyTargetKwh)} kWh</div><div className="text-[10px] text-muted-foreground">Target harian</div></div>
              </>
            ) : (
              <>
                <div><div className="stat-num text-sm font-bold">{monthStats.maxRun} hari</div><div className="text-[10px] text-muted-foreground">Streak terpanjang</div></div>
                <div><div className="stat-num text-sm font-bold text-emerald-500">{monthStats.hit} hari</div><div className="text-[10px] text-muted-foreground">Memenuhi target</div></div>
                <div><div className="stat-num text-sm font-bold text-amber-500">{monthStats.miss} hari</div><div className="text-[10px] text-muted-foreground">Tidak memenuhi</div></div>
              </>
            )}
          </div>
        </div>

        {/* Ringkasan Kalender 12 Bulan (klik untuk ganti bulan) */}
        <div className="pb-card p-5">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <CalendarDays className="h-4 w-4 text-energy" /> Kalender tahunan ({selMonth.slice(0, 4)})
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {MONTH_SHORT.map((name, idx) => {
              const mStr = `${selMonth.slice(0, 4)}-${String(idx + 1).padStart(2, '0')}`;
              const mRow = yearData?.months.find((x) => x.month === mStr);
              const active = selMonth === mStr;
              return (
                <button
                  key={mStr}
                  type="button"
                  onClick={() => setSelMonth(mStr)}
                  aria-label={`${name} ${selMonth.slice(0, 4)}`}
                  className={cn(
                    'rounded-xl border p-2 text-left transition',
                    active ? 'border-foreground bg-accent' : 'border-border/70 hover:bg-accent/50',
                  )}
                >
                  <div className="text-[11px] font-semibold">{name}</div>
                  <div className="mt-1.5 grid grid-cols-7 gap-[3px] w-fit">
                    {Array.from({ length: 28 }, (_, di) => {
                      const ch = mRow?.days[di] ?? ' ';
                      return (
                        <span
                          key={di}
                          className={cn(
                            'h-1.5 w-1.5 rounded-full',
                            ch === 'g' ? 'bg-emerald-500' : ch === 'y' ? 'bg-amber-400' : ch === 'r' ? 'bg-rose-400/50' : 'bg-muted-foreground/20',
                          )}
                        />
                      );
                    })}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Kalender streak bulanan */}
      <div className="pb-card p-5">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Flame className="h-4 w-4 text-solar" /> Kalender streak {'\u2014'} {selMonth}
          </div>
          <div className="stat-num text-xs text-amber-500 bg-amber-500/10 rounded-full px-2.5 py-0.5 font-semibold">
            {fmtKwh(data.monthTotalKwh)} / {fmtKwh(data.goalKwh)} kWh
          </div>
        </div>
        <div className="grid grid-cols-7 gap-1.5 text-center text-[11px] font-semibold text-muted-foreground mb-1">
          {['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map((d) => <div key={d}>{d}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-1.5">
          {Array.from({ length: calDays.firstDow }, (_, i) => <div key={`e-${i}`} />)}
          {calDays.cells.map((c) => (
            <div
              key={c.key}
              className={cn(
                'flex flex-col items-center justify-center rounded-xl border py-2 text-xs',
                c.state === 'green'
                  ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-400 font-bold'
                  : c.state === 'yellow'
                    ? 'border-amber-500/40 bg-amber-500/10 text-amber-400'
                    : c.state === 'red'
                      ? 'border-rose-500/25 bg-rose-500/5 text-muted-foreground'
                      : 'border-border/50 text-muted-foreground/70',
              )}
              title={c.hemat != null ? `${c.key}: ${fmtKwh(c.hemat)} kWh` : c.key}
            >
              <span>{c.day}</span>
              {c.hemat != null && c.hemat > 0 && <span className="text-[9px] stat-num opacity-80">{fmtKwh(c.hemat)}</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

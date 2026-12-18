import { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Flame, MoreHorizontal, Save } from 'lucide-react';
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

export function ProgressPage() {
  const { selectedDeviceId } = useApp();
  const [selMonth, setSelMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [data, setData] = useState<GoalsData | null>(null);
  const [yearData, setYearData] = useState<YearData | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [goalDraft, setGoalDraft] = useState('30');

  const load = () => {
    if (!selectedDeviceId) return;
    apiGet<GoalsData>(`/api/goals?deviceId=${selectedDeviceId}&month=${selMonth}`).then(setData).catch(() => {});
  };

  useEffect(() => { load(); }, [selectedDeviceId, selMonth]);
  useEffect(() => {
    if (!selectedDeviceId) return;
    apiGet<YearData>(`/api/goals/year?deviceId=${selectedDeviceId}&year=${selMonth.slice(0, 4)}`)
      .then(setYearData)
      .catch(() => setYearData(null));
  }, [selectedDeviceId, selMonth.slice(0, 4)]);

  const todayKey = new Date().toISOString().slice(0, 10);
  const chainHistory: StreakDay[] = useMemo(() => {
    const map = new Map((data?.days ?? []).map((d) => [d.day, d.state]));
    const out: StreakDay[] = [];
    for (let i = 6; i >= 1; i--) {
      const dt = new Date();
      dt.setDate(dt.getDate() - i);
      const key = dt.toISOString().slice(0, 10);
      const st = map.get(key);
      out.push(st === 'green' ? 'done' : st === 'yellow' ? 'frozen' : 'missed');
    }
    return out;
  }, [data?.days]);

  const todayDone = (data?.days ?? []).find((d) => d.day === todayKey)?.state === 'green';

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
      toast.error('Target harus 5–10.000 kWh');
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

  return (
    <div className="space-y-4 fade-up">
      {/* Khusus Streak & Kalender Streak (tanpa Lencana / Badge popup!) */}
      <div className="grid gap-4 lg:grid-cols-[1.2fr_1fr]">
        <div className="pb-card p-5">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Flame className="h-4 w-4 text-solar" /> Streak harian
            </div>
            <div className="relative">
              <button type="button" onClick={() => { setGoalDraft(String(Math.round(data.goalKwh))); setMenuOpen((v) => !v); }} className="grid h-7 w-7 place-items-center rounded-full hover:bg-accent">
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
            title="Streak hemat target harian"
            history={chainHistory}
            today={todayDone}
            best={Math.max(data.bestStreak, data.streak)}
            date={todayKey}
            locale="id-ID"
            showAction={false}
            borderless
          />
          <div className="mt-4 grid grid-cols-3 gap-2 border-t border-border/60 pt-3 text-center">
            <div><div className="stat-num text-sm font-bold">{data.streak} hari</div><div className="text-[10px] text-muted-foreground">Streak saat ini</div></div>
            <div><div className="stat-num text-sm font-bold">{data.bestStreak} hari</div><div className="text-[10px] text-muted-foreground">Terbaik</div></div>
            <div><div className="stat-num text-sm font-bold">{fmtKwh(data.dailyTargetKwh)} kWh</div><div className="text-[10px] text-muted-foreground">Target harian</div></div>
          </div>
        </div>

        {/* Ringkasan Kalender 12 Bulan (klik untuk ganti bulan) */}
        <div className="pb-card p-5">
          <div className="flex items-center justify-between mb-3">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <CalendarDays className="h-4 w-4 text-energy" /> Kalender tahunan ({selMonth.slice(0, 4)})
            </div>
          </div>
          <div className="grid grid-cols-4 gap-2">
            {MONTH_SHORT.map((mName, idx) => {
              const ym = `${selMonth.slice(0, 4)}-${String(idx + 1).padStart(2, '0')}`;
              const mo = yearData?.months.find((x) => x.month === ym);
              const chars = (mo?.days ?? '').split('');
              return (
                <button
                  key={ym}
                  type="button"
                  onClick={() => setSelMonth(ym)}
                  aria-label={`${mName} ${selMonth.slice(0, 4)}`}
                  className={cn(
                    'rounded-xl border p-2 text-left transition',
                    selMonth === ym ? 'border-foreground bg-accent/60' : 'border-border/50 hover:bg-accent/30',
                  )}
                >
                  <div className="text-[10px] font-semibold mb-1.5 text-center">{mName}</div>
                  <div className="grid grid-cols-7 gap-0.5">
                    {Array.from({ length: 31 }, (_, i) => {
                      const c = chars[i];
                      const cls = c === 'g' ? 'bg-emerald-500' : c === 'y' ? 'bg-amber-400' : c === 'm' ? 'bg-zinc-500/50' : 'bg-muted/50';
                      return <span key={i} className={`h-1.5 w-1.5 rounded-full ${cls}`} />;
                    })}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Kalender Streak Bulanan Detail */}
      <div className="pb-card p-5">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Flame className="h-4 w-4 text-solar" /> Kalender streak — {selMonth}
          </div>
          <span className="rounded-full bg-amber-500/15 px-2.5 py-0.5 text-xs font-semibold text-amber-400">
            {fmtKwh(data.monthTotalKwh)} / {fmtKwh(data.goalKwh)} kWh
          </span>
        </div>

        <div className="grid grid-cols-7 gap-2 text-center text-[11px] font-semibold text-muted-foreground mb-2">
          {['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'].map((d) => <div key={d}>{d}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-2 text-center">
          {Array.from({ length: calDays.firstDow }, (_, i) => <div key={`e-${i}`} />)}
          {calDays.cells.map((c) => (
            <div
              key={c.key}
              title={c.hemat != null ? `${c.key}: ${fmtKwh(c.hemat)} kWh` : c.key}
              className={cn(
                'flex flex-col items-center justify-center rounded-xl py-2 text-xs stat-num border',
                c.state === 'green' ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-400 font-bold'
                  : c.state === 'yellow' ? 'border-amber-500/50 bg-amber-500/15 text-amber-400 font-semibold'
                  : 'border-border/40 bg-muted/20 text-muted-foreground',
              )}
            >
              <span>{c.day}</span>
              {c.hemat != null && <span className="text-[9px] opacity-80">{fmtKwh(c.hemat)}</span>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

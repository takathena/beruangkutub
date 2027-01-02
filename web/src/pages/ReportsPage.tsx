import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Download, FileBarChart2, Flame, GitCompare, Send } from 'lucide-react';
import { ButtonGroup } from '@/components/hairline/button-group';
import { UiSelect } from '@/components/UiSelect';
import { EChartBox } from '@/components/EChartBox';
import { ProgressPage } from '@/pages/ProgressPage';
import { apiGet, apiPost, fmtKwh2, fmtRp } from '@/lib/api';
import { useApp } from '@/lib/store';
import type { EChartsCoreOption } from 'echarts/core';
import { toast } from 'sonner';

type ReportRow = {
  label: string;
  pvKwh: number;
  loadKwh: number;
  battChargeKwh: number;
  battDischargeKwh: number;
  gridImportKwh: number;
  hematKwh: number;
  hematRp: number;
};

type ReportData = {
  device: { id: string; name: string };
  period: 'hourly' | 'daily' | 'monthly';
  month: string;
  day: string;
  months: string[];
  rate: number;
  summary: { pvKwh: number; loadKwh: number; gridImportKwh: number; hematKwh: number; hematRp: number };
  rows: ReportRow[];
};

type CompareData = {
  current: { month: string; pvKwh: number; loadKwh: number; gridImportKwh: number; hematKwh: number };
  previous: { month: string; pvKwh: number; loadKwh: number; gridImportKwh: number; hematKwh: number };
  currentDays: Array<{ day: string; pvKwh: number; loadKwh: number; hematKwh: number }>;
  previousDays: Array<{ day: string; pvKwh: number; loadKwh: number; hematKwh: number }>;
};

type SortCol = 'label' | 'pvKwh' | 'loadKwh' | 'battChargeKwh' | 'battDischargeKwh' | 'gridImportKwh' | 'hematKwh';

function fmtMonthLabel(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  return new Intl.DateTimeFormat('id-ID', { month: 'long', year: 'numeric' }).format(new Date(y, m - 1, 1));
}

function buildRecentDays(): Array<{ value: string; label: string }> {
  const out: Array<{ value: string; label: string }> = [];
  for (let i = 0; i < 3; i++) {
    const dt = new Date();
    dt.setDate(dt.getDate() - i);
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const d = String(dt.getDate()).padStart(2, '0');
    const val = `${y}-${m}-${d}`;
    const tag = i === 0 ? 'Hari ini' : i === 1 ? 'Kemarin' : '2 hari lalu';
    out.push({ value: val, label: `${tag} (${d}/${m}/${y})` });
  }
  return out;
}

export function ReportsPage() {
  const { selectedDeviceId, session, dark } = useApp();
  const [section, setSection] = useState<'progress' | 'report' | 'compare'>('report');
  const [period, setPeriod] = useState<'hourly' | 'daily' | 'monthly'>('daily');
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [rep, setRep] = useState<ReportData | null>(null);
  const [knownMonths, setKnownMonths] = useState<string[]>([]);

  const [sortCol, setSortCol] = useState<SortCol>('label');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');

  const [vsMonth, setVsMonth] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return d.toISOString().slice(0, 7);
  });
  const [cmp, setCmp] = useState<CompareData | null>(null);

  const dayOptions = useMemo(() => buildRecentDays(), []);

  useEffect(() => {
    if (!selectedDeviceId) return;
    apiGet<ReportData>(`/api/reports?deviceId=${selectedDeviceId}&period=${period}&month=${month}&day=${day}`)
      .then((res) => {
        setRep(res);
        if (res.months?.length) setKnownMonths(res.months);
      })
      .catch(() => setRep(null));
  }, [selectedDeviceId, period, month, day]);

  useEffect(() => {
    if (!selectedDeviceId || section !== 'compare') return;
    apiGet<CompareData>(`/api/compare?deviceId=${selectedDeviceId}&month=${month}&vs=${vsMonth}`)
      .then(setCmp)
      .catch(() => setCmp(null));
  }, [selectedDeviceId, section, month, vsMonth]);

  const monthOptions = useMemo(() => {
    const base = new Set<string>(knownMonths.length ? knownMonths : rep?.months ?? []);
    base.add(month);
    base.add(vsMonth);
    const list = Array.from(base).filter(Boolean).sort().reverse();
    return list.map((ym) => ({ value: ym, label: fmtMonthLabel(ym) }));
  }, [knownMonths, rep?.months, month, vsMonth]);

  const rate = rep?.rate || session?.rateRpPerKwh || 1444.7;

  const sortedRows = useMemo(() => {
    const arr = [...(rep?.rows ?? [])];
    arr.sort((a, b) => {
      const va = a[sortCol];
      const vb = b[sortCol];
      if (typeof va === 'string' && typeof vb === 'string') {
        return sortDir === 'asc' ? va.localeCompare(vb) : vb.localeCompare(va);
      }
      return sortDir === 'asc' ? Number(va) - Number(vb) : Number(vb) - Number(va);
    });
    return arr;
  }, [rep?.rows, sortCol, sortDir]);

  const toggleSort = (col: SortCol) => {
    if (sortCol === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortCol(col);
      setSortDir(col === 'label' ? 'asc' : 'desc');
    }
  };

  const renderSortIcon = (col: SortCol) => {
    if (sortCol !== col) return <ArrowUpDown className="inline h-3 w-3 ml-1 opacity-45" />;
    return sortDir === 'asc'
      ? <ArrowUp className="inline h-3 w-3 ml-1 text-primary" />
      : <ArrowDown className="inline h-3 w-3 ml-1 text-primary" />;
  };

  const sendTelegram = async () => {
    if (!selectedDeviceId) return;
    try {
      const r = await apiPost<{ delivered: boolean; reason: string }>('/api/report/send', { deviceId: selectedDeviceId, month });
      toast.info(r.delivered ? 'Laporan terkirim ke Telegram' : `Info: ${r.reason}`);
    } catch {
      toast.error('Gagal mengirim laporan');
    }
  };

  const txtColor = dark ? '#e4e4e7' : '#27272a';
  const axisColor = dark ? '#a1a1aa' : '#52525b';
  const gridLineColor = dark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';

  const reportChartOpt: EChartsCoreOption = useMemo(() => {
    const rows = rep?.rows ?? [];
    return {
      grid: { left: 42, right: 16, top: 38, bottom: 28 },
      legend: { data: ['PV (kWh)', 'Beban (kWh)', 'PLN (kWh)', 'Hemat (kWh)'], top: 0, textStyle: { color: txtColor, fontSize: 11.5 } },
      xAxis: { type: 'category', data: rows.map((r) => (period === 'hourly' ? r.label.slice(11) : r.label)), axisLabel: { color: axisColor, fontSize: 11 } },
      yAxis: { type: 'value', name: 'kWh', nameTextStyle: { color: axisColor, fontSize: 10 }, axisLabel: { color: axisColor, fontSize: 11 }, splitLine: { lineStyle: { color: gridLineColor } } },
      series: [
        { name: 'PV (kWh)', type: 'bar', itemStyle: { color: '#ffb110' }, data: rows.map((r) => r.pvKwh) },
        { name: 'Beban (kWh)', type: 'bar', itemStyle: { color: '#35c24f' }, data: rows.map((r) => r.loadKwh) },
        { name: 'PLN (kWh)', type: 'bar', itemStyle: { color: '#4b9be6' }, data: rows.map((r) => r.gridImportKwh) },
        { name: 'Hemat (kWh)', type: 'line', smooth: true, itemStyle: { color: '#10b981' }, data: rows.map((r) => r.hematKwh) },
      ],
    };
  }, [rep, period, txtColor, axisColor, gridLineColor]);

  const compareChartOpt: EChartsCoreOption = useMemo(() => {
    if (!cmp) return {};
    const curDays = cmp.currentDays ?? [];
    const prevDays = cmp.previousDays ?? [];
    const maxLen = Math.max(curDays.length, prevDays.length, 1);
    const labels = Array.from({ length: maxLen }, (_, i) => `H-${i + 1}`);
    return {
      grid: { left: 42, right: 16, top: 38, bottom: 28 },
      legend: { data: [`Hemat ${fmtMonthLabel(cmp.current.month)}`, `Hemat ${fmtMonthLabel(cmp.previous.month)}`], top: 0, textStyle: { color: txtColor, fontSize: 11.5 } },
      xAxis: { type: 'category', data: labels, axisLabel: { color: axisColor, fontSize: 11 } },
      yAxis: { type: 'value', name: 'kWh', nameTextStyle: { color: axisColor, fontSize: 10 }, axisLabel: { color: axisColor, fontSize: 11 }, splitLine: { lineStyle: { color: gridLineColor } } },
      series: [
        { name: `Hemat ${fmtMonthLabel(cmp.current.month)}`, type: 'line', smooth: true, itemStyle: { color: '#10b981' }, data: labels.map((_, i) => curDays[i]?.hematKwh ?? null) },
        { name: `Hemat ${fmtMonthLabel(cmp.previous.month)}`, type: 'line', smooth: true, lineStyle: { type: 'dashed' }, itemStyle: { color: '#9d8cff' }, data: labels.map((_, i) => prevDays[i]?.hematKwh ?? null) },
      ],
    };
  }, [cmp, txtColor, axisColor, gridLineColor]);

  if (!selectedDeviceId) {
    return (
      <div className="pb-card p-10 text-center text-sm text-muted-foreground">
        Belum ada perangkat untuk menampilkan laporan.
      </div>
    );
  }

  return (
    <div className="space-y-4 fade-up">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ButtonGroup
          label="Mode Laporan"
          items={[
            { id: 'progress', label: 'Progress', icon: <Flame className="h-3.5 w-3.5" />, active: section === 'progress', onClick: () => setSection('progress') },
            { id: 'report', label: 'Laporan & Ekspor', icon: <FileBarChart2 className="h-3.5 w-3.5" />, active: section === 'report', onClick: () => setSection('report') },
            { id: 'compare', label: 'Perbandingan', icon: <GitCompare className="h-3.5 w-3.5" />, active: section === 'compare', onClick: () => setSection('compare') },
          ]}
        />

        {section === 'report' && (
          <div className="flex flex-wrap items-center gap-2">
            <ButtonGroup
              label="Rentang waktu"
              items={[
                { id: 'hourly', label: 'Hari Ini', active: period === 'hourly', onClick: () => setPeriod('hourly') },
                { id: 'daily', label: 'Bulanan', active: period === 'daily', onClick: () => setPeriod('daily') },
                { id: 'monthly', label: 'Tahunan', active: period === 'monthly', onClick: () => setPeriod('monthly') },
              ]}
            />
            {period === 'hourly' && (
              <UiSelect
                ariaLabel="Pilih hari"
                value={day}
                onChange={setDay}
                className="!w-52 h-9 rounded-full bg-card text-xs font-medium"
                options={dayOptions}
              />
            )}
            {period === 'daily' && (
              <UiSelect
                ariaLabel="Pilih bulan"
                value={month}
                onChange={setMonth}
                className="!w-44 h-9 rounded-full bg-card text-xs font-medium"
                options={monthOptions}
              />
            )}
            <a
              href={`/api/export?deviceId=${encodeURIComponent(selectedDeviceId)}&period=${period}&month=${encodeURIComponent(month)}&day=${encodeURIComponent(day)}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-full border border-border bg-card px-3 text-xs font-semibold hover:bg-accent"
            >
              <Download className="h-3.5 w-3.5" /> Ekspor CSV
            </a>
            <button type="button" onClick={() => void sendTelegram()} className="inline-flex h-9 items-center gap-1.5 rounded-full bg-primary px-3 text-xs font-semibold text-primary-foreground">
              <Send className="h-3.5 w-3.5" /> Kirim Telegram
            </button>
          </div>
        )}

        {section === 'compare' && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="text-muted-foreground">Bulan Utama:</span>
            <UiSelect
              ariaLabel="Bulan Utama"
              value={month}
              onChange={setMonth}
              className="!w-44 h-9 rounded-full bg-card text-xs font-medium"
              options={monthOptions}
            />
            <span className="text-muted-foreground">vs:</span>
            <UiSelect
              ariaLabel="Bulan Pembanding"
              value={vsMonth}
              onChange={setVsMonth}
              className="!w-44 h-9 rounded-full bg-card text-xs font-medium"
              options={monthOptions}
            />
          </div>
        )}
      </div>

      {section === 'progress' && <ProgressPage />}

      {section === 'report' && rep && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Total PV</div>
              <div className="stat-num mt-1 text-xl font-bold text-solar">{fmtKwh2(rep.summary.pvKwh)} kWh</div>
              <div className="text-[11px] text-muted-foreground stat-num">Nilai {'\u2248'} {fmtRp(rep.summary.pvKwh * rate)}</div>
            </div>
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Total Beban</div>
              <div className="stat-num mt-1 text-xl font-bold text-battery">{fmtKwh2(rep.summary.loadKwh)} kWh</div>
              <div className="text-[11px] text-muted-foreground stat-num">Nilai {'\u2248'} {fmtRp(rep.summary.loadKwh * rate)}</div>
            </div>
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Impor PLN</div>
              <div className="stat-num mt-1 text-xl font-bold text-energy">{fmtKwh2(rep.summary.gridImportKwh)} kWh</div>
              <div className="text-[11px] text-muted-foreground stat-num">Biaya PLN {'\u2248'} {fmtRp(rep.summary.gridImportKwh * rate)}</div>
            </div>
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Total Hemat</div>
              <div className="stat-num mt-1 text-xl font-bold text-emerald-400">{fmtKwh2(rep.summary.hematKwh)} kWh</div>
              <div className="text-[11px] text-muted-foreground stat-num">{'\u2248'} {fmtRp(rep.summary.hematRp)}</div>
            </div>
          </div>

          <div className="pb-card p-4">
            <EChartBox option={reportChartOpt} height={300} />
          </div>

          <div className="pb-card overflow-x-auto p-4">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/60 text-left text-muted-foreground select-none">
                  <th onClick={() => toggleSort('label')} className="py-2 pr-3 cursor-pointer hover:text-foreground">
                    Periode {renderSortIcon('label')}
                  </th>
                  <th onClick={() => toggleSort('pvKwh')} className="py-2 px-2 text-right cursor-pointer hover:text-foreground">
                    PV {renderSortIcon('pvKwh')}
                  </th>
                  <th onClick={() => toggleSort('loadKwh')} className="py-2 px-2 text-right cursor-pointer hover:text-foreground">
                    Beban {renderSortIcon('loadKwh')}
                  </th>
                  <th onClick={() => toggleSort('battChargeKwh')} className="py-2 px-2 text-right cursor-pointer hover:text-foreground">
                    Charge {renderSortIcon('battChargeKwh')}
                  </th>
                  <th onClick={() => toggleSort('battDischargeKwh')} className="py-2 px-2 text-right cursor-pointer hover:text-foreground">
                    Discharge {renderSortIcon('battDischargeKwh')}
                  </th>
                  <th onClick={() => toggleSort('gridImportKwh')} className="py-2 px-2 text-right cursor-pointer hover:text-foreground">
                    Impor PLN {renderSortIcon('gridImportKwh')}
                  </th>
                  <th onClick={() => toggleSort('hematKwh')} className="py-2 pl-2 text-right cursor-pointer hover:text-foreground">
                    Hemat {renderSortIcon('hematKwh')}
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40 stat-num">
                {sortedRows.map((r) => (
                  <tr key={r.label} className="hover:bg-accent/40">
                    <td className="py-2 pr-3 font-medium">{r.label}</td>
                    <td className="py-2 px-2 text-right">{fmtKwh2(r.pvKwh)} kWh</td>
                    <td className="py-2 px-2 text-right">{fmtKwh2(r.loadKwh)} kWh</td>
                    <td className="py-2 px-2 text-right">{fmtKwh2(r.battChargeKwh)} kWh</td>
                    <td className="py-2 px-2 text-right">{fmtKwh2(r.battDischargeKwh)} kWh</td>
                    <td className="py-2 px-2 text-right">{fmtKwh2(r.gridImportKwh)} kWh</td>
                    <td className="py-2 pl-2 text-right font-semibold text-emerald-400">
                      {fmtKwh2(r.hematKwh)} kWh ({fmtRp(r.hematRp)})
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {section === 'compare' && cmp && (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Hemat {fmtMonthLabel(cmp.current.month)}</div>
              <div className="stat-num mt-1 text-xl font-bold text-emerald-400">{fmtKwh2(cmp.current.hematKwh)} kWh</div>
              <div className="text-[11px] text-muted-foreground stat-num">Penghematan {'\u2248'} {fmtRp(cmp.current.hematKwh * rate)}</div>
            </div>
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Hemat {fmtMonthLabel(cmp.previous.month)}</div>
              <div className="stat-num mt-1 text-xl font-bold">{fmtKwh2(cmp.previous.hematKwh)} kWh</div>
              <div className="text-[11px] text-muted-foreground stat-num">Penghematan {'\u2248'} {fmtRp(cmp.previous.hematKwh * rate)}</div>
            </div>
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Produksi PV ({cmp.current.month} vs {cmp.previous.month})</div>
              <div className="stat-num mt-1 text-sm font-bold text-solar">{fmtKwh2(cmp.current.pvKwh)} vs {fmtKwh2(cmp.previous.pvKwh)} kWh</div>
              <div className="mt-1 text-[11px] text-muted-foreground stat-num">
                Nilai {'\u2248'} {fmtRp(cmp.current.pvKwh * rate)} vs {fmtRp(cmp.previous.pvKwh * rate)}
              </div>
            </div>
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Biaya Grid PLN ({cmp.current.month} vs {cmp.previous.month})</div>
              <div className="stat-num mt-1 text-sm font-bold text-energy">{fmtKwh2(cmp.current.gridImportKwh)} vs {fmtKwh2(cmp.previous.gridImportKwh)} kWh</div>
              <div className="mt-1 text-[11px] text-muted-foreground stat-num">
                Keluar {'\u2248'} {fmtRp(cmp.current.gridImportKwh * rate)} vs {fmtRp(cmp.previous.gridImportKwh * rate)}
              </div>
            </div>
          </div>

          <div className="pb-card p-4">
            <EChartBox option={compareChartOpt} height={320} />
          </div>
        </>
      )}
    </div>
  );
}

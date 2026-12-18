import { useEffect, useMemo, useState } from 'react';
import { Download, Send, FileBarChart2, GitCompare } from 'lucide-react';
import { ButtonGroup } from '@/components/hairline/button-group';
import { EChartBox } from '@/components/EChartBox';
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

export function ReportsPage() {
  const { selectedDeviceId } = useApp();
  const [section, setSection] = useState<'report' | 'compare'>('report');
  const [period, setPeriod] = useState<'hourly' | 'daily' | 'monthly'>('daily');
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [rep, setRep] = useState<ReportData | null>(null);

  const [vsMonth, setVsMonth] = useState(() => {
    const d = new Date();
    d.setMonth(d.getMonth() - 1);
    return d.toISOString().slice(0, 7);
  });
  const [cmp, setCmp] = useState<CompareData | null>(null);

  useEffect(() => {
    if (!selectedDeviceId) return;
    apiGet<ReportData>(`/api/reports?deviceId=${selectedDeviceId}&period=${period}&month=${month}&day=${day}`)
      .then(setRep)
      .catch(() => setRep(null));
  }, [selectedDeviceId, period, month, day]);

  useEffect(() => {
    if (!selectedDeviceId || section !== 'compare') return;
    apiGet<CompareData>(`/api/compare?deviceId=${selectedDeviceId}&month=${month}&vs=${vsMonth}`)
      .then(setCmp)
      .catch(() => setCmp(null));
  }, [selectedDeviceId, section, month, vsMonth]);

  const sendTelegram = async () => {
    if (!selectedDeviceId) return;
    try {
      const r = await apiPost<{ delivered: boolean; reason: string }>('/api/report/send', { deviceId: selectedDeviceId, month });
      toast.info(r.delivered ? 'Laporan terkirim ke Telegram' : `Info: ${r.reason}`);
    } catch {
      toast.error('Gagal mengirim laporan');
    }
  };

  const reportChartOpt: EChartsCoreOption = useMemo(() => {
    const rows = rep?.rows ?? [];
    return {
      grid: { left: 42, right: 16, top: 36, bottom: 28 },
      legend: { data: ['PV (kWh)', 'Beban (kWh)', 'PLN (kWh)', 'Hemat (kWh)'], top: 0 },
      xAxis: { type: 'category', data: rows.map((r) => period === 'hourly' ? r.label.slice(11) : r.label) },
      yAxis: { type: 'value', name: 'kWh', splitLine: { lineStyle: { opacity: 0.15 } } },
      series: [
        { name: 'PV (kWh)', type: 'bar', itemStyle: { color: '#ffb110' }, data: rows.map((r) => r.pvKwh) },
        { name: 'Beban (kWh)', type: 'bar', itemStyle: { color: '#35c24f' }, data: rows.map((r) => r.loadKwh) },
        { name: 'PLN (kWh)', type: 'bar', itemStyle: { color: '#4b9be6' }, data: rows.map((r) => r.gridImportKwh) },
        { name: 'Hemat (kWh)', type: 'line', smooth: true, itemStyle: { color: '#10b981' }, data: rows.map((r) => r.hematKwh) },
      ],
    };
  }, [rep, period]);

  const compareChartOpt: EChartsCoreOption = useMemo(() => {
    if (!cmp) return {};
    const curDays = cmp.currentDays ?? [];
    const prevDays = cmp.previousDays ?? [];
    const maxLen = Math.max(curDays.length, prevDays.length, 1);
    const labels = Array.from({ length: maxLen }, (_, i) => `H-${i + 1}`);
    return {
      grid: { left: 42, right: 16, top: 36, bottom: 28 },
      legend: { data: [`Hemat ${cmp.current.month}`, `Hemat ${cmp.previous.month}`], top: 0 },
      xAxis: { type: 'category', data: labels },
      yAxis: { type: 'value', name: 'kWh', splitLine: { lineStyle: { opacity: 0.15 } } },
      series: [
        { name: `Hemat ${cmp.current.month}`, type: 'line', smooth: true, itemStyle: { color: '#10b981' }, data: labels.map((_, i) => curDays[i]?.hematKwh ?? null) },
        { name: `Hemat ${cmp.previous.month}`, type: 'line', smooth: true, lineStyle: { type: 'dashed' }, itemStyle: { color: '#9d8cff' }, data: labels.map((_, i) => prevDays[i]?.hematKwh ?? null) },
      ],
    };
  }, [cmp]);

  return (
    <div className="space-y-4 fade-up">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <ButtonGroup
          label="Mode Laporan"
          items={[
            { id: 'report', label: 'Laporan & Ekspor', icon: <FileBarChart2 className="h-3.5 w-3.5" />, active: section === 'report', onClick: () => setSection('report') },
            { id: 'compare', label: 'Perbandingan', icon: <GitCompare className="h-3.5 w-3.5" />, active: section === 'compare', onClick: () => setSection('compare') },
          ]}
        />

        {section === 'report' && (
          <div className="flex flex-wrap items-center gap-2">
            <ButtonGroup
              label="Rentang waktu"
              items={[
                { id: 'hourly', label: 'Per Jam', active: period === 'hourly', onClick: () => setPeriod('hourly') },
                { id: 'daily', label: 'Harian', active: period === 'daily', onClick: () => setPeriod('daily') },
                { id: 'monthly', label: 'Bulanan', active: period === 'monthly', onClick: () => setPeriod('monthly') },
              ]}
            />
            {period === 'hourly' && (
              <input type="date" value={day} onChange={(e) => setDay(e.target.value)} className="h-9 rounded-full border border-input bg-card px-3 text-xs" />
            )}
            {period === 'daily' && (
              <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="h-9 rounded-full border border-input bg-card px-3 text-xs" />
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
            <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="h-9 rounded-full border border-input bg-card px-3 text-xs" />
            <span className="text-muted-foreground">vs:</span>
            <input type="month" value={vsMonth} onChange={(e) => setVsMonth(e.target.value)} className="h-9 rounded-full border border-input bg-card px-3 text-xs" />
          </div>
        )}
      </div>

      {section === 'report' && rep && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="pb-card p-4"><div className="text-[11px] uppercase text-muted-foreground">Total PV</div><div className="stat-num mt-1 text-xl font-bold text-solar">{fmtKwh2(rep.summary.pvKwh)} kWh</div></div>
            <div className="pb-card p-4"><div className="text-[11px] uppercase text-muted-foreground">Total Beban</div><div className="stat-num mt-1 text-xl font-bold text-battery">{fmtKwh2(rep.summary.loadKwh)} kWh</div></div>
            <div className="pb-card p-4"><div className="text-[11px] uppercase text-muted-foreground">Impor PLN</div><div className="stat-num mt-1 text-xl font-bold text-energy">{fmtKwh2(rep.summary.gridImportKwh)} kWh</div></div>
            <div className="pb-card p-4"><div className="text-[11px] uppercase text-muted-foreground">Total Hemat</div><div className="stat-num mt-1 text-xl font-bold text-emerald-400">{fmtKwh2(rep.summary.hematKwh)} kWh</div><div className="text-[11px] text-muted-foreground">â‰ˆ {fmtRp(rep.summary.hematRp)}</div></div>
          </div>

          <div className="pb-card p-4">
            <EChartBox option={reportChartOpt} height={300} />
          </div>

          <div className="pb-card overflow-x-auto p-4">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border/60 text-left text-muted-foreground">
                  <th className="py-2 pr-3">Periode</th>
                  <th className="py-2 px-2 text-right">PV</th>
                  <th className="py-2 px-2 text-right">Beban</th>
                  <th className="py-2 px-2 text-right">PLN</th>
                  <th className="py-2 px-2 text-right">Hemat</th>
                  <th className="py-2 pl-2 text-right">Estimasi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border/40 stat-num">
                {rep.rows.map((r) => (
                  <tr key={r.label}>
                    <td className="py-2 pr-3 font-medium">{r.label}</td>
                    <td className="py-2 px-2 text-right">{fmtKwh2(r.pvKwh)}</td>
                    <td className="py-2 px-2 text-right">{fmtKwh2(r.loadKwh)}</td>
                    <td className="py-2 px-2 text-right">{fmtKwh2(r.gridImportKwh)}</td>
                    <td className="py-2 px-2 text-right text-emerald-400">{fmtKwh2(r.hematKwh)}</td>
                    <td className="py-2 pl-2 text-right">{fmtRp(r.hematRp)}</td>
                  </tr>
                ))}
                {rep.rows.length === 0 && (
                  <tr><td colSpan={6} className="py-8 text-center text-muted-foreground">Belum ada data di rentang ini.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {section === 'compare' && cmp && (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Hemat {cmp.current.month}</div>
              <div className="stat-num mt-1 text-xl font-bold text-emerald-400">{fmtKwh2(cmp.current.hematKwh)} kWh</div>
            </div>
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">Hemat {cmp.previous.month}</div>
              <div className="stat-num mt-1 text-xl font-bold">{fmtKwh2(cmp.previous.hematKwh)} kWh</div>
            </div>
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">PV {cmp.current.month} vs {cmp.previous.month}</div>
              <div className="stat-num mt-1 text-sm font-bold">{fmtKwh2(cmp.current.pvKwh)} vs {fmtKwh2(cmp.previous.pvKwh)} kWh</div>
            </div>
            <div className="pb-card p-4">
              <div className="text-[11px] uppercase text-muted-foreground">PLN {cmp.current.month} vs {cmp.previous.month}</div>
              <div className="stat-num mt-1 text-sm font-bold">{fmtKwh2(cmp.current.gridImportKwh)} vs {fmtKwh2(cmp.previous.gridImportKwh)} kWh</div>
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

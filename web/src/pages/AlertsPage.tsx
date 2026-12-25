import { useEffect, useMemo, useState } from 'react';
import { Bell, Inbox, Info, AlertTriangle, OctagonAlert, CheckCheck, Send, Check, MonitorSmartphone } from 'lucide-react';
import { ButtonGroup } from '@/components/hairline/button-group';
import { SwipeActions } from '@/components/hairline/swipe-actions';
import { apiGet, apiPost, fmtDateTime, timeAgo } from '@/lib/api';
import { useApp } from '@/lib/store';
import { toast } from 'sonner';

type AlertRow = {
  id: string;
  deviceId: string;
  deviceName: string;
  type: string;
  severity: 'info' | 'warning' | 'critical';
  message: string;
  ts: string;
  readAt: string | null;
  delivered: boolean;
};
type Filter = 'all' | 'unread' | 'info' | 'warning' | 'critical';

const TYPE_LABELS: Record<string, string> = {
  fault: 'Fault inverter',
  warning: 'Peringatan inverter',
  low_soc: 'Baterai lemah',
  high_temp: 'Suhu inverter tinggi',
  over_load: 'Beban berlebih',
  device_offline: 'Gateway offline',
  device_expired: 'Masa aktif berakhir',
  setting_changed: 'Pengaturan diubah',
  test: 'Alert uji',
};

export function AlertsPage() {
  const { setSelectedDeviceId, setView, bumpRefresh } = useApp();
  const [alerts, setAlerts] = useState<AlertRow[] | null>(null);
  const [filter, setFilter] = useState<Filter>('all');

  const load = () => {
    apiGet<{ alerts: AlertRow[] }>('/api/alerts?limit=100')
      .then((d) => setAlerts(d.alerts ?? []))
      .catch(() => setAlerts([]));
  };

  useEffect(() => {
    load();
    const iv = window.setInterval(load, 20000);
    return () => clearInterval(iv);
  }, []);

  const markAll = async () => {
    await apiPost('/api/alerts', { action: 'readAll' }).catch(() => {});
    load();
    bumpRefresh();
  };

  const markOne = async (id: string) => {
    await apiPost('/api/alerts', { action: 'read', id }).catch(() => {});
    setAlerts((prev) => prev ? prev.map((a) => (a.id === id ? { ...a, readAt: new Date().toISOString() } : a)) : prev);
    bumpRefresh();
  };

  const sendTest = async () => {
    try {
      const r = await apiPost<{ delivered: boolean; reason: string }>('/api/alerts', { action: 'test' });
      toast.info(r.delivered ? 'Alert uji terkirim ke Telegram' : `Alert uji disimpan (${r.reason})`);
      load();
      bumpRefresh();
    } catch {
      toast.error('Gagal mengirim alert uji');
    }
  };

  const filtered = useMemo(() => {
    if (!alerts) return [];
    return alerts.filter((a) => (filter === 'all' ? true : filter === 'unread' ? !a.readAt : a.severity === filter));
  }, [alerts, filter]);

  return (
    <div className="space-y-4 fade-up">
      {/* TANPA 3 card statistik atas — langsung floating sticky ButtonGroup bar saat di-scroll */}
      <div className="sticky top-[70px] z-30 flex justify-center pointer-events-none">
        <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2">
          <ButtonGroup
            label="Filter peringatan"
            items={[
              { id: 'all', label: 'Semua', icon: <Bell className="h-3.5 w-3.5" />, active: filter === 'all', onClick: () => setFilter('all') },
              { id: 'unread', label: 'Baru', icon: <Inbox className="h-3.5 w-3.5" />, active: filter === 'unread', onClick: () => setFilter('unread') },
              { id: 'info', label: 'Info', icon: <Info className="h-3.5 w-3.5" />, active: filter === 'info', onClick: () => setFilter('info') },
              { id: 'warning', label: 'Peringatan', icon: <AlertTriangle className="h-3.5 w-3.5" />, active: filter === 'warning', onClick: () => setFilter('warning') },
              { id: 'critical', label: 'Kritis', icon: <OctagonAlert className="h-3.5 w-3.5" />, active: filter === 'critical', onClick: () => setFilter('critical') },
            ]}
          />
          <ButtonGroup
            label="Aksi peringatan"
            items={[
              { id: 'readAll', label: 'Tandai semua dibaca', icon: <CheckCheck className="h-3.5 w-3.5" />, onClick: () => void markAll() },
              { id: 'test', label: 'Kirim alert uji', icon: <Send className="h-3.5 w-3.5" />, onClick: () => void sendTest() },
            ]}
          />
        </div>
      </div>

      {!alerts ? (
        <div className="space-y-2">{[0, 1, 2, 3].map((i) => <div key={i} className="h-16 rounded-xl bg-accent animate-pulse" />)}</div>
      ) : filtered.length === 0 ? (
        <div className="pb-card grid place-items-center py-20 text-center">
          <Inbox className="h-10 w-10 text-muted-foreground/40" />
          <p className="mt-3 text-sm text-muted-foreground">Belum ada peringatan di kategori ini.</p>
        </div>
      ) : (
        <div className="pb-card overflow-hidden rounded-[12px]">
          {filtered.map((a) => {
            const unread = !a.readAt;
            const Icon = a.severity === 'critical' ? OctagonAlert : a.severity === 'warning' ? AlertTriangle : Info;
            const tone = a.severity === 'critical' ? 'var(--destructive)' : a.severity === 'warning' ? 'var(--solar)' : 'var(--battery)';
            return (
              <SwipeActions
                key={a.id}
                label={`${TYPE_LABELS[a.type] ?? a.type} — ${a.deviceName}`}
                meta={<span title={fmtDateTime(a.ts)}>{timeAgo(a.ts)}</span>}
                leading={unread ? [{ id: 'read', label: 'Tandai dibaca', icon: <Check className="h-4 w-4" />, tone: 'primary', onAction: () => markOne(a.id) }] : []}
                trailing={[{ id: 'open', label: 'Buka perangkat', icon: <MonitorSmartphone className="h-4 w-4" />, onAction: () => { setSelectedDeviceId(a.deviceId); setView('devices'); } }]}
              >
                <div className={`flex items-start gap-3 ${unread ? '' : 'opacity-60'}`}>
                  <div className="mt-0.5 grid h-9 w-9 shrink-0 place-items-center rounded-xl" style={{ background: `color-mix(in oklab, ${tone} 14%, transparent)`, color: tone }}>
                    <Icon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">{TYPE_LABELS[a.type] ?? a.type}</span>
                      {unread && <span className="rounded-full bg-primary px-2 py-0.5 text-[10px] font-bold text-primary-foreground">baru</span>}
                      <span className="text-[11px] text-muted-foreground">{a.deviceName}</span>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">{a.message}</p>
                    {a.delivered && (
                      <div className="mt-1 text-[10px] text-muted-foreground inline-flex items-center gap-1">
                        <Bell className="h-2.5 w-2.5" /> Terkirim ke Telegram
                      </div>
                    )}
                  </div>
                </div>
              </SwipeActions>
            );
          })}
        </div>
      )}
    </div>
  );
}

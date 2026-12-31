import { useEffect, useState, type ReactNode } from 'react';
import {
  LayoutDashboard, Cpu, Bell, FileBarChart2, Shield, Settings as SettingsIcon,
  Sun, Moon, LogOut, PanelLeftClose, PanelLeftOpen, Menu, X, UserCheck, BatteryCharging,
} from 'lucide-react';
import { BearLogo } from '@/components/DeviceVisuals';
import { apiGet, apiPost, cn } from '@/lib/api';
import { UiSelect } from '@/components/UiSelect';
import { useApp, type NavView } from '@/lib/store';
import type { ViewportMode } from '@/hooks/useViewportMode';
import { toast } from 'sonner';

interface NavDef {
  key: NavView;
  label: string;
  icon: typeof LayoutDashboard;
  adminOnly?: boolean;
  batteryOnly?: boolean;
}

const NAV_ITEMS: NavDef[] = [
  { key: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { key: 'battery', label: 'Baterai', icon: BatteryCharging, batteryOnly: true },
  { key: 'devices', label: 'Perangkat', icon: Cpu },
  { key: 'alerts', label: 'Notifikasi', icon: Bell },
  { key: 'reports', label: 'Laporan', icon: FileBarChart2 },
  { key: 'admin', label: 'Admin', icon: Shield, adminOnly: true },
  { key: 'settings', label: 'Pengaturan', icon: SettingsIcon },
];

function useUnreadAlerts(enabled: boolean) {
  const [unread, setUnread] = useState(0);
  const { refreshTick } = useApp();
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const load = () =>
      apiGet<{ unread: number }>('/api/alerts?count=1')
        .then((d) => { if (alive) setUnread(d.unread ?? 0); })
        .catch(() => {});
    load();
    const iv = window.setInterval(load, 30000);
    return () => { alive = false; window.clearInterval(iv); };
  }, [enabled, refreshTick]);
  return unread;
}

function ImpersonateBanner() {
  const { session, loadBootstrap, setView } = useApp();
  if (!session?.impersonated) return null;
  const stop = async () => {
    try {
      await apiPost('/api/admin/impersonate-stop');
      await loadBootstrap();
      setView('admin');
      toast.success('Kembali ke akun admin');
    } catch {
      toast.error('Gagal keluar mode bantuan');
    }
  };
  return (
    <div className="flex items-center justify-between gap-2 border-b border-amber-500/30 bg-amber-500/15 px-4 py-2 text-xs text-amber-200">
      <span className="inline-flex items-center gap-2 font-medium">
        <UserCheck className="h-3.5 w-3.5" />
        Mode Bantuan (Baca-Saja) sebagai <strong>{session.name}</strong> ({session.email})
      </span>
      <button type="button" onClick={() => void stop()} className="rounded-lg border border-amber-400/40 px-2.5 py-1 text-[11px] font-semibold hover:bg-amber-500/20">
        Keluar Mode Bantuan
      </button>
    </div>
  );
}

function visibleNavItems(session: { role?: string } | null, devices: Array<{ deviceType?: string }>) {
  const hasBattery = devices.some((d) => d.deviceType === 'battery') || session?.role === 'admin';
  return NAV_ITEMS.filter((i) => (!i.adminOnly || session?.role === 'admin') && (!i.batteryOnly || hasBattery));
}

function DeviceSelect({ compact = false }: { compact?: boolean }) {
  const { devices, selectedDeviceId, setSelectedDeviceId } = useApp();
  const inverters = devices.filter((d) => d.deviceType !== 'battery');
  if (inverters.length === 0) return null;
  return (
    <UiSelect
      ariaLabel="Pilih Inverter"
      value={selectedDeviceId}
      onChange={setSelectedDeviceId}
      className={compact ? '!h-8 max-w-[165px] rounded-xl bg-card/80 text-xs font-semibold' : '!h-9 rounded-xl bg-card/80 text-xs font-semibold'}
      options={inverters.map((d) => ({
        value: d.id,
        label: d.name,
        dot: d.status === 'online' ? 'online' : 'offline',
      }))}
    />
  );
}

// Dropdown pemilih gateway baterai — dipakai di navbar khusus view "battery",
// menggantikan dropdown inverter agar konteks pilihan tetap konsisten.
function BatteryGatewaySelect({ compact = false }: { compact?: boolean }) {
  const { view, batteryGateways, selectedBatteryGwId, setSelectedBatteryGwId, loadBatteryGateways } = useApp();
  const onBattery = view === 'battery';

  useEffect(() => {
    if (!onBattery) return;
    void loadBatteryGateways();
    const iv = window.setInterval(() => void loadBatteryGateways(), 15000);
    return () => window.clearInterval(iv);
  }, [onBattery, loadBatteryGateways]);

  if (!onBattery || batteryGateways.length === 0) return null;
  return (
    <UiSelect
      ariaLabel="Pilih Gateway Baterai"
      value={selectedBatteryGwId}
      onChange={setSelectedBatteryGwId}
      className={compact ? '!h-8 max-w-[165px] rounded-xl bg-card/80 text-xs font-semibold' : '!h-9 rounded-xl bg-card/80 text-xs font-semibold'}
      options={batteryGateways.map((g) => ({
        value: g.id,
        label: g.name,
        dot: g.status === 'online' ? 'online' : 'offline',
      }))}
    />
  );
}

// Dropdown navbar sesuai konteks view: gateway baterai di section Baterai, inverter di section lain.
// Section Perangkat tidak memakai dropdown — daftar perangkat sudah tampil di halaman itu sendiri.
function ContextDeviceSelect({ compact = false }: { compact?: boolean }) {
  const { view } = useApp();
  if (view === 'devices') return null;
  return view === 'battery' ? <BatteryGatewaySelect compact={compact} /> : <DeviceSelect compact={compact} />;
}

async function doLogout(loadBootstrap: () => Promise<void>) {
  await apiPost('/api/auth/logout').catch(() => {});
  await loadBootstrap();
}

// =========================================================================
// 1. DESKTOP SHELL (>= 1200px) — 100% mirip PolarBear Desktop
// =========================================================================
function DesktopShell({ children }: { children: ReactNode }) {
  const { session, devices, view, setView, dark, toggleDark, sidebarCollapsed, setSidebarCollapsed, loadBootstrap } = useApp();
  const unread = useUnreadAlerts(!!session);
  const items = visibleNavItems(session, devices);
  const title = NAV_ITEMS.find((i) => i.key === view)?.label ?? 'Dashboard';

  return (
    <div className="flex min-h-dvh bg-background text-foreground overflow-x-clip">
      {!sidebarCollapsed && (
        <aside className="sticky top-0 flex h-dvh w-[258px] shrink-0 flex-col border-r border-border/70 bg-sidebar">
          <div className="flex items-center gap-2.5 px-4 pt-4 pb-3">
            <BearLogo className="h-8 w-8 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-bold leading-none tracking-tight">PolarBear</div>
              <div className="mt-1 text-[9.5px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                SOLAR COMMAND CENTER
              </div>
            </div>
          </div>

          <div className="px-3 pb-3">
            <ContextDeviceSelect />
          </div>

          <nav className="flex-1 space-y-0.5 overflow-y-auto px-2.5 py-1">
            {items.map((it) => {
              const Icon = it.icon;
              const active = view === it.key;
              return (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => setView(it.key)}
                  className={cn(
                    'flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-[13px] font-medium transition-colors',
                    active ? 'bg-accent text-foreground font-semibold' : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
                  )}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span className="flex-1 text-left">{it.label}</span>
                  {it.key === 'alerts' && unread > 0 && (
                    <span className="rounded-full bg-primary px-1.5 py-0.5 text-[10px] font-bold text-primary-foreground leading-none">
                      {unread > 9 ? '9+' : unread}
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {session && (
            <div className="border-t border-border/60 p-3 flex items-center gap-2.5">
              <div className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/15 text-xs font-bold text-primary">
                {session.name.slice(0, 2).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold">{session.name}</div>
                <div className="truncate text-[10px] text-muted-foreground">{session.email}</div>
              </div>
              <button type="button" onClick={() => void doLogout(loadBootstrap)} title="Keluar" className="grid h-8 w-8 place-items-center rounded-lg text-muted-foreground hover:bg-accent hover:text-foreground">
                <LogOut className="h-4 w-4" />
              </button>
            </div>
          )}
        </aside>
      )}

      <div className="flex min-w-0 min-h-0 flex-1 flex-col">
        <ImpersonateBanner />
        <header className="sticky top-0 z-30 flex h-16 items-center gap-2 border-b border-border/60 bg-background/70 px-5 backdrop-blur-md">
          <button
            type="button"
            onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
            className="grid h-9 w-9 place-items-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground"
            aria-label={sidebarCollapsed ? 'Tampilkan sidebar' : 'Sembunyikan sidebar'}
          >
            {sidebarCollapsed ? <PanelLeftOpen className="h-5 w-5" /> : <PanelLeftClose className="h-5 w-5" />}
          </button>
          <div className="min-w-0 flex-1">
            <div className="truncate text-[15px] font-semibold tracking-tight">{title}</div>
            <div className="text-[10px] uppercase tracking-[0.16em] text-muted-foreground">POLARBEAR · MONITORING</div>
          </div>
          {sidebarCollapsed && <ContextDeviceSelect compact />}
          <button type="button" onClick={toggleDark} aria-label="Ganti tema" className="grid h-9 w-9 place-items-center rounded-full hover:bg-accent">
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button type="button" onClick={() => setView('alerts')} aria-label="Notifikasi" className="relative grid h-9 w-9 place-items-center rounded-full hover:bg-accent">
            <Bell className="h-4 w-4" />
            {unread > 0 && (
              <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground text-background px-1 text-[9px] font-bold">
                {unread > 9 ? '9+' : unread}
              </span>
            )}
          </button>
        </header>
        <main className="mx-auto w-full max-w-[1440px] flex-1 p-5">{children}</main>
      </div>
    </div>
  );
}

// =========================================================================
// 2. TABLET SHELL (768px - 1199px) — Dedicated Compact Icon-Rail + Topbar
// =========================================================================
function TabletShell({ children }: { children: ReactNode }) {
  const { session, devices, view, setView, dark, toggleDark, loadBootstrap } = useApp();
  const unread = useUnreadAlerts(!!session);
  const items = visibleNavItems(session, devices);
  const title = NAV_ITEMS.find((i) => i.key === view)?.label ?? 'Dashboard';

  return (
    <div className="flex min-h-dvh bg-background text-foreground overflow-x-clip">
      <aside className="sticky top-0 flex h-dvh w-[72px] shrink-0 flex-col items-center border-r border-border/70 bg-sidebar py-3">
        <BearLogo className="h-8 w-8" />
        <nav className="mt-4 flex flex-1 flex-col items-center gap-1.5 w-full px-1.5">
          {items.map((it) => {
            const Icon = it.icon;
            const active = view === it.key;
            return (
              <button
                key={it.key}
                type="button"
                onClick={() => setView(it.key)}
                title={it.label}
                className={cn(
                  'relative flex w-full flex-col items-center gap-0.5 rounded-xl py-2 text-[9.5px] font-medium transition-colors',
                  active ? 'bg-accent text-foreground font-semibold' : 'text-muted-foreground hover:bg-accent/50',
                )}
              >
                <Icon className="h-4 w-4" />
                <span className="truncate max-w-full px-0.5">{it.label}</span>
                {it.key === 'alerts' && unread > 0 && (
                  <span className="absolute right-2 top-1.5 h-2 w-2 rounded-full bg-primary" />
                )}
              </button>
            );
          })}
        </nav>
        <button type="button" onClick={() => void doLogout(loadBootstrap)} title="Keluar" className="grid h-9 w-9 place-items-center rounded-xl text-muted-foreground hover:bg-accent">
          <LogOut className="h-4 w-4" />
        </button>
      </aside>

      <div className="flex min-w-0 min-h-0 flex-1 flex-col">
        <ImpersonateBanner />
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between gap-3 border-b border-border/60 bg-background/80 px-4 backdrop-blur-md">
          <div>
            <div className="text-sm font-semibold">{title}</div>
            <div className="text-[9.5px] uppercase tracking-widest text-muted-foreground">MODE TABLET</div>
          </div>
          <div className="flex items-center gap-2">
            <ContextDeviceSelect compact />
            <button type="button" onClick={toggleDark} aria-label="Ganti tema" className="grid h-8 w-8 place-items-center rounded-full hover:bg-accent">
              {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button type="button" onClick={() => setView('alerts')} aria-label="Notifikasi" className="relative grid h-8 w-8 place-items-center rounded-full hover:bg-accent">
              <Bell className="h-4 w-4" />
              {unread > 0 && <span className="absolute right-0.5 top-0.5 h-2 w-2 rounded-full bg-primary" />}
            </button>
          </div>
        </header>
        <main className="flex-1 p-4">{children}</main>
      </div>
    </div>
  );
}

// =========================================================================
// 3. MOBILE SHELL (< 768px) — Dedicated Mobile App Layout + Bottom Nav Bar
// =========================================================================
function MobileShell({ children }: { children: ReactNode }) {
  const { session, devices, view, setView, dark, toggleDark, loadBootstrap } = useApp();
  const unread = useUnreadAlerts(!!session);
  const [moreOpen, setMoreOpen] = useState(false);

  // Escape menutup menu "Lainnya"
  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen]);

  const primaryTabs: NavDef[] = [
    { key: 'dashboard', label: 'Beranda', icon: LayoutDashboard },
    { key: 'devices', label: 'Inverter', icon: Cpu },
    { key: 'reports', label: 'Laporan', icon: FileBarChart2 },
    { key: 'alerts', label: 'Alert', icon: Bell },
  ];
  const extraItems = visibleNavItems(session, devices).filter((i) => !primaryTabs.some((p) => p.key === i.key));

  return (
    <div className="flex min-h-screen flex-col bg-background text-foreground pb-20">
      <ImpersonateBanner />
      <header className="sticky top-0 z-30 flex h-13 items-center justify-between gap-2 border-b border-border/60 bg-background/85 px-3 backdrop-blur-md">
        <div className="flex items-center gap-2 min-w-0">
          <BearLogo className="h-7 w-7 shrink-0" />
          <ContextDeviceSelect compact />
        </div>
        <div className="flex items-center gap-1">
          <button type="button" onClick={toggleDark} aria-label="Ganti tema" className="grid h-8 w-8 place-items-center rounded-full hover:bg-accent">
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </button>
          <button type="button" onClick={() => setView('alerts')} aria-label="Notifikasi" className="relative grid h-8 w-8 place-items-center rounded-full hover:bg-accent">
            <Bell className="h-4 w-4" />
            {unread > 0 && (
              <span className="absolute right-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-primary px-1 text-[8px] font-bold text-primary-foreground">
                {unread > 9 ? '9+' : unread}
              </span>
            )}
          </button>
        </div>
      </header>

      <main className="flex-1 px-3 py-3">{children}</main>

      {/* Bottom Navigation Bar khusus Mobile */}
      <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-border/70 bg-background/95 py-1.5 backdrop-blur-md">
        {primaryTabs.map((it) => {
          const Icon = it.icon;
          const active = view === it.key;
          return (
            <button
              key={it.key}
              type="button"
              onClick={() => { setView(it.key); setMoreOpen(false); }}
              className={cn('relative flex flex-col items-center gap-0.5 py-1 text-[10px] font-medium', active ? 'text-primary font-semibold' : 'text-muted-foreground')}
            >
              <span className="relative inline-flex">
                <Icon className="h-4 w-4" />
                {it.key === 'alerts' && unread > 0 && <span className="absolute -right-1 -top-0.5 h-2 w-2 rounded-full bg-primary" />}
              </span>
              <span>{it.label}</span>
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
          className={cn('flex flex-col items-center gap-0.5 py-1 text-[10px] font-medium', moreOpen ? 'text-primary font-semibold' : 'text-muted-foreground')}
        >
          <Menu className="h-4 w-4" />
          <span>Lainnya</span>
        </button>
      </nav>

      {moreOpen && (
        <div className="fixed inset-0 z-50 flex flex-col justify-end">
          <button type="button" aria-label="Tutup menu" className="absolute inset-0 bg-black/50" onClick={() => setMoreOpen(false)} />
          <div className="relative rounded-t-2xl border-t border-border bg-card p-4 shadow-2xl space-y-2">
            <div className="flex items-center justify-between pb-2 border-b border-border/60">
              <div className="text-sm font-semibold">{session?.name ?? 'Menu'}</div>
              <button type="button" onClick={() => setMoreOpen(false)} className="grid h-7 w-7 place-items-center rounded-full hover:bg-accent"><X className="h-4 w-4" /></button>
            </div>
            {extraItems.map((it) => {
              const Icon = it.icon;
              return (
                <button
                  key={it.key}
                  type="button"
                  onClick={() => { setView(it.key); setMoreOpen(false); }}
                  className={cn('flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium', view === it.key ? 'bg-accent font-semibold' : 'hover:bg-accent/50')}
                >
                  <Icon className="h-4 w-4" /> {it.label}
                </button>
              );
            })}
            <button type="button" onClick={() => void doLogout(loadBootstrap)} className="flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium text-destructive hover:bg-destructive/10">
              <LogOut className="h-4 w-4" /> Keluar ({session?.email})
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function AppShell({ viewport, children }: { viewport: ViewportMode; children: ReactNode }) {
  if (viewport === 'mobile') return <MobileShell>{children}</MobileShell>;
  if (viewport === 'tablet') return <TabletShell>{children}</TabletShell>;
  return <DesktopShell>{children}</DesktopShell>;
}

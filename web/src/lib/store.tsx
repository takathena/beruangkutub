import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { apiGet, type DeviceRow, type ProfileRow, type SessionUser } from './api';

export type NavView = 'dashboard' | 'battery' | 'devices' | 'alerts' | 'reports' | 'progress' | 'settings' | 'admin';

interface AppContextValue {
  session: SessionUser | null;
  authChecked: boolean;
  devices: DeviceRow[];
  profiles: ProfileRow[];
  users: Array<{ id: string; name: string; email: string; role: string }>;
  selectedDeviceId: string;
  setSelectedDeviceId: (id: string) => void;
  view: NavView;
  setView: (v: NavView) => void;
  dark: boolean;
  toggleDark: () => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
  refreshTick: number;
  bumpRefresh: () => void;
  loadBootstrap: () => Promise<void>;
  setSession: React.Dispatch<React.SetStateAction<SessionUser | null>>;
}

const AppCtx = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<SessionUser | null>(null);
  const [authChecked, setAuthChecked] = useState(false);
  const [devices, setDevices] = useState<DeviceRow[]>([]);
  const [profiles, setProfiles] = useState<ProfileRow[]>([]);
  const [users, setUsers] = useState<Array<{ id: string; name: string; email: string; role: string }>>([]);
  const [selectedDeviceId, setSelectedDeviceIdState] = useState<string>(() => localStorage.getItem('bk-device-id') ?? '');
  const [view, setView] = useState<NavView>(() => (localStorage.getItem('bk-view') as NavView) || 'dashboard');
  const [dark, setDark] = useState<boolean>(() => localStorage.getItem('bk-theme') !== 'light');
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(false);
  const [refreshTick, setRefreshTick] = useState(0);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    localStorage.setItem('bk-theme', dark ? 'dark' : 'light');
  }, [dark]);

  useEffect(() => {
    localStorage.setItem('bk-view', view);
  }, [view]);

  const setSelectedDeviceId = useCallback((id: string) => {
    setSelectedDeviceIdState(id);
    if (id) localStorage.setItem('bk-device-id', id);
  }, []);

  const loadBootstrap = useCallback(async () => {
    try {
      const me = await apiGet<{ user: SessionUser | null }>('/api/auth/me');
      setSession(me.user);
      if (!me.user) {
        setDevices([]);
        setAuthChecked(true);
        return;
      }
      const [devRes, metaRes] = await Promise.all([
        apiGet<{ devices: DeviceRow[] }>('/api/devices'),
        apiGet<{ profiles: ProfileRow[]; users?: Array<{ id: string; name: string; email: string; role: string }> }>('/api/meta'),
      ]);
      const devs = devRes.devices ?? [];
      setDevices(devs);
      setProfiles(metaRes.profiles ?? []);
      setUsers(metaRes.users ?? []);
      if (devs.length > 0) {
        setSelectedDeviceIdState((prev) => {
          const valid = prev && devs.some((d) => d.id === prev);
          const pick = valid ? prev : devs[0].id;
          localStorage.setItem('bk-device-id', pick);
          return pick;
        });
      } else {
        setSelectedDeviceIdState('');
        localStorage.removeItem('bk-device-id');
      }
    } catch {
      setSession(null);
    } finally {
      setAuthChecked(true);
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
  }, [loadBootstrap]);

  useEffect(() => {
    if (!session) return;
    const iv = window.setInterval(() => {
      void loadBootstrap();
    }, 30000);
    return () => clearInterval(iv);
  }, [session, loadBootstrap]);

  return (
    <AppCtx.Provider
      value={{
        session, authChecked, devices, profiles, users,
        selectedDeviceId, setSelectedDeviceId, view, setView,
        dark, toggleDark: () => setDark((d) => !d),
        sidebarCollapsed, setSidebarCollapsed,
        refreshTick, bumpRefresh: () => setRefreshTick((n) => n + 1),
        loadBootstrap, setSession,
      }}
    >
      {children}
    </AppCtx.Provider>
  );
}

export function useApp() {
  const ctx = useContext(AppCtx);
  if (!ctx) throw new Error('useApp outside AppProvider');
  return ctx;
}

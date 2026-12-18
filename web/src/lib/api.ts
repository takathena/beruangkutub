export function cn(...classes: Array<string | false | null | undefined>) {
  return classes.filter(Boolean).join(' ');
}

export async function apiGet<T>(url: string): Promise<T> {
  const r = await fetch(url, { cache: 'no-store' });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`GET ${url} ${r.status}`), { data: j, status: r.status });
  return j as T;
}

export async function apiMutate<T>(method: 'POST' | 'PATCH' | 'DELETE', url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, cache: 'no-store' };
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' };
    init.body = JSON.stringify(body);
  }
  const r = await fetch(url, init);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(`${method} ${url} ${r.status}`), { data: j, status: r.status });
  return j as T;
}

export const apiPost = <T>(url: string, body?: unknown) => apiMutate<T>('POST', url, body);
export const apiPatch = <T>(url: string, body?: unknown) => apiMutate<T>('PATCH', url, body);
export const apiDelete = <T>(url: string, body?: unknown) => apiMutate<T>('DELETE', url, body);

const n0 = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
const n1 = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const n2 = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const fmtW = (v: number) => n0.format(Math.round(v));
export const fmtKwh = (v: number) => n1.format(v);
export const fmtKwh2 = (v: number) => n2.format(v);
export const fmtRp = (v: number) => `Rp ${n0.format(Math.round(v))}`;
export const fmtPct = (v: number) => `${Math.round(v)}%`;

export const fmtClock = (ts: string) =>
  new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ts));

export const fmtDate = (ts: string) =>
  new Intl.DateTimeFormat('id-ID', { timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', year: 'numeric' }).format(new Date(ts));

export const fmtDateTime = (ts: string) =>
  new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false,
  }).format(new Date(ts));

export function timeAgo(ts: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(ts).getTime()) / 1000));
  if (s < 45) return 'baru saja';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} menit lalu`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} jam lalu`;
  return `${Math.round(h / 24)} hari lalu`;
}

export interface SessionUser {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'client';
  rateRpPerKwh: number;
  telegramEnabled?: boolean;
  chatId?: string | null;
  botToken?: string | null;
  telegramEvents?: string;
  impersonated?: boolean;
}

export interface DeviceAccess {
  status: 'active' | 'expired' | 'disabled';
  isDisabled: boolean;
  expiresAt: string | null;
  daysLeft: number | null;
}

export interface LiveReading {
  ts: string;
  pvW: number;
  loadW: number;
  battW: number;
  soc: number;
  gridW: number;
  tempC: number;
  roomTempC: number | null;
}

export interface DeviceRow {
  id: string;
  name: string;
  serial: string | null;
  profileKey: string;
  tokenMask: string;
  location: string | null;
  lat: number | null;
  lon: number | null;
  imageUrl: string | null;
  status: 'online' | 'offline';
  lastSeenAt: string | null;
  createdAt: string;
  owner: { id: string; name: string; email: string } | null;
  access: DeviceAccess;
  latest: LiveReading | null;
}

export interface WeatherDay {
  day: string;
  cloudPct: number;
  condition: string;
  bmkgDesc: string;
  bmkgSlug: string;
  tempMinC: number;
  tempMaxC: number;
  humidity: number;
  precipMm: number;
  forecast: boolean;
}

export interface WeatherHour {
  ts: string;
  tempC: number;
  cloudPct: number;
  precipMm: number;
  condition: string;
  bmkgDesc: string;
  bmkgSlug: string;
}

export interface DashboardData {
  device: DeviceRow;
  rate: number;
  now: LiveReading | null;
  today: { pvKwh: number; loadKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number; hematKwh: number };
  yesterday: { pvKwh: number; loadKwh: number; hematKwh: number } | null;
  avg7dHemat: number;
  monthHematKwh: number;
  monthPrevHematKwh: number;
  monthLoadKwh: number;
  monthGridKwh: number;
  projHematKwh: number | null;
  sunnyPotentialKwh: number | null;
  series24h: Array<{ ts: string; pvW: number; loadW: number; battW: number; soc: number }>;
  hourly7d: Array<{ hourTs: string; pvWh: number; loadWh: number; hematWh: number; socAvg: number }>;
  daily30: Array<{ day: string; pvKwh: number; loadKwh: number; hematKwh: number; battChargeKwh: number; battDischargeKwh: number; gridImportKwh: number; weatherCondition: string }>;
  weather: WeatherDay[];
  weatherHourly: WeatherHour[];
  pendingCommands: Array<{ id: string; reg: number; value: number; label: string }>;
}

export interface WritableField {
  id: string;
  label: string;
  reg: number;
  type?: string;
  options?: string[];
  choices?: Array<{ label: string; value: number }>;
  min?: number;
  max?: number;
  scale?: number;
  danger?: boolean;
  hint?: string;
  group?: string;
}

export interface ProfileRow {
  key: string;
  vendor: string;
  model: string;
  description: string | null;
  writable: WritableField[];
  metrics: unknown[];
}

export function conditionIconKey(c?: string): 'clear' | 'partly' | 'cloudy' | 'rain' {
  const s = (c ?? '').toLowerCase();
  if (s.includes('rain') || s.includes('hujan') || s.includes('petir')) return 'rain';
  if (s.includes('clear') || s === 'cerah') return 'clear';
  if (s.includes('partly') || s.includes('cerah berawan')) return 'partly';
  return 'cloudy';
}

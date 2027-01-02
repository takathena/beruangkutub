import { useEffect, useState } from 'react';
import { CloudOff } from 'lucide-react';
import { fmtKwh, type WeatherDay, type WeatherHour } from '@/lib/api';
import { WxIcon } from './DeviceVisuals';

const WX_SKY: Record<string, string> = {
  clear: 'linear-gradient(135deg, #0b5bd3 0%, #2f89ef 55%, #5fb3ff 100%)',
  partly: 'linear-gradient(135deg, #2758a6 0%, #4472b8 55%, #7399cf 100%)',
  cloudy: 'linear-gradient(135deg, #3e4756 0%, #525d6d 55%, #6b7788 100%)',
  rain: 'linear-gradient(135deg, #1655dc 0%, #1e64ec 55%, #2773f5 100%)',
};

const WX_COLORS: Record<string, string> = {
  clear: '#f59e0b',
  partly: '#60a5fa',
  cloudy: '#94a3b8',
  rain: '#0ea5e9',
};

function conditionIconKey(c: string): 'clear' | 'partly' | 'cloudy' | 'rain' {
  const s = c.toLowerCase();
  if (s === 'clear' || s === 'cerah') return 'clear';
  if (s === 'partly' || s === 'cerah-berawan') return 'partly';
  if (s === 'rain' || s.includes('hujan') || s.includes('petir')) return 'rain';
  return 'cloudy';
}

function BmkgGif({ slug, bucket, small = false }: { slug: string; bucket: string; small?: boolean }) {
  const candidates = [`/weather/${slug}.webp`, `/weather/${bucket}.webp`];
  const [idx, setIdx] = useState(0);
  useEffect(() => { setIdx(0); }, [slug, bucket]);

  if (idx >= candidates.length) {
    return (
      <div aria-hidden="true" className={small ? 'pointer-events-none absolute right-2 top-5 text-white/90' : 'pointer-events-none absolute right-4 top-8 text-white/90 drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]'}>
        <WxIcon cond={bucket} className={small ? 'h-12 w-12' : 'h-20 w-20'} />
      </div>
    );
  }
  const sizeCls = small
    ? 'h-16 w-16 right-1.5 top-5'
    : bucket === 'rain'
      ? 'h-44 w-44 right-3 top-6'
      : bucket === 'cloudy'
        ? 'h-36 w-36 right-2 top-3'
        : 'h-36 w-36 right-2 top-8';
  return (
    <img
      src={candidates[idx]}
      alt=""
      aria-hidden="true"
      onError={() => setIdx((i) => i + 1)}
      className={`pointer-events-none absolute object-contain drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)] ${sizeCls}`}
    />
  );
}

export function WeatherCard({
  locationLabel,
  weather,
  weatherHourly,
  sunnyPotentialKwh,
  compact = false,
}: {
  locationLabel: string;
  weather: WeatherDay[];
  weatherHourly: WeatherHour[];
  sunnyPotentialKwh: number | null;
  compact?: boolean;
}) {
  const wxToday = weather[0] ?? null;
  const wxNow = weatherHourly[0] ?? null;

  if (!wxToday) {
    return (
      <div className={compact ? 'flex h-[132px] items-center justify-center rounded-[12px] border border-border/60 bg-muted/30 p-3 text-center text-muted-foreground' : 'flex h-[220px] shrink-0 flex-col rounded-[12px] border border-border/60 bg-muted/30 p-4'}>
        <div className="flex flex-col items-center gap-1.5 text-center text-muted-foreground">
          <CloudOff className="h-5 w-5 opacity-50" />
          <div className="text-[11px]">{locationLabel} {'\u00b7'} Cuaca BMKG belum tersedia</div>
        </div>
      </div>
    );
  }

  const desc = wxNow?.bmkgDesc || wxToday.bmkgDesc || 'Berawan';
  const slug = wxNow?.bmkgSlug || wxToday.bmkgSlug || 'berawan';
  const bucket = conditionIconKey(wxNow?.condition || wxToday.condition);
  const temp = wxNow ? Math.round(wxNow.tempC) : Math.round(wxToday.tempMaxC);

  // Layout menyamping kiri-kanan khusus tampilan Mobile
  if (compact) {
    const slots = weatherHourly.length > 0
      ? weatherHourly.slice(0, 6).map((w) => ({
          key: w.ts,
          label: w.ts.slice(11, 16),
          temp: Math.round(w.tempC),
          cond: conditionIconKey(w.condition),
          tip: w.bmkgDesc,
        }))
      : weather.slice(0, 6).map((w) => ({
          key: w.day,
          label: new Intl.DateTimeFormat('id-ID', { weekday: 'short' }).format(new Date(w.day + 'T00:00:00')),
          temp: Math.round(w.tempMaxC),
          cond: conditionIconKey(w.condition),
          tip: w.bmkgDesc,
        }));

    return (
      <div className="grid grid-cols-[1.15fr_1fr] items-stretch gap-2.5">
        <div
          className="relative flex min-h-[126px] flex-col justify-between overflow-hidden rounded-[12px] border border-white/15 p-3 text-white"
          style={{ background: WX_SKY[bucket] ?? WX_SKY.cloudy }}
        >
          <div className="relative z-10 pr-12">
            <div className="truncate text-xs font-semibold leading-tight drop-shadow-[0_1px_4px_rgba(0,0,0,0.35)]">
              {locationLabel}
            </div>
            <div className="mt-0.5 text-[10px] text-white/85">
              Potensi {sunnyPotentialKwh != null ? `${fmtKwh(sunnyPotentialKwh)} kWh` : '\u2013'}
            </div>
          </div>

          <BmkgGif slug={slug} bucket={bucket} small />

          <div className="relative z-10 flex items-end justify-between gap-2 pt-3">
            <div className="stat-num text-[26px] font-bold leading-none text-white">{temp}°</div>
            <div className="text-right">
              <div className="text-xs font-semibold leading-tight text-white">{desc}</div>
              <div className="text-[9px] text-white/75">BMKG</div>
            </div>
          </div>
        </div>

        <div className="pb-card flex items-center justify-center p-2.5">
          <div className="grid w-full grid-cols-3 gap-x-1.5 gap-y-2 text-center">
            {slots.map((s) => (
              <div key={s.key} className="flex flex-col items-center gap-0.5" title={s.tip}>
                <span className="text-[8.5px] font-semibold uppercase text-muted-foreground">{s.label}</span>
                <span style={{ color: WX_COLORS[s.cond] }}><WxIcon cond={s.cond} className="h-3.5 w-3.5" /></span>
                <span className="stat-num text-xs font-bold leading-none">{s.temp}°</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <div
        className="relative h-[220px] shrink-0 overflow-hidden rounded-[12px] border border-white/15 p-4 text-white"
        style={{ background: WX_SKY[bucket] ?? WX_SKY.cloudy }}
      >
        <div className="relative z-10 flex flex-col">
          <div className="truncate text-sm font-semibold drop-shadow-[0_1px_4px_rgba(0,0,0,0.35)]">
            {locationLabel}
          </div>
          <div className="mt-1 text-[11px] text-white/85">
            Potensi PV hari ini · <span className="stat-num font-semibold text-white">{sunnyPotentialKwh != null ? `${fmtKwh(sunnyPotentialKwh)} kWh` : '–'}</span>
          </div>
        </div>

        <BmkgGif slug={slug} bucket={bucket} />

        <div className="absolute inset-x-4 bottom-4 z-10 flex items-end justify-between gap-3">
          <div className="stat-num text-[32px] font-bold leading-none text-white">{temp}°</div>
          <div className="pb-0.5 text-right">
            <div className="text-base font-semibold leading-tight text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.35)]">
              {desc}
            </div>
            <div className="text-[10px] text-white/75">BMKG · {slug}.gif</div>
          </div>
        </div>
      </div>

      <div className="pb-card p-4">
        {weatherHourly.length > 0 ? (
          <div className="grid grid-cols-6 gap-0.5 text-center">
            {weatherHourly.slice(0, 6).map((w) => {
              const k = conditionIconKey(w.condition);
              return (
                <div key={w.ts} className="flex flex-col items-center gap-1" title={w.bmkgDesc}>
                  <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">{w.ts.slice(11, 16)}</span>
                  <span style={{ color: WX_COLORS[k] }}><WxIcon cond={k} className="h-4.5 w-4.5" /></span>
                  <span className="stat-num text-sm font-bold leading-none">{Math.round(w.tempC)}°</span>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-6 gap-0.5 text-center">
            {weather.slice(0, 6).map((w) => {
              const k = conditionIconKey(w.condition);
              return (
                <div key={w.day} className="flex flex-col items-center gap-1" title={w.bmkgDesc}>
                  <span className="text-[9px] font-semibold uppercase tracking-wide text-muted-foreground">
                    {new Intl.DateTimeFormat('id-ID', { weekday: 'short' }).format(new Date(w.day + 'T00:00:00'))}
                  </span>
                  <span style={{ color: WX_COLORS[k] }}><WxIcon cond={k} className="h-4.5 w-4.5" /></span>
                  <span className="stat-num text-sm font-bold leading-none">{Math.round(w.tempMaxC)}°</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

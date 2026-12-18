import { useState, useEffect } from 'react';
import { CloudOff } from 'lucide-react';
import { WxIcon } from './DeviceVisuals';
import { fmtKwh, conditionIconKey, type WeatherDay, type WeatherHour } from '@/lib/api';

const WX_SKY: Record<string, string> = {
  clear: 'linear-gradient(160deg,#f59e0b 0%,#ea580c 60%,#c2410c 100%)',
  partly: 'linear-gradient(160deg,#78716c 0%,#57534e 60%,#44403c 100%)',
  cloudy: 'linear-gradient(160deg,#6b7280 0%,#4b5563 60%,#374151 100%)',
  rain: 'linear-gradient(160deg,#3b82f6 0%,#2563eb 55%,#1e40af 100%)',
};
const WX_COLORS: Record<string, string> = {
  clear: '#f59e0b',
  partly: '#64748b',
  cloudy: '#94a3b8',
  rain: '#0ea5e9',
};

// GIF per kondisi BMKG: utamakan /weather/<bmkgSlug>.gif (custom), lalu fallback /weather/<bucket>.gif, lalu icon SVG.
function BmkgGif({ slug, bucket }: { slug: string; bucket: string }) {
  const candidates = [`/weather/${slug}.gif`, `/weather/${bucket}.gif`];
  const [idx, setIdx] = useState(0);
  useEffect(() => { setIdx(0); }, [slug, bucket]);

  if (idx >= candidates.length) {
    return (
      <div aria-hidden="true" className="pointer-events-none absolute right-4 top-8 text-white/90 drop-shadow-[0_2px_6px_rgba(0,0,0,0.35)]">
        <WxIcon cond={bucket} className="h-20 w-20" />
      </div>
    );
  }
  const sizeCls = bucket === 'rain' ? 'h-44 w-44 right-3 top-6' : bucket === 'cloudy' ? 'h-36 w-36 right-2 top-3' : 'h-36 w-36 right-2 top-8';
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
}: {
  locationLabel: string;
  weather: WeatherDay[];
  weatherHourly: WeatherHour[];
  sunnyPotentialKwh: number | null;
}) {
  const wxToday = weather[0] ?? null;
  const wxNow = weatherHourly[0] ?? null;

  if (!wxToday) {
    return (
      <div className="flex h-[220px] shrink-0 flex-col rounded-[12px] border border-border/60 bg-muted/30 p-4">
        <div className="truncate text-sm font-semibold">{locationLabel}</div>
        <div className="flex flex-1 flex-col items-center justify-center gap-2 py-4 text-center text-muted-foreground">
          <CloudOff className="h-6 w-6 opacity-50" />
          <div className="text-[11px]">Data cuaca BMKG belum tersedia. Atur koordinat perangkat.</div>
        </div>
      </div>
    );
  }

  const desc = wxNow?.bmkgDesc || wxToday.bmkgDesc || 'Berawan';
  const slug = wxNow?.bmkgSlug || wxToday.bmkgSlug || 'berawan';
  const bucket = conditionIconKey(wxNow?.condition || wxToday.condition);
  const temp = wxNow ? Math.round(wxNow.tempC) : Math.round(wxToday.tempMaxC);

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
            Potensi PV hari ini Â· <span className="stat-num font-semibold text-white">{sunnyPotentialKwh != null ? `${fmtKwh(sunnyPotentialKwh)} kWh` : 'â€“'}</span>
          </div>
        </div>

        <BmkgGif slug={slug} bucket={bucket} />

        <div className="absolute inset-x-4 bottom-4 z-10 flex items-end justify-between gap-3">
          <div className="stat-num text-[32px] font-bold leading-none text-white">{temp}Â°</div>
          <div className="pb-0.5 text-right">
            <div className="text-base font-semibold leading-tight text-white drop-shadow-[0_1px_4px_rgba(0,0,0,0.35)]">
              {desc}
            </div>
            <div className="text-[10px] text-white/75">BMKG Â· {slug}.gif</div>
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
                  <span className="stat-num text-sm font-bold leading-none">{Math.round(w.tempC)}Â°</span>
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
                  <span className="stat-num text-sm font-bold leading-none">{Math.round(w.tempMaxC)}Â°</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

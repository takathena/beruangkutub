import { Sun, Cloud, CloudSun, CloudRain } from 'lucide-react';

export function BearLogo({ className = 'h-8 w-8' }: { className?: string }) {
  return (
    <svg viewBox="0 0 64 64" fill="none" className={className} aria-label="BeruangKutub">
      <circle cx="17" cy="18" r="8" className="fill-primary/20 stroke-primary" strokeWidth="2.5" />
      <circle cx="47" cy="18" r="8" className="fill-primary/20 stroke-primary" strokeWidth="2.5" />
      <circle cx="32" cy="34" r="21" className="fill-card stroke-primary" strokeWidth="2.5" />
      <circle cx="24" cy="31" r="2.6" className="fill-foreground" />
      <circle cx="40" cy="31" r="2.6" className="fill-foreground" />
      <ellipse cx="32" cy="39" rx="6.5" ry="4.8" className="fill-primary/15 stroke-primary/60" strokeWidth="1.5" />
      <circle cx="32" cy="38" r="2.2" className="fill-primary" />
    </svg>
  );
}

export function InverterArt({ soc = 0, online = false }: { soc?: number; online?: boolean }) {
  const pct = Math.max(0, Math.min(100, soc));
  const fill = online ? '#22c55e' : '#64748b';
  return (
    <svg viewBox="0 0 120 150" className="w-full h-auto" aria-hidden="true">
      <rect x="14" y="10" width="92" height="122" rx="12" fill="rgba(255,255,255,0.92)" stroke="rgba(0,0,0,0.12)" strokeWidth="2" />
      <rect x="28" y="24" width="64" height="40" rx="6" fill="#18181b" />
      <rect x="34" y="34" width="52" height="8" rx="3" fill="#27272a" />
      <rect x="34" y="34" width={Math.max(4, (52 * pct) / 100)} height="8" rx="3" fill={fill} />
      <text x="60" y="57" textAnchor="middle" fill="#e4e4e7" fontSize="11" fontWeight="700" fontFamily="JetBrains Mono, monospace">
        {Math.round(pct)}%
      </text>
      <circle cx="60" cy="88" r="10" fill={online ? 'rgba(34,197,94,0.15)' : 'rgba(100,116,139,0.15)'} />
      <circle cx="60" cy="88" r="4" fill={fill} />
      <rect x="34" y="110" width="10" height="10" rx="2" fill="#3f3f46" />
      <rect x="55" y="110" width="10" height="10" rx="2" fill="#3f3f46" />
      <rect x="76" y="110" width="10" height="10" rx="2" fill="#3f3f46" />
    </svg>
  );
}

export function WxIcon({ cond, className = 'h-5 w-5' }: { cond: string; className?: string }) {
  const c = cond.toLowerCase();
  if (c === 'clear' || c === 'cerah') return <Sun className={className} />;
  if (c === 'partly' || c === 'cerah-berawan') return <CloudSun className={className} />;
  if (c === 'rain' || c.includes('hujan') || c.includes('petir')) return <CloudRain className={className} />;
  return <Cloud className={className} />;
}

export function SocRing({ soc, size = 76 }: { soc: number; size?: number }) {
  const clamped = Math.max(0, Math.min(100, soc));
  const r = 30;
  const circ = 2 * Math.PI * r;
  const off = circ * (1 - clamped / 100);
  const stroke = clamped <= 20 ? 'var(--destructive)' : clamped <= 50 ? 'var(--solar)' : 'var(--energy)';
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg viewBox="0 0 76 76" className="h-full w-full -rotate-90">
        <circle cx="38" cy="38" r={r} fill="none" stroke="var(--muted)" strokeWidth="7" />
        <circle cx="38" cy="38" r={r} fill="none" stroke={stroke} strokeWidth="7" strokeLinecap="round" strokeDasharray={circ} strokeDashoffset={off} />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <span className="stat-num text-base font-bold">{Math.round(clamped)}%</span>
        <span className="mt-0.5 text-[9px] uppercase tracking-wider text-muted-foreground">SOC</span>
      </div>
    </div>
  );
}

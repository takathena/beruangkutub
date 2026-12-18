import type { ReactNode } from 'react';
import { cn } from '@/lib/api';

export interface MetricMode {
  label: string;
  value: string;
  unit?: string;
  sub: string;
  subAccent?: string;
}

export interface ToggleMetricCardProps {
  icon: ReactNode;
  accentColor: string;
  primary: MetricMode;
  secondary?: MetricMode;
  showSecondary?: boolean;
  onToggle?: () => void;
  className?: string;
  highlightBorder?: boolean;
  headerRight?: ReactNode;
}

// Komponen card toggle universal: dipakai ulang di 4 KPI card atas & card Ringkasan Bulan Ini.
export function ToggleMetricCard({
  icon, accentColor, primary, secondary, showSecondary = false, onToggle,
  className, highlightBorder = false, headerRight,
}: ToggleMetricCardProps) {
  const cur = showSecondary && secondary ? secondary : primary;
  const clickable = !!onToggle && !!secondary;

  return (
    <div
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      title={clickable ? 'Klik untuk ganti mode tampilan' : undefined}
      onClick={clickable ? onToggle : undefined}
      onKeyDown={clickable ? (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle?.(); } } : undefined}
      className={cn(
        'pb-card flex h-full flex-col p-3.5 overflow-hidden select-none',
        clickable && 'cursor-pointer',
        highlightBorder && 'border-emerald-500/70 ring-1 ring-emerald-500/20',
        className,
      )}
    >
      <div className="flex items-center justify-between gap-2 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
        <div className="flex items-center gap-2 min-w-0">
          <span className="grid h-7 w-7 shrink-0 place-items-center" style={{ color: accentColor }}>{icon}</span>
          <span className="truncate">{cur.label}</span>
        </div>
        {headerRight}
      </div>

      <div key={showSecondary ? 'b' : 'a'} className="fade-swap mt-2">
        <div className="flex items-baseline gap-1.5">
          <span className="stat-num text-[24px] font-bold leading-none tracking-tight">{cur.value}</span>
          {cur.unit && <span className="text-[11px] font-medium text-muted-foreground">{cur.unit}</span>}
        </div>
        {cur.subAccent && (
          <div className="mt-1 stat-num text-sm font-bold text-emerald-500">{cur.subAccent}</div>
        )}
        <div className="mt-1.5 text-[11px] text-muted-foreground leading-snug">
          {cur.sub}
        </div>
      </div>
    </div>
  );
}

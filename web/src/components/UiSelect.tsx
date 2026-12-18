import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/api';

export interface UiSelectOption {
  value: string;
  label: string;
  dot?: 'online' | 'offline';
}

export interface UiSelectProps {
  value: string;
  onChange: (value: string) => void;
  options: UiSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  dot?: 'online' | 'offline';
}

export function UiSelect({
  value,
  onChange,
  options,
  placeholder = 'Pilih...',
  disabled = false,
  ariaLabel,
  className,
  dot,
}: UiSelectProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = options.find((o) => o.value === value);
  const leadDot = dot ?? current?.dot;

  return (
    <div ref={rootRef} className={cn('relative inline-block w-full', className)}>
      <button
        type="button"
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => !disabled && setOpen((v) => !v)}
        className={cn(
          'flex h-full w-full items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-left text-[12.5px] leading-none outline-none transition focus:ring-2 focus:ring-primary/40 disabled:cursor-not-allowed disabled:opacity-50',
          className,
        )}
      >
        <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
          {leadDot && (
            <span
              className={cn(
                'h-2 w-2 shrink-0 rounded-full',
                leadDot === 'online' ? 'bg-emerald-500' : 'bg-muted-foreground/50',
              )}
            />
          )}
          <span className={cn('truncate', !current && 'text-muted-foreground')}>
            {current ? current.label : placeholder}
          </span>
        </span>
        <ChevronDown
          className={cn(
            'h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
            open && 'rotate-180',
          )}
        />
      </button>

      {open && (
        <div
          role="listbox"
          className="absolute left-0 top-full z-50 mt-1 max-h-60 w-full min-w-[160px] overflow-y-auto rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-xl"
        >
          {options.length === 0 ? (
            <div className="px-2.5 py-2 text-xs text-muted-foreground">Tidak ada pilihan</div>
          ) : (
            options.map((opt) => {
              const selected = opt.value === value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  onClick={() => {
                    onChange(opt.value);
                    setOpen(false);
                  }}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition hover:bg-accent',
                    selected && 'bg-accent/70 font-semibold',
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-center gap-2 truncate">
                    {opt.dot && (
                      <span
                        className={cn(
                          'h-2 w-2 shrink-0 rounded-full',
                          opt.dot === 'online' ? 'bg-emerald-500' : 'bg-muted-foreground/50',
                        )}
                      />
                    )}
                    <span className="truncate">{opt.label}</span>
                  </span>
                  {selected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" />}
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

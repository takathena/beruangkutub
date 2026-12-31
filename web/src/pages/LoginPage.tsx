import { useState } from 'react';
import { Eye, EyeOff, ArrowRight, ShieldCheck } from 'lucide-react';
import { BearLogo } from '@/components/DeviceVisuals';
import { EnergyFlow } from '@/components/EnergyFlow';
import { apiPost, cn } from '@/lib/api';
import { useApp } from '@/lib/store';
import { toast } from 'sonner';

export function LoginPage() {
  const { loadBootstrap } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPw, setShowPw] = useState(false);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!email || !password) return;
    setBusy(true);
    try {
      await apiPost('/api/auth/login', { email, password });
      await loadBootstrap();
    } catch (err: unknown) {
      const msg = (err as { data?: { message?: string; error?: string } })?.data?.message ?? 'Email atau kata sandi salah';
      toast.error(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 md:p-8 bg-background text-foreground">
      <div className="grid w-full max-w-5xl items-center gap-8 lg:grid-cols-[1.15fr_1fr]">
        <section className="hidden lg:block space-y-4">
          <div className="inline-flex items-center gap-2.5">
            <BearLogo className="h-9 w-9" />
            <div>
              <div className="text-base font-bold leading-none">PolarBear Lite</div>
              <div className="mt-1 text-[10px] uppercase tracking-[0.18em] text-muted-foreground">SOLAR COMMAND CENTER</div>
            </div>
          </div>
          <h1 className="text-4xl font-bold tracking-tight leading-tight">
            Seluruh energi rumah,<br /><span className="text-gradient">dalam satu layar.</span>
          </h1>
          <div className="rounded-3xl border border-border/60 bg-card/90 p-2">
            <EnergyFlow online pvW={3240} pv1W={2040} pv2W={1200} loadW={780} battW={-1460} soc={78} gridW={0} />
          </div>
        </section>

        <section className="mx-auto w-full max-w-md">
          <div className="pb-card p-6 md:p-7">
            <div className="mb-6 flex items-center gap-2.5">
              <BearLogo className="h-8 w-8 lg:hidden" />
              <div>
                <h2 className="text-xl font-bold tracking-tight">Masuk ke Dashboard</h2>
                <p className="mt-1 text-xs text-muted-foreground">Pantau panel surya, baterai, dan inverter secara real-time.</p>
              </div>
            </div>

            <form className="space-y-4" onSubmit={(e) => void submit(e)}>
              <label className="block space-y-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Email</span>
                <input
                  type="email"
                  autoComplete="username"
                  required
                  autoFocus
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="nama@domain.id"
                  className="h-11 w-full rounded-xl border border-input bg-background/60 px-3 text-sm outline-none focus:ring-2 focus:ring-primary/50"
                />
              </label>

              <label className="block space-y-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Kata Sandi</span>
                <div className="relative">
                  <input
                    type={showPw ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="h-11 w-full rounded-xl border border-input bg-background/60 pl-3 pr-10 text-sm outline-none focus:ring-2 focus:ring-primary/50"
                  />
                  <button
                    type="button"
                    aria-label={showPw ? 'Sembunyikan' : 'Tampilkan'}
                    onClick={() => setShowPw((v) => !v)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showPw ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </label>

              <button
                type="submit"
                disabled={busy || !email || !password}
                className={cn(
                  'inline-flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-primary text-sm font-semibold text-primary-foreground shadow-lg shadow-primary/20 transition hover:opacity-95 disabled:opacity-50',
                )}
              >
                {busy ? 'Memeriksa…' : (<>Masuk <ArrowRight className="h-4 w-4" /></>)}
              </button>
            </form>

            <div className="mt-5 flex items-start gap-2 rounded-xl border border-border/60 bg-muted/30 px-3 py-2.5 text-[10px] leading-relaxed text-muted-foreground">
              <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0 text-energy" />
              <span>Koneksi terenkripsi. Lupa kata sandi? Hubungi admin untuk reset aman.</span>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

import { useEffect, useState } from 'react';
import { MapPin } from 'lucide-react';
import { apiGet } from '@/lib/api';
import { UiSelect } from '@/components/UiSelect';

interface RegionItem {
  code: string;
  name: string;
}

export interface RegionSelection {
  label: string;
  lat: number | null;
  lon: number | null;
}

export function RegionCascadePicker({
  onSelect,
  initialLabel,
}: {
  onSelect: (sel: RegionSelection) => void;
  initialLabel?: string | null;
}) {
  const [provs, setProvs] = useState<RegionItem[]>([]);
  const [regs, setRegs] = useState<RegionItem[]>([]);
  const [dists, setDists] = useState<RegionItem[]>([]);
  const [vills, setVills] = useState<RegionItem[]>([]);

  const [prov, setProv] = useState('');
  const [reg, setReg] = useState('');
  const [dist, setDist] = useState('');
  const [vill, setVill] = useState('');
  const [resolving, setResolving] = useState(false);
  const [resolvedCoord, setResolvedCoord] = useState<{ lat: number; lon: number } | null>(null);

  useEffect(() => {
    apiGet<{ items: RegionItem[] }>('/api/regions?level=provinces')
      .then((r) => setProvs(r.items ?? []))
      .catch(() => {});
  }, []);

  const pickProv = async (code: string) => {
    setProv(code);
    setReg('');
    setDist('');
    setVill('');
    setRegs([]);
    setDists([]);
    setVills([]);
    setResolvedCoord(null);
    if (!code) return;
    const r = await apiGet<{ items: RegionItem[] }>(`/api/regions?level=regencies&code=${encodeURIComponent(code)}`).catch(() => ({ items: [] }));
    setRegs(r.items ?? []);
  };

  const pickReg = async (code: string) => {
    setReg(code);
    setDist('');
    setVill('');
    setDists([]);
    setVills([]);
    setResolvedCoord(null);
    if (!code) return;
    const r = await apiGet<{ items: RegionItem[] }>(`/api/regions?level=districts&code=${encodeURIComponent(code)}`).catch(() => ({ items: [] }));
    setDists(r.items ?? []);
  };

  const pickDist = async (code: string) => {
    setDist(code);
    setVill('');
    setVills([]);
    setResolvedCoord(null);
    if (!code) return;
    const r = await apiGet<{ items: RegionItem[] }>(`/api/regions?level=villages&code=${encodeURIComponent(code)}`).catch(() => ({ items: [] }));
    setVills(r.items ?? []);
  };

  const pickVill = async (code: string) => {
    setVill(code);
    setResolvedCoord(null);
    if (!code) return;
    const pName = provs.find((x) => x.code === prov)?.name ?? '';
    const rName = regs.find((x) => x.code === reg)?.name ?? '';
    const dName = dists.find((x) => x.code === dist)?.name ?? '';
    const vName = vills.find((x) => x.code === code)?.name ?? '';
    const label = [vName, dName, rName].filter(Boolean).join(', ') || pName;

    setResolving(true);
    try {
      const res = await apiGet<{ ok: boolean; lat?: number; lon?: number }>(`/api/regions?level=resolve&code=${encodeURIComponent(code)}`);
      if (res.ok && typeof res.lat === 'number' && typeof res.lon === 'number') {
        setResolvedCoord({ lat: res.lat, lon: res.lon });
        onSelect({ label, lat: res.lat, lon: res.lon });
        return;
      }
      // Fallback via Nominatim bila desa belum ada di adm4.csv
      const geo = await apiGet<{ results: Array<{ lat: number; lon: number }> }>(
        `/api/geocode?q=${encodeURIComponent([dName, rName, pName].filter(Boolean).join(' '))}`
      );
      const first = geo.results?.[0];
      if (first) {
        setResolvedCoord({ lat: first.lat, lon: first.lon });
        onSelect({ label, lat: first.lat, lon: first.lon });
        return;
      }
      onSelect({ label, lat: null, lon: null });
    } finally {
      setResolving(false);
    }
  };

  return (
    <div className="rounded-xl border border-[var(--border)] p-3 space-y-2.5 bg-[var(--secondary)]/30">
      <div className="flex items-center justify-between gap-2 text-[11.5px] font-medium">
        <span className="flex items-center gap-1.5">
          <MapPin className="size-3.5 text-[var(--accent-blue)]" /> Pilih Wilayah BMKG (Berjenjang)
        </span>
        {initialLabel && (
          <span className="text-[11px] text-[var(--muted-foreground)] truncate max-w-[200px]">{initialLabel}</span>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div>
          <label className="block text-[10.5px] text-[var(--muted-foreground)] mb-1">1. Provinsi</label>
          <UiSelect
            value={prov}
            onChange={(v) => void pickProv(v)}
            placeholder="-- Pilih Provinsi --"
            className="h-9 text-[12px]"
            options={provs.map((p) => ({ value: p.code, label: p.name }))}
          />
        </div>

        <div>
          <label className="block text-[10.5px] text-[var(--muted-foreground)] mb-1">2. Kabupaten / Kota</label>
          <UiSelect
            value={reg}
            onChange={(v) => void pickReg(v)}
            disabled={!prov}
            placeholder="-- Pilih Kab / Kota --"
            className="h-9 text-[12px]"
            options={regs.map((r) => ({ value: r.code, label: r.name }))}
          />
        </div>

        <div>
          <label className="block text-[10.5px] text-[var(--muted-foreground)] mb-1">3. Kecamatan</label>
          <UiSelect
            value={dist}
            onChange={(v) => void pickDist(v)}
            disabled={!reg}
            placeholder="-- Pilih Kecamatan --"
            className="h-9 text-[12px]"
            options={dists.map((d) => ({ value: d.code, label: d.name }))}
          />
        </div>

        <div>
          <label className="block text-[10.5px] text-[var(--muted-foreground)] mb-1">4. Desa / Kelurahan</label>
          <UiSelect
            value={vill}
            onChange={(v) => void pickVill(v)}
            disabled={!dist}
            placeholder="-- Pilih Desa / Kel. --"
            className="h-9 text-[12px]"
            options={vills.map((v) => ({ value: v.code, label: v.name }))}
          />
        </div>
      </div>

      {(resolving || resolvedCoord) && (
        <div className="text-[11px] text-[var(--muted-foreground)] stat-num">
          {resolving
            ? 'Mencocokkan titik BMKG...'
            : `Koordinat BMKG terkunci: ${resolvedCoord!.lat.toFixed(4)}, ${resolvedCoord!.lon.toFixed(4)}`}
        </div>
      )}
    </div>
  );
}

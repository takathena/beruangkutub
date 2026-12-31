import { useState, type ChangeEvent } from 'react';
import { Download, FileUp, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { apiPost } from '@/lib/api';
import { ActionButton } from '@/components/hairline/action-button';

interface ParsedProfile {
  key: string;
  vendor: string;
  model: string;
  baudrate: number;
  description: string;
  decoder: {
    input: Array<Record<string, unknown>>;
    holding: Array<Record<string, unknown>>;
  };
  writable: Array<Record<string, unknown>>;
  metrics: Array<Record<string, unknown>>;
}

function slugify(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

function splitCsvRow(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQ = !inQ;
      }
    } else if ((ch === ',' || ch === ';') && !inQ) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseUniversalProfile(rawText: string, fileName: string): ParsedProfile {
  const baseName = fileName.replace(/\.[^.]+$/, '');
  const trimmed = rawText.trim();

  // 1. Try JSON (official schema OR flexible aliases)
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const obj = JSON.parse(trimmed) as Record<string, unknown>;
    const vendor = String(obj.vendor ?? obj.brand ?? obj.manufacturer ?? 'Custom').trim();
    const model = String(obj.model ?? obj.name ?? baseName ?? 'Inverter').trim();
    const key = String(obj.key ?? obj.id ?? slugify(`${vendor}-${model}`)).trim() || slugify(baseName);
    const baudrate = Number(obj.baudrate ?? obj.baud ?? 9600) || 9600;
    const description = String(obj.description ?? obj.desc ?? `${vendor} ${model}`).trim();

    const decRaw = (obj.decoder as Record<string, unknown> | undefined) ?? {};
    const decInput = (Array.isArray(decRaw.input)
      ? decRaw.input
      : Array.isArray(obj.inputRegisters)
        ? obj.inputRegisters
        : Array.isArray(obj.registers)
          ? obj.registers
          : []) as Array<Record<string, unknown>>;
    const decHolding = (Array.isArray(decRaw.holding)
      ? decRaw.holding
      : Array.isArray(obj.holdingRegisters)
        ? obj.holdingRegisters
        : []) as Array<Record<string, unknown>>;

    const writable = (Array.isArray(obj.writable)
      ? obj.writable
      : Array.isArray(obj.settings)
        ? obj.settings
        : Array.isArray(obj.controls)
          ? obj.controls
          : []) as Array<Record<string, unknown>>;

    const metrics = (Array.isArray(obj.metrics)
      ? obj.metrics
      : decInput.map((r) => ({
          name: String(r.label ?? r.k ?? r.name ?? 'Register'),
          register: `reg ${r.i ?? r.reg ?? 0}`,
          unit: String(r.unit ?? ''),
          access: 'R',
        }))) as Array<Record<string, unknown>>;

    return {
      key,
      vendor,
      model,
      baudrate,
      description,
      decoder: { input: decInput, holding: decHolding },
      writable,
      metrics,
    };
  }

  // 2. Parse CSV (Excel/spreadsheet universal format)
  const lines = trimmed.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('#'));
  if (lines.length < 2) throw new Error('Format file harus JSON atau CSV dengan baris header + minimal 1 register.');

  const headers = splitCsvRow(lines[0]).map((h) => h.toLowerCase().trim());
  const idx = (names: string[]) => headers.findIndex((h) => names.includes(h));
  const iSection = idx(['section', 'fc', 'kind', 'type_reg', 'source']);
  const iReg = idx(['reg', 'i', 'addr', 'address', 'register']);
  const iKey = idx(['k', 'id', 'key', 'name']);
  const iType = idx(['t', 'type', 'datatype', 'data_type']);
  const iScale = idx(['s', 'scale', 'multiplier']);
  const iLabel = idx(['label', 'title', 'desc']);
  const iUnit = idx(['unit', 'satuan']);
  const iMin = idx(['min']);
  const iMax = idx(['max']);
  const iOptions = idx(['options', 'choices']);
  const iDanger = idx(['danger', 'risky']);

  if (iReg < 0 || iKey < 0) {
    throw new Error('CSV wajib punya minimal kolom "reg" (atau "addr"/"i") dan "k" (atau "id"/"key").');
  }

  const decInput: Array<Record<string, unknown>> = [];
  const decHolding: Array<Record<string, unknown>> = [];
  const writable: Array<Record<string, unknown>> = [];
  const metrics: Array<Record<string, unknown>> = [];

  for (let r = 1; r < lines.length; r++) {
    const cols = splitCsvRow(lines[r]);
    const regNum = Number(cols[iReg]);
    const rk = (cols[iKey] || '').trim();
    if (!rk || !Number.isFinite(regNum)) continue;

    const sec = iSection >= 0 ? cols[iSection].toLowerCase() : 'input';
    const rType = iType >= 0 && cols[iType] ? cols[iType] : 'u16';
    const rScale = iScale >= 0 && cols[iScale] ? Number(cols[iScale]) || 1 : 1;
    const rLabel = iLabel >= 0 && cols[iLabel] ? cols[iLabel] : rk;
    const rUnit = iUnit >= 0 ? cols[iUnit] : '';

    if (sec === 'writable' || sec === 'write' || sec === 'setting') {
      const wObj: Record<string, unknown> = {
        id: rk,
        label: rLabel,
        reg: regNum,
        scale: rScale,
        danger: iDanger >= 0 && ['true', '1', 'yes', 'ya'].includes((cols[iDanger] || '').toLowerCase()),
      };
      if (iOptions >= 0 && cols[iOptions]) {
        wObj.options = cols[iOptions].split('|').map((s) => s.trim()).filter(Boolean);
      } else {
        if (iMin >= 0 && cols[iMin] !== '') wObj.min = Number(cols[iMin]);
        if (iMax >= 0 && cols[iMax] !== '') wObj.max = Number(cols[iMax]);
      }
      writable.push(wObj);
      decHolding.push({ i: regNum, k: rk });
    } else if (sec === 'holding' || sec === '3' || sec === 'fc03') {
      decInput.push({ i: regNum, k: rk, t: rType, s: rScale });
      metrics.push({ name: rLabel, register: `reg ${regNum}`, unit: rUnit, access: 'R' });
    } else {
      decInput.push({ i: regNum, k: rk, t: rType, s: rScale });
      metrics.push({ name: rLabel, register: `reg ${regNum}`, unit: rUnit, access: 'R' });
    }
  }

  return {
    key: slugify(baseName) || 'custom-inverter',
    vendor: 'Custom',
    model: baseName || 'Inverter Baru',
    baudrate: 9600,
    description: `Diimpor dari ${fileName}`,
    decoder: { input: decInput, holding: decHolding },
    writable,
    metrics,
  };
}

const SAMPLE_JSON = {
  key: 'eastron-custom-5k',
  vendor: 'Eastron / Custom',
  model: 'Hybrid 5K',
  baudrate: 9600,
  description: 'Contoh profil inverter universal JSON',
  decoder: {
    input: [
      { i: 186, k: 'pv1_w', t: 'u16', s: 1 },
      { i: 178, k: 'load_w', t: 's16', s: 1 },
      { i: 184, k: 'soc', t: 'u16', s: 1 },
      { i: 150, k: 'grid_v', t: 'u16', s: 0.1 },
    ],
    holding: [{ i: 1, k: 'work_mode' }],
  },
  writable: [
    { id: 'work_mode', label: 'Mode Kerja', reg: 1, options: ['Zero Export', 'Selling First'], danger: false },
  ],
  metrics: [
    { name: 'PV Power', register: '186', unit: 'W', access: 'R' },
    { name: 'Battery SOC', register: '184', unit: '%', access: 'R' },
  ],
};

const SAMPLE_CSV = [
  'section,reg,key,type,scale,label,unit,min,max,options,danger',
  'input,1,pv1_v,u16,0.1,Tegangan PV1,V,,,,',
  'input,3,pv1_w,u32,0.1,Daya PV1,W,,,,',
  'input,18,soc,u16,1,SOC Baterai,%,,,,',
  'writable,1,output_source_priority,u16,1,Prioritas Sumber Output,,,SBU|SOL|UTI|SUB,false',
  'writable,35,bulk_v,u16,0.1,Voltase Bulk,V,50,58,,true',
].join('\n');

function downloadText(filename: string, content: string) {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

export function ProfileUploader({ onSaved }: { onSaved: () => Promise<void> }) {
  const [openForm, setOpenForm] = useState(false);
  const [keyId, setKeyId] = useState('');
  const [vendor, setVendor] = useState('');
  const [model, setModel] = useState('');
  const [baudrate, setBaudrate] = useState('9600');
  const [description, setDescription] = useState('');
  const [parsedData, setParsedData] = useState<Pick<ParsedProfile, 'decoder' | 'writable' | 'metrics'>>({
    decoder: { input: [], holding: [] },
    writable: [],
    metrics: [],
  });
  const [sourceInfo, setSourceInfo] = useState('');

  const handleFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      const parsed = parseUniversalProfile(txt, file.name);
      setKeyId(parsed.key);
      setVendor(parsed.vendor);
      setModel(parsed.model);
      setBaudrate(String(parsed.baudrate));
      setDescription(parsed.description);
      setParsedData({
        decoder: parsed.decoder,
        writable: parsed.writable,
        metrics: parsed.metrics,
      });
      setSourceInfo(
        `${file.name} (${parsed.decoder.input.length} input, ${parsed.decoder.holding.length} holding, ${parsed.writable.length} writable)`
      );
      setOpenForm(true);
      toast.success(`File profil "${file.name}" berhasil dibaca.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Gagal membaca file profil.');
    } finally {
      e.target.value = '';
    }
  };

  const saveProfile = async () => {
    if (!keyId.trim() || !vendor.trim() || !model.trim()) {
      toast.error('Key, Vendor, dan Model wajib diisi.');
      throw new Error('missing');
    }
    await apiPost('/api/admin', {
      action: 'profile-create',
      key: keyId.trim(),
      vendor: vendor.trim(),
      model: model.trim(),
      baudrate: Number(baudrate) || 9600,
      description: description.trim(),
      decoder: parsedData.decoder,
      writable: parsedData.writable,
      metrics: parsedData.metrics,
    });
    toast.success(`Profil "${model}" ditambahkan.`);
    setOpenForm(false);
    setSourceInfo('');
    await onSaved();
  };

  return (
    <div className="pb-card p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-[14px] font-semibold">Tambah Profil Inverter Universal (Super Admin)</h2>
          <p className="text-[11.5px] text-[var(--muted-foreground)]">
            Upload file profil format <strong>.json</strong> atau <strong>.csv</strong> (daftar register Modbus) tanpa perlu edit kode.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => downloadText('contoh-profil-inverter.json', JSON.stringify(SAMPLE_JSON, null, 2))}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 text-[11.5px] hover:bg-[var(--secondary)]"
          >
            <Download className="size-3.5" /> Contoh JSON
          </button>
          <button
            type="button"
            onClick={() => downloadText('contoh-profil-inverter.csv', SAMPLE_CSV)}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border)] px-2.5 text-[11.5px] hover:bg-[var(--secondary)]"
          >
            <Download className="size-3.5" /> Contoh CSV
          </button>
          <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg bg-[var(--primary)] px-3 text-[11.5px] font-semibold text-white hover:opacity-90">
            <FileUp className="size-3.5" /> Upload File Profil
            <input type="file" accept=".json,.csv,.txt" onChange={(e) => void handleFile(e)} className="hidden" />
          </label>
          {!openForm && (
            <button
              type="button"
              onClick={() => setOpenForm(true)}
              className="inline-flex h-8 items-center gap-1 rounded-lg border border-[var(--border)] px-2.5 text-[11.5px] hover:bg-[var(--secondary)]"
            >
              <Plus className="size-3.5" /> Input Manual
            </button>
          )}
        </div>
      </div>

      {openForm && (
        <div className="space-y-3 border-t border-[var(--border)] pt-3">
          {sourceInfo && (
            <div className="rounded-lg bg-emerald-500/10 border border-emerald-500/30 px-3 py-2 text-[11.5px] text-emerald-500">
              Terdeteksi: <strong>{sourceInfo}</strong>
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Profile Key (unik)</label>
              <input value={keyId} onChange={(e) => setKeyId(e.target.value)} placeholder="mis. deye-3ph-12k" className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[12.5px] font-mono" />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Vendor / Merk</label>
              <input value={vendor} onChange={(e) => setVendor(e.target.value)} placeholder="mis. Deye / Growatt" className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[12.5px]" />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Model Inverter</label>
              <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="mis. SUN-12K-SG04LP3" className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[12.5px]" />
            </div>
            <div>
              <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Baudrate</label>
              <input type="number" value={baudrate} onChange={(e) => setBaudrate(e.target.value)} className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[12.5px] stat-num" />
            </div>
          </div>
          <div>
            <label className="block text-[11px] text-[var(--muted-foreground)] mb-1">Deskripsi</label>
            <input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Keterangan singkat profil inverter" className="w-full h-9 rounded-lg border border-[var(--border)] bg-[var(--background)] px-3 text-[12.5px]" />
          </div>
          <div className="flex items-center gap-2">
            <ActionButton
              action={saveProfile}
              label="Simpan Profil"
              labels={{ idle: 'Simpan Profil', pending: 'Menyimpan...', success: 'Tersimpan', error: 'Gagal' }}
              size="sm"
            />
            <button
              type="button"
              onClick={() => setOpenForm(false)}
              className="h-8 px-3 rounded-lg border border-[var(--border)] text-[12px]"
            >
              Batal
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

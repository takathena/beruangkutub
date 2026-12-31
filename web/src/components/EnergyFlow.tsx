// Diagram aliran energi SVG orthogonal siku 90° tegas tanpa node gateway (persis PolarBear).
const numFmt = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
const W = (v: number) => `${numFmt.format(v)} W`;

const PV_PATH = 'M 104 82 L 236 82 L 236 158 L 363 158';
const GRID_PATH = 'M 104 259 L 236 259 L 236 182 L 363 182';
const BATT_CHARGE_PATH = 'M 363 158 L 490 158 L 490 87 L 600 87';
const BATT_DISCHARGE_PATH = 'M 600 87 L 490 87 L 490 158 L 363 158';
const LOAD_PATH = 'M 363 182 L 490 182 L 490 262 L 600 262';

const FLOW_PALETTE = ['#ffffff', '#22c55e', '#14b8a6', '#2dd4bf', '#4ade80', '#34d399', '#5eead4', '#86efac'];
const COMET_R = [5, 3.2, 2.8, 2.3, 1.9, 1.5, 1.2, 0.9];

function Comet({ path, dur }: { path: string; dur: number }) {
  return (
    <>
      {COMET_R.map((r, i) => {
        const peak = 1 - i * 0.09;
        const beginS = `${(i * dur * 0.045).toFixed(3)}s`;
        return (
          <circle key={i} cx={-200} cy={-200} r={r} opacity={0} fill={FLOW_PALETTE[i % FLOW_PALETTE.length]} filter="url(#flowGlow)">
            <animateMotion dur={`${dur}s`} begin={beginS} repeatCount="indefinite" rotate="auto" path={path} />
            <animate attributeName="opacity" values={`${peak};${(peak * 0.35).toFixed(2)};${peak}`} dur="0.8s" begin={beginS} repeatCount="indefinite" />
          </circle>
        );
      })}
    </>
  );
}

export interface EnergyFlowProps {
  online: boolean;
  pvW: number;
  /** Daya per MPPT — ditampilkan dalam satu baris "MPPT1 / MPPT2" saat tersedia. */
  pv1W?: number | null;
  pv2W?: number | null;
  loadW: number;
  battW: number;
  soc: number;
  gridW: number;
}

export function EnergyFlow({ online, pvW, pv1W, pv2W, loadW, battW, soc, gridW }: EnergyFlowProps) {
  const charging = battW < -1;
  const discharging = battW > 1;
  const battFlow = Math.abs(battW);
  const hasSplit = pv1W != null && pv2W != null;
  const pv1 = hasSplit ? pv1W ?? 0 : 0;
  const pv2 = hasSplit ? pv2W ?? 0 : 0;
  // Satu jalur saja: aktif bila total PV mengalir (cukup satu MPPT aktif pun aliran tetap hidup).
  const pvActive = online && pvW > 5;
  const loadActive = online && loadW > 5;
  const gridActive = online && gridW > 5;
  const battActive = online && battFlow > 5;

  const flowStyle = (active: boolean, reverse = false): React.CSSProperties => ({
    stroke: active ? '#22c55e' : 'color-mix(in oklab, var(--foreground) 14%, transparent)',
    opacity: active ? 1 : 0.75,
    ...(reverse ? { animationDirection: 'reverse' } : {}),
  });

  return (
    <div className="relative w-full overflow-hidden">
      <svg viewBox="0 0 720 340" className="w-full h-auto" role="img" aria-label="Diagram aliran energi">
        <defs>
          <filter id="flowGlow" x="-80" y="-80" width="880" height="500" filterUnits="userSpaceOnUse">
            <feGaussianBlur stdDeviation="4" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        {pvActive && <path d={PV_PATH} fill="none" style={{ stroke: '#14b8a6' }} strokeWidth="9" opacity="0.38" filter="url(#flowGlow)" strokeLinejoin="miter" strokeLinecap="square" />}
        {loadActive && <path d={LOAD_PATH} fill="none" style={{ stroke: '#14b8a6' }} strokeWidth="9" opacity="0.38" filter="url(#flowGlow)" strokeLinejoin="miter" strokeLinecap="square" />}
        {battActive && <path d={BATT_CHARGE_PATH} fill="none" style={{ stroke: '#14b8a6' }} strokeWidth="9" opacity="0.38" filter="url(#flowGlow)" strokeLinejoin="miter" strokeLinecap="square" />}
        {gridActive && <path d={GRID_PATH} fill="none" style={{ stroke: '#14b8a6' }} strokeWidth="9" opacity="0.38" filter="url(#flowGlow)" strokeLinejoin="miter" strokeLinecap="square" />}

        <path d={PV_PATH} fill="none" strokeWidth={pvActive ? 3.5 : 2.2} strokeLinejoin="miter" className="flow-dash" style={flowStyle(pvActive)} />
        <path d={LOAD_PATH} fill="none" strokeWidth={loadActive ? 3.5 : 2.2} strokeLinejoin="miter" className="flow-dash" style={flowStyle(loadActive)} />
        <path d={BATT_CHARGE_PATH} fill="none" strokeWidth={battActive ? 3.5 : 2.2} strokeLinejoin="miter" className="flow-dash" style={flowStyle(battActive, battActive && !charging)} />
        <path d={GRID_PATH} fill="none" strokeWidth={gridActive ? 3.5 : 2.2} strokeLinejoin="miter" className="flow-dash" style={flowStyle(gridActive)} />

        {pvActive && <path d={PV_PATH} fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinejoin="miter" style={{ strokeDasharray: '8 24', animation: 'flowDash 1.1s linear infinite' }} />}
        {loadActive && <path d={LOAD_PATH} fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinejoin="miter" style={{ strokeDasharray: '8 24', animation: 'flowDash 1.1s linear infinite' }} />}
        {battActive && <path d={BATT_CHARGE_PATH} fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinejoin="miter" style={{ strokeDasharray: '8 24', animation: 'flowDash 1.1s linear infinite', animationDirection: !charging ? 'reverse' : 'normal' }} />}
        {gridActive && <path d={GRID_PATH} fill="none" stroke="#ffffff" strokeWidth="2.2" strokeLinejoin="miter" style={{ strokeDasharray: '8 24', animation: 'flowDash 1.1s linear infinite' }} />}

        {pvActive && <Comet path={PV_PATH} dur={Math.max(1.6, 4.4 - Math.min(2.4, pvW / 1600))} />}
        {loadActive && <Comet path={LOAD_PATH} dur={2.6} />}
        {battActive && <Comet path={charging ? BATT_CHARGE_PATH : BATT_DISCHARGE_PATH} dur={Math.max(1.5, 4.2 - Math.min(2.4, battFlow / 900))} />}
        {gridActive && <Comet path={GRID_PATH} dur={2.8} />}

        <g className={pvActive ? '' : 'opacity-60'}>
          <image href="/flow/pv-sun.webp" x="68" y="46" width="72" height="72" preserveAspectRatio="xMidYMid meet" />
          {hasSplit ? (
            <>
              <text x="104" y="132" textAnchor="middle" fontSize="10.5" fontWeight="700" fill="var(--foreground)">PLTS · 2 MPPT</text>
              <text x="104" y="149" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="var(--solar)" className="stat-num">{W(pv1)} / {W(pv2)}</text>
            </>
          ) : (
            <>
              <text x="104" y="136" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">PLTS</text>
              <text x="104" y="152" textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--solar)" className="stat-num">{W(pvW)}</text>
            </>
          )}
        </g>

        <g className={battActive ? '' : 'opacity-60'}>
          <image href="/flow/battery.webp" x="577" y="49" width="46" height="76" preserveAspectRatio="xMidYMid meet" />
          <text x="600" y="136" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">BATERAI · {Math.round(soc)}%</text>
          <text x="600" y="152" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--grid)" className="stat-num">
            {charging ? '↑ ' : discharging ? '↓ ' : ''}{W(battFlow)}
          </text>
        </g>

        <g className={loadActive ? '' : 'opacity-60'}>
          <image href="/flow/house.webp" x="536" y="224" width="128" height="77" preserveAspectRatio="xMidYMid meet" />
          <text x="600" y="316" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">BEBAN</text>
          <text x="600" y="332" textAnchor="middle" fontSize="13" fontWeight="700" fill="var(--battery)" className="stat-num">{W(loadW)}</text>
        </g>

        <g className={gridActive ? '' : 'opacity-60'}>
          <image href="/flow/grid-tower.webp" x="78" y="224" width="52" height="70" preserveAspectRatio="xMidYMid meet" style={{ filter: 'brightness(1.55)' }} />
          <text x="104" y="310" textAnchor="middle" fontSize="11" fontWeight="700" fill="var(--foreground)">PLN</text>
          <text x="104" y="326" textAnchor="middle" fontSize="12" fontWeight="700" fill="var(--battery)" className="stat-num">
            {gridW > 5 ? W(gridW) : '0 W'}
          </text>
        </g>

        <g>
          <image href="/flow/inverter.webp" x="331" y="128" width="64" height="84" preserveAspectRatio="xMidYMid meet" />
          <text x="363" y="120" textAnchor="middle" fontSize="10.5" fontWeight="700" letterSpacing="1.6" fill="var(--muted-foreground)" style={{ paintOrder: 'stroke', stroke: 'var(--card)', strokeWidth: 5 }}>
            INVERTER
          </text>
        </g>
      </svg>
    </div>
  );
}

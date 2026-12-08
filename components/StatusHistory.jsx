// asentum-explorer · Pieces of the /status history view: the per-component
// uptime bar and the small line charts. Both read the bucketed answer of the
// status collector (/api/status/history), one cell or point per bucket.
//
// milkie · 2026

import { useEffect, useRef, useState } from 'react';

export const STATE_COLOR = { o: '#5CC780', d: '#F2AD33', x: '#E07A77', '-': 'var(--x-F0EFEB)' };
export const STATE_NAME = { o: 'Operational', d: 'Degraded', x: 'Down', '-': 'No checks' };
const CHAR = { ok: 'o', degraded: 'd', down: 'x' };

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad = (n) => String(n).padStart(2, '0');
export const utcDay = (ts) => { const d = new Date(ts); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; };
export const utcTime = (ts) => { const d = new Date(ts); return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`; };
export const utcStamp = (ts) => `${utcDay(ts)}, ${utcTime(ts)} UTC`;
export const bucketLabel = (from, bucketMs, i) => {
  const a = from + i * bucketMs, b = a + bucketMs;
  return `${utcDay(a)}, ${utcTime(a)} to ${utcDay(b) === utcDay(a) ? '' : utcDay(b) + ', '}${utcTime(b)} UTC`;
};

/** Width of an element, kept current as the layout changes. */
function useWidth() {
  const ref = useRef(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setW(Math.round(e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w];
}

/** Bucket under the pointer, for hover and tap. */
function usePick(count) {
  const [i, setI] = useState(null);
  const at = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    const k = Math.floor(((e.clientX - r.left) / r.width) * count);
    setI(Math.max(0, Math.min(count - 1, k)));
  };
  return [i, { onPointerMove: at, onPointerDown: at, onPointerLeave: () => setI(null) }];
}

function Tip({ i, count, children }) {
  if (i == null) return null;
  const x = ((i + 0.5) / count) * 100;
  // Keep the box inside the card near either edge.
  const shift = x < 20 ? '0%' : x > 80 ? '-100%' : '-50%';
  return (
    <div className="pointer-events-none absolute bottom-full z-20 mb-2 w-max max-w-[260px] rounded-[12px] border border-[#EFEDE8] bg-white px-3 py-2 text-[12px] font-medium text-[#323232] shadow-[0_8px_24px_rgba(0,0,0,0.12)]"
      style={{ left: `${x}%`, transform: `translateX(${shift})` }}>
      {children}
    </div>
  );
}

/** One cell per bucket, coloured by the worst state seen in it. */
export function UptimeBar({ states, bad, from, bucketMs }) {
  const count = states.length;
  const [i, pick] = usePick(count);
  const badAt = new Map((bad || []).map((b) => [b[0], b]));
  const b = i != null ? badAt.get(i) : null;
  const ch = i != null ? states[i] : null;
  return (
    <div className="relative mt-4 touch-none select-none" {...pick}>
      <div className="flex h-8 gap-px sm:gap-[2px]">
        {states.split('').map((c, k) => (
          <span key={k} className="min-w-0 flex-1 rounded-[2px]" style={{ background: STATE_COLOR[c] || STATE_COLOR['-'], opacity: i != null && i !== k ? 0.55 : 1 }} />
        ))}
      </div>
      <Tip i={i} count={count}>
        <div className="text-[#6A6A66]">{i != null && bucketLabel(from, bucketMs, i)}</div>
        <div className="mt-0.5 flex items-center gap-1.5 font-bold">
          <span className="h-2 w-2 rounded-full" style={{ background: STATE_COLOR[ch] }} />
          {STATE_NAME[ch]}
          {b && <span className="font-medium text-[#6A6A66]">· {b[2]} of {b[3]} checks</span>}
        </div>
        {b?.[4] && <div className="mt-0.5">{b[4]}</div>}
      </Tip>
    </div>
  );
}

// Round numbers for an axis from 0 to at least `max`, about four steps.
function niceScale(max) {
  if (!(max > 0)) return { top: 1, step: 0.25 };
  const raw = max / 4;
  const p = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw);
  return { top: Math.ceil(max / step) * step, step };
}

/**
 * Line chart over the history buckets. `main` is one number (or null) per
 * bucket; `peak` an optional second, fainter line (the bucket maximum).
 */
export function LineChart({ title, sub, main, peak, from, bucketMs, unit, digits = 0, fixedTop, goal, goalLabel, mainLabel = 'Average', peakLabel = 'Peak' }) {
  const [ref, width] = useWidth();
  const count = main.length;
  const [i, pick] = usePick(count);
  const H = 170, L = 44, R = 10, T = 10, B = 24;
  const vals = [...main, ...(peak || []), goal].filter((v) => v != null);
  const { top, step } = fixedTop ? { top: fixedTop, step: fixedTop / 4 } : niceScale(Math.max(0, ...vals) * 1.05);
  const pw = Math.max(10, width - L - R), ph = H - T - B;
  const x = (k) => L + ((k + 0.5) / count) * pw;
  const y = (v) => T + ph - (Math.min(v, top) / top) * ph;
  const path = (arr) => {
    let d = '', on = false;
    arr.forEach((v, k) => {
      if (v == null) { on = false; return; }
      d += `${on ? 'L' : 'M'}${x(k).toFixed(1)},${y(v).toFixed(1)}`;
      on = true;
    });
    return d;
  };
  const dots = (arr) => arr.map((v, k) => (v != null && arr[k - 1] == null && arr[k + 1] == null ? k : null)).filter((k) => k != null);
  const fmt = (v) => (v == null ? 'no data' : `${Number(v).toLocaleString('en-US', { maximumFractionDigits: digits, minimumFractionDigits: digits })}${unit}`);
  const ticksY = [];
  for (let v = 0; v <= top + 1e-9; v += step) ticksY.push(v);
  // x ticks on UTC midnights, or every 12 h / 6 h when the window is short.
  const to = from + count * bucketMs;
  const span = (to - from) / 3600_000;
  const every = (span <= 30 ? 6 : span <= 80 ? 12 : 24) * 3600_000;
  const ticksX = [];
  for (let t = Math.ceil(from / every) * every; t <= to; t += every) ticksX.push(t);
  const tx = (t) => L + ((t - from) / (to - from)) * pw;
  const last = [...main].reverse().find((v) => v != null);

  return (
    <div className="min-w-0 rounded-[24px] md:rounded-[28px] border border-[#EFEDE8] bg-white p-5 md:p-6">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <div className="fig text-[17px] md:text-[18px] font-semibold">{title}</div>
          <div className="text-[13px] font-medium text-[#6A6A66]">{sub}</div>
        </div>
        <div className="shrink-0 text-right">
          <div className="fig text-[20px] md:text-[22px] font-bold tabular-nums">{fmt(last)}</div>
          <div className="text-[12px] font-medium text-[#6A6A66]">latest</div>
        </div>
      </div>
      {(peak || goal != null) && (
        <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-[12px] font-medium text-[#6A6A66]">
          <span className="flex items-center gap-1.5"><span className="h-[2px] w-4 rounded" style={{ background: 'var(--x-4949DF)' }} />{mainLabel}</span>
          {peak && <span className="flex items-center gap-1.5"><span className="h-[2px] w-4 rounded opacity-40" style={{ background: 'var(--x-4949DF)' }} />{peakLabel}</span>}
          {goal != null && <span className="flex items-center gap-1.5"><span className="w-4 border-t-2 border-dashed" style={{ borderColor: 'var(--x-29995C)' }} />{goalLabel}</span>}
        </div>
      )}
      <div ref={ref} className="relative mt-3 touch-none select-none" style={{ height: H }} {...pick}>
        {width > 0 && (
          <svg width={width} height={H} className="block overflow-visible">
            {ticksY.map((v) => (
              <g key={v}>
                <line x1={L} x2={L + pw} y1={y(v)} y2={y(v)} stroke="var(--x-E8E6E1)" strokeWidth="1" />
                <text x={L - 8} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--x-6A6A66)">{Number(v.toFixed(2)).toLocaleString('en-US')}</text>
              </g>
            ))}
            {ticksX.map((t) => {
              const midnight = new Date(t).getUTCHours() === 0;
              return (
                <g key={t}>
                  <line x1={tx(t)} x2={tx(t)} y1={T + ph} y2={T + ph + 4} stroke="var(--x-B4B4AE)" strokeWidth="1" />
                  <text x={tx(t)} y={H - 6} textAnchor="middle" fontSize="11" fill="var(--x-6A6A66)">{midnight ? utcDay(t) : utcTime(t)}</text>
                </g>
              );
            })}
            {goal != null && <line x1={L} x2={L + pw} y1={y(goal)} y2={y(goal)} stroke="var(--x-29995C)" strokeWidth="1.5" strokeDasharray="5 4" />}
            {peak && <path d={path(peak)} fill="none" stroke="var(--x-4949DF)" strokeOpacity="0.35" strokeWidth="1.5" strokeLinejoin="round" />}
            <path d={path(main)} fill="none" stroke="var(--x-4949DF)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
            {dots(main).map((k) => <circle key={k} cx={x(k)} cy={y(main[k])} r="2.5" fill="var(--x-4949DF)" />)}
            {i != null && (
              <g>
                <line x1={x(i)} x2={x(i)} y1={T} y2={T + ph} stroke="var(--x-B4B4AE)" strokeWidth="1" />
                {main[i] != null && <circle cx={x(i)} cy={y(main[i])} r="4" fill="var(--x-4949DF)" />}
              </g>
            )}
          </svg>
        )}
        <Tip i={i} count={count}>
          <div className="text-[#6A6A66]">{i != null && bucketLabel(from, bucketMs, i)}</div>
          <div className="mt-0.5 font-bold">{mainLabel}: {i != null && fmt(main[i])}</div>
          {peak && i != null && <div>{peakLabel}: {fmt(peak[i])}</div>}
        </Tip>
      </div>
    </div>
  );
}

/** Contiguous trouble, from the collector's incident log, with incidents that
 *  started together for the same reason folded into one row. */
export function groupIncidents(list, names) {
  const rows = [];
  for (const inc of [...list].sort((a, b) => b.started - a.started)) {
    const same = rows.find((r) => r.detail === inc.detail && Math.abs(r.started - inc.started) <= 120_000);
    if (same) {
      same.names.push(names[inc.component] || inc.component);
      if (inc.worst === 'down') same.worst = 'down';
      same.ended = same.ended == null || inc.ended == null ? null : Math.max(same.ended, inc.ended);
      if (!same.note && inc.note) same.note = inc.note;
    } else {
      rows.push({ ...inc, names: [names[inc.component] || inc.component] });
    }
  }
  return rows;
}

export function duration(ms) {
  const m = Math.max(1, Math.round(ms / 60_000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 48) return r ? `${h} h ${r} min` : `${h} h`;
  return `${Math.floor(h / 24)} d ${h % 24} h`;
}

export const stateChar = (s) => CHAR[s] || '-';

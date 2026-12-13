import React, { useMemo, useRef, useState } from 'react';
import {
  buildCompareUnits,
  compareToReference,
  groupByCondition,
  type CompareMetric,
  type CompareUnit,
  type ComparisonResult,
} from '../core/compare';
import type { StackSummaryRow } from '../core/stackSummary';
import { formatPValue } from '../core/statistics';
import type { ParameterKey } from '../core/types';
import { downloadTextFile } from '../utils/canvasExports';
import { HelpTip } from './HelpTip';
import { IconDownload } from './Icons';

const PARAMS: readonly { key: ParameterKey; label: string; unit: string; digits: number }[] = [
  { key: 'shift', label: 'Shift', unit: 'GHz', digits: 4 },
  { key: 'fwhm', label: 'FWHM', unit: 'GHz', digits: 4 },
  { key: 'amplitude', label: 'Amplitude', unit: 'a.u.', digits: 1 },
];

const METRICS: readonly { key: CompareMetric; label: string }[] = [
  { key: 'delta', label: 'FG − BG' },
  { key: 'fg', label: 'FG median' },
  { key: 'bg', label: 'BG median' },
];

// Experiment-day colours: first three dark-mode categorical slots, validated all-pairs against the
// chart surface (#0b1220). Further days fold to slate and keep a distinct marker shape.
const DAY_COLORS = ['#338ced', '#e76624', '#00a888'] as const;
const DAY_OTHER = '#94a3b8';
const SURFACE = '#0b1220';
const GRID = '#1e293b';
const AXIS = '#334155';
const ZERO = '#64748b';
const TEXT_PRIMARY = '#e2e8f0';
const TEXT_SECONDARY = '#94a3b8';
type Shape = 'circle' | 'square' | 'triangle' | 'diamond';
const SHAPES: readonly Shape[] = ['circle', 'square', 'triangle', 'diamond'];

/** Deterministic jitter in [-1, 1] so dots do not move between renders. */
function jitter(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) / 4294967295) * 2 - 1;
}

function niceTicks(min: number, max: number, count = 5): number[] {
  const span = max - min;
  if (!(span > 0)) return [min];
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count) ?? 10 * mag;
  const out: number[] = [];
  for (let v = Math.ceil(min / step) * step; v <= max + step * 1e-9; v += step) {
    out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  }
  return out;
}

function Marker({ shape, x, y, r, fill }: { shape: Shape; x: number; y: number; r: number; fill: string }) {
  const common = { fill, stroke: SURFACE, strokeWidth: 2 };
  if (shape === 'square') return <rect x={x - r} y={y - r} width={2 * r} height={2 * r} rx={1.5} {...common} />;
  if (shape === 'triangle') {
    const h = r * 1.2;
    return <path d={`M ${x} ${y - h} L ${x + h} ${y + h * 0.8} L ${x - h} ${y + h * 0.8} Z`} {...common} />;
  }
  if (shape === 'diamond') {
    const d = r * 1.3;
    return <path d={`M ${x} ${y - d} L ${x + d} ${y} L ${x} ${y + d} L ${x - d} ${y} Z`} {...common} />;
  }
  return <circle cx={x} cy={y} r={r} {...common} />;
}

const fmtSigned = (v: number, digits: number) =>
  Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(digits)}` : '—';

interface ConditionComparePanelProps {
  rows: readonly StackSummaryRow[];
  reviewedOnly: boolean;
}

export const ConditionComparePanel: React.FC<ConditionComparePanelProps> = ({ rows, reviewedOnly }) => {
  const [param, setParam] = useState<ParameterKey>('shift');
  const [metric, setMetric] = useState<CompareMetric>('delta');
  const [unit, setUnit] = useState<CompareUnit>('stack');
  const [referenceChoice, setReferenceChoice] = useState<string>('');
  const svgRef = useRef<SVGSVGElement | null>(null);
  const p = PARAMS.find((x) => x.key === param)!;

  const units = useMemo(() => buildCompareUnits(rows, param, metric, unit), [rows, param, metric, unit]);
  const groups = useMemo(() => groupByCondition(units), [units]);
  const reference = groups.some((g) => g.condition === referenceChoice)
    ? referenceChoice
    : (groups[0]?.condition ?? '');
  const comparisons = useMemo(
    () => (groups.length >= 2 ? compareToReference(groups, reference) : []),
    [groups, reference],
  );
  const byCondition = new Map<string, ComparisonResult>(comparisons.map((c) => [c.condition, c]));

  // Days in chronological order; '' (unknown) last
  const days = useMemo(() => {
    const set = [...new Set(units.map((u) => u.day))];
    return set.sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)));
  }, [units]);
  const dayStyle = (day: string) => {
    const i = days.indexOf(day);
    return {
      color: i >= 0 && i < DAY_COLORS.length ? DAY_COLORS[i]! : DAY_OTHER,
      shape: SHAPES[Math.max(0, i) % SHAPES.length]!,
    };
  };

  const labelledWithData = rows.filter((r) => r.nSlicesUsed > 0 && r.condition.trim() !== '').length;
  const unlabelledWithData = rows.filter((r) => r.nSlicesUsed > 0 && r.condition.trim() === '').length;
  const stackDays = new Set(
    rows.filter((r) => r.nSlicesUsed > 0 && r.condition.trim() !== '').map((r) => r.day),
  ).size;
  const unitWord = unit === 'stack' ? 'stacks' : 'days';
  const metricLabel = METRICS.find((m) => m.key === metric)!.label;

  // ---- plot geometry
  const w = 640;
  const h = 270;
  const padL = 66;
  const padR = 16;
  const padT = 14;
  const padB = 46;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const allValues = units.flatMap((u) => [u.value, ...u.children]).filter((v) => Number.isFinite(v));
  let yMin = allValues.length ? Math.min(...allValues) : 0;
  let yMax = allValues.length ? Math.max(...allValues) : 1;
  if (metric === 'delta') {
    yMin = Math.min(yMin, 0);
    yMax = Math.max(yMax, 0);
  }
  if (yMax - yMin < 1e-12) {
    // All values equal: open a small window around them
    const e = Math.abs(yMin) * 0.01 || 0.5;
    yMin -= e;
    yMax += e;
  }
  const pad = (yMax - yMin) * 0.08;
  yMin -= pad;
  yMax += pad;
  const yOf = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * plotH;
  const ticks = niceTicks(yMin, yMax, 5);
  const band = groups.length > 0 ? plotW / groups.length : plotW;
  const cxOf = (i: number) => padL + band * (i + 0.5);
  const spread = Math.min(band * 0.28, 70);
  // Enough decimals to tell neighbouring ticks apart (one more for a 2.5 x 10^k step)
  const tickStep = ticks.length > 1 ? Math.abs(ticks[1]! - ticks[0]!) : 1;
  const tickExp = Math.floor(Math.log10(tickStep));
  const tickDigits = Math.max(0, Math.min(6, -tickExp + (Math.abs(tickStep / 10 ** tickExp - 2.5) < 1e-9 ? 1 : 0)));

  const exportSvg = () => {
    const svg = svgRef.current;
    if (!svg) return;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('width', String(w * 2));
    clone.setAttribute('height', String(h * 2));
    clone.querySelectorAll('title').forEach((t) => t.remove());
    const text = new XMLSerializer().serializeToString(clone);
    downloadTextFile(text, `compare_${param}_${metric}_${unit}.svg`, 'image/svg+xml');
  };

  return (
    <div className="panel compare-panel">
      <div className="panel-title">
        <span className="title-with-help">
          Compare conditions
          <HelpTip title="SuperPlot and tests">
            Large markers are the analysis units (one per stack, or one per experiment day), small
            faint dots are the level below (slices, or stacks). Colour and shape show the
            experiment day; the line is each condition&apos;s median.
            <br />
            Each condition is compared with the reference by <strong>Welch&apos;s t-test</strong>{' '}
            (difference of means with 95% CI) and the <strong>Mann-Whitney</strong> test (no
            normality assumption). With more than one comparison, p-values are Holm-adjusted.
            <br />
            With stacks from several days, <em>Unit: Day</em> is the safer choice: stacks
            imaged on the same day share calibration and handling, so days are the independent
            replicates.
          </HelpTip>
        </span>
        <button type="button" className="small" disabled={groups.length === 0} onClick={exportSvg}>
          <IconDownload size={13} /> SVG
        </button>
      </div>

      <div className="compare-controls">
        <label>
          <span className="muted">Parameter</span>
          <select value={param} onChange={(e) => setParam(e.target.value as ParameterKey)}>
            {PARAMS.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="muted">Value</span>
          <select value={metric} onChange={(e) => setMetric(e.target.value as CompareMetric)}>
            {METRICS.map((m) => (
              <option key={m.key} value={m.key}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <div className="segmented compare-unit" role="group" aria-label="Unit of analysis">
          <button
            type="button"
            className={unit === 'stack' ? 'active' : ''}
            aria-pressed={unit === 'stack'}
            onClick={() => setUnit('stack')}
          >
            Unit: Stack
          </button>
          <button
            type="button"
            className={unit === 'day' ? 'active' : ''}
            aria-pressed={unit === 'day'}
            onClick={() => setUnit('day')}
          >
            Day
          </button>
        </div>
        {groups.length > 2 && (
          <label>
            <span className="muted">Reference</span>
            <select value={reference} onChange={(e) => setReferenceChoice(e.target.value)}>
              {groups.map((g) => (
                <option key={g.condition} value={g.condition}>
                  {g.condition}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>

      {groups.length < 2 ? (
        <div className="compare-empty muted">
          {labelledWithData === 0
            ? 'Type a condition for each stack in the Per-stack summary above (e.g. "control", "drug") to compare them here.'
            : 'Label stacks with at least two different conditions to compare them.'}
        </div>
      ) : (
        <>
          <svg
            ref={svgRef}
            viewBox={`0 0 ${w} ${h}`}
            className="compare-svg"
            role="img"
            aria-label={`${p.label} ${metricLabel} by condition, one marker per ${unit}`}
            fontFamily="Inter, Segoe UI, system-ui, sans-serif"
          >
            <rect x={0} y={0} width={w} height={h} fill={SURFACE} rx={5} />
            {ticks.map((t) => (
              <g key={t}>
                <line x1={padL} x2={w - padR} y1={yOf(t)} y2={yOf(t)} stroke={GRID} strokeWidth={1} />
                <text x={padL - 6} y={yOf(t) + 3} textAnchor="end" fill={TEXT_SECONDARY} fontSize={10}>
                  {t.toFixed(tickDigits)}
                </text>
              </g>
            ))}
            {metric === 'delta' && 0 >= yMin && 0 <= yMax && (
              <line x1={padL} x2={w - padR} y1={yOf(0)} y2={yOf(0)} stroke={ZERO} strokeWidth={1} />
            )}
            <line x1={padL} x2={padL} y1={padT} y2={padT + plotH} stroke={AXIS} strokeWidth={1} />
            <text
              x={14}
              y={padT + plotH / 2}
              transform={`rotate(-90, 14, ${padT + plotH / 2})`}
              textAnchor="middle"
              dominantBaseline="middle"
              fill={TEXT_PRIMARY}
              fontSize={11}
              fontWeight={600}
            >
              {p.label} {metricLabel} ({p.unit})
            </text>

            {groups.map((g, gi) => {
              const cx = cxOf(gi);
              return (
                <g key={g.condition}>
                  {/* level below: faint small dots */}
                  {g.points.flatMap((u) =>
                    u.children.map((v, ci) => (
                      <circle
                        key={`${u.key}-c${ci}`}
                        cx={cx + jitter(`${u.key}#${ci}`) * spread}
                        cy={yOf(v)}
                        r={2.2}
                        fill={dayStyle(u.day).color}
                        opacity={0.35}
                      />
                    )),
                  )}
                  {/* condition median */}
                  {Number.isFinite(g.median) && (
                    <line
                      x1={cx - spread * 1.25}
                      x2={cx + spread * 1.25}
                      y1={yOf(g.median)}
                      y2={yOf(g.median)}
                      stroke={TEXT_PRIMARY}
                      strokeWidth={2}
                      strokeLinecap="round"
                    />
                  )}
                  {/* analysis units */}
                  {g.points.map((u) => {
                    const st = dayStyle(u.day);
                    const x = cx + jitter(u.key) * spread * 0.8;
                    const y = yOf(u.value);
                    return (
                      <g key={u.key} className="compare-unit-mark">
                        <title>
                          {`${u.label}${u.day ? ` · ${u.day}` : ''}\n${p.label} ${metricLabel}: ${fmtSigned(u.value, p.digits)} ${p.unit}\n${u.children.length} ${unit === 'stack' ? 'slice' : 'stack'}${u.children.length === 1 ? '' : 's'}`}
                        </title>
                        <circle cx={x} cy={y} r={12} fill="transparent" />
                        <Marker shape={st.shape} x={x} y={y} r={5.5} fill={st.color} />
                      </g>
                    );
                  })}
                  <text x={cx} y={h - padB + 18} textAnchor="middle" fill={TEXT_PRIMARY} fontSize={11} fontWeight={600}>
                    {g.condition.length > 22 ? `${g.condition.slice(0, 21)}…` : g.condition}
                  </text>
                  <text x={cx} y={h - padB + 32} textAnchor="middle" fill={TEXT_SECONDARY} fontSize={10}>
                    n = {g.n} {unitWord}
                  </text>
                </g>
              );
            })}
          </svg>

          {days.length >= 2 && (
            <div className="compare-legend" aria-label="Experiment day">
              {days.map((d) => {
                const st = dayStyle(d);
                return (
                  <span key={d || 'unknown'}>
                    <svg width={14} height={14} viewBox="0 0 14 14" aria-hidden="true">
                      <Marker shape={st.shape} x={7} y={7} r={4} fill={st.color} />
                    </svg>
                    {d || 'Unknown day'}
                  </span>
                );
              })}
            </div>
          )}

          <table className="data-table compare-table">
            <thead>
              <tr>
                <th>Condition</th>
                <th>n</th>
                <th>Median</th>
                <th>Mean ± SD</th>
                <th title="Difference of means vs the reference, with Welch 95% confidence interval">
                  Δ mean vs {reference} [95% CI]
                </th>
                <th>Welch p{comparisons.length > 1 ? ' (Holm)' : ''}</th>
                <th>Mann-Whitney p{comparisons.length > 1 ? ' (Holm)' : ''}</th>
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => {
                const c = byCondition.get(g.condition);
                const isRef = g.condition === reference;
                return (
                  <tr key={g.condition}>
                    <td style={{ fontWeight: 600 }}>{g.condition}</td>
                    <td className="mono">{g.n}</td>
                    <td className="mono">{fmtSigned(g.median, p.digits)}</td>
                    <td className="mono">
                      {fmtSigned(g.mean, p.digits)} ± {Number.isFinite(g.sd) ? g.sd.toFixed(p.digits) : '—'}
                    </td>
                    {isRef ? (
                      <td className="muted" colSpan={3}>
                        reference
                      </td>
                    ) : (
                      <>
                        <td className="mono">
                          {c?.welch ? (
                            <>
                              {fmtSigned(c.welch.diff, p.digits)}{' '}
                              <span className="muted">
                                [{fmtSigned(c.welch.ciLow, p.digits)}, {fmtSigned(c.welch.ciHigh, p.digits)}]
                              </span>
                            </>
                          ) : (
                            <span className="muted">needs n ≥ 2</span>
                          )}
                        </td>
                        <td className="mono">
                          {c?.welch ? formatPValue(c.pWelchAdj) : <span className="muted">—</span>}
                        </td>
                        <td className="mono">
                          {c?.mannWhitney ? formatPValue(c.pMannWhitneyAdj) : '—'}
                          {c?.mannWhitney && !c.mannWhitney.exact && (
                            <span className="muted" title="Ties or large groups: normal approximation">
                              {' '}
                              ≈
                            </span>
                          )}
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>

          <ul className="compare-notes">
            {comparisons.some((c) => c.mannWhitney && c.minMannWhitneyP > 0.05) && (
              <li>
                With these group sizes the Mann-Whitney test cannot reach p &lt; 0.05 (smallest
                possible p ={' '}
                {Math.min(
                  ...comparisons.filter((c) => c.mannWhitney).map((c) => c.minMannWhitneyP),
                ).toFixed(3)}
                ). More{' '}
                {unitWord} per condition are needed for a non-parametric result.
              </li>
            )}
            {groups.some((g) => g.n < 3) && (
              <li>Conditions with fewer than 3 {unitWord} give very unstable tests.</li>
            )}
            {unit === 'stack' && stackDays > 1 && (
              <li>
                These stacks come from {stackDays} days. Consider <em>Unit: Day</em>, so that
                stacks imaged together are not counted as independent replicates.
              </li>
            )}
            {unlabelledWithData > 0 && (
              <li>
                {unlabelledWithData} stack(s) with data have no condition and are not shown.
              </li>
            )}
            {reviewedOnly && <li>Only reviewed slices are used (Per-stack summary option).</li>}
          </ul>
        </>
      )}
    </div>
  );
};

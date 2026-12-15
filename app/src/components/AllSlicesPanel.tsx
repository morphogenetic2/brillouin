import React, { useMemo, useState } from 'react';
import type { ParameterKey, SliceStats, SliceStatus } from '../core/types';
import { SLICE_STATUS_LABEL } from '../core/sliceModel';

export interface SummarySliceRow {
  id: string;
  /** User display name (defaults to the folder id). */
  displayName?: string;
  timestampMs: number;
  suffix: number;
  zAbs: number | null;
  status: SliceStatus;
  hasUsableBf?: boolean;
  stats: SliceStats | null;
}

interface AllSlicesPanelProps {
  title?: string;
  slices: readonly SummarySliceRow[];
  selectedSliceId: string | null;
  selectedSliceIds?: ReadonlySet<string>;
  onSelectSlice: (
    id: string,
    e?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean },
    orderedIds?: readonly string[],
  ) => void;
  onContextMenuSlice?: (e: React.MouseEvent, id: string) => void;
}

// ±SD shows how varied the tissue is. A 95% CI of the mean over cells is not offered: map cells
// are not independent samples, so SD/sqrt(n) would suggest far more precision than the data has.
type BandMode = 'none' | 'sd';

function bandHalfWidth(sd: number, n: number, mode: BandMode): number {
  if (mode === 'none' || !Number.isFinite(sd) || n <= 1) return 0;
  return sd;
}

const ZPlot: React.FC<{
  title: string;
  unit: string;
  param: ParameterKey;
  slices: readonly SummarySliceRow[];
}> = ({ title, unit, param, slices }) => {
  const [bandMode, setBandMode] = useState<BandMode>('none');

  const points = useMemo(() => {
    return slices
      .filter((s) => s.zAbs !== null && Number.isFinite(s.zAbs))
      .map((s) => {
        const fgSt = s.stats ? s.stats.foreground[param] : null;
        const bgSt = s.stats ? s.stats.background[param] : null;
        return {
          name: s.displayName ?? s.id,
          z: s.zAbs!,
          fg: fgSt ? fgSt.mean : Number.NaN,
          fgHalf: fgSt ? bandHalfWidth(fgSt.sd, fgSt.n, bandMode) : 0,
          bg: bgSt ? bgSt.mean : Number.NaN,
          bgHalf: bgSt ? bandHalfWidth(bgSt.sd, bgSt.n, bandMode) : 0,
        };
      })
      .sort((a, b) => a.z - b.z);
  }, [slices, param, bandMode]);

  const w = 320;
  const h = 165;
  const padL = 50;
  const padR = 14;
  const padT = 12;
  const padB = 28;
  const pw = w - padL - padR;
  const ph = h - padT - padB;

  const yVals: number[] = [];
  for (const p of points) {
    if (Number.isFinite(p.fg)) {
      yVals.push(p.fg - p.fgHalf, p.fg + p.fgHalf);
    }
    if (Number.isFinite(p.bg)) {
      yVals.push(p.bg - p.bgHalf, p.bg + p.bgHalf);
    }
  }

  const hasPoints = points.length > 0 && yVals.length > 0;
  const zMin = hasPoints ? points[0]!.z : 0;
  const zMax = hasPoints ? points[points.length - 1]!.z : 1;
  const zSpan = zMax > zMin ? zMax - zMin : 1;

  let yMin = hasPoints ? Math.min(...yVals) : 0;
  let yMax = hasPoints ? Math.max(...yVals) : 1;
  if (yMax <= yMin) {
    yMin -= 0.5;
    yMax += 0.5;
  } else {
    const pad = (yMax - yMin) * 0.1;
    yMin -= pad;
    yMax += pad;
  }

  const xPx = (z: number) => padL + (zMax > zMin ? ((z - zMin) / zSpan) * pw : pw / 2);
  const yPx = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * ph;

  const fgPts = points.filter((p) => Number.isFinite(p.fg));
  const bgPts = points.filter((p) => Number.isFinite(p.bg));

  const toPath = (pts: { z: number; v: number }[]) =>
    pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${xPx(p.z).toFixed(1)} ${yPx(p.v).toFixed(1)}`).join(' ');

  const toBandPath = (pts: { z: number; v: number; half: number }[]) => {
    if (pts.length < 2) return '';
    const upper = pts
      .map((p, i) => `${i === 0 ? 'M' : 'L'} ${xPx(p.z).toFixed(1)} ${yPx(p.v + p.half).toFixed(1)}`)
      .join(' ');
    const lower = pts
      .slice()
      .reverse()
      .map((p) => `L ${xPx(p.z).toFixed(1)} ${yPx(p.v - p.half).toFixed(1)}`)
      .join(' ');
    return `${upper} ${lower} Z`;
  };

  return (
    <div className="param-map-card" style={{ alignItems: 'stretch' }}>
      <div className="param-map-header">
        <div style={{ fontWeight: 600, fontSize: 12 }}>
          {title} vs Z <span className="muted">({unit})</span>
        </div>
        <div className="btn-row" style={{ gap: 3 }}>
          {(
            [
              ['none', 'Off'],
              ['sd', '±SD'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`small${bandMode === id ? ' active' : ''}`}
              style={{ padding: '2px 6px', fontSize: 10 }}
              onClick={() => setBandMode(id)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        style={{ width: '100%', height: 165, background: '#0b1220', borderRadius: 4 }}
      >
        {[0, 0.5, 1].map((f, idx) => {
          const y = padT + f * ph;
          const v = yMax - f * (yMax - yMin);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#1e293b" />
              <text x={padL - 5} y={y + 3} textAnchor="end" fill="#94a3b8" fontSize={9} className="mono">
                {hasPoints ? v.toFixed(param === 'amplitude' ? 0 : 3) : '—'}
              </text>
            </g>
          );
        })}

        <line x1={padL} y1={padT} x2={padL} y2={h - padB} stroke="#334155" />
        <line x1={padL} y1={h - padB} x2={w - padR} y2={h - padB} stroke="#334155" />

        {hasPoints && (
          <>
            <text x={padL} y={h - 10} textAnchor="start" fill="#94a3b8" fontSize={9} className="mono">
              {zMin.toFixed(1)}
            </text>
            <text x={w - padR} y={h - 10} textAnchor="end" fill="#94a3b8" fontSize={9} className="mono">
              {zMax.toFixed(1)} µm
            </text>

            {/* Pastel shaded ±SD bands */}
            {bandMode !== 'none' && bgPts.length > 1 && (
              <path
                d={toBandPath(bgPts.map((p) => ({ z: p.z, v: p.bg, half: p.bgHalf })))}
                fill="rgba(147, 197, 253, 0.26)"
                stroke="none"
              />
            )}
            {bandMode !== 'none' && fgPts.length > 1 && (
              <path
                d={toBandPath(fgPts.map((p) => ({ z: p.z, v: p.fg, half: p.fgHalf })))}
                fill="rgba(134, 239, 172, 0.28)"
                stroke="none"
              />
            )}

            {/* Single-point error bars when only 1 slice has data */}
            {bandMode !== 'none' &&
              bgPts.length === 1 &&
              bgPts[0]!.bgHalf > 0 && (
                <line
                  x1={xPx(bgPts[0]!.z)}
                  y1={yPx(bgPts[0]!.bg - bgPts[0]!.bgHalf)}
                  x2={xPx(bgPts[0]!.z)}
                  y2={yPx(bgPts[0]!.bg + bgPts[0]!.bgHalf)}
                  stroke="rgba(147, 197, 253, 0.7)"
                  strokeWidth={2}
                />
              )}
            {bandMode !== 'none' &&
              fgPts.length === 1 &&
              fgPts[0]!.fgHalf > 0 && (
                <line
                  x1={xPx(fgPts[0]!.z)}
                  y1={yPx(fgPts[0]!.fg - fgPts[0]!.fgHalf)}
                  x2={xPx(fgPts[0]!.z)}
                  y2={yPx(fgPts[0]!.fg + fgPts[0]!.fgHalf)}
                  stroke="rgba(134, 239, 172, 0.75)"
                  strokeWidth={2}
                />
              )}

            {bgPts.length > 1 && (
              <path
                d={toPath(bgPts.map((p) => ({ z: p.z, v: p.bg })))}
                fill="none"
                stroke="#3b82f6"
                strokeWidth={1.8}
              />
            )}
            {bgPts.map((p, i) => (
              <circle key={`bg-${i}`} cx={xPx(p.z)} cy={yPx(p.bg)} r={3} fill="#3b82f6">
                <title>{`${p.name} · Background ${p.bg.toFixed(param === 'amplitude' ? 1 : 4)}`}</title>
              </circle>
            ))}

            {fgPts.length > 1 && (
              <path
                d={toPath(fgPts.map((p) => ({ z: p.z, v: p.fg })))}
                fill="none"
                stroke="#22c55e"
                strokeWidth={1.8}
              />
            )}
            {fgPts.map((p, i) => (
              <circle key={`fg-${i}`} cx={xPx(p.z)} cy={yPx(p.fg)} r={3} fill="#22c55e">
                <title>{`${p.name} · Foreground ${p.fg.toFixed(param === 'amplitude' ? 1 : 4)}`}</title>
              </circle>
            ))}
          </>
        )}
      </svg>
    </div>
  );
};

export const AllSlicesPanel: React.FC<AllSlicesPanelProps> = ({
  title,
  slices,
  selectedSliceId,
  selectedSliceIds,
  onSelectSlice,
  onContextMenuSlice,
}) => {
  const [sortBy, setSortBy] = useState<'time' | 'z'>('time');
  const [sortAsc, setSortAsc] = useState(true);

  const sorted = useMemo(() => {
    const arr = slices.slice();
    arr.sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'time') {
        const tCmp =
          a.timestampMs === b.timestampMs ? 0 : a.timestampMs - b.timestampMs;
        cmp = tCmp || a.suffix - b.suffix || a.id.localeCompare(b.id);
      } else {
        const za = a.zAbs ?? Number.POSITIVE_INFINITY;
        const zb = b.zAbs ?? Number.POSITIVE_INFINITY;
        const zCmp = za === zb ? 0 : za - zb;
        cmp = zCmp || a.id.localeCompare(b.id);
      }
      return sortAsc ? cmp : -cmp;
    });
    return arr;
  }, [slices, sortBy, sortAsc]);

  if (slices.length <= 1) return null;

  const toggleSort = (col: 'time' | 'z') => {
    if (sortBy === col) setSortAsc((v) => !v);
    else {
      setSortBy(col);
      setSortAsc(true);
    }
  };

  const fmt = (v: number | undefined) => (v !== undefined && Number.isFinite(v) ? v.toFixed(4) : '—');

  return (
    <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div className="panel-title">
        <span>
          {title ?? 'All Slices'} ({slices.length})
        </span>
        <div className="legend-row">
          <span>
            <span className="legend-dot" style={{ background: '#22c55e' }} />
            Foreground
          </span>
          <span>
            <span className="legend-dot" style={{ background: '#3b82f6' }} />
            Background
          </span>
        </div>
      </div>

      <div style={{ overflowX: 'auto' }}>
        <table className="data-table">
          <thead>
            <tr>
              <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('time')}>
                Acquisition {sortBy === 'time' ? (sortAsc ? '▲' : '▼') : ''}
              </th>
              <th style={{ cursor: 'pointer' }} onClick={() => toggleSort('z')}>
                Z (µm) {sortBy === 'z' ? (sortAsc ? '▲' : '▼') : ''}
              </th>
              <th>Status</th>
              <th>N fg</th>
              <th>N bg</th>
              <th>Shift fg (GHz)</th>
              <th>Shift bg (GHz)</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((s) => {
              const isActive = s.id === selectedSliceId;
              const isMulti = selectedSliceIds?.has(s.id) ?? false;
              return (
                <tr
                  key={s.id}
                  onMouseDown={(e) => {
                    if (e.shiftKey) e.preventDefault();
                  }}
                  onClick={(e) =>
                    onSelectSlice(
                      s.id,
                      e,
                      sorted.map((r) => r.id),
                    )
                  }
                  onContextMenu={(e) => {
                    if (!onContextMenuSlice) return;
                    e.preventDefault();
                    onContextMenuSlice(e, s.id);
                  }}
                  style={{
                    cursor: 'pointer',
                    userSelect: 'none',
                    background: isActive
                      ? 'rgba(56, 189, 248, 0.2)'
                      : isMulti
                        ? 'rgba(56, 189, 248, 0.1)'
                        : undefined,
                  }}
                >
                  <td className="mono" title={s.displayName && s.displayName !== s.id ? s.id : undefined}>
                    {s.displayName ?? s.id}
                  </td>
                  <td className="mono">{s.zAbs !== null ? s.zAbs.toFixed(2) : '—'}</td>
                  <td>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, alignItems: 'center' }}>
                      <span className={`pill pill-${s.status}`}>{SLICE_STATUS_LABEL[s.status]}</span>
                      {s.hasUsableBf === false && (
                        <span className="pill pill-no-bf">No BF image</span>
                      )}
                    </div>
                  </td>
                  <td className="mono">{s.stats ? s.stats.foreground.shift.n : '—'}</td>
                  <td className="mono">{s.stats ? s.stats.background.shift.n : '—'}</td>
                  <td className="mono">{fmt(s.stats?.foreground.shift.mean)}</td>
                  <td className="mono">{fmt(s.stats?.background.shift.mean)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="z-plots-grid">
        <ZPlot title="Shift Mean" unit="GHz" param="shift" slices={slices} />
        <ZPlot title="FWHM Mean" unit="GHz" param="fwhm" slices={slices} />
        <ZPlot title="Amplitude Mean" unit="a.u." param="amplitude" slices={slices} />
      </div>
    </div>
  );
};

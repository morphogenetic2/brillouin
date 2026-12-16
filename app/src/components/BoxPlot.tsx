import React from 'react';
import type { BoxPlotStats, ParameterKey, SliceBoxPlots, SliceStats } from '../core/types';
import { HelpTip } from './HelpTip';

interface BoxPlotProps {
  boxPlots: SliceBoxPlots | null;
  stats: SliceStats | null;
  selectedParam: ParameterKey;
  onSelectParam: (p: ParameterKey) => void;
  /** Display name of the selected slice (shown in the panel header). */
  sliceName?: string | null;
  /** Display name of the selected slice's stack; null when it is a single scan. */
  stackName?: string | null;
  comparisonCount?: number;
  onAddSliceToComparison?: () => void;
  onAddStackToComparison?: () => void;
  onOpenComparison?: () => void;
}

const PARAM_LABELS: Record<ParameterKey, string> = {
  shift: 'Shift (GHz)',
  fwhm: 'FWHM (GHz)',
  amplitude: 'Amplitude (a.u.)',
};

const PARAM_UNITS: Record<ParameterKey, string> = {
  shift: 'GHz',
  fwhm: 'GHz',
  amplitude: 'a.u.',
};

/** Plain-language reading of P(FG > BG). */
function describeSuperiority(p: number): string {
  const pct = Math.round(Math.max(p, 1 - p) * 100);
  const higher = p >= 0.5 ? 'higher' : 'lower';
  if (pct >= 97) return `FG is ${higher} than BG in almost every cell pair: the regions barely overlap.`;
  if (pct <= 55) return 'FG and BG overlap almost completely.';
  return `FG is ${higher} than BG in ${pct}% of cell pairs.`;
}

export const BoxPlot: React.FC<BoxPlotProps> = ({
  boxPlots,
  stats,
  selectedParam,
  onSelectParam,
  sliceName,
  stackName,
  comparisonCount = 0,
  onAddSliceToComparison,
  onAddStackToComparison,
  onOpenComparison,
}) => {
  const fg = boxPlots?.[selectedParam]?.foreground ?? null;
  const bg = boxPlots?.[selectedParam]?.background ?? null;
  const hasFg = Boolean(
    fg &&
      fg.n > 0 &&
      Number.isFinite(fg.min) &&
      Number.isFinite(fg.max) &&
      Number.isFinite(fg.q1) &&
      Number.isFinite(fg.q3) &&
      Number.isFinite(fg.median),
  );
  const hasBg = Boolean(
    bg &&
      bg.n > 0 &&
      Number.isFinite(bg.min) &&
      Number.isFinite(bg.max) &&
      Number.isFinite(bg.q1) &&
      Number.isFinite(bg.q3) &&
      Number.isFinite(bg.median),
  );

  const vals: number[] = [];
  if (hasFg && fg) vals.push(fg.min, fg.max);
  if (hasBg && bg) vals.push(bg.min, bg.max);

  const hasData = hasFg || hasBg;
  let yMin = hasData ? Math.min(...vals) : 0;
  let yMax = hasData ? Math.max(...vals) : 1;
  if (yMax <= yMin) {
    yMin -= 0.5;
    yMax += 0.5;
  } else {
    const pad = (yMax - yMin) * 0.08;
    yMin -= pad;
    yMax += pad;
  }

  const w = 374;
  const h = 224;
  const padL = 70;
  const padR = 20;
  const padT = 16;
  const padB = 38;
  const plotH = h - padT - padB;
  const yLabelY = padT + plotH / 2;

  const yToPx = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * plotH;

  const plotW = w - padL - padR;
  const centerX = padL + plotW * 0.5;
  const fgX = hasFg && hasBg ? padL + plotW * 0.3 : centerX;
  const bgX = hasFg && hasBg ? padL + plotW * 0.7 : centerX;

  const renderBox = (box: BoxPlotStats | null, cx: number, color: string, label: string) => {
    const boxW = 46;
    return (
      <g>
        {box && box.n > 0 && (
          <>
            {/* Whiskers */}
            <line
              x1={cx}
              y1={yToPx(box.whiskerLow)}
              x2={cx}
              y2={yToPx(box.q1)}
              stroke={color}
              strokeWidth={1.6}
            />
            <line
              x1={cx}
              y1={yToPx(box.q3)}
              x2={cx}
              y2={yToPx(box.whiskerHigh)}
              stroke={color}
              strokeWidth={1.6}
            />
            <line
              x1={cx - 12}
              y1={yToPx(box.whiskerLow)}
              x2={cx + 12}
              y2={yToPx(box.whiskerLow)}
              stroke={color}
              strokeWidth={1.6}
            />
            <line
              x1={cx - 12}
              y1={yToPx(box.whiskerHigh)}
              x2={cx + 12}
              y2={yToPx(box.whiskerHigh)}
              stroke={color}
              strokeWidth={1.6}
            />
            {/* Q1-Q3 Box */}
            <rect
              x={cx - boxW / 2}
              y={yToPx(box.q3)}
              width={boxW}
              height={Math.max(2, yToPx(box.q1) - yToPx(box.q3))}
              fill={color}
              fillOpacity={0.22}
              stroke={color}
              strokeWidth={1.8}
              rx={2}
            />
            {/* Median */}
            <line
              x1={cx - boxW / 2}
              y1={yToPx(box.median)}
              x2={cx + boxW / 2}
              y2={yToPx(box.median)}
              stroke={color}
              strokeWidth={3}
            />
            {/* Outliers (deduplicated at 0.5px vertical resolution for large maps) */}
            {(() => {
              const seenY = new Set<number>();
              const circles: React.ReactNode[] = [];
              for (let idx = 0; idx < (box.outliers?.length ?? 0); idx++) {
                const ov = box.outliers[idx];
                if (ov === undefined || !Number.isFinite(ov)) continue;
                const py = yToPx(ov);
                const bucket = Math.round(py * 2);
                if (seenY.has(bucket)) continue;
                seenY.add(bucket);
                circles.push(
                  <circle
                    key={idx}
                    cx={cx}
                    cy={py}
                    r={3}
                    fill="none"
                    stroke={color}
                    strokeWidth={1.4}
                  />,
                );
              }
              return circles;
            })()}
          </>
        )}
        <text
          x={cx}
          y={h - 20}
          textAnchor="middle"
          fill="#e2e8f0"
          fontSize={11}
          fontWeight={600}
        >
          {label}
        </text>
        <text x={cx} y={h - 6} textAnchor="middle" fill="#94a3b8" fontSize={10} className="mono">
          N = {box ? box.n : 0}
        </text>
      </g>
    );
  };

  const ticks = 4;
  const supRaw = stats?.superiority?.[selectedParam];
  const superiority = supRaw !== undefined && Number.isFinite(supRaw) ? supRaw : null;
  const diffDigits = selectedParam === 'amplitude' ? 2 : 4;

  return (
    <div className="panel">
      <div className="panel-title">
        <span>
          Distribution Box Plot
          {sliceName && (
            <span className="muted" style={{ fontWeight: 400, textTransform: 'none' }}>
              {' '}
              · {sliceName}
            </span>
          )}
        </span>
        <div className="boxplot-compare-actions">
          <select
            aria-label="Box plot parameter"
            value={selectedParam}
            onChange={(e) => onSelectParam(e.target.value as ParameterKey)}
          >
            <option value="shift">Shift</option>
            <option value="fwhm">FWHM</option>
            <option value="amplitude">Amplitude</option>
          </select>
          {onOpenComparison && (
            <button
              type="button"
              className="small"
              onClick={onOpenComparison}
              title="Compare up to four slices or stacks (Foreground and Background) and export the figure"
            >
              Open comparison graph{comparisonCount > 0 ? ` (${comparisonCount})` : ''}
            </button>
          )}
        </div>
      </div>
      {(onAddSliceToComparison || onAddStackToComparison) && (
        <div className="boxplot-compare-actions" style={{ marginBottom: 6 }}>
          <span className="muted" style={{ fontSize: 11 }}>
            Add to comparison graph:
          </span>
          {onAddSliceToComparison && (
            <button
              type="button"
              className="small"
              onClick={onAddSliceToComparison}
              title="Add this slice as one condition"
            >
              + This slice
            </button>
          )}
          {onAddStackToComparison && stackName && (
            <button
              type="button"
              className="small"
              onClick={onAddStackToComparison}
              title="Add the whole stack as one condition (pools the cells of all its slices)"
            >
              + {stackName}
            </button>
          )}
        </div>
      )}

      <div className="boxplot-with-ttest">
        <svg
          viewBox={`0 0 ${w} ${h}`}
          className="boxplot-svg"
          style={{ background: '#0b1220', borderRadius: 5 }}
        >
          {/* Grid lines & Y axis labels */}
          {Array.from({ length: ticks + 1 }, (_, i) => {
            const frac = i / ticks;
            const v = yMax - frac * (yMax - yMin);
            const y = padT + frac * plotH;
            return (
              <g key={i}>
                <line x1={padL} y1={y} x2={w - padR} y2={y} stroke="#1e293b" strokeWidth={1} />
                <text
                  x={padL - 6}
                  y={y + 3}
                  textAnchor="end"
                  fill="#94a3b8"
                  fontSize={10}
                  className="mono"
                >
                  {hasData ? v.toFixed(selectedParam === 'amplitude' ? 0 : 3) : '—'}
                </text>
              </g>
            );
          })}

          {/* Y axis line & vertical parameter label */}
          <line x1={padL} y1={padT} x2={padL} y2={h - padB} stroke="#334155" strokeWidth={1} />
          <text
            x={14}
            y={yLabelY}
            transform={`rotate(-90, 14, ${yLabelY})`}
            textAnchor="middle"
            dominantBaseline="middle"
            fill="#cbd5e1"
            fontSize={11}
            fontWeight={600}
          >
            {PARAM_LABELS[selectedParam]}
          </text>

          {hasData ? (
            <>
              {hasFg && renderBox(fg, fgX, '#22c55e', 'Foreground')}
              {hasBg && renderBox(bg, bgX, '#3b82f6', 'Background')}
            </>
          ) : (
            <text
              x={centerX}
              y={yLabelY}
              textAnchor="middle"
              fill="#64748b"
              fontSize={12}
            >
              No selection for {PARAM_LABELS[selectedParam]}
            </text>
          )}
        </svg>

        <div className="ttest-card" aria-label="Foreground vs Background">
          <div className="ttest-header">
            <span className="ttest-title title-with-help">
              Foreground vs Background
              <HelpTip title="Describing one map">
                <strong>Δ median</strong> is the FG median minus the BG median for this slice.
                The Background is the medium, so Δ also cancels day-to-day drift of the water
                shift (temperature, laser).
                <br />
                <strong>P(FG &gt; BG)</strong> is the share of FG/BG cell pairs in which the FG
                cell is higher: 50% means the two regions overlap completely, 100% (or 0%) means
                they do not overlap at all.
                <br />
                These describe one map. To compare conditions, take one value per spheroid
                (e.g. its median Δ) into your statistics software; map cells are not independent
                samples.
              </HelpTip>
            </span>
          </div>

          {hasFg && hasBg && fg && bg ? (
            <dl className="effect-metrics mono">
              <div>
                <dt>Δ median</dt>
                <dd title={`FG median − BG median (${PARAM_UNITS[selectedParam]})`}>
                  {fg.median - bg.median >= 0 ? '+' : ''}
                  {(fg.median - bg.median).toFixed(diffDigits)}{' '}
                  <span className="muted">{PARAM_UNITS[selectedParam]}</span>
                </dd>
              </div>
              <div>
                <dt>P(FG &gt; BG)</dt>
                <dd>
                  {superiority !== null ? `${(superiority * 100).toFixed(0)}%` : '—'}
                </dd>
              </div>
              {superiority !== null && (
                <p className="effect-sentence">{describeSuperiority(superiority)}</p>
              )}
            </dl>
          ) : (
            <div className="ttest-empty muted">Needs both Foreground and Background cells.</div>
          )}
          <p
            className="effect-note muted"
            title="Every map cell counts here. Cells of one map are not independent replicates, so use one value per sample (or Replicate means in the comparison graph) to compare conditions."
          >
            Cell-level, one map: cells are not independent replicates.
          </p>

        </div>
      </div>
    </div>
  );
};

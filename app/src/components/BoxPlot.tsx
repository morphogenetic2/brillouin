import React, { useMemo, useState } from 'react';
import {
  computeTwoSampleTTest,
  formatPValue,
  type TTestVariant,
} from '../core/statistics';
import type { BoxPlotStats, ParameterKey, SliceBoxPlots, SliceStats } from '../core/types';
import { HelpTip } from './HelpTip';

interface BoxPlotProps {
  boxPlots: SliceBoxPlots | null;
  stats: SliceStats | null;
  selectedParam: ParameterKey;
  onSelectParam: (p: ParameterKey) => void;
}

const PARAM_LABELS: Record<ParameterKey, string> = {
  shift: 'Shift (GHz)',
  fwhm: 'FWHM (GHz)',
  amplitude: 'Amplitude (a.u.)',
};

const SHOW_TTEST_KEY = 'bma_show_cell_ttest';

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
}) => {
  const [tTestVariant, setTTestVariant] = useState<TTestVariant>('student');
  // Cell-level t-test is an advanced, collapsed view: cells are not independent samples
  const [showTTest, setShowTTest] = useState(
    () => localStorage.getItem(SHOW_TTEST_KEY) === '1',
  );
  const toggleTTest = () =>
    setShowTTest((v) => {
      localStorage.setItem(SHOW_TTEST_KEY, v ? '0' : '1');
      return !v;
    });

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

  const fgStats = stats?.foreground?.[selectedParam] ?? null;
  const bgStats = stats?.background?.[selectedParam] ?? null;

  const tTest = useMemo(
    () => computeTwoSampleTTest(fgStats, bgStats, tTestVariant),
    [fgStats, bgStats, tTestVariant],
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
  const padT = tTest && showTTest ? 32 : 16;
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
  const isSignificant = Boolean(tTest && tTest.pValue < 0.05);
  const supRaw = stats?.superiority?.[selectedParam];
  const superiority = supRaw !== undefined && Number.isFinite(supRaw) ? supRaw : null;
  const diffDigits = selectedParam === 'amplitude' ? 2 : 4;

  return (
    <div className="panel">
      <div className="panel-title">
        <span>Distribution Box Plot</span>
        <select
          aria-label="Box plot parameter"
          value={selectedParam}
          onChange={(e) => onSelectParam(e.target.value as ParameterKey)}
        >
          <option value="shift">Shift</option>
          <option value="fwhm">FWHM</option>
          <option value="amplitude">Amplitude</option>
        </select>
      </div>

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

          {/* FG vs BG significance bracket (only when both FG and BG are selected) */}
          {hasFg && hasBg && tTest && showTTest && (
            <g>
              <path
                d={`M ${fgX} 24 V 19 H ${bgX} V 24`}
                fill="none"
                stroke={isSignificant ? '#38bdf8' : '#64748b'}
                strokeWidth={1.3}
              />
              <text
                x={(fgX + bgX) / 2}
                y={14}
                textAnchor="middle"
                fill={isSignificant ? '#7dd3fc' : '#94a3b8'}
                fontSize={10}
                fontWeight={600}
                className="mono"
              >
                {tTest.significance}
              </text>
            </g>
          )}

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
                To compare conditions, use one value per spheroid (the <em>Per-stack summary</em>{' '}
                and <span className="mono">stacks.csv</span>), not cell-level p-values.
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

          <button
            type="button"
            className="advanced-toggle ttest-advanced-toggle"
            aria-expanded={showTTest}
            onClick={toggleTTest}
          >
            <span className="stack-chevron">{showTTest ? '▾' : '▸'}</span>
            Cell-level t-test (advanced)
          </button>

          {showTTest && (
            <div className="ttest-advanced">
              <div className="ttest-warning">
                Treats every map cell as an independent sample. Neighbouring cells overlap and
                share one specimen, so these p-values are far smaller than the evidence supports.
                Do not report them as a comparison of conditions.
              </div>
              <div className="ttest-header">
                <span className="ttest-title title-with-help">
                  {tTestVariant === 'student' ? "Student's t-test" : "Welch's t-test"}
                  <HelpTip title="Student's vs. Welch's t-test">
                    Two-tailed independent test comparing <strong>Foreground vs. Background</strong>{' '}
                    means for the selected parameter.
                    <br />
                    <strong>Student</strong> assumes equal variances (pooled SD).{' '}
                    <strong>Welch</strong> allows unequal variances and sample sizes—often preferred
                    when cells have higher variance than the surrounding medium.
                    <br />
                    <em>Note:</em> Pixel-level tests treat each scan point as independent; dense
                    oversampled maps may have spatial correlation between neighbouring points.
                  </HelpTip>
                </span>
                <div className="ttest-variant-toggle" role="group" aria-label="t-test variance assumption">
                  <button
                    type="button"
                    className={`small${tTestVariant === 'student' ? ' active' : ''}`}
                    title="Two-sample Student's t-test (pooled variance)"
                    onClick={() => setTTestVariant('student')}
                  >
                    Student
                  </button>
                  <button
                    type="button"
                    className={`small${tTestVariant === 'welch' ? ' active' : ''}`}
                    title="Two-sample Welch's t-test (unequal variances)"
                    onClick={() => setTTestVariant('welch')}
                  >
                    Welch
                  </button>
                </div>
              </div>

              <div className="ttest-subtitle">
                <span style={{ color: 'var(--fg-color)', fontWeight: 600 }}>FG</span>
                <span className="muted"> vs </span>
                <span style={{ color: 'var(--bg-color)', fontWeight: 600 }}>BG</span>
                <span className="muted"> • two-tailed</span>
              </div>

              {tTest ? (
                <>
                  <div className="ttest-pvalue-box">
                    <div className="ttest-pvalue-label">p-value</div>
                    <div className="ttest-pvalue-row">
                      <span
                        className={`ttest-pvalue-val mono${isSignificant ? ' sig' : ''}`}
                        title={`Exact p = ${tTest.pValue}`}
                      >
                        {formatPValue(tTest.pValue)}
                      </span>
                      <span className={`ttest-sig-pill${isSignificant ? ' sig' : ''}`}>
                        {tTest.significance}
                      </span>
                    </div>
                  </div>

                  <dl className="ttest-metrics mono">
                    <div>
                      <dt>t</dt>
                      <dd>
                        {Number.isFinite(tTest.t)
                          ? tTest.t.toFixed(3)
                          : tTest.t > 0
                            ? '+∞'
                            : '−∞'}
                      </dd>
                    </div>
                    <div>
                      <dt>df</dt>
                      <dd>
                        {tTestVariant === 'student' ? Math.round(tTest.df) : tTest.df.toFixed(1)}
                      </dd>
                    </div>
                    <div>
                      <dt>Δ Mean</dt>
                      <dd title={`FG − BG (${PARAM_UNITS[selectedParam]})`}>
                        {tTest.diffMean >= 0 ? '+' : ''}
                        {tTest.diffMean.toFixed(diffDigits)}
                      </dd>
                    </div>
                  </dl>
                </>
              ) : (
                <div className="ttest-empty muted">
                  Need N ≥ 2 finite points in both FG and BG.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

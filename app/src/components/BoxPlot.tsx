import React from 'react';
import type { BoxPlotStats, ParameterKey, SliceBoxPlots } from '../core/types';

interface BoxPlotProps {
  boxPlots: SliceBoxPlots | null;
  selectedParam: ParameterKey;
  onSelectParam: (p: ParameterKey) => void;
}

const PARAM_LABELS: Record<ParameterKey, string> = {
  shift: 'Shift (GHz)',
  fwhm: 'FWHM (GHz)',
  amplitude: 'Amplitude (a.u.)',
};

export const BoxPlot: React.FC<BoxPlotProps> = ({ boxPlots, selectedParam, onSelectParam }) => {
  const fg = boxPlots ? boxPlots[selectedParam].foreground : null;
  const bg = boxPlots ? boxPlots[selectedParam].background : null;
  const ex = boxPlots ? boxPlots[selectedParam].excluded : null;
  const showEx = Boolean(ex && ex.n > 0);

  const vals: number[] = [];
  for (const s of [fg, bg, showEx ? ex : null]) {
    if (s && s.n > 0) {
      vals.push(s.min, s.max);
    }
  }

  const hasData = vals.length > 0;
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

  const w = 360;
  const h = 210;
  const padL = 56;
  const padR = 20;
  const padT = 16;
  const padB = 38;
  const plotH = h - padT - padB;

  const yToPx = (v: number) => padT + ((yMax - v) / (yMax - yMin)) * plotH;

  const renderBox = (stats: BoxPlotStats | null, cx: number, color: string, label: string) => {
    const boxW = 46;
    return (
      <g>
        {stats && stats.n > 0 && (
          <>
            {/* Whiskers */}
            <line
              x1={cx}
              y1={yToPx(stats.whiskerLow)}
              x2={cx}
              y2={yToPx(stats.q1)}
              stroke={color}
              strokeWidth={1.6}
            />
            <line
              x1={cx}
              y1={yToPx(stats.q3)}
              x2={cx}
              y2={yToPx(stats.whiskerHigh)}
              stroke={color}
              strokeWidth={1.6}
            />
            <line
              x1={cx - 12}
              y1={yToPx(stats.whiskerLow)}
              x2={cx + 12}
              y2={yToPx(stats.whiskerLow)}
              stroke={color}
              strokeWidth={1.6}
            />
            <line
              x1={cx - 12}
              y1={yToPx(stats.whiskerHigh)}
              x2={cx + 12}
              y2={yToPx(stats.whiskerHigh)}
              stroke={color}
              strokeWidth={1.6}
            />
            {/* Q1-Q3 Box */}
            <rect
              x={cx - boxW / 2}
              y={yToPx(stats.q3)}
              width={boxW}
              height={Math.max(2, yToPx(stats.q1) - yToPx(stats.q3))}
              fill={color}
              fillOpacity={0.22}
              stroke={color}
              strokeWidth={1.8}
              rx={2}
            />
            {/* Median */}
            <line
              x1={cx - boxW / 2}
              y1={yToPx(stats.median)}
              x2={cx + boxW / 2}
              y2={yToPx(stats.median)}
              stroke={color}
              strokeWidth={3}
            />
            {/* Outliers */}
            {stats.outliers.map((o, idx) => (
              <circle
                key={idx}
                cx={cx}
                cy={yToPx(o)}
                r={3}
                fill="none"
                stroke={color}
                strokeWidth={1.4}
              />
            ))}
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
          N = {stats ? stats.n : 0}
        </text>
      </g>
    );
  };

  const ticks = 4;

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

      <svg
        viewBox={`0 0 ${w} ${h}`}
        style={{ width: '100%', height: 210, background: '#0b1220', borderRadius: 5 }}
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

        {/* Y axis line */}
        <line x1={padL} y1={padT} x2={padL} y2={h - padB} stroke="#334155" strokeWidth={1} />

        {hasData ? (
          showEx ? (
            <>
              {renderBox(fg, padL + (w - padL - padR) * 0.2, '#22c55e', 'Foreground')}
              {renderBox(bg, padL + (w - padL - padR) * 0.5, '#3b82f6', 'Background')}
              {renderBox(ex, padL + (w - padL - padR) * 0.8, '#f59e0b', 'Excluded')}
            </>
          ) : (
            <>
              {renderBox(fg, padL + (w - padL - padR) * 0.3, '#22c55e', 'Foreground')}
              {renderBox(bg, padL + (w - padL - padR) * 0.7, '#3b82f6', 'Background')}
            </>
          )
        ) : (
          <text x={w / 2} y={h / 2} textAnchor="middle" fill="#64748b" fontSize={12}>
            No data for {PARAM_LABELS[selectedParam]}
          </text>
        )}
      </svg>
    </div>
  );
};

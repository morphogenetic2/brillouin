/**
 * Comparison box-plot graph: up to four conditions (a slice or a whole stack each), every one
 * shown as Foreground only, Foreground + Background and Background only.
 *
 * Quartiles cannot be pooled, so boxes are recomputed from the raw finite cell values
 * (`maps[param]` against `regions`); a stack entry pools the values of all its slices.
 */
import { escapeXml, type SpectrumExportTheme } from './imageEncoders';
import { generateNiceTicks } from './spectrum';
import { computeBoxPlotStats } from './statistics';
import { RegionCode, type BoxPlotStats, type ParameterKey } from './types';

export const MAX_COMPARISON_CONDITIONS = 4;

export type ComparisonRegion = 'fg' | 'all' | 'bg';
export const COMPARISON_REGIONS: readonly ComparisonRegion[] = ['fg', 'all', 'bg'];

export interface ComparisonEntry {
  /** Unique id of this entry inside the comparison set. */
  uid: string;
  kind: 'slice' | 'stack';
  /** Slice id or stack key: used to reject adding the same dataset twice. */
  sourceKey: string;
  sliceIds: string[];
  /** Label typed in the comparison graph; absent = follow the dataset's display name. */
  labelOverride?: string;
}

export type AddComparisonResult = 'added' | 'duplicate' | 'full';

export function addComparisonEntry(
  entries: readonly ComparisonEntry[],
  entry: ComparisonEntry,
): { entries: ComparisonEntry[]; result: AddComparisonResult } {
  if (entries.some((e) => e.kind === entry.kind && e.sourceKey === entry.sourceKey)) {
    return { entries: [...entries], result: 'duplicate' };
  }
  if (entries.length >= MAX_COMPARISON_CONDITIONS) {
    return { entries: [...entries], result: 'full' };
  }
  return { entries: [...entries, entry], result: 'added' };
}

export interface RegionValues {
  fg: number[];
  bg: number[];
}

/** Appends the finite Foreground and Background values of one map to `out`. */
export function collectRegionValues(
  values: Float64Array,
  regions: Uint8Array,
  out: RegionValues = { fg: [], bg: [] },
): RegionValues {
  const len = Math.min(values.length, regions.length);
  for (let i = 0; i < len; i++) {
    const r = regions[i];
    if (r !== RegionCode.Foreground && r !== RegionCode.Background) continue;
    const v = values[i]!;
    if (!Number.isFinite(v)) continue;
    if (r === RegionCode.Foreground) out.fg.push(v);
    else out.bg.push(v);
  }
  return out;
}

export interface ComparisonSliceInput {
  maps: Record<ParameterKey, Float64Array>;
  regions: Uint8Array | null;
}

/** Pools the finite FG / BG values of every slice (slices without regions are skipped). */
export function poolComparisonValues(
  slices: readonly ComparisonSliceInput[],
  param: ParameterKey,
): RegionValues {
  const out: RegionValues = { fg: [], bg: [] };
  for (const s of slices) {
    if (!s.regions) continue;
    collectRegionValues(s.maps[param], s.regions, out);
  }
  return out;
}

/**
 * Regions a condition actually has: FG + BG only when both Foreground and Background cells exist,
 * otherwise just the one region that is there (an unsegmented slice is Background only).
 */
export function regionsToShow(boxes: Record<ComparisonRegion, BoxPlotStats>): ComparisonRegion[] {
  const hasFg = boxes.fg.n > 0;
  const hasBg = boxes.bg.n > 0;
  if (hasFg && hasBg) return ['fg', 'all', 'bg'];
  if (hasFg) return ['fg'];
  if (hasBg) return ['bg'];
  return [];
}

export function computeComparisonBoxes(pool: RegionValues): Record<ComparisonRegion, BoxPlotStats> {
  return {
    fg: computeBoxPlotStats(pool.fg),
    all: computeBoxPlotStats(pool.fg.concat(pool.bg)),
    bg: computeBoxPlotStats(pool.bg),
  };
}

// ---------------------------------------------------------------------------------------------
// SVG (shared by the on-screen graph and every export format)
// ---------------------------------------------------------------------------------------------

export interface ComparisonConditionData {
  label: string;
  boxes: Record<ComparisonRegion, BoxPlotStats>;
}

export interface ComparisonSvgOptions {
  conditions: readonly ComparisonConditionData[];
  xTitle: string;
  yTitle: string;
  regionLabels: Record<ComparisonRegion, string>;
  theme: SpectrumExportTheme;
  width?: number;
  height?: number;
  showOutliers?: boolean;
  showN?: boolean;
  /** Adds data-label-key attributes on editable text (on-screen graph only). */
  interactive?: boolean;
}

export const COMPARISON_SVG_WIDTH = 760;
export const COMPARISON_SVG_HEIGHT = 480;

export function comparisonPalette(theme: SpectrumExportTheme) {
  return theme === 'light'
    ? {
        bg: '#ffffff',
        axis: '#1f2937',
        grid: '#e5e7eb',
        text: '#111827',
        muted: '#4b5563',
        regions: { fg: '#15803d', all: '#7c3aed', bg: '#1d4ed8' } as Record<ComparisonRegion, string>,
      }
    : {
        bg: '#0b1220',
        axis: '#cbd5e1',
        grid: '#1e293b',
        text: '#f1f5f9',
        muted: '#94a3b8',
        regions: { fg: '#22c55e', all: '#a78bfa', bg: '#3b82f6' } as Record<ComparisonRegion, string>,
      };
}

function isDrawable(b: BoxPlotStats | undefined): b is BoxPlotStats {
  return Boolean(
    b &&
      b.n > 0 &&
      Number.isFinite(b.q1) &&
      Number.isFinite(b.q3) &&
      Number.isFinite(b.median) &&
      Number.isFinite(b.whiskerLow) &&
      Number.isFinite(b.whiskerHigh),
  );
}

const FONT = 'Arial, Helvetica, sans-serif';

/** Approximate rendered width of Arial text (for shrinking long condition names). */
function approxTextWidth(text: string, fontSize: number): number {
  return text.length * fontSize * 0.56;
}

/**
 * Builds a standalone, publication-style SVG of the comparison box plot. Fonts are generic system
 * faces so rasterized exports (PNG/BMP/TIFF, drawn through <img>) match the SVG.
 */
export function buildComparisonSvg(o: ComparisonSvgOptions): string {
  const w = o.width ?? COMPARISON_SVG_WIDTH;
  const h = o.height ?? COMPARISON_SVG_HEIGHT;
  const pal = comparisonPalette(o.theme);
  const showOutliers = o.showOutliers ?? true;
  const showN = o.showN ?? true;
  const conds = o.conditions.slice(0, MAX_COMPARISON_CONDITIONS);
  const key = (k: string) => (o.interactive ? ` data-label-key="${k}" style="cursor:text"` : '');

  const padL = 92;
  const padR = 24;
  const padT = 58;
  const padB = showN ? 104 : 86;
  const pw = w - padL - padR;
  const ph = h - padT - padB;
  const plotBottom = padT + ph;

  // Y range from whiskers (and outliers when drawn)
  const vals: number[] = [];
  for (const c of conds) {
    for (const r of regionsToShow(c.boxes)) {
      const b = c.boxes[r];
      if (!isDrawable(b)) continue;
      vals.push(b.whiskerLow, b.whiskerHigh);
      if (showOutliers) {
        for (const v of b.outliers) if (Number.isFinite(v)) vals.push(v);
      }
    }
  }
  const hasData = vals.length > 0;
  let yLo = 0;
  let yHi = 1;
  if (hasData) {
    yLo = vals.reduce((a, b) => Math.min(a, b), Number.POSITIVE_INFINITY);
    yHi = vals.reduce((a, b) => Math.max(a, b), Number.NEGATIVE_INFINITY);
    if (yHi <= yLo) {
      const d = Math.abs(yLo) * 0.05 || 0.5;
      yLo -= d;
      yHi += d;
    } else {
      const pad = (yHi - yLo) * 0.06;
      yLo -= pad;
      yHi += pad;
    }
  }
  const ySpan = yHi - yLo;
  const yPx = (v: number) => padT + ((yHi - v) / ySpan) * ph;

  const parts: string[] = [];
  parts.push(`<rect x="0" y="0" width="${w}" height="${h}" fill="${pal.bg}"/>`);

  // Y grid + ticks
  const ticks = hasData ? generateNiceTicks(yLo, yHi, 6, 0) : { values: [], decimals: 0, step: 1 };
  for (const v of ticks.values) {
    const y = yPx(v).toFixed(1);
    parts.push(
      `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="${pal.grid}" stroke-width="1"/>`,
      `<line x1="${padL - 6}" y1="${y}" x2="${padL}" y2="${y}" stroke="${pal.axis}" stroke-width="1.25"/>`,
      `<text x="${padL - 10}" y="${y}" dy="0.35em" text-anchor="end" fill="${pal.text}" font-family="${FONT}" font-size="13">${v.toFixed(ticks.decimals)}</text>`,
    );
  }

  // Axes (L-shaped frame, square caps for crisp corners)
  parts.push(
    `<path d="M ${padL} ${padT} L ${padL} ${plotBottom} L ${w - padR} ${plotBottom}" fill="none" stroke="${pal.axis}" stroke-width="1.5" stroke-linecap="square"/>`,
  );

  // Axis titles
  const yMid = padT + ph / 2;
  parts.push(
    `<text x="24" y="${yMid}" text-anchor="middle" dominant-baseline="central" transform="rotate(-90 24 ${yMid})" fill="${pal.text}" font-family="${FONT}" font-size="15" font-weight="bold"${key('yTitle')}>${escapeXml(o.yTitle)}</text>`,
    `<text x="${padL + pw / 2}" y="${h - 16}" text-anchor="middle" fill="${pal.text}" font-family="${FONT}" font-size="15" font-weight="bold"${key('xTitle')}>${escapeXml(o.xTitle)}</text>`,
  );

  // Legend (top, centred)
  // Legend lists only the regions drawn in at least one condition
  const shownRegions = new Set(conds.flatMap((c) => regionsToShow(c.boxes)));
  const legendItems = COMPARISON_REGIONS.filter((r) => shownRegions.has(r)).map((r) => ({
    r,
    label: o.regionLabels[r],
  }));
  const swatch = 14;
  const gap = 26;
  const itemWidths = legendItems.map((it) => swatch + 7 + approxTextWidth(it.label, 13));
  const legendW = itemWidths.reduce((a, b) => a + b, 0) + gap * (legendItems.length - 1);
  let lx = padL + pw / 2 - legendW / 2;
  const ly = 24;
  legendItems.forEach((it, i) => {
    const col = pal.regions[it.r];
    parts.push(
      `<rect x="${lx.toFixed(1)}" y="${ly - swatch / 2}" width="${swatch}" height="${swatch}" fill="${col}" fill-opacity="0.2" stroke="${col}" stroke-width="1.5"/>`,
      `<text x="${(lx + swatch + 7).toFixed(1)}" y="${ly}" dy="0.35em" fill="${pal.text}" font-family="${FONT}" font-size="13"${key(`region-${it.r}`)}>${escapeXml(it.label)}</text>`,
    );
    lx += itemWidths[i]! + gap;
  });

  if (conds.length === 0 || !hasData) {
    parts.push(
      `<text x="${padL + pw / 2}" y="${yMid}" text-anchor="middle" fill="${pal.muted}" font-family="${FONT}" font-size="14">${
        conds.length === 0 ? 'No conditions added yet' : 'No Foreground or Background cells'
      }</text>`,
    );
  }

  // Boxes
  const nCond = Math.max(1, conds.length);
  const groupW = pw / nCond;
  const slot = Math.min(groupW / 3.4, 76);
  const boxW = slot * 0.62;
  const capW = boxW * 0.5;
  conds.forEach((c, ci) => {
    const gx = padL + groupW * (ci + 0.5);
    const shown = regionsToShow(c.boxes);
    if (shown.length === 0 && showN) {
      parts.push(
        `<text x="${gx.toFixed(1)}" y="${plotBottom + 18}" text-anchor="middle" fill="${pal.muted}" font-family="${FONT}" font-size="11">no cells</text>`,
      );
    }
    shown.forEach((r, ri) => {
      // Boxes stay centred on the condition however many regions it has
      const cx = gx + (ri - (shown.length - 1) / 2) * slot;
      const b = c.boxes[r];
      const col = pal.regions[r];
      if (isDrawable(b) && hasData) {
        const yq1 = yPx(b.q1);
        const yq3 = yPx(b.q3);
        const ylo = yPx(b.whiskerLow);
        const yhi = yPx(b.whiskerHigh);
        const ymed = yPx(b.median);
        const f = (n: number) => n.toFixed(1);
        parts.push(
          `<g stroke="${col}" fill="none" stroke-linecap="butt">` +
            `<line x1="${f(cx)}" y1="${f(yhi)}" x2="${f(cx)}" y2="${f(yq3)}" stroke-width="1.25"/>` +
            `<line x1="${f(cx)}" y1="${f(yq1)}" x2="${f(cx)}" y2="${f(ylo)}" stroke-width="1.25"/>` +
            `<line x1="${f(cx - capW / 2)}" y1="${f(yhi)}" x2="${f(cx + capW / 2)}" y2="${f(yhi)}" stroke-width="1.25"/>` +
            `<line x1="${f(cx - capW / 2)}" y1="${f(ylo)}" x2="${f(cx + capW / 2)}" y2="${f(ylo)}" stroke-width="1.25"/>` +
            `<rect x="${f(cx - boxW / 2)}" y="${f(yq3)}" width="${f(boxW)}" height="${f(Math.max(1, yq1 - yq3))}" fill="${col}" fill-opacity="0.18" stroke-width="1.5"/>` +
            `<line x1="${f(cx - boxW / 2)}" y1="${f(ymed)}" x2="${f(cx + boxW / 2)}" y2="${f(ymed)}" stroke-width="2.5"/>` +
            `</g>`,
        );
        if (showOutliers && b.outliers.length > 0) {
          const seen = new Set<number>();
          const dots: string[] = [];
          for (const v of b.outliers) {
            if (!Number.isFinite(v)) continue;
            const py = yPx(v);
            const bucket = Math.round(py * 2);
            if (seen.has(bucket)) continue;
            seen.add(bucket);
            dots.push(`<circle cx="${f(cx)}" cy="${f(py)}" r="2.4"/>`);
          }
          parts.push(`<g fill="none" stroke="${col}" stroke-width="1" stroke-opacity="0.8">${dots.join('')}</g>`);
        }
      }
      if (showN) {
        parts.push(
          `<text x="${cx.toFixed(1)}" y="${plotBottom + 18}" text-anchor="middle" fill="${pal.muted}" font-family="${FONT}" font-size="11">n=${b?.n ?? 0}</text>`,
        );
      }
    });
    // Condition name, shrunk to fit its group
    let fs = 14;
    while (fs > 9 && approxTextWidth(c.label, fs) > groupW - 8) fs -= 0.5;
    const ty = plotBottom + (showN ? 42 : 24);
    parts.push(
      `<text x="${gx.toFixed(1)}" y="${ty}" text-anchor="middle" fill="${pal.text}" font-family="${FONT}" font-size="${fs}" font-weight="bold"${key(`cond-${ci}`)}>${escapeXml(c.label)}</text>`,
    );
  });

  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    parts.join('') +
    `</svg>`
  );
}

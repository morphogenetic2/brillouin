/**
 * Comparison box-plot graph: up to four columns ("conditions"), each shown as a Foreground and a
 * Background box (only the regions it has cells in; Excluded cells never count).
 *
 * A condition holds one or more member datasets (a slice or a whole stack each). Following the
 * SuperPlots approach (Lord et al., J Cell Biol 2020) the box is drawn from every cell of every
 * member, while each biological replicate (by default one member; optionally one slice) can be
 * overlaid as a single large dot at its mean.
 *
 * Quartiles cannot be pooled, so boxes are recomputed from the raw finite cell values
 * (`maps[param]` against `regions`); a stack pools the values of all its slices.
 */
import { escapeXml, type SpectrumExportTheme } from './imageEncoders';
import { generateNiceTicks } from './spectrum';
import { computeBoxPlotStats } from './statistics';
import { RegionCode, type BoxPlotStats, type ParameterKey } from './types';

/** Columns on the graph; a group counts as one column however many members it has. */
export const MAX_COMPARISON_CONDITIONS = 4;

export type ComparisonRegion = 'fg' | 'bg';
export const COMPARISON_REGIONS: readonly ComparisonRegion[] = ['fg', 'bg'];

/** One dataset added to the graph. */
export interface ComparisonMember {
  kind: 'slice' | 'stack';
  /** Slice id or stack key: used to reject adding the same dataset twice. */
  sourceKey: string;
  sliceIds: string[];
}

/** One column of the graph: a single dataset, or a group of several. */
export interface ComparisonEntry {
  /** Unique id of this column inside the comparison set. */
  uid: string;
  members: ComparisonMember[];
  /** Label typed in the comparison graph; absent = follow the dataset's display name. */
  labelOverride?: string;
  /** Each slice is its own replicate, instead of one replicate per member (stacks pooled). */
  replicatePerSlice?: boolean;
}

export type AddComparisonResult = 'added' | 'duplicate' | 'full';

const sameMember = (a: ComparisonMember, b: ComparisonMember) =>
  a.kind === b.kind && a.sourceKey === b.sourceKey;

/** Adds one dataset as a new column. */
export function addComparisonEntry(
  entries: readonly ComparisonEntry[],
  uid: string,
  member: ComparisonMember,
): { entries: ComparisonEntry[]; result: AddComparisonResult } {
  if (entries.some((e) => e.members.some((m) => sameMember(m, member)))) {
    return { entries: [...entries], result: 'duplicate' };
  }
  if (entries.length >= MAX_COMPARISON_CONDITIONS) {
    return { entries: [...entries], result: 'full' };
  }
  return { entries: [...entries, { uid, members: [member] }], result: 'added' };
}

/**
 * Merges the given columns into one group, placed where the first of them was (in `uids`
 * order, so a drag of A onto B puts A's members after B's). Returns the input unchanged when
 * fewer than two of the uids exist.
 */
export function groupComparisonEntries(
  entries: readonly ComparisonEntry[],
  uids: readonly string[],
  label?: string,
): ComparisonEntry[] {
  const picked = uids
    .map((u) => entries.find((e) => e.uid === u))
    .filter((e): e is ComparisonEntry => e !== undefined)
    .filter((e, i, arr) => arr.indexOf(e) === i);
  if (picked.length < 2) return [...entries];
  const target = picked[0]!;
  const members: ComparisonMember[] = [];
  for (const e of picked) {
    for (const m of e.members) if (!members.some((x) => sameMember(x, m))) members.push(m);
  }
  const name = label?.replace(/\s+/g, ' ').trim();
  const group: ComparisonEntry = { uid: target.uid, members };
  if (name) group.labelOverride = name;
  else if (target.members.length > 1 && target.labelOverride) group.labelOverride = target.labelOverride;
  if (picked.some((e) => e.replicatePerSlice)) group.replicatePerSlice = true;
  const drop = new Set(picked.slice(1).map((e) => e.uid));
  return entries.filter((e) => !drop.has(e.uid)).map((e) => (e.uid === target.uid ? group : e));
}

/**
 * Splits a group back into one column per member, in place. Refused ('full') when that would
 * take the graph over the column limit.
 */
export function ungroupComparisonEntry(
  entries: readonly ComparisonEntry[],
  uid: string,
  newUid: () => string,
): { entries: ComparisonEntry[]; result: 'ok' | 'full' } {
  const idx = entries.findIndex((e) => e.uid === uid);
  const g = entries[idx];
  if (!g || g.members.length < 2) return { entries: [...entries], result: 'ok' };
  if (entries.length - 1 + g.members.length > MAX_COMPARISON_CONDITIONS) {
    return { entries: [...entries], result: 'full' };
  }
  const split = g.members.map((m, i) => ({ uid: i === 0 ? g.uid : newUid(), members: [m] }));
  return { entries: [...entries.slice(0, idx), ...split, ...entries.slice(idx + 1)], result: 'ok' };
}

/** Removes one member of a column; the column goes when its last member does. */
export function removeComparisonMember(
  entries: readonly ComparisonEntry[],
  uid: string,
  memberIndex: number,
): ComparisonEntry[] {
  const out: ComparisonEntry[] = [];
  for (const e of entries) {
    if (e.uid !== uid) {
      out.push(e);
      continue;
    }
    const members = e.members.filter((_, i) => i !== memberIndex);
    if (members.length === 0) continue;
    const next: ComparisonEntry = { ...e, members };
    // A single dataset follows its own name again
    if (members.length === 1) delete next.labelOverride;
    out.push(next);
  }
  return out;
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
  /** Slice id: a slice that appears twice in one condition is pooled once. */
  id?: string;
  /** Slice display name (labels the replicate when each slice is its own replicate). */
  label?: string;
  maps: Record<ParameterKey, Float64Array>;
  regions: Uint8Array | null;
}

/** Pools the finite FG / BG values of every slice (slices without regions are skipped). */
export function poolComparisonValues(
  slices: readonly ComparisonSliceInput[],
  param: ParameterKey,
): RegionValues {
  const out: RegionValues = { fg: [], bg: [] };
  const seen = new Set<string>();
  for (const s of slices) {
    if (!s.regions) continue;
    if (s.id !== undefined) {
      if (seen.has(s.id)) continue;
      seen.add(s.id);
    }
    collectRegionValues(s.maps[param], s.regions, out);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Replicates (SuperPlots)
// ---------------------------------------------------------------------------------------------

export interface ComparisonMemberInput {
  label: string;
  slices: readonly ComparisonSliceInput[];
}

export interface ComparisonReplicate {
  label: string;
  slices: readonly ComparisonSliceInput[];
}

/**
 * The independent units of a condition: one per member (a stack's slices pooled), or with
 * `perSlice` one per slice. Slices listed twice count once.
 */
export function buildReplicates(
  members: readonly ComparisonMemberInput[],
  perSlice: boolean,
): ComparisonReplicate[] {
  if (!perSlice) return members.map((m) => ({ label: m.label, slices: m.slices }));
  const out: ComparisonReplicate[] = [];
  const seen = new Set<string>();
  for (const m of members) {
    m.slices.forEach((s, i) => {
      if (s.id !== undefined) {
        if (seen.has(s.id)) return;
        seen.add(s.id);
      }
      const label = s.label ?? (m.slices.length > 1 ? `${m.label} ${i + 1}` : m.label);
      out.push({ label, slices: [s] });
    });
  }
  return out;
}

export interface ReplicateSummary {
  label: string;
  /** Mean of the replicate's finite cell values per region (NaN when it has none). */
  mean: Record<ComparisonRegion, number>;
  /** Cells behind each mean. */
  n: Record<ComparisonRegion, number>;
}

function meanOf(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  let sum = 0;
  for (const v of values) sum += v;
  return sum / values.length;
}

export function summarizeReplicates(
  replicates: readonly ComparisonReplicate[],
  param: ParameterKey,
): ReplicateSummary[] {
  return replicates.map((r) => {
    const pool = poolComparisonValues(r.slices, param);
    return {
      label: r.label,
      mean: { fg: meanOf(pool.fg), bg: meanOf(pool.bg) },
      n: { fg: pool.fg.length, bg: pool.bg.length },
    };
  });
}

export interface ComparisonCount {
  /** Replicates with at least one cell in the region. */
  samples: number;
  /** Cells in the region over all replicates. */
  cells: number;
}

export function replicateCounts(
  summaries: readonly ReplicateSummary[],
  region: ComparisonRegion,
): ComparisonCount {
  let samples = 0;
  let cells = 0;
  for (const s of summaries) {
    if (s.n[region] > 0) samples++;
    cells += s.n[region];
  }
  return { samples, cells };
}

/** "n = 3 samples (4,812 cells)". */
export function formatComparisonCount(c: ComparisonCount): string {
  return `n = ${c.samples} ${c.samples === 1 ? 'sample' : 'samples'} (${c.cells.toLocaleString('en-US')} ${
    c.cells === 1 ? 'cell' : 'cells'
  })`;
}

/**
 * Regions a condition actually has: Foreground and Background when it is segmented, otherwise
 * just the one region that is there (an unsegmented slice is Background only).
 */
export function regionsToShow(boxes: Record<ComparisonRegion, BoxPlotStats>): ComparisonRegion[] {
  const hasFg = boxes.fg.n > 0;
  const hasBg = boxes.bg.n > 0;
  if (hasFg && hasBg) return ['fg', 'bg'];
  if (hasFg) return ['fg'];
  if (hasBg) return ['bg'];
  return [];
}

export function computeComparisonBoxes(pool: RegionValues): Record<ComparisonRegion, BoxPlotStats> {
  return {
    fg: computeBoxPlotStats(pool.fg),
    bg: computeBoxPlotStats(pool.bg),
  };
}

// ---------------------------------------------------------------------------------------------
// SVG (shared by the on-screen graph and every export format)
// ---------------------------------------------------------------------------------------------

export interface ComparisonConditionData {
  label: string;
  boxes: Record<ComparisonRegion, BoxPlotStats>;
  /** Replicate and cell counts per region; without them the label is the cell count only. */
  counts?: Record<ComparisonRegion, ComparisonCount>;
  /** Replicate means, drawn as dots when `showReplicates` is on. */
  replicates?: readonly ReplicateSummary[];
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
  /** Overlays each replicate's mean as a large dot, with a colour legend on the right. */
  showReplicates?: boolean;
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
        regions: { fg: '#15803d', bg: '#1d4ed8' } as Record<ComparisonRegion, string>,
      }
    : {
        bg: '#0b1220',
        axis: '#cbd5e1',
        grid: '#1e293b',
        text: '#f1f5f9',
        muted: '#94a3b8',
        regions: { fg: '#22c55e', bg: '#3b82f6' } as Record<ComparisonRegion, string>,
      };
}

/** Replicate dot colours: kept clear of the green / blue region colours, readable on both themes. */
export const REPLICATE_COLORS = [
  '#e69f00',
  '#d55e00',
  '#cc79a7',
  '#8b5cf6',
  '#b45309',
  '#db2777',
  '#64748b',
  '#ca8a04',
] as const;

export function replicateColor(index: number): string {
  return REPLICATE_COLORS[index % REPLICATE_COLORS.length]!;
}

function truncateText(text: string, fontSize: number, maxWidth: number): string {
  if (approxTextWidth(text, fontSize) <= maxWidth) return text;
  let t = text;
  while (t.length > 1 && approxTextWidth(`${t}…`, fontSize) > maxWidth) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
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
  const showDots =
    (o.showReplicates ?? false) && conds.some((c) => (c.replicates?.length ?? 0) > 0);
  const twoLineN = showN && conds.some((c) => c.counts !== undefined);

  // Replicate legend: 168 units, wider (up to a fifth of the figure) when names need it
  const legendW = showDots ? replicateLegendWidth(conds, w) : 0;
  const padL = 92;
  const padR = 24 + legendW;
  const padT = 58;
  const padB = (showN ? 104 : 86) + (twoLineN ? 13 : 0);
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
      if (showDots) {
        for (const rep of c.replicates ?? []) if (Number.isFinite(rep.mean[r])) vals.push(rep.mean[r]);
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
  const regionLegendW = itemWidths.reduce((a, b) => a + b, 0) + gap * (legendItems.length - 1);
  let lx = padL + pw / 2 - regionLegendW / 2;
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
  const slot = Math.min(groupW / 2.3, 90);
  const boxW = Math.min(slot * 0.62, 52);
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
        if (showDots && c.replicates && c.replicates.length > 0) {
          // One large dot per replicate mean, spread evenly across the box so none hide another
          const reps = c.replicates;
          const spread = boxW * 0.64;
          const dots: string[] = [];
          reps.forEach((rep, k) => {
            const v = rep.mean[r];
            if (!Number.isFinite(v)) return;
            const dx = reps.length > 1 ? (k / (reps.length - 1) - 0.5) * spread : 0;
            dots.push(
              `<circle cx="${f(cx + dx)}" cy="${f(yPx(v))}" r="5.5" fill="${replicateColor(k)}"/>`,
            );
          });
          parts.push(`<g stroke="${pal.bg}" stroke-width="1.25">${dots.join('')}</g>`);
        }
      }
      if (showN) {
        const cnt = c.counts?.[r];
        if (cnt) {
          parts.push(
            `<text x="${cx.toFixed(1)}" y="${plotBottom + 18}" text-anchor="middle" fill="${pal.muted}" font-family="${FONT}" font-size="11">n = ${cnt.samples} ${cnt.samples === 1 ? 'sample' : 'samples'}</text>`,
            `<text x="${cx.toFixed(1)}" y="${plotBottom + 31}" text-anchor="middle" fill="${pal.muted}" font-family="${FONT}" font-size="10">(${cnt.cells.toLocaleString('en-US')} ${cnt.cells === 1 ? 'cell' : 'cells'})</text>`,
          );
        } else {
          parts.push(
            `<text x="${cx.toFixed(1)}" y="${plotBottom + 18}" text-anchor="middle" fill="${pal.muted}" font-family="${FONT}" font-size="11">n=${b?.n ?? 0}</text>`,
          );
        }
      }
    });
    // Condition name, shrunk to fit its group
    let fs = 14;
    while (fs > 9 && approxTextWidth(c.label, fs) > groupW - 8) fs -= 0.5;
    const ty = plotBottom + (showN ? 42 : 24) + (twoLineN ? 13 : 0);
    parts.push(
      `<text x="${gx.toFixed(1)}" y="${ty}" text-anchor="middle" fill="${pal.text}" font-family="${FONT}" font-size="${fs}" font-weight="bold"${key(`cond-${ci}`)}>${escapeXml(c.label)}</text>`,
    );
  });

  if (showDots) parts.push(replicateLegend(conds, w - legendW + 6, padT, h - 16, legendW - 12, pal.text));

  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    parts.join('') +
    `</svg>`
  );
}

const LEGEND_MIN_W = 168;

function replicateLegendWidth(conds: readonly ComparisonConditionData[], w: number): number {
  let need = approxTextWidth('Replicate means', 11);
  for (const c of conds) {
    if (!c.replicates?.length) continue;
    need = Math.max(need, approxTextWidth(c.label, 11));
    for (const r of c.replicates) need = Math.max(need, 16 + approxTextWidth(r.label, 11));
  }
  const cap = Math.max(LEGEND_MIN_W, Math.round(w * 0.2));
  return Math.min(cap, Math.max(LEGEND_MIN_W, Math.ceil(need) + 18));
}

/** Member colour legend (right of the plot), one block per condition. */
function replicateLegend(
  conds: readonly ComparisonConditionData[],
  x: number,
  top: number,
  bottom: number,
  width: number,
  textColor: string,
): string {
  type Line = { text: string; color?: string; bold?: boolean };
  const lines: Line[] = [{ text: 'Replicate means', bold: true }];
  for (const c of conds) {
    const reps = c.replicates ?? [];
    if (reps.length === 0) continue;
    lines.push({ text: c.label, bold: true });
    reps.forEach((rep, k) => lines.push({ text: rep.label, color: replicateColor(k) }));
  }
  let lh = 17;
  let fs = 11;
  const avail = bottom - top;
  while (lines.length * lh > avail && lh > 11) {
    lh -= 1;
    fs = Math.max(9, fs - 0.25);
  }
  const maxLines = Math.max(1, Math.floor(avail / lh));
  let shown = lines;
  if (lines.length > maxLines) {
    shown = lines.slice(0, maxLines - 1);
    shown.push({ text: `+${lines.length - shown.length} more` });
  }
  const out: string[] = [];
  shown.forEach((ln, i) => {
    const y = top + i * lh + lh / 2;
    const indent = ln.color ? 16 : 0;
    const label = truncateText(ln.text, fs, width - indent);
    if (ln.color) {
      out.push(
        `<circle cx="${(x + 5).toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="${ln.color}"/>`,
      );
    }
    out.push(
      `<text x="${(x + indent).toFixed(1)}" y="${y.toFixed(1)}" dy="0.35em" fill="${textColor}" font-family="${FONT}" font-size="${fs}"${
        ln.bold ? ' font-weight="bold"' : ''
      }>${escapeXml(label)}</text>`,
    );
  });
  return `<g>${out.join('')}</g>`;
}

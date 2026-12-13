/**
 * Per-stack (per-spheroid) summaries.
 *
 * Map cells within one acquisition are not independent samples (neighbouring points overlap
 * optically and all come from one specimen), so comparisons between conditions should use one
 * value per stack: n = number of spheroids / positions, not number of cells.
 *
 * For each slice that has both Foreground and Background cells we take the FG median, the BG
 * median and their difference (each slice referenced to its own medium, which cancels day-to-day
 * temperature / laser drift of the water shift). The stack value is the median over those slices,
 * so every slice counts once regardless of its area.
 */
import { APP_VERSION, type ParameterKey, type SliceBoxPlots, type SliceStats } from './types';
import { csvNumber, csvQuote } from './exports';

export const STACK_PARAMS: readonly ParameterKey[] = ['shift', 'fwhm', 'amplitude'];

export interface StackSummarySliceInput {
  id: string;
  zAbs: number | null;
  reviewed: boolean;
  flagged: boolean;
  stats: SliceStats | null;
  boxPlots: SliceBoxPlots | null;
}

export interface StackSummaryInput {
  key: string;
  label: string;
  /** Human-readable stage position / grid, e.g. "X -1458.8, Y 4762.8 µm; 21×21 @ 2.0 µm". */
  position: string;
  condition: string;
  /** Experiment day (YYYY-MM-DD) of the stack's first acquisition; '' when unknown. */
  day?: string;
  zMin: number | null;
  zMax: number | null;
  slices: readonly StackSummarySliceInput[];
}

export interface StackParamSummary {
  /** Median over used slices of each slice's FG median. */
  fgMedian: number;
  /** Median over used slices of each slice's BG median. */
  bgMedian: number;
  /** Median over used slices of (slice FG median − slice BG median). */
  deltaMedian: number;
  /** Lowest / highest per-slice delta, to show the spread across the stack. */
  deltaMin: number;
  deltaMax: number;
  /** Per-slice values of the contributing slices (for plots; not written to CSV). */
  sliceFg: number[];
  sliceBg: number[];
  sliceDelta: number[];
}

export interface StackSummaryRow {
  key: string;
  label: string;
  position: string;
  condition: string;
  day: string;
  zMin: number | null;
  zMax: number | null;
  nSlices: number;
  /** Slices that contributed: FG and BG both present (and reviewed, when reviewedOnly). */
  nSlicesUsed: number;
  nSlicesReviewed: number;
  nSlicesFlagged: number;
  nFgCells: number;
  nBgCells: number;
  params: Record<ParameterKey, StackParamSummary>;
}

export function medianOf(values: readonly number[]): number {
  const finite = values.filter((v) => Number.isFinite(v));
  if (finite.length === 0) return Number.NaN;
  const sorted = Float64Array.from(finite).sort();
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** A slice contributes when its FG and BG both have at least one finite cell. */
export function sliceContributes(slice: StackSummarySliceInput, reviewedOnly: boolean): boolean {
  if (reviewedOnly && !slice.reviewed) return false;
  const c = slice.stats?.counts;
  if (!c || c.foreground === 0 || c.background === 0) return false;
  const bp = slice.boxPlots?.shift;
  return Boolean(bp && bp.foreground.n > 0 && bp.background.n > 0);
}

export function summarizeStack(input: StackSummaryInput, reviewedOnly = false): StackSummaryRow {
  const used = input.slices.filter((s) => sliceContributes(s, reviewedOnly));
  const params = {} as Record<ParameterKey, StackParamSummary>;
  for (const p of STACK_PARAMS) {
    const fg: number[] = [];
    const bg: number[] = [];
    const delta: number[] = [];
    for (const s of used) {
      const box = s.boxPlots?.[p];
      if (!box) continue;
      const f = box.foreground.n > 0 ? box.foreground.median : Number.NaN;
      const b = box.background.n > 0 ? box.background.median : Number.NaN;
      fg.push(f);
      bg.push(b);
      if (Number.isFinite(f) && Number.isFinite(b)) delta.push(f - b);
    }
    params[p] = {
      fgMedian: medianOf(fg),
      bgMedian: medianOf(bg),
      deltaMedian: medianOf(delta),
      deltaMin: delta.length > 0 ? Math.min(...delta) : Number.NaN,
      deltaMax: delta.length > 0 ? Math.max(...delta) : Number.NaN,
      sliceFg: fg,
      sliceBg: bg,
      sliceDelta: delta,
    };
  }
  let nFgCells = 0;
  let nBgCells = 0;
  for (const s of used) {
    nFgCells += s.stats?.counts.foreground ?? 0;
    nBgCells += s.stats?.counts.background ?? 0;
  }
  return {
    key: input.key,
    label: input.label,
    position: input.position,
    condition: input.condition,
    day: input.day ?? '',
    zMin: input.zMin,
    zMax: input.zMax,
    nSlices: input.slices.length,
    nSlicesUsed: used.length,
    nSlicesReviewed: input.slices.filter((s) => s.reviewed).length,
    nSlicesFlagged: input.slices.filter((s) => s.flagged).length,
    nFgCells,
    nBgCells,
    params,
  };
}

/** Differences / medians of averages pick up float noise (0.0030000000000001137): keep 12 digits. */
const csvDerived = (v: number) => csvNumber(Number.isFinite(v) ? Number(v.toPrecision(12)) : v);

const STACKS_HEADERS = [
  'stack',
  'condition',
  'day',
  'position',
  'z_min',
  'z_max',
  'n_slices',
  'n_slices_used',
  'slices_rule',
  'n_slices_reviewed',
  'n_slices_flagged',
  'n_fg_cells',
  'n_bg_cells',
  ...STACK_PARAMS.flatMap((p) => [
    `${p}_fg_median`,
    `${p}_bg_median`,
    `${p}_delta_median`,
    `${p}_delta_min`,
    `${p}_delta_max`,
  ]),
  'app_version',
] as const;

/**
 * stacks.csv: one row per stack (spheroid / stage position), ready for a condition comparison in
 * Prism or R with n = stacks. Values are medians over contributing slices (see module comment).
 */
export function buildStacksCsv(rows: readonly StackSummaryRow[], reviewedOnly: boolean): string {
  const lines: string[] = [STACKS_HEADERS.join(',')];
  const rule = reviewedOnly ? 'reviewed_fg_and_bg' : 'fg_and_bg';
  for (const r of rows) {
    lines.push(
      [
        csvQuote(r.label),
        csvQuote(r.condition),
        r.day,
        csvQuote(r.position),
        csvNumber(r.zMin),
        csvNumber(r.zMax),
        String(r.nSlices),
        String(r.nSlicesUsed),
        rule,
        String(r.nSlicesReviewed),
        String(r.nSlicesFlagged),
        String(r.nFgCells),
        String(r.nBgCells),
        ...STACK_PARAMS.flatMap((p) => {
          const s = r.params[p];
          return [
            csvDerived(s.fgMedian),
            csvDerived(s.bgMedian),
            csvDerived(s.deltaMedian),
            csvDerived(s.deltaMin),
            csvDerived(s.deltaMax),
          ];
        }),
        APP_VERSION,
      ].join(','),
    );
  }
  return lines.join('\r\n') + '\r\n';
}

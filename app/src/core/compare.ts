/**
 * Comparing experimental conditions with the right unit of analysis.
 *
 * The values compared are one number per stack (spheroid), or one per experiment day when the
 * stacks of a day are first collapsed to their median, never individual map cells. Each condition
 * is compared with a reference condition by Welch's t-test (with a 95% CI of the difference) and
 * a Mann-Whitney U test (exact when there are no ties). With several comparisons the p-values are
 * Holm-adjusted.
 */
import type { StackSummaryRow } from './stackSummary';
import { computeTwoSampleTTest, studentTTwoTailedPValue } from './statistics';
import type { ParameterKey } from './types';

export type CompareMetric = 'delta' | 'fg' | 'bg';
export type CompareUnit = 'stack' | 'day';

/** One analysis unit (a big dot): its value and the values one level below (small dots). */
export interface CompareUnitPoint {
  key: string;
  label: string;
  condition: string;
  /** Experiment day (YYYY-MM-DD), '' when unknown. */
  day: string;
  value: number;
  children: number[];
}

export interface ConditionGroup {
  condition: string;
  points: CompareUnitPoint[];
  n: number;
  median: number;
  mean: number;
  sd: number;
}

export interface WelchResult {
  /** mean(condition) − mean(reference). */
  diff: number;
  ciLow: number;
  ciHigh: number;
  t: number;
  df: number;
  p: number;
}

export interface MannWhitneyResult {
  u: number;
  p: number;
  exact: boolean;
}

export interface ComparisonResult {
  condition: string;
  reference: string;
  welch: WelchResult | null;
  mannWhitney: MannWhitneyResult | null;
  /** Holm-adjusted p-values (equal to the raw ones for a single comparison). */
  pWelchAdj: number;
  pMannWhitneyAdj: number;
  /** Smallest two-sided p a Mann-Whitney test can reach with these group sizes. */
  minMannWhitneyP: number;
}

function metricValue(row: StackSummaryRow, param: ParameterKey, metric: CompareMetric) {
  const s = row.params[param];
  return metric === 'delta' ? s.deltaMedian : metric === 'fg' ? s.fgMedian : s.bgMedian;
}

function metricSliceValues(row: StackSummaryRow, param: ParameterKey, metric: CompareMetric) {
  const s = row.params[param];
  return metric === 'delta' ? s.sliceDelta : metric === 'fg' ? s.sliceFg : s.sliceBg;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const s = Float64Array.from(values).sort();
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function meanSd(values: readonly number[]): { mean: number; sd: number } {
  const n = values.length;
  if (n === 0) return { mean: Number.NaN, sd: Number.NaN };
  let sum = 0;
  for (const v of values) sum += v;
  const mean = sum / n;
  if (n < 2) return { mean, sd: Number.NaN };
  let sq = 0;
  for (const v of values) sq += (v - mean) * (v - mean);
  return { mean, sd: Math.sqrt(sq / (n - 1)) };
}

/**
 * Builds the analysis units. Stacks without a condition label or without a finite value are left
 * out. In 'day' mode each (condition, day) pair becomes one unit whose value is the median of its
 * stacks; stacks with an unknown day each stay their own unit.
 */
export function buildCompareUnits(
  rows: readonly StackSummaryRow[],
  param: ParameterKey,
  metric: CompareMetric,
  unit: CompareUnit,
): CompareUnitPoint[] {
  const stacks: CompareUnitPoint[] = [];
  for (const r of rows) {
    const condition = r.condition.trim();
    const value = metricValue(r, param, metric);
    if (condition === '' || !Number.isFinite(value)) continue;
    stacks.push({
      key: r.key,
      label: r.label,
      condition,
      day: r.day,
      value,
      children: metricSliceValues(r, param, metric).filter((v) => Number.isFinite(v)),
    });
  }
  if (unit === 'stack') return stacks;

  const byDay = new Map<string, CompareUnitPoint[]>();
  const out: CompareUnitPoint[] = [];
  for (const s of stacks) {
    if (!s.day) {
      out.push(s);
      continue;
    }
    const k = `${s.condition}\u0000${s.day}`;
    const list = byDay.get(k);
    if (list) list.push(s);
    else byDay.set(k, [s]);
  }
  for (const list of byDay.values()) {
    const first = list[0]!;
    out.push({
      key: `day:${first.condition}:${first.day}`,
      label: `${first.day} (${list.length} stack${list.length === 1 ? '' : 's'})`,
      condition: first.condition,
      day: first.day,
      value: median(list.map((s) => s.value)),
      children: list.map((s) => s.value),
    });
  }
  return out;
}

/** Groups units by condition, in order of first appearance. */
export function groupByCondition(points: readonly CompareUnitPoint[]): ConditionGroup[] {
  const map = new Map<string, CompareUnitPoint[]>();
  for (const p of points) {
    const list = map.get(p.condition);
    if (list) list.push(p);
    else map.set(p.condition, [p]);
  }
  return [...map.entries()].map(([condition, pts]) => {
    const values = pts.map((p) => p.value);
    const { mean, sd } = meanSd(values);
    return { condition, points: pts, n: pts.length, median: median(values), mean, sd };
  });
}

/** Two-sided Student t quantile: the t with P(|T| > t) = alpha (bisection on the exact p). */
export function tCriticalTwoSided(df: number, alpha = 0.05): number {
  if (!Number.isFinite(df) || df <= 0) return Number.NaN;
  let lo = 0;
  let hi = 1;
  while (studentTTwoTailedPValue(hi, df) > alpha && hi < 1e6) hi *= 2;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (studentTTwoTailedPValue(mid, df) > alpha) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Welch's t-test of a against b, with the 95% CI of mean(a) − mean(b). Needs n >= 2 in both. */
export function welchTest(a: readonly number[], b: readonly number[]): WelchResult | null {
  const sa = meanSd(a);
  const sb = meanSd(b);
  const res = computeTwoSampleTTest(
    { n: a.length, nExcluded: 0, mean: sa.mean, sd: sa.sd },
    { n: b.length, nExcluded: 0, mean: sb.mean, sd: sb.sd },
    'welch',
  );
  if (!res) return null;
  if (res.se === 0) {
    // Both groups constant: the CI collapses to the observed difference
    return { diff: res.diffMean, ciLow: res.diffMean, ciHigh: res.diffMean, t: res.t, df: res.df, p: res.pValue };
  }
  const tc = tCriticalTwoSided(res.df);
  return {
    diff: res.diffMean,
    ciLow: res.diffMean - tc * res.se,
    ciHigh: res.diffMean + tc * res.se,
    t: res.t,
    df: res.df,
    p: res.pValue,
  };
}

function normalTwoSidedP(z: number): number {
  // erfc via Abramowitz-Stegun 7.1.26 (|error| < 1.5e-7), enough for a displayed p-value
  const x = Math.abs(z) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * x);
  const poly =
    t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return Math.min(1, poly * Math.exp(-x * x));
}

/** Number of ways to obtain each U value for group sizes m, n (no ties). */
function exactUCounts(m: number, n: number): Float64Array {
  // f[i][j] over j for fixed i, built row by row: f(i, j, u) = f(i-1, j, u-j) + f(i, j-1, u)
  let prev: Float64Array[] = []; // prev[j] = counts for (i-1, j)
  for (let j = 0; j <= n; j++) prev.push(Float64Array.of(1));
  for (let i = 1; i <= m; i++) {
    const cur: Float64Array[] = [Float64Array.of(1)];
    for (let j = 1; j <= n; j++) {
      const out = new Float64Array(i * j + 1);
      const left = cur[j - 1]!; // (i, j-1)
      for (let u = 0; u < left.length; u++) out[u] = out[u]! + left[u]!;
      const up = prev[j]!; // (i-1, j), shifted by j
      for (let u = 0; u < up.length; u++) out[u + j] = out[u + j]! + up[u]!;
      cur.push(out);
    }
    prev = cur;
  }
  return prev[n]!;
}

/** Mann-Whitney U test (two-sided). Exact without ties for m·n <= 2500, else normal approx. */
export function mannWhitneyTest(a: readonly number[], b: readonly number[]): MannWhitneyResult | null {
  const m = a.length;
  const n = b.length;
  if (m === 0 || n === 0) return null;
  const all = [...a.map((v) => ({ v, g: 0 })), ...b.map((v) => ({ v, g: 1 }))].sort(
    (x, y) => x.v - y.v,
  );
  // Mid-ranks, tie groups
  const ranks = new Float64Array(all.length);
  let tieTerm = 0;
  let hasTies = false;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j + 1 < all.length && all[j + 1]!.v === all[i]!.v) j++;
    const r = (i + j) / 2 + 1;
    for (let k = i; k <= j; k++) ranks[k] = r;
    const t = j - i + 1;
    if (t > 1) {
      hasTies = true;
      tieTerm += t * t * t - t;
    }
    i = j + 1;
  }
  let rankSumA = 0;
  for (let k = 0; k < all.length; k++) if (all[k]!.g === 0) rankSumA += ranks[k]!;
  const u = rankSumA - (m * (m + 1)) / 2;

  if (!hasTies && m * n <= 2500) {
    const counts = exactUCounts(m, n);
    let total = 0;
    for (let k = 0; k < counts.length; k++) total += counts[k]!;
    const uLow = Math.min(u, m * n - u);
    let tail = 0;
    for (let k = 0; k <= uLow; k++) tail += counts[k]!;
    return { u, p: Math.min(1, (2 * tail) / total), exact: true };
  }
  const N = m + n;
  const mu = (m * n) / 2;
  const variance = ((m * n) / 12) * (N + 1 - tieTerm / (N * (N - 1)));
  if (variance <= 0) return { u, p: 1, exact: false };
  const z = (Math.abs(u - mu) - 0.5) / Math.sqrt(variance);
  return { u, p: z <= 0 ? 1 : normalTwoSidedP(z), exact: false };
}

/** Smallest two-sided p-value a Mann-Whitney test can give for group sizes m and n: 2 / C(m+n, m). */
export function minMannWhitneyP(m: number, n: number): number {
  if (m <= 0 || n <= 0) return 1;
  let c = 1;
  for (let k = 1; k <= Math.min(m, n); k++) c = (c * (m + n - Math.min(m, n) + k)) / k;
  return Math.min(1, 2 / c);
}

/** Holm-Bonferroni step-down adjustment (NaN entries are passed through). */
export function holmAdjust(ps: readonly number[]): number[] {
  const idx = ps.map((p, i) => ({ p, i })).filter((x) => Number.isFinite(x.p));
  idx.sort((x, y) => x.p - y.p);
  const out = ps.map(() => Number.NaN);
  const k = idx.length;
  let running = 0;
  idx.forEach((x, rank) => {
    running = Math.max(running, Math.min(1, (k - rank) * x.p));
    out[x.i] = running;
  });
  return out;
}

/** Compares every other condition with `reference`. */
export function compareToReference(
  groups: readonly ConditionGroup[],
  reference: string,
): ComparisonResult[] {
  const ref = groups.find((g) => g.condition === reference);
  if (!ref) return [];
  const refValues = ref.points.map((p) => p.value);
  const raw = groups
    .filter((g) => g.condition !== reference)
    .map((g) => {
      const values = g.points.map((p) => p.value);
      return {
        condition: g.condition,
        reference,
        welch: welchTest(values, refValues),
        // A rank test on a single unit per group says nothing; report it like Welch (needs n >= 2)
        mannWhitney:
          values.length >= 2 && refValues.length >= 2 ? mannWhitneyTest(values, refValues) : null,
        minMannWhitneyP: minMannWhitneyP(values.length, refValues.length),
      };
    });
  const welchAdj = holmAdjust(raw.map((r) => r.welch?.p ?? Number.NaN));
  const mwAdj = holmAdjust(raw.map((r) => r.mannWhitney?.p ?? Number.NaN));
  return raw.map((r, i) => ({ ...r, pWelchAdj: welchAdj[i]!, pMannWhitneyAdj: mwAdj[i]! }));
}

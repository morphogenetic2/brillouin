import { describe, expect, it } from 'vitest';
import {
  buildCompareUnits,
  compareToReference,
  groupByCondition,
  holmAdjust,
  mannWhitneyTest,
  minMannWhitneyP,
  tCriticalTwoSided,
  welchTest,
} from '../src/core/compare';
import type { StackParamSummary, StackSummaryRow } from '../src/core/stackSummary';

const param = (delta: number, sliceDelta: number[] = [delta]): StackParamSummary => ({
  fgMedian: 6.3 + delta,
  bgMedian: 6.3,
  deltaMedian: delta,
  deltaMin: Math.min(...sliceDelta),
  deltaMax: Math.max(...sliceDelta),
  sliceFg: sliceDelta.map((d) => 6.3 + d),
  sliceBg: sliceDelta.map(() => 6.3),
  sliceDelta,
});

const row = (key: string, condition: string, delta: number, day = '2025-12-17'): StackSummaryRow => ({
  key,
  label: key,
  position: '',
  condition,
  day,
  zMin: null,
  zMax: null,
  nSlices: 1,
  nSlicesUsed: Number.isFinite(delta) ? 1 : 0,
  nSlicesReviewed: 0,
  nSlicesFlagged: 0,
  nFgCells: 10,
  nBgCells: 10,
  params: { shift: param(delta), fwhm: param(0), amplitude: param(0) },
});

describe('condition comparison statistics', () => {
  it('Welch t-test matches a reference calculation', () => {
    // mean 3 vs 6; SE = sqrt(2.5/5 + 10/5); df = 6.25 / (0.0625 + 1)
    const r = welchTest([1, 2, 3, 4, 5], [2, 4, 6, 8, 10])!;
    expect(r.diff).toBe(-3);
    expect(r.t).toBeCloseTo(-3 / Math.sqrt(2.5), 10);
    expect(r.df).toBeCloseTo(6.25 / 1.0625, 10);
    expect(r.p).toBeGreaterThan(0.1);
    expect(r.p).toBeLessThan(0.115);
    expect(r.ciLow).toBeLessThan(0);
    expect(r.ciHigh).toBeGreaterThan(0); // CI crosses zero when p > 0.05
    expect(welchTest([1], [2, 3])).toBeNull();
  });

  it('t critical values match tables', () => {
    expect(tCriticalTwoSided(10)).toBeCloseTo(2.228, 3);
    expect(tCriticalTwoSided(2)).toBeCloseTo(4.303, 3);
    expect(tCriticalTwoSided(1000)).toBeCloseTo(1.962, 3);
  });

  it('exact Mann-Whitney p-values', () => {
    // Complete separation: p = 2 / C(m+n, m)
    expect(mannWhitneyTest([1, 2, 3], [4, 5, 6])).toEqual({ u: 0, p: 0.1, exact: true });
    expect(mannWhitneyTest([5, 6, 7, 8], [1, 2, 3, 4])!.p).toBeCloseTo(2 / 70, 12);
    // U counts pairs with a > b; one swap from separation: P(U <= 1) = 2/20
    const r = mannWhitneyTest([1, 2, 5], [3, 4, 6])!;
    expect(r.u).toBe(2);
    expect(r.p).toBeCloseTo((2 * 4) / 20, 12); // P(U <= 2) = (1 + 1 + 2) / 20
    expect(minMannWhitneyP(3, 3)).toBeCloseTo(0.1, 12);
    expect(minMannWhitneyP(4, 4)).toBeCloseTo(2 / 70, 12);
  });

  it('falls back to the normal approximation with ties', () => {
    const r = mannWhitneyTest([1, 2, 2, 3, 4, 5], [2, 3, 5, 6, 7, 8])!;
    expect(r.exact).toBe(false);
    expect(r.p).toBeGreaterThan(0);
    expect(r.p).toBeLessThanOrEqual(1);
  });

  it('Holm adjustment is step-down and monotone', () => {
    const adj = holmAdjust([0.01, 0.04, 0.03]);
    expect(adj[0]).toBeCloseTo(0.03, 12);
    expect(adj[1]).toBeCloseTo(0.06, 12);
    expect(adj[2]).toBeCloseTo(0.06, 12);
    expect(holmAdjust([0.2])).toEqual([0.2]);
  });
});

describe('analysis units', () => {
  const rows = [
    row('a1', 'control', 0.1, '2025-12-17'),
    row('a2', 'control', 0.3, '2025-12-17'),
    row('a3', 'control', 0.2, '2025-12-18'),
    row('b1', 'drug', 0.5, '2025-12-17'),
    row('b2', 'drug', 0.7, '2025-12-18'),
    row('x', '', 0.9), // no condition: left out
    row('y', 'drug', Number.NaN), // no data: left out
  ];

  it('uses one unit per labelled stack with data', () => {
    const units = buildCompareUnits(rows, 'shift', 'delta', 'stack');
    expect(units.map((u) => u.key)).toEqual(['a1', 'a2', 'a3', 'b1', 'b2']);
    const groups = groupByCondition(units);
    expect(groups.map((g) => [g.condition, g.n])).toEqual([
      ['control', 3],
      ['drug', 2],
    ]);
    expect(groups[0]!.median).toBeCloseTo(0.2, 12);
  });

  it('collapses stacks to day medians in day mode', () => {
    const units = buildCompareUnits(rows, 'shift', 'delta', 'day');
    const control = units.filter((u) => u.condition === 'control');
    expect(control).toHaveLength(2);
    const day17 = control.find((u) => u.day === '2025-12-17')!;
    expect(day17.value).toBeCloseTo(0.2, 12);
    expect(day17.children).toEqual([0.1, 0.3]);
  });

  it('compares each condition with the reference', () => {
    const groups = groupByCondition(buildCompareUnits(rows, 'shift', 'delta', 'stack'));
    const [res] = compareToReference(groups, 'control');
    expect(res!.condition).toBe('drug');
    expect(res!.welch!.diff).toBeCloseTo(0.6 - 0.2, 12);
    expect(res!.mannWhitney!.p).toBeCloseTo(0.2, 12); // 2 / C(5, 2)
    expect(res!.minMannWhitneyP).toBeCloseTo(0.2, 12);
    expect(res!.pWelchAdj).toBe(res!.welch!.p);
  });
});

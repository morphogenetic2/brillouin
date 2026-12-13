import { describe, expect, it } from 'vitest';
import { buildResultsCsv } from '../src/core/exports';
import { parseSession, serializeSession } from '../src/core/session';
import {
  buildStacksCsv,
  medianOf,
  summarizeStack,
  type StackSummarySliceInput,
} from '../src/core/stackSummary';
import { computeSliceStatsAndBoxPlots, probabilityOfSuperiority } from '../src/core/statistics';
import { DEFAULT_SLICE_SETTINGS, RegionCode } from '../src/core/types';

/** A slice with `fg` and `bg` cell values for Shift (FWHM / amplitude constant). */
function makeSlice(
  id: string,
  fg: number[],
  bg: number[],
  extra: Partial<StackSummarySliceInput> = {},
): StackSummarySliceInput {
  const n = fg.length + bg.length;
  const shift = new Float64Array([...fg, ...bg]);
  const regions = new Uint8Array(n);
  regions.fill(RegionCode.Foreground, 0, fg.length);
  regions.fill(RegionCode.Background, fg.length);
  const { stats, boxPlots } = computeSliceStatsAndBoxPlots(
    { shift, fwhm: new Float64Array(n).fill(0.5), amplitude: new Float64Array(n).fill(100) },
    regions,
  );
  return { id, zAbs: null, reviewed: false, flagged: false, stats, boxPlots, ...extra };
}

describe('probability of superiority', () => {
  it('is 1 / 0 for separated groups, 0.5 for identical ones, and counts ties half', () => {
    expect(probabilityOfSuperiority([5, 6, 7], [1, 2])).toBe(1);
    expect(probabilityOfSuperiority([1, 2], [5, 6, 7])).toBe(0);
    expect(probabilityOfSuperiority([1, 2, 3], [1, 2, 3])).toBeCloseTo(0.5, 12);
    // a = [2], b = [1, 2, 3]: one win, one tie, one loss
    expect(probabilityOfSuperiority([2], [1, 2, 3])).toBeCloseTo(0.5, 12);
    expect(Number.isNaN(probabilityOfSuperiority([], [1]))).toBe(true);
  });

  it('matches a brute-force pair count', () => {
    const a = [3, 1, 4, 1, 5, 9, 2, 6];
    const b = [2, 7, 1, 8, 2, 8, 1];
    let wins = 0;
    for (const x of a) for (const y of b) wins += x > y ? 1 : x === y ? 0.5 : 0;
    expect(probabilityOfSuperiority(a, b)).toBeCloseTo(wins / (a.length * b.length), 12);
  });

  it('is part of the slice statistics', () => {
    const s = makeSlice('a', [6.4, 6.5], [6.1, 6.2, 6.3]);
    expect(s.stats!.superiority!.shift).toBe(1);
    expect(s.stats!.superiority!.fwhm).toBeCloseTo(0.5, 12);
  });
});

describe('per-stack summary', () => {
  it('takes the median over slices of each slice FG − BG median', () => {
    const slices = [
      makeSlice('z1', [6.40, 6.42, 6.44], [6.10, 6.12]), // fg 6.42, bg 6.11, Δ 0.31
      makeSlice('z2', [6.50], [6.10]), // Δ 0.40
      makeSlice('z3', [6.30, 6.32], [6.12, 6.14]), // fg 6.31, bg 6.13, Δ 0.18
      makeSlice('z4', [], [6.1, 6.1]), // not segmented: no FG -> not used
    ];
    const row = summarizeStack({
      key: 'stack:z1',
      label: 'Stack 1',
      position: 'X 0, Y 0 µm',
      condition: 'control',
      zMin: 0,
      zMax: 30,
      slices,
    });
    expect(row.nSlices).toBe(4);
    expect(row.nSlicesUsed).toBe(3);
    expect(row.params.shift.deltaMedian).toBeCloseTo(0.31, 10);
    expect(row.params.shift.deltaMin).toBeCloseTo(0.18, 10);
    expect(row.params.shift.deltaMax).toBeCloseTo(0.4, 10);
    expect(row.params.shift.fgMedian).toBeCloseTo(6.42, 10);
    expect(row.params.shift.bgMedian).toBeCloseTo(6.11, 10);
    expect(row.nFgCells).toBe(6);
    expect(row.nBgCells).toBe(5);
  });

  it('can restrict to reviewed slices', () => {
    const slices = [
      makeSlice('z1', [6.4], [6.1], { reviewed: true }),
      makeSlice('z2', [7.0], [6.1]),
    ];
    const input = { key: 'k', label: 'S', position: '', condition: '', zMin: null, zMax: null, slices };
    expect(summarizeStack(input, true).params.shift.deltaMedian).toBeCloseTo(0.3, 10);
    expect(summarizeStack(input, false).params.shift.deltaMedian).toBeCloseTo(0.6, 10);
    expect(summarizeStack(input, true).nSlicesReviewed).toBe(1);
  });

  it('medianOf ignores non-finite values', () => {
    expect(medianOf([3, Number.NaN, 1, 2])).toBe(2);
    expect(medianOf([4, 1, 3, 2])).toBe(2.5);
    expect(Number.isNaN(medianOf([]))).toBe(true);
  });

  it('writes stacks.csv with one quoted row per stack', () => {
    const row = summarizeStack({
      key: 'k',
      label: 'Stack 1',
      position: 'X 1.0, Y 2.0 µm; 21×21 @ 2.0 µm',
      condition: 'drug, 10 µM',
      zMin: 1,
      zMax: 2,
      slices: [makeSlice('z1', [6.4], [6.1])],
    });
    const csv = buildStacksCsv([row], false);
    const [header, line] = csv.trimEnd().split('\r\n');
    const cols = header!.split(',');
    expect(cols).toContain('shift_delta_median');
    expect(line).toContain('"drug, 10 µM"');
    expect(line).toContain(',fg_and_bg,');
  });
});

describe('results.csv medians and session condition labels', () => {
  it('appends median, q1, q3 and edge gap columns', () => {
    const s = makeSlice('a', [6.4, 6.5, 6.6], [6.1]);
    const csv = buildResultsCsv([
      {
        acquisition: 'a',
        zAbs: null,
        stats: s.stats,
        boxPlots: s.boxPlots,
        settings: { ...DEFAULT_SLICE_SETTINGS, edgeGapCells: 2 },
        threshold: null,
        imageScalePxPerMm: null,
        flags: [],
        reviewed: false,
      },
    ]);
    const lines = csv.trimEnd().split('\r\n');
    const header = lines[0]!.split(',');
    const fgShift = lines[1]!.split(',');
    expect(header.slice(-4)).toEqual(['median', 'q1', 'q3', 'edge_gap_cells']);
    expect(Number(fgShift[header.indexOf('median')])).toBeCloseTo(6.5, 10);
    expect(fgShift[header.indexOf('edge_gap_cells')]).toBe('2');
  });

  it('round-trips stack conditions and drops blank labels', () => {
    const json = serializeSession(
      {},
      { stackConditions: { 'stack:a': 'control', 'stack:b': '  ' } },
    );
    expect(JSON.parse(json).stackConditions).toEqual({ 'stack:a': 'control' });
    expect(parseSession(json).stackConditions).toEqual({ 'stack:a': 'control' });
    expect(parseSession(JSON.stringify({ version: 1, slices: {} })).stackConditions).toBeUndefined();
    expect(() =>
      parseSession(JSON.stringify({ version: 1, slices: {}, stackConditions: { a: 3 } })),
    ).toThrow(/stackConditions/);
  });
});

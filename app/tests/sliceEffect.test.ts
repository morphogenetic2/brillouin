import { describe, expect, it } from 'vitest';
import { buildResultsCsv } from '../src/core/exports';
import { computeSliceStatsAndBoxPlots, probabilityOfSuperiority } from '../src/core/statistics';
import { DEFAULT_SLICE_SETTINGS, RegionCode } from '../src/core/types';

/** Slice statistics for `fg` and `bg` Shift values (FWHM / amplitude constant). */
function sliceStats(fg: number[], bg: number[]) {
  const n = fg.length + bg.length;
  const regions = new Uint8Array(n);
  regions.fill(RegionCode.Foreground, 0, fg.length);
  regions.fill(RegionCode.Background, fg.length);
  return computeSliceStatsAndBoxPlots(
    {
      shift: new Float64Array([...fg, ...bg]),
      fwhm: new Float64Array(n).fill(0.5),
      amplitude: new Float64Array(n).fill(100),
    },
    regions,
  );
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
    const { stats } = sliceStats([6.4, 6.5], [6.1, 6.2, 6.3]);
    expect(stats.superiority!.shift).toBe(1);
    expect(stats.superiority!.fwhm).toBeCloseTo(0.5, 12);
  });
});

describe('results.csv medians', () => {
  it('appends median, q1, q3 and edge gap columns', () => {
    const { stats, boxPlots } = sliceStats([6.4, 6.5, 6.6], [6.1]);
    const csv = buildResultsCsv([
      {
        acquisition: 'a',
        zAbs: null,
        stats,
        boxPlots,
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
});

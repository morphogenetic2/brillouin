import { describe, expect, it } from 'vitest';
import { buildBatchPlan } from '../src/core/batch';
import { buildCellsCsv, buildResultsCsv } from '../src/core/exports';
import { buildGridGeometry } from '../src/core/geometry';
import { getLastThresholdSource } from '../src/core/maskOps';
import { parseFolderTimestamp } from '../src/core/parsers';
import { parseSession, serializeSession } from '../src/core/session';
import {
  formatStackGrid,
  formatStackPosition,
  formatStackZRange,
  groupSlicesIntoStacks,
  stackDisplayOrder,
  type StackSliceInput,
} from '../src/core/stacks';
import { DEFAULT_SLICE_SETTINGS } from '../src/core/types';

/**
 * Stage metadata of the real acquisitions in testdata/brillouin_test_data:
 * (folder, X, Y, Z µm, step mm, nx[, ny]). nx/ny are the unique X/Y counts the parser reports, so
 * interrupted scans show up with a smaller grid (e.g. 35 x 1).
 */
type FixtureRow = readonly [string, number, number, number, number, number, number?];
function fixture(rows: readonly FixtureRow[]) {
  return rows.map(([id, x, y, z, stepMm, n, ny]): StackSliceInput => {
    const ts = parseFolderTimestamp(id);
    return {
      id,
      timestampMs: ts.timestampMs,
      suffix: ts.suffix,
      xAbs: x,
      yAbs: y,
      zAbs: z,
      stepMm,
      nx: n,
      ny: ny ?? n,
    };
  });
}

const SPHEROIDS = fixture([
  ['17-12-2025_08-09-34', -6861.0, 5081.0, 3074.92, 0.2, 21],
  ['17-12-2025_08-19-58', -6861.0, 5081.1, 3356.47, 0.2, 21],
  ['17-12-2025_08-27-02', -10583.2, 4444.9, 3001.37, 0.2, 21],
  ['17-12-2025_08-32-12', -10583.1, 4445.0, 3001.37, 0.1, 41, 22], // interrupted
  ['17-12-2025_08-43-57', -10346.5, 3896.7, 3001.37, 0.05, 11],
  ['17-12-2025_08-46-14', -10833.5, 3896.8, 3001.37, 0.05, 11],
  ['17-12-2025_08-48-40', -10833.5, 4864.2, 3001.37, 0.05, 11],
  ['17-12-2025_08-58-32', -1458.8, 4762.8, 3075.27, 0.005, 25],
  ['17-12-2025_09-05-11', -1458.8, 4762.8, 3065.27, 0.005, 25],
  ['17-12-2025_09-11-51', -1458.8, 4762.8, 3055.27, 0.005, 25],
  ['17-12-2025_09-33-37', -1458.8, 4762.8, 3075.27, 0.003, 41],
  ['17-12-2025_09-51-23', -1458.8, 4762.8, 3065.27, 0.003, 35, 1], // interrupted after 35 pts
  ['17-12-2025_09-58-17', -1342.4, 4997.5, 3604.59, 0.005, 25],
  ['17-12-2025_10-04-56', -1342.4, 4997.5, 3614.59, 0.005, 25],
  ['17-12-2025_10-11-35', -1342.4, 4997.5, 3624.59, 0.005, 25],
  ['17-12-2025_10-18-15', -1342.4, 4997.5, 3634.59, 0.005, 25],
  ['17-12-2025_10-33-04', -464.8, -3949.1, 3355.22, 0.005, 61],
  ['17-12-2025_11-12-51', -464.8, -3949.1, 3345.22, 0.005, 61],
  ['17-12-2025_11-52-54', -464.8, -3949.1, 3335.22, 0.005, 61],
  ['17-12-2025_13-01-34', 1058.8, -3169.6, 3375.55, 0.005, 61],
  ['17-12-2025_13-41-24', 1058.8, -3169.6, 3385.55, 0.005, 61],
  ['17-12-2025_14-21-21', 1058.8, -3169.6, 3395.55, 0.005, 61],
  ['17-12-2025_15-35-24', 648.0, -3015.6, 3514.89, 0.005, 21],
  ['17-12-2025_15-40-10', 648.0, -3015.6, 3650.01, 0.005, 21],
  ['17-12-2025_15-44-59', 648.0, -3015.6, 3660.01, 0.005, 21],
  ['17-12-2025_15-49-48', 648.0, -3015.6, 3670.01, 0.005, 21],
  ['17-12-2025_16-42-14', -10181.5, -4024.6, 2772.14, 0.008, 38],
  ['17-12-2025_17-03-15', -7319.1, -8910.3, 2899.38, 0.005, 41],
]);

const GRADIENT = fixture([
  ['12-11-2025_08-21-15', -6574.2, 3478.1, 3301.95, 0.2, 21],
  ['12-11-2025_08-27-22', -6574.1, 3477.6, 3301.95, 0.02, 201],
  ['12-11-2025_15-45-07', -4457.2, -5.3, 3637.68, 0.1, 51],
  ['12-11-2025_16-05-41', -4457.2, -5.1, 3637.68, 0.02, 101],
  ['12-11-2025_18-02-08', -4457.2, -4.6, 3637.68, 0.05, 61],
]);

const TRUE_ZSTACK = fixture([
  ['30-10-2025_15-13-37', -5171.4, 812.6, 2997.21, 0.006, 27],
  ['30-10-2025_15-21-25', -5171.4, 812.6, 2977.21, 0.006, 27],
  ['30-10-2025_15-29-43', -5171.4, 812.6, 2957.21, 0.006, 27],
  ['30-10-2025_15-37-33', -5171.4, 812.6, 2937.21, 0.006, 27],
  ['30-10-2025_15-45-25', -5171.4, 812.6, 2917.21, 0.006, 27, 15], // interrupted
]);

describe('stack grouping (position mode)', () => {
  it('splits the spheroid session into per-position z-stacks and single scans', () => {
    const stacks = groupSlicesIntoStacks(SPHEROIDS, 'position');
    const multi = stacks.filter((s) => s.index > 0).map((s) => s.sliceIds);
    const singles = stacks.filter((s) => s.index === 0).flatMap((s) => s.sliceIds);

    expect(multi).toEqual([
      ['17-12-2025_08-09-34', '17-12-2025_08-19-58'],
      // same position, 5 µm step; sorted by ascending Z (reverse of acquisition order)
      ['17-12-2025_09-11-51', '17-12-2025_09-05-11', '17-12-2025_08-58-32'],
      // same position re-scanned at a finer 3 µm step: a separate stack
      ['17-12-2025_09-51-23', '17-12-2025_09-33-37'],
      ['17-12-2025_09-58-17', '17-12-2025_10-04-56', '17-12-2025_10-11-35', '17-12-2025_10-18-15'],
      ['17-12-2025_11-52-54', '17-12-2025_11-12-51', '17-12-2025_10-33-04'],
      ['17-12-2025_13-01-34', '17-12-2025_13-41-24', '17-12-2025_14-21-21'],
      ['17-12-2025_15-35-24', '17-12-2025_15-40-10', '17-12-2025_15-44-59', '17-12-2025_15-49-48'],
    ]);
    expect(singles).toEqual([
      '17-12-2025_08-27-02',
      '17-12-2025_08-32-12',
      '17-12-2025_08-43-57',
      '17-12-2025_08-46-14',
      '17-12-2025_08-48-40',
      '17-12-2025_16-42-14',
      '17-12-2025_17-03-15',
    ]);
    expect(stackDisplayOrder(stacks)).toHaveLength(SPHEROIDS.length);
  });

  it('keeps re-scans at the same position but a different step apart', () => {
    const stacks = groupSlicesIntoStacks(GRADIENT, 'position');
    expect(stacks.every((s) => s.index === 0)).toBe(true);
    expect(stacks).toHaveLength(5);
  });

  it('groups a real z-stack folder (with an interrupted last slice) into one stack sorted by Z', () => {
    const stacks = groupSlicesIntoStacks(TRUE_ZSTACK, 'position');
    expect(stacks).toHaveLength(1);
    expect(stacks[0]!.label).toBe('Stack 1');
    expect(stacks[0]!.sliceIds).toEqual([
      '30-10-2025_15-45-25',
      '30-10-2025_15-37-33',
      '30-10-2025_15-29-43',
      '30-10-2025_15-21-25',
      '30-10-2025_15-13-37',
    ]);
    expect(formatStackZRange(stacks[0]!)).toBe('Z 2917.2–2997.2');
    expect(formatStackPosition(stacks[0]!)).toBe('X -5171.4, Y 812.6 µm');
    expect(formatStackGrid(stacks[0]!)).toBe('27×27 @ 6.0 µm');
  });

  it('never merges acquisitions without stage coordinates', () => {
    const noCoords = TRUE_ZSTACK.slice(0, 2).map((s) => ({ ...s, xAbs: null, yAbs: null }));
    const stacks = groupSlicesIntoStacks(noCoords, 'position');
    expect(stacks.map((s) => s.index)).toEqual([0, 0]);
  });
});

describe('stack grouping (single mode)', () => {
  it('keeps the whole folder as one stack in acquisition order', () => {
    const stacks = groupSlicesIntoStacks(SPHEROIDS, 'single');
    expect(stacks).toHaveLength(1);
    expect(stacks[0]!.label).toBe('All slices');
    expect(stacks[0]!.sliceIds).toEqual(SPHEROIDS.map((s) => s.id));
  });

  it('returns no stacks for no slices', () => {
    expect(groupSlicesIntoStacks([], 'position')).toEqual([]);
  });
});

describe('review fixes: batch, session, exports', () => {
  it('re-segments slices whose ops came from an earlier batch Otsu, never hand edits', () => {
    const plan = buildBatchPlan(
      [
        { id: 'hand', ops: [{ type: 'invert' }], touched: true, settings: DEFAULT_SLICE_SETTINGS },
        {
          id: 'auto',
          ops: [{ type: 'mapThreshold', param: 'shift', threshold: 6.2, object: 'bright' }],
          touched: false,
          autoSegmented: true,
          settings: DEFAULT_SLICE_SETTINGS,
        },
        { id: 'empty', ops: [], touched: false, settings: DEFAULT_SLICE_SETTINGS },
      ],
      { segmentUntouchedWithOtsu: true, templateSettings: DEFAULT_SLICE_SETTINGS },
    );
    expect(plan.map((p) => p.runOtsu)).toEqual([false, true, true]);
  });

  it('round-trips stackMode and autoSegmented in session v1, rejecting bad values', () => {
    const json = serializeSession(
      {
        a: {
          ops: [{ type: 'invert' }],
          settings: DEFAULT_SLICE_SETTINGS,
          autoSegmented: true,
        },
      },
      { dismissBf: false, stackMode: 'single' },
    );
    const parsed = parseSession(json);
    expect(parsed.version).toBe(1);
    expect(parsed.stackMode).toBe('single');
    expect(parsed.slices.a!.autoSegmented).toBe(true);

    // Older sessions without the new fields still load
    const legacy = parseSession(
      JSON.stringify({ version: 1, slices: { a: { ops: [], settings: DEFAULT_SLICE_SETTINGS } } }),
    );
    expect(legacy.stackMode).toBeUndefined();
    expect(legacy.slices.a!.autoSegmented).toBeUndefined();

    expect(() =>
      parseSession(JSON.stringify({ version: 1, stackMode: 'z', slices: {} })),
    ).toThrow(/stackMode/);
  });

  it('writes only the scanned nx x ny cells to cells.csv for non-square scans', () => {
    // N = 3 square grid holding a 3 (x) by 2 (y) scan: the last row is NaN padding
    const geom = buildGridGeometry({ left: 0, top: 0, right: 9, bottom: 9 }, 3, 3, 2, 20, 20);
    const nan = Number.NaN;
    const csv = buildCellsCsv({
      acquisition: 's',
      geom,
      stepMm: 0.01,
      xValuesMm: [0, 0.01, 0.02],
      yValuesMm: [0, 0.01],
      regions: new Uint8Array([1, 1, 1, 2, 2, 2, 3, 3, 3]),
      shift: new Float64Array([1, 2, 3, 4, 5, 6, nan, nan, nan]),
      fwhm: new Float64Array([1, 2, 3, 4, 5, 6, nan, nan, nan]),
      amplitude: new Float64Array([1, 2, 3, 4, 5, 6, nan, nan, nan]),
    });
    expect(csv.trim().split('\r\n')).toHaveLength(1 + 3 * 2);
  });

  it('labels the threshold source and stack in results.csv', () => {
    expect(getLastThresholdSource([{ type: 'threshold', threshold: 80, object: 'dark' }])).toBe(
      'brightfield',
    );
    expect(
      getLastThresholdSource([
        { type: 'threshold', threshold: 80, object: 'dark' },
        { type: 'mapThreshold', param: 'fwhm', threshold: 0.9, object: 'bright' },
        { type: 'invert' },
      ]),
    ).toBe('fwhm');
    expect(getLastThresholdSource([{ type: 'invert' }])).toBeNull();

    const csv = buildResultsCsv([
      {
        acquisition: 'a',
        zAbs: 1,
        stats: null,
        settings: DEFAULT_SLICE_SETTINGS,
        threshold: 6.2,
        thresholdSource: 'shift',
        stack: 'Stack 2 (X 1.0, Y 2.0 µm; 25×25 @ 5 µm)',
        imageScalePxPerMm: null,
        flags: [],
        reviewed: false,
      },
    ]);
    const [header, row] = csv.trim().split('\r\n');
    // Appended after the original 18 columns, which keep their positions
    expect(header!.split(',').slice(18, 20)).toEqual(['threshold_source', 'stack']);
    expect(row).toContain(',shift,"Stack 2 (X 1.0, Y 2.0 µm; 25×25 @ 5 µm)"');
  });
});

import { describe, expect, it } from 'vitest';
import {
  addComparisonEntry,
  buildComparisonSvg,
  regionsToShow,
  collectRegionValues,
  computeComparisonBoxes,
  MAX_COMPARISON_CONDITIONS,
  poolComparisonValues,
  type ComparisonEntry,
} from '../src/core/comparison';
import {
  EMPTY_DISPLAY_NAMES,
  normalizeDisplayName,
  pruneSliceNames,
  readDisplayNames,
  renameSlice,
  renameStack,
  sliceDisplayName,
  sortByLoadOrder,
  stackDisplayName,
} from '../src/core/displayNames';
import { parseSession, serializeSession } from '../src/core/session';
import { DEFAULT_SLICE_SETTINGS, RegionCode, type ParameterKey } from '../src/core/types';

const F = RegionCode.Foreground;
const B = RegionCode.Background;
const U = RegionCode.Unselected;
const N = RegionCode.NoData;

function mapsOf(shift: number[]): Record<ParameterKey, Float64Array> {
  const a = Float64Array.from(shift);
  return { shift: a, fwhm: a.map((v) => v * 2), amplitude: a.map((v) => v * 100) };
}

describe('display names', () => {
  it('falls back to the slice id and stack label', () => {
    expect(sliceDisplayName('30-10-2025_15-13-37', EMPTY_DISPLAY_NAMES)).toBe('30-10-2025_15-13-37');
    expect(stackDisplayName({ key: 'stack:a', label: 'Stack 1' }, EMPTY_DISPLAY_NAMES)).toBe('Stack 1');
  });

  it('normalizes whitespace and caps the length', () => {
    expect(normalizeDisplayName('  Control \t day   1 ')).toBe('Control day 1');
    expect(normalizeDisplayName('x'.repeat(200))).toHaveLength(80);
    expect(normalizeDisplayName('   ')).toBe('');
  });

  it('renames a single slice and clears it with an empty name', () => {
    const named = renameSlice(EMPTY_DISPLAY_NAMES, 's1', 'Spheroid A');
    expect(sliceDisplayName('s1', named)).toBe('Spheroid A');
    expect(EMPTY_DISPLAY_NAMES.slices).toEqual({}); // input not mutated
    const cleared = renameSlice(named, 's1', '  ');
    expect(sliceDisplayName('s1', cleared)).toBe('s1');
  });

  it('numbers stack slices in load order and clears them together', () => {
    const order = sortByLoadOrder([
      { id: 'c', timestampMs: 300, suffix: 0 },
      { id: 'a', timestampMs: 100, suffix: 0 },
      { id: 'b2', timestampMs: 200, suffix: 2 },
      { id: 'b1', timestampMs: 200, suffix: 1 },
    ]);
    expect(order).toEqual(['a', 'b1', 'b2', 'c']);

    const named = renameStack(EMPTY_DISPLAY_NAMES, 'stack:a', order, 'Control');
    expect(stackDisplayName({ key: 'stack:a', label: 'Stack 1' }, named)).toBe('Control');
    expect(order.map((id) => sliceDisplayName(id, named))).toEqual([
      'Control 1',
      'Control 2',
      'Control 3',
      'Control 4',
    ]);

    const cleared = renameStack(named, 'stack:a', order, '');
    expect(cleared.stacks).toEqual({});
    expect(cleared.slices).toEqual({});
  });

  it('prunes names of slices that are no longer loaded', () => {
    const named = renameStack(EMPTY_DISPLAY_NAMES, 'k', ['a', 'b'], 'X');
    const pruned = pruneSliceNames(named, new Set(['a']));
    expect(pruned.slices).toEqual({ a: 'X 1' });
    expect(pruned.stacks).toEqual({ k: 'X' });
    expect(pruneSliceNames(pruned, new Set(['a']))).toBe(pruned);
  });

  it('reads the session field leniently', () => {
    expect(readDisplayNames(null)).toEqual({ slices: {}, stacks: {} });
    expect(readDisplayNames({ slices: { a: 'A', b: 3, c: '  ' }, stacks: 'nope' })).toEqual({
      slices: { a: 'A' },
      stacks: {},
    });
  });
});

describe('session display names', () => {
  const slices = { s1: { ops: [], settings: DEFAULT_SLICE_SETTINGS } };

  it('round-trips display names and keeps version 1', () => {
    const names = { slices: { s1: 'Control 1' }, stacks: { 'stack:s1': 'Control' } };
    const json = serializeSession(slices, { displayNames: names });
    expect(JSON.parse(json).version).toBe(1);
    const parsed = parseSession(json);
    expect(parsed.displayNames).toEqual(names);
    expect(Object.keys(parsed.slices)).toEqual(['s1']);
  });

  it('omits the field when nothing is renamed and loads older sessions', () => {
    const json = serializeSession(slices, { displayNames: EMPTY_DISPLAY_NAMES });
    expect(JSON.parse(json).displayNames).toBeUndefined();
    const legacy = JSON.stringify({ version: 1, baseRegion: 'background', slices });
    expect(parseSession(legacy).displayNames).toBeUndefined();
  });

  it('ignores a malformed display-name field instead of rejecting the session', () => {
    const bad = JSON.stringify({
      version: 1,
      baseRegion: 'background',
      displayNames: { slices: { s1: 42 } },
      slices,
    });
    const parsed = parseSession(bad);
    expect(parsed.displayNames).toBeUndefined();
    expect(parsed.slices.s1).toBeDefined();
  });
});

describe('comparison set', () => {
  const entry = (i: number, kind: 'slice' | 'stack' = 'slice'): ComparisonEntry => ({
    uid: `u${i}`,
    kind,
    sourceKey: `k${i}`,
    sliceIds: [`k${i}`],
  });

  it('caps at four conditions and rejects duplicates', () => {
    let list: ComparisonEntry[] = [];
    for (let i = 0; i < MAX_COMPARISON_CONDITIONS; i++) {
      const r = addComparisonEntry(list, entry(i));
      expect(r.result).toBe('added');
      list = r.entries;
    }
    expect(addComparisonEntry(list, entry(9)).result).toBe('full');
    expect(addComparisonEntry(list.slice(0, 2), { ...entry(1), uid: 'other' }).result).toBe(
      'duplicate',
    );
    // Same key but a different kind is a different dataset
    expect(addComparisonEntry(list.slice(0, 2), { ...entry(1, 'stack'), uid: 'x' }).result).toBe(
      'added',
    );
  });

  it('collects only finite Foreground / Background values', () => {
    const values = Float64Array.from([1, 2, Number.NaN, 4, 5, 6]);
    const regions = Uint8Array.from([F, B, F, U, N, B]);
    expect(collectRegionValues(values, regions)).toEqual({ fg: [1], bg: [2, 6] });
  });

  it('pools stack slices and builds separate FG and BG boxes', () => {
    const s1 = { maps: mapsOf([1, 2, 10]), regions: Uint8Array.from([F, F, B]) };
    const s2 = { maps: mapsOf([3, 20, 30]), regions: Uint8Array.from([F, B, B]) };
    const noRegions = { maps: mapsOf([99]), regions: null };
    const pool = poolComparisonValues([s1, s2, noRegions], 'shift');
    expect(pool.fg).toEqual([1, 2, 3]);
    expect(pool.bg).toEqual([10, 20, 30]);

    const boxes = computeComparisonBoxes(pool);
    expect(boxes.fg.n).toBe(3);
    expect(boxes.fg.median).toBe(2);
    expect(boxes.bg.median).toBe(20);
    expect(Object.keys(boxes).sort()).toEqual(['bg', 'fg']);

    const fwhm = computeComparisonBoxes(poolComparisonValues([s1, s2], 'fwhm'));
    expect(fwhm.fg.median).toBe(4);
  });

  it('keeps empty regions as n = 0 boxes', () => {
    const onlyBg = { maps: mapsOf([5, 6]), regions: Uint8Array.from([B, B]) };
    const boxes = computeComparisonBoxes(poolComparisonValues([onlyBg], 'shift'));
    expect(boxes.fg.n).toBe(0);
    expect(boxes.bg.n).toBe(2);
  });
});

describe('regions shown per condition', () => {
  const boxes = (fg: number[], bg: number[]) => computeComparisonBoxes({ fg, bg });

  it('shows FG and BG when segmented, never a pooled FG + BG box', () => {
    expect(regionsToShow(boxes([1, 2], [3, 4]))).toEqual(['fg', 'bg']);
    expect(regionsToShow(boxes([], [3, 4]))).toEqual(['bg']);
    expect(regionsToShow(boxes([1, 2], []))).toEqual(['fg']);
    expect(regionsToShow(boxes([], []))).toEqual([]);
  });

  it('draws an unsegmented condition as Background only, with a matching legend', () => {
    const svg = buildComparisonSvg({
      conditions: [{ label: 'Unsegmented', boxes: boxes([], [5, 6, 7]) }],
      xTitle: 'Condition',
      yTitle: 'Shift (GHz)',
      regionLabels: { fg: 'Foreground', bg: 'Background' },
      theme: 'light',
    });
    expect(svg.match(/fill-opacity="0.18"/g)?.length).toBe(1);
    expect(svg).toContain('>Background<');
    expect(svg).not.toContain('>Foreground<');
    expect(svg).not.toContain('>FG + BG<');
  });
});

describe('comparison SVG', () => {
  const pool = { fg: [1, 2, 3, 4, 100], bg: [5, 6, 7] };
  const base = {
    conditions: [
      { label: 'Control <A>', boxes: computeComparisonBoxes(pool) },
      { label: 'Drug', boxes: computeComparisonBoxes({ fg: [], bg: [2, 3] }) },
    ],
    xTitle: 'Condition',
    yTitle: 'Shift (GHz)',
    regionLabels: { fg: 'Foreground', bg: 'Background' },
    theme: 'light' as const,
  };

  it('renders every condition with escaped labels and n counts', () => {
    const svg = buildComparisonSvg(base);
    expect(svg.startsWith('<?xml')).toBe(true);
    expect(svg).toContain('Control &lt;A&gt;');
    expect(svg).toContain('>Drug<');
    expect(svg).not.toContain('>n=0<');
    expect(svg).toContain('>n=5<');
    expect(svg).toContain('Arial');
    expect(svg).not.toContain('data-label-key');
    // Control: FG and BG; Drug has no Foreground, so Background only
    expect(svg.match(/fill-opacity="0.18"/g)?.length).toBe(3);
  });

  it('marks editable labels only in interactive mode and follows the theme', () => {
    const svg = buildComparisonSvg({ ...base, interactive: true, theme: 'dark' });
    for (const k of ['xTitle', 'yTitle', 'cond-0', 'cond-1', 'region-fg', 'region-bg']) {
      expect(svg).toContain(`data-label-key="${k}"`);
    }
    expect(svg).toContain('#0b1220');
    expect(buildComparisonSvg(base)).toContain('#ffffff');
  });

  it('draws renamed region labels in the legend', () => {
    const svg = buildComparisonSvg({ ...base, regionLabels: { fg: 'Cells', bg: 'Hydrogel' } });
    expect(svg).toContain('>Cells<');
    expect(svg).toContain('>Hydrogel<');
    expect(svg).not.toContain('>Foreground<');
  });

  it('can hide outliers and counts', () => {
    const svg = buildComparisonSvg({ ...base, showOutliers: false, showN: false });
    expect(svg).not.toContain('<circle');
    expect(svg).not.toContain('>n=');
    expect(buildComparisonSvg(base)).toContain('<circle');
  });

  it('handles an empty comparison set', () => {
    expect(buildComparisonSvg({ ...base, conditions: [] })).toContain('No conditions added yet');
  });
});

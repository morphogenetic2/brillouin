import { describe, expect, it } from 'vitest';
import {
  addComparisonEntry,
  buildComparisonSvg,
  buildReplicates,
  formatComparisonCount,
  groupComparisonEntries,
  removeComparisonMember,
  replicateCounts,
  summarizeReplicates,
  ungroupComparisonEntry,
  type ComparisonMember,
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
  const member = (i: number, kind: 'slice' | 'stack' = 'slice'): ComparisonMember => ({
    kind,
    sourceKey: `k${i}`,
    sliceIds: [`k${i}`],
  });
  const col = (i: number): ComparisonEntry => ({ uid: `u${i}`, members: [member(i)] });

  it('caps at four columns and rejects duplicates', () => {
    let list: ComparisonEntry[] = [];
    for (let i = 0; i < MAX_COMPARISON_CONDITIONS; i++) {
      const r = addComparisonEntry(list, `u${i}`, member(i));
      expect(r.result).toBe('added');
      list = r.entries;
    }
    expect(addComparisonEntry(list, 'x', member(9)).result).toBe('full');
    expect(addComparisonEntry(list.slice(0, 2), 'other', member(1)).result).toBe('duplicate');
    // Same key but a different kind is a different dataset
    expect(addComparisonEntry(list.slice(0, 2), 'x', member(1, 'stack')).result).toBe('added');
  });

  it('groups columns into one, which frees columns and still rejects duplicates', () => {
    const list = [col(0), col(1), col(2), col(3)];
    const grouped = groupComparisonEntries(list, ['u1', 'u3', 'u2'], '  Drug  A ');
    expect(grouped.map((e) => e.uid)).toEqual(['u0', 'u1']);
    expect(grouped[1]!.members.map((m) => m.sourceKey)).toEqual(['k1', 'k3', 'k2']);
    expect(grouped[1]!.labelOverride).toBe('Drug A');
    // A group is one column: room for more, and its members still count as added
    expect(addComparisonEntry(grouped, 'n', member(7)).result).toBe('added');
    expect(addComparisonEntry(grouped, 'n', member(3)).result).toBe('duplicate');
    // Fewer than two existing columns: nothing to group
    expect(groupComparisonEntries(list, ['u1', 'nope'])).toEqual(list);
  });

  it('drags one column onto another (members appended to the target)', () => {
    const g = groupComparisonEntries([col(0), col(1), col(2)], ['u2', 'u0']);
    expect(g.map((e) => e.uid)).toEqual(['u1', 'u2']);
    expect(g[1]!.members.map((m) => m.sourceKey)).toEqual(['k2', 'k0']);
    expect(g[1]!.labelOverride).toBeUndefined();
  });

  it('ungroups in place unless that goes over the column limit', () => {
    let n = 0;
    const uid = () => `new${++n}`;
    const grouped = groupComparisonEntries([col(0), col(1), col(2)], ['u0', 'u1'], 'G');
    const r = ungroupComparisonEntry(grouped, 'u0', uid);
    expect(r.result).toBe('ok');
    expect(r.entries.map((e) => e.members[0]!.sourceKey)).toEqual(['k0', 'k1', 'k2']);
    expect(r.entries.every((e) => e.labelOverride === undefined)).toBe(true);

    const big = groupComparisonEntries([col(0), col(1), col(2), col(3)], ['u0', 'u1', 'u2']);
    const full = ungroupComparisonEntry([...big, col(5), col(6)], 'u0', uid);
    expect(full.result).toBe('full');
    expect(full.entries).toHaveLength(4);
  });

  it('removes members, dropping the group name at one member and the column at none', () => {
    const g = groupComparisonEntries([col(0), col(1)], ['u0', 'u1'], 'G');
    const one = removeComparisonMember(g, 'u0', 0);
    expect(one[0]!.members.map((m) => m.sourceKey)).toEqual(['k1']);
    expect(one[0]!.labelOverride).toBeUndefined();
    expect(removeComparisonMember(one, 'u0', 0)).toEqual([]);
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

describe('replicates (SuperPlots)', () => {
  // Three stacks of two slices; each stack has hundreds of cells
  const slice = (id: string, fgVal: number, nFg: number, bgVal: number, nBg: number) => {
    const vals = [...Array(nFg).fill(fgVal), ...Array(nBg).fill(bgVal)];
    const regs = [...Array(nFg).fill(F), ...Array(nBg).fill(B)];
    return { id, label: id, maps: mapsOf(vals), regions: Uint8Array.from(regs) };
  };
  const members = [
    { label: 'Rep A', slices: [slice('a1', 1, 400, 10, 300), slice('a2', 3, 400, 10, 300)] },
    { label: 'Rep B', slices: [slice('b1', 5, 500, 11, 200)] },
    { label: 'Rep C', slices: [slice('c1', 7, 300, 12, 100), slice('c2', 9, 100, 12, 100)] },
  ];

  it('treats each member as one replicate, pooling its slices', () => {
    const reps = buildReplicates(members, false);
    expect(reps.map((r) => r.label)).toEqual(['Rep A', 'Rep B', 'Rep C']);
    const sum = summarizeReplicates(reps, 'shift');
    expect(sum[0]!.mean.fg).toBe(2);
    expect(sum[2]!.mean.fg).toBe(7.5);
    expect(sum[1]!.n).toEqual({ fg: 500, bg: 200 });
  });

  it('reports far fewer replicates than pooled cells', () => {
    const sum = summarizeReplicates(buildReplicates(members, false), 'shift');
    const fg = replicateCounts(sum, 'fg');
    expect(fg).toEqual({ samples: 3, cells: 1700 });
    expect(fg.cells / fg.samples).toBeGreaterThan(500);
    expect(formatComparisonCount(fg)).toBe('n = 3 samples (1,700 cells)');
    // The pooled box uses every cell
    const pooled = computeComparisonBoxes(
      poolComparisonValues(members.flatMap((m) => m.slices), 'shift'),
    );
    expect(pooled.fg.n).toBe(1700);
  });

  it('can make each slice its own replicate, counting a repeated slice once', () => {
    const dup = [...members, { label: 'Again', slices: [members[0]!.slices[0]!] }];
    const reps = buildReplicates(dup, true);
    expect(reps.map((r) => r.label)).toEqual(['a1', 'a2', 'b1', 'c1', 'c2']);
    const fg = replicateCounts(summarizeReplicates(reps, 'shift'), 'fg');
    expect(fg).toEqual({ samples: 5, cells: 1700 });
    // Pooling also counts a slice listed twice only once
    expect(poolComparisonValues(dup.flatMap((m) => m.slices), 'shift').fg).toHaveLength(1700);
  });

  it('only counts replicates that have cells in the region', () => {
    const unseg = { label: 'Unsegmented', slices: [slice('u', 0, 0, 10, 50)] };
    const sum = summarizeReplicates(buildReplicates([members[1]!, unseg], false), 'shift');
    expect(Number.isNaN(sum[1]!.mean.fg)).toBe(true);
    expect(replicateCounts(sum, 'fg')).toEqual({ samples: 1, cells: 500 });
    expect(formatComparisonCount(replicateCounts(sum, 'fg'))).toBe('n = 1 sample (500 cells)');
  });

  it('draws replicate dots, a member legend and both counts', () => {
    const reps = summarizeReplicates(buildReplicates(members, false), 'shift');
    const pool = poolComparisonValues(members.flatMap((m) => m.slices), 'shift');
    const cond = {
      label: 'Group',
      boxes: computeComparisonBoxes(pool),
      counts: { fg: replicateCounts(reps, 'fg'), bg: replicateCounts(reps, 'bg') },
      replicates: reps,
    };
    const opts = {
      conditions: [cond],
      xTitle: 'Condition',
      yTitle: 'Shift (GHz)',
      regionLabels: { fg: 'Foreground', bg: 'Background' },
      theme: 'light' as const,
    };
    const withDots = buildComparisonSvg({ ...opts, showReplicates: true, showOutliers: false });
    expect(withDots.match(/r="5.5"/g)?.length).toBe(6); // 3 replicates x FG and BG
    expect(withDots).toContain('>Replicate means<');
    expect(withDots).toContain('>Rep B<');
    expect(withDots).toContain('>n = 3 samples<');
    expect(withDots).toContain('>(1,700 cells)<');
    const pooled = buildComparisonSvg({ ...opts, showReplicates: false, showOutliers: false });
    expect(pooled).not.toContain('r="5.5"');
    expect(pooled).not.toContain('Replicate means');
    expect(pooled).toContain('>n = 3 samples<');
  });

  it('widens the replicate legend for long names only when the figure is wider', () => {
    const long = 'Untreated control spheroids, day 3';
    const reps = summarizeReplicates(buildReplicates(members, false), 'shift');
    const cond = {
      label: long,
      boxes: computeComparisonBoxes(poolComparisonValues(members.flatMap((m) => m.slices), 'shift')),
      replicates: reps,
    };
    const opts = {
      conditions: [cond],
      xTitle: 'Condition',
      yTitle: 'Shift (GHz)',
      regionLabels: { fg: 'Foreground', bg: 'Background' },
      theme: 'light' as const,
      showReplicates: true,
    };
    // Default 760-unit figure: fixed legend, long name shortened
    expect(buildComparisonSvg(opts)).toContain('…');
    // Wide figure (maximized window): the whole name fits
    const wide = buildComparisonSvg({ ...opts, width: 1500, height: 600 });
    expect(wide).toContain(`>${long}<`);
    expect(wide).not.toContain('…');
    expect(wide).toContain('width="1500" height="600"');
  });
});

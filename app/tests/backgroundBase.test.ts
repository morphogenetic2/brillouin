import { describe, expect, it } from 'vitest';
import { buildBaseRegions, classifyCells, computeCellCoverage } from '../src/core/coverage';
import { buildGridGeometry } from '../src/core/geometry';
import { getBaseRegion, replayMaskOps } from '../src/core/maskOps';
import { parseSession, serializeSession } from '../src/core/session';
import { DEFAULT_SLICE_SETTINGS, RegionCode, type MaskOp } from '../src/core/types';

// 4x4 image: left two columns dark (40), right two bright (200)
const W = 4;
const H = 4;
const gray = new Uint8Array(W * H);
for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) gray[y * W + x] = x < 2 ? 40 : 200;
const darkFg: MaskOp = { type: 'threshold', threshold: 100, object: 'dark' };
const at = (x: number, y: number) => y * W + x;
const label = (r: ReturnType<typeof replayMaskOps>, x: number, y: number) =>
  r.foregroundMask[at(x, y)] ? 'fg' : r.backgroundMask[at(x, y)] ? 'bg' : 'none';

describe('Background-by-default mask replay', () => {
  it('starts every pixel as Background, and a threshold splits FG from the rest', () => {
    const empty = replayMaskOps(gray, W, H, [], null);
    expect(empty.backgroundMask.every((v) => v === 1)).toBe(true);
    expect(empty.hasBackgroundMask).toBe(true);

    const r = replayMaskOps(gray, W, H, [darkFg], null);
    expect(label(r, 0, 0)).toBe('fg');
    expect(label(r, 3, 3)).toBe('bg');
  });

  it('returns erased pixels to Background, not to unselected', () => {
    const r = replayMaskOps(
      gray,
      W,
      H,
      [darkFg, { type: 'stroke', points: [{ x: 0.5, y: 0.5 }], radius: 0.6, value: 0 }],
      null,
    );
    expect(label(r, 0, 0)).toBe('bg');
    expect(label(r, 1, 1)).toBe('fg');
  });

  it('keeps Exclude as a persistent layer that survives re-thresholding', () => {
    const exclude: MaskOp = {
      type: 'stroke',
      points: [{ x: 3.5, y: 3.5 }],
      radius: 0.6,
      value: 1,
      target: 'exclude',
    };
    const r = replayMaskOps(
      gray,
      W,
      H,
      [darkFg, exclude, { type: 'threshold', threshold: 120, object: 'dark' }],
      null,
    );
    expect(label(r, 3, 3)).toBe('none');
    expect(label(r, 2, 2)).toBe('bg');

    // Erasing with the Exclude target only lifts the exclusion
    const lifted = replayMaskOps(
      gray,
      W,
      H,
      [darkFg, exclude, { ...exclude, value: 0 }],
      null,
    );
    expect(label(lifted, 3, 3)).toBe('bg');

    // Painting Foreground over an excluded pixel replaces the exclusion
    const repainted = replayMaskOps(
      gray,
      W,
      H,
      [darkFg, exclude, { ...exclude, target: 'foreground' }],
      null,
    );
    expect(label(repainted, 3, 3)).toBe('fg');
  });

  it('reset discards earlier ops and sets the base; the last reset decides the base', () => {
    const ops: MaskOp[] = [darkFg, { type: 'reset', base: 'unselected' }];
    const r = replayMaskOps(gray, W, H, ops, null);
    expect(label(r, 0, 0)).toBe('none');
    expect(label(r, 3, 3)).toBe('none');
    expect(getBaseRegion(ops)).toBe('unselected');
    expect(getBaseRegion([...ops, { type: 'reset', base: 'background' }])).toBe('background');
    expect(getBaseRegion([darkFg])).toBe('background');

    // Manual mode: a threshold leaves the rest unselected; "Fill rest" makes it Background
    const manualThreshold = replayMaskOps(gray, W, H, [ops[1]!, darkFg], null);
    expect(label(manualThreshold, 3, 3)).toBe('none');
    const filled = replayMaskOps(
      gray,
      W,
      H,
      [ops[1]!, darkFg, { type: 'fillUnselected', target: 'background' }],
      null,
    );
    expect(label(filled, 3, 3)).toBe('bg');
  });

  it('fills Foreground holes and returns removed specks to Background', () => {
    // 7x7 FG ring with a 1px hole in the middle, painted on the Background base
    const w = 7;
    const ring: MaskOp = {
      type: 'polygon',
      points: [
        { x: 1, y: 1 },
        { x: 6, y: 1 },
        { x: 6, y: 6 },
        { x: 1, y: 6 },
      ],
      value: 1,
    };
    const hole: MaskOp = {
      type: 'polygon',
      points: [
        { x: 3, y: 3 },
        { x: 4, y: 3 },
        { x: 4, y: 4 },
        { x: 3, y: 4 },
      ],
      value: 0,
    };
    const g = new Uint8Array(w * w);
    const withHole = replayMaskOps(g, w, w, [ring, hole], null);
    expect(withHole.backgroundMask[3 * w + 3]).toBe(1);
    const filled = replayMaskOps(g, w, w, [ring, hole, { type: 'fillHoles' }], null);
    expect(filled.foregroundMask[3 * w + 3]).toBe(1);
    expect(filled.backgroundMask[3 * w + 3]).toBe(0);

    // A 1-pixel speck smaller than the minimum area goes back to Background
    const speck: MaskOp = { type: 'stroke', points: [{ x: 0.5, y: 0.5 }], radius: 0.5, value: 1 };
    const cleaned = replayMaskOps(
      g,
      w,
      w,
      [speck, { type: 'removeSmall', minAreaUm2: 2 }],
      1000, // 1 px per µm
    );
    expect(cleaned.foregroundMask[0]).toBe(0);
    expect(cleaned.backgroundMask[0]).toBe(1);
  });

  it('bucket-excludes a connected region and alt-click erase returns it to Background', () => {
    const excludeBucket: MaskOp = {
      type: 'fillUnselected',
      target: 'exclude',
      seed: { x: 3.5, y: 0.5 },
    };
    const r = replayMaskOps(gray, W, H, [darkFg, excludeBucket], null);
    expect(label(r, 3, 0)).toBe('none');
    expect(label(r, 2, 3)).toBe('none'); // whole connected Background region
    expect(label(r, 0, 0)).toBe('fg');

    const erased = replayMaskOps(
      gray,
      W,
      H,
      [darkFg, { type: 'fillUnselected', value: 0, seed: { x: 0.5, y: 0.5 } }],
      null,
    );
    expect(label(erased, 1, 2)).toBe('bg');
  });
});

describe('edge gap and base regions', () => {
  // 10x10 image, frame [0..9] => interior 8x8, N = 4 => cellStep 2
  const geom = buildGridGeometry({ left: 0, top: 0, right: 9, bottom: 9 }, 4, 4, 4, 10, 10);
  const fg = new Uint8Array(100);
  for (let y = 3; y <= 4; y++) for (let x = 3; x <= 4; x++) fg[y * 10 + x] = 1; // cell (1,1)
  const bg = new Uint8Array(100).fill(1);
  for (let i = 0; i < 100; i++) if (fg[i]) bg[i] = 0;
  const fgCov = computeCellCoverage(fg, 10, 10, geom);
  const bgCov = computeCellCoverage(bg, 10, 10, geom);

  it('unselects Background cells next to Foreground when the edge gap is set', () => {
    const reg = classifyCells(fgCov, geom, { ...DEFAULT_SLICE_SETTINGS, edgeGapCells: 1 }, bgCov);
    expect(reg[1 * 4 + 1]).toBe(RegionCode.Foreground);
    expect(reg[1 * 4 + 2]).toBe(RegionCode.Unselected); // neighbour
    expect(reg[2 * 4 + 2]).toBe(RegionCode.Unselected); // diagonal (Chebyshev)
    expect(reg[3 * 4 + 3]).toBe(RegionCode.Background); // 2 cells away

    const noGap = classifyCells(fgCov, geom, DEFAULT_SLICE_SETTINGS, bgCov);
    expect(noGap[1 * 4 + 2]).toBe(RegionCode.Background);
  });

  it('builds all-Background regions for unsegmented slices, honouring the outer border', () => {
    const partial = buildGridGeometry({ left: 0, top: 0, right: 9, bottom: 9 }, 4, 3, 2, 10, 10);
    const reg = buildBaseRegions(partial, DEFAULT_SLICE_SETTINGS);
    expect(reg[0]).toBe(RegionCode.Background);
    expect(reg[3]).toBe(RegionCode.NoData); // i >= nx
    expect(reg[2 * 4]).toBe(RegionCode.NoData); // j >= ny
    const ring = buildBaseRegions(geom, { ...DEFAULT_SLICE_SETTINGS, excludeOuterRing: true });
    expect(ring[0]).toBe(RegionCode.Unselected);
    expect(ring[1 * 4 + 1]).toBe(RegionCode.Background);
  });
});

describe('session base marker and legacy migration', () => {
  const legacyFile = (ops: unknown[], extra: Record<string, unknown> = {}) =>
    JSON.stringify({
      version: 1,
      slices: { s: { ops, settings: { cutoff: 0.5 }, ...extra } },
    });

  it('writes baseRegion and round-trips reset and exclude ops', () => {
    const ops: MaskOp[] = [
      { type: 'reset', base: 'unselected' },
      darkFg,
      { type: 'stroke', points: [{ x: 1, y: 1 }], radius: 1, value: 1, target: 'exclude' },
    ];
    const json = serializeSession({ s: { ops, settings: { ...DEFAULT_SLICE_SETTINGS, edgeGapCells: 2 } } });
    expect(JSON.parse(json).baseRegion).toBe('background');
    const parsed = parseSession(json);
    expect(parsed.slices.s!.ops).toEqual(ops);
    expect(parsed.slices.s!.settings.edgeGapCells).toBe(2);
    expect(parsed.legacyManualSlices).toBeUndefined();
  });

  it('replays revamp-era files (explicit Background) in manual mode', () => {
    const parsed = parseSession(
      legacyFile([
        { type: 'threshold', threshold: 90, object: 'dark' },
        { type: 'fillUnselected', target: 'background' },
      ]),
    );
    expect(parsed.slices.s!.ops[0]).toEqual({ type: 'reset', base: 'unselected' });
    expect(parsed.legacyManualSlices).toEqual(['s']);
  });

  it('keeps pre-revamp files on the Background base and maps "excluded" paint to Exclude', () => {
    const parsed = parseSession(
      legacyFile([
        { type: 'threshold', threshold: 90, object: 'dark' },
        { type: 'lasso', points: [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 0, y: 2 }], value: 1, target: 'excluded' },
      ]),
    );
    const ops = parsed.slices.s!.ops;
    expect(ops).toHaveLength(2);
    expect(ops[1]).toMatchObject({ type: 'lasso', value: 1, target: 'exclude' });
    expect(parsed.legacyManualSlices).toBeUndefined();
    // Older files had no edge gap: their results must not change
    expect(parsed.slices.s!.settings.edgeGapCells).toBe(0);
  });

  it('rejects an unknown baseRegion', () => {
    expect(() => parseSession(JSON.stringify({ version: 1, baseRegion: 'x', slices: {} }))).toThrow(
      /baseRegion/,
    );
  });
});

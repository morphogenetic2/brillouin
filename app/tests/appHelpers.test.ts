import { describe, expect, it, vi } from 'vitest';
import { buildMapCellMenu, buildSliceMenu, buildViewerMenu } from '../src/app/contextMenus';
import type { SliceRecord } from '../src/core/sliceModel';
import {
  applySessionEntry,
  cellsCsvInput,
  describeStackForExport,
  resultsCsvInputs,
  sessionEntries,
  sessionRestoredMessage,
} from '../src/core/sliceIO';
import type { SliceStack } from '../src/core/stacks';
import { DEFAULT_SLICE_SETTINGS, type MaskOp } from '../src/core/types';

const THRESHOLD: MaskOp = { type: 'threshold', threshold: 100, polarity: 'dark' } as unknown as MaskOp;

/** Only the fields these helpers read; the rest is irrelevant here. */
function slice(id: string, over: Partial<SliceRecord> = {}): SliceRecord {
  return {
    id,
    zAbs: 10,
    width: 640,
    height: 480,
    N: 27,
    stepMm: 0.01,
    fitCenterX: 320,
    fitCenterY: 240,
    detectedFrame: { left: 10, top: 10, right: 110, bottom: 110 },
    defaultFrame: { left: 10, top: 10, right: 110, bottom: 110 },
    frame: { left: 10, top: 10, right: 110, bottom: 110 },
    frameManuallyEdited: false,
    scaleInfo: { panelPxPerMm: 500, effectivePxPerMm: 500, manualPxPerMm: null, source: 'panel' },
    ops: [],
    undoStack: [],
    redoStack: [],
    settings: DEFAULT_SLICE_SETTINGS,
    touched: false,
    reviewed: false,
    autoSegmented: false,
    stats: null,
    boxPlots: null,
    geom: null,
    regions: null,
    spectraFiles: new Map(),
    xValuesMm: [],
    yValuesMm: [],
    maps: { shift: new Float64Array(), fwhm: new Float64Array(), amplitude: new Float64Array() },
    ...over,
  } as SliceRecord;
}

describe('session entries', () => {
  it('writes only what differs from a fresh load and restores it', () => {
    const edited = slice('a', {
      ops: [THRESHOLD],
      frame: { left: 12, top: 10, right: 112, bottom: 110 },
      scaleInfo: { panelPxPerMm: 500, effectivePxPerMm: 480, manualPxPerMm: 480, source: 'manual' },
      reviewed: true,
      autoSegmented: true,
    });
    const untouched = slice('b');
    const map = sessionEntries([edited, untouched]);
    expect(map.b).toEqual({ ops: [], settings: DEFAULT_SLICE_SETTINGS });
    expect(map.a).toMatchObject({
      frame: { left: 12 },
      manualPxPerMm: 480,
      reviewed: true,
      autoSegmented: true,
    });

    const fresh = slice('a', { undoStack: [[THRESHOLD]], touched: true });
    const restored = applySessionEntry(fresh, map.a!);
    expect(restored.ops).toEqual([THRESHOLD]);
    expect(restored.frame).toEqual({ left: 12, top: 10, right: 112, bottom: 110 });
    expect(restored.frameManuallyEdited).toBe(true);
    expect(restored.scaleInfo.source).toBe('manual');
    expect(restored.scaleInfo.effectivePxPerMm).toBe(480);
    expect(restored.undoStack).toEqual([]);
    // Batch-segmented ops are not hand edits
    expect(restored.touched).toBe(false);
    expect(restored.autoSegmented).toBe(true);
    expect(restored.reviewed).toBe(true);
  });

  it('keeps the default frame when the entry has none', () => {
    const restored = applySessionEntry(slice('b', { frame: null }), { ops: [], settings: DEFAULT_SLICE_SETTINGS });
    expect(restored.frame).toEqual({ left: 10, top: 10, right: 110, bottom: 110 });
    expect(restored.frameManuallyEdited).toBe(false);
  });

  it('describes the restore', () => {
    expect(sessionRestoredMessage(3, 0)).toBe('Session restored for 3 matching slice(s).');
    expect(sessionRestoredMessage(3, 1)).toContain('1 older slice(s) kept');
  });
});

describe('export inputs', () => {
  const stack: SliceStack = {
    key: 'k',
    index: 2,
    label: 'Stack 2',
    sliceIds: ['a'],
    xAbs: -1342.4,
    yAbs: 4997.5,
    stepMm: 0.01,
    nx: 27,
    ny: 27,
    zMin: 0,
    zMax: 10,
  };

  it('names the stack and single scans', () => {
    expect(describeStackForExport(stack)).toMatch(/^Stack 2 \(/);
    expect(describeStackForExport({ ...stack, index: 0 })).toMatch(/^Single scan \(/);
    expect(describeStackForExport(undefined)).toBe('');
  });

  it('builds one results row per slice with its flags and last threshold', () => {
    const rows = resultsCsvInputs([slice('a', { ops: [THRESHOLD] }), slice('b')], new Map([['a', stack]]), (id) =>
      id === 'b' ? ['no-frame'] : [],
    );
    expect(rows.map((r) => r.acquisition)).toEqual(['a', 'b']);
    expect(rows[0]!.stack).toMatch(/^Stack 2/);
    expect(rows[1]!.stack).toBe('');
    expect(rows[1]!.flags).toEqual(['no-frame']);
    expect(rows[0]!.imageScalePxPerMm).toBe(500);
  });

  it('has no cells.csv input before the slice has a grid', () => {
    expect(cellsCsvInput(slice('a'))).toBeNull();
  });
});

describe('context menus', () => {
  const geom = { nx: 27, ny: 27 } as SliceRecord['geom'];
  const actions = {
    openSpectrum: vi.fn(),
    clearSlice: vi.fn(),
    clearStack: vi.fn(),
    open3D: vi.fn(),
  };

  it('builds the viewer menu for BF and map-only slices', () => {
    const s = slice('a', { geom, spectraFiles: new Map([[0, {} as File]]) });
    const base = {
      slice: s,
      cell: { i: 0, j: 0 },
      mapOnly: false,
      hasUsableBf: true,
      viewerParamMap: null,
      cropToScan: true,
      showRegions: true,
      showMask: false,
      stackHasSegmentation: false,
      stackName: 'Control',
      canOpen3D: true,
      actions,
      viewActions: {
        showParamMap: vi.fn(),
        toggleDismissBf: vi.fn(),
        toggleCropToScan: vi.fn(),
        toggleRegions: vi.fn(),
        toggleMask: vi.fn(),
      },
    };
    const items = buildViewerMenu(base);
    expect(items.map((i) => i.label)).toEqual([
      'Inspect spectrum — Cell (0, 0) [#0]',
      'Show Shift map in viewer',
      'Show FWHM map in viewer',
      'Show Amplitude map in viewer',
      'Hide BF image (map-only mode)',
      'Disable crop to scan area',
      'Hide regions overlay',
      'Show mask overlay',
      'Clear segmentation (slice)…',
      'Clear segmentation (Control)…',
      'Open 3D Explorer (Control)…',
    ]);
    expect(items.find((i) => i.label.startsWith('Clear segmentation (Control)'))!.disabled).toBe(true);
    items[0]!.onClick();
    expect(actions.openSpectrum).toHaveBeenCalledWith(0, 0);

    const mapOnly = buildViewerMenu({ ...base, mapOnly: true, cell: null, canOpen3D: false });
    expect(mapOnly[0]!.label).toBe('Show Shift map in viewer');
    expect(mapOnly.find((i) => i.label === 'Show BF image')).toBeTruthy();
    expect(mapOnly.find((i) => i.label === 'Crop to scan area' || i.label === 'Disable crop to scan area')!.disabled).toBe(true);
    expect(mapOnly.some((i) => i.label.startsWith('Open 3D'))).toBe(false);
  });

  it('offers to maximize or return from a map', () => {
    const s = slice('a', { geom });
    const ctx = {
      slice: s,
      param: 'fwhm' as const,
      i: 2,
      j: 1,
      mapOnly: false,
      effectiveViewerParamMap: null,
      stackHasSegmentation: true,
      stackName: 'Control',
      canOpen3D: false,
      actions,
      viewActions: { showParamMap: vi.fn(), toggleParamMap: vi.fn() },
    };
    const items = buildMapCellMenu(ctx);
    expect(items[0]!.label).toBe('No spectrum for Cell (2, 1)');
    expect(items[0]!.disabled).toBe(true);
    expect(items[1]!.label).toBe('Maximize FWHM map in viewer');
    expect(buildMapCellMenu({ ...ctx, effectiveViewerParamMap: 'fwhm' })[1]!.label).toBe(
      'Return to Brightfield in viewer',
    );
    const active = buildMapCellMenu({ ...ctx, mapOnly: true, effectiveViewerParamMap: 'fwhm' })[1]!;
    expect(active.label).toBe('FWHM map active in viewer');
    expect(active.disabled).toBe(true);
  });

  it('builds the slice-list menu and asks before removing edited slices', () => {
    const a = slice('a', { ops: [THRESHOLD] });
    const b = slice('b');
    const confirm = vi.fn();
    const remove = vi.fn();
    const ctx = {
      target: a,
      selected: [a, b],
      others: [slice('c')],
      allCount: 3,
      isBusy: false,
      flaggedIds: ['c'],
      stackName: 'Control',
      actions: {
        setReviewed: vi.fn(),
        clearSegmentation: vi.fn(),
        renameSlice: vi.fn(),
        renameStack: vi.fn(),
        addStackToComparison: vi.fn(),
        addSliceToComparison: vi.fn(),
        selectAll: vi.fn(),
        invertSelection: vi.fn(),
        remove,
        confirm,
      },
    };
    const items = buildSliceMenu(ctx);
    expect(items.map((i) => i.label)).toEqual([
      'Mark 2 selected as reviewed',
      'Clear segmentation (1 of 2)',
      'Rename slice…',
      'Rename stack Control…',
      'Add Control to comparison graph',
      'Add slice to comparison graph',
      'Select all (3)',
      'Invert selection',
      'Remove selection (2)…',
      'Remove others (1)…',
      'Remove all flagged slices (1)…',
    ]);
    items[1]!.onClick();
    expect(ctx.actions.clearSegmentation).toHaveBeenCalledWith([a]);
    items[8]!.onClick();
    expect(remove).not.toHaveBeenCalled();
    expect(confirm.mock.calls[0]![0].confirmLabel).toBe('Remove 2 slices');
    confirm.mock.calls[0]![0].onConfirm();
    expect(remove).toHaveBeenCalledWith(['a', 'b']);

    // One untouched slice is removed without asking
    const single = buildSliceMenu({ ...ctx, target: b, selected: [b], stackName: null, flaggedIds: [] });
    expect(single.some((i) => i.label.startsWith('Rename stack'))).toBe(false);
    const rm = single.find((i) => i.label === 'Remove slice')!;
    rm.onClick();
    expect(remove).toHaveBeenLastCalledWith(['b']);
  });
});

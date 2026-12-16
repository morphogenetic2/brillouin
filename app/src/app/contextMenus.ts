/**
 * Right-click menus of the viewer, the parameter-map cells and the slice list. Each builder
 * only describes the menu (labels, enabled state, what a click does through `actions`); App
 * gathers the current state and opens the menu at the mouse.
 */
import type { ContextMenuItem } from '../components/ContextMenu';
import type { SliceRecord } from '../core/sliceModel';
import type { ParameterKey } from '../core/types';

/** Text and handlers of a confirmation dialog. */
export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
}

/** What the viewer and map-cell menus share: clearing segmentation and the stack's 3D view. */
interface SegmentationMenuContext {
  slice: SliceRecord;
  /** Some slice of the active stack has segmentation ops. */
  stackHasSegmentation: boolean;
  stackName: string;
  /** The active stack has two or more slices. */
  canOpen3D: boolean;
  actions: {
    openSpectrum: (i: number, j: number) => void;
    clearSlice: () => void;
    clearStack: () => void;
    open3D: () => void;
  };
}

function spectrumItem(slice: SliceRecord, i: number, j: number, open: () => void): ContextMenuItem {
  const pointId = j * slice.geom!.nx + i;
  const hasFile = slice.spectraFiles.has(pointId);
  return {
    label: hasFile
      ? `Inspect spectrum — Cell (${i}, ${j}) [#${pointId}]`
      : `No spectrum for Cell (${i}, ${j})`,
    disabled: !hasFile,
    onClick: open,
  };
}

function clearItems(ctx: SegmentationMenuContext): ContextMenuItem[] {
  return [
    {
      label: 'Clear segmentation (slice)…',
      dividerBefore: true,
      disabled: ctx.slice.ops.length === 0,
      onClick: ctx.actions.clearSlice,
    },
    {
      label: `Clear segmentation (${ctx.stackName})…`,
      disabled: !ctx.stackHasSegmentation,
      onClick: ctx.actions.clearStack,
    },
  ];
}

function open3DItems(ctx: SegmentationMenuContext): ContextMenuItem[] {
  return ctx.canOpen3D
    ? [{ label: `Open 3D Explorer (${ctx.stackName})…`, dividerBefore: true, onClick: ctx.actions.open3D }]
    : [];
}

export interface ViewerMenuContext extends SegmentationMenuContext {
  /** Grid cell under the mouse, if any. */
  cell: { i: number; j: number } | null;
  mapOnly: boolean;
  hasUsableBf: boolean;
  /** Map maximized in the viewer over the brightfield image (BF mode only). */
  viewerParamMap: ParameterKey | null;
  cropToScan: boolean;
  showRegions: boolean;
  showMask: boolean;
  viewActions: {
    showParamMap: (p: ParameterKey | null) => void;
    toggleDismissBf: () => void;
    toggleCropToScan: () => void;
    toggleRegions: () => void;
    toggleMask: () => void;
  };
}

export function buildViewerMenu(ctx: ViewerMenuContext): ContextMenuItem[] {
  const { slice, cell, mapOnly, viewActions: v } = ctx;
  const items: ContextMenuItem[] = [];
  if (cell && slice.geom) {
    items.push(spectrumItem(slice, cell.i, cell.j, () => ctx.actions.openSpectrum(cell.i, cell.j)));
  }
  items.push(
    mapOnly
      ? {
          label: 'Show Shift map in viewer',
          dividerBefore: items.length > 0,
          disabled: !slice.geom,
          onClick: () => v.showParamMap('shift'),
        }
      : {
          label: ctx.viewerParamMap ? 'Return to Brightfield image' : 'Show Shift map in viewer',
          dividerBefore: items.length > 0,
          disabled: !slice.geom,
          onClick: () => v.showParamMap(ctx.viewerParamMap ? null : 'shift'),
        },
    {
      label: 'Show FWHM map in viewer',
      disabled: !slice.geom,
      onClick: () => v.showParamMap('fwhm'),
    },
    {
      label: 'Show Amplitude map in viewer',
      disabled: !slice.geom,
      onClick: () => v.showParamMap('amplitude'),
    },
    {
      label: mapOnly ? 'Show BF image' : 'Hide BF image (map-only mode)',
      dividerBefore: true,
      disabled: !ctx.hasUsableBf,
      onClick: v.toggleDismissBf,
    },
    {
      label: ctx.cropToScan ? 'Disable crop to scan area' : 'Crop to scan area',
      disabled: mapOnly,
      onClick: v.toggleCropToScan,
    },
    {
      label: ctx.showRegions ? 'Hide regions overlay' : 'Show regions overlay',
      onClick: v.toggleRegions,
    },
    {
      label: ctx.showMask ? 'Hide mask overlay' : 'Show mask overlay',
      onClick: v.toggleMask,
    },
    ...clearItems(ctx),
    ...open3DItems(ctx),
  );
  return items;
}

export interface MapCellMenuContext extends SegmentationMenuContext {
  param: ParameterKey;
  i: number;
  j: number;
  mapOnly: boolean;
  /** Map currently drawn in the viewer (null = brightfield). */
  effectiveViewerParamMap: ParameterKey | null;
  viewActions: {
    showParamMap: (p: ParameterKey) => void;
    toggleParamMap: (p: ParameterKey) => void;
  };
}

const PARAM_LABEL: Record<ParameterKey, string> = {
  shift: 'Shift',
  fwhm: 'FWHM',
  amplitude: 'Amplitude',
};

export function buildMapCellMenu(ctx: MapCellMenuContext): ContextMenuItem[] {
  const { slice, param, i, j } = ctx;
  const paramLabel = PARAM_LABEL[param];
  const isShowingThisParam = ctx.effectiveViewerParamMap === param;
  return [
    spectrumItem(slice, i, j, () => ctx.actions.openSpectrum(i, j)),
    ctx.mapOnly
      ? {
          label: isShowingThisParam
            ? `${paramLabel} map active in viewer`
            : `Show ${paramLabel} map in viewer`,
          dividerBefore: true,
          disabled: isShowingThisParam,
          onClick: () => ctx.viewActions.showParamMap(param),
        }
      : {
          label: isShowingThisParam
            ? 'Return to Brightfield in viewer'
            : `Maximize ${paramLabel} map in viewer`,
          dividerBefore: true,
          onClick: () => ctx.viewActions.toggleParamMap(param),
        },
    ...clearItems(ctx),
    ...open3DItems(ctx),
  ];
}

export interface SliceMenuContext {
  /** Slice that was right-clicked. */
  target: SliceRecord;
  /** Selection the menu acts on (contains the target). */
  selected: readonly SliceRecord[];
  /** Loaded slices outside the selection. */
  others: readonly SliceRecord[];
  allCount: number;
  isBusy: boolean;
  flaggedIds: readonly string[];
  /** Display name of the target's stack, when it is a real (named) stack. */
  stackName: string | null;
  actions: {
    setReviewed: (ids: ReadonlySet<string>, reviewed: boolean) => void;
    clearSegmentation: (slices: readonly SliceRecord[]) => void;
    renameSlice: () => void;
    renameStack: () => void;
    addStackToComparison: () => void;
    addSliceToComparison: () => void;
    selectAll: () => void;
    invertSelection: () => void;
    remove: (ids: string[]) => void;
    /** Asks first; `onConfirm` runs after the dialog closes. */
    confirm: (request: ConfirmRequest) => void;
  };
}

export function buildSliceMenu(ctx: SliceMenuContext): ContextMenuItem[] {
  const { target, selected, others, isBusy, actions: a } = ctx;
  const selCount = selected.length;
  const otherCount = others.length;
  const allReviewed = selected.every((s) => s.reviewed);
  const segmentedInSel = selected.filter((s) => s.ops.length > 0);
  const plural = (n: number) => (n > 1 ? 's' : '');

  const items: ContextMenuItem[] = [
    {
      label:
        selCount > 1
          ? allReviewed
            ? `Unmark ${selCount} selected as reviewed`
            : `Mark ${selCount} selected as reviewed`
          : target.reviewed
            ? 'Unmark reviewed'
            : 'Mark as reviewed',
      disabled: isBusy,
      onClick: () => a.setReviewed(new Set(selected.map((s) => s.id)), !allReviewed),
    },
    {
      label:
        selCount > 1
          ? `Clear segmentation (${segmentedInSel.length} of ${selCount})`
          : 'Clear segmentation',
      disabled: isBusy || segmentedInSel.length === 0,
      onClick: () => a.clearSegmentation(segmentedInSel),
    },
    {
      label: 'Rename slice…',
      dividerBefore: true,
      disabled: selCount > 1,
      onClick: a.renameSlice,
    },
    ...(ctx.stackName === null
      ? []
      : [
          { label: `Rename stack ${ctx.stackName}…`, onClick: a.renameStack },
          { label: `Add ${ctx.stackName} to comparison graph`, onClick: a.addStackToComparison },
        ]),
    {
      label: 'Add slice to comparison graph',
      disabled: selCount > 1,
      onClick: a.addSliceToComparison,
    },
    {
      label: `Select all (${ctx.allCount})`,
      dividerBefore: true,
      disabled: selCount === ctx.allCount,
      onClick: a.selectAll,
    },
    {
      label: 'Invert selection',
      disabled: ctx.allCount === 0,
      onClick: a.invertSelection,
    },
    {
      label:
        selCount > 1
          ? `Remove selection (${selCount})…`
          : target.ops.length > 0
            ? 'Remove slice…'
            : 'Remove slice',
      dividerBefore: true,
      danger: true,
      disabled: isBusy || selCount === 0,
      onClick: () => {
        const ids = selected.map((s) => s.id);
        const hasEdits = segmentedInSel.length > 0;
        if (selCount > 1 || hasEdits) {
          a.confirm({
            title: selCount > 1 ? 'Remove selected slices' : 'Remove slice',
            message:
              selCount > 1
                ? `Remove the ${selCount} selected slice(s) from the loaded stack?${hasEdits ? ` (${segmentedInSel.length} have segmentation edits.)` : ''} Files on disk are not modified.`
                : `Remove "${target.id}" from the loaded stack? Its segmentation edits will be discarded (files on disk are not modified).`,
            confirmLabel: selCount > 1 ? `Remove ${selCount} slices` : 'Remove slice',
            onConfirm: () => a.remove(ids),
          });
        } else {
          a.remove(ids);
        }
      },
    },
    {
      label: `Remove others (${otherCount})…`,
      danger: true,
      disabled: isBusy || otherCount === 0,
      onClick: () => {
        const ids = others.map((s) => s.id);
        const editedOthers = others.filter((s) => s.ops.length > 0).length;
        a.confirm({
          title: 'Remove unselected slices',
          message: `Remove the other ${otherCount} unselected slice(s) and keep only the ${selCount} selected slice(s)?${editedOthers > 0 ? ` (${editedOthers} unselected slice(s) have segmentation edits.)` : ''} Files on disk are not modified.`,
          confirmLabel: `Remove ${otherCount} slice${plural(otherCount)}`,
          onConfirm: () => a.remove(ids),
        });
      },
    },
  ];

  if (ctx.flaggedIds.length > 0) {
    items.push({
      label: `Remove all flagged slices (${ctx.flaggedIds.length})…`,
      danger: true,
      disabled: isBusy,
      onClick: () => {
        const ids = ctx.flaggedIds.slice();
        a.confirm({
          title: 'Remove all flagged slices',
          message: `Remove all ${ids.length} flagged slice(s) from the loaded stack? Files on disk are not modified.`,
          confirmLabel: `Remove ${ids.length} slice${plural(ids.length)}`,
          onConfirm: () => a.remove(ids),
        });
      },
    });
  }
  return items;
}

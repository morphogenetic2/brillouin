/**
 * Turns loaded slices into what the export buttons and session files need, and back: the
 * pure half of App's "Exports" and "Session open / save" handlers.
 */
import type { CellsCsvInput, ResultsCsvSliceInput } from './exports';
import { computeAutoFitCentreFrame } from './geometry';
import { getLastThreshold, getLastThresholdSource } from './maskOps';
import type { SliceRecord } from './sliceModel';
import { formatStackGrid, formatStackPosition, type SliceStack } from './stacks';
import type { ScaleInfo, SessionSliceEntry, SliceFlag } from './types';

// ---------------------------------------------------------------------------------------------
// Exports
// ---------------------------------------------------------------------------------------------

/** Stack column of results.csv, e.g. "Stack 2 (X -1342.4, Y 4997.5 µm; 27 × 27 × 10 µm)". */
export function describeStackForExport(stack: SliceStack | undefined): string {
  if (!stack) return '';
  const name = stack.index > 0 ? stack.label : 'Single scan';
  return `${name} (${formatStackPosition(stack)}; ${formatStackGrid(stack)})`;
}

/** One results.csv input per slice, in slice order. */
export function resultsCsvInputs(
  slices: readonly SliceRecord[],
  stackBySliceId: ReadonlyMap<string, SliceStack>,
  flagsBySliceId: (id: string) => readonly SliceFlag[],
): ResultsCsvSliceInput[] {
  return slices.map((s) => ({
    acquisition: s.id,
    zAbs: s.zAbs,
    stats: s.stats,
    boxPlots: s.boxPlots,
    settings: s.settings,
    threshold: getLastThreshold(s.ops),
    thresholdSource: getLastThresholdSource(s.ops),
    stack: describeStackForExport(stackBySliceId.get(s.id)),
    imageScalePxPerMm: s.scaleInfo.effectivePxPerMm,
    flags: flagsBySliceId(s.id),
    reviewed: s.reviewed,
  }));
}

/** cells.csv input of one slice; null until it has a grid and regions. */
export function cellsCsvInput(slice: SliceRecord): CellsCsvInput | null {
  if (!slice.geom || !slice.regions) return null;
  return {
    acquisition: slice.id,
    geom: slice.geom,
    stepMm: slice.stepMm,
    xValuesMm: slice.xValuesMm,
    yValuesMm: slice.yValuesMm,
    regions: slice.regions,
    shift: slice.maps.shift,
    fwhm: slice.maps.fwhm,
    amplitude: slice.maps.amplitude,
  };
}

// ---------------------------------------------------------------------------------------------
// Session
// ---------------------------------------------------------------------------------------------

/** Session entry per slice: ops and settings, plus only the fields that differ from a fresh load. */
export function sessionEntries(slices: readonly SliceRecord[]): Record<string, SessionSliceEntry> {
  const map: Record<string, SessionSliceEntry> = {};
  for (const s of slices) {
    const entry: SessionSliceEntry = { ops: s.ops, settings: s.settings };
    if (s.frame && (!s.detectedFrame || JSON.stringify(s.frame) !== JSON.stringify(s.detectedFrame))) {
      entry.frame = s.frame;
    }
    if (s.scaleInfo.manualPxPerMm !== null) {
      entry.manualPxPerMm = s.scaleInfo.manualPxPerMm;
    }
    if (s.reviewed) {
      entry.reviewed = true;
    }
    if (s.autoSegmented && s.ops.length > 0) {
      entry.autoSegmented = true;
    }
    map[s.id] = entry;
  }
  return map;
}

/**
 * The slice with its session entry applied: ops, settings, frame, manual scale and review state.
 * A slice with no detected frame and a saved manual scale gets its auto-placed frame resized to
 * that scale. Undo history starts empty.
 */
export function applySessionEntry(s: SliceRecord, entry: SessionSliceEntry): SliceRecord {
  const scaleInfo: ScaleInfo =
    entry.manualPxPerMm !== undefined
      ? {
          ...s.scaleInfo,
          manualPxPerMm: entry.manualPxPerMm,
          effectivePxPerMm: entry.manualPxPerMm,
          source: 'manual',
        }
      : s.scaleInfo;
  const autoFrameForScale =
    !entry.frame && s.detectedFrame === null && entry.manualPxPerMm !== undefined
      ? computeAutoFitCentreFrame({
          fitCenterX: s.fitCenterX,
          fitCenterY: s.fitCenterY,
          effectivePxPerMm: entry.manualPxPerMm,
          stepMm: s.stepMm,
          N: s.N,
          imgWidth: s.width,
          imgHeight: s.height,
        })
      : null;
  return {
    ...s,
    ops: entry.ops,
    settings: entry.settings,
    frame: entry.frame ?? autoFrameForScale ?? s.defaultFrame,
    defaultFrame: autoFrameForScale ?? s.defaultFrame,
    frameManuallyEdited: Boolean(entry.frame),
    scaleInfo,
    undoStack: [],
    redoStack: [],
    touched: entry.ops.length > 0 && !entry.autoSegmented,
    autoSegmented: Boolean(entry.autoSegmented) && entry.ops.length > 0,
    reviewed: Boolean(entry.reviewed),
  };
}

export function sessionRestoredMessage(restored: number, legacyManualSlices: number): string {
  return (
    `Session restored for ${restored} matching slice(s).` +
    (legacyManualSlices > 0
      ? ` ${legacyManualSlices} older slice(s) kept their manual FG/BG selection (unpainted areas excluded).`
      : '')
  );
}

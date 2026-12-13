import type { MaskOp, ObjectPolarity, SliceSettings } from './types';

export interface BatchSliceInput {
  id: string;
  ops: readonly MaskOp[];
  touched: boolean;
  /** True when the current ops came from a previous batch Otsu run (not hand-edited). */
  autoSegmented?: boolean;
  settings: SliceSettings;
}

export interface BatchPlanItem {
  id: string;
  runOtsu: boolean;
  objectPolarity: ObjectPolarity;
  mapPolarity: ObjectPolarity;
  settings: SliceSettings;
  keepExistingOps: boolean;
}

export interface BatchOptions {
  segmentUntouchedWithOtsu: boolean;
  templateSettings: SliceSettings;
}

/**
 * Pure planner for Run Batch (Section 8):
 * - Every slice keeps its own operation log; slices with existing ops are never silently overwritten.
 * - When segmentUntouchedWithOtsu is true, untouched slices (and touched ones without ops)
 *   get an automatic Otsu mask with the current polarity, and settings (cutoff, bands, ring)
 *   are carried from the current slice while each slice keeps its own image scale.
 * - Slices whose ops came from a previous batch Otsu run (autoSegmented) are re-segmented, so
 *   re-running a batch picks up a new polarity or threshold source.
 */
export function buildBatchPlan(
  slices: readonly BatchSliceInput[],
  options: BatchOptions,
): BatchPlanItem[] {
  return slices.map((s) => {
    const hasOps = s.ops.length > 0;
    const shouldOtsu = options.segmentUntouchedWithOtsu && (!hasOps || Boolean(s.autoSegmented));
    const nextSettings: SliceSettings =
      !s.touched || shouldOtsu
        ? {
            cutoff: options.templateSettings.cutoff,
            bandFgCells: options.templateSettings.bandFgCells,
            bandBgCells: options.templateSettings.bandBgCells,
            excludeOuterRing: options.templateSettings.excludeOuterRing,
            edgeGapCells: options.templateSettings.edgeGapCells,
            objectPolarity: options.templateSettings.objectPolarity,
            mapPolarity: options.templateSettings.mapPolarity,
            maskDownsampleMode: options.templateSettings.maskDownsampleMode,
          }
        : { ...s.settings };

    return {
      id: s.id,
      runOtsu: shouldOtsu,
      objectPolarity: options.templateSettings.objectPolarity,
      mapPolarity: options.templateSettings.mapPolarity,
      settings: nextSettings,
      keepExistingOps: hasOps,
    };
  });
}

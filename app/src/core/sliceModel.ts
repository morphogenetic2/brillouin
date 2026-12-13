import { checkScaleAgreement } from './frontPanel';
import { validateFrameCentre } from './geometry';
import { computeSliceFlags } from './statistics';
import type {
  FrameRect,
  GridGeometry,
  MaskOp,
  ParameterKey,
  ScaleInfo,
  SliceBoxPlots,
  SliceFlag,
  SliceSettings,
  SliceStats,
  SliceStatus,
  ThresholdSource,
} from './types';

export interface SliceRecord {
  id: string;
  folderName: string;
  timestampMs: number;
  suffix: number;
  xAbs: number | null;
  yAbs: number | null;
  zAbs: number | null;
  hasBfImage: boolean;
  isDarkBfImage: boolean;
  hasFrontPanel: boolean;
  // Raw loaded data
  width: number;
  height: number;
  bfRgba: Uint8ClampedArray;
  inpaintedGray: Uint8Array;
  detectedFrame: FrameRect | null;
  defaultFrame: FrameRect | null;
  frame: FrameRect | null;
  frameManuallyEdited: boolean;
  fitCenterX: number | null;
  fitCenterY: number | null;
  laserWavelengthNm: number | null;
  spectraFiles: Map<number, File>;
  N: number;
  nx: number;
  ny: number;
  stepMm: number;
  xValuesMm: number[];
  yValuesMm: number[];
  maps: Record<ParameterKey, Float64Array>;
  mapRanges: Record<ParameterKey, { min: number; max: number } | null>;
  scaleInfo: ScaleInfo;
  // Segmentation & history
  ops: MaskOp[];
  undoStack: MaskOp[][];
  redoStack: MaskOp[][];
  settings: SliceSettings;
  touched: boolean;
  reviewed: boolean;
  autoSegmented: boolean;
  // Computed outputs
  geom: GridGeometry | null;
  regions: Uint8Array | null;
  stats: SliceStats | null;
  boxPlots: SliceBoxPlots | null;
  histogramBins: Uint32Array | null;
  histogramRange: { min: number; max: number } | null;
  histogramSource: ThresholdSource;
  otsuThreshold: number | null;
  foregroundMask: Uint8Array | null;
  backgroundMask: Uint8Array | null;
  maskWidth: number;
  maskHeight: number;
  maskAlignedToScan: boolean;
  lastError: string | null;
  analyzing: boolean;
}

export function sliceHasUsableBf(slice: {
  hasBfImage: boolean;
  detectedFrame: FrameRect | null;
  isDarkBfImage: boolean;
}): boolean {
  return slice.hasBfImage && !(slice.detectedFrame === null && slice.isDarkBfImage);
}

/** Display text for slice status pills (CSS classes keep the SliceStatus value). */
export const SLICE_STATUS_LABEL: Record<SliceStatus, string> = {
  unselected: 'not segmented',
  auto: 'to review',
  reviewed: 'reviewed',
  flagged: 'flagged',
};

export function deriveFlagsAndStatus(
  slice: SliceRecord,
  mapOnly: boolean,
): { flags: SliceFlag[]; status: SliceStatus } {
  const centreOk =
    mapOnly || !slice.frame
      ? true
      : validateFrameCentre(slice.frame, slice.fitCenterX, slice.fitCenterY);
  const scaleMismatch = mapOnly
    ? false
    : !checkScaleAgreement(slice.scaleInfo.effectivePxPerMm, slice.frame, slice.stepMm, slice.N);
  const flags = computeSliceFlags({
    hasFrame: mapOnly ? true : slice.frame !== null,
    centreOk,
    hasFrontPanel: slice.hasFrontPanel,
    scaleSource: slice.scaleInfo.source,
    scaleMismatch,
    isAllBackgroundMode: slice.ops.length === 0,
    stats: slice.stats,
    hasError: slice.lastError !== null,
  });

  let status: SliceStatus;
  if (slice.reviewed) {
    status = 'reviewed';
  } else if (flags.length > 0) {
    status = 'flagged';
  } else if (slice.ops.length === 0) {
    status = 'unselected';
  } else {
    status = 'auto';
  }

  return { flags, status };
}

export function computeSliceMapRanges(
  maps: Record<ParameterKey, Float64Array>,
  N: number,
  nx: number,
  ny: number,
): Record<ParameterKey, { min: number; max: number } | null> {
  const calc = (arr: Float64Array): { min: number; max: number } | null => {
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (let j = 0; j < ny; j++) {
      const rowOff = j * N;
      for (let i = 0; i < nx; i++) {
        const v = arr[rowOff + i]!;
        if (Number.isFinite(v)) {
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
    }
    return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
  };
  return {
    shift: calc(maps.shift),
    fwhm: calc(maps.fwhm),
    amplitude: calc(maps.amplitude),
  };
}

export const APP_VERSION = '1.0.0';

export type ParameterKey = 'shift' | 'fwhm' | 'amplitude';

export const RegionCode = {
  Unselected: 0,
  Foreground: 1,
  Background: 2,
  NoData: 3,
} as const;

export type RegionCodeValue = (typeof RegionCode)[keyof typeof RegionCode];

export type RegionName = 'unselected' | 'foreground' | 'background' | 'nodata';

export function regionCodeToName(code: RegionCodeValue): RegionName {
  switch (code) {
    case RegionCode.Unselected:
      return 'unselected';
    case RegionCode.Foreground:
      return 'foreground';
    case RegionCode.Background:
      return 'background';
    case RegionCode.NoData:
      return 'nodata';
  }
}

export type ObjectPolarity = 'dark' | 'bright';
/** Region a threshold / morphology op assigns to. */
export type MaskTarget = 'foreground' | 'background';
/**
 * What a paint op (brush, marquee, polygon, lasso, bucket) assigns. 'exclude' marks pixels that
 * count as neither Foreground nor Background; it is a persistent layer that thresholds never touch.
 */
export type PaintTarget = MaskTarget | 'exclude';
/**
 * Label of pixels nobody has painted: 'background' (default: segment the object, the rest is
 * Background) or 'unselected' (manual mode: only painted FG / BG count).
 */
export type BaseRegion = 'background' | 'unselected';
export type MaskDownsampleMode = 'coverage' | 'fiji-bilinear';
export type ThresholdSource = 'brightfield' | ParameterKey;
export type ColormapName = 'viridis' | 'cividis' | 'turbo' | 'gray';

export interface Point {
  x: number;
  y: number;
}

export interface OpGridSpace {
  originX: number;
  originY: number;
  cellStep: number;
  mapOnly?: boolean;
}

export type MaskOp =
  | { type: 'threshold'; threshold: number; object: ObjectPolarity; target?: MaskTarget }
  | {
      type: 'mapThreshold';
      param: ParameterKey;
      threshold: number;
      object: ObjectPolarity;
      target?: MaskTarget;
    }
  | {
      type: 'stroke';
      points: Point[];
      radius: number;
      value: 0 | 1;
      target?: PaintTarget;
      space?: OpGridSpace;
    }
  | {
      type: 'polygon';
      points: Point[];
      value: 0 | 1;
      target?: PaintTarget;
      space?: OpGridSpace;
    }
  | {
      type: 'lasso';
      points: Point[];
      value: 0 | 1;
      target?: PaintTarget;
      space?: OpGridSpace;
    }
  | { type: 'invert'; target?: MaskTarget }
  | { type: 'fillHoles'; target?: MaskTarget }
  | { type: 'fillUnselected'; target?: PaintTarget; seed?: Point; value?: 0 | 1; space?: OpGridSpace }
  | { type: 'removeSmall'; minAreaUm2: number; target?: MaskTarget }
  /** Discards everything before it and restarts from the given base (Clear / Start empty). */
  | { type: 'reset'; base: BaseRegion };

export interface FrameRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface GridGeometry {
  frame: FrameRect;
  N: number;
  nx: number;
  ny: number;
  interiorLeft: number;
  interiorTop: number;
  interiorSize: number;
  cellStep: number;
  measuredLeft: number;
  measuredTop: number;
  measuredWidth: number;
  measuredHeight: number;
  cropRect: CropRect;
}

export interface SliceSettings {
  cutoff: number; // 0..1, default 0.5
  bandFgCells: number; // integer >= 0, default 0
  bandBgCells: number; // integer >= 0, default 0
  excludeOuterRing: boolean; // default false
  /**
   * Background cells within this many cells (Chebyshev) of Foreground become unselected, so mixed
   * edge cells do not bias Background statistics. Direct (coverage) mode only. Default 0 (opt-in):
   * on a speckled threshold almost every Background cell touches Foreground.
   */
  edgeGapCells: number;
  objectPolarity: ObjectPolarity; // default 'dark' (brightfield)
  mapPolarity: ObjectPolarity; // default 'bright' (parameter maps: High values >=)
  maskDownsampleMode: MaskDownsampleMode; // default 'coverage'
}

export const DEFAULT_SLICE_SETTINGS: SliceSettings = {
  cutoff: 0.5,
  bandFgCells: 0,
  bandBgCells: 0,
  excludeOuterRing: false,
  edgeGapCells: 0,
  objectPolarity: 'dark',
  mapPolarity: 'bright',
  maskDownsampleMode: 'coverage',
};

export type SliceFlag =
  | 'no-frame'
  | 'centre-mismatch'
  | 'no-front-panel'
  | 'empty-region'
  | 'low-n'
  | 'scale-mismatch'
  | 'scale-fallback'
  | 'scale-missing'
  | 'error';

export type SliceStatus = 'unselected' | 'auto' | 'reviewed' | 'flagged';

export interface RegionStats {
  n: number;
  nExcluded: number;
  mean: number;
  sd: number;
}

export interface SliceStats {
  foreground: Record<ParameterKey, RegionStats>;
  background: Record<ParameterKey, RegionStats>;
  counts: {
    foreground: number;
    background: number;
    unselected: number;
    nodata: number;
  };
  /**
   * Probability of superiority P(FG > BG) per parameter: the share of (FG cell, BG cell) pairs in
   * which the FG value is higher (ties count half). 0.5 = fully overlapping, 1 or 0 = separated.
   * NaN when either region is empty. Optional so stats built by older code still type-check.
   */
  superiority?: Record<ParameterKey, number>;
}

export interface BoxPlotStats {
  n: number;
  min: number;
  q1: number;
  median: number;
  q3: number;
  max: number;
  whiskerLow: number;
  whiskerHigh: number;
  outliers: number[];
}

export interface SliceBoxPlots {
  shift: { foreground: BoxPlotStats; background: BoxPlotStats };
  fwhm: { foreground: BoxPlotStats; background: BoxPlotStats };
  amplitude: { foreground: BoxPlotStats; background: BoxPlotStats };
}

export interface DecodedImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface MapMatrix {
  data: Float64Array;
  width: number;
  height: number;
}

export interface ScanPointRow {
  id: number;
  xMm: number;
  yMm: number;
  shift: number;
  fwhm: number;
  amplitude: number;
}

export interface ScanTableData {
  rows: ScanPointRow[];
  nx: number;
  ny: number;
  stepMm: number;
  xValuesMm: number[];
  yValuesMm: number[];
}

export interface FitParamsData {
  fitCenterX: number | null;
  fitCenterY: number | null;
  laserWavelengthNm: number | null;
}

export interface ScaleInfo {
  panelPxPerMm: number | null;
  effectivePxPerMm: number | null;
  manualPxPerMm: number | null;
  source: 'panel' | 'manual' | 'fallback' | 'missing';
  panelCropRgba?: Uint8ClampedArray;
  panelCropWidth?: number;
  panelCropHeight?: number;
  panelRawText?: string;
}

export interface SkippedFolder {
  name: string;
  reason: string;
}

export interface SessionSliceEntry {
  ops: MaskOp[];
  settings: SliceSettings;
  frame?: FrameRect;
  manualPxPerMm?: number;
  reviewed?: boolean;
  /** Ops came from a batch Otsu run rather than hand edits (optional; absent = false). */
  autoSegmented?: boolean;
}

export interface SessionFile {
  version: 1;
  dismissBf?: boolean;
  /** Slice-list grouping ('position' = stacks by stage XY + step, 'single' = whole folder). */
  stackMode?: 'position' | 'single';
  /**
   * Base of the op logs. Written as 'background' by current versions; absent in older files, whose
   * ops are migrated when parsed (see parseSession).
   */
  baseRegion?: 'background';
  /**
   * Optional user display names (cosmetic; slices stay keyed by their folder id). Absent in older
   * files and when nothing was renamed.
   */
  displayNames?: {
    slices: Record<string, string>;
    stacks: Record<string, string>;
  };
  slices: Record<string, SessionSliceEntry>;
  /** Parse-only: ids of legacy slices restored in manual (start unselected) mode. */
  legacyManualSlices?: string[];
}

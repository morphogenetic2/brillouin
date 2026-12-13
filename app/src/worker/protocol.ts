import type {
  CropRect,
  FrameRect,
  GridGeometry,
  MaskOp,
  SliceBoxPlots,
  SliceSettings,
  SliceStats,
  ThresholdSource,
} from '../core/types';

export type WorkerRequest =
  | {
      type: 'loadSlice';
      requestId: number;
      sliceId: string;
      shiftCsv: string;
      fwhmCsv: string;
      amplitudeCsv: string;
      scanTableCsv: string;
      fitParamsCsv: string;
      bfBmpBuffer?: ArrayBuffer;
      frontPanelBmpBuffer?: ArrayBuffer;
    }
  | {
      type: 'analyzeSlice';
      requestId: number;
      sliceId: string;
      frame: FrameRect | null;
      ops: MaskOp[];
      settings: SliceSettings;
      pxPerMm: number | null;
      cropHistogram: boolean;
      histogramSource?: ThresholdSource;
      returnMasks: boolean;
      skipHistogram?: boolean;
      mapOnly?: boolean;
    }
  | {
      type: 'computeOtsu';
      requestId: number;
      sliceId: string;
      frame: FrameRect | null;
      cropHistogram: boolean;
      histogramSource?: ThresholdSource;
      mapOnly?: boolean;
    }
  | {
      type: 'hydrateSlice';
      requestId: number;
      sliceId: string;
      width: number;
      height: number;
      inpaintedGray: Uint8Array;
      hasUsableBf?: boolean;
      N: number;
      nx: number;
      ny: number;
      stepMm: number;
      shiftMap: Float64Array;
      fwhmMap: Float64Array;
      amplitudeMap: Float64Array;
    }
  | {
      type: 'removeSlice';
      requestId: number;
      sliceId: string;
    }
  | {
      type: 'clearAll';
      requestId: number;
    };

export interface LoadSlicePayload {
  sliceId: string;
  hasBfImage: boolean;
  isDarkBfImage: boolean;
  width: number;
  height: number;
  bfRgba: Uint8ClampedArray;
  inpaintedGray: Uint8Array;
  detectedFrame: FrameRect | null;
  fitCenterX: number | null;
  fitCenterY: number | null;
  laserWavelengthNm: number | null;
  centreOk: boolean;
  N: number;
  nx: number;
  ny: number;
  stepMm: number;
  xValuesMm: number[];
  yValuesMm: number[];
  shiftMap: Float64Array;
  fwhmMap: Float64Array;
  amplitudeMap: Float64Array;
  panelPxPerMm: number | null;
  panelRawText: string;
  panelCropRgba?: Uint8ClampedArray;
  panelCropWidth?: number;
  panelCropHeight?: number;
}

export interface AnalyzeSlicePayload {
  sliceId: string;
  geom: GridGeometry | null;
  regions: Uint8Array | null;
  stats: SliceStats | null;
  boxPlots: SliceBoxPlots | null;
  histogramBins?: Uint32Array;
  otsuThreshold?: number;
  histogramRange?: { min: number; max: number };
  histogramSource?: ThresholdSource;
  foregroundMask?: Uint8Array;
  backgroundMask?: Uint8Array;
  maskWidth: number;
  maskHeight: number;
  maskAlignedToScan?: boolean;
  hasBackgroundMask: boolean;
}

export interface ComputeOtsuPayload {
  sliceId: string;
  otsuThreshold: number;
  histogramBins: Uint32Array;
  histogramRange: { min: number; max: number };
  histogramSource: ThresholdSource;
}

export type WorkerResponse =
  | { type: 'loadSliceResult'; requestId: number; payload: LoadSlicePayload }
  | { type: 'hydrateSliceResult'; requestId: number; sliceId: string }
  | { type: 'analyzeSliceResult'; requestId: number; payload: AnalyzeSlicePayload }
  | { type: 'computeOtsuResult'; requestId: number; payload: ComputeOtsuPayload }
  | { type: 'removeSliceResult'; requestId: number; sliceId: string }
  | { type: 'clearAllResult'; requestId: number }
  | { type: 'error'; requestId: number; sliceId?: string; message: string };

export interface HistogramRequestParams {
  cropRect?: CropRect | null;
}

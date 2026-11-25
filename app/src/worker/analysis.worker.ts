import { decodeBmp } from '../core/bmp';
import {
  classifyCells,
  classifyCellsBilinear,
  computeBilinearDownsampledMask,
  computeCellCoverage,
} from '../core/coverage';
import { readFrontPanelScale } from '../core/frontPanel';
import {
  buildGridGeometry,
  buildInpaintedGrayscale,
  detectYellowFrame,
  validateFrameCentre,
} from '../core/geometry';
import {
  computeHistogramAndOtsu,
  computeMapHistogramAndOtsu,
  replayMaskOps,
  type HistogramResult,
} from '../core/maskOps';
import { parseFitParamsCsv, parseMapCsv, parseScanTableCsv } from '../core/parsers';
import { computeSliceStatsAndBoxPlots } from '../core/statistics';
import type { GridGeometry, ThresholdSource } from '../core/types';
import type { WorkerRequest, WorkerResponse } from './protocol';

interface CachedSlice {
  width: number;
  height: number;
  inpaintedGray: Uint8Array;
  N: number;
  nx: number;
  ny: number;
  shiftMap: Float64Array;
  fwhmMap: Float64Array;
  amplitudeMap: Float64Array;
}

const cache = new Map<string, CachedSlice>();

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function post(msg: WorkerResponse, transfer: Transferable[] = []): void {
  ctx.postMessage(msg, transfer);
}

function computeHistogramForSource(
  cached: CachedSlice,
  geom: GridGeometry | null,
  cropHistogram: boolean,
  source: ThresholdSource,
): HistogramResult {
  if (source === 'brightfield') {
    return computeHistogramAndOtsu(
      cached.inpaintedGray,
      cached.width,
      cached.height,
      cropHistogram && geom ? geom.cropRect : null,
    );
  }
  const mapData =
    source === 'shift'
      ? cached.shiftMap
      : source === 'fwhm'
        ? cached.fwhmMap
        : cached.amplitudeMap;
  return computeMapHistogramAndOtsu(mapData, cached.N, cached.nx, cached.ny);
}

ctx.onmessage = (event: MessageEvent<WorkerRequest>) => {
  const req = event.data;
  try {
    switch (req.type) {
      case 'clearAll': {
        cache.clear();
        post({ type: 'clearAllResult', requestId: req.requestId });
        break;
      }

      case 'loadSlice': {
        const shiftParsed = parseMapCsv(req.shiftCsv);
        const fwhmParsed = parseMapCsv(req.fwhmCsv);
        const ampParsed = parseMapCsv(req.amplitudeCsv);
        const scanTable = parseScanTableCsv(req.scanTableCsv);
        const fitParams = parseFitParamsCsv(req.fitParamsCsv);
        const bf = decodeBmp(req.bfBmpBuffer);

        const N = shiftParsed.width;
        const nx = Math.max(1, Math.min(N, scanTable.nx || N));
        const ny = Math.max(1, Math.min(N, scanTable.ny || shiftParsed.height));

        const detectedFrame = detectYellowFrame(bf.rgba, bf.width, bf.height);
        const centreOk = detectedFrame
          ? validateFrameCentre(detectedFrame, fitParams.fitCenterX, fitParams.fitCenterY)
          : true;

        const inpaintedGray = buildInpaintedGrayscale(bf.rgba, bf.width, bf.height);

        let panelPxPerMm: number | null = null;
        let panelRawText = '';
        let panelCropRgba: Uint8ClampedArray | undefined;
        let panelCropWidth: number | undefined;
        let panelCropHeight: number | undefined;

        if (req.frontPanelBmpBuffer) {
          const fpImg = decodeBmp(req.frontPanelBmpBuffer);
          const fpRes = readFrontPanelScale(fpImg);
          panelPxPerMm = fpRes.pxPerMm;
          panelRawText = fpRes.rawText;
          panelCropRgba = fpRes.cropRgba;
          panelCropWidth = fpRes.cropWidth;
          panelCropHeight = fpRes.cropHeight;
        }

        cache.set(req.sliceId, {
          width: bf.width,
          height: bf.height,
          inpaintedGray,
          N,
          nx,
          ny,
          shiftMap: shiftParsed.data,
          fwhmMap: fwhmParsed.data,
          amplitudeMap: ampParsed.data,
        });

        // Copy arrays we keep in worker cache before transferring main-thread copies
        const grayCopy = new Uint8Array(inpaintedGray);
        const shiftCopy = new Float64Array(shiftParsed.data);
        const fwhmCopy = new Float64Array(fwhmParsed.data);
        const ampCopy = new Float64Array(ampParsed.data);

        const transfers: Transferable[] = [
          bf.rgba.buffer,
          grayCopy.buffer,
          shiftCopy.buffer,
          fwhmCopy.buffer,
          ampCopy.buffer,
        ];
        if (panelCropRgba) transfers.push(panelCropRgba.buffer);

        post(
          {
            type: 'loadSliceResult',
            requestId: req.requestId,
            payload: {
              sliceId: req.sliceId,
              width: bf.width,
              height: bf.height,
              bfRgba: bf.rgba,
              inpaintedGray: grayCopy,
              detectedFrame,
              fitCenterX: fitParams.fitCenterX,
              fitCenterY: fitParams.fitCenterY,
              laserWavelengthNm: fitParams.laserWavelengthNm,
              centreOk,
              N,
              nx,
              ny,
              stepMm: scanTable.stepMm,
              xValuesMm: scanTable.xValuesMm,
              yValuesMm: scanTable.yValuesMm,
              shiftMap: shiftCopy,
              fwhmMap: fwhmCopy,
              amplitudeMap: ampCopy,
              panelPxPerMm,
              panelRawText,
              panelCropRgba,
              panelCropWidth,
              panelCropHeight,
            },
          },
          transfers,
        );
        break;
      }

      case 'computeOtsu': {
        const cached = cache.get(req.sliceId);
        if (!cached) {
          throw new Error(`Slice "${req.sliceId}" is not loaded in worker`);
        }
        const geom = req.frame
          ? buildGridGeometry(req.frame, cached.N, cached.nx, cached.ny, cached.width, cached.height)
          : null;
        const source: ThresholdSource = req.histogramSource ?? 'brightfield';
        const hist = computeHistogramForSource(cached, geom, req.cropHistogram, source);
        post(
          {
            type: 'computeOtsuResult',
            requestId: req.requestId,
            payload: {
              sliceId: req.sliceId,
              otsuThreshold: hist.otsuThreshold,
              histogramBins: hist.bins,
              histogramRange: { min: hist.minVal, max: hist.maxVal },
              histogramSource: source,
            },
          },
          [hist.bins.buffer],
        );
        break;
      }

      case 'analyzeSlice': {
        const cached = cache.get(req.sliceId);
        if (!cached) {
          throw new Error(`Slice "${req.sliceId}" is not loaded in worker`);
        }

        const geom = req.frame
          ? buildGridGeometry(req.frame, cached.N, cached.nx, cached.ny, cached.width, cached.height)
          : null;

        const source: ThresholdSource = req.histogramSource ?? 'brightfield';
        const hist = req.skipHistogram
          ? null
          : computeHistogramForSource(cached, geom, req.cropHistogram, source);

        const replayed = replayMaskOps(
          cached.inpaintedGray,
          cached.width,
          cached.height,
          req.ops,
          req.pxPerMm,
          geom
            ? {
                geom,
                maps: {
                  shift: cached.shiftMap,
                  fwhm: cached.fwhmMap,
                  amplitude: cached.amplitudeMap,
                },
              }
            : null,
        );

        let regions: Uint8Array | null = null;
        let stats = null;
        let boxPlots = null;

        if (geom) {
          if (req.settings.maskDownsampleMode === 'fiji-bilinear') {
            const fgDown = computeBilinearDownsampledMask(
              replayed.foregroundMask,
              cached.width,
              cached.height,
              geom,
            );
            const exDown = replayed.hasManualExclude
              ? computeBilinearDownsampledMask(
                  replayed.excludeMask,
                  cached.width,
                  cached.height,
                  geom,
                )
              : null;
            regions = classifyCellsBilinear(fgDown, geom, req.settings, exDown);
          } else {
            const fgCov = computeCellCoverage(
              replayed.foregroundMask,
              cached.width,
              cached.height,
              geom,
            );
            const exCov = replayed.hasManualExclude
              ? computeCellCoverage(replayed.excludeMask, cached.width, cached.height, geom)
              : null;
            regions = classifyCells(fgCov, geom, req.settings, exCov);
          }
          const computed = computeSliceStatsAndBoxPlots(
            {
              shift: cached.shiftMap,
              fwhm: cached.fwhmMap,
              amplitude: cached.amplitudeMap,
            },
            regions,
          );
          stats = computed.stats;
          boxPlots = computed.boxPlots;
        }

        const transfers: Transferable[] = [];
        if (hist) transfers.push(hist.bins.buffer);
        if (regions) transfers.push(regions.buffer);

        let foregroundMask: Uint8Array | undefined;
        let excludeMask: Uint8Array | undefined;
        if (req.returnMasks) {
          foregroundMask = replayed.foregroundMask;
          excludeMask = replayed.excludeMask;
          transfers.push(foregroundMask.buffer, excludeMask.buffer);
        }

        post(
          {
            type: 'analyzeSliceResult',
            requestId: req.requestId,
            payload: {
              sliceId: req.sliceId,
              geom,
              regions,
              stats,
              boxPlots,
              histogramBins: hist?.bins,
              otsuThreshold: hist?.otsuThreshold,
              histogramRange: hist ? { min: hist.minVal, max: hist.maxVal } : undefined,
              histogramSource: hist ? source : undefined,
              foregroundMask,
              excludeMask,
              hasManualExclude: replayed.hasManualExclude,
            },
          },
          transfers,
        );
        break;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    post({
      type: 'error',
      requestId: req.requestId,
      sliceId: 'sliceId' in req ? req.sliceId : undefined,
      message,
    });
  }
};

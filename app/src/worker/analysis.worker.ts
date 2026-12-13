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
  buildMapOnlySpace,
  detectYellowFrame,
  isDarkBrightfieldImage,
  isFrameOutsideImage,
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
import { RegionCode, type GridGeometry, type ThresholdSource } from '../core/types';
import type { WorkerRequest, WorkerResponse } from './protocol';

interface CachedSlice {
  width: number;
  height: number;
  inpaintedGray: Uint8Array;
  hasUsableBf: boolean;
  N: number;
  nx: number;
  ny: number;
  stepMm: number;
  shiftMap: Float64Array;
  fwhmMap: Float64Array;
  amplitudeMap: Float64Array;
}

function padMapToSquare(
  parsed: { data: Float64Array; width: number; height: number },
  N: number,
): Float64Array {
  if (parsed.width === N && parsed.height === N) {
    return parsed.data;
  }
  const out = new Float64Array(N * N);
  out.fill(Number.NaN);
  const copyW = Math.min(parsed.width, N);
  const copyH = Math.min(parsed.height, N);
  for (let r = 0; r < copyH; r++) {
    const srcOff = r * parsed.width;
    const dstOff = r * N;
    for (let c = 0; c < copyW; c++) {
      out[dstOff + c] = parsed.data[srcOff + c]!;
    }
  }
  return out;
}

const EMPTY_GRAY = new Uint8Array(0);

function buildUnselectedRegions(geom: GridGeometry): Uint8Array {
  const { N, nx, ny } = geom;
  const regions = new Uint8Array(N * N);
  if (nx === N && ny === N) {
    return regions; // Already filled with 0 = RegionCode.Unselected
  }
  for (let j = 0; j < N; j++) {
    const rowOff = j * N;
    if (j >= ny) {
      regions.fill(RegionCode.NoData, rowOff, rowOff + N);
    } else if (nx < N) {
      regions.fill(RegionCode.NoData, rowOff + nx, rowOff + N);
    }
  }
  return regions;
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

      case 'removeSlice': {
        cache.delete(req.sliceId);
        post({ type: 'removeSliceResult', requestId: req.requestId, sliceId: req.sliceId });
        break;
      }

      case 'hydrateSlice': {
        cache.set(req.sliceId, {
          width: req.width,
          height: req.height,
          inpaintedGray: req.inpaintedGray,
          hasUsableBf: req.hasUsableBf ?? true,
          N: req.N,
          nx: req.nx,
          ny: req.ny,
          stepMm: req.stepMm,
          shiftMap: req.shiftMap,
          fwhmMap: req.fwhmMap,
          amplitudeMap: req.amplitudeMap,
        });
        post({ type: 'hydrateSliceResult', requestId: req.requestId, sliceId: req.sliceId });
        break;
      }

      case 'loadSlice': {
        const shiftParsed = parseMapCsv(req.shiftCsv);
        const fwhmParsed = parseMapCsv(req.fwhmCsv);
        const ampParsed = parseMapCsv(req.amplitudeCsv);
        const scanTable = parseScanTableCsv(req.scanTableCsv);
        const fitParams = parseFitParamsCsv(req.fitParamsCsv);

        const N = Math.max(
          shiftParsed.width,
          shiftParsed.height,
          fwhmParsed.width,
          fwhmParsed.height,
          ampParsed.width,
          ampParsed.height,
        );
        const nx = Math.max(1, Math.min(shiftParsed.width, scanTable.nx || shiftParsed.width));
        const ny = Math.max(1, Math.min(shiftParsed.height, scanTable.ny || shiftParsed.height));
        const shiftData = padMapToSquare(shiftParsed, N);
        const fwhmData = padMapToSquare(fwhmParsed, N);
        const ampData = padMapToSquare(ampParsed, N);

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

        const hasBfImage = Boolean(req.bfBmpBuffer);
        let isDarkBfImage = false;
        let bfWidth: number;
        let bfHeight: number;
        let bfRgba: Uint8ClampedArray;
        let inpaintedGray: Uint8Array;
        let detectedFrame = null;
        let centreOk = true;

        if (req.bfBmpBuffer) {
          const bf = decodeBmp(req.bfBmpBuffer);
          bfWidth = bf.width;
          bfHeight = bf.height;
          bfRgba = bf.rgba;
          detectedFrame = detectYellowFrame(bf.rgba, bf.width, bf.height);
          centreOk = detectedFrame
            ? validateFrameCentre(detectedFrame, fitParams.fitCenterX, fitParams.fitCenterY)
            : true;
          inpaintedGray = buildInpaintedGrayscale(bf.rgba, bf.width, bf.height);
          isDarkBfImage = isDarkBrightfieldImage(inpaintedGray);
        } else {
          // Synthesize a clean dark placeholder canvas large enough to hold the fit-centre grid
          const estSide =
            panelPxPerMm !== null && panelPxPerMm > 0 && scanTable.stepMm > 0 && N > 1
              ? Math.max(N + 1, Math.round(scanTable.stepMm * (N - 1) * panelPxPerMm))
              : Math.max(400, N * 8);
          const validFitCenter =
            fitParams.fitCenterX !== null &&
            fitParams.fitCenterY !== null &&
            fitParams.fitCenterX > 0 &&
            fitParams.fitCenterY > 0 &&
            fitParams.fitCenterX <= 4096 &&
            fitParams.fitCenterY <= 4096;
          bfWidth = validFitCenter
            ? Math.max(512, Math.min(4096, Math.ceil(fitParams.fitCenterX! + estSide / 2 + 64)))
            : Math.max(512, Math.min(4096, estSide + 64));
          bfHeight = validFitCenter
            ? Math.max(512, Math.min(4096, Math.ceil(fitParams.fitCenterY! + estSide / 2 + 64)))
            : Math.max(512, Math.min(4096, estSide + 64));
          const pixelCount = bfWidth * bfHeight;
          bfRgba = new Uint8ClampedArray(pixelCount * 4);
          for (let i = 0; i < pixelCount; i++) {
            const p = i * 4;
            bfRgba[p] = 11;
            bfRgba[p + 1] = 18;
            bfRgba[p + 2] = 32;
            bfRgba[p + 3] = 255;
          }
          inpaintedGray = new Uint8Array(pixelCount).fill(16);
        }

        cache.set(req.sliceId, {
          width: bfWidth,
          height: bfHeight,
          inpaintedGray,
          hasUsableBf: hasBfImage && (!isDarkBfImage || detectedFrame !== null),
          N,
          nx,
          ny,
          stepMm: scanTable.stepMm,
          shiftMap: shiftData,
          fwhmMap: fwhmData,
          amplitudeMap: ampData,
        });

        // Copy arrays we keep in worker cache before transferring main-thread copies
        const grayCopy = new Uint8Array(inpaintedGray);
        const shiftCopy = new Float64Array(shiftData);
        const fwhmCopy = new Float64Array(fwhmData);
        const ampCopy = new Float64Array(ampData);

        const transfers: Transferable[] = [
          bfRgba.buffer,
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
              hasBfImage,
              isDarkBfImage,
              width: bfWidth,
              height: bfHeight,
              bfRgba,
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
        const geom = req.mapOnly
          ? (() => {
              const space = buildMapOnlySpace(cached.N);
              return buildGridGeometry(
                space.frame,
                cached.N,
                cached.nx,
                cached.ny,
                space.width,
                space.height,
              );
            })()
          : req.frame
            ? buildGridGeometry(req.frame, cached.N, cached.nx, cached.ny, cached.width, cached.height)
            : null;
        const source: ThresholdSource = req.mapOnly
          ? req.histogramSource && req.histogramSource !== 'brightfield'
            ? req.histogramSource
            : 'shift'
          : (req.histogramSource ?? 'brightfield');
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

        const useScanMaskSpace = Boolean(
          !req.mapOnly && req.frame && isFrameOutsideImage(req.frame, cached.width, cached.height),
        );
        const compactSpace = req.mapOnly || useScanMaskSpace ? buildMapOnlySpace(cached.N) : null;
        const maskWidth = compactSpace ? compactSpace.width : cached.width;
        const maskHeight = compactSpace ? compactSpace.height : cached.height;
        const effectivePxPerMm =
          compactSpace && cached.stepMm > 0 ? compactSpace.cellPx / cached.stepMm : req.pxPerMm;

        const bfGeom =
          req.frame && (cached.hasUsableBf || !req.mapOnly)
            ? buildGridGeometry(req.frame, cached.N, cached.nx, cached.ny, cached.width, cached.height)
            : null;

        const maskGeom = compactSpace
          ? buildGridGeometry(
              compactSpace.frame,
              cached.N,
              cached.nx,
              cached.ny,
              maskWidth,
              maskHeight,
            )
          : bfGeom;

        // Viewer geometry stays in true physical BF pixel coordinates whenever BF is shown,
        // even when an out-of-bounds scan uses compactSpace for full-map mask rasterization.
        const geom = req.mapOnly ? maskGeom : bfGeom;

        const source: ThresholdSource = req.mapOnly
          ? req.histogramSource && req.histogramSource !== 'brightfield'
            ? req.histogramSource
            : 'shift'
          : (req.histogramSource ?? 'brightfield');
        const hist = req.skipHistogram
          ? null
          : computeHistogramForSource(cached, geom, req.cropHistogram, source);

        let regions: Uint8Array | null = null;
        let stats = null;
        let boxPlots = null;
        let foregroundMask: Uint8Array | undefined;
        let backgroundMask: Uint8Array | undefined;
        let hasBackgroundMask = false;

        if (req.ops.length === 0) {
          // Fast path for unselected slices: skip multi-MB mask allocation & coverage integration
          if (geom) {
            regions = buildUnselectedRegions(geom);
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
          if (req.returnMasks) {
            const total = maskWidth * maskHeight;
            foregroundMask = new Uint8Array(total);
            backgroundMask = new Uint8Array(total);
          }
        } else {
          // In compact mask space replayMaskOps reads bfFallback.gray for BF thresholds, never `gray`
          const grayForReplay = compactSpace ? EMPTY_GRAY : cached.inpaintedGray;
          const replayed = replayMaskOps(
            grayForReplay,
            maskWidth,
            maskHeight,
            req.ops,
            effectivePxPerMm,
            maskGeom
              ? {
                  geom: maskGeom,
                  maps: {
                    shift: cached.shiftMap,
                    fwhm: cached.fwhmMap,
                    amplitude: cached.amplitudeMap,
                  },
                  mapOnly: Boolean(compactSpace),
                  bfFallback:
                    compactSpace && bfGeom
                      ? {
                          gray: cached.inpaintedGray,
                          width: cached.width,
                          height: cached.height,
                          geom: bfGeom,
                        }
                      : null,
                }
              : null,
          );
          hasBackgroundMask = replayed.hasBackgroundMask;

          if (maskGeom) {
            if (req.settings.maskDownsampleMode === 'fiji-bilinear') {
              const fgDown = computeBilinearDownsampledMask(
                replayed.foregroundMask,
                maskWidth,
                maskHeight,
                maskGeom,
              );
              const bgDown = replayed.hasBackgroundMask
                ? computeBilinearDownsampledMask(
                    replayed.backgroundMask,
                    maskWidth,
                    maskHeight,
                    maskGeom,
                  )
                : null;
              regions = classifyCellsBilinear(fgDown, maskGeom, req.settings, bgDown);
            } else {
              const fgCov = computeCellCoverage(
                replayed.foregroundMask,
                maskWidth,
                maskHeight,
                maskGeom,
              );
              const bgCov = replayed.hasBackgroundMask
                ? computeCellCoverage(replayed.backgroundMask, maskWidth, maskHeight, maskGeom)
                : null;
              regions = classifyCells(fgCov, maskGeom, req.settings, bgCov);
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

          if (req.returnMasks) {
            foregroundMask = replayed.foregroundMask;
            backgroundMask = replayed.backgroundMask;
          }
        }

        const transfers: Transferable[] = [];
        if (hist) transfers.push(hist.bins.buffer);
        if (regions) transfers.push(regions.buffer);
        if (foregroundMask && backgroundMask) {
          transfers.push(foregroundMask.buffer, backgroundMask.buffer);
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
              backgroundMask,
              maskWidth,
              maskHeight,
              maskAlignedToScan: useScanMaskSpace,
              hasBackgroundMask,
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

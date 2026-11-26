import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildBatchPlan } from './core/batch';
import { buildCellsCsv, buildResultsCsv } from './core/exports';
import { checkScaleAgreement } from './core/frontPanel';
import { frameAtFitCentre, validateFrameCentre } from './core/geometry';
import {
  getLastThreshold,
  getLastThresholdForSource,
  upsertMapThresholdOp,
  upsertThresholdOp,
} from './core/maskOps';
import { discoverAcquisitions, type DiscoveredAcquisition, type InputFileItem } from './core/parsers';
import { parseSession, serializeSession } from './core/session';
import { computeSliceFlags } from './core/statistics';
import { buildOpsFromMapCutoff } from './core/voxel3d';
import {
  APP_VERSION,
  DEFAULT_SLICE_SETTINGS,
  regionCodeToName,
  type ColormapName,
  type FrameRect,
  type GridGeometry,
  type MaskOp,
  type MaskTarget,
  type ObjectPolarity,
  type ParameterKey,
  type Point,
  type RegionCodeValue,
  type ScaleInfo,
  type SessionSliceEntry,
  type SkippedFolder,
  type SliceBoxPlots,
  type SliceFlag,
  type SliceSettings,
  type SliceStats,
  type SliceStatus,
  type ThresholdSource,
} from './core/types';
import { BFViewer, type ViewerTool } from './components/BFViewer';
import { ContextMenu, type ContextMenuItem } from './components/ContextMenu';
import { FrameScalePanels } from './components/FrameScalePanels';
import { HelpModal } from './components/HelpModal';
import { HelpTip } from './components/HelpTip';
import {
  IconCube3D,
  IconFolder,
  IconHelp,
  IconMaps,
  IconSave,
  IconSliders,
  IconStats,
} from './components/Icons';
import { ParameterMaps } from './components/ParameterMaps';
import { ResultsPanel, StatsTabContent } from './components/ResultsPanel';
import { SpectrumModal, type SpectrumPointContext } from './components/SpectrumModal';
import { ToolsPanel } from './components/ToolsPanel';
import { Voxel3DModal } from './components/Voxel3DModal';
import {
  downloadTextFile,
  exportCroppedBfPng,
  exportMaskPng,
  exportOverlayPng,
  exportRegionMapPng,
} from './utils/canvasExports';
import { AnalysisWorkerClient } from './worker/workerClient';

interface SliceRecord {
  id: string;
  folderName: string;
  timestampMs: number;
  suffix: number;
  xAbs: number | null;
  yAbs: number | null;
  zAbs: number | null;
  hasFrontPanel: boolean;
  // Raw loaded data
  width: number;
  height: number;
  bfRgba: Uint8ClampedArray;
  detectedFrame: FrameRect | null;
  frame: FrameRect | null;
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
  excludeMask: Uint8Array | null;
  lastError: string | null;
  analyzing: boolean;
}

function deriveFlagsAndStatus(slice: SliceRecord): { flags: SliceFlag[]; status: SliceStatus } {
  const centreOk = slice.frame
    ? validateFrameCentre(slice.frame, slice.fitCenterX, slice.fitCenterY)
    : true;
  const scaleMismatch = !checkScaleAgreement(
    slice.scaleInfo.effectivePxPerMm,
    slice.frame,
    slice.stepMm,
    slice.N,
  );
  const flags = computeSliceFlags({
    hasFrame: slice.frame !== null,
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
    status = 'background';
  } else {
    status = 'auto';
  }

  return { flags, status };
}

export const App: React.FC = () => {
  const workerRef = useRef<AnalysisWorkerClient | null>(null);
  if (!workerRef.current) {
    workerRef.current = new AnalysisWorkerClient();
  }

  const [slices, setSlices] = useState<SliceRecord[]>([]);
  const [skipped, setSkipped] = useState<SkippedFolder[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [isLoadingFolder, setIsLoadingFolder] = useState(false);
  const [loadProgress, setLoadProgress] = useState<{ done: number; total: number } | null>(null);
  const [isBatchRunning, setIsBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const batchCancelRef = useRef(false);
  const [segmentUntouchedWithOtsu, setSegmentUntouchedWithOtsu] = useState(false);
  const [sessionMessage, setSessionMessage] = useState<string | null>(null);

  // Viewer & tool UI state
  const [tool, setTool] = useState<ViewerTool>('lasso');
  const [maskTarget, setMaskTarget] = useState<MaskTarget>('foreground');
  const [eraseMode, setEraseMode] = useState(false);
  const [brushRadius, setBrushRadius] = useState(14);
  const [cropToScan, setCropToScan] = useState(true);
  const [showMask, setShowMask] = useState(false);
  const [showRegions, setShowRegions] = useState(true);
  const [showCentres, setShowCentres] = useState(false);
  const [colormap, setColormap] = useState<ColormapName>('viridis');
  const [boxPlotParam, setBoxPlotParam] = useState<ParameterKey>('shift');
  const [centerTab, setCenterTab] = useState<'maps' | 'stats' | 'setup'>('maps');
  const [viewerParamMap, setViewerParamMap] = useState<ParameterKey | null>(null);
  const [forceSegmentBrightfield, setForceSegmentBrightfield] = useState(false);
  const [regionOpacity, setRegionOpacity] = useState<number>(0.55);
  const [show3DModal, setShow3DModal] = useState(false);
  const [showHelpModal, setShowHelpModal] = useState(false);
  const [spectrumCell, setSpectrumCell] = useState<{ sliceId: string; i: number; j: number } | null>(
    null,
  );
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    items: ContextMenuItem[];
  } | null>(null);
  const [confirmDialog, setConfirmDialog] = useState<{
    title: string;
    message: string;
    confirmLabel: string;
    onConfirm: () => void;
  } | null>(null);
  const [lockStackScale, setLockStackScale] = useState(true);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2800);
  }, []);
  const [viewerHeight, setViewerHeight] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('bma_viewer_height'));
      if (Number.isFinite(saved) && saved >= 180 && saved <= 760) return saved;
    } catch {
      // ignore storage errors on restricted file:// origins
    }
    return 360;
  });
  const [isResizingViewer, setIsResizingViewer] = useState(false);

  const handleSplitterPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = viewerHeight;
    setIsResizingViewer(true);

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(180, Math.min(760, Math.round(startH + (ev.clientY - startY))));
      setViewerHeight(next);
    };
    const onUp = (ev: PointerEvent) => {
      const finalH = Math.max(180, Math.min(760, Math.round(startH + (ev.clientY - startY))));
      setViewerHeight(finalH);
      setIsResizingViewer(false);
      try {
        localStorage.setItem('bma_viewer_height', String(finalH));
      } catch {
        // ignore
      }
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Keep refs for latest values in async handlers
  const slicesRef = useRef<SliceRecord[]>(slices);
  slicesRef.current = slices;
  const cropToScanRef = useRef(cropToScan);
  cropToScanRef.current = cropToScan;
  const thresholdSource: ThresholdSource =
    viewerParamMap && !forceSegmentBrightfield ? viewerParamMap : 'brightfield';
  const thresholdSourceRef = useRef<ThresholdSource>(thresholdSource);
  thresholdSourceRef.current = thresholdSource;

  const setActiveViewerParamMap = useCallback((next: ParameterKey | null) => {
    setViewerParamMap(next);
    if (next !== null) {
      setForceSegmentBrightfield(false);
    }
  }, []);

  const toggleViewerParamMap = useCallback((param: ParameterKey) => {
    setViewerParamMap((cur) => {
      const next = cur === param ? null : param;
      if (next !== null) {
        setForceSegmentBrightfield(false);
      }
      return next;
    });
  }, []);
  const dragBaseOpsRef = useRef<MaskOp[] | null>(null);
  const previewInFlightRef = useRef(false);
  const pendingPreviewRef = useRef<{
    sliceId: string;
    frame: FrameRect | null;
    ops: MaskOp[];
    settings: SliceSettings;
    pxPerMm: number | null;
  } | null>(null);
  const showMaskRef = useRef(showMask);
  showMaskRef.current = showMask;
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const client = workerRef.current;
    return () => {
      client?.dispose();
    };
  }, []);

  const selectedSlice = useMemo(
    () => slices.find((s) => s.id === selectedId) ?? null,
    [slices, selectedId],
  );

  const selectedIndex = useMemo(
    () => (selectedId ? slices.findIndex((s) => s.id === selectedId) : -1),
    [slices, selectedId],
  );
  const prevSliceWithOps =
    selectedIndex > 0 && slices[selectedIndex - 1]!.ops.length > 0
      ? slices[selectedIndex - 1]!
      : null;

  // Global min/max ranges across all loaded slices for "Lock scale across stack"
  const stackRanges = useMemo(() => {
    const computeRange = (param: ParameterKey): { min: number; max: number } | null => {
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (const s of slices) {
        if (!s.geom) continue;
        const data = s.maps[param];
        for (let j = 0; j < s.geom.ny; j++) {
          for (let i = 0; i < s.geom.nx; i++) {
            const v = data[j * s.geom.N + i]!;
            if (Number.isFinite(v)) {
              if (v < min) min = v;
              if (v > max) max = v;
            }
          }
        }
      }
      return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
    };
    return {
      shift: computeRange('shift'),
      fwhm: computeRange('fwhm'),
      amplitude: computeRange('amplitude'),
    };
  }, [slices]);

  const isBusy = isLoadingFolder || isBatchRunning;
  const anyAnalyzing = useMemo(() => slices.some((s) => s.analyzing), [slices]);

  const updateSliceById = useCallback(
    (id: string, updater: (prev: SliceRecord) => SliceRecord) => {
      setSlices((prev) => prev.map((s) => (s.id === id ? updater(s) : s)));
    },
    [],
  );

  const runAnalyzeForSlice = useCallback(
    async (
      sliceId: string,
      frame: FrameRect | null,
      ops: MaskOp[],
      settings: SliceSettings,
      pxPerMm: number | null,
      cropHist: boolean,
      returnMasks: boolean,
    ) => {
      updateSliceById(sliceId, (s) => ({ ...s, analyzing: true, lastError: null }));
      try {
        const res = await workerRef.current!.analyzeSlice({
          sliceId,
          frame,
          ops,
          settings,
          pxPerMm,
          cropHistogram: cropHist,
          histogramSource: thresholdSourceRef.current,
          returnMasks,
        });
        if (!res) return; // coalesced / superseded
        updateSliceById(sliceId, (s) => ({
          ...s,
          geom: res.geom,
          regions: res.regions,
          stats: res.stats,
          boxPlots: res.boxPlots,
          histogramBins: res.histogramBins ?? s.histogramBins,
          histogramRange: res.histogramRange ?? s.histogramRange,
          histogramSource: res.histogramSource ?? s.histogramSource,
          otsuThreshold: res.otsuThreshold ?? s.otsuThreshold,
          foregroundMask: res.foregroundMask ?? s.foregroundMask,
          excludeMask: res.excludeMask ?? s.excludeMask,
          analyzing: false,
          lastError: null,
        }));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        updateSliceById(sliceId, (s) => ({
          ...s,
          analyzing: false,
          lastError: msg,
        }));
      }
    },
    [updateSliceById],
  );

  // Recompute histogram/mask when selecting a different slice, toggling cropToScan, or switching threshold source
  useEffect(() => {
    if (!selectedSlice || isLoadingFolder) return;
    void runAnalyzeForSlice(
      selectedSlice.id,
      selectedSlice.frame,
      selectedSlice.ops,
      selectedSlice.settings,
      selectedSlice.scaleInfo.effectivePxPerMm,
      cropToScan,
      true,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, cropToScan, thresholdSource]);

  const loadInputFiles = async (fileList: FileList | InputFileItem[]) => {
    if (fileList.length === 0 || isBusy) return;

    setSessionMessage(null);
    const { acquisitions, skipped: skippedFolders } = discoverAcquisitions(fileList);
    setSkipped(skippedFolders);

    if (acquisitions.length === 0) {
      setSlices([]);
      setSelectedId(null);
      return;
    }

    setIsLoadingFolder(true);
    setLoadProgress({ done: 0, total: acquisitions.length });

    try {
      await workerRef.current!.clearAll();
      const loaded: SliceRecord[] = [];
      let prevScale: number | null = null;

      for (let idx = 0; idx < acquisitions.length; idx++) {
        const acq: DiscoveredAcquisition = acquisitions[idx]!;
        const [shiftCsv, fwhmCsv, amplitudeCsv, scanTableCsv, fitParamsCsv, bfBuf, fpBuf] =
          await Promise.all([
            acq.files.shiftMap.text(),
            acq.files.fwhmMap.text(),
            acq.files.amplitudeMap.text(),
            acq.files.scanTable.text(),
            acq.files.fitParams.text(),
            acq.files.bfImage.arrayBuffer(),
            acq.files.frontPanel ? acq.files.frontPanel.arrayBuffer() : Promise.resolve(undefined),
          ]);

        const payload = await workerRef.current!.loadSlice({
          sliceId: acq.id,
          shiftCsv,
          fwhmCsv,
          amplitudeCsv,
          scanTableCsv,
          fitParamsCsv,
          bfBmpBuffer: bfBuf,
          frontPanelBmpBuffer: fpBuf,
        });

        let effectivePxPerMm: number | null = null;
        let source: ScaleInfo['source'] = 'missing';
        if (payload.panelPxPerMm !== null) {
          effectivePxPerMm = payload.panelPxPerMm;
          source = 'panel';
          prevScale = payload.panelPxPerMm;
        } else if (prevScale !== null) {
          effectivePxPerMm = prevScale;
          source = 'fallback';
        }

        const analysis = await workerRef.current!.analyzeSlice({
          sliceId: acq.id,
          frame: payload.detectedFrame,
          ops: [],
          settings: { ...DEFAULT_SLICE_SETTINGS },
          pxPerMm: effectivePxPerMm,
          cropHistogram: cropToScanRef.current,
          histogramSource: thresholdSourceRef.current,
          returnMasks: idx === 0,
        });

        loaded.push({
          id: acq.id,
          folderName: acq.folderName,
          timestampMs: acq.timestampMs,
          suffix: acq.suffix,
          xAbs: acq.xAbs,
          yAbs: acq.yAbs,
          zAbs: acq.zAbs,
          hasFrontPanel: Boolean(acq.files.frontPanel),
          width: payload.width,
          height: payload.height,
          bfRgba: payload.bfRgba,
          detectedFrame: payload.detectedFrame,
          frame: payload.detectedFrame,
          fitCenterX: payload.fitCenterX,
          fitCenterY: payload.fitCenterY,
          laserWavelengthNm: payload.laserWavelengthNm,
          spectraFiles: acq.files.spectraFiles,
          N: payload.N,
          nx: payload.nx,
          ny: payload.ny,
          stepMm: payload.stepMm,
          xValuesMm: payload.xValuesMm,
          yValuesMm: payload.yValuesMm,
          maps: {
            shift: payload.shiftMap,
            fwhm: payload.fwhmMap,
            amplitude: payload.amplitudeMap,
          },
          scaleInfo: {
            panelPxPerMm: payload.panelPxPerMm,
            effectivePxPerMm,
            manualPxPerMm: null,
            source,
            panelCropRgba: payload.panelCropRgba,
            panelCropWidth: payload.panelCropWidth,
            panelCropHeight: payload.panelCropHeight,
            panelRawText: payload.panelRawText,
          },
          ops: [],
          undoStack: [],
          redoStack: [],
          settings: { ...DEFAULT_SLICE_SETTINGS },
          touched: false,
          reviewed: false,
          autoSegmented: false,
          geom: analysis?.geom ?? null,
          regions: analysis?.regions ?? null,
          stats: analysis?.stats ?? null,
          boxPlots: analysis?.boxPlots ?? null,
          histogramBins: analysis?.histogramBins ?? null,
          histogramRange: analysis?.histogramRange ?? { min: 0, max: 255 },
          histogramSource: analysis?.histogramSource ?? thresholdSourceRef.current,
          otsuThreshold: analysis?.otsuThreshold ?? null,
          foregroundMask: analysis?.foregroundMask ?? null,
          excludeMask: analysis?.excludeMask ?? null,
          lastError: null,
          analyzing: false,
        });

        setLoadProgress({ done: idx + 1, total: acquisitions.length });
      }

      setSlices(loaded);
      setSelectedId(loaded[0]?.id ?? null);
    } catch (err) {
      setSessionMessage(`Failed to load folder: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setIsLoadingFolder(false);
      setLoadProgress(null);
    }
  };

  const handleOpenFolder = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (fileList && fileList.length > 0) {
      void loadInputFiles(Array.from(fileList));
    }
    e.target.value = '';
  };

  // Push a new op log onto undo stack & trigger analysis
  const commitOps = useCallback(
    (slice: SliceRecord, nextOps: MaskOp[], opts?: { clearTouched?: boolean; baseOps?: MaskOp[] }) => {
      const prevOps = opts?.baseOps ?? slice.ops;
      updateSliceById(slice.id, (s) => ({
        ...s,
        ops: nextOps,
        undoStack: [...s.undoStack, prevOps],
        redoStack: [],
        touched: opts?.clearTouched ? false : true,
        reviewed: false,
        autoSegmented: false,
      }));
      void runAnalyzeForSlice(
        slice.id,
        slice.frame,
        nextOps,
        slice.settings,
        slice.scaleInfo.effectivePxPerMm,
        cropToScanRef.current,
        true,
      );
    },
    [updateSliceById, runAnalyzeForSlice],
  );

  const drainPreviewQueue = useCallback(async () => {
    if (previewInFlightRef.current) return;
    while (pendingPreviewRef.current) {
      const job = pendingPreviewRef.current;
      pendingPreviewRef.current = null;
      previewInFlightRef.current = true;
      try {
        const res = await workerRef.current!.analyzeSlice({
          sliceId: job.sliceId,
          frame: job.frame,
          ops: job.ops,
          settings: job.settings,
          pxPerMm: job.pxPerMm,
          cropHistogram: cropToScanRef.current,
          returnMasks: showMaskRef.current,
          skipHistogram: true,
        });
        if (res) {
          updateSliceById(job.sliceId, (s) => ({
            ...s,
            geom: res.geom,
            regions: res.regions,
            stats: res.stats,
            boxPlots: res.boxPlots,
            foregroundMask: res.foregroundMask ?? s.foregroundMask,
            excludeMask: res.excludeMask ?? s.excludeMask,
            analyzing: false,
            lastError: null,
          }));
        }
      } catch {
        // ignore transient preview error; commit will surface any real error
      } finally {
        previewInFlightRef.current = false;
      }
    }
  }, [updateSliceById]);

  const applyThresholdOpForSource = useCallback(
    (ops: readonly MaskOp[], t: number, polarity: ObjectPolarity, source: ThresholdSource): MaskOp[] =>
      source === 'brightfield'
        ? upsertThresholdOp(ops, t, polarity)
        : upsertMapThresholdOp(ops, source, t, polarity),
    [],
  );

  const getPolarityForSource = useCallback(
    (settings: SliceSettings, source: ThresholdSource): ObjectPolarity =>
      source === 'brightfield' ? settings.objectPolarity : settings.mapPolarity,
    [],
  );

  const handlePreviewThreshold = useCallback(
    (t: number) => {
      if (!selectedSlice) return;
      if (!dragBaseOpsRef.current) {
        dragBaseOpsRef.current = selectedSlice.ops;
      }
      const source = thresholdSourceRef.current;
      const nextOps = applyThresholdOpForSource(
        dragBaseOpsRef.current,
        t,
        getPolarityForSource(selectedSlice.settings, source),
        source,
      );
      updateSliceById(selectedSlice.id, (s) => ({ ...s, ops: nextOps }));
      pendingPreviewRef.current = {
        sliceId: selectedSlice.id,
        frame: selectedSlice.frame,
        ops: nextOps,
        settings: selectedSlice.settings,
        pxPerMm: selectedSlice.scaleInfo.effectivePxPerMm,
      };
      void drainPreviewQueue();
    },
    [selectedSlice, updateSliceById, drainPreviewQueue, applyThresholdOpForSource, getPolarityForSource],
  );

  const handleCommitThreshold = useCallback(
    (t: number) => {
      if (!selectedSlice) return;
      pendingPreviewRef.current = null;
      const baseOps = dragBaseOpsRef.current ?? selectedSlice.ops;
      dragBaseOpsRef.current = null;
      const source = thresholdSourceRef.current;
      const nextOps = applyThresholdOpForSource(
        baseOps,
        t,
        getPolarityForSource(selectedSlice.settings, source),
        source,
      );
      commitOps(selectedSlice, nextOps, { baseOps });
    },
    [selectedSlice, commitOps, applyThresholdOpForSource, getPolarityForSource],
  );

  const handleAutoOtsu = useCallback(() => {
    if (
      !selectedSlice ||
      selectedSlice.otsuThreshold === null ||
      selectedSlice.histogramSource !== thresholdSourceRef.current
    ) {
      return;
    }
    const source = thresholdSourceRef.current;
    const nextOps = applyThresholdOpForSource(
      selectedSlice.ops,
      selectedSlice.otsuThreshold,
      getPolarityForSource(selectedSlice.settings, source),
      source,
    );
    commitOps(selectedSlice, nextOps);
  }, [selectedSlice, commitOps, applyThresholdOpForSource, getPolarityForSource]);

  const handleClear = useCallback(() => {
    if (!selectedSlice || selectedSlice.ops.length === 0) return;
    commitOps(selectedSlice, [], { clearTouched: true });
    showToast(`Cleared segmentation on ${selectedSlice.id}`);
  }, [selectedSlice, commitOps, showToast]);

  const handleClearStack = useCallback(async () => {
    const targets = slicesRef.current.filter((s) => s.ops.length > 0);
    if (targets.length === 0) return;
    for (const s of targets) {
      updateSliceById(s.id, (prev) => ({
        ...prev,
        ops: [],
        undoStack: [...prev.undoStack, prev.ops],
        redoStack: [],
        touched: false,
        reviewed: false,
        autoSegmented: false,
      }));
      await runAnalyzeForSlice(
        s.id,
        s.frame,
        [],
        s.settings,
        s.scaleInfo.effectivePxPerMm,
        cropToScanRef.current,
        s.id === selectedId,
      );
    }
    showToast(`Cleared segmentation on ${targets.length} slice(s)`);
  }, [updateSliceById, runAnalyzeForSlice, selectedId, showToast]);

  const handleUndo = useCallback(() => {
    if (!selectedSlice || selectedSlice.undoStack.length === 0) return;
    const prevOps = selectedSlice.undoStack[selectedSlice.undoStack.length - 1]!;
    updateSliceById(selectedSlice.id, (s) => ({
      ...s,
      ops: prevOps,
      undoStack: s.undoStack.slice(0, -1),
      redoStack: [...s.redoStack, s.ops],
      reviewed: false,
    }));
    void runAnalyzeForSlice(
      selectedSlice.id,
      selectedSlice.frame,
      prevOps,
      selectedSlice.settings,
      selectedSlice.scaleInfo.effectivePxPerMm,
      cropToScanRef.current,
      true,
    );
  }, [selectedSlice, updateSliceById, runAnalyzeForSlice]);

  const handleRedo = useCallback(() => {
    if (!selectedSlice || selectedSlice.redoStack.length === 0) return;
    const nextOps = selectedSlice.redoStack[selectedSlice.redoStack.length - 1]!;
    updateSliceById(selectedSlice.id, (s) => ({
      ...s,
      ops: nextOps,
      undoStack: [...s.undoStack, s.ops],
      redoStack: s.redoStack.slice(0, -1),
      reviewed: false,
    }));
    void runAnalyzeForSlice(
      selectedSlice.id,
      selectedSlice.frame,
      nextOps,
      selectedSlice.settings,
      selectedSlice.scaleInfo.effectivePxPerMm,
      cropToScanRef.current,
      true,
    );
  }, [selectedSlice, updateSliceById, runAnalyzeForSlice]);

  // Global keyboard shortcuts (Undo/Redo, slice navigation, tools, brush size, overlays, help)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;

      if (e.key === 'F1' || (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        if (!show3DModal && !spectrumCell) {
          e.preventDefault();
          setShowHelpModal((v) => !v);
        }
        return;
      }

      if (show3DModal || spectrumCell || showHelpModal) return;

      const key = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'ArrowUp' || e.key === 'PageUp') {
        if (slicesRef.current.length > 1 && selectedId) {
          e.preventDefault();
          const idx = slicesRef.current.findIndex((s) => s.id === selectedId);
          if (idx > 0) setSelectedId(slicesRef.current[idx - 1]!.id);
        }
      } else if (e.key === 'ArrowDown' || e.key === 'PageDown') {
        if (slicesRef.current.length > 1 && selectedId) {
          e.preventDefault();
          const idx = slicesRef.current.findIndex((s) => s.id === selectedId);
          if (idx >= 0 && idx + 1 < slicesRef.current.length) {
            setSelectedId(slicesRef.current[idx + 1]!.id);
          }
        }
      } else if (key === 'b') {
        setTool('brush');
      } else if (key === 'l') {
        setTool('lasso');
      } else if (key === 'p') {
        setTool('polygon');
      } else if (key === 'e') {
        setTool('eraser');
      } else if (key === 'h') {
        setTool('pan');
      } else if (e.key === '[') {
        setBrushRadius((r) => Math.max(1, r - 2));
      } else if (e.key === ']') {
        setBrushRadius((r) => Math.min(100, r + 2));
      } else if (key === 'm') {
        setShowMask((v) => !v);
      } else if (key === 'r') {
        setShowRegions((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo, handleRedo, selectedId, show3DModal, spectrumCell, showHelpModal]);

  const handleCopyPrevMask = useCallback(() => {
    if (!selectedSlice || !prevSliceWithOps) return;
    const clonedOps: MaskOp[] = JSON.parse(JSON.stringify(prevSliceWithOps.ops));
    commitOps(selectedSlice, clonedOps);
    showToast(`Copied mask from ${prevSliceWithOps.id}`);
  }, [selectedSlice, prevSliceWithOps, commitOps, showToast]);

  const handleCommitStroke = useCallback(
    (points: Point[], radius: number, value: 0 | 1, target: MaskTarget) => {
      if (!selectedSlice) return;
      const op: MaskOp = { type: 'stroke', points, radius, value, target };
      commitOps(selectedSlice, [...selectedSlice.ops, op]);
    },
    [selectedSlice, commitOps],
  );

  const handleCommitPolygon = useCallback(
    (points: Point[], value: 0 | 1, target: MaskTarget) => {
      if (!selectedSlice) return;
      const op: MaskOp = { type: 'polygon', points, value, target };
      commitOps(selectedSlice, [...selectedSlice.ops, op]);
    },
    [selectedSlice, commitOps],
  );

  const handleCommitLasso = useCallback(
    (points: Point[], value: 0 | 1, target: MaskTarget) => {
      if (!selectedSlice) return;
      const op: MaskOp = { type: 'lasso', points, value, target };
      commitOps(selectedSlice, [...selectedSlice.ops, op]);
    },
    [selectedSlice, commitOps],
  );

  const handleChangeObjectPolarity = (polarity: ObjectPolarity) => {
    if (!selectedSlice) return;
    const source = thresholdSourceRef.current;
    const nextSettings: SliceSettings =
      source === 'brightfield'
        ? { ...selectedSlice.settings, objectPolarity: polarity }
        : { ...selectedSlice.settings, mapPolarity: polarity };
    const lastThresh = getLastThresholdForSource(selectedSlice.ops, source);
    const nextOps =
      lastThresh !== null
        ? applyThresholdOpForSource(selectedSlice.ops, lastThresh, polarity, source)
        : selectedSlice.ops;

    updateSliceById(selectedSlice.id, (s) => ({
      ...s,
      settings: nextSettings,
      ops: nextOps,
      reviewed: false,
    }));
    void runAnalyzeForSlice(
      selectedSlice.id,
      selectedSlice.frame,
      nextOps,
      nextSettings,
      selectedSlice.scaleInfo.effectivePxPerMm,
      cropToScanRef.current,
      true,
    );
  };

  const handleChangeSettings = (patch: Partial<SliceSettings>) => {
    if (!selectedSlice) return;
    const nextSettings = { ...selectedSlice.settings, ...patch };
    updateSliceById(selectedSlice.id, (s) => ({ ...s, settings: nextSettings }));
    void runAnalyzeForSlice(
      selectedSlice.id,
      selectedSlice.frame,
      selectedSlice.ops,
      nextSettings,
      selectedSlice.scaleInfo.effectivePxPerMm,
      cropToScanRef.current,
      true,
    );
  };

  const handleApplySettingsToAllUntouched = async () => {
    if (!selectedSlice) return;
    const tpl = selectedSlice.settings;
    const targets = slicesRef.current.filter((s) => !s.touched && s.id !== selectedSlice.id);
    for (const s of targets) {
      const nextSettings: SliceSettings = { ...tpl };
      updateSliceById(s.id, (prev) => ({ ...prev, settings: nextSettings }));
      await runAnalyzeForSlice(
        s.id,
        s.frame,
        s.ops,
        nextSettings,
        s.scaleInfo.effectivePxPerMm,
        cropToScanRef.current,
        false,
      );
    }
    showToast(`Applied settings to ${targets.length} untouched slice(s)`);
  };

  const handleChangeFrame = (nextFrame: FrameRect) => {
    if (!selectedSlice) return;
    updateSliceById(selectedSlice.id, (s) => ({ ...s, frame: nextFrame, reviewed: false }));
    void runAnalyzeForSlice(
      selectedSlice.id,
      nextFrame,
      selectedSlice.ops,
      selectedSlice.settings,
      selectedSlice.scaleInfo.effectivePxPerMm,
      cropToScanRef.current,
      true,
    );
  };

  const handlePlaceAtFitCentre = () => {
    if (!selectedSlice || selectedSlice.fitCenterX === null || selectedSlice.fitCenterY === null) {
      return;
    }
    const existingSide = selectedSlice.frame
      ? selectedSlice.frame.right - selectedSlice.frame.left
      : selectedSlice.scaleInfo.effectivePxPerMm && selectedSlice.stepMm > 0
        ? Math.round(
            selectedSlice.stepMm * (selectedSlice.N - 1) * selectedSlice.scaleInfo.effectivePxPerMm,
          )
        : 400;
    const next = frameAtFitCentre(selectedSlice.fitCenterX, selectedSlice.fitCenterY, existingSide);
    handleChangeFrame(next);
  };

  const handleSetManualScale = (pxPerMm: number) => {
    if (!selectedSlice) return;
    updateSliceById(selectedSlice.id, (s) => ({
      ...s,
      scaleInfo: {
        ...s.scaleInfo,
        manualPxPerMm: pxPerMm,
        effectivePxPerMm: pxPerMm,
        source: 'manual',
      },
    }));
    void runAnalyzeForSlice(
      selectedSlice.id,
      selectedSlice.frame,
      selectedSlice.ops,
      selectedSlice.settings,
      pxPerMm,
      cropToScanRef.current,
      true,
    );
  };

  // Batch processing (Section 8)
  const handleRunBatch = async () => {
    if (isBusy || slicesRef.current.length === 0) return;
    setIsBatchRunning(true);
    batchCancelRef.current = false;

    const currentSlices = slicesRef.current;
    const templateSettings = selectedSlice?.settings ?? DEFAULT_SLICE_SETTINGS;
    const plan = buildBatchPlan(
      currentSlices.map((s) => ({
        id: s.id,
        ops: s.ops,
        touched: s.touched,
        settings: s.settings,
      })),
      {
        segmentUntouchedWithOtsu,
        templateSettings,
      },
    );

    setBatchProgress({ done: 0, total: plan.length });

    for (let i = 0; i < plan.length; i++) {
      if (batchCancelRef.current) break;
      const item = plan[i]!;
      const s = slicesRef.current.find((x) => x.id === item.id);
      if (!s) continue;

      try {
        let nextOps = s.ops;
        let autoSegmented = s.autoSegmented;

        if (item.runOtsu) {
          const batchSource = thresholdSourceRef.current;
          const otsu = await workerRef.current!.computeOtsu(
            s.id,
            s.frame,
            cropToScanRef.current,
            batchSource,
          );
          nextOps =
            batchSource === 'brightfield'
              ? [{ type: 'threshold', threshold: otsu.otsuThreshold, object: item.objectPolarity }]
              : [
                  {
                    type: 'mapThreshold',
                    param: batchSource,
                    threshold: otsu.otsuThreshold,
                    object: item.mapPolarity,
                  },
                ];
          autoSegmented = true;
        }

        const res = await workerRef.current!.analyzeSlice({
          sliceId: s.id,
          frame: s.frame,
          ops: nextOps,
          settings: item.settings,
          pxPerMm: s.scaleInfo.effectivePxPerMm,
          cropHistogram: cropToScanRef.current,
          histogramSource: thresholdSourceRef.current,
          returnMasks: s.id === selectedId,
        });

        if (res) {
          updateSliceById(s.id, (prev) => ({
            ...prev,
            ops: nextOps,
            settings: item.settings,
            autoSegmented,
            geom: res.geom,
            regions: res.regions,
            stats: res.stats,
            boxPlots: res.boxPlots,
            histogramBins: res.histogramBins ?? prev.histogramBins,
            histogramRange: res.histogramRange ?? prev.histogramRange,
            histogramSource: res.histogramSource ?? prev.histogramSource,
            otsuThreshold: res.otsuThreshold ?? prev.otsuThreshold,
            foregroundMask: res.foregroundMask ?? prev.foregroundMask,
            excludeMask: res.excludeMask ?? prev.excludeMask,
            lastError: null,
            analyzing: false,
          }));
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        updateSliceById(s.id, (prev) => ({ ...prev, lastError: msg, analyzing: false }));
      }

      setBatchProgress({ done: i + 1, total: plan.length });
    }

    setIsBatchRunning(false);
  };

  const handleApply3DCutoffTo2D = async (
    param: ParameterKey,
    threshold: number,
    keepHigher: boolean,
  ) => {
    setShow3DModal(false);
    const currentSlices = slicesRef.current;
    for (const s of currentSlices) {
      if (!s.geom) continue;
      const nextOps = buildOpsFromMapCutoff(s.geom, s.maps[param], threshold, keepHigher);
      updateSliceById(s.id, (prev) => ({
        ...prev,
        ops: nextOps,
        undoStack: [...prev.undoStack, prev.ops],
        redoStack: [],
        touched: true,
        reviewed: false,
        autoSegmented: false,
      }));
      await runAnalyzeForSlice(
        s.id,
        s.frame,
        nextOps,
        s.settings,
        s.scaleInfo.effectivePxPerMm,
        cropToScanRef.current,
        s.id === selectedId,
      );
    }
    showToast(`Applied 3D ${param} cutoff to ${currentSlices.length} slices`);
  };

  // Review queue (flagged slices)
  const sliceMeta = useMemo(() => {
    const map = new Map<string, { flags: SliceFlag[]; status: SliceStatus }>();
    for (const s of slices) {
      map.set(s.id, deriveFlagsAndStatus(s));
    }
    return map;
  }, [slices]);

  const flaggedIds = useMemo(
    () => slices.filter((s) => sliceMeta.get(s.id)?.status === 'flagged').map((s) => s.id),
    [slices, sliceMeta],
  );

  const stepReviewQueue = (dir: -1 | 1) => {
    if (flaggedIds.length === 0) return;
    const curIdx = selectedId ? flaggedIds.indexOf(selectedId) : -1;
    const nextIdx =
      curIdx === -1
        ? 0
        : (curIdx + dir + flaggedIds.length) % flaggedIds.length;
    setSelectedId(flaggedIds[nextIdx]!);
  };

  const handleMarkReviewed = () => {
    if (!selectedSlice) return;
    updateSliceById(selectedSlice.id, (s) => ({ ...s, reviewed: true }));
  };

  // Session open / save
  const handleSaveSession = () => {
    const map: Record<string, SessionSliceEntry> = {};
    for (const s of slices) {
      const entry: SessionSliceEntry = { ops: s.ops, settings: s.settings };
      if (s.frame && (!s.detectedFrame || JSON.stringify(s.frame) !== JSON.stringify(s.detectedFrame))) {
        entry.frame = s.frame;
      }
      map[s.id] = entry;
    }
    downloadTextFile(serializeSession(map), 'brillouin_session.json', 'application/json');
    showToast(`Saved session (${slices.length} slices)`);
  };

  const handleOpenSession = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setSessionMessage(null);
    try {
      const text = await file.text();
      const session = parseSession(text);
      let restored = 0;

      for (const s of slicesRef.current) {
        const entry = session.slices[s.id];
        if (!entry) continue;
        restored++;
        const nextFrame = entry.frame ?? s.frame;
        updateSliceById(s.id, (prev) => ({
          ...prev,
          ops: entry.ops,
          settings: entry.settings,
          frame: nextFrame,
          undoStack: [],
          redoStack: [],
          touched: entry.ops.length > 0,
          reviewed: false,
        }));
        await runAnalyzeForSlice(
          s.id,
          nextFrame,
          entry.ops,
          entry.settings,
          s.scaleInfo.effectivePxPerMm,
          cropToScanRef.current,
          s.id === selectedId,
        );
      }

      setSessionMessage(`Session restored for ${restored} matching slice(s).`);
    } catch (err) {
      setSessionMessage(err instanceof Error ? err.message : String(err));
    }
  };

  // Exports
  const handleExportResultsCsv = () => {
    const csv = buildResultsCsv(
      slices.map((s) => ({
        acquisition: s.id,
        zAbs: s.zAbs,
        stats: s.stats,
        settings: s.settings,
        threshold: getLastThreshold(s.ops),
        imageScalePxPerMm: s.scaleInfo.effectivePxPerMm,
        flags: sliceMeta.get(s.id)?.flags ?? [],
        reviewed: s.reviewed,
      })),
    );
    downloadTextFile(csv, 'results.csv');
    showToast(`Exported results.csv (${slices.length} slices)`);
  };

  const handleExportCellsCsv = () => {
    if (!selectedSlice || !selectedSlice.geom || !selectedSlice.regions) return;
    const csv = buildCellsCsv({
      acquisition: selectedSlice.id,
      geom: selectedSlice.geom,
      stepMm: selectedSlice.stepMm,
      xValuesMm: selectedSlice.xValuesMm,
      yValuesMm: selectedSlice.yValuesMm,
      regions: selectedSlice.regions,
      shift: selectedSlice.maps.shift,
      fwhm: selectedSlice.maps.fwhm,
      amplitude: selectedSlice.maps.amplitude,
    });
    downloadTextFile(csv, 'cells.csv');
    showToast(`Exported cells.csv (${selectedSlice.id})`);
  };

  const openSpectrumAtCell = useCallback(
    (slice: SliceRecord, i: number, j: number) => {
      if (!slice.geom) return;
      const pointId = j * slice.geom.nx + i;
      if (!slice.spectraFiles.has(pointId)) {
        showToast(`No spectrum file found for Cell (${i}, ${j}) [ID #${pointId}]`);
        return;
      }
      setSpectrumCell({ sliceId: slice.id, i, j });
    },
    [showToast],
  );

  const requestClearSliceConfirm = useCallback(() => {
    if (!selectedSlice || selectedSlice.ops.length === 0) return;
    setConfirmDialog({
      title: 'Clear slice segmentation',
      message: `Clear the current segmentation on "${selectedSlice.id}"? This resets the slice to all background (undoable with Ctrl+Z).`,
      confirmLabel: 'Clear slice',
      onConfirm: () => {
        setConfirmDialog(null);
        handleClear();
      },
    });
  }, [selectedSlice, handleClear]);

  const requestClearStackConfirm = useCallback(() => {
    const segmentedCount = slicesRef.current.filter((s) => s.ops.length > 0).length;
    if (segmentedCount === 0) return;
    setConfirmDialog({
      title: 'Clear stack segmentation',
      message: `Clear the segmentation on all ${segmentedCount} segmented slice(s) in this stack? Every slice will be reset to all background (undoable per slice with Ctrl+Z).`,
      confirmLabel: 'Clear stack',
      onConfirm: () => {
        setConfirmDialog(null);
        void handleClearStack();
      },
    });
  }, [handleClearStack]);

  const openViewerContextMenu = useCallback(
    (e: React.MouseEvent, cell: { i: number; j: number } | null) => {
      if (!selectedSlice) return;
      const hasStackSeg = slicesRef.current.some((s) => s.ops.length > 0);
      const items: ContextMenuItem[] = [];
      if (cell && selectedSlice.geom) {
        const pointId = cell.j * selectedSlice.geom.nx + cell.i;
        const hasFile = selectedSlice.spectraFiles.has(pointId);
        items.push({
          label: hasFile
            ? `Inspect spectrum — Cell (${cell.i}, ${cell.j}) [#${pointId}]`
            : `No spectrum for Cell (${cell.i}, ${cell.j})`,
          disabled: !hasFile,
          onClick: () => openSpectrumAtCell(selectedSlice, cell.i, cell.j),
        });
      }
      items.push(
        {
          label: viewerParamMap ? 'Return to Brightfield image' : 'Show Shift map in viewer',
          dividerBefore: items.length > 0,
          disabled: !selectedSlice.geom,
          onClick: () => setActiveViewerParamMap(viewerParamMap ? null : 'shift'),
        },
        {
          label: 'Show FWHM map in viewer',
          disabled: !selectedSlice.geom,
          onClick: () => setActiveViewerParamMap('fwhm'),
        },
        {
          label: 'Show Amplitude map in viewer',
          disabled: !selectedSlice.geom,
          onClick: () => setActiveViewerParamMap('amplitude'),
        },
        {
          label: cropToScan ? 'Disable crop to scan area' : 'Crop to scan area',
          dividerBefore: true,
          onClick: () => setCropToScan((v) => !v),
        },
        {
          label: showRegions ? 'Hide regions overlay' : 'Show regions overlay',
          onClick: () => setShowRegions((v) => !v),
        },
        {
          label: showMask ? 'Hide mask overlay' : 'Show mask overlay',
          onClick: () => setShowMask((v) => !v),
        },
        {
          label: 'Clear segmentation (slice)…',
          dividerBefore: true,
          disabled: selectedSlice.ops.length === 0,
          onClick: requestClearSliceConfirm,
        },
        {
          label: 'Clear segmentation (stack)…',
          disabled: !hasStackSeg,
          onClick: requestClearStackConfirm,
        },
      );
      if (slicesRef.current.length >= 2) {
        items.push({
          label: 'Open 3D Explorer…',
          dividerBefore: true,
          onClick: () => setShow3DModal(true),
        });
      }
      setContextMenu({ x: e.clientX, y: e.clientY, items });
    },
    [
      selectedSlice,
      viewerParamMap,
      cropToScan,
      showRegions,
      showMask,
      openSpectrumAtCell,
      requestClearSliceConfirm,
      requestClearStackConfirm,
    ],
  );

  const openMapCellContextMenu = useCallback(
    (e: React.MouseEvent, param: ParameterKey, i: number, j: number) => {
      if (!selectedSlice || !selectedSlice.geom) return;
      const pointId = j * selectedSlice.geom.nx + i;
      const hasFile = selectedSlice.spectraFiles.has(pointId);
      const hasStackSeg = slicesRef.current.some((s) => s.ops.length > 0);
      const paramLabel = param === 'shift' ? 'Shift' : param === 'fwhm' ? 'FWHM' : 'Amplitude';
      const items: ContextMenuItem[] = [
        {
          label: hasFile
            ? `Inspect spectrum — Cell (${i}, ${j}) [#${pointId}]`
            : `No spectrum for Cell (${i}, ${j})`,
          disabled: !hasFile,
          onClick: () => openSpectrumAtCell(selectedSlice, i, j),
        },
        {
          label:
            viewerParamMap === param
              ? 'Return to Brightfield in viewer'
              : `Maximize ${paramLabel} map in viewer`,
          dividerBefore: true,
          onClick: () => toggleViewerParamMap(param),
        },
        {
          label: 'Clear segmentation (slice)…',
          dividerBefore: true,
          disabled: selectedSlice.ops.length === 0,
          onClick: requestClearSliceConfirm,
        },
        {
          label: 'Clear segmentation (stack)…',
          disabled: !hasStackSeg,
          onClick: requestClearStackConfirm,
        },
      ];
      if (slicesRef.current.length >= 2) {
        items.push({
          label: 'Open 3D Explorer…',
          dividerBefore: true,
          onClick: () => setShow3DModal(true),
        });
      }
      setContextMenu({ x: e.clientX, y: e.clientY, items });
    },
    [
      selectedSlice,
      viewerParamMap,
      openSpectrumAtCell,
      requestClearSliceConfirm,
      requestClearStackConfirm,
    ],
  );

  const activeSpectrumContext = useMemo((): {
    point: SpectrumPointContext;
    canStep: { left: boolean; right: boolean; up: boolean; down: boolean };
  } | null => {
    if (!spectrumCell) return null;
    const s = slices.find((x) => x.id === spectrumCell.sliceId);
    if (!s || !s.geom) return null;
    const { i, j } = spectrumCell;
    const { N, nx, ny } = s.geom;
    const pointId = j * nx + i;
    const file = s.spectraFiles.get(pointId);
    if (!file) return null;

    const idx = j * N + i;
    const xUm =
      i < s.xValuesMm.length
        ? s.xValuesMm[i]! * 1000
        : ((s.xValuesMm[0] ?? 0) + i * s.stepMm) * 1000;
    const yUm =
      j < s.yValuesMm.length
        ? s.yValuesMm[j]! * 1000
        : ((s.yValuesMm[0] ?? 0) + j * s.stepMm) * 1000;
    const regionName = regionCodeToName(((s.regions?.[idx] ?? 3) as RegionCodeValue));

    const hasNeighbor = (ni: number, nj: number) =>
      ni >= 0 && ni < nx && nj >= 0 && nj < ny && s.spectraFiles.has(nj * nx + ni);

    return {
      point: {
        sliceId: s.id,
        cellI: i,
        cellJ: j,
        pointId,
        nx,
        ny,
        xUm,
        yUm,
        zUm: s.zAbs,
        regionName,
        mapShift: s.maps.shift[idx]!,
        mapFwhm: s.maps.fwhm[idx]!,
        mapAmplitude: s.maps.amplitude[idx]!,
        laserWavelengthNm: s.laserWavelengthNm,
        file,
      },
      canStep: {
        left: hasNeighbor(i - 1, j),
        right: hasNeighbor(i + 1, j),
        up: hasNeighbor(i, j - 1),
        down: hasNeighbor(i, j + 1),
      },
    };
  }, [spectrumCell, slices]);

  const selectedMeta = selectedSlice ? sliceMeta.get(selectedSlice.id) : null;

  const summaryRows = useMemo(
    () =>
      slices.map((s) => ({
        id: s.id,
        timestampMs: s.timestampMs,
        suffix: s.suffix,
        zAbs: s.zAbs,
        status: sliceMeta.get(s.id)?.status ?? 'background',
        stats: s.stats,
      })),
    [slices, sliceMeta],
  );

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-brand">
          <h1>Brillouin Map Analyzer</h1>
          <span className="version-tag">v{APP_VERSION}</span>
          {sessionMessage && <span className="muted">{sessionMessage}</span>}
        </div>
        <div className="header-actions">
          <label className={`file-btn primary${isBusy ? ' disabled' : ''}`}>
            <IconFolder /> Open folder
            <input
              ref={folderInputRef}
              type="file"
              // @ts-expect-error webkitdirectory is standard in Chromium/Edge
              webkitdirectory=""
              directory=""
              multiple
              disabled={isBusy}
              style={{ display: 'none' }}
              onChange={handleOpenFolder}
            />
          </label>
          <label className={`file-btn${isBusy || slices.length === 0 ? ' disabled' : ''}`}>
            <IconFolder /> Open session…
            <input
              type="file"
              accept=".json,application/json"
              disabled={isBusy || slices.length === 0}
              style={{ display: 'none' }}
              onChange={handleOpenSession}
            />
          </label>
          <button
            type="button"
            disabled={isBusy || slices.length < 2}
            title={
              slices.length < 2
                ? 'Load at least 2 slices to open the 3D Voxel Explorer'
                : 'Explore loaded z-stack in 3D'
            }
            onClick={() => setShow3DModal(true)}
          >
            <IconCube3D /> 3D Explorer
          </button>
          <button
            type="button"
            disabled={isBusy || anyAnalyzing || slices.length === 0}
            onClick={handleSaveSession}
          >
            <IconSave /> Save session
          </button>
          <button
            type="button"
            aria-label="Open Help guide"
            title="User guide & keyboard shortcuts (F1 or ?)"
            onClick={() => setShowHelpModal(true)}
          >
            <IconHelp /> Help
          </button>
        </div>
      </header>

      <main className="workspace-grid">
        {/* Left Column: Slices, Batch, Review Queue, Skipped */}
        <aside className="left-col">
          <div className="panel">
            <div className="panel-title">
              <span>Slices ({slices.length})</span>
              {loadProgress && (
                <span className="mono muted">
                  {loadProgress.done}/{loadProgress.total}
                </span>
              )}
            </div>

            {loadProgress && (
              <div className="progress-track" style={{ marginBottom: 8 }}>
                <div
                  className="progress-fill"
                  style={{ width: `${(loadProgress.done / Math.max(1, loadProgress.total)) * 100}%` }}
                />
              </div>
            )}

            <div className="slice-list">
              {slices.length === 0 ? (
                <div className="muted">No slices loaded</div>
              ) : (
                slices.map((s) => {
                  const m = sliceMeta.get(s.id)!;
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className={`slice-item${s.id === selectedId ? ' selected' : ''}`}
                      onClick={() => setSelectedId(s.id)}
                    >
                      <div className="slice-item-top">
                        <span className="slice-name" title={s.id}>
                          {s.id}
                        </span>
                        <span className={`pill pill-${m.status}`}>{m.status}</span>
                      </div>
                      <div className="slice-meta mono">
                        <span>Z: {s.zAbs !== null ? `${s.zAbs.toFixed(1)} µm` : '—'}</span>
                        <span>
                          {m.flags.length > 0 ? `${m.flags.length} flag${m.flags.length > 1 ? 's' : ''}` : ''}
                        </span>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="panel-title">
              <span className="title-with-help">
                Batch Processing
                <HelpTip title="Batch Processing">
                  Re-analyzes every loaded slice and propagates your active slice&apos;s settings to
                  all <strong>untouched</strong> slices. Manually edited slices are never
                  overwritten. When Otsu is checked, untouched slices are auto-segmented on the
                  currently active threshold source (Brightfield or maximized Brillouin map).
                </HelpTip>
              </span>
            </div>
            <label className="check-row">
              <input
                type="checkbox"
                checked={segmentUntouchedWithOtsu}
                disabled={isBusy}
                onChange={(e) => setSegmentUntouchedWithOtsu(e.target.checked)}
              />
              Segment untouched slices with Otsu
            </label>
            {segmentUntouchedWithOtsu && (
              <div className="muted" style={{ fontSize: 11, marginTop: -4 }}>
                Otsu target:{' '}
                <span className="mono" style={{ color: 'var(--text-primary)' }}>
                  {thresholdSource === 'brightfield'
                    ? 'Brightfield'
                    : thresholdSource === 'shift'
                      ? 'Shift map'
                      : thresholdSource === 'fwhm'
                        ? 'FWHM map'
                        : 'Amplitude map'}
                </span>
              </div>
            )}
            <div className="btn-row">
              <button
                type="button"
                className="primary"
                style={{ flex: 1 }}
                disabled={isBusy || slices.length === 0}
                onClick={handleRunBatch}
              >
                Run batch
              </button>
              <button
                type="button"
                className="danger"
                disabled={!isBatchRunning}
                onClick={() => {
                  batchCancelRef.current = true;
                }}
              >
                Cancel
              </button>
            </div>
            {batchProgress && (
              <div>
                <div className="muted mono">
                  {batchProgress.done} / {batchProgress.total}
                </div>
                <div className="progress-track">
                  <div
                    className="progress-fill"
                    style={{
                      width: `${(batchProgress.done / Math.max(1, batchProgress.total)) * 100}%`,
                    }}
                  />
                </div>
              </div>
            )}
          </div>

          <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="panel-title">
              <span className="title-with-help">
                Review Queue
                <HelpTip title="Review Queue">
                  Steps through slices that raised automatic quality flags (such as missing scan
                  frame, scale mismatch, or empty/low-N regions). Click <em>Mark reviewed</em> once
                  you have verified a slice to clear it from the queue.
                </HelpTip>
              </span>
              <span className="mono muted">{flaggedIds.length} flagged</span>
            </div>
            <div className="btn-row">
              <button
                type="button"
                className="small"
                style={{ flex: 1 }}
                disabled={flaggedIds.length === 0}
                onClick={() => stepReviewQueue(-1)}
              >
                Previous
              </button>
              <button
                type="button"
                className="small"
                style={{ flex: 1 }}
                disabled={flaggedIds.length === 0}
                onClick={() => stepReviewQueue(1)}
              >
                Next
              </button>
            </div>
            <button
              type="button"
              className="small"
              disabled={!selectedSlice || selectedSlice.reviewed}
              onClick={handleMarkReviewed}
            >
              Mark reviewed
            </button>
          </div>

          {skipped.length > 0 && (
            <div className="panel">
              <div className="panel-title">
                <span>Skipped ({skipped.length})</span>
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {skipped.map((sk) => (
                  <div key={sk.name} className="muted" style={{ fontSize: 11 }}>
                    <span className="mono" style={{ color: 'var(--text-primary)' }}>
                      {sk.name}
                    </span>
                    : {sk.reason}
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>

        {/* Centre Column: Viewer + Frame / Image Scale / Segmentation */}
        <section className="center-col">
          <BFViewer
            bfRgba={selectedSlice?.bfRgba ?? null}
            width={selectedSlice?.width ?? 0}
            height={selectedSlice?.height ?? 0}
            frame={selectedSlice?.frame ?? null}
            geom={selectedSlice?.geom ?? null}
            regions={selectedSlice?.regions ?? null}
            maps={selectedSlice?.maps ?? null}
            foregroundMask={selectedSlice?.foregroundMask ?? null}
            excludeMask={selectedSlice?.excludeMask ?? null}
            tool={tool}
            maskTarget={maskTarget}
            eraseMode={eraseMode}
            brushRadius={brushRadius}
            cropToScan={cropToScan}
            showMask={showMask}
            showRegions={showRegions}
            showCentres={showCentres}
            viewerHeight={viewerHeight}
            activeParamMap={viewerParamMap}
            activeParamData={
              viewerParamMap && selectedSlice ? selectedSlice.maps[viewerParamMap] : null
            }
            activeParamRange={
              viewerParamMap && lockStackScale ? stackRanges[viewerParamMap] : null
            }
            colormap={colormap}
            regionOpacity={regionOpacity}
            isBusy={isBusy}
            onChangeRegionOpacity={setRegionOpacity}
            onCloseParamMap={() => setActiveViewerParamMap(null)}
            onViewerContextMenu={openViewerContextMenu}
            onRequestOpenFolder={() => folderInputRef.current?.click()}
            onDropFiles={(items) => void loadInputFiles(items)}
            onToggleCropToScan={() => setCropToScan((v) => !v)}
            onToggleShowMask={() => setShowMask((v) => !v)}
            onToggleShowRegions={() => setShowRegions((v) => !v)}
            onToggleShowCentres={() => setShowCentres((v) => !v)}
            onCommitStroke={handleCommitStroke}
            onCommitPolygon={handleCommitPolygon}
            onCommitLasso={handleCommitLasso}
          />

          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="Resize viewer height"
            title="Drag to resize viewer height (double-click to reset)"
            className={`center-splitter${isResizingViewer ? ' dragging' : ''}`}
            onPointerDown={handleSplitterPointerDown}
            onDoubleClick={() => {
              setViewerHeight(360);
              try {
                localStorage.setItem('bma_viewer_height', '360');
              } catch {
                // ignore
              }
            }}
          >
            <div className="center-splitter-bar" />
          </div>

          {/* Tabbed real-time feedback deck directly below the BF viewer */}
          <div className="panel">
            <div className="tab-bar" role="tablist" aria-label="Analysis views">
              <button
                type="button"
                role="tab"
                aria-selected={centerTab === 'maps'}
                className={`tab-btn${centerTab === 'maps' ? ' active' : ''}`}
                onClick={() => setCenterTab('maps')}
              >
                <IconMaps size={13} /> Maps
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={centerTab === 'stats'}
                className={`tab-btn${centerTab === 'stats' ? ' active' : ''}`}
                onClick={() => setCenterTab('stats')}
              >
                <IconStats size={13} /> Stats
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={centerTab === 'setup'}
                className={`tab-btn${centerTab === 'setup' ? ' active' : ''}`}
                onClick={() => setCenterTab('setup')}
              >
                <IconSliders size={13} /> Image Setup
                {(selectedMeta?.flags.length ?? 0) > 0 && (
                  <span className="tab-badge">{selectedMeta!.flags.length}</span>
                )}
              </button>
            </div>

            {centerTab === 'maps' && (
              <ParameterMaps
                maps={selectedSlice?.maps ?? null}
                geom={selectedSlice?.geom ?? null}
                regions={selectedSlice?.regions ?? null}
                colormap={colormap}
                maximizedParam={viewerParamMap}
                hasMultipleSlices={slices.length > 1}
                lockStackScale={lockStackScale}
                stackRanges={stackRanges}
                onToggleLockStackScale={() => setLockStackScale((v) => !v)}
                onChangeColormap={setColormap}
                onMaximizeParam={toggleViewerParamMap}
                onContextMenuCell={openMapCellContextMenu}
              />
            )}

            {centerTab === 'stats' && (
              <StatsTabContent
                hasSelectedSlice={Boolean(selectedSlice)}
                isComputing={isBusy || anyAnalyzing}
                lastError={selectedSlice?.lastError ?? null}
                geom={selectedSlice?.geom ?? null}
                stats={selectedSlice?.stats ?? null}
                boxPlots={selectedSlice?.boxPlots ?? null}
                boxPlotParam={boxPlotParam}
                onChangeBoxPlotParam={setBoxPlotParam}
                onRetry={() => {
                  if (!selectedSlice) return;
                  void runAnalyzeForSlice(
                    selectedSlice.id,
                    selectedSlice.frame,
                    selectedSlice.ops,
                    selectedSlice.settings,
                    selectedSlice.scaleInfo.effectivePxPerMm,
                    cropToScanRef.current,
                    true,
                  );
                }}
              />
            )}

            {centerTab === 'setup' && (
              <FrameScalePanels
                frame={selectedSlice?.frame ?? null}
                detectedFrame={selectedSlice?.detectedFrame ?? null}
                fitCenterX={selectedSlice?.fitCenterX ?? null}
                fitCenterY={selectedSlice?.fitCenterY ?? null}
                N={selectedSlice?.N ?? 0}
                nx={selectedSlice?.nx ?? 0}
                ny={selectedSlice?.ny ?? 0}
                stepMm={selectedSlice?.stepMm ?? 0}
                scaleInfo={
                  selectedSlice?.scaleInfo ?? {
                    panelPxPerMm: null,
                    effectivePxPerMm: null,
                    manualPxPerMm: null,
                    source: 'missing',
                  }
                }
                opCount={selectedSlice?.ops.length ?? 0}
                status={selectedMeta?.status ?? 'background'}
                flags={selectedMeta?.flags ?? []}
                disabled={!selectedSlice || isBusy}
                onChangeFrame={handleChangeFrame}
                onPlaceAtFitCentre={handlePlaceAtFitCentre}
                onResetFrame={() => {
                  if (selectedSlice?.detectedFrame) handleChangeFrame(selectedSlice.detectedFrame);
                }}
                onSetManualScale={handleSetManualScale}
              />
            )}
          </div>
        </section>

        {/* Right Column: Tools */}
        <ToolsPanel
          hasSlice={Boolean(selectedSlice)}
          disabled={isBusy}
          settings={selectedSlice?.settings ?? DEFAULT_SLICE_SETTINGS}
          histogramBins={
            selectedSlice && selectedSlice.histogramSource === thresholdSource
              ? selectedSlice.histogramBins
              : null
          }
          histogramRange={
            selectedSlice && selectedSlice.histogramSource === thresholdSource
              ? selectedSlice.histogramRange
              : null
          }
          otsuThreshold={
            selectedSlice && selectedSlice.histogramSource === thresholdSource
              ? selectedSlice.otsuThreshold
              : null
          }
          currentThreshold={
            selectedSlice ? getLastThresholdForSource(selectedSlice.ops, thresholdSource) : null
          }
          thresholdSource={thresholdSource}
          activeViewerMap={viewerParamMap}
          segmentBrightfield={forceSegmentBrightfield}
          tool={tool}
          maskTarget={maskTarget}
          eraseMode={eraseMode}
          brushRadius={brushRadius}
          canUndo={(selectedSlice?.undoStack.length ?? 0) > 0}
          canRedo={(selectedSlice?.redoStack.length ?? 0) > 0}
          canClear={(selectedSlice?.ops.length ?? 0) > 0}
          canCopyPrevMask={Boolean(prevSliceWithOps)}
          pxPerMm={selectedSlice?.scaleInfo.effectivePxPerMm ?? null}
          cellStepPx={selectedSlice?.geom?.cellStep ?? null}
          stats={selectedSlice?.stats ?? null}
          onChangeObjectPolarity={handleChangeObjectPolarity}
          onToggleSegmentBrightfield={setForceSegmentBrightfield}
          onPreviewThreshold={handlePreviewThreshold}
          onCommitThreshold={handleCommitThreshold}
          onAutoOtsu={handleAutoOtsu}
          onClear={handleClear}
          onCopyPrevMask={handleCopyPrevMask}
          onChangeTool={setTool}
          onChangeMaskTarget={setMaskTarget}
          onToggleEraseMode={() => setEraseMode((v) => !v)}
          onChangeBrushRadius={setBrushRadius}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onInvert={() => {
            if (selectedSlice) commitOps(selectedSlice, [...selectedSlice.ops, { type: 'invert' }]);
          }}
          onFillHoles={() => {
            if (selectedSlice) {
              commitOps(selectedSlice, [...selectedSlice.ops, { type: 'fillHoles' }]);
            }
          }}
          onRemoveSmall={(minAreaUm2) => {
            if (selectedSlice) {
              commitOps(selectedSlice, [...selectedSlice.ops, { type: 'removeSmall', minAreaUm2 }]);
            }
          }}
          onChangeSettings={handleChangeSettings}
          onApplySettingsToAllUntouched={handleApplySettingsToAllUntouched}
        />
      </main>

      <ResultsPanel
        hasSlices={slices.length > 0}
        hasSelectedSlice={Boolean(selectedSlice)}
        isComputing={isBusy || anyAnalyzing}
        geom={selectedSlice?.geom ?? null}
        regions={selectedSlice?.regions ?? null}
        hasMask={Boolean(selectedSlice?.foregroundMask)}
        summaryRows={summaryRows}
        selectedSliceId={selectedId}
        onSelectSlice={setSelectedId}
        onExportResultsCsv={handleExportResultsCsv}
        onExportCellsCsv={handleExportCellsCsv}
        onExportMaskPng={() => {
          if (selectedSlice?.foregroundMask) {
            void exportMaskPng(
              selectedSlice.foregroundMask,
              selectedSlice.width,
              selectedSlice.height,
              selectedSlice.id,
            );
          }
        }}
        onExportRegionMapPng={() => {
          if (selectedSlice?.geom && selectedSlice.regions) {
            void exportRegionMapPng(selectedSlice.regions, selectedSlice.geom, selectedSlice.id);
          }
        }}
        onExportOverlayPng={() => {
          if (selectedSlice) {
            void exportOverlayPng(
              selectedSlice.bfRgba,
              selectedSlice.width,
              selectedSlice.height,
              selectedSlice.geom,
              selectedSlice.regions,
              selectedSlice.foregroundMask,
              selectedSlice.excludeMask,
              { cropToScan, showMask, showRegions, showCentres },
              selectedSlice.id,
            );
          }
        }}
        onExportCroppedPng={() => {
          if (selectedSlice?.geom) {
            void exportCroppedBfPng(
              selectedSlice.bfRgba,
              selectedSlice.width,
              selectedSlice.height,
              selectedSlice.geom,
              selectedSlice.id,
            );
          }
        }}
        onExportSessionJson={handleSaveSession}
      />

      {show3DModal && slices.length >= 2 && (
        <Voxel3DModal
          slices={slices}
          initialColormap={colormap}
          onApplyCutoffTo2D={(param, threshold, keepHigher) => {
            void handleApply3DCutoffTo2D(param, threshold, keepHigher);
          }}
          onClose={() => setShow3DModal(false)}
        />
      )}

      {activeSpectrumContext && (
        <SpectrumModal
          point={activeSpectrumContext.point}
          canStep={activeSpectrumContext.canStep}
          onStep={(di, dj) =>
            setSpectrumCell((cur) => (cur ? { ...cur, i: cur.i + di, j: cur.j + dj } : null))
          }
          onClose={() => setSpectrumCell(null)}
        />
      )}

      {contextMenu && (
        <ContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={contextMenu.items}
          onClose={() => setContextMenu(null)}
        />
      )}

      {confirmDialog && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={confirmDialog.title}
          onClick={() => setConfirmDialog(null)}
        >
          <div
            className="panel"
            style={{
              width: 'min(420px, 92vw)',
              padding: 16,
              background: 'var(--bg-card)',
              borderColor: 'var(--danger)',
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ fontSize: 14, fontWeight: 600, color: '#fecaca' }}>
              {confirmDialog.title}
            </div>
            <div style={{ fontSize: 12, color: 'var(--text-primary)' }}>
              {confirmDialog.message}
            </div>
            <div className="btn-row" style={{ justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setConfirmDialog(null)}>
                Cancel
              </button>
              <button type="button" className="danger" onClick={confirmDialog.onConfirm}>
                {confirmDialog.confirmLabel}
              </button>
            </div>
          </div>
        </div>
      )}

      {showHelpModal && <HelpModal onClose={() => setShowHelpModal(false)} />}

      {toastMessage && (
        <div className="app-toast" role="status" aria-live="polite">
          {toastMessage}
        </div>
      )}
    </div>
  );
};

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildBatchPlan } from './core/batch';
import { buildCellsCsv, buildResultsCsv } from './core/exports';
import { checkScaleAgreement } from './core/frontPanel';
import { computeAutoFitCentreFrame, frameAtFitCentre, validateFrameCentre } from './core/geometry';
import {
  getLastThreshold,
  getLastThresholdForSource,
  gridSpaceFromGeom,
  remapMaskOpsToSpace,
  updateLastThresholdPolarity,
  upsertMapThresholdOp,
  upsertThresholdOp,
} from './core/maskOps';
import { discoverAcquisitions, type DiscoveredAcquisition, type InputFileItem } from './core/parsers';
import { parseSession, serializeSession } from './core/session';
import { computeSliceFlags } from './core/statistics';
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
import { ExportsPanel, ResultsPanel, StatsTabContent } from './components/ResultsPanel';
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
import { installHoverWheelControls } from './utils/wheelControls';
import { AnalysisWorkerClient } from './worker/workerClient';

interface SliceRecord {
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
  excludeMask: Uint8Array | null;
  maskWidth: number;
  maskHeight: number;
  lastError: string | null;
  analyzing: boolean;
}

function sliceHasUsableBf(slice: {
  hasBfImage: boolean;
  detectedFrame: FrameRect | null;
  isDarkBfImage: boolean;
}): boolean {
  return slice.hasBfImage && !(slice.detectedFrame === null && slice.isDarkBfImage);
}

function deriveFlagsAndStatus(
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
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const selectionAnchorRef = useRef<string | null>(null);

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
  const [dismissBf, setDismissBf] = useState(false);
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
  const [dismissBfHighlightKey, setDismissBfHighlightKey] = useState(0);
  const skipNextSelectPulseRef = useRef(false);
  const triggerDismissBfHighlight = useCallback(() => {
    setDismissBfHighlightKey((k) => k + 1);
  }, []);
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
  const splitterCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      splitterCleanupRef.current?.();
    };
  }, []);

  const handleSplitterPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    splitterCleanupRef.current?.();
    const startY = e.clientY;
    const startH = viewerHeight;
    setIsResizingViewer(true);

    const onMove = (ev: PointerEvent) => {
      const next = Math.max(180, Math.min(760, Math.round(startH + (ev.clientY - startY))));
      setViewerHeight(next);
    };
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      splitterCleanupRef.current = null;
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
      cleanup();
    };
    const onCancel = () => {
      setIsResizingViewer(false);
      cleanup();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    splitterCleanupRef.current = cleanup;
  };

  // Keep refs for latest values in async handlers
  const slicesRef = useRef<SliceRecord[]>(slices);
  slicesRef.current = slices;
  const selectedIdRef = useRef<string | null>(selectedId);
  selectedIdRef.current = selectedId;
  const selectedIdsRef = useRef<Set<string>>(selectedIds);
  selectedIdsRef.current = selectedIds;

  const selectSingleSlice = useCallback((id: string | null) => {
    setSelectedId(id);
    setSelectedIds(id ? new Set([id]) : new Set());
    selectionAnchorRef.current = id;
  }, []);

  const handleSelectSliceClick = useCallback(
    (
      id: string,
      e?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean },
      orderedIds?: readonly string[],
    ) => {
      const isCtrl = Boolean(e?.ctrlKey || e?.metaKey);
      const isShift = Boolean(e?.shiftKey);
      const order = orderedIds ?? slicesRef.current.map((s) => s.id);

      if (isShift) {
        const anchor = selectionAnchorRef.current ?? selectedIdRef.current ?? id;
        const aIdx = order.indexOf(anchor);
        const tIdx = order.indexOf(id);
        if (aIdx !== -1 && tIdx !== -1) {
          const lo = Math.min(aIdx, tIdx);
          const hi = Math.max(aIdx, tIdx);
          const next = isCtrl ? new Set(selectedIdsRef.current) : new Set<string>();
          for (let k = lo; k <= hi; k++) {
            next.add(order[k]!);
          }
          setSelectedIds(next);
          setSelectedId(id);
          if (!selectionAnchorRef.current) selectionAnchorRef.current = anchor;
          return;
        }
      }

      if (isCtrl) {
        const next = new Set(selectedIdsRef.current);
        if (next.has(id)) {
          next.delete(id);
          if (selectedIdRef.current === id && next.size > 0) {
            const first = next.values().next().value as string;
            setSelectedId(first);
          }
        } else {
          next.add(id);
          setSelectedId(id);
          selectionAnchorRef.current = id;
        }
        setSelectedIds(next);
        return;
      }

      selectSingleSlice(id);
    },
    [selectSingleSlice],
  );
  const selectedSlice = useMemo(
    () => slices.find((s) => s.id === selectedId) ?? null,
    [slices, selectedId],
  );

  const cropToScanRef = useRef(cropToScan);
  cropToScanRef.current = cropToScan;
  const dismissBfRef = useRef(dismissBf);
  dismissBfRef.current = dismissBf;

  const isSliceMapOnly = useCallback(
    (
      slice:
        | { hasBfImage: boolean; detectedFrame: FrameRect | null; isDarkBfImage: boolean }
        | null
        | undefined,
      userHideBf: boolean,
    ): boolean => {
      if (!slice) return userHideBf;
      return userHideBf || !sliceHasUsableBf(slice);
    },
    [],
  );

  const selectedHasUsableBf = selectedSlice ? sliceHasUsableBf(selectedSlice) : false;
  const selectedMapOnly = selectedSlice ? dismissBf || !selectedHasUsableBf : dismissBf;
  const selectedMapOnlyRef = useRef(selectedMapOnly);
  selectedMapOnlyRef.current = selectedMapOnly;

  const effectiveViewerParamMap: ParameterKey | null = selectedMapOnly
    ? (viewerParamMap ?? 'shift')
    : viewerParamMap;
  const thresholdSource: ThresholdSource = selectedMapOnly
    ? (viewerParamMap ?? 'shift')
    : viewerParamMap && !forceSegmentBrightfield
      ? viewerParamMap
      : 'brightfield';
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
      if (selectedMapOnlyRef.current) {
        setForceSegmentBrightfield(false);
        return param;
      }
      const next = cur === param ? null : param;
      if (next !== null) {
        setForceSegmentBrightfield(false);
      }
      return next;
    });
  }, []);

  const handleToggleDismissBf = useCallback(() => {
    if (!selectedSlice || !sliceHasUsableBf(selectedSlice)) return;
    setDismissBf((prev) => {
      const next = !prev;
      dismissBfRef.current = next;
      if (next) {
        setViewerParamMap((cur) => cur ?? 'shift');
        setForceSegmentBrightfield(false);
      } else {
        setViewerParamMap(null);
      }
      return next;
    });
  }, [selectedSlice]);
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

  // Enable hover mouse-wheel value stepping on dropdowns and numeric textboxes
  useEffect(() => installHoverWheelControls(), []);

  const selectedIndex = useMemo(
    () => (selectedId ? slices.findIndex((s) => s.id === selectedId) : -1),
    [slices, selectedId],
  );
  const prevSliceWithOps =
    selectedIndex > 0 && slices[selectedIndex - 1]!.ops.length > 0
      ? slices[selectedIndex - 1]!
      : null;

  // Global min/max ranges across all loaded slices (O(slices) using cached per-slice mapRanges)
  const stackRanges = useMemo(() => {
    const combineRange = (param: ParameterKey): { min: number; max: number } | null => {
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (const s of slices) {
        const r = s.mapRanges[param];
        if (!r) continue;
        if (r.min < min) min = r.min;
        if (r.max > max) max = r.max;
      }
      return Number.isFinite(min) && Number.isFinite(max) ? { min, max } : null;
    };
    return {
      shift: combineRange('shift'),
      fwhm: combineRange('fwhm'),
      amplitude: combineRange('amplitude'),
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

  const ensureSliceHydrated = useCallback(async (sliceId: string) => {
    const client = workerRef.current;
    if (!client || client.hasSlice(sliceId)) return;
    const s = slicesRef.current.find((x) => x.id === sliceId);
    if (!s) return;
    await client.hydrateSlice({
      sliceId: s.id,
      width: s.width,
      height: s.height,
      inpaintedGray: s.inpaintedGray,
      hasUsableBf: sliceHasUsableBf(s),
      N: s.N,
      nx: s.nx,
      ny: s.ny,
      stepMm: s.stepMm,
      shiftMap: s.maps.shift,
      fwhmMap: s.maps.fwhm,
      amplitudeMap: s.maps.amplitude,
    });
  }, [sliceHasUsableBf]);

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
        await ensureSliceHydrated(sliceId);
        const sliceObj = slicesRef.current.find((s) => s.id === sliceId);
        const sliceMapOnly = isSliceMapOnly(sliceObj, dismissBfRef.current);
        const res = await workerRef.current!.analyzeSlice({
          sliceId,
          frame,
          ops,
          settings,
          pxPerMm,
          cropHistogram: cropHist,
          histogramSource: sliceMapOnly
            ? thresholdSourceRef.current === 'brightfield'
              ? 'shift'
              : thresholdSourceRef.current
            : thresholdSourceRef.current,
          returnMasks,
          mapOnly: sliceMapOnly,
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
          maskWidth: res.maskWidth,
          maskHeight: res.maskHeight,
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
    [updateSliceById, ensureSliceHydrated],
  );

  // Clear any in-progress histogram drag state when switching slices, and gently highlight
  // "Dismiss BF image" when stepping onto a slice without a usable BF image in a mixed stack
  useEffect(() => {
    dragBaseOpsRef.current = null;
    pendingPreviewRef.current = null;
    if (skipNextSelectPulseRef.current) {
      skipNextSelectPulseRef.current = false;
      return;
    }
    if (isLoadingFolder) return;
    const current = slicesRef.current.find((s) => s.id === selectedId);
    if (current && !sliceHasUsableBf(current) && !dismissBfRef.current) {
      triggerDismissBfHighlight();
    }
  }, [selectedId, isLoadingFolder, triggerDismissBfHighlight]);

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

  // Re-analyze all loaded slices whenever "Dismiss BF image" (map-only mode) is toggled
  useEffect(() => {
    if (isLoadingFolder || slicesRef.current.length === 0) return;
    const targets = slicesRef.current;
    void (async () => {
      for (const s of targets) {
        await runAnalyzeForSlice(
          s.id,
          s.frame,
          s.ops,
          s.settings,
          s.scaleInfo.effectivePxPerMm,
          cropToScanRef.current,
          s.id === selectedIdRef.current,
        );
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dismissBf]);

  const loadInputFiles = async (fileList: FileList | InputFileItem[]) => {
    if (fileList.length === 0 || isBusy) return;

    setSessionMessage(null);
    setIsLoadingFolder(true);
    setLoadProgress(null);

    try {
      // Yield one paint frame so the viewer immediately displays the loading overlay
      // before scanning potentially tens of thousands of files (e.g. Spectra/ folders)
      await new Promise<void>((resolve) => window.requestAnimationFrame(() => resolve()));

      const { acquisitions, skipped: skippedFolders } = discoverAcquisitions(fileList);
      setSkipped(skippedFolders);

      if (acquisitions.length === 0) {
        setSlices([]);
        selectSingleSlice(null);
        return;
      }

      setLoadProgress({ done: 0, total: acquisitions.length });
      await workerRef.current!.clearAll();
      const loaded: SliceRecord[] = [];
      let prevScale: number | null = null;
      // Default to showing BF whenever a slice has a suitable brightfield image
      dismissBfRef.current = false;
      setDismissBf(false);
      setViewerParamMap(null);

      for (let idx = 0; idx < acquisitions.length; idx++) {
        const acq: DiscoveredAcquisition = acquisitions[idx]!;
        const [shiftCsv, fwhmCsv, amplitudeCsv, scanTableCsv, fitParamsCsv, bfBuf, fpBuf] =
          await Promise.all([
            acq.files.shiftMap.text(),
            acq.files.fwhmMap.text(),
            acq.files.amplitudeMap.text(),
            acq.files.scanTable.text(),
            acq.files.fitParams.text(),
            acq.files.bfImage ? acq.files.bfImage.arrayBuffer() : Promise.resolve(undefined),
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

        const sliceMapOnly = !sliceHasUsableBf(payload);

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

        // Automatically place at fit centre whenever no yellow frame is detected (or no BF image exists)
        const initialFrame =
          payload.detectedFrame ??
          computeAutoFitCentreFrame({
            fitCenterX: payload.fitCenterX,
            fitCenterY: payload.fitCenterY,
            effectivePxPerMm,
            stepMm: payload.stepMm,
            N: payload.N,
            imgWidth: payload.width,
            imgHeight: payload.height,
          });

        const analysis = await workerRef.current!.analyzeSlice({
          sliceId: acq.id,
          frame: initialFrame,
          ops: [],
          settings: { ...DEFAULT_SLICE_SETTINGS },
          pxPerMm: effectivePxPerMm,
          cropHistogram: cropToScanRef.current,
          histogramSource: sliceMapOnly ? 'shift' : 'brightfield',
          returnMasks: idx === 0,
          mapOnly: sliceMapOnly,
        });

        loaded.push({
          id: acq.id,
          folderName: acq.folderName,
          timestampMs: acq.timestampMs,
          suffix: acq.suffix,
          xAbs: acq.xAbs,
          yAbs: acq.yAbs,
          zAbs: acq.zAbs,
          hasBfImage: payload.hasBfImage,
          isDarkBfImage: payload.isDarkBfImage,
          hasFrontPanel: Boolean(acq.files.frontPanel),
          width: payload.width,
          height: payload.height,
          bfRgba: payload.bfRgba,
          inpaintedGray: payload.inpaintedGray,
          detectedFrame: payload.detectedFrame,
          defaultFrame: initialFrame,
          frame: initialFrame,
          frameManuallyEdited: false,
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
          mapRanges: (() => {
            const calc = (arr: Float64Array): { min: number; max: number } | null => {
              let min = Number.POSITIVE_INFINITY;
              let max = Number.NEGATIVE_INFINITY;
              for (let j = 0; j < payload.ny; j++) {
                const rowOff = j * payload.N;
                for (let i = 0; i < payload.nx; i++) {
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
              shift: calc(payload.shiftMap),
              fwhm: calc(payload.fwhmMap),
              amplitude: calc(payload.amplitudeMap),
            };
          })(),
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
          maskWidth: analysis?.maskWidth ?? payload.width,
          maskHeight: analysis?.maskHeight ?? payload.height,
          lastError: null,
          analyzing: false,
        });

        setLoadProgress({ done: idx + 1, total: acquisitions.length });
      }

      const missingBfCount = loaded.filter((s) => !sliceHasUsableBf(s)).length;

      if (missingBfCount === loaded.length) {
        skipNextSelectPulseRef.current = true;
        triggerDismissBfHighlight();
        showToast('No suitable brightfield image found — using map-only view');
      } else if (missingBfCount > 0) {
        skipNextSelectPulseRef.current = true;
        triggerDismissBfHighlight();
        showToast(
          `${missingBfCount} of ${loaded.length} slice${loaded.length > 1 ? 's' : ''} have no brightfield image`,
        );
      }

      setSlices(loaded);
      selectSingleSlice(loaded[0]?.id ?? null);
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
        await ensureSliceHydrated(job.sliceId);
        const sliceObj = slicesRef.current.find((s) => s.id === job.sliceId);
        const res = await workerRef.current!.analyzeSlice({
          sliceId: job.sliceId,
          frame: job.frame,
          ops: job.ops,
          settings: job.settings,
          pxPerMm: job.pxPerMm,
          cropHistogram: cropToScanRef.current,
          returnMasks: showMaskRef.current,
          skipHistogram: true,
          mapOnly: isSliceMapOnly(sliceObj, dismissBfRef.current),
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
            maskWidth: res.maskWidth,
            maskHeight: res.maskHeight,
            analyzing: false,
            lastError: null,
          }));
        }
      } catch {
        // Ensure any previously set analyzing flag is cleared so exports are never permanently locked
        updateSliceById(job.sliceId, (s) => (s.analyzing ? { ...s, analyzing: false } : s));
      } finally {
        previewInFlightRef.current = false;
      }
    }
  }, [updateSliceById, ensureSliceHydrated]);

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

  const handleCancelThresholdDrag = useCallback(() => {
    pendingPreviewRef.current = null;
    const baseOps = dragBaseOpsRef.current;
    dragBaseOpsRef.current = null;
    if (!selectedSlice || !baseOps) return;
    updateSliceById(selectedSlice.id, (s) => ({ ...s, ops: baseOps }));
    void runAnalyzeForSlice(
      selectedSlice.id,
      selectedSlice.frame,
      baseOps,
      selectedSlice.settings,
      selectedSlice.scaleInfo.effectivePxPerMm,
      cropToScanRef.current,
      true,
    );
  }, [selectedSlice, updateSliceById, runAnalyzeForSlice]);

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
        s.id === selectedIdRef.current,
      );
    }
    showToast(`Cleared segmentation on ${targets.length} slice(s)`);
  }, [updateSliceById, runAnalyzeForSlice, showToast]);

  const handleUndo = useCallback(() => {
    if (!selectedSlice || selectedSlice.undoStack.length === 0) return;
    const prevOps = selectedSlice.undoStack[selectedSlice.undoStack.length - 1]!;
    updateSliceById(selectedSlice.id, (s) => ({
      ...s,
      ops: prevOps,
      undoStack: s.undoStack.slice(0, -1),
      redoStack: [...s.redoStack, s.ops],
      touched: prevOps.length > 0 && !s.autoSegmented,
      autoSegmented: prevOps.length > 0 ? s.autoSegmented : false,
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
      touched: nextOps.length > 0,
      autoSegmented: false,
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

      if (confirmDialog) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setConfirmDialog(null);
        }
        return;
      }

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
        if (isBusy) return;
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && key === 'y') {
        e.preventDefault();
        if (isBusy) return;
        handleRedo();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      if (e.key === 'ArrowUp' || e.key === 'PageUp') {
        if (slicesRef.current.length > 1 && selectedId) {
          e.preventDefault();
          const idx = slicesRef.current.findIndex((s) => s.id === selectedId);
          if (idx > 0) {
            handleSelectSliceClick(slicesRef.current[idx - 1]!.id, { shiftKey: e.shiftKey });
          }
        }
      } else if (e.key === 'ArrowDown' || e.key === 'PageDown') {
        if (slicesRef.current.length > 1 && selectedId) {
          e.preventDefault();
          const idx = slicesRef.current.findIndex((s) => s.id === selectedId);
          if (idx >= 0 && idx + 1 < slicesRef.current.length) {
            handleSelectSliceClick(slicesRef.current[idx + 1]!.id, { shiftKey: e.shiftKey });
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
  }, [
    handleUndo,
    handleRedo,
    handleSelectSliceClick,
    selectedId,
    show3DModal,
    spectrumCell,
    showHelpModal,
    confirmDialog,
    isBusy,
  ]);

  const handleCopyPrevMask = useCallback(() => {
    if (!selectedSlice || !prevSliceWithOps) return;
    const srcMapOnly = isSliceMapOnly(prevSliceWithOps, dismissBf);
    const dstMapOnly = isSliceMapOnly(selectedSlice, dismissBf);
    const srcSpace = prevSliceWithOps.geom
      ? gridSpaceFromGeom(prevSliceWithOps.geom, srcMapOnly)
      : null;
    const dstSpace = selectedSlice.geom ? gridSpaceFromGeom(selectedSlice.geom, dstMapOnly) : null;
    const { ops: remappedOps, droppedBfThreshold } = remapMaskOpsToSpace(
      prevSliceWithOps.ops,
      srcSpace,
      dstSpace,
      sliceHasUsableBf(selectedSlice),
    );
    if (remappedOps.length === 0 && droppedBfThreshold) {
      showToast(
        `Cannot copy Brightfield threshold from ${prevSliceWithOps.id} onto a slice with no BF image`,
      );
      return;
    }
    commitOps(selectedSlice, remappedOps);
    showToast(
      droppedBfThreshold
        ? `Copied manual mask from ${prevSliceWithOps.id} (skipped BF threshold)`
        : `Copied mask from ${prevSliceWithOps.id}`,
    );
  }, [
    selectedSlice,
    prevSliceWithOps,
    dismissBf,
    isSliceMapOnly,
    sliceHasUsableBf,
    commitOps,
    showToast,
  ]);

  const handleCommitStroke = useCallback(
    (points: Point[], radius: number, value: 0 | 1, target: MaskTarget) => {
      if (!selectedSlice) return;
      const space = selectedSlice.geom
        ? gridSpaceFromGeom(selectedSlice.geom, selectedMapOnly)
        : undefined;
      const op: MaskOp = {
        type: 'stroke',
        points,
        radius,
        value,
        target,
        ...(space ? { space } : {}),
      };
      commitOps(selectedSlice, [...selectedSlice.ops, op]);
    },
    [selectedSlice, selectedMapOnly, commitOps],
  );

  const handleCommitPolygon = useCallback(
    (points: Point[], value: 0 | 1, target: MaskTarget) => {
      if (!selectedSlice) return;
      const space = selectedSlice.geom
        ? gridSpaceFromGeom(selectedSlice.geom, selectedMapOnly)
        : undefined;
      const op: MaskOp = {
        type: 'polygon',
        points,
        value,
        target,
        ...(space ? { space } : {}),
      };
      commitOps(selectedSlice, [...selectedSlice.ops, op]);
    },
    [selectedSlice, selectedMapOnly, commitOps],
  );

  const handleCommitLasso = useCallback(
    (points: Point[], value: 0 | 1, target: MaskTarget) => {
      if (!selectedSlice) return;
      const space = selectedSlice.geom
        ? gridSpaceFromGeom(selectedSlice.geom, selectedMapOnly)
        : undefined;
      const op: MaskOp = {
        type: 'lasso',
        points,
        value,
        target,
        ...(space ? { space } : {}),
      };
      commitOps(selectedSlice, [...selectedSlice.ops, op]);
    },
    [selectedSlice, selectedMapOnly, commitOps],
  );

  const handleChangeObjectPolarity = (polarity: ObjectPolarity) => {
    if (!selectedSlice) return;
    const source = thresholdSourceRef.current;
    const nextSettings: SliceSettings =
      source === 'brightfield'
        ? { ...selectedSlice.settings, objectPolarity: polarity }
        : { ...selectedSlice.settings, mapPolarity: polarity };
    const updatedOps = updateLastThresholdPolarity(selectedSlice.ops, source, polarity);
    const nextOps = updatedOps ?? selectedSlice.ops;

    updateSliceById(selectedSlice.id, (s) => ({
      ...s,
      settings: nextSettings,
      ops: nextOps,
      undoStack: updatedOps ? [...s.undoStack, s.ops] : s.undoStack,
      redoStack: updatedOps ? [] : s.redoStack,
      touched: updatedOps ? true : s.touched,
      reviewed: false,
      autoSegmented: updatedOps ? false : s.autoSegmented,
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

  const handleChangeFrame = (nextFrame: FrameRect, manuallyEdited = true) => {
    if (!selectedSlice) return;
    updateSliceById(selectedSlice.id, (s) => ({
      ...s,
      frame: nextFrame,
      frameManuallyEdited: manuallyEdited,
      reviewed: false,
    }));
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
    if (selectedSlice.frame) {
      const existingSide = selectedSlice.frame.right - selectedSlice.frame.left;
      const next = frameAtFitCentre(selectedSlice.fitCenterX, selectedSlice.fitCenterY, existingSide);
      handleChangeFrame(next);
      return;
    }
    const next = computeAutoFitCentreFrame({
      fitCenterX: selectedSlice.fitCenterX,
      fitCenterY: selectedSlice.fitCenterY,
      effectivePxPerMm: selectedSlice.scaleInfo.effectivePxPerMm,
      stepMm: selectedSlice.stepMm,
      N: selectedSlice.N,
      imgWidth: selectedSlice.width,
      imgHeight: selectedSlice.height,
    });
    if (next) handleChangeFrame(next);
  };

  const handleSetManualScale = (pxPerMm: number) => {
    if (!selectedSlice) return;
    // If frame was auto-placed without a detected yellow frame and no manual edits/ops exist yet,
    // resize the auto-placed frame to match the new calibration scale.
    const shouldResizeAutoFrame =
      selectedSlice.detectedFrame === null &&
      !selectedSlice.frameManuallyEdited &&
      selectedSlice.ops.length === 0;
    const nextFrame = shouldResizeAutoFrame
      ? (computeAutoFitCentreFrame({
          fitCenterX: selectedSlice.fitCenterX,
          fitCenterY: selectedSlice.fitCenterY,
          effectivePxPerMm: pxPerMm,
          stepMm: selectedSlice.stepMm,
          N: selectedSlice.N,
          imgWidth: selectedSlice.width,
          imgHeight: selectedSlice.height,
        }) ?? selectedSlice.frame)
      : selectedSlice.frame;

    updateSliceById(selectedSlice.id, (s) => ({
      ...s,
      frame: nextFrame,
      defaultFrame: shouldResizeAutoFrame ? nextFrame : s.defaultFrame,
      scaleInfo: {
        ...s.scaleInfo,
        manualPxPerMm: pxPerMm,
        effectivePxPerMm: pxPerMm,
        source: 'manual',
      },
    }));
    void runAnalyzeForSlice(
      selectedSlice.id,
      nextFrame,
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
        await ensureSliceHydrated(s.id);
        let nextOps = s.ops;
        let autoSegmented = s.autoSegmented;

        const sMapOnly = isSliceMapOnly(s, dismissBfRef.current);

        if (item.runOtsu) {
          const batchSource = thresholdSourceRef.current;
          const otsu = await workerRef.current!.computeOtsu(
            s.id,
            s.frame,
            cropToScanRef.current,
            batchSource,
            sMapOnly,
          );
          nextOps =
            batchSource === 'brightfield' && !sMapOnly
              ? [{ type: 'threshold', threshold: otsu.otsuThreshold, object: item.objectPolarity }]
              : [
                  {
                    type: 'mapThreshold',
                    param: batchSource === 'brightfield' ? 'shift' : batchSource,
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
          histogramSource: sMapOnly
            ? thresholdSourceRef.current === 'brightfield'
              ? 'shift'
              : thresholdSourceRef.current
            : thresholdSourceRef.current,
          returnMasks: s.id === selectedIdRef.current,
          mapOnly: sMapOnly,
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
            maskWidth: res.maskWidth,
            maskHeight: res.maskHeight,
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
    const polarity: ObjectPolarity = keepHigher ? 'bright' : 'dark';
    const currentSlices = slicesRef.current;
    for (const s of currentSlices) {
      if (!s.geom) continue;
      const nextOps: MaskOp[] = [{ type: 'mapThreshold', param, threshold, object: polarity }];
      const nextSettings: SliceSettings = { ...s.settings, mapPolarity: polarity };
      updateSliceById(s.id, (prev) => ({
        ...prev,
        ops: nextOps,
        settings: nextSettings,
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
        nextSettings,
        s.scaleInfo.effectivePxPerMm,
        cropToScanRef.current,
        s.id === selectedIdRef.current,
      );
    }
    showToast(`Applied 3D ${param} cutoff to ${currentSlices.length} slices`);
  };

  // Review queue (flagged slices)
  const sliceMeta = useMemo(() => {
    const map = new Map<string, { flags: SliceFlag[]; status: SliceStatus }>();
    for (const s of slices) {
      map.set(s.id, deriveFlagsAndStatus(s, isSliceMapOnly(s, dismissBf)));
    }
    return map;
  }, [slices, dismissBf, isSliceMapOnly]);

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
    selectSingleSlice(flaggedIds[nextIdx]!);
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
      if (s.scaleInfo.manualPxPerMm !== null) {
        entry.manualPxPerMm = s.scaleInfo.manualPxPerMm;
      }
      map[s.id] = entry;
    }
    downloadTextFile(
      serializeSession(map, { dismissBf }),
      'brillouin_session.json',
      'application/json',
    );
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
      if (typeof session.dismissBf === 'boolean' && session.dismissBf !== dismissBfRef.current) {
        dismissBfRef.current = session.dismissBf;
        setDismissBf(session.dismissBf);
        if (session.dismissBf) {
          setViewerParamMap((cur) => cur ?? 'shift');
        }
      }
      let restored = 0;

      for (const s of slicesRef.current) {
        const entry = session.slices[s.id];
        if (!entry) continue;
        restored++;
        const nextScaleInfo: ScaleInfo =
          entry.manualPxPerMm !== undefined
            ? {
                ...s.scaleInfo,
                manualPxPerMm: entry.manualPxPerMm,
                effectivePxPerMm: entry.manualPxPerMm,
                source: 'manual',
              }
            : s.scaleInfo;
        const autoFrameForScale =
          !entry.frame &&
          s.detectedFrame === null &&
          entry.manualPxPerMm !== undefined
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
        const nextFrame = entry.frame ?? autoFrameForScale ?? s.defaultFrame;
        updateSliceById(s.id, (prev) => ({
          ...prev,
          ops: entry.ops,
          settings: entry.settings,
          frame: nextFrame,
          defaultFrame: autoFrameForScale ?? prev.defaultFrame,
          frameManuallyEdited: Boolean(entry.frame),
          scaleInfo: nextScaleInfo,
          undoStack: [],
          redoStack: [],
          touched: entry.ops.length > 0,
          autoSegmented: false,
          reviewed: false,
        }));
        await runAnalyzeForSlice(
          s.id,
          nextFrame,
          entry.ops,
          entry.settings,
          nextScaleInfo.effectivePxPerMm,
          cropToScanRef.current,
          s.id === selectedIdRef.current,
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
        ...(selectedMapOnly
          ? [
              {
                label: 'Show Shift map in viewer',
                dividerBefore: items.length > 0,
                disabled: !selectedSlice.geom,
                onClick: () => setActiveViewerParamMap('shift'),
              },
            ]
          : [
              {
                label: viewerParamMap ? 'Return to Brightfield image' : 'Show Shift map in viewer',
                dividerBefore: items.length > 0,
                disabled: !selectedSlice.geom,
                onClick: () => setActiveViewerParamMap(viewerParamMap ? null : 'shift'),
              },
            ]),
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
          label: selectedMapOnly ? 'Show BF image' : 'Hide BF image (map-only mode)',
          dividerBefore: true,
          disabled: !selectedHasUsableBf,
          onClick: handleToggleDismissBf,
        },
        {
          label: cropToScan ? 'Disable crop to scan area' : 'Crop to scan area',
          disabled: selectedMapOnly,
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
      selectedHasUsableBf,
      selectedMapOnly,
      viewerParamMap,
      cropToScan,
      showRegions,
      showMask,
      handleToggleDismissBf,
      setActiveViewerParamMap,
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
      const isShowingThisParam = effectiveViewerParamMap === param;
      const items: ContextMenuItem[] = [
        {
          label: hasFile
            ? `Inspect spectrum — Cell (${i}, ${j}) [#${pointId}]`
            : `No spectrum for Cell (${i}, ${j})`,
          disabled: !hasFile,
          onClick: () => openSpectrumAtCell(selectedSlice, i, j),
        },
        ...(selectedMapOnly
          ? [
              {
                label: isShowingThisParam
                  ? `${paramLabel} map active in viewer`
                  : `Show ${paramLabel} map in viewer`,
                dividerBefore: true,
                disabled: isShowingThisParam,
                onClick: () => setActiveViewerParamMap(param),
              },
            ]
          : [
              {
                label: isShowingThisParam
                  ? 'Return to Brightfield in viewer'
                  : `Maximize ${paramLabel} map in viewer`,
                dividerBefore: true,
                onClick: () => toggleViewerParamMap(param),
              },
            ]),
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
      selectedMapOnly,
      effectiveViewerParamMap,
      setActiveViewerParamMap,
      toggleViewerParamMap,
      openSpectrumAtCell,
      requestClearSliceConfirm,
      requestClearStackConfirm,
    ],
  );

  const removeSlicesByIds = useCallback(
    (idsToRemove: readonly string[]) => {
      if (idsToRemove.length === 0) return;
      const removeSet = new Set(idsToRemove);
      const current = slicesRef.current;
      const remaining = current.filter((s) => !removeSet.has(s.id));
      const removedCount = current.length - remaining.length;
      if (removedCount === 0) return;

      const curSelected = selectedIdRef.current;
      let nextSelected = curSelected;
      if (curSelected && removeSet.has(curSelected)) {
        const oldIdx = current.findIndex((s) => s.id === curSelected);
        if (remaining.length === 0) {
          nextSelected = null;
        } else {
          // Pick the next remaining slice at or after oldIdx, else the last remaining slice
          let found: string | null = null;
          for (let k = oldIdx + 1; k < current.length; k++) {
            if (!removeSet.has(current[k]!.id)) {
              found = current[k]!.id;
              break;
            }
          }
          nextSelected = found ?? remaining[remaining.length - 1]!.id;
        }
      }

      setSlices(remaining);
      setSelectedId(nextSelected);
      const nextSelSet = new Set<string>();
      for (const id of selectedIdsRef.current) {
        if (!removeSet.has(id)) nextSelSet.add(id);
      }
      if (nextSelSet.size === 0 && nextSelected) {
        nextSelSet.add(nextSelected);
      }
      setSelectedIds(nextSelSet);
      if (selectionAnchorRef.current && removeSet.has(selectionAnchorRef.current)) {
        selectionAnchorRef.current = nextSelected;
      }

      setSpectrumCell((cur) => (cur && removeSet.has(cur.sliceId) ? null : cur));
      if (remaining.length < 2) {
        setShow3DModal(false);
      }
      if (remaining.length === 0) {
        setViewerParamMap(null);
      }

      for (const id of removeSet) {
        void workerRef.current?.removeSlice(id).catch(() => {
          // ignore cleanup errors if worker is already reset
        });
      }

      showToast(
        removedCount === 1
          ? `Removed slice ${idsToRemove[0]}`
          : `Removed ${removedCount} slices`,
      );
    },
    [showToast],
  );

  const openSliceContextMenu = useCallback(
    (e: React.MouseEvent, sliceId: string) => {
      e.preventDefault();
      const allSlices = slicesRef.current;
      const target = allSlices.find((s) => s.id === sliceId);
      if (!target) return;

      // Standard OS multi-select right-click: preserve selection if clicking inside it, else select only target
      let activeSelection: Set<string>;
      if (selectedIdsRef.current.has(sliceId)) {
        activeSelection = new Set(selectedIdsRef.current);
      } else {
        activeSelection = new Set([sliceId]);
        setSelectedIds(activeSelection);
        setSelectedId(sliceId);
        selectionAnchorRef.current = sliceId;
      }

      const selectedRecords = allSlices.filter((s) => activeSelection.has(s.id));
      const otherRecords = allSlices.filter((s) => !activeSelection.has(s.id));
      const selCount = selectedRecords.length;
      const otherCount = otherRecords.length;
      const allReviewed = selectedRecords.every((s) => s.reviewed);
      const segmentedInSel = selectedRecords.filter((s) => s.ops.length > 0);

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
          onClick: () => {
            const nextReviewed = !allReviewed;
            const ids = new Set(selectedRecords.map((s) => s.id));
            setSlices((prev) =>
              prev.map((s) => (ids.has(s.id) ? { ...s, reviewed: nextReviewed } : s)),
            );
          },
        },
        {
          label:
            selCount > 1
              ? `Clear segmentation (${segmentedInSel.length} of ${selCount})`
              : 'Clear segmentation',
          disabled: isBusy || segmentedInSel.length === 0,
          onClick: () => {
            for (const s of segmentedInSel) {
              commitOps(s, [], { clearTouched: true });
            }
            showToast(
              segmentedInSel.length === 1
                ? `Cleared segmentation on ${segmentedInSel[0]!.id}`
                : `Cleared segmentation on ${segmentedInSel.length} slices`,
            );
          },
        },
        {
          label: `Select all (${allSlices.length})`,
          dividerBefore: true,
          disabled: selCount === allSlices.length,
          onClick: () => {
            setSelectedIds(new Set(allSlices.map((s) => s.id)));
          },
        },
        {
          label: 'Invert selection',
          disabled: allSlices.length === 0,
          onClick: () => {
            const inverted = new Set<string>();
            for (const s of allSlices) {
              if (!activeSelection.has(s.id)) inverted.add(s.id);
            }
            setSelectedIds(inverted);
            if (inverted.size > 0 && (!selectedIdRef.current || !inverted.has(selectedIdRef.current))) {
              const first = inverted.values().next().value as string;
              setSelectedId(first);
              selectionAnchorRef.current = first;
            }
          },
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
            const ids = selectedRecords.map((s) => s.id);
            const hasEdits = segmentedInSel.length > 0;
            if (selCount > 1 || hasEdits) {
              setConfirmDialog({
                title: selCount > 1 ? 'Remove selected slices' : 'Remove slice',
                message:
                  selCount > 1
                    ? `Remove the ${selCount} selected slice(s) from the loaded stack?${hasEdits ? ` (${segmentedInSel.length} have segmentation edits.)` : ''} Files on disk are not modified.`
                    : `Remove "${target.id}" from the loaded stack? Its segmentation edits will be discarded (files on disk are not modified).`,
                confirmLabel: selCount > 1 ? `Remove ${selCount} slices` : 'Remove slice',
                onConfirm: () => {
                  setConfirmDialog(null);
                  removeSlicesByIds(ids);
                },
              });
            } else {
              removeSlicesByIds(ids);
            }
          },
        },
        {
          label: `Remove others (${otherCount})…`,
          danger: true,
          disabled: isBusy || otherCount === 0,
          onClick: () => {
            const ids = otherRecords.map((s) => s.id);
            const editedOthers = otherRecords.filter((s) => s.ops.length > 0).length;
            setConfirmDialog({
              title: 'Remove unselected slices',
              message: `Remove the other ${otherCount} unselected slice(s) and keep only the ${selCount} selected slice(s)?${editedOthers > 0 ? ` (${editedOthers} unselected slice(s) have segmentation edits.)` : ''} Files on disk are not modified.`,
              confirmLabel: `Remove ${otherCount} slice${otherCount > 1 ? 's' : ''}`,
              onConfirm: () => {
                setConfirmDialog(null);
                removeSlicesByIds(ids);
              },
            });
          },
        },
      ];

      if (flaggedIds.length > 0) {
        items.push({
          label: `Remove all flagged slices (${flaggedIds.length})…`,
          danger: true,
          disabled: isBusy,
          onClick: () => {
            const ids = flaggedIds.slice();
            setConfirmDialog({
              title: 'Remove all flagged slices',
              message: `Remove all ${ids.length} flagged slice(s) from the loaded stack? Files on disk are not modified.`,
              confirmLabel: `Remove ${ids.length} slice${ids.length > 1 ? 's' : ''}`,
              onConfirm: () => {
                setConfirmDialog(null);
                removeSlicesByIds(ids);
              },
            });
          },
        });
      }

      setContextMenu({ x: e.clientX, y: e.clientY, items });
    },
    [isBusy, flaggedIds, commitOps, showToast, removeSlicesByIds],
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
        hasUsableBf: sliceHasUsableBf(s),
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
        {/* Left Column: Slices, Batch, Review Queue, Exports, Skipped */}
        <aside className="left-col">
          <div className="panel">
            <div className="panel-title">
              <span>Slices ({slices.length})</span>
              {loadProgress ? (
                <span className="mono muted">
                  {loadProgress.done}/{loadProgress.total}
                </span>
              ) : selectedIds.size > 1 ? (
                <span className="mono" style={{ fontSize: 10, color: 'var(--accent)' }}>
                  {selectedIds.size} selected
                </span>
              ) : null}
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
                  const isActive = s.id === selectedId;
                  const isMulti = selectedIds.has(s.id);
                  return (
                    <button
                      key={s.id}
                      type="button"
                      className={`slice-item${isActive ? ' selected' : ''}${isMulti ? ' multi-selected' : ''}`}
                      title="Click to select • Ctrl/Shift-click to multi-select • Right-click for options"
                      onMouseDown={(e) => {
                        if (e.shiftKey) e.preventDefault();
                      }}
                      onClick={(e) => handleSelectSliceClick(s.id, e)}
                      onContextMenu={(e) => openSliceContextMenu(e, s.id)}
                    >
                      <div className="slice-item-top">
                        <span className="slice-name" title={s.id}>
                          {s.id}
                        </span>
                        <span className={`pill pill-${m.status}`}>{m.status}</span>
                      </div>
                      <div className="slice-meta mono">
                        <span>Z: {s.zAbs !== null ? `${s.zAbs.toFixed(1)} µm` : '—'}</span>
                        <span className="slice-meta-right">
                          {m.flags.length > 0 && (
                            <span>{`${m.flags.length} flag${m.flags.length > 1 ? 's' : ''}`}</span>
                          )}
                          {!sliceHasUsableBf(s) && (
                            <span
                              className="pill pill-no-bf"
                              title={
                                !s.hasBfImage
                                  ? 'No brightfield image file in this acquisition'
                                  : 'Brightfield image is blank/dark with no yellow scan frame'
                              }
                            >
                              No BF image
                            </span>
                          )}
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

          <ExportsPanel
            hasSlices={slices.length > 0}
            hasSelectedSlice={Boolean(selectedSlice)}
            isComputing={isBusy || anyAnalyzing}
            dismissBf={selectedMapOnly}
            geom={selectedSlice?.geom ?? null}
            regions={selectedSlice?.regions ?? null}
            hasMask={Boolean(selectedSlice?.foregroundMask)}
            onExportResultsCsv={handleExportResultsCsv}
            onExportCellsCsv={handleExportCellsCsv}
            onExportMaskPng={() => {
              if (selectedSlice?.foregroundMask) {
                void exportMaskPng(
                  selectedSlice.foregroundMask,
                  selectedSlice.maskWidth,
                  selectedSlice.maskHeight,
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
                const activeParam = effectiveViewerParamMap;
                void exportOverlayPng(
                  selectedSlice.bfRgba,
                  selectedMapOnly ? selectedSlice.maskWidth : selectedSlice.width,
                  selectedMapOnly ? selectedSlice.maskHeight : selectedSlice.height,
                  selectedSlice.geom,
                  selectedSlice.regions,
                  selectedSlice.foregroundMask,
                  selectedSlice.excludeMask,
                  {
                    cropToScan: selectedMapOnly ? true : cropToScan,
                    dismissBf: selectedMapOnly,
                    paramData: activeParam ? selectedSlice.maps[activeParam] : null,
                    paramRange:
                      activeParam && lockStackScale ? stackRanges[activeParam] : null,
                    colormap,
                    showMask,
                    showRegions,
                    showCentres,
                  },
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
            maskWidth={selectedSlice?.maskWidth ?? selectedSlice?.width ?? 0}
            maskHeight={selectedSlice?.maskHeight ?? selectedSlice?.height ?? 0}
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
            dismissBf={selectedMapOnly}
            canShowBf={selectedHasUsableBf}
            dismissBfHighlightKey={dismissBfHighlightKey}
            showMask={showMask}
            showRegions={showRegions}
            showCentres={showCentres}
            viewerHeight={viewerHeight}
            activeParamMap={effectiveViewerParamMap}
            activeParamData={
              effectiveViewerParamMap && selectedSlice
                ? selectedSlice.maps[effectiveViewerParamMap]
                : null
            }
            activeParamRange={
              effectiveViewerParamMap && lockStackScale
                ? stackRanges[effectiveViewerParamMap]
                : null
            }
            colormap={colormap}
            regionOpacity={regionOpacity}
            isBusy={isBusy}
            isLoading={isLoadingFolder}
            loadProgress={loadProgress}
            isModalOpen={Boolean(show3DModal || spectrumCell || showHelpModal || confirmDialog)}
            onChangeRegionOpacity={setRegionOpacity}
            onSelectParamMap={setActiveViewerParamMap}
            onCloseParamMap={() => {
              if (!selectedMapOnly) setActiveViewerParamMap(null);
            }}
            onViewerContextMenu={openViewerContextMenu}
            onRequestOpenFolder={() => folderInputRef.current?.click()}
            onDropFiles={(items) => void loadInputFiles(items)}
            onToggleCropToScan={() => setCropToScan((v) => !v)}
            onToggleDismissBf={handleToggleDismissBf}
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
                maximizedParam={effectiveViewerParamMap}
                mapOnly={selectedMapOnly}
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
                hasBfImage={selectedSlice?.hasBfImage ?? true}
                isDarkBfImage={selectedSlice?.isDarkBfImage ?? false}
                mapOnly={selectedMapOnly}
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
                  if (selectedSlice?.detectedFrame) {
                    handleChangeFrame(selectedSlice.detectedFrame, false);
                  }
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
          activeViewerMap={effectiveViewerParamMap}
          dismissBf={selectedMapOnly}
          segmentBrightfield={forceSegmentBrightfield}
          tool={tool}
          maskTarget={maskTarget}
          eraseMode={eraseMode}
          brushRadius={brushRadius}
          canUndo={(selectedSlice?.undoStack.length ?? 0) > 0}
          canRedo={(selectedSlice?.redoStack.length ?? 0) > 0}
          canClear={(selectedSlice?.ops.length ?? 0) > 0}
          canCopyPrevMask={Boolean(prevSliceWithOps)}
          pxPerMm={
            selectedMapOnly && selectedSlice && selectedSlice.stepMm > 0 && selectedSlice.geom
              ? selectedSlice.geom.cellStep / selectedSlice.stepMm
              : (selectedSlice?.scaleInfo.effectivePxPerMm ?? null)
          }
          cellStepPx={selectedSlice?.geom?.cellStep ?? null}
          stats={selectedSlice?.stats ?? null}
          onChangeObjectPolarity={handleChangeObjectPolarity}
          onToggleSegmentBrightfield={setForceSegmentBrightfield}
          onPreviewThreshold={handlePreviewThreshold}
          onCommitThreshold={handleCommitThreshold}
          onCancelThresholdDrag={handleCancelThresholdDrag}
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
        summaryRows={summaryRows}
        selectedSliceId={selectedId}
        selectedSliceIds={selectedIds}
        onSelectSlice={handleSelectSliceClick}
        onContextMenuSlice={openSliceContextMenu}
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

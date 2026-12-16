import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { buildBatchPlan, summarizeBatchPlan } from './core/batch';
import { buildCellsCsv, buildResultsCsv } from './core/exports';
import { computeAutoFitCentreFrame, frameAtFitCentre } from './core/geometry';
import {
  getLastThreshold,
  getLastThresholdForSource,
  getBaseRegion,
  getLastThresholdSource,
  gridSpaceFromGeom,
  remapMaskOpsToSpace,
  updateLastThresholdPolarity,
  upsertMapThresholdOp,
  upsertThresholdOp,
} from './core/maskOps';
import { discoverAcquisitions, type DiscoveredAcquisition, type InputFileItem } from './core/parsers';
import { parseSession, serializeSession } from './core/session';
import {
  addComparisonEntry,
  groupComparisonEntries,
  MAX_COMPARISON_CONDITIONS,
  removeComparisonMember,
  ungroupComparisonEntry,
  type ComparisonEntry,
  type ComparisonMember,
} from './core/comparison';
import {
  EMPTY_DISPLAY_NAMES,
  pruneSliceNames,
  renameSlice,
  renameStack,
  sliceDisplayName,
  sortByLoadOrder,
  stackDisplayName,
  type DisplayNames,
} from './core/displayNames';
import {
  formatStackGrid,
  formatStackPosition,
  formatStackZRange,
  groupSlicesIntoStacks,
  stackDisplayOrder,
  type SliceStack,
  type StackMode,
} from './core/stacks';
import {
  SLICE_STATUS_LABEL,
  computeSliceMapRanges,
  deriveFlagsAndStatus,
  sliceHasUsableBf,
  type SliceRecord,
} from './core/sliceModel';
import {
  DEFAULT_SLICE_SETTINGS,
  regionCodeToName,
  type ColormapName,
  type FrameRect,
  type MaskOp,
  type MaskTarget,
  type PaintTarget,
  type ObjectPolarity,
  type ParameterKey,
  type Point,
  type RegionCodeValue,
  type ScaleInfo,
  type SessionSliceEntry,
  type SkippedFolder,
  type SliceFlag,
  type SliceSettings,
  type SliceStatus,
  type ThresholdSource,
} from './core/types';
import { BFViewer, type OverlayStyle, type ViewerTool } from './components/BFViewer';
import { ConfirmDialog } from './components/ConfirmDialog';
import { ContextMenu, type ContextMenuItem } from './components/ContextMenu';
import { ErrorBoundary } from './components/ErrorBoundary';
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
  ComparisonModal,
  type ComparisonMemberView,
  type ComparisonConditionInput,
  type ComparisonGraphText,
} from './components/ComparisonModal';
import { RenameDialog } from './components/RenameDialog';
import {
  downloadTextFile,
  exportCroppedBfPng,
  exportMaskPng,
  exportOverlayPng,
  exportRegionMapPng,
} from './utils/canvasExports';
import { focusedElementOwnsKey } from './utils/keyboardTargets';
import { deriveWorkflow } from './core/workflow';
import { WorkflowSteps } from './components/WorkflowSteps';
import { installHoverWheelControls } from './utils/wheelControls';
import type { AnalyzeSlicePayload } from './worker/protocol';
import { AnalysisWorkerClient } from './worker/workerClient';

function describeStackForExport(stack: SliceStack | undefined): string {
  if (!stack) return '';
  const name = stack.index > 0 ? stack.label : 'Single scan';
  return `${name} (${formatStackPosition(stack)}; ${formatStackGrid(stack)})`;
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
  const [batchScope, setBatchScope] = useState<'stack' | 'all'>('stack');
  // Long multi-slice operations (session restore, 3D apply, stack clear, ...) hold this lock so
  // the user cannot edit slices, load a folder or start a batch while they iterate.
  const [busyTask, setBusyTask] = useState<string | null>(null);
  const exclusiveRef = useRef<string | null>(null);
  const runExclusive = useCallback(async (label: string, fn: () => Promise<void>) => {
    if (exclusiveRef.current) return false;
    exclusiveRef.current = label;
    setBusyTask(label);
    try {
      await fn();
    } finally {
      exclusiveRef.current = null;
      setBusyTask(null);
    }
    return true;
  }, []);
  const [segmentUntouchedWithOtsu, setSegmentUntouchedWithOtsu] = useState(false);
  const [sessionMessage, setSessionMessage] = useState<string | null>(null);

  // Viewer & tool UI state
  const [tool, setTool] = useState<ViewerTool>('lasso');
  const [maskTarget, setMaskTarget] = useState<PaintTarget>('foreground');
  // Thresholds and morphology assign FG or BG; the Exclude paint target maps to Foreground there
  const regionTarget: MaskTarget = maskTarget === 'background' ? 'background' : 'foreground';
  const [eraseMode, setEraseMode] = useState(false);
  const [brushRadius, setBrushRadius] = useState(14);
  const [cropToScan, setCropToScan] = useState(true);
  const [dismissBf, setDismissBf] = useState(false);
  const [showMask, setShowMask] = useState(false);
  const [showRegions, setShowRegions] = useState(true);
  const [overlayStyle, setOverlayStyle] = useState<OverlayStyle>(() =>
    localStorage.getItem('bma_overlay_style') === 'classic' ? 'classic' : 'clean',
  );
  const handleChangeOverlayStyle = useCallback((s: OverlayStyle) => {
    setOverlayStyle(s);
    localStorage.setItem('bma_overlay_style', s);
  }, []);
  const [showCentres, setShowCentres] = useState(false);
  const [colormap, setColormap] = useState<ColormapName>('viridis');
  const [boxPlotParam, setBoxPlotParam] = useState<ParameterKey>('shift');
  const [centerTab, setCenterTab] = useState<'maps' | 'stats' | 'setup'>('maps');
  const [viewerParamMap, setViewerParamMap] = useState<ParameterKey | null>(null);
  const [forceSegmentBrightfield, setForceSegmentBrightfield] = useState(false);
  const [regionOpacity, setRegionOpacity] = useState<number>(0.55);
  const [mapOpacity, setMapOpacity] = useState<number>(1.0);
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
  // User display names (cosmetic; slice ids stay the folder names so sessions keep matching)
  const [displayNames, setDisplayNames] = useState<DisplayNames>(EMPTY_DISPLAY_NAMES);
  const [renameDialog, setRenameDialog] = useState<{
    title: string;
    hint?: string;
    initialValue: string;
    defaultName: string;
    onSubmit: (name: string) => void;
  } | null>(null);
  // Comparison graph: up to four slices / stacks, resolved against the live slices when shown
  const [comparisonEntries, setComparisonEntries] = useState<ComparisonEntry[]>([]);
  const [showComparison, setShowComparison] = useState(false);
  const [comparisonText, setComparisonText] = useState<ComparisonGraphText>({});
  const comparisonUidRef = useRef(0);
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

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = null;
      }
    };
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
      // Default to the grouped slice-list order (stacks, then Z within a stack)
      const order = orderedIds ?? orderedIdsRef.current;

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

  // Z-stack grouping: acquisitions at the same stage position and scan step form one stack.
  const [stackMode, setStackMode] = useState<StackMode>('position');
  const [collapsedStacks, setCollapsedStacks] = useState<ReadonlySet<string>>(() => new Set());
  // Grouping only depends on per-slice metadata, not on analysis results, so key the memo on that
  const stackInputsKey = slices
    .map((s) => `${s.id}|${s.xAbs}|${s.yAbs}|${s.zAbs}|${s.stepMm}|${s.nx}|${s.ny}`)
    .join('\n');
  const stacks = useMemo<SliceStack[]>(
    () =>
      groupSlicesIntoStacks(
        slicesRef.current.map((s) => ({
          id: s.id,
          timestampMs: s.timestampMs,
          suffix: s.suffix,
          xAbs: s.xAbs,
          yAbs: s.yAbs,
          zAbs: s.zAbs,
          stepMm: s.stepMm,
          nx: s.nx,
          ny: s.ny,
        })),
        stackMode,
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [stackInputsKey, stackMode],
  );
  const stackBySliceId = useMemo(() => {
    const map = new Map<string, SliceStack>();
    for (const st of stacks) for (const id of st.sliceIds) map.set(id, st);
    return map;
  }, [stacks]);
  const orderedIds = useMemo(() => stackDisplayOrder(stacks), [stacks]);
  const orderedIdsRef = useRef<readonly string[]>(orderedIds);
  orderedIdsRef.current = orderedIds;
  const activeStack = selectedId ? (stackBySliceId.get(selectedId) ?? null) : null;
  const activeStackSlices = useMemo(() => {
    if (!activeStack) return [];
    const byId = new Map(slices.map((s) => [s.id, s] as const));
    return activeStack.sliceIds
      .map((id) => byId.get(id))
      .filter((s): s is SliceRecord => s !== undefined);
  }, [activeStack, slices]);
  const batchScopeIds: readonly string[] =
    stackMode === 'single' || batchScope === 'all' ? orderedIds : (activeStack?.sliceIds ?? []);
  const activeStackIdsRef = useRef<readonly string[]>([]);
  activeStackIdsRef.current = activeStack?.sliceIds ?? [];
  const activeStackName = activeStack
    ? activeStack.index > 0 || stackMode === 'single'
      ? stackDisplayName(activeStack, displayNames)
      : 'this single scan'
    : 'stack';

  /** Stacks that can be named / compared as a whole (multi-slice stacks, or the whole folder). */
  const isNamedStack = useCallback(
    (st: SliceStack | null | undefined): st is SliceStack =>
      Boolean(st && (st.index > 0 || stackMode === 'single')),
    [stackMode],
  );

  const openRenameSlice = useCallback(
    (sliceId: string) => {
      setRenameDialog({
        title: `Rename slice ${sliceDisplayName(sliceId, displayNames)}`,
        hint: `Folder: ${sliceId}`,
        initialValue: displayNames.slices[sliceId] ?? '',
        defaultName: sliceId,
        onSubmit: (name) => setDisplayNames((prev) => renameSlice(prev, sliceId, name)),
      });
    },
    [displayNames],
  );

  const openRenameStack = useCallback(
    (st: SliceStack) => {
      const byId = new Map(slicesRef.current.map((s) => [s.id, s] as const));
      const loadOrder = sortByLoadOrder(
        st.sliceIds
          .map((id) => byId.get(id))
          .filter((s): s is SliceRecord => s !== undefined)
          .map((s) => ({ id: s.id, timestampMs: s.timestampMs, suffix: s.suffix })),
      );
      setRenameDialog({
        title: `Rename ${stackDisplayName(st, displayNames)}`,
        hint: `Its ${loadOrder.length} slices become “name 1” … “name ${loadOrder.length}” in load order.`,
        initialValue: displayNames.stacks[st.key] ?? '',
        defaultName: st.label,
        onSubmit: (name) => setDisplayNames((prev) => renameStack(prev, st.key, loadOrder, name)),
      });
    },
    [displayNames],
  );

  const pushComparisonEntry = useCallback(
    (member: ComparisonMember, name: string) => {
      const uid = `cmp-${++comparisonUidRef.current}`;
      const { entries, result } = addComparisonEntry(comparisonEntries, uid, member);
      if (result === 'duplicate') {
        showToast(`${name} is already in the graph`);
        return;
      }
      if (result === 'full') {
        showToast(
          `The comparison graph holds up to ${MAX_COMPARISON_CONDITIONS} columns: group datasets to add more`,
        );
        return;
      }
      setComparisonEntries(entries);
      showToast(`${name} added to the graph`);
    },
    [comparisonEntries, showToast],
  );

  const addSliceToComparison = useCallback(
    (sliceId: string) => {
      pushComparisonEntry(
        { kind: 'slice', sourceKey: sliceId, sliceIds: [sliceId] },
        sliceDisplayName(sliceId, displayNames),
      );
    },
    [pushComparisonEntry, displayNames],
  );

  const addStackToComparison = useCallback(
    (st: SliceStack) => {
      pushComparisonEntry(
        { kind: 'stack', sourceKey: st.key, sliceIds: [...st.sliceIds] },
        stackDisplayName(st, displayNames),
      );
    },
    [pushComparisonEntry, displayNames],
  );

  const comparisonConditions = useMemo<ComparisonConditionInput[]>(() => {
    if (!showComparison) return [];
    const byId = new Map(slices.map((s) => [s.id, s] as const));
    const out: ComparisonConditionInput[] = [];
    for (const e of comparisonEntries) {
      const members: ComparisonMemberView[] = [];
      for (const m of e.members) {
        const found = m.sliceIds
          .map((id) => byId.get(id))
          .filter((s): s is SliceRecord => s !== undefined);
        if (found.length === 0) continue;
        const st = m.kind === 'stack' ? stacks.find((x) => x.key === m.sourceKey) : undefined;
        const label =
          m.kind === 'stack'
            ? (displayNames.stacks[m.sourceKey] ?? st?.label ?? 'Stack')
            : sliceDisplayName(m.sourceKey, displayNames);
        members.push({
          kind: m.kind,
          label,
          slices: found.map((x) => ({
            id: x.id,
            label: sliceDisplayName(x.id, displayNames),
            maps: x.maps,
            regions: x.regions,
          })),
        });
      }
      if (members.length === 0) continue;
      const defaultLabel =
        members.length === 1
          ? members[0]!.label
          : members.length === 2
            ? `${members[0]!.label} + ${members[1]!.label}`
            : `${members[0]!.label} + ${members.length - 1} more`;
      out.push({
        uid: e.uid,
        label: e.labelOverride ?? defaultLabel,
        defaultLabel,
        replicatePerSlice: e.replicatePerSlice ?? false,
        members,
      });
    }
    return out;
  }, [showComparison, comparisonEntries, slices, stacks, displayNames]);

  // Keep the selected slice visible: expand its stack block when selection moves into it
  useEffect(() => {
    if (!activeStack) return;
    const key = activeStack.index > 0 ? activeStack.key : 'singles';
    setCollapsedStacks((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  }, [activeStack]);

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
  const dragSliceIdRef = useRef<string | null>(null);
  const dragAbortedRef = useRef(false);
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
  const dismissBfRunIdRef = useRef(0);
  const skipNextDismissBfEffectRef = useRef(false);
  const skipAutoAnalyzeRef = useRef<{
    id: string;
    crop: boolean;
    source: ThresholdSource;
  } | null>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const client = workerRef.current;
    return () => {
      client?.dispose();
    };
  }, []);

  // Enable hover mouse-wheel value stepping on dropdowns and numeric textboxes
  useEffect(() => installHoverWheelControls(), []);

  // "Previous slice" means the next-lower Z in the same stack, not the previous folder in time
  const selectedIndexInStack = selectedId
    ? activeStackSlices.findIndex((s) => s.id === selectedId)
    : -1;
  const prevStackSlice =
    selectedIndexInStack > 0 ? activeStackSlices[selectedIndexInStack - 1]! : null;
  const prevSliceWithOps = prevStackSlice && prevStackSlice.ops.length > 0 ? prevStackSlice : null;

  // Min/max ranges across the active stack (O(slices) using cached per-slice mapRanges)
  const stackRanges = useMemo(() => {
    const combineRange = (param: ParameterKey): { min: number; max: number } | null => {
      let min = Number.POSITIVE_INFINITY;
      let max = Number.NEGATIVE_INFINITY;
      for (const s of activeStackSlices) {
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
  }, [activeStackSlices]);

  const isBusy = isLoadingFolder || isBatchRunning || busyTask !== null;
  const anyAnalyzing = useMemo(() => slices.some((s) => s.analyzing), [slices]);

  const updateSliceById = useCallback(
    (id: string, updater: (prev: SliceRecord) => SliceRecord): SliceRecord | null => {
      let updated: SliceRecord | null = null;
      slicesRef.current = slicesRef.current.map((s) => {
        if (s.id !== id) return s;
        updated = updater(s);
        return updated;
      });
      setSlices((prev) => prev.map((s) => (s.id === id ? updater(s) : s)));
      return updated;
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
  }, []);

  /**
   * Analyzes a slice from its *live* record (ops, frame, settings, scale) at send time.
   * Callers update the slice record first, then call this. Because every request reads
   * the latest state, whichever request wins the worker's latest-only coalescing always
   * describes the current ops, so a superseded caller can safely drop its result.
   */
  const runAnalyzeForSlice = useCallback(
    async (
      sliceId: string,
      opts?: { returnMasks?: boolean },
    ): Promise<AnalyzeSlicePayload | null> => {
      const client = workerRef.current!;
      updateSliceById(sliceId, (s) => ({ ...s, analyzing: true, lastError: null }));
      try {
        await ensureSliceHydrated(sliceId);
        const live = slicesRef.current.find((s) => s.id === sliceId);
        if (!live) return null;
        const returnMasks =
          opts?.returnMasks ?? (sliceId === selectedIdRef.current && showMaskRef.current);
        const sliceMapOnly = isSliceMapOnly(live, dismissBfRef.current);
        const res = await client.analyzeSlice({
          sliceId,
          frame: live.frame,
          ops: live.ops,
          settings: live.settings,
          pxPerMm: live.scaleInfo.effectivePxPerMm,
          cropHistogram: cropToScanRef.current,
          histogramSource: sliceMapOnly
            ? thresholdSourceRef.current === 'brightfield'
              ? 'shift'
              : thresholdSourceRef.current
            : thresholdSourceRef.current,
          returnMasks,
          mapOnly: sliceMapOnly,
        });
        if (!res) {
          // Superseded: the newer request owns the result and will clear `analyzing`.
          // If nothing newer is pending (e.g. the slice was removed), clear it here.
          if (!client.isAnalyzePending(sliceId)) {
            updateSliceById(sliceId, (s) => (s.analyzing ? { ...s, analyzing: false } : s));
          }
          return null;
        }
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
          foregroundMask: returnMasks ? (res.foregroundMask ?? null) : null,
          backgroundMask: returnMasks ? (res.backgroundMask ?? null) : null,
          maskWidth: res.maskWidth,
          maskHeight: res.maskHeight,
          maskAlignedToScan: Boolean(res.maskAlignedToScan),
          analyzing: false,
          lastError: null,
        }));
        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        updateSliceById(sliceId, (s) => ({
          ...s,
          analyzing: false,
          lastError: msg,
        }));
        return null;
      }
    },
    [updateSliceById, ensureSliceHydrated, isSliceMapOnly],
  );

  // Materializes full-resolution FG/BG masks on demand (for Mask overlay or PNG export).
  // Goes through runAnalyzeForSlice so it never strands another request's `analyzing` flag;
  // if an edit supersedes it, it retries against the newer ops.
  const ensureMasksForSlice = useCallback(
    async (
      sliceId: string,
    ): Promise<{
      foregroundMask: Uint8Array;
      backgroundMask: Uint8Array;
      maskWidth: number;
      maskHeight: number;
    } | null> => {
      for (let attempt = 0; attempt < 4; attempt++) {
        const live = slicesRef.current.find((s) => s.id === sliceId);
        if (!live) return null;
        const expectedLen = live.maskWidth * live.maskHeight;
        if (
          !live.analyzing &&
          live.foregroundMask &&
          live.backgroundMask &&
          expectedLen > 0 &&
          live.foregroundMask.length === expectedLen &&
          live.backgroundMask.length === expectedLen
        ) {
          return {
            foregroundMask: live.foregroundMask,
            backgroundMask: live.backgroundMask,
            maskWidth: live.maskWidth,
            maskHeight: live.maskHeight,
          };
        }
        const res = await runAnalyzeForSlice(sliceId, { returnMasks: true });
        if (res?.foregroundMask && res.backgroundMask) {
          return {
            foregroundMask: res.foregroundMask,
            backgroundMask: res.backgroundMask,
            maskWidth: res.maskWidth,
            maskHeight: res.maskHeight,
          };
        }
        if (slicesRef.current.find((s) => s.id === sliceId)?.lastError) return null;
      }
      return null;
    },
    [runAnalyzeForSlice],
  );

  // Clear any in-progress histogram drag state when switching slices, and gently highlight
  // "Dismiss BF image" when stepping onto a slice without a usable BF image in a mixed stack
  useEffect(() => {
    // A threshold drag that was in progress on another slice (e.g. ↑/↓ pressed mid-drag) is
    // abandoned: restore that slice's committed ops and ignore the rest of that drag gesture.
    const dragSliceId = dragSliceIdRef.current;
    const dragBase = dragBaseOpsRef.current;
    if (dragBase && dragSliceId && dragSliceId !== selectedId) {
      updateSliceById(dragSliceId, (s) => ({ ...s, ops: dragBase }));
      void runAnalyzeForSlice(dragSliceId);
      dragAbortedRef.current = true;
    }
    dragBaseOpsRef.current = null;
    dragSliceIdRef.current = null;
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
    const skip = skipAutoAnalyzeRef.current;
    if (skip) {
      skipAutoAnalyzeRef.current = null;
      if (skip.id === selectedSlice.id && skip.crop === cropToScan && skip.source === thresholdSource) {
        return;
      }
    }
    void runAnalyzeForSlice(selectedSlice.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId, cropToScan, thresholdSource]);

  // Fetch full-resolution masks on demand when the user turns the Mask overlay on
  useEffect(() => {
    if (!showMask || !selectedSlice || isLoadingFolder) return;
    if (selectedSlice.foregroundMask && selectedSlice.backgroundMask) return;
    void runAnalyzeForSlice(selectedSlice.id, { returnMasks: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showMask, selectedId]);

  // Re-analyze all loaded slices whenever "Show BF image" (map-only mode) is toggled
  useEffect(() => {
    if (skipNextDismissBfEffectRef.current) {
      skipNextDismissBfEffectRef.current = false;
      return;
    }
    if (isLoadingFolder || slicesRef.current.length === 0) return;
    const runId = ++dismissBfRunIdRef.current;
    const targetIds = slicesRef.current.map((s) => s.id);
    void (async () => {
      for (const id of targetIds) {
        if (dismissBfRunIdRef.current !== runId) return;
        const live = slicesRef.current.find((x) => x.id === id);
        if (!live) continue;
        await runAnalyzeForSlice(live.id);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dismissBf]);

  const loadInputFiles = async (fileList: FileList | InputFileItem[]) => {
    if (fileList.length === 0 || isBusy || exclusiveRef.current) return;
    exclusiveRef.current = 'Loading folder';
    // Stop any background "Show BF image" re-analysis loop still walking the old stack
    dismissBfRunIdRef.current++;

    setSessionMessage(null);
    setIsLoadingFolder(true);
    setLoadProgress(null);
    setBatchProgress(null);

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
          returnMasks: idx === 0 && showMaskRef.current,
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
          mapRanges: computeSliceMapRanges(
            {
              shift: payload.shiftMap,
              fwhm: payload.fwhmMap,
              amplitude: payload.amplitudeMap,
            },
            payload.N,
            payload.nx,
            payload.ny,
          ),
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
          backgroundMask: analysis?.backgroundMask ?? null,
          maskWidth: analysis?.maskWidth ?? payload.width,
          maskHeight: analysis?.maskHeight ?? payload.height,
          maskAlignedToScan: Boolean(analysis?.maskAlignedToScan),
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

      const firstSlice = loaded[0] ?? null;
      const defaultCropToScan = firstSlice
        ? !(sliceHasUsableBf(firstSlice) && firstSlice.detectedFrame === null)
        : true;
      const cropChangedOnLoad = defaultCropToScan !== cropToScanRef.current;
      if (cropChangedOnLoad) {
        cropToScanRef.current = defaultCropToScan;
        setCropToScan(defaultCropToScan);
      }

      if (firstSlice && !cropChangedOnLoad) {
        skipAutoAnalyzeRef.current = {
          id: firstSlice.id,
          crop: defaultCropToScan,
          source: firstSlice.histogramSource,
        };
      }
      slicesRef.current = loaded;
      setSlices(loaded);
      // A new folder replaces every dataset: names and comparison conditions start fresh
      setDisplayNames(EMPTY_DISPLAY_NAMES);
      setComparisonEntries([]);
      selectSingleSlice(firstSlice?.id ?? null);
    } catch (err) {
      setSessionMessage(`Failed to load folder: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      exclusiveRef.current = null;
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
      const updated = updateSliceById(slice.id, (s) => ({
        ...s,
        ops: nextOps,
        undoStack: [...s.undoStack, opts?.baseOps ?? s.ops],
        redoStack: [],
        touched: opts?.clearTouched ? false : true,
        reviewed: false,
        autoSegmented: false,
      }));
      const target = updated ?? slice;
      void runAnalyzeForSlice(target.id);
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
        if (!sliceObj) continue;
        const wantMasks = showMaskRef.current;
        const res = await workerRef.current!.analyzeSlice({
          sliceId: job.sliceId,
          frame: job.frame,
          ops: job.ops,
          settings: job.settings,
          pxPerMm: job.pxPerMm,
          cropHistogram: cropToScanRef.current,
          returnMasks: wantMasks,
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
            foregroundMask: wantMasks ? (res.foregroundMask ?? null) : null,
            backgroundMask: wantMasks ? (res.backgroundMask ?? null) : null,
            maskWidth: res.maskWidth,
            maskHeight: res.maskHeight,
            maskAlignedToScan: Boolean(res.maskAlignedToScan),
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
  }, [updateSliceById, ensureSliceHydrated, isSliceMapOnly]);

  const applyThresholdOpForSource = useCallback(
    (
      ops: readonly MaskOp[],
      t: number,
      polarity: ObjectPolarity,
      source: ThresholdSource,
      target: MaskTarget = 'foreground',
    ): MaskOp[] =>
      source === 'brightfield'
        ? upsertThresholdOp(ops, t, polarity, target)
        : upsertMapThresholdOp(ops, source, t, polarity, target),
    [],
  );

  const getPolarityForSource = useCallback(
    (settings: SliceSettings, source: ThresholdSource): ObjectPolarity =>
      source === 'brightfield' ? settings.objectPolarity : settings.mapPolarity,
    [],
  );

  const handlePreviewThreshold = useCallback(
    (t: number) => {
      if (!selectedSlice || dragAbortedRef.current) return;
      if (!dragBaseOpsRef.current) {
        dragBaseOpsRef.current = selectedSlice.ops;
        dragSliceIdRef.current = selectedSlice.id;
      }
      const source = thresholdSourceRef.current;
      const nextOps = applyThresholdOpForSource(
        dragBaseOpsRef.current,
        t,
        getPolarityForSource(selectedSlice.settings, source),
        source,
        regionTarget,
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
    [
      selectedSlice,
      regionTarget,
      updateSliceById,
      drainPreviewQueue,
      applyThresholdOpForSource,
      getPolarityForSource,
    ],
  );

  const handleCommitThreshold = useCallback(
    (t: number) => {
      if (dragAbortedRef.current) {
        // End of a drag gesture abandoned by switching slices: do not apply it anywhere
        dragAbortedRef.current = false;
        return;
      }
      if (!selectedSlice) return;
      pendingPreviewRef.current = null;
      const baseOps = dragBaseOpsRef.current ?? selectedSlice.ops;
      dragBaseOpsRef.current = null;
      dragSliceIdRef.current = null;
      const source = thresholdSourceRef.current;
      const nextOps = applyThresholdOpForSource(
        baseOps,
        t,
        getPolarityForSource(selectedSlice.settings, source),
        source,
        regionTarget,
      );
      commitOps(selectedSlice, nextOps, { baseOps });
    },
    [selectedSlice, regionTarget, commitOps, applyThresholdOpForSource, getPolarityForSource],
  );

  const handleCancelThresholdDrag = useCallback(() => {
    pendingPreviewRef.current = null;
    dragAbortedRef.current = false;
    const baseOps = dragBaseOpsRef.current;
    dragBaseOpsRef.current = null;
    dragSliceIdRef.current = null;
    const cur = selectedIdRef.current
      ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
      : null;
    if (!cur || !baseOps) return;
    const updated = updateSliceById(cur.id, (s) => ({ ...s, ops: baseOps })) ?? cur;
    void runAnalyzeForSlice(updated.id);
  }, [updateSliceById, runAnalyzeForSlice]);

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
      regionTarget,
    );
    commitOps(selectedSlice, nextOps);
  }, [selectedSlice, regionTarget, commitOps, applyThresholdOpForSource, getPolarityForSource]);

  const handleClear = useCallback(() => {
    if (!selectedSlice || selectedSlice.ops.length === 0) return;
    commitOps(selectedSlice, [], { clearTouched: true });
    showToast(`Cleared ${selectedSlice.id}: the whole slice is Background again`);
  }, [selectedSlice, commitOps, showToast]);

  /** Manual FG/BG mode: nothing is selected until painted (undoable). */
  const handleStartEmpty = useCallback(() => {
    if (!selectedSlice) return;
    commitOps(selectedSlice, [{ type: 'reset', base: 'unselected' }]);
    showToast(`${selectedSlice.id}: manual mode, paint Foreground and Background`);
  }, [selectedSlice, commitOps, showToast]);

  /** Manual mode: assign every unpainted (and not excluded) pixel to Background. */
  const handleFillRestBackground = useCallback(() => {
    if (!selectedSlice) return;
    commitOps(selectedSlice, [
      ...selectedSlice.ops,
      { type: 'fillUnselected', target: 'background' },
    ]);
  }, [selectedSlice, commitOps]);

  const handleClearStack = useCallback(
    async (stackSliceIds: readonly string[]) => {
      const idSet = new Set(stackSliceIds);
      const targetIds = slicesRef.current
        .filter((s) => idSet.has(s.id) && s.ops.length > 0)
        .map((s) => s.id);
      if (targetIds.length === 0) return;
      let cleared = 0;
      await runExclusive('Clearing stack segmentation', async () => {
        for (const id of targetIds) {
          const updated = updateSliceById(id, (prev) => ({
            ...prev,
            ops: [],
            undoStack: [...prev.undoStack, prev.ops],
            redoStack: [],
            touched: false,
            reviewed: false,
            autoSegmented: false,
          }));
          if (!updated) continue;
          cleared++;
          await runAnalyzeForSlice(updated.id);
        }
      });
      showToast(`Cleared segmentation on ${cleared} slice(s)`);
    },
    [updateSliceById, runAnalyzeForSlice, runExclusive, showToast],
  );

  const handleUndo = useCallback(() => {
    const cur = selectedIdRef.current
      ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
      : null;
    if (!cur || cur.undoStack.length === 0) return;
    const prevOps = cur.undoStack[cur.undoStack.length - 1]!;
    const updated =
      updateSliceById(cur.id, (s) => ({
        ...s,
        ops: prevOps,
        undoStack: s.undoStack.slice(0, -1),
        redoStack: [...s.redoStack, s.ops],
        touched: prevOps.length > 0 && !s.autoSegmented,
        autoSegmented: prevOps.length > 0 ? s.autoSegmented : false,
        reviewed: false,
      })) ?? cur;
    void runAnalyzeForSlice(updated.id);
  }, [updateSliceById, runAnalyzeForSlice]);

  const handleRedo = useCallback(() => {
    const cur = selectedIdRef.current
      ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
      : null;
    if (!cur || cur.redoStack.length === 0) return;
    const nextOps = cur.redoStack[cur.redoStack.length - 1]!;
    const updated =
      updateSliceById(cur.id, (s) => ({
        ...s,
        ops: nextOps,
        undoStack: [...s.undoStack, s.ops],
        redoStack: s.redoStack.slice(0, -1),
        touched: nextOps.length > 0,
        autoSegmented: false,
        reviewed: false,
      })) ?? cur;
    void runAnalyzeForSlice(updated.id);
  }, [updateSliceById, runAnalyzeForSlice]);

  const handleBucketFill = useCallback(
    (seed: Point, value: 0 | 1, target: PaintTarget) => {
      const cur = selectedIdRef.current
        ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
        : null;
      if (!cur) return;
      const space = cur.geom ? gridSpaceFromGeom(cur.geom, selectedMapOnlyRef.current) : undefined;
      commitOps(cur, [
        ...cur.ops,
        {
          type: 'fillUnselected',
          seed,
          ...(value === 0 ? { value: 0 } : {}),
          ...(target !== 'foreground' ? { target } : {}),
          ...(space ? { space } : {}),
        },
      ]);
    },
    [commitOps],
  );

  // Global keyboard shortcuts (Undo/Redo, slice navigation, tools, bucket fill, brush size, overlays, help)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      // Yield only to controls that use the key themselves (text fields, selects, slider arrows);
      // a just-clicked checkbox or button must not swallow tool keys, ↑/↓ or Ctrl+Z.
      if (focusedElementOwnsKey(e)) return;

      if (confirmDialog) {
        if (e.key === 'Escape') {
          e.preventDefault();
          setConfirmDialog(null);
        }
        return;
      }

      if (e.key === 'F1' || (e.key === '?' && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        if (!show3DModal && !spectrumCell && !showComparison && !renameDialog) {
          e.preventDefault();
          setShowHelpModal((v) => !v);
        }
        return;
      }

      if (show3DModal || spectrumCell || showHelpModal || showComparison || renameDialog) return;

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
        const order = orderedIdsRef.current;
        if (order.length > 1 && selectedId) {
          e.preventDefault();
          const idx = order.indexOf(selectedId);
          if (idx > 0) {
            handleSelectSliceClick(order[idx - 1]!, { shiftKey: e.shiftKey });
          }
        }
      } else if (e.key === 'ArrowDown' || e.key === 'PageDown') {
        const order = orderedIdsRef.current;
        if (order.length > 1 && selectedId) {
          e.preventDefault();
          const idx = order.indexOf(selectedId);
          if (idx >= 0 && idx + 1 < order.length) {
            handleSelectSliceClick(order[idx + 1]!, { shiftKey: e.shiftKey });
          }
        }
      } else if (key === 'b') {
        setTool('brush');
      } else if (key === 's') {
        setTool('marquee');
      } else if (key === 'l') {
        setTool('lasso');
      } else if (key === 'p') {
        setTool('polygon');
      } else if (key === 'e') {
        setTool('eraser');
      } else if (key === 'g') {
        setTool('bucket');
      } else if (e.key === '[' || e.key === ']') {
        const curSlice = selectedIdRef.current
          ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
          : null;
        const maxR = Math.max(100, Math.round((curSlice?.geom?.cellStep ?? 20) * 4));
        const delta = Math.max(2, Math.round(maxR / 50));
        setBrushRadius((r) =>
          e.key === '[' ? Math.max(1, r - delta) : Math.min(maxR, r + delta),
        );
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
    showComparison,
    renameDialog,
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
    commitOps,
    showToast,
  ]);

  const handleCommitStroke = useCallback(
    (points: Point[], radius: number, value: 0 | 1, target: PaintTarget) => {
      const cur = selectedIdRef.current
        ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
        : null;
      if (!cur) return;
      const space = cur.geom ? gridSpaceFromGeom(cur.geom, selectedMapOnlyRef.current) : undefined;
      const op: MaskOp = {
        type: 'stroke',
        points,
        radius,
        value,
        target,
        ...(space ? { space } : {}),
      };
      commitOps(cur, [...cur.ops, op]);
    },
    [commitOps],
  );

  const handleCommitPolygon = useCallback(
    (points: Point[], value: 0 | 1, target: PaintTarget) => {
      const cur = selectedIdRef.current
        ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
        : null;
      if (!cur) return;
      const space = cur.geom ? gridSpaceFromGeom(cur.geom, selectedMapOnlyRef.current) : undefined;
      const op: MaskOp = {
        type: 'polygon',
        points,
        value,
        target,
        ...(space ? { space } : {}),
      };
      commitOps(cur, [...cur.ops, op]);
    },
    [commitOps],
  );

  const handleCommitLasso = useCallback(
    (points: Point[], value: 0 | 1, target: PaintTarget) => {
      const cur = selectedIdRef.current
        ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
        : null;
      if (!cur) return;
      const space = cur.geom ? gridSpaceFromGeom(cur.geom, selectedMapOnlyRef.current) : undefined;
      const op: MaskOp = {
        type: 'lasso',
        points,
        value,
        target,
        ...(space ? { space } : {}),
      };
      commitOps(cur, [...cur.ops, op]);
    },
    [commitOps],
  );

  const handleChangeObjectPolarity = (polarity: ObjectPolarity) => {
    const cur = selectedIdRef.current
      ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
      : null;
    if (!cur) return;
    const source = thresholdSourceRef.current;
    const updated = updateSliceById(cur.id, (s) => {
      const nextSettings: SliceSettings =
        source === 'brightfield'
          ? { ...s.settings, objectPolarity: polarity }
          : { ...s.settings, mapPolarity: polarity };
      const updatedOps = updateLastThresholdPolarity(s.ops, source, polarity);
      const nextOps = updatedOps ?? s.ops;
      return {
        ...s,
        settings: nextSettings,
        ops: nextOps,
        undoStack: updatedOps ? [...s.undoStack, s.ops] : s.undoStack,
        redoStack: updatedOps ? [] : s.redoStack,
        touched: updatedOps ? true : s.touched,
        reviewed: false,
        autoSegmented: updatedOps ? false : s.autoSegmented,
      };
    });
    if (!updated) return;
    void runAnalyzeForSlice(updated.id);
  };

  const handleChangeSettings = (patch: Partial<SliceSettings>) => {
    const cur = selectedIdRef.current
      ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
      : null;
    if (!cur) return;
    const updated = updateSliceById(cur.id, (s) => ({
      ...s,
      settings: { ...s.settings, ...patch },
    }));
    if (!updated) return;
    void runAnalyzeForSlice(updated.id);
  };

  const handleApplySettingsToAllUntouched = async () => {
    const cur = selectedIdRef.current
      ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
      : null;
    if (!cur) return;
    const tpl: SliceSettings = { ...cur.settings };
    const targetIds = slicesRef.current
      .filter((s) => !s.touched && s.id !== cur.id)
      .map((s) => s.id);
    let applied = 0;
    await runExclusive('Applying settings', async () => {
      for (const id of targetIds) {
        const updated = updateSliceById(id, (prev) => ({
          ...prev,
          settings: { ...tpl },
        }));
        if (!updated) continue;
        applied++;
        await runAnalyzeForSlice(updated.id);
      }
    });
    showToast(`Applied settings to ${applied} untouched slice(s)`);
  };

  const handleChangeFrame = (nextFrame: FrameRect, manuallyEdited = true) => {
    const cur = selectedIdRef.current
      ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
      : null;
    if (!cur) return;
    const updated = updateSliceById(cur.id, (s) => ({
      ...s,
      frame: nextFrame,
      frameManuallyEdited: manuallyEdited,
      reviewed: false,
    }));
    if (!updated) return;
    void runAnalyzeForSlice(updated.id);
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
    const cur = selectedIdRef.current
      ? slicesRef.current.find((s) => s.id === selectedIdRef.current)
      : null;
    if (!cur) return;
    // If frame was auto-placed without a detected yellow frame and no manual edits/ops exist yet,
    // resize the auto-placed frame to match the new calibration scale.
    const shouldResizeAutoFrame =
      cur.detectedFrame === null && !cur.frameManuallyEdited && cur.ops.length === 0;
    const nextFrame = shouldResizeAutoFrame
      ? (computeAutoFitCentreFrame({
          fitCenterX: cur.fitCenterX,
          fitCenterY: cur.fitCenterY,
          effectivePxPerMm: pxPerMm,
          stepMm: cur.stepMm,
          N: cur.N,
          imgWidth: cur.width,
          imgHeight: cur.height,
        }) ?? cur.frame)
      : cur.frame;

    const updated = updateSliceById(cur.id, (s) => ({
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
    if (!updated) return;
    void runAnalyzeForSlice(updated.id);
  };

  // Batch processing (Section 8), scoped to the given slices (normally the active stack)
  const handleRunBatch = async (scopeIds: readonly string[]) => {
    if (isBusy || exclusiveRef.current || scopeIds.length === 0) return;
    exclusiveRef.current = 'Batch';
    setIsBatchRunning(true);
    batchCancelRef.current = false;

    try {
      const scope = new Set(scopeIds);
      const currentSlices = slicesRef.current.filter((s) => scope.has(s.id));
      const templateSettings = selectedSlice?.settings ?? DEFAULT_SLICE_SETTINGS;
      const plan = buildBatchPlan(
        currentSlices.map((s) => ({
          id: s.id,
          ops: s.ops,
          touched: s.touched,
          autoSegmented: s.autoSegmented,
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
          let nextOps: MaskOp[] | null = null;

          if (item.runOtsu) {
            const sMapOnly = isSliceMapOnly(s, dismissBfRef.current);
            const batchSource = thresholdSourceRef.current;
            const otsu = await workerRef.current!.computeOtsu(
              s.id,
              s.frame,
              cropToScanRef.current,
              batchSource,
              sMapOnly,
            );
            const threshOp: MaskOp =
              batchSource === 'brightfield' && !sMapOnly
                ? { type: 'threshold', threshold: otsu.otsuThreshold, object: item.objectPolarity }
                : {
                    type: 'mapThreshold',
                    param: batchSource === 'brightfield' ? 'shift' : batchSource,
                    threshold: otsu.otsuThreshold,
                    object: item.mapPolarity,
                  };
            nextOps = [threshOp];
          }

          // Commit to the slice record first, then analyze from the live record: if another
          // request for this slice supersedes ours, it already sees these ops and settings.
          const committedOps = nextOps;
          updateSliceById(s.id, (prev) => ({
            ...prev,
            settings: item.settings,
            ...(committedOps
              ? {
                  ops: committedOps,
                  undoStack: [...prev.undoStack, prev.ops],
                  redoStack: [],
                  autoSegmented: true,
                  reviewed: false,
                }
              : {}),
          }));
          await runAnalyzeForSlice(s.id);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          updateSliceById(s.id, (prev) => ({ ...prev, lastError: msg, analyzing: false }));
        }

        setBatchProgress({ done: i + 1, total: plan.length });
      }
    } finally {
      exclusiveRef.current = null;
      setIsBatchRunning(false);
    }
  };

  const handleApply3DCutoffTo2D = async (
    param: ParameterKey,
    threshold: number,
    keepHigher: boolean,
    fillRemainingBg: boolean,
    targetIds: readonly string[],
  ) => {
    setShow3DModal(false);
    const polarity: ObjectPolarity = keepHigher ? 'bright' : 'dark';
    let appliedCount = 0;
    await runExclusive('Applying 3D cutoff', async () => {
      for (const id of targetIds) {
        const live = slicesRef.current.find((x) => x.id === id);
        if (!live || !live.geom) continue;
        const threshOp: MaskOp = { type: 'mapThreshold', param, threshold, object: polarity };
        const nextOps: MaskOp[] = fillRemainingBg
          ? [threshOp]
          : [{ type: 'reset', base: 'unselected' }, threshOp];
        const updated = updateSliceById(id, (prev) => ({
          ...prev,
          ops: nextOps,
          settings: { ...prev.settings, mapPolarity: polarity },
          undoStack: [...prev.undoStack, prev.ops],
          redoStack: [],
          touched: true,
          reviewed: false,
          autoSegmented: false,
        }));
        if (!updated) continue;
        appliedCount++;
        await runAnalyzeForSlice(updated.id);
      }
    });
    showToast(`Applied 3D ${param} threshold to ${appliedCount} slice(s)`);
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
    () => orderedIds.filter((id) => sliceMeta.get(id)?.status === 'flagged'),
    [orderedIds, sliceMeta],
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
      if (s.reviewed) {
        entry.reviewed = true;
      }
      if (s.autoSegmented && s.ops.length > 0) {
        entry.autoSegmented = true;
      }
      map[s.id] = entry;
    }
    downloadTextFile(
      serializeSession(map, {
        dismissBf,
        stackMode,
        displayNames: pruneSliceNames(displayNames, new Set(slices.map((s) => s.id))),
      }),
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
    if (exclusiveRef.current) return;
    try {
      const text = await file.text();
      const session = parseSession(text);
      await runExclusive('Restoring session', () => restoreSession(session));
    } catch (err) {
      setSessionMessage(err instanceof Error ? err.message : String(err));
    }
  };

  const restoreSession = async (session: ReturnType<typeof parseSession>) => {
    if (session.stackMode) {
      setStackMode(session.stackMode);
    }
    if (session.displayNames) {
      setDisplayNames(session.displayNames);
    }
    const dismissBfChanged =
      typeof session.dismissBf === 'boolean' && session.dismissBf !== dismissBfRef.current;
    if (dismissBfChanged && typeof session.dismissBf === 'boolean') {
      // Cancel any in-flight dismissBf loop and suppress the duplicate effect run;
      // this handler re-analyzes every slice with its restored (or current) ops.
      dismissBfRunIdRef.current++;
      skipNextDismissBfEffectRef.current = true;
      dismissBfRef.current = session.dismissBf;
      setDismissBf(session.dismissBf);
      if (session.dismissBf) {
        setViewerParamMap((cur) => cur ?? 'shift');
      }
    }
    let restored = 0;
    const targetIds = slicesRef.current.map((s) => s.id);

    for (const id of targetIds) {
      const s = slicesRef.current.find((x) => x.id === id);
      if (!s) continue;
      const entry = session.slices[s.id];
      if (!entry) {
        if (dismissBfChanged) {
          await runAnalyzeForSlice(s.id);
        }
        continue;
      }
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
        touched: entry.ops.length > 0 && !entry.autoSegmented,
        autoSegmented: Boolean(entry.autoSegmented) && entry.ops.length > 0,
        reviewed: Boolean(entry.reviewed),
      }));
      await runAnalyzeForSlice(s.id);
    }

    const manual = (session.legacyManualSlices ?? []).filter((id) =>
      slicesRef.current.some((s) => s.id === id),
    ).length;
    setSessionMessage(
      `Session restored for ${restored} matching slice(s).` +
        (manual > 0
          ? ` ${manual} older slice(s) kept their manual FG/BG selection (unpainted areas excluded).`
          : ''),
    );
  };

  // Exports
  const handleExportResultsCsv = () => {
    const csv = buildResultsCsv(
      slices.map((s) => ({
        acquisition: s.id,
        zAbs: s.zAbs,
        stats: s.stats,
        boxPlots: s.boxPlots,
        settings: s.settings,
        threshold: getLastThreshold(s.ops),
        thresholdSource: getLastThresholdSource(s.ops),
        stack: describeStackForExport(stackBySliceId.get(s.id)),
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
      message: `Clear the current segmentation on "${selectedSlice.id}"? This resets the slice to unselected (undoable with Ctrl+Z).`,
      confirmLabel: 'Clear slice',
      onConfirm: () => {
        setConfirmDialog(null);
        handleClear();
      },
    });
  }, [selectedSlice, handleClear]);

  const requestClearStackConfirm = useCallback(() => {
    const stackIds = [...activeStackIdsRef.current];
    const idSet = new Set(stackIds);
    const segmentedCount = slicesRef.current.filter(
      (s) => idSet.has(s.id) && s.ops.length > 0,
    ).length;
    if (segmentedCount === 0) return;
    setConfirmDialog({
      title: `Clear ${activeStackName} segmentation`,
      message: `Clear the segmentation on all ${segmentedCount} segmented slice(s) in ${activeStackName}? Every slice will be reset to unselected (undoable per slice with Ctrl+Z).`,
      confirmLabel: 'Clear stack',
      onConfirm: () => {
        setConfirmDialog(null);
        void handleClearStack(stackIds);
      },
    });
  }, [handleClearStack, activeStackName]);

  const openViewerContextMenu = useCallback(
    (e: React.MouseEvent, cell: { i: number; j: number } | null) => {
      if (!selectedSlice) return;
      const stackIdSet = new Set(activeStackIdsRef.current);
      const hasStackSeg = slicesRef.current.some((s) => stackIdSet.has(s.id) && s.ops.length > 0);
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
          label: `Clear segmentation (${activeStackName})…`,
          disabled: !hasStackSeg,
          onClick: requestClearStackConfirm,
        },
      );
      if (activeStackIdsRef.current.length >= 2) {
        items.push({
          label: `Open 3D Explorer (${activeStackName})…`,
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
      activeStackName,
    ],
  );

  const openMapCellContextMenu = useCallback(
    (e: React.MouseEvent, param: ParameterKey, i: number, j: number) => {
      if (!selectedSlice || !selectedSlice.geom) return;
      const pointId = j * selectedSlice.geom.nx + i;
      const hasFile = selectedSlice.spectraFiles.has(pointId);
      const stackIdSet = new Set(activeStackIdsRef.current);
      const hasStackSeg = slicesRef.current.some((s) => stackIdSet.has(s.id) && s.ops.length > 0);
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
          label: `Clear segmentation (${activeStackName})…`,
          disabled: !hasStackSeg,
          onClick: requestClearStackConfirm,
        },
      ];
      if (activeStackIdsRef.current.length >= 2) {
        items.push({
          label: `Open 3D Explorer (${activeStackName})…`,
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
      activeStackName,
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

      slicesRef.current = remaining;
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
          label: 'Rename slice…',
          dividerBefore: true,
          disabled: selCount > 1,
          onClick: () => openRenameSlice(sliceId),
        },
        ...(() => {
          const st = stackBySliceId.get(sliceId);
          if (!isNamedStack(st)) return [];
          const name = stackDisplayName(st, displayNames);
          return [
            { label: `Rename stack ${name}…`, onClick: () => openRenameStack(st) },
            {
              label: `Add ${name} to comparison graph`,
              onClick: () => addStackToComparison(st),
            },
          ];
        })(),
        {
          label: 'Add slice to comparison graph',
          disabled: selCount > 1,
          onClick: () => addSliceToComparison(sliceId),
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
    [
      isBusy,
      flaggedIds,
      commitOps,
      showToast,
      removeSlicesByIds,
      stackBySliceId,
      isNamedStack,
      displayNames,
      openRenameSlice,
      openRenameStack,
      addSliceToComparison,
      addStackToComparison,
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

  const selectedWorkflow = useMemo(() => {
    if (!selectedSlice || !selectedMeta) return null;
    return deriveWorkflow({
      mapOnly: selectedMapOnly,
      frameAutoPlaced: sliceHasUsableBf(selectedSlice) && selectedSlice.detectedFrame === null,
      flags: selectedMeta.flags,
      opsCount: selectedSlice.ops.length,
      fgN: selectedSlice.stats?.foreground.shift.n ?? null,
      bgN: selectedSlice.stats?.background.shift.n ?? null,
      reviewed: selectedSlice.reviewed,
    });
  }, [selectedSlice, selectedMeta, selectedMapOnly]);

  // Preview of what Run batch will do (shown under the button)
  const batchPreview = useMemo(() => {
    if (!selectedSlice || batchScopeIds.length === 0) return null;
    const scope = new Set(batchScopeIds);
    const inputs = slices
      .filter((s) => scope.has(s.id))
      .map((s) => ({
        id: s.id,
        ops: s.ops,
        touched: s.touched,
        autoSegmented: s.autoSegmented,
        settings: s.settings,
      }));
    const plan = buildBatchPlan(inputs, {
      segmentUntouchedWithOtsu,
      templateSettings: selectedSlice.settings,
    });
    return {
      templateName: sliceDisplayName(selectedSlice.id, displayNames),
      ...summarizeBatchPlan(inputs, plan, selectedSlice.id),
    };
  }, [selectedSlice, batchScopeIds, slices, segmentUntouchedWithOtsu, displayNames]);

  const summaryRows = useMemo(
    () =>
      // Z profiles and the summary table describe the active stack only
      activeStackSlices.map((s) => ({
        id: s.id,
        displayName: sliceDisplayName(s.id, displayNames),
        timestampMs: s.timestampMs,
        suffix: s.suffix,
        zAbs: s.zAbs,
        status: sliceMeta.get(s.id)?.status ?? ('unselected' as const),
        hasUsableBf: sliceHasUsableBf(s),
        stats: s.stats,
      })),
    [activeStackSlices, sliceMeta, displayNames],
  );

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-brand">
          <h1>Brillouin Map Analyzer</h1>
          {busyTask ? (
            <span className="muted">{busyTask}…</span>
          ) : (
            sessionMessage && <span className="muted">{sessionMessage}</span>
          )}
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
            disabled={isBusy || activeStackSlices.length < 2}
            title={
              activeStackSlices.length < 2
                ? 'Select a slice in a stack of at least 2 slices to open the 3D Voxel Explorer'
                : `Explore ${activeStackName} (${activeStackSlices.length} slices) in 3D`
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
              <span>
                Slices ({slices.length})
                {stackMode === 'position' && slices.length > 0 && (
                  <span className="muted" style={{ fontWeight: 400 }}>
                    {' '}
                    · {stacks.filter((st) => st.index > 0).length} stacks
                  </span>
                )}
              </span>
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

            {slices.length > 0 && (
              <div className="stack-mode-row">
                <span className="title-with-help muted">
                  Group
                  <HelpTip title="Stack grouping">
                    <strong>By position</strong> groups acquisitions taken at the same stage X/Y
                    with the same scan step into one z-stack, sorted by Z. The 3D Explorer, Z
                    profiles, colour scale lock, <em>Copy mask from previous slice</em> and Batch
                    work on the stack of the selected slice. <strong>One stack</strong> treats the
                    whole folder as a single stack in acquisition order.
                  </HelpTip>
                </span>
                <div className="segmented" role="group" aria-label="Slice grouping">
                  <button
                    type="button"
                    className={stackMode === 'position' ? 'active' : ''}
                    aria-pressed={stackMode === 'position'}
                    onClick={() => setStackMode('position')}
                  >
                    By position
                  </button>
                  <button
                    type="button"
                    className={stackMode === 'single' ? 'active' : ''}
                    aria-pressed={stackMode === 'single'}
                    onClick={() => setStackMode('single')}
                  >
                    One stack
                  </button>
                </div>
              </div>
            )}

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
                (() => {
                  const byId = new Map(slices.map((s) => [s.id, s] as const));
                  const renderRow = (id: string) => {
                    const s = byId.get(id);
                    if (!s) return null;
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
                            {sliceDisplayName(s.id, displayNames)}
                          </span>
                          <span className={`pill pill-${m.status}`}>{SLICE_STATUS_LABEL[m.status]}</span>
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
                  };

                  if (stackMode === 'single') {
                    return stacks.flatMap((st) => st.sliceIds.map(renderRow));
                  }

                  const toggleCollapsed = (key: string) =>
                    setCollapsedStacks((prev) => {
                      const next = new Set(prev);
                      if (next.has(key)) next.delete(key);
                      else next.add(key);
                      return next;
                    });

                  const multi = stacks.filter((st) => st.index > 0);
                  const singles = stacks.filter((st) => st.index === 0);
                  const blocks = multi.map((st) => {
                    const collapsed = collapsedStacks.has(st.key);
                    const isActiveStack = activeStack?.key === st.key;
                    return (
                      <div
                        key={st.key}
                        className={`stack-block${isActiveStack ? ' active' : ''}`}
                      >
                        <button
                          type="button"
                          className="stack-header"
                          aria-expanded={!collapsed}
                          title={`${stackDisplayName(st, displayNames)}: ${formatStackPosition(st)} · ${formatStackGrid(st)} • Right-click to rename`}
                          onClick={() => toggleCollapsed(st.key)}
                          onContextMenu={(e) => {
                            e.preventDefault();
                            setContextMenu({
                              x: e.clientX,
                              y: e.clientY,
                              items: [
                                { label: `Rename ${stackDisplayName(st, displayNames)}…`, onClick: () => openRenameStack(st) },
                                {
                                  label: `Add ${stackDisplayName(st, displayNames)} to comparison graph`,
                                  onClick: () => addStackToComparison(st),
                                },
                              ],
                            });
                          }}
                        >
                          <span className="stack-header-top">
                            <span className="stack-chevron">{collapsed ? '▸' : '▾'}</span>
                            <span className="stack-name">{stackDisplayName(st, displayNames)}</span>
                            <span className="stack-count mono">{st.sliceIds.length}</span>
                          </span>
                          <span className="stack-sub mono">
                            {formatStackPosition(st)} · {formatStackGrid(st)} ·{' '}
                            {formatStackZRange(st)}
                          </span>
                        </button>
                        {!collapsed && (
                          <div className="stack-children">{st.sliceIds.map(renderRow)}</div>
                        )}
                      </div>
                    );
                  });
                  if (singles.length > 0) {
                    const collapsed = collapsedStacks.has('singles');
                    const isActiveStack = activeStack?.index === 0;
                    blocks.push(
                      <div
                        key="singles"
                        className={`stack-block singles${isActiveStack ? ' active' : ''}`}
                      >
                        <button
                          type="button"
                          className="stack-header"
                          aria-expanded={!collapsed}
                          title="Acquisitions with no other scan at the same stage position and step"
                          onClick={() => toggleCollapsed('singles')}
                        >
                          <span className="stack-header-top">
                            <span className="stack-chevron">{collapsed ? '▸' : '▾'}</span>
                            <span className="stack-name">Single scans</span>
                            <span className="stack-count mono">{singles.length}</span>
                          </span>
                        </button>
                        {!collapsed && (
                          <div className="stack-children">
                            {singles.flatMap((st) => st.sliceIds.map(renderRow))}
                          </div>
                        )}
                      </div>,
                    );
                  }
                  return blocks;
                })()
              )}
            </div>
          </div>

          <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <div className="panel-title">
              <span className="title-with-help">
                Batch Processing
                <HelpTip title="Batch Processing">
                  Re-analyzes the slices in scope (the selected slice&apos;s stack, or all loaded
                  slices) and propagates your active slice&apos;s settings to all{' '}
                  <strong>untouched</strong> slices. Manually edited slices are never
                  overwritten. When Otsu is checked, untouched slices (and slices segmented by an
                  earlier batch) are auto-segmented on the currently active threshold source
                  (Brightfield or maximized Brillouin map). Batch Otsu can be undone per slice.
                </HelpTip>
              </span>
            </div>
            {stackMode === 'position' && (
              <div className="stack-mode-row">
                <span className="muted">Run on</span>
                <div className="segmented" role="group" aria-label="Batch scope">
                  <button
                    type="button"
                    className={batchScope === 'stack' ? 'active' : ''}
                    aria-pressed={batchScope === 'stack'}
                    disabled={isBusy}
                    title={`Only the ${activeStackSlices.length} slice(s) of ${activeStackName}`}
                    onClick={() => setBatchScope('stack')}
                  >
                    {activeStack && activeStack.index > 0
                      ? stackDisplayName(activeStack, displayNames)
                      : 'This scan'}{' '}
                    (
                    {activeStackSlices.length})
                  </button>
                  <button
                    type="button"
                    className={batchScope === 'all' ? 'active' : ''}
                    aria-pressed={batchScope === 'all'}
                    disabled={isBusy}
                    onClick={() => setBatchScope('all')}
                  >
                    All slices ({slices.length})
                  </button>
                </div>
              </div>
            )}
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
              <div className="muted" style={{ fontSize: 11, marginTop: -2 }}>
                Otsu target:{' '}
                <span className="mono" style={{ color: 'var(--text-primary)' }}>
                  {thresholdSource === 'brightfield'
                    ? 'Brightfield'
                    : thresholdSource === 'shift'
                      ? 'Shift map'
                      : thresholdSource === 'fwhm'
                        ? 'FWHM map'
                        : 'Amplitude map'}
                </span>{' '}
                · the rest stays Background
              </div>
            )}
            <div className="btn-row">
              <button
                type="button"
                className="primary"
                style={{ flex: 1 }}
                disabled={isBusy || batchScopeIds.length === 0}
                onClick={() => void handleRunBatch(batchScopeIds)}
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
            {batchPreview && (
              <div className="muted" style={{ fontSize: 11 }} aria-live="polite">
                Settings from{' '}
                <span style={{ color: 'var(--text-primary)' }}>{batchPreview.templateName}</span>
                {' → '}
                {batchPreview.settingsCopied} untouched slice
                {batchPreview.settingsCopied === 1 ? '' : 's'}
                {segmentUntouchedWithOtsu && (
                  <>
                    {' · '}
                    {batchPreview.otsu} will be segmented with Otsu
                  </>
                )}
                {batchPreview.keptSegmented > 0 && (
                  <>
                    {' · '}
                    {batchPreview.keptSegmented} with a mask kept as is
                  </>
                )}
              </div>
            )}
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
            hasMask={Boolean(selectedSlice)}
            onExportResultsCsv={handleExportResultsCsv}
            onExportCellsCsv={handleExportCellsCsv}
            onExportMaskPng={() => {
              if (!selectedSlice) return;
              const sliceSnap = selectedSlice;
              void (async () => {
                try {
                  const masks = await ensureMasksForSlice(sliceSnap.id);
                  if (masks) {
                    await exportMaskPng(
                      masks.foregroundMask,
                      masks.maskWidth,
                      masks.maskHeight,
                      sliceSnap.id,
                    );
                  }
                } catch (err) {
                  showToast(
                    `Failed to export mask PNG: ${err instanceof Error ? err.message : String(err)}`,
                  );
                }
              })();
            }}
            onExportRegionMapPng={() => {
              if (selectedSlice?.geom && selectedSlice.regions) {
                void exportRegionMapPng(selectedSlice.regions, selectedSlice.geom, selectedSlice.id);
              }
            }}
            onExportOverlayPng={() => {
              if (!selectedSlice) return;
              const activeParam = effectiveViewerParamMap;
              const sliceSnap = selectedSlice;
              void (async () => {
                try {
                  const masks = showMask ? await ensureMasksForSlice(sliceSnap.id) : null;
                  await exportOverlayPng(
                    sliceSnap.bfRgba,
                    selectedMapOnly
                      ? (masks?.maskWidth ?? sliceSnap.maskWidth)
                      : sliceSnap.width,
                    selectedMapOnly
                      ? (masks?.maskHeight ?? sliceSnap.maskHeight)
                      : sliceSnap.height,
                    sliceSnap.geom,
                    sliceSnap.regions,
                    masks?.foregroundMask ?? sliceSnap.foregroundMask,
                    masks?.backgroundMask ?? sliceSnap.backgroundMask,
                    {
                      cropToScan: selectedMapOnly ? true : cropToScan,
                      dismissBf: selectedMapOnly,
                      maskWidth: masks?.maskWidth ?? sliceSnap.maskWidth,
                      maskHeight: masks?.maskHeight ?? sliceSnap.maskHeight,
                      maskAlignedToScan: sliceSnap.maskAlignedToScan,
                      paramData: activeParam ? sliceSnap.maps[activeParam] : null,
                      paramRange:
                        activeParam && lockStackScale ? stackRanges[activeParam] : null,
                      colormap,
                      mapOpacity,
                      showMask,
                      showRegions,
                      showCentres,
                    },
                    sliceSnap.id,
                  );
                } catch (err) {
                  showToast(
                    `Failed to export overlay PNG: ${err instanceof Error ? err.message : String(err)}`,
                  );
                }
              })();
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
          <WorkflowSteps
            summary={selectedWorkflow}
            disabled={isBusy}
            onOpenSetup={() => setCenterTab('setup')}
            onOpenStats={() => setCenterTab('stats')}
            onAutoOtsu={handleAutoOtsu}
            onMarkReviewed={handleMarkReviewed}
          />
          <BFViewer
            bfRgba={selectedSlice?.bfRgba ?? null}
            width={selectedSlice?.width ?? 0}
            height={selectedSlice?.height ?? 0}
            maskWidth={selectedSlice?.maskWidth ?? selectedSlice?.width ?? 0}
            maskHeight={selectedSlice?.maskHeight ?? selectedSlice?.height ?? 0}
            maskAlignedToScan={selectedSlice?.maskAlignedToScan ?? false}
            roiNotFound={Boolean(
              selectedSlice && sliceHasUsableBf(selectedSlice) && selectedSlice.detectedFrame === null,
            )}
            scalePxPerMm={selectedSlice?.scaleInfo.effectivePxPerMm ?? null}
            frame={selectedSlice?.frame ?? null}
            geom={selectedSlice?.geom ?? null}
            regions={selectedSlice?.regions ?? null}
            maps={selectedSlice?.maps ?? null}
            foregroundMask={selectedSlice?.foregroundMask ?? null}
            backgroundMask={selectedSlice?.backgroundMask ?? null}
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
            overlayStyle={overlayStyle}
            onChangeOverlayStyle={handleChangeOverlayStyle}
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
            mapOpacity={mapOpacity}
            isBusy={isBusy}
            isLoading={isLoadingFolder}
            loadProgress={loadProgress}
            isModalOpen={Boolean(
              show3DModal || spectrumCell || showHelpModal || confirmDialog || showComparison || renameDialog,
            )}
            onChangeRegionOpacity={setRegionOpacity}
            onChangeMapOpacity={setMapOpacity}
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
            onBucketFill={handleBucketFill}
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
              <ErrorBoundary label="Stats tab">
                <StatsTabContent
                  hasSelectedSlice={Boolean(selectedSlice)}
                  isComputing={isBusy || anyAnalyzing}
                  lastError={selectedSlice?.lastError ?? null}
                  geom={selectedSlice?.geom ?? null}
                  stats={selectedSlice?.stats ?? null}
                  boxPlots={selectedSlice?.boxPlots ?? null}
                  boxPlotParam={boxPlotParam}
                  onChangeBoxPlotParam={setBoxPlotParam}
                  sliceName={selectedSlice ? sliceDisplayName(selectedSlice.id, displayNames) : null}
                  stackName={isNamedStack(activeStack) ? stackDisplayName(activeStack, displayNames) : null}
                  comparisonCount={comparisonEntries.length}
                  onAddSliceToComparison={() => {
                    if (selectedSlice) addSliceToComparison(selectedSlice.id);
                  }}
                  onAddStackToComparison={() => {
                    if (isNamedStack(activeStack)) addStackToComparison(activeStack);
                  }}
                  onOpenComparison={() => setShowComparison(true)}
                  onRetry={() => {
                    if (!selectedSlice) return;
                    void runAnalyzeForSlice(selectedSlice.id);
                  }}
                />
              </ErrorBoundary>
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
                status={selectedMeta?.status ?? 'unselected'}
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
          overlayStyle={overlayStyle}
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
          onStartEmpty={handleStartEmpty}
          onFillRestBackground={handleFillRestBackground}
          baseRegion={selectedSlice ? getBaseRegion(selectedSlice.ops) : 'background'}
          onCopyPrevMask={handleCopyPrevMask}
          onChangeTool={setTool}
          onChangeMaskTarget={setMaskTarget}
          onToggleEraseMode={() => setEraseMode((v) => !v)}
          onChangeBrushRadius={setBrushRadius}
          onUndo={handleUndo}
          onRedo={handleRedo}
          onInvert={() => {
            if (selectedSlice) {
              commitOps(selectedSlice, [...selectedSlice.ops, { type: 'invert' }]);
            }
          }}
          onFillHoles={() => {
            if (selectedSlice) {
              commitOps(selectedSlice, [
                ...selectedSlice.ops,
                {
                  type: 'fillHoles',
                  ...(regionTarget === 'background' ? { target: regionTarget } : {}),
                },
              ]);
            }
          }}
          onRemoveSmall={(minAreaUm2) => {
            if (selectedSlice) {
              commitOps(selectedSlice, [
                ...selectedSlice.ops,
                {
                  type: 'removeSmall',
                  minAreaUm2,
                  ...(regionTarget === 'background' ? { target: regionTarget } : {}),
                },
              ]);
            }
          }}
          onChangeSettings={handleChangeSettings}
          onApplySettingsToAllUntouched={handleApplySettingsToAllUntouched}
        />
      </main>

      <ResultsPanel
        title={
          activeStack && activeStack.index > 0
            ? `${stackDisplayName(activeStack, displayNames)} · ${formatStackPosition(activeStack)}`
            : activeStack && stackMode === 'single'
              ? stackDisplayName(activeStack, displayNames)
              : undefined
        }
        summaryRows={summaryRows}
        selectedSliceId={selectedId}
        selectedSliceIds={selectedIds}
        onSelectSlice={handleSelectSliceClick}
        onContextMenuSlice={openSliceContextMenu}
      />

      {show3DModal && activeStackSlices.length >= 2 && (
        <Voxel3DModal
          slices={activeStackSlices}
          initialColormap={colormap}
          onApplyCutoffTo2D={(param, threshold, keepHigher, fillRemainingBg) => {
            void handleApply3DCutoffTo2D(
              param,
              threshold,
              keepHigher,
              fillRemainingBg,
              activeStackSlices.map((s) => s.id),
            );
          }}
          onClose={() => setShow3DModal(false)}
        />
      )}

      {showComparison && (
        <ComparisonModal
          conditions={comparisonConditions}
          initialParam={boxPlotParam}
          text={comparisonText}
          onChangeText={setComparisonText}
          onRenameCondition={(uid, label) =>
            setComparisonEntries((prev) =>
              prev.map((e) => {
                if (e.uid !== uid) return e;
                const { labelOverride: _old, ...rest } = e;
                return label ? { ...rest, labelOverride: label } : rest;
              }),
            )
          }
          onRemoveCondition={(uid) =>
            setComparisonEntries((prev) => prev.filter((e) => e.uid !== uid))
          }
          onGroupConditions={(uids, label) =>
            setComparisonEntries((prev) => groupComparisonEntries(prev, uids, label))
          }
          onUngroupCondition={(uid) => {
            const r = ungroupComparisonEntry(
              comparisonEntries,
              uid,
              () => `cmp-${++comparisonUidRef.current}`,
            );
            if (r.result === 'full') {
              showToast(
                `Ungrouping would need more than ${MAX_COMPARISON_CONDITIONS} columns: remove a column first`,
              );
              return;
            }
            setComparisonEntries(r.entries);
          }}
          onRemoveMember={(uid, index) =>
            setComparisonEntries((prev) => removeComparisonMember(prev, uid, index))
          }
          onSetReplicatePerSlice={(uid, perSlice) =>
            setComparisonEntries((prev) =>
              prev.map((e) => {
                if (e.uid !== uid) return e;
                const { replicatePerSlice: _old, ...rest } = e;
                return perSlice ? { ...rest, replicatePerSlice: true } : rest;
              }),
            )
          }
          onClearConditions={() => setComparisonEntries([])}
          onClose={() => setShowComparison(false)}
        />
      )}

      {renameDialog && (
        <RenameDialog
          title={renameDialog.title}
          hint={renameDialog.hint}
          initialValue={renameDialog.initialValue}
          defaultName={renameDialog.defaultName}
          onSubmit={(name) => {
            renameDialog.onSubmit(name);
            setRenameDialog(null);
          }}
          onCancel={() => setRenameDialog(null)}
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
        <ConfirmDialog
          title={confirmDialog.title}
          message={confirmDialog.message}
          confirmLabel={confirmDialog.confirmLabel}
          onConfirm={confirmDialog.onConfirm}
          onCancel={() => setConfirmDialog(null)}
        />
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

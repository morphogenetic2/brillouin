import React, { useCallback, useEffect, useRef, useState } from 'react';
import type {
  GridGeometry,
  ParameterKey,
  SliceBoxPlots,
  SliceStats,
} from '../core/types';
import { AllSlicesPanel, type SummarySliceRow } from './AllSlicesPanel';
import { BoxPlot } from './BoxPlot';
import { IconDownload, IconSave } from './Icons';

const PARAM_ROWS: readonly { key: ParameterKey; label: string; digits: number }[] = [
  { key: 'shift', label: 'Shift (GHz)', digits: 4 },
  { key: 'fwhm', label: 'FWHM (GHz)', digits: 4 },
  { key: 'amplitude', label: 'Amplitude', digits: 2 },
];

/** Table : plot width split of the Stats tab, kept between visits. */
const STATS_SPLIT_KEY = 'bma_stats_split';
const STATS_SPLIT_DEFAULT = 0.42;
/** Narrowest table / plot before the two are stacked instead of side by side. */
const STATS_TABLE_MIN = 320;
const STATS_PLOT_MIN = 420;
const STATS_SPLITTER_W = 12;

function readStatsSplit(): number {
  try {
    const v = Number(localStorage.getItem(STATS_SPLIT_KEY));
    if (Number.isFinite(v) && v >= 0.15 && v <= 0.85) return v;
  } catch {
    // ignore storage errors on restricted file:// origins
  }
  return STATS_SPLIT_DEFAULT;
}

function saveStatsSplit(v: number): void {
  try {
    localStorage.setItem(STATS_SPLIT_KEY, String(v));
  } catch {
    // ignore
  }
}

/** Keeps both sides at least their minimum width for a container of width `w`. */
function clampStatsSplit(ratio: number, w: number): number {
  const usable = Math.max(1, w - STATS_SPLITTER_W);
  const lo = Math.max(0.15, STATS_TABLE_MIN / usable);
  const hi = Math.min(0.85, 1 - STATS_PLOT_MIN / usable);
  if (lo > hi) return STATS_SPLIT_DEFAULT;
  return Math.max(lo, Math.min(hi, ratio));
}

export interface StatsTabContentProps {
  hasSelectedSlice: boolean;
  isComputing: boolean;
  lastError: string | null;
  geom: GridGeometry | null;
  stats: SliceStats | null;
  boxPlots: SliceBoxPlots | null;
  boxPlotParam: ParameterKey;
  onChangeBoxPlotParam: (p: ParameterKey) => void;
  onRetry: () => void;
  sliceName?: string | null;
  stackName?: string | null;
  comparisonCount?: number;
  onAddSliceToComparison?: () => void;
  onAddStackToComparison?: () => void;
  onOpenComparison?: () => void;
}

export const StatsTabContent: React.FC<StatsTabContentProps> = ({
  hasSelectedSlice,
  isComputing,
  lastError,
  geom,
  stats,
  boxPlots,
  boxPlotParam,
  onChangeBoxPlotParam,
  onRetry,
  sliceName,
  stackName,
  comparisonCount,
  onAddSliceToComparison,
  onAddStackToComparison,
  onOpenComparison,
}) => {
  const fmtMeanSd = (
    mean: number | undefined,
    sd: number | undefined,
    n: number | undefined,
    digits: number,
  ) => {
    if (!n) return '0 ± 0';
    const meanStr = mean !== undefined && Number.isFinite(mean) ? mean.toFixed(digits) : '—';
    const sdStr = sd !== undefined && Number.isFinite(sd) ? sd.toFixed(digits) : '—';
    return `${meanStr} ± ${sdStr}`;
  };

  const gridRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [split, setSplit] = useState(readStatsSplit);
  const [dragging, setDragging] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width;
      if (w !== undefined) setWidth(w);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => () => dragCleanupRef.current?.(), []);

  // Too narrow for both side by side: stack them, so the table never runs under the plot
  const stacked = width > 0 && width < STATS_TABLE_MIN + STATS_PLOT_MIN + STATS_SPLITTER_W;
  const ratio = clampStatsSplit(split, width || 1200);

  const handleSplitterDown = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    const el = gridRef.current;
    if (!el) return;
    e.preventDefault();
    dragCleanupRef.current?.();
    setDragging(true);
    const rect = el.getBoundingClientRect();
    const ratioAt = (x: number) =>
      clampStatsSplit((x - rect.left - STATS_SPLITTER_W / 2) / (rect.width - STATS_SPLITTER_W), rect.width);
    const onMove = (ev: PointerEvent) => setSplit(ratioAt(ev.clientX));
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      dragCleanupRef.current = null;
    };
    const onUp = (ev: PointerEvent) => {
      const final = ratioAt(ev.clientX);
      setSplit(final);
      saveStatsSplit(final);
      setDragging(false);
      cleanup();
    };
    const onCancel = () => {
      setDragging(false);
      cleanup();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    dragCleanupRef.current = cleanup;
  }, []);

  return (
    <div
      ref={gridRef}
      className={`results-top-grid${stacked ? ' stacked' : ''}`}
      style={
        stacked
          ? undefined
          : {
              gridTemplateColumns: `minmax(0, ${ratio}fr) ${STATS_SPLITTER_W}px minmax(0, ${1 - ratio}fr)`,
            }
      }
    >
      <div className="panel stats-table-panel" style={{ background: 'var(--bg-card)' }}>
        <div className="panel-title">
          <span>Slice Statistics</span>
          {isComputing && <span className="muted">Analysing…</span>}
        </div>

        {lastError && (
          <div className="error-banner" style={{ marginBottom: 8 }}>
            <span>{lastError}</span>
            <button type="button" className="small" onClick={onRetry}>
              Retry
            </button>
          </div>
        )}

        {!hasSelectedSlice ? (
          <div className="muted">Select a slice to view statistics.</div>
        ) : !geom ? (
          <div className="muted">
            No grid: yellow frame not detected. Place the frame at the fit centre or enter its edges
            in the Image Setup tab.
          </div>
        ) : (
          <table className="data-table">
            <thead>
              <tr>
                <th>Region</th>
                <th>Parameter</th>
                <th>Mean ± SD</th>
                <th>N</th>
                <th title="Non-finite (NaN/∞) values inside this region">NaN</th>
              </tr>
            </thead>
            <tbody>
              {(['foreground', 'background'] as const).map((reg) =>
                PARAM_ROWS.map((p) => {
                  const row = stats?.[reg]?.[p.key] ?? null;
                  const regColor = reg === 'foreground' ? 'var(--fg-color)' : 'var(--bg-color)';
                  return (
                    <tr key={`${reg}-${p.key}`}>
                      <td
                        style={{
                          color: regColor,
                          fontWeight: 600,
                          textTransform: 'capitalize',
                        }}
                      >
                        {reg}
                      </td>
                      <td>{p.label}</td>
                      <td className="mono muted" style={{ whiteSpace: 'nowrap' }}>
                        {fmtMeanSd(row?.mean, row?.sd, row?.n, p.digits)}
                      </td>
                      <td className="mono">{row ? row.n : '0'}</td>
                      <td className="mono">{row ? row.nExcluded : '0'}</td>
                    </tr>
                  );
                }),
              )}
            </tbody>
          </table>
        )}
      </div>

      {!stacked && (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize statistics table and box plot"
          title="Drag to resize (double-click to reset)"
          className={`stats-splitter${dragging ? ' dragging' : ''}`}
          onPointerDown={handleSplitterDown}
          onDoubleClick={() => {
            setSplit(STATS_SPLIT_DEFAULT);
            saveStatsSplit(STATS_SPLIT_DEFAULT);
          }}
        >
          <div className="stats-splitter-bar" />
        </div>
      )}

      <BoxPlot
        boxPlots={boxPlots}
        stats={stats}
        selectedParam={boxPlotParam}
        onSelectParam={onChangeBoxPlotParam}
        sliceName={sliceName}
        stackName={stackName}
        comparisonCount={comparisonCount}
        onAddSliceToComparison={hasSelectedSlice ? onAddSliceToComparison : undefined}
        onAddStackToComparison={hasSelectedSlice ? onAddStackToComparison : undefined}
        onOpenComparison={onOpenComparison}
      />
    </div>
  );
};

export interface ExportsPanelProps {
  hasSlices: boolean;
  hasSelectedSlice: boolean;
  isComputing: boolean;
  dismissBf?: boolean;
  geom: GridGeometry | null;
  regions: Uint8Array | null;
  hasMask: boolean;
  onExportResultsCsv: () => void;
  onExportCellsCsv: () => void;
  onExportMaskPng: () => void;
  onExportRegionMapPng: () => void;
  onExportOverlayPng: () => void;
  onExportCroppedPng: () => void;
  onExportSessionJson: () => void;
}

export const ExportsPanel: React.FC<ExportsPanelProps> = ({
  hasSlices,
  hasSelectedSlice,
  isComputing,
  dismissBf = false,
  geom,
  regions,
  hasMask,
  onExportResultsCsv,
  onExportCellsCsv,
  onExportMaskPng,
  onExportRegionMapPng,
  onExportOverlayPng,
  onExportCroppedPng,
  onExportSessionJson,
}) => {
  const exportBlocked = isComputing;

  return (
    <div className="panel" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="panel-title">
        <span>Exports</span>
        {isComputing && <span className="muted">Computing…</span>}
      </div>
      <div className="export-btn-list">
        <button type="button" disabled={exportBlocked || !hasSlices} onClick={onExportResultsCsv}>
          <IconDownload size={13} /> results.csv
        </button>
        <button
          type="button"
          disabled={exportBlocked || !hasSelectedSlice || !geom || !regions}
          onClick={onExportCellsCsv}
        >
          <IconDownload size={13} /> cells.csv
        </button>
        <button
          type="button"
          disabled={exportBlocked || !hasSelectedSlice || !hasMask}
          onClick={onExportMaskPng}
        >
          <IconDownload size={13} /> mask PNG
        </button>
        <button
          type="button"
          disabled={exportBlocked || !hasSelectedSlice || !geom || !regions}
          onClick={onExportRegionMapPng}
        >
          <IconDownload size={13} /> Region map PNG
        </button>
        <button
          type="button"
          disabled={exportBlocked || !hasSelectedSlice}
          onClick={onExportOverlayPng}
        >
          <IconDownload size={13} /> Overlay PNG
        </button>
        <button
          type="button"
          disabled={exportBlocked || !hasSelectedSlice || !geom || dismissBf}
          onClick={onExportCroppedPng}
        >
          <IconDownload size={13} /> Cropped BF PNG
        </button>
        <button
          type="button"
          disabled={exportBlocked || !hasSlices}
          onClick={onExportSessionJson}
        >
          <IconSave size={13} /> Save session (.json)
        </button>
      </div>
    </div>
  );
};

interface ResultsPanelProps {
  /** Heading for the summary (e.g. the active stack); defaults to "All Slices". */
  title?: string;
  summaryRows: readonly SummarySliceRow[];
  selectedSliceId: string | null;
  selectedSliceIds?: ReadonlySet<string>;
  onSelectSlice: (
    id: string,
    e?: { ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean },
    orderedIds?: readonly string[],
  ) => void;
  onContextMenuSlice?: (e: React.MouseEvent, id: string) => void;
}

export const ResultsPanel: React.FC<ResultsPanelProps> = ({
  title,
  summaryRows,
  selectedSliceId,
  selectedSliceIds,
  onSelectSlice,
  onContextMenuSlice,
}) => {
  return (
    <section className="results-section">
      {/* All Slices Summary & Mean vs Z Plots */}
      <AllSlicesPanel
        title={title}
        slices={summaryRows}
        selectedSliceId={selectedSliceId}
        selectedSliceIds={selectedSliceIds}
        onSelectSlice={onSelectSlice}
        onContextMenuSlice={onContextMenuSlice}
      />
    </section>
  );
};


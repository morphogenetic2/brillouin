import React from 'react';
import type {
  BoxPlotStats,
  GridGeometry,
  ParameterKey,
  SliceBoxPlots,
  SliceStats,
} from '../core/types';
import { AllSlicesPanel, type SummarySliceRow } from './AllSlicesPanel';
import { BoxPlot } from './BoxPlot';
import { ConditionComparePanel } from './ConditionComparePanel';
import { StackSummaryPanel } from './StackSummaryPanel';
import { IconDownload, IconSave } from './Icons';

const PARAM_ROWS: readonly { key: ParameterKey; label: string; digits: number }[] = [
  { key: 'shift', label: 'Shift (GHz)', digits: 4 },
  { key: 'fwhm', label: 'FWHM (GHz)', digits: 4 },
  { key: 'amplitude', label: 'Amplitude', digits: 2 },
];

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

  const fmtMedianIqr = (box: BoxPlotStats | null, digits: number) => {
    if (!box || box.n === 0 || !Number.isFinite(box.median)) return '—';
    return `${box.median.toFixed(digits)} [${box.q1.toFixed(digits)}–${box.q3.toFixed(digits)}]`;
  };

  return (
    <div className="results-top-grid">
      <div className="panel" style={{ background: 'var(--bg-card)' }}>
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
                <th title="Median and interquartile range (25th–75th percentile): robust to edge cells and odd fits">
                  Median [Q1–Q3]
                </th>
                <th>Mean ± SD</th>
                <th>N</th>
                <th title="Non-finite (NaN/∞) values inside this region">NaN</th>
              </tr>
            </thead>
            <tbody>
              {(['foreground', 'background'] as const).map((reg) =>
                PARAM_ROWS.map((p) => {
                  const row = stats?.[reg]?.[p.key] ?? null;
                  const box = boxPlots?.[p.key]?.[reg] ?? null;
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
                      <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                        {fmtMedianIqr(box, p.digits)}
                      </td>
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

      <BoxPlot
        boxPlots={boxPlots}
        stats={stats}
        selectedParam={boxPlotParam}
        onSelectParam={onChangeBoxPlotParam}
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
  onExportStacksCsv: () => void;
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
  onExportStacksCsv,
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
          disabled={exportBlocked || !hasSlices}
          title="One row per stack (spheroid): FG / BG medians and FG − BG, for comparing conditions"
          onClick={onExportStacksCsv}
        >
          <IconDownload size={13} /> stacks.csv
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
  stackSummary: React.ComponentProps<typeof StackSummaryPanel>;
}

export const ResultsPanel: React.FC<ResultsPanelProps> = ({
  title,
  summaryRows,
  selectedSliceId,
  selectedSliceIds,
  onSelectSlice,
  onContextMenuSlice,
  stackSummary,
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
      <StackSummaryPanel {...stackSummary} />
      <ConditionComparePanel rows={stackSummary.rows} reviewedOnly={stackSummary.reviewedOnly} />
    </section>
  );
};


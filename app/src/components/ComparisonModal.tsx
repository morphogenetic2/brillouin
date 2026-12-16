import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildComparisonSvg,
  buildReplicates,
  COMPARISON_SVG_HEIGHT,
  COMPARISON_SVG_WIDTH,
  computeComparisonBoxes,
  MAX_COMPARISON_CONDITIONS,
  poolComparisonValues,
  replicateColor,
  replicateCounts,
  summarizeReplicates,
  type ComparisonRegion,
  type ComparisonSliceInput,
} from '../core/comparison';
import type { SpectrumExportFormat, SpectrumExportTheme } from '../core/imageEncoders';
import type { ParameterKey } from '../core/types';
import { exportSpectrumGraphic } from '../utils/canvasExports';
import { IconCloseWin, IconDownload, IconMaximizeWin, IconRestoreWin, IconTrash } from './Icons';

export interface ComparisonMemberView {
  kind: 'slice' | 'stack';
  /** Dataset display name. */
  label: string;
  slices: readonly ComparisonSliceInput[];
}

/** One column of the graph: a single dataset or a group of several. */
export interface ComparisonConditionInput {
  uid: string;
  /** Label shown in the graph (override, else the dataset's display name). */
  label: string;
  /** Dataset display name, restored when an edited label is cleared. */
  defaultLabel: string;
  /** Each slice is its own replicate instead of one replicate per member. */
  replicatePerSlice: boolean;
  members: readonly ComparisonMemberView[];
}

export type ComparisonDisplayMode = 'pooled' | 'replicates';

/** Editable text of the graph that is not tied to a condition (kept by the app between opens). */
export interface ComparisonGraphText {
  xTitle?: string;
  yTitles?: Partial<Record<ParameterKey, string>>;
  regionLabels?: Partial<Record<ComparisonRegion, string>>;
}

export const DEFAULT_Y_TITLES: Record<ParameterKey, string> = {
  shift: 'Brillouin shift (GHz)',
  fwhm: 'Linewidth, FWHM (GHz)',
  amplitude: 'Amplitude (a.u.)',
};
export const DEFAULT_X_TITLE = 'Condition';
export const DEFAULT_REGION_LABELS: Record<ComparisonRegion, string> = {
  fg: 'Foreground',
  bg: 'Background',
};

interface ComparisonModalProps {
  conditions: readonly ComparisonConditionInput[];
  initialParam: ParameterKey;
  text: ComparisonGraphText;
  onChangeText: (t: ComparisonGraphText) => void;
  onRenameCondition: (uid: string, label: string | null) => void;
  onRemoveCondition: (uid: string) => void;
  onClearConditions: () => void;
  /** Merges columns into one group; the first uid keeps its place. */
  onGroupConditions: (uids: string[], label?: string) => void;
  onUngroupCondition: (uid: string) => void;
  onRemoveMember: (uid: string, memberIndex: number) => void;
  onSetReplicatePerSlice: (uid: string, perSlice: boolean) => void;
  onClose: () => void;
}

interface EditingState {
  key: string;
  value: string;
  left: number;
  top: number;
  width: number;
  height: number;
  fontSize: number;
}

export const ComparisonModal: React.FC<ComparisonModalProps> = ({
  conditions,
  initialParam,
  text,
  onChangeText,
  onRenameCondition,
  onRemoveCondition,
  onClearConditions,
  onGroupConditions,
  onUngroupCondition,
  onRemoveMember,
  onSetReplicatePerSlice,
  onClose,
}) => {
  const [param, setParam] = useState<ParameterKey>(initialParam);
  const [theme, setTheme] = useState<SpectrumExportTheme>('light');
  const [format, setFormat] = useState<SpectrumExportFormat>('png');
  const [showOutliers, setShowOutliers] = useState(true);
  const [showN, setShowN] = useState(true);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [modeChoice, setModeChoice] = useState<ComparisonDisplayMode | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [groupDraft, setGroupDraft] = useState<string | null>(null);
  const [dragUid, setDragUid] = useState<string | null>(null);
  const [dropUid, setDropUid] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const graphRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  // Window size: default, dragged by the corner, or maximized
  const [isMaximized, setIsMaximized] = useState(false);
  const [modalSize, setModalSize] = useState<{ w: number; h: number } | null>(null);
  const [isResizing, setIsResizing] = useState(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const backdropPressRef = useRef(false);
  // Graph area in CSS px, once the window has been resized or maximized
  const [graphArea, setGraphArea] = useState<{ w: number; h: number } | null>(null);
  const sized = isMaximized || modalSize !== null;
  const inputRef = useRef<HTMLInputElement>(null);

  const xTitle = text.xTitle ?? DEFAULT_X_TITLE;
  const yTitle = text.yTitles?.[param] ?? DEFAULT_Y_TITLES[param];
  const regionLabels: Record<ComparisonRegion, string> = {
    ...DEFAULT_REGION_LABELS,
    ...(text.regionLabels ?? {}),
  };

  // Replicate means are the default as soon as one column is a real group
  const defaultMode: ComparisonDisplayMode = conditions.some((c) => c.members.length >= 2)
    ? 'replicates'
    : 'pooled';
  const mode = modeChoice ?? defaultMode;

  // Drop selections of columns that went away (grouped, removed)
  useEffect(() => {
    setSelected((prev) => {
      const live = new Set(conditions.map((c) => c.uid));
      const next = new Set([...prev].filter((u) => live.has(u)));
      return next.size === prev.size ? prev : next;
    });
  }, [conditions]);

  // Box from every cell of every member; one mean per replicate (recomputed only when the
  // data or the parameter changes)
  const conditionData = useMemo(
    () =>
      conditions.map((c) => {
        const allSlices = c.members.flatMap((m) => m.slices);
        const replicates = summarizeReplicates(
          buildReplicates(c.members, c.replicatePerSlice),
          param,
        );
        return {
          uid: c.uid,
          boxes: computeComparisonBoxes(poolComparisonValues(allSlices, param)),
          replicates,
          counts: {
            fg: replicateCounts(replicates, 'fg'),
            bg: replicateCounts(replicates, 'bg'),
          },
        };
      }),
    [conditions, param],
  );

  const svgOptions = {
    conditions: conditions.map((c, i) => ({ label: c.label, ...conditionData[i]! })),
    xTitle,
    yTitle,
    regionLabels,
    theme,
    showOutliers,
    showN,
    showReplicates: mode === 'replicates',
  };
  // Default window: the standard 760 x 480 figure, scaled to fit. Resized or maximized: the
  // figure takes the graph area's size, so long names and the replicate legend get real room
  // instead of just bigger text. Exports use the same size (x2 for raster formats).
  // A small area is filled by a scaled-down figure that is still at least 760 x 480 units.
  const fit =
    sized && graphArea && graphArea.w > 0 && graphArea.h > 0
      ? Math.min(1, graphArea.w / COMPARISON_SVG_WIDTH, graphArea.h / COMPARISON_SVG_HEIGHT)
      : 0;
  const figW = fit > 0 ? Math.round(graphArea!.w / fit) : COMPARISON_SVG_WIDTH;
  const figH = fit > 0 ? Math.round(graphArea!.h / fit) : COMPARISON_SVG_HEIGHT;
  const screenSvg = buildComparisonSvg({ ...svgOptions, width: figW, height: figH, interactive: true });

  useEffect(() => {
    const el = graphRef.current;
    if (!sized || !el) {
      setGraphArea(null);
      return;
    }
    const measure = () => {
      const r = el.getBoundingClientRect();
      // Border of the frame is not drawing area
      setGraphArea({ w: Math.max(0, r.width - 2), h: Math.max(0, r.height - 2) });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [sized]);

  useEffect(() => () => resizeCleanupRef.current?.(), []);

  const handleResizePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    resizeCleanupRef.current?.();
    const shell = shellRef.current;
    if (!shell) return;
    const rect = shell.getBoundingClientRect();
    const startX = e.clientX;
    const startY = e.clientY;
    setIsMaximized(false);
    setIsResizing(true);
    // The window stays centred, so it grows by twice the pointer movement
    const calc = (ev: PointerEvent) => ({
      w: Math.max(640, Math.min(window.innerWidth - 16, Math.round(rect.width + (ev.clientX - startX) * 2))),
      h: Math.max(480, Math.min(window.innerHeight - 16, Math.round(rect.height + (ev.clientY - startY) * 2))),
    });
    const onMove = (ev: PointerEvent) => setModalSize(calc(ev));
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      resizeCleanupRef.current = null;
    };
    const onUp = (ev: PointerEvent) => {
      setModalSize(calc(ev));
      setIsResizing(false);
      cleanup();
    };
    const onCancel = () => {
      setIsResizing(false);
      cleanup();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    resizeCleanupRef.current = cleanup;
  };

  const resetWindowSize = () => {
    setIsMaximized(false);
    setModalSize(null);
  };

  const shellStyle: React.CSSProperties | undefined = isMaximized
    ? { width: '98vw', height: '96vh', maxHeight: '96vh' }
    : modalSize
      ? { width: modalSize.w, height: modalSize.h, maxHeight: 'none' }
      : undefined;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || editing || groupDraft !== null) return;
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, groupDraft, onClose]);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
    // Focus only when an edit starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.key]);

  const labelForKey = (key: string): string => {
    if (key === 'xTitle') return xTitle;
    if (key === 'yTitle') return yTitle;
    if (key.startsWith('region-')) return regionLabels[key.slice(7) as ComparisonRegion] ?? '';
    if (key.startsWith('cond-')) return conditions[Number(key.slice(5))]?.label ?? '';
    return '';
  };

  const handleDoubleClick = (e: React.MouseEvent) => {
    const target = (e.target as Element).closest?.('[data-label-key]');
    const container = graphRef.current;
    if (!target || !container) return;
    e.preventDefault();
    const key = target.getAttribute('data-label-key')!;
    const r = target.getBoundingClientRect();
    const c = container.getBoundingClientRect();
    const svgEl = container.querySelector('svg');
    const svgRect = svgEl?.getBoundingClientRect();
    // The figure may be letterboxed (max-height), so take the limiting axis
    const scale = svgRect
      ? Math.min(svgRect.width / figW, svgRect.height / figH)
      : 1;
    const isVertical = key === 'yTitle';
    const width = Math.max(140, isVertical ? r.height + 40 : r.width + 40);
    const cx = r.left - c.left + r.width / 2;
    const cy = r.top - c.top + r.height / 2;
    const fontSize = Math.max(11, Number(target.getAttribute('font-size') ?? 13) * scale);
    const height = fontSize + 12;
    setEditing({
      key,
      value: labelForKey(key),
      left: Math.max(0, Math.min(c.width - width, cx - width / 2)),
      top: Math.max(0, cy - height / 2),
      width,
      height,
      fontSize,
    });
  };

  const commitEdit = () => {
    if (!editing) return;
    const value = editing.value.replace(/\s+/g, ' ').trim();
    const { key } = editing;
    setEditing(null);
    if (key === 'xTitle') {
      onChangeText({ ...text, xTitle: value || undefined });
    } else if (key === 'yTitle') {
      const yTitles = { ...(text.yTitles ?? {}) };
      if (value) yTitles[param] = value;
      else delete yTitles[param];
      onChangeText({ ...text, yTitles });
    } else if (key.startsWith('region-')) {
      const region = key.slice(7) as ComparisonRegion;
      const labels = { ...(text.regionLabels ?? {}) };
      if (value) labels[region] = value;
      else delete labels[region];
      onChangeText({ ...text, regionLabels: labels });
    } else if (key.startsWith('cond-')) {
      const cond = conditions[Number(key.slice(5))];
      if (cond) onRenameCondition(cond.uid, value && value !== cond.defaultLabel ? value : null);
    }
  };

  const handleExport = async () => {
    if (isExporting) return;
    setIsExporting(true);
    setExportError(null);
    try {
      const svg = buildComparisonSvg({ ...svgOptions, width: figW, height: figH, interactive: false });
      await exportSpectrumGraphic(
        svg,
        figW,
        figH,
        format,
        `comparison_${param}_${mode === 'replicates' ? 'replicate-means' : 'pooled'}_${theme}`,
      );
    } catch (err) {
      setExportError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      style={{ zIndex: 65 }}
      role="dialog"
      aria-modal="true"
      aria-label="Comparison graph"
      // Close on a click that starts and ends on the backdrop (not a resize drag that ends there)
      onPointerDown={(e) => {
        backdropPressRef.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget && backdropPressRef.current) onClose();
        backdropPressRef.current = false;
      }}
    >
      <div
        ref={shellRef}
        className={`panel comparison-modal${sized ? ' sized' : ''}${isResizing ? ' resizing' : ''}`}
        style={shellStyle}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="comparison-modal-header">
          <div style={{ fontSize: 15, fontWeight: 600 }}>
            Comparison graph{' '}
            <span className="muted" style={{ fontSize: 12, fontWeight: 400 }}>
              ({conditions.length}/{MAX_COMPARISON_CONDITIONS} columns)
            </span>
          </div>
          <div className="modal-win-controls">
            <button
              type="button"
              className={`modal-win-btn${isMaximized ? ' active' : ''}`}
              aria-label={isMaximized ? 'Restore window size' : 'Maximize window'}
              title={isMaximized ? 'Restore' : 'Maximize'}
              onClick={() => {
                setIsMaximized((v) => !v);
                setModalSize(null);
              }}
            >
              {isMaximized ? <IconRestoreWin /> : <IconMaximizeWin />}
            </button>
            <button type="button" className="modal-win-btn modal-win-close" title="Close (Esc)" aria-label="Close comparison graph" onClick={onClose}>
              <IconCloseWin />
            </button>
          </div>
        </div>

        <div className="comparison-toolbar">
          <label className="comparison-field">
            <span className="muted">Parameter</span>
            <select
              aria-label="Comparison parameter"
              value={param}
              onChange={(e) => setParam(e.target.value as ParameterKey)}
            >
              <option value="shift">Shift</option>
              <option value="fwhm">FWHM</option>
              <option value="amplitude">Amplitude</option>
            </select>
          </label>
          <div className="comparison-field">
            <span className="muted">Show</span>
            <div className="segmented" role="group" aria-label="Display mode">
              <button
                type="button"
                className={mode === 'pooled' ? 'active' : ''}
                title="Boxes from all cells of all members"
                onClick={() => setModeChoice('pooled')}
              >
                Pooled cells
              </button>
              <button
                type="button"
                className={mode === 'replicates' ? 'active' : ''}
                title="Same boxes, plus one large dot per replicate at its mean (SuperPlot)"
                onClick={() => setModeChoice('replicates')}
              >
                Replicate means
              </button>
            </div>
          </div>
          <label className="check-row">
            <input type="checkbox" checked={showOutliers} onChange={(e) => setShowOutliers(e.target.checked)} />
            Outliers
          </label>
          <label className="check-row">
            <input type="checkbox" checked={showN} onChange={(e) => setShowN(e.target.checked)} />
            Counts (n)
          </label>
          <span className="muted" style={{ fontSize: 11, marginLeft: 'auto' }}>
            Double-click a title or condition name to edit it
          </span>
        </div>

        <div
          ref={graphRef}
          className="comparison-graph"
          style={{ background: theme === 'light' ? '#ffffff' : '#0b1220' }}
          onDoubleClick={handleDoubleClick}
        >
          <div className="comparison-graph-figure" dangerouslySetInnerHTML={{ __html: screenSvg }} />
          {editing && (
            <input
              ref={inputRef}
              className="comparison-label-input"
              aria-label="Edit label"
              value={editing.value}
              style={{
                left: editing.left,
                top: editing.top,
                width: editing.width,
                height: editing.height,
                fontSize: editing.fontSize,
              }}
              onChange={(e) => setEditing({ ...editing, value: e.target.value })}
              onBlur={commitEdit}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitEdit();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.stopPropagation();
                  setEditing(null);
                }
              }}
            />
          )}
        </div>

        <div className="comparison-conditions">
          {conditions.length === 0 ? (
            <span className="muted">
              Add a slice or a stack from the box-plot panel ("+ This slice" / "+ stack").
            </span>
          ) : (
            conditions.map((c) => {
              const grouped = c.members.length > 1;
              const hasMultiSliceStack = c.members.some(
                (m) => m.kind === 'stack' && m.slices.length > 1,
              );
              const nSlices = new Set(
                c.members.flatMap((m) => m.slices.map((x, i) => x.id ?? `${m.label}#${i}`)),
              ).size;
              return (
                <div
                  key={c.uid}
                  className={`comparison-cond${dropUid === c.uid ? ' drop-target' : ''}${
                    selected.has(c.uid) ? ' selected' : ''
                  }`}
                  draggable
                  title="Drag onto another condition to group them"
                  onDragStart={(e) => {
                    e.dataTransfer.setData('text/plain', c.uid);
                    e.dataTransfer.effectAllowed = 'move';
                    setDragUid(c.uid);
                  }}
                  onDragEnd={() => {
                    setDragUid(null);
                    setDropUid(null);
                  }}
                  onDragOver={(e) => {
                    if (!dragUid || dragUid === c.uid) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    if (dropUid !== c.uid) setDropUid(c.uid);
                  }}
                  onDragLeave={() => setDropUid((u) => (u === c.uid ? null : u))}
                  onDrop={(e) => {
                    e.preventDefault();
                    const src = dragUid ?? e.dataTransfer.getData('text/plain');
                    setDragUid(null);
                    setDropUid(null);
                    if (src && src !== c.uid) onGroupConditions([c.uid, src]);
                  }}
                >
                  <div className="comparison-cond-head">
                    <input
                      type="checkbox"
                      aria-label={`Select ${c.label} for grouping`}
                      title="Select to group"
                      checked={selected.has(c.uid)}
                      onChange={(e) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (e.target.checked) next.add(c.uid);
                          else next.delete(c.uid);
                          return next;
                        })
                      }
                    />
                    <span className="pill">
                      {grouped
                        ? `Group · ${c.members.length}`
                        : c.members[0]!.kind === 'stack'
                          ? `Stack · ${nSlices}`
                          : 'Slice'}
                    </span>
                    <span className="comparison-cond-name">{c.label}</span>
                    {grouped && (
                      <button
                        type="button"
                        className="small"
                        title="Split this group back into one column per member"
                        onClick={() => onUngroupCondition(c.uid)}
                      >
                        Ungroup
                      </button>
                    )}
                    <button
                      type="button"
                      className="small"
                      aria-label={`Remove ${c.label} from the graph`}
                      title="Remove from the graph"
                      onClick={() => onRemoveCondition(c.uid)}
                    >
                      ×
                    </button>
                  </div>
                  {grouped && (
                    <ul className="comparison-members">
                      {c.members.map((m, mi) => (
                        <li key={`${m.kind}-${m.label}-${mi}`}>
                          {!c.replicatePerSlice && (
                            <span className="replicate-dot" style={{ background: replicateColor(mi) }} />
                          )}
                          <span>{m.label}</span>
                          {m.kind === 'stack' && (
                            <span className="muted">
                              {m.slices.length} {m.slices.length === 1 ? 'slice' : 'slices'}
                            </span>
                          )}
                          <button
                            type="button"
                            className="small"
                            aria-label={`Remove ${m.label} from ${c.label}`}
                            title="Remove from this group"
                            onClick={() => onRemoveMember(c.uid, mi)}
                          >
                            ×
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                  {hasMultiSliceStack && (
                    <label
                      className="check-row comparison-cond-option"
                      title="Off: each stack is one replicate (its slices pooled). On: each slice is its own replicate."
                    >
                      <input
                        type="checkbox"
                        checked={c.replicatePerSlice}
                        onChange={(e) => onSetReplicatePerSlice(c.uid, e.target.checked)}
                      />
                      Each slice is a replicate
                    </label>
                  )}
                </div>
              );
            })
          )}
          {conditions.length > 0 && (
            <div className="comparison-cond-actions">
              {groupDraft === null ? (
                <button
                  type="button"
                  className="small"
                  disabled={selected.size < 2}
                  title={
                    selected.size < 2
                      ? 'Tick two or more conditions to group them (or drag one onto another)'
                      : 'Merge the ticked conditions into one column'
                  }
                  onClick={() => setGroupDraft('')}
                >
                  Group as…
                </button>
              ) : (
                <form
                  className="comparison-group-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const order = conditions.map((c) => c.uid).filter((u) => selected.has(u));
                    onGroupConditions(order, groupDraft.trim() || undefined);
                    setGroupDraft(null);
                    setSelected(new Set());
                  }}
                >
                  <input
                    autoFocus
                    aria-label="Group name"
                    placeholder="Group name"
                    value={groupDraft}
                    onChange={(e) => setGroupDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault();
                        e.stopPropagation();
                        setGroupDraft(null);
                      }
                    }}
                  />
                  <button type="submit" className="small primary">
                    Group
                  </button>
                  <button type="button" className="small" onClick={() => setGroupDraft(null)}>
                    Cancel
                  </button>
                </form>
              )}
              <button type="button" className="small" onClick={onClearConditions}>
                <IconTrash size={12} /> Clear all
              </button>
            </div>
          )}
        </div>

        <div className="comparison-export-row">
          <div className="comparison-field">
            <span className="muted">Theme</span>
            <div className="segmented">
              <button type="button" className={theme === 'light' ? 'active' : ''} onClick={() => setTheme('light')}>
                Light
              </button>
              <button type="button" className={theme === 'dark' ? 'active' : ''} onClick={() => setTheme('dark')}>
                Dark
              </button>
            </div>
          </div>
          <div className="comparison-field">
            <span className="muted">Format</span>
            <div className="segmented">
              {(['png', 'svg', 'bmp', 'tiff'] as const).map((f) => (
                <button key={f} type="button" className={format === f ? 'active' : ''} onClick={() => setFormat(f)}>
                  {f.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
          <span className="muted" style={{ fontSize: 11, flex: 1 }}>
            {format === 'svg'
              ? 'Scalable vector graphic, editable in Illustrator / Inkscape.'
              : `Raster image, ${figW * 2} × ${figH * 2} px${sized ? ' (follows the window size)' : ''}.`}
          </span>
          <button
            type="button"
            className="primary"
            disabled={isExporting || conditions.length === 0}
            onClick={() => void handleExport()}
          >
            <IconDownload size={13} /> {isExporting ? 'Exporting…' : `Export .${format.toUpperCase()}`}
          </button>
        </div>
        {exportError && <div className="error-banner">{exportError}</div>}

        <div
          role="separator"
          aria-label="Resize comparison graph window"
          title="Drag to resize (double-click to reset)"
          className={`corner-resize-handle${isResizing ? ' dragging' : ''}`}
          onPointerDown={handleResizePointerDown}
          onDoubleClick={resetWindowSize}
        >
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
            <path d="M12 3L3 12M12 7L7 12M12 11L11 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </div>
      </div>
    </div>
  );
};

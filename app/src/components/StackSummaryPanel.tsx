import React, { useMemo, useState } from 'react';
import type { StackSummaryRow } from '../core/stackSummary';
import type { ParameterKey } from '../core/types';
import { HelpTip } from './HelpTip';
import { IconDownload } from './Icons';

const PARAMS: readonly { key: ParameterKey; label: string; unit: string; digits: number }[] = [
  { key: 'shift', label: 'Shift', unit: 'GHz', digits: 4 },
  { key: 'fwhm', label: 'FWHM', unit: 'GHz', digits: 4 },
  { key: 'amplitude', label: 'Amplitude', unit: 'a.u.', digits: 1 },
];

interface StackSummaryPanelProps {
  rows: readonly StackSummaryRow[];
  /** True when the slice list is in "One stack" mode (the whole folder is one sample). */
  singleStackMode: boolean;
  reviewedOnly: boolean;
  onChangeReviewedOnly: (v: boolean) => void;
  onChangeCondition: (stackKey: string, condition: string) => void;
  activeStackKey: string | null;
  onSelectStack: (stackKey: string) => void;
  onExportStacksCsv: () => void;
  isComputing: boolean;
}

const fmt = (v: number, digits: number) => (Number.isFinite(v) ? v.toFixed(digits) : '—');
const fmtSigned = (v: number, digits: number) =>
  Number.isFinite(v) ? `${v >= 0 ? '+' : ''}${v.toFixed(digits)}` : '—';

export const StackSummaryPanel: React.FC<StackSummaryPanelProps> = ({
  rows,
  singleStackMode,
  reviewedOnly,
  onChangeReviewedOnly,
  onChangeCondition,
  activeStackKey,
  onSelectStack,
  onExportStacksCsv,
  isComputing,
}) => {
  const [param, setParam] = useState<ParameterKey>('shift');
  const p = PARAMS.find((x) => x.key === param)!;

  // Existing labels, offered as suggestions so "control" is not typed three different ways
  const conditionOptions = useMemo(
    () => [...new Set(rows.map((r) => r.condition.trim()).filter((c) => c !== ''))].sort(),
    [rows],
  );

  const usable = rows.filter((r) => r.nSlicesUsed > 0);
  const byCondition = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of rows) {
      if (r.nSlicesUsed === 0) continue;
      const c = r.condition.trim() || '(no condition)';
      m.set(c, (m.get(c) ?? 0) + 1);
    }
    return [...m.entries()];
  }, [rows]);

  return (
    <div className="panel stack-summary-panel">
      <div className="panel-title">
        <span className="title-with-help">
          Per-stack summary
          <HelpTip title="One value per spheroid">
            Each row is one stack (one stage position, usually one spheroid). For every slice with
            both Foreground and Background, the FG median, BG median and their difference
            (Δ = FG − BG, referenced to the medium of the same slice) are computed; the stack
            value is the median over those slices.
            <br />
            To compare conditions, label each stack and export{' '}
            <span className="mono">stacks.csv</span>: run the test (Welch&apos;s t-test, or
            Mann-Whitney for small groups) on these per-stack values, so <em>n</em> is the number
            of spheroids, not cells. Use independent experiments (days) as replicates where
            possible.
          </HelpTip>
        </span>
        <div className="btn-row" style={{ gap: 6 }}>
          <select
            aria-label="Per-stack summary parameter"
            value={param}
            onChange={(e) => setParam(e.target.value as ParameterKey)}
          >
            {PARAMS.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="small"
            disabled={isComputing || rows.length === 0}
            onClick={onExportStacksCsv}
          >
            <IconDownload size={13} /> stacks.csv
          </button>
        </div>
      </div>

      <div className="stack-summary-options">
        <label className="check-row">
          <input
            type="checkbox"
            checked={reviewedOnly}
            onChange={(e) => onChangeReviewedOnly(e.target.checked)}
          />
          Reviewed slices only
        </label>
        {byCondition.length > 0 && (
          <span className="muted stack-summary-counts">
            n per condition:{' '}
            {byCondition.map(([c, n], i) => (
              <span key={c}>
                {i > 0 && ' · '}
                {c} <span className="mono">{n}</span>
              </span>
            ))}
          </span>
        )}
      </div>

      {singleStackMode && (
        <div className="stack-summary-note">
          <strong>One stack</strong> mode treats the whole folder as a single sample. Switch the
          slice list to <em>By position</em> to get one row per spheroid.
        </div>
      )}

      {rows.length === 0 ? (
        <div className="muted">Load a folder to see per-stack values.</div>
      ) : (
        <div className="stack-summary-scroll">
          <table className="data-table stack-summary-table">
            <thead>
              <tr>
                <th>Stack</th>
                <th>Condition</th>
                <th title="Slices with both Foreground and Background / slices in the stack">
                  Slices
                </th>
                <th>FG median</th>
                <th>BG median</th>
                <th title="Median over slices of (FG median − BG median); range across slices in brackets">
                  Δ FG − BG ({p.unit})
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const s = r.params[param];
                return (
                  <tr
                    key={r.key}
                    className={`${r.key === activeStackKey ? 'active' : ''}${r.nSlicesUsed === 0 ? ' unused' : ''}`}
                  >
                    <td>
                      <button
                        type="button"
                        className="link-btn"
                        title={`${r.position} — select this stack`}
                        onClick={() => onSelectStack(r.key)}
                      >
                        {r.label}
                      </button>
                    </td>
                    <td>
                      <input
                        type="text"
                        className="stack-condition-input"
                        list="stack-condition-options"
                        placeholder="e.g. control"
                        aria-label={`Condition for ${r.label}`}
                        value={r.condition}
                        maxLength={200}
                        onChange={(e) => onChangeCondition(r.key, e.target.value)}
                      />
                    </td>
                    <td className="mono">
                      {r.nSlicesUsed}/{r.nSlices}
                      {r.nSlicesFlagged > 0 && (
                        <span
                          className="stack-flag-count"
                          title={`${r.nSlicesFlagged} flagged slice(s) in this stack`}
                        >
                          {' '}
                          ⚑{r.nSlicesFlagged}
                        </span>
                      )}
                    </td>
                    <td className="mono">{fmt(s.fgMedian, p.digits)}</td>
                    <td className="mono">{fmt(s.bgMedian, p.digits)}</td>
                    <td className="mono">
                      <strong>{fmtSigned(s.deltaMedian, p.digits)}</strong>
                      {r.nSlicesUsed > 1 && (
                        <span className="muted">
                          {' '}
                          [{fmtSigned(s.deltaMin, p.digits)}, {fmtSigned(s.deltaMax, p.digits)}]
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <datalist id="stack-condition-options">
            {conditionOptions.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>
        </div>
      )}

      {rows.length > 0 && usable.length < rows.length && (
        <div className="muted" style={{ fontSize: 11 }}>
          {rows.length - usable.length} stack(s) have no slice with both Foreground and Background
          {reviewedOnly ? ' among reviewed slices' : ''} and are left empty in stacks.csv.
        </div>
      )}
    </div>
  );
};

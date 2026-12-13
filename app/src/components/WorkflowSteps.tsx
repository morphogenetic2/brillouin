import React from 'react';
import type { WorkflowStepId, WorkflowSummary } from '../core/workflow';

interface WorkflowStepsProps {
  summary: WorkflowSummary | null;
  disabled: boolean;
  onOpenSetup: () => void;
  onAutoOtsu: () => void;
  onOpenStats: () => void;
  onMarkReviewed: () => void;
}

const STATE_ICON = { done: '✓', attention: '!', todo: '' } as const;

/** Setup → Segment → Review progress for the selected slice, with the next suggested action. */
export const WorkflowSteps: React.FC<WorkflowStepsProps> = ({
  summary,
  disabled,
  onOpenSetup,
  onAutoOtsu,
  onOpenStats,
  onMarkReviewed,
}) => {
  if (!summary) return null;

  const stepClick: Partial<Record<WorkflowStepId, () => void>> = {
    setup: onOpenSetup,
    review: onOpenStats,
  };

  const currentStep = summary.steps.find((s) => s.id === summary.current) ?? null;
  let hint: React.ReactNode;
  if (!currentStep) {
    hint = (
      <span className="workflow-hint-text">Slice finished — results are ready to export.</span>
    );
  } else if (currentStep.id === 'setup') {
    hint = (
      <>
        <span className="workflow-hint-text">{currentStep.detail}</span>
        <button type="button" className="small" disabled={disabled} onClick={onOpenSetup}>
          Open Image Setup
        </button>
      </>
    );
  } else if (currentStep.id === 'segment') {
    hint =
      currentStep.state === 'todo' ? (
        <>
          <span className="workflow-hint-text">
            Run Auto (Otsu) or draw Foreground / Background with the tools on the right.
          </span>
          <button type="button" className="small primary" disabled={disabled} onClick={onAutoOtsu}>
            Auto (Otsu)
          </button>
        </>
      ) : (
        <span className="workflow-hint-text">
          {currentStep.detail} — adjust the threshold or paint the missing region.
        </span>
      );
  } else {
    hint = (
      <>
        <span className="workflow-hint-text">
          Check the maps and Stats, then mark the slice reviewed.
        </span>
        <button type="button" className="small" disabled={disabled} onClick={onMarkReviewed}>
          Mark reviewed
        </button>
      </>
    );
  }

  // A warning can be legitimate (e.g. no background in the field of view): let the user accept it
  const acceptButton =
    currentStep?.state === 'attention' ? (
      <button
        type="button"
        className="small"
        disabled={disabled}
        title="Accept this slice as it is and mark it reviewed"
        onClick={onMarkReviewed}
      >
        Mark reviewed anyway
      </button>
    ) : null;

  return (
    <div className="workflow-bar" aria-label="Slice workflow">
      <ol className="workflow-steps">
        {summary.steps.map((step, i) => {
          const onClick = stepClick[step.id];
          const isCurrent = step.id === summary.current;
          const content = (
            <>
              <span className="workflow-dot">{STATE_ICON[step.state] || i + 1}</span>
              {step.label}
            </>
          );
          return (
            <li
              key={step.id}
              className={`workflow-step ${step.state}${isCurrent ? ' current' : ''}`}
              title={step.detail}
            >
              {onClick ? (
                <button type="button" className="workflow-step-btn" onClick={onClick}>
                  {content}
                </button>
              ) : (
                <span className="workflow-step-btn">{content}</span>
              )}
            </li>
          );
        })}
      </ol>
      <div className="workflow-hint">
        {hint}
        {acceptButton}
      </div>
    </div>
  );
};

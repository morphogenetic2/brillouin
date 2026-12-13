/**
 * Per-slice workflow steps (Setup → Segment → Review) shown above the viewer, so a first-time user
 * can see where a slice stands and what to do next. Pure and deterministic: derived only from data
 * the slice record already has.
 */
import type { SliceFlag } from './types';

export type WorkflowStepId = 'setup' | 'segment' | 'review';
/** done: nothing to do · attention: done but something looks wrong · todo: not done yet */
export type WorkflowStepState = 'done' | 'attention' | 'todo';

export interface WorkflowStep {
  id: WorkflowStepId;
  label: string;
  state: WorkflowStepState;
  /** Short explanation shown as tooltip / hint. */
  detail: string;
}

export interface WorkflowInput {
  /** Slice is analysed in map-only space (no usable BF image, or BF hidden). */
  mapOnly: boolean;
  /** BF image is usable but no yellow ROI frame was detected (frame was auto-placed). */
  frameAutoPlaced: boolean;
  flags: readonly SliceFlag[];
  opsCount: number;
  fgN: number | null;
  bgN: number | null;
  reviewed: boolean;
}

export interface WorkflowSummary {
  steps: WorkflowStep[];
  /** First step that still needs the user, or null when the slice is finished. */
  current: WorkflowStepId | null;
}

const SETUP_FLAG_TEXT: Partial<Record<SliceFlag, string>> = {
  'no-frame': 'no scan frame',
  'centre-mismatch': 'frame is off the fit centre',
  'scale-mismatch': 'px/mm disagrees with the scan size',
  'scale-missing': 'no px/mm image scale',
};

export function deriveWorkflow(input: WorkflowInput): WorkflowSummary {
  // Setup: frame + scale. Map-only slices have nothing to align.
  let setup: WorkflowStep;
  if (input.mapOnly) {
    setup = {
      id: 'setup',
      label: 'Setup',
      state: 'done',
      detail: 'Map-only: no frame to align',
    };
  } else {
    const problems = input.flags
      .map((f) => SETUP_FLAG_TEXT[f])
      .filter((t): t is string => t !== undefined);
    if (input.frameAutoPlaced) problems.unshift('scan frame was auto-placed (ROI not found)');
    setup =
      problems.length > 0
        ? {
            id: 'setup',
            label: 'Setup',
            state: 'attention',
            detail: `Check: ${problems.join('; ')}`,
          }
        : {
            id: 'setup',
            label: 'Setup',
            state: 'done',
            detail: 'Frame and scale look consistent',
          };
  }

  // Segment: some FG/BG assignment exists and both regions have usable cell counts.
  let segment: WorkflowStep;
  if (input.opsCount === 0) {
    segment = {
      id: 'segment',
      label: 'Segment',
      state: 'todo',
      detail: 'No Foreground yet: the whole slice is Background',
    };
  } else if (input.flags.includes('empty-region')) {
    segment = {
      id: 'segment',
      label: 'Segment',
      state: 'attention',
      detail: input.fgN === 0 ? 'Foreground has no cells' : 'Background has no cells',
    };
  } else if (input.flags.includes('low-n')) {
    segment = {
      id: 'segment',
      label: 'Segment',
      state: 'attention',
      detail: `Very few cells (FG ${input.fgN ?? '—'}, BG ${input.bgN ?? '—'})`,
    };
  } else {
    segment = {
      id: 'segment',
      label: 'Segment',
      state: 'done',
      detail: `FG ${input.fgN ?? '—'} cells, BG ${input.bgN ?? '—'} cells`,
    };
  }

  const review: WorkflowStep = input.reviewed
    ? {
        id: 'review',
        label: 'Review',
        state: 'done',
        detail: 'Marked reviewed',
      }
    : {
        id: 'review',
        label: 'Review',
        state: 'todo',
        detail: 'Not reviewed yet',
      };

  // Marking a slice reviewed acknowledges its remaining warnings
  if (input.reviewed) {
    for (const step of [setup, segment]) {
      if (step.state === 'attention') {
        step.state = 'done';
        step.detail = `Accepted at review — ${step.detail}`;
      }
    }
  }

  const steps = [setup, segment, review];
  const current = steps.find((s) => s.state !== 'done')?.id ?? null;
  return { steps, current };
}

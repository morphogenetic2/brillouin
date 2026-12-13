import { describe, expect, it } from 'vitest';
import { deriveWorkflow, type WorkflowInput } from '../src/core/workflow';

const base: WorkflowInput = {
  mapOnly: false,
  frameAutoPlaced: false,
  flags: [],
  opsCount: 0,
  fgN: null,
  bgN: null,
  reviewed: false,
};

const states = (input: Partial<WorkflowInput>) =>
  deriveWorkflow({ ...base, ...input }).steps.map((s) => s.state);

describe('slice workflow steps', () => {
  it('starts at Segment for a clean, unsegmented slice', () => {
    const w = deriveWorkflow(base);
    expect(w.steps.map((s) => s.state)).toEqual(['done', 'todo', 'todo']);
    expect(w.current).toBe('segment');
  });

  it('asks to check setup when the ROI frame was auto-placed or the scale disagrees', () => {
    const auto = deriveWorkflow({ ...base, frameAutoPlaced: true });
    expect(auto.current).toBe('setup');
    expect(auto.steps[0]!.detail).toContain('auto-placed');
    expect(states({ flags: ['scale-mismatch'] })[0]).toBe('attention');
    // A missing Front Panel image alone is not a setup problem
    expect(states({ flags: ['no-front-panel'] })[0]).toBe('done');
  });

  it('treats map-only slices as already set up', () => {
    expect(states({ mapOnly: true, frameAutoPlaced: true, flags: ['no-frame'] })[0]).toBe('done');
  });

  it('flags a segmentation with an empty or tiny region', () => {
    const empty = deriveWorkflow({ ...base, opsCount: 1, fgN: 40, bgN: 0, flags: ['empty-region'] });
    expect(empty.steps[1]!.state).toBe('attention');
    expect(empty.steps[1]!.detail).toBe('Background has no cells');
    expect(states({ opsCount: 1, fgN: 3, bgN: 50, flags: ['low-n'] })[1]).toBe('attention');
  });

  it('moves to Review once segmentation is sound, and finishes when reviewed', () => {
    const seg = { opsCount: 2, fgN: 120, bgN: 300 };
    expect(deriveWorkflow({ ...base, ...seg }).current).toBe('review');
    const done = deriveWorkflow({ ...base, ...seg, reviewed: true });
    expect(done.current).toBeNull();
    expect(done.steps.every((s) => s.state === 'done')).toBe(true);
  });

  it('treats review as accepting remaining warnings', () => {
    const w = deriveWorkflow({
      ...base,
      frameAutoPlaced: true,
      opsCount: 1,
      fgN: 2,
      bgN: 80,
      flags: ['low-n'],
      reviewed: true,
    });
    expect(w.current).toBeNull();
    expect(w.steps[0]!.detail).toMatch(/^Accepted at review/);
  });
});

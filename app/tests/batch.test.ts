import { describe, expect, it } from 'vitest';
import { buildBatchPlan, summarizeBatchPlan, type BatchSliceInput } from '../src/core/batch';
import { DEFAULT_SLICE_SETTINGS, type MaskOp } from '../src/core/types';

const op: MaskOp = { type: 'threshold', threshold: 100, object: 'dark' };
const slice = (id: string, extra: Partial<BatchSliceInput> = {}): BatchSliceInput => ({
  id,
  ops: [],
  touched: false,
  settings: DEFAULT_SLICE_SETTINGS,
  ...extra,
});

describe('summarizeBatchPlan', () => {
  const slices = [
    slice('template', { touched: true }),
    slice('untouched'),
    slice('auto', { ops: [op], touched: true, autoSegmented: true }),
    slice('hand', { ops: [op], touched: true }),
  ];

  it('counts settings copies, Otsu runs and kept hand edits', () => {
    const opts = { segmentUntouchedWithOtsu: true, templateSettings: DEFAULT_SLICE_SETTINGS };
    const plan = buildBatchPlan(slices, opts);
    expect(summarizeBatchPlan(slices, plan, 'template')).toEqual({
      settingsCopied: 2, // untouched + auto (the template itself is not counted)
      otsu: 3, // template (no ops), untouched, auto
      keptSegmented: 1,
    });
  });

  it('runs no Otsu when the option is off', () => {
    const opts = { segmentUntouchedWithOtsu: false, templateSettings: DEFAULT_SLICE_SETTINGS };
    const plan = buildBatchPlan(slices, opts);
    expect(summarizeBatchPlan(slices, plan, 'template')).toEqual({
      settingsCopied: 1,
      otsu: 0,
      keptSegmented: 2,
    });
  });
});

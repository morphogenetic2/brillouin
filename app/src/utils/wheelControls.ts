/**
 * Global hover mouse-wheel controls for dropdowns (<select>) and numeric textboxes (<input>).
 * Hovering over an enabled dropdown or numeric textbox and scrolling the mouse wheel
 * steps its value while preventing background page/panel scrolling.
 */

function countDecimals(numStr: string): number {
  const trimmed = numStr.trim().toLowerCase();
  if (!trimmed || trimmed === 'any') return 0;
  // Handle scientific notation like "1e-3"
  const sciMatch = trimmed.match(/e(-?\d+)$/);
  const exp = sciMatch ? Number(sciMatch[1]) : 0;
  const mantissa = sciMatch ? trimmed.slice(0, sciMatch.index) : trimmed;
  const dotIdx = mantissa.indexOf('.');
  const fracDigits = dotIdx >= 0 ? mantissa.length - dotIdx - 1 : 0;
  return Math.max(0, fracDigits - exp);
}

export interface StepNumberOptions {
  min?: string;
  max?: string;
  step?: string;
  shiftKey?: boolean;
}

/**
 * Computes the next formatted numeric string when stepping a numeric input by `deltaSteps`
 * (+1 for wheel up / increment, -1 for wheel down / decrement).
 * Returns null if the clamped value is unchanged.
 */
export function computeSteppedNumber(
  currentRaw: string,
  deltaSteps: number,
  opts: StepNumberOptions = {},
): string | null {
  if (deltaSteps === 0) return null;

  const stepStr = (opts.step ?? '').trim();
  const parsedStep =
    stepStr === '' || stepStr.toLowerCase() === 'any' ? 1 : Number(stepStr);
  const baseStep = Number.isFinite(parsedStep) && parsedStep > 0 ? parsedStep : 1;
  const effectiveStep = opts.shiftKey ? baseStep * 10 : baseStep;

  const minVal =
    opts.min !== undefined && opts.min.trim() !== '' && Number.isFinite(Number(opts.min))
      ? Number(opts.min)
      : Number.NEGATIVE_INFINITY;
  const maxVal =
    opts.max !== undefined && opts.max.trim() !== '' && Number.isFinite(Number(opts.max))
      ? Number(opts.max)
      : Number.POSITIVE_INFINITY;

  const trimmed = currentRaw.trim();
  const hasCurrent = trimmed !== '' && Number.isFinite(Number(trimmed));
  const current = hasCurrent ? Number(trimmed) : Number.isFinite(minVal) ? minVal : 0;

  let next = current + deltaSteps * effectiveStep;
  if (next < minVal) next = minVal;
  if (next > maxVal) next = maxVal;

  const decimals = Math.min(
    8,
    Math.max(
      countDecimals(String(baseStep)),
      countDecimals(String(effectiveStep)),
      hasCurrent ? countDecimals(trimmed) : 0,
    ),
  );
  const rounded = Number(next.toFixed(decimals));
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  const formatted = String(clean);

  if (hasCurrent && formatted === String(Number(trimmed))) {
    return null;
  }
  return formatted;
}

/**
 * Steps a <select> element's index by `direction` (+1 = next/down, -1 = prev/up),
 * skipping disabled options and clamping at the ends.
 */
export function computeSteppedSelectIndex(
  options: readonly { disabled: boolean }[],
  currentIndex: number,
  direction: 1 | -1,
): number {
  if (options.length === 0) return currentIndex;
  let idx = currentIndex + direction;
  while (idx >= 0 && idx < options.length) {
    if (!options[idx]!.disabled) return idx;
    idx += direction;
  }
  return currentIndex;
}

function setNativeControlValue(
  el: HTMLInputElement | HTMLSelectElement,
  nextValue: string,
): void {
  const proto =
    el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor?.set) {
    descriptor.set.call(el, nextValue);
  } else {
    el.value = nextValue;
  }
  const eventType = el instanceof HTMLSelectElement ? 'change' : 'input';
  el.dispatchEvent(new Event(eventType, { bubbles: true }));
}

function isWheelAdjustableInput(el: HTMLInputElement): boolean {
  if (el.disabled || el.readOnly) return false;
  if (el.type === 'number') return true;
  if (el.type === 'text' && (el.inputMode === 'decimal' || el.inputMode === 'numeric')) {
    return true;
  }
  return false;
}

/**
 * Installs a document-level capture wheel listener that adjusts hovered <select> dropdowns
 * and numeric <input> textboxes. Returns a cleanup function.
 */
export function installHoverWheelControls(root: Document = document): () => void {
  // Accumulate fine-grained trackpad pixel deltas per control so trackpads don't zip wildly
  const pixelAccum = new WeakMap<Element, number>();
  const TRACKPAD_THRESHOLD_PX = 24;

  const consumeDirection = (el: Element, e: WheelEvent): -1 | 0 | 1 => {
    if (e.deltaY === 0) return 0;
    // Mouse wheels in Firefox use deltaMode = 1 (lines); in Chromium deltaMode = 0 with |deltaY| >= 50
    if (e.deltaMode !== 0 || Math.abs(e.deltaY) >= 20) {
      pixelAccum.delete(el);
      return e.deltaY > 0 ? 1 : -1;
    }
    const prev = pixelAccum.get(el) ?? 0;
    // Reset if scroll direction reversed
    const next = Math.sign(prev) !== 0 && Math.sign(prev) !== Math.sign(e.deltaY)
      ? e.deltaY
      : prev + e.deltaY;
    if (Math.abs(next) >= TRACKPAD_THRESHOLD_PX) {
      pixelAccum.set(el, 0);
      return next > 0 ? 1 : -1;
    }
    pixelAccum.set(el, next);
    return 0;
  };

  const onWheel = (e: WheelEvent) => {
    if (e.ctrlKey || e.metaKey) return; // preserve browser zoom
    const rawTarget = e.target;
    if (!(rawTarget instanceof Element)) return;
    const control = rawTarget.closest('select, input');
    if (!control) return;

    if (control instanceof HTMLSelectElement) {
      if (control.disabled || control.multiple || control.size > 1) return;
      if (e.deltaY === 0) return;

      e.preventDefault();
      const dir = consumeDirection(control, e);
      if (dir === 0) return;

      const nextIdx = computeSteppedSelectIndex(
        Array.from(control.options),
        control.selectedIndex,
        dir,
      );
      if (nextIdx !== control.selectedIndex) {
        const nextOpt = control.options[nextIdx];
        if (nextOpt) {
          setNativeControlValue(control, nextOpt.value);
        }
      }
      return;
    }

    if (control instanceof HTMLInputElement) {
      if (!isWheelAdjustableInput(control)) return;
      if (e.deltaY === 0) return;

      // Prevent background panel scroll AND native focused-number-input double increment
      e.preventDefault();
      const rawDir = consumeDirection(control, e);
      if (rawDir === 0) return;

      // Wheel UP (deltaY < 0 -> rawDir = -1) increments (+1); wheel DOWN decrements (-1)
      const stepDir = -rawDir;
      const nextVal = computeSteppedNumber(control.value, stepDir, {
        min: control.min,
        max: control.max,
        step: control.step,
        shiftKey: e.shiftKey,
      });
      if (nextVal !== null) {
        setNativeControlValue(control, nextVal);
      }
    }
  };

  root.addEventListener('wheel', onWheel, { passive: false, capture: true });
  return () => {
    root.removeEventListener('wheel', onWheel, { capture: true });
  };
}

/**
 * Helpers that decide whether a global keyboard shortcut should yield to the focused element.
 *
 * Only controls that genuinely consume the key should block shortcuts: text-entry fields eat
 * letters and Ctrl+Z, a <select> eats arrows, a range slider eats arrows/Page keys. A checkbox or
 * button keeps focus after being clicked but has no use for "B", "[" or Ctrl+Z, so shortcuts must
 * keep working there.
 */

const NON_TEXT_INPUT_TYPES = new Set([
  'checkbox',
  'radio',
  'range',
  'button',
  'submit',
  'reset',
  'color',
  'file',
  'image',
]);

const NAVIGATION_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'PageUp',
  'PageDown',
  'Home',
  'End',
]);

function asElement(target: EventTarget | null): HTMLElement | null {
  return target instanceof HTMLElement ? target : null;
}

/** True for fields where typed characters (and Ctrl+Z) belong to the field itself. */
export function isTextEntryTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    return !NON_TEXT_INPUT_TYPES.has((el as HTMLInputElement).type);
  }
  return false;
}

/**
 * True when the focused element would itself handle this key, so an app-wide shortcut must not.
 */
export function focusedElementOwnsKey(e: KeyboardEvent): boolean {
  if (isTextEntryTarget(e.target)) return true;
  const el = asElement(e.target);
  if (!el) return false;
  if (el.tagName === 'SELECT') return true;
  if (el.tagName === 'INPUT') {
    const type = (el as HTMLInputElement).type;
    if (type === 'range' || type === 'radio') return NAVIGATION_KEYS.has(e.key);
  }
  return false;
}

/** True when Space would activate the focused control (button, checkbox, link, ...). */
export function spaceActivatesTarget(target: EventTarget | null): boolean {
  const el = asElement(target);
  if (!el) return false;
  if (isTextEntryTarget(el)) return true;
  const tag = el.tagName;
  if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'SUMMARY' || tag === 'A') return true;
  if (tag === 'INPUT') return true;
  const role = el.getAttribute('role');
  return role === 'button' || role === 'checkbox' || role === 'tab' || role === 'menuitem';
}

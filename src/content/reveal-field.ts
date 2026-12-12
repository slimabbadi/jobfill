import type { Target } from '@/lib/fill';

/** The outline fillPage puts on a field it filled, reused so a revealed field reads the same way. */
const OUTLINE = '3px solid #2450C8';
const OUTLINE_OFFSET = '3px';
/** Room left above the field for a sticky site header, since centring still sits under tall bars. */
const HEADER_CLEARANCE = 96;
const HOLD_MS = 1600;

interface Highlight {
  el: HTMLElement;
  outline: string;
  offset: string;
  margin: string;
}

let current: Highlight | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
/** Group container we gave a temporary tabindex so focus could land on it. */
let tabindex: HTMLElement | null = null;

/** Drop the outline, scroll margin and temporary tabindex from the last reveal. */
export function clearReveal(): void {
  clearTimeout(timer);
  timer = undefined;
  if (current) {
    restore(current.el, 'outline', current.outline);
    restore(current.el, 'outline-offset', current.offset);
    restore(current.el, 'scroll-margin-top', current.margin);
    current = null;
  }
  if (tabindex) {
    tabindex.removeAttribute('tabindex');
    tabindex = null;
  }
}

function restore(el: HTMLElement, property: string, value: string) {
  if (value) el.style.setProperty(property, value, 'important');
  else el.style.removeProperty(property);
}

/** What stands for the field: the group container for radios and checkboxes, the control otherwise. */
function boxFor(t: Target): HTMLElement {
  if (t.kind !== 'radio' && t.kind !== 'checkgroup') return t.el;
  return (t.el.closest('fieldset, [role="radiogroup"], [role="group"]') as HTMLElement | null) ?? t.el;
}

/** Whether the page renders the element: connected, not hidden by an ancestor, and styled visible. */
function rendered(el: HTMLElement): boolean {
  if (!el.isConnected || el.closest('[hidden], [inert], [aria-hidden="true"]')) return false;
  for (let node: HTMLElement | null = el; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.display === 'none' || style.visibility === 'hidden') return false;
  }
  return true;
}

/**
 * Closed `<details>` are the one collapsed section that can be opened without guessing at a
 * site's own accordion or step widget, so open those and leave the rest alone.
 */
function openDetails(el: HTMLElement) {
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (node instanceof HTMLDetailsElement && !node.open) node.open = true;
  }
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Scroll a field into view and put focus in it, so a keyboard user lands on the control the
 * panel names. Returns false when the field cannot be reached, so the panel can say so instead
 * of scrolling to nothing. Replacing a reveal clears the previous highlight.
 */
export function revealField(t: Target): boolean {
  clearReveal();
  openDetails(t.el);
  const box = boxFor(t);
  if (!rendered(box)) return false;

  if (box !== t.el && !box.hasAttribute('tabindex')) {
    box.setAttribute('tabindex', '-1');
    tabindex = box;
  }

  current = {
    el: box,
    outline: box.style.getPropertyValue('outline'),
    offset: box.style.getPropertyValue('outline-offset'),
    margin: box.style.getPropertyValue('scroll-margin-top'),
  };
  box.style.setProperty('scroll-margin-top', `${HEADER_CLEARANCE}px`, 'important');
  box.scrollIntoView?.({ block: 'center', inline: 'nearest', behavior: reducedMotion() ? 'auto' : 'smooth' });
  box.style.setProperty('outline', OUTLINE, 'important');
  box.style.setProperty('outline-offset', OUTLINE_OFFSET, 'important');

  // preventScroll keeps the centring above; a page that refuses focus has nothing to show.
  box.focus({ preventScroll: true });
  if (box.ownerDocument.activeElement !== box) {
    clearReveal();
    return false;
  }
  timer = setTimeout(clearReveal, HOLD_MS);
  return true;
}

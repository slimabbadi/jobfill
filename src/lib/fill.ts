import type { FillData, FillFieldResult, FillOutcome, FillReport, FillSource, SavedAnswer } from './types';
import { classify, displayValue, ENUMS, enumMatcher, formatDate, profileValue } from './fields';
import { chooseOption, cleanLabel, isPlaceholderOption, norm, similarity, splitIdentifier } from './text';

export type Kind = 'text' | 'select' | 'radio' | 'checkgroup' | 'combobox' | 'file' | 'prompt' | 'dateParts' | 'consent';

export interface Target {
  kind: Kind;
  /** The control, or the first control of a radio/checkbox group */
  el: HTMLElement;
  /** All controls of a radio/checkbox group */
  group: HTMLInputElement[];
  question: string;
  hints: string;
  autocomplete: string;
  inputType: string;
  required: boolean;
}

/** Page-level facts a site flow (Workday) needs to build targets with the engine's own label and requirement rules. */
export interface TargetTools {
  visible: (el: Element) => boolean;
  base: (el: HTMLElement, kind: Kind, question: string, required?: boolean) => Target;
  isRequired: (el: HTMLElement, question: string) => boolean;
  questionFor: (el: HTMLElement) => string;
  textOf: (node: Element | null) => string;
}

export interface FlowRun {
  analyse: () => Page;
  record: (t: Target, ok: boolean) => void;
  choose: (t: Target, r: Resolved) => boolean | Promise<boolean>;
}

export interface FlowPrep {
  page: Page;
  /** Targets the flow already filled during prepare, or handles itself. */
  skip: (t: Target) => boolean;
  /** Last change to a resolved value before it is written. False leaves the field alone. */
  adjust: (t: Target, r: Resolved) => boolean;
}

/**
 * A site's multi-step application flow with its own widgets. The engine only knows this
 * shape; the implementation (Workday) is registered by the content script that runs on
 * that site's hosts, so other sites never load it.
 */
export interface Flow {
  /** The application's root when this page shows one. */
  root: (doc: Document) => HTMLElement | null;
  /** The page asks the applicant to sign in rather than apply. */
  blocked: (root: HTMLElement, visible: (el: Element) => boolean) => boolean;
  /** The control is on the current step and not disabled or hidden. */
  usable: (el: HTMLElement, visible: (el: Element) => boolean) => boolean;
  /** Controls the engine must ignore (options inside a listbox, hidden steps). */
  skip: (el: HTMLElement, visible: (el: Element) => boolean) => boolean;
  field: (el: HTMLElement) => HTMLElement | null;
  required: (el: HTMLElement) => boolean;
  /** Builds a custom target for a control, or says to skip it. Undefined means the engine decides. */
  control: (el: HTMLElement, field: HTMLElement | null, tools: TargetTools) => Target | 'skip' | undefined;
  /** Profile key for a control the engine's label rules can't identify. */
  key: (el: HTMLElement) => string | undefined;
  answer: (el: HTMLElement, answers: SavedAnswer[]) => SavedAnswer | undefined;
  value: (t: Target) => string;
  option: (t: Target, r: Resolved, country: string, labels: string[]) => number;
  fillDate: (t: Target, r: Resolved, overwrite: boolean) => boolean;
  choose: (t: Target, r: Resolved, country: string, timeoutMs: number, visible: (el: Element) => boolean) => Promise<boolean>;
  prepare: (page: Page, run: FlowRun, data: FillData) => Promise<FlowPrep>;
  /** Pickers that belong to another field and shouldn't be listed as questions. */
  hidesRow: (el: HTMLElement) => boolean;
  looksLikeApplication: (targets: Target[]) => boolean;
}

let site: Flow | null = null;

/** Registers the flow for the current site, or none. Called once by the content script that owns it. */
export function useFlow(flow: Flow | null): void {
  site = flow;
}

function flowFor(doc: Document): Flow | null {
  return site?.root(doc) ? site : null;
}

/** An upload field whose label doesn't say which saved document belongs there. */
export interface UploadPrompt {
  /** The field's label as the applicant sees it */
  label: string;
  document: 'resume' | 'coverLetter';
  fileName: string;
  /** The page's own input, so callers can remember a decision for this field */
  el: HTMLInputElement;
}

export interface EngineOptions {
  /** Injected so tests can run in jsdom, which has no layout. */
  isVisible?: (el: Element) => boolean;
  /** How long to wait for a custom dropdown's options to appear. */
  optionTimeoutMs?: number;
  /**
   * Asked before a saved document goes into a file input whose label doesn't name it.
   * Without it (or with a false answer) the input stays empty and is reported as awaiting confirmation.
   */
  confirmUpload?: (prompt: UploadPrompt) => boolean | Promise<boolean>;
}

const SKIP_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image', 'password', 'search', 'range', 'color']);
const LABELISH = 'label, legend, [class*="label" i], [data-automation-id*="label" i], [id*="label" i]';
const CONTROLS = 'input, select, textarea, [role="combobox"], button[aria-haspopup="listbox"]';
const SENSITIVE = /password|social security|\bssn\b|date of birth|\bdob\b|credit card|bank|passport number|captcha/;

export function defaultIsVisible(el: Element): boolean {
  const rects = el.getClientRects();
  if (!rects.length) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0.05;
}

/** Text content with form controls and their option lists removed. */
function textOf(node: Element | null): string {
  if (!node) return '';
  const clone = node.cloneNode(true) as Element;
  clone.querySelectorAll('select, option, input, textarea, button, script, style, [role="listbox"]').forEach((n) => n.remove());
  return cleanLabel(clone.textContent ?? '');
}

function byIds(doc: Document, ids: string | null): string {
  if (!ids) return '';
  return cleanLabel(
    ids
      .split(/\s+/)
      .map((id) => textOf(doc.getElementById(id)))
      .join(' '),
  );
}

/** Nearest label-like element above `el` with no other control between them. */
function containerLabel(el: Element, exclude: Element[]): string {
  let node: Element | null = el.parentElement;
  for (let depth = 0; node && depth < 6; depth++, node = node.parentElement) {
    const controls = Array.from(node.querySelectorAll(CONTROLS)).filter((c) => !exclude.includes(c));
    const candidates = Array.from(node.querySelectorAll(LABELISH)).filter(
      (c) =>
        !exclude.includes(c) &&
        !c.contains(el) &&
        el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING &&
        !(c instanceof HTMLLabelElement && c.htmlFor && !exclude.some((x) => x.id === c.htmlFor)),
    );
    for (let i = candidates.length - 1; i >= 0; i--) {
      const label = candidates[i]!;
      const between = controls.some(
        (c) =>
          label.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_FOLLOWING &&
          el.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING,
      );
      if (between) break;
      const text = textOf(label);
      if (text) return text;
    }
  }
  return '';
}

function ownLabel(el: HTMLElement): string {
  const doc = el.ownerDocument;
  const labels = (el as HTMLInputElement).labels;
  if (labels?.length) {
    const text = cleanLabel(Array.from(labels).map(textOf).join(' '));
    if (text) return text;
  }
  return byIds(doc, el.getAttribute('aria-labelledby')) || cleanLabel(el.getAttribute('aria-label') ?? '');
}

function questionFor(el: HTMLElement): string {
  return (
    ownLabel(el) ||
    containerLabel(el, [el]) ||
    cleanLabel((el as HTMLInputElement).placeholder ?? '') ||
    cleanLabel(el.title ?? '')
  );
}

/** Group question for radios/checkboxes: the legend or heading, not each option's label. */
function groupQuestion(group: HTMLInputElement[]): string {
  const first = group[0]!;
  const doc = first.ownerDocument;
  const fieldset = first.closest('fieldset');
  const legend = fieldset?.querySelector('legend');
  if (legend && textOf(legend)) return textOf(legend);
  const roleGroup = first.closest('[role="radiogroup"], [role="group"]');
  if (roleGroup) {
    const text = byIds(doc, roleGroup.getAttribute('aria-labelledby')) || cleanLabel(roleGroup.getAttribute('aria-label') ?? '');
    if (text) return text;
  }
  // Skip the option labels themselves when searching upward.
  const optionLabels = group.flatMap((r) => Array.from(r.labels ?? []));
  return containerLabel(first, [...group, ...optionLabels]);
}

export function optionText(input: HTMLInputElement): string {
  const label = ownLabel(input);
  if (label) return label;
  const parent = input.parentElement;
  return parent ? textOf(parent) : input.value;
}

function isRequired(el: HTMLElement, question: string): boolean {
  return (
    (el as HTMLInputElement).required ||
    el.getAttribute('aria-required') === 'true' ||
    /\*\s*$/.test(question) ||
    el.closest('[class*="required" i]') !== null
  );
}

function hintsOf(el: HTMLElement): string {
  return splitIdentifier(`${el.getAttribute('name') ?? ''} ${el.id}`);
}

export function collectTargets(doc: Document, opts: EngineOptions = {}): Target[] {
  const visible = opts.isVisible ?? defaultIsVisible;
  const root = site?.root(doc) ?? null;
  const flow = root ? site : null;
  if (flow && root && flow.blocked(root, visible)) return [];
  const targets: Target[] = [];
  const groups = new Map<string | Element, HTMLInputElement[]>();

  const base = (el: HTMLElement, kind: Kind, question: string, required = isRequired(el, question)): Target => ({
    kind,
    el,
    group: [],
    question,
    hints: hintsOf(el),
    autocomplete: el.getAttribute('autocomplete') ?? '',
    inputType: (el as HTMLInputElement).type ?? '',
    required: required || !!flow?.required(el),
  });
  const tools: TargetTools = { visible, base, isRequired, questionFor, textOf };

  for (const el of Array.from((root ?? doc).querySelectorAll<HTMLElement>(CONTROLS))) {
    if ((el as HTMLInputElement).disabled || el.getAttribute('aria-disabled') === 'true') continue;
    if (el.closest('[data-jobfill-ui]')) continue;
    const field = flow?.field(el) ?? null;
    if (flow?.skip(el, visible)) continue;

    if (el instanceof HTMLInputElement) {
      const type = el.type.toLowerCase();
      if (type === 'file') {
        targets.push(base(el, 'file', questionFor(el)));
        continue;
      }
      if (type === 'radio' || type === 'checkbox') {
        // Styled radios hide the real input; what matters is whether its label shows.
        const shown = !!flow || visible(el) || Array.from(el.labels ?? []).some(visible) || (el.parentElement && visible(el.parentElement));
        if (!shown) continue;
        // Two forms can each own a "role" radio; the form owner and name keep them apart.
        const form = el.form ? Array.from(el.ownerDocument.forms).indexOf(el.form) : -1;
        const groupName = el.name || el.closest('fieldset, [role="radiogroup"], [role="group"]')?.id
          || String(Array.from(el.ownerDocument.querySelectorAll('input, select, textarea')).indexOf(el));
        const key = (type === 'radio' && field) || `${type}:${form}:${groupName}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key)!.push(el);
        continue;
      }
      const custom = flow?.control(el, field, tools);
      if (custom) {
        if (custom !== 'skip') targets.push(custom);
        continue;
      }
      if (SKIP_TYPES.has(type) || el.readOnly || !visible(el)) continue;
      if (el.getAttribute('role') === 'combobox') {
        targets.push(base(el, 'combobox', questionFor(el)));
        continue;
      }
      targets.push(base(el, 'text', questionFor(el)));
    } else if (el instanceof HTMLTextAreaElement) {
      if (el.readOnly || !visible(el)) continue;
      targets.push(base(el, 'text', questionFor(el)));
    } else if (el instanceof HTMLSelectElement) {
      // Many custom dropdowns hide the native select behind their own widget; fill it anyway.
      targets.push(base(el, 'select', questionFor(el)));
    } else if (visible(el) && flow?.control(el, field, tools) !== 'skip') {
      targets.push(base(el, 'combobox', questionFor(el)));
    }
  }

  for (const group of groups.values()) {
    const first = group[0]!;
    const kind: Kind = first.type === 'radio' ? 'radio' : 'checkgroup';
    // A lone checkbox is almost always a consent box; ticking those is the applicant's call.
    if (kind === 'checkgroup' && group.length < 2) {
      if (flow) {
        const consent = base(first, 'consent', questionFor(first));
        if (consent.required) targets.push(consent);
      }
      continue;
    }
    const question = groupQuestion(group);
    targets.push({ ...base(first, kind, question, group.some((el) => isRequired(el, question))), group });
  }

  return targets;
}

export interface Resolved {
  value: string;
  key?: string;
  matcher?: RegExp;
  /** Where the value came from, when the engine itself resolved it */
  source?: FillSource;
}

function findAnswer(answers: SavedAnswer[], question: string): SavedAnswer | undefined {
  const q = norm(question);
  if (!q) return undefined;
  let best: SavedAnswer | undefined;
  let bestScore = 0.7;
  for (const a of answers) {
    if (norm(a.question) === q) return a;
    const score = similarity(a.question, question);
    if (score > bestScore) {
      best = a;
      bestScore = score;
    }
  }
  return best;
}

export function profileKeyFor(t: Target): string | null {
  const flowKey = site?.key(t.el);
  if (flowKey) return flowKey;
  return classify({
    question: t.question,
    hints: t.hints,
    autocomplete: t.autocomplete,
    inputType: t.inputType,
    choice: t.kind === 'select' || t.kind === 'radio' || t.kind === 'checkgroup' || t.kind === 'combobox' || t.kind === 'prompt',
  });
}

export interface Page {
  targets: Target[];
  keyOf: Map<Target, string | null>;
  german: boolean;
}

const GERMAN_LABEL = /\b(vorname|nachname|strasse|anschrift|plz|ort|telefon|lebenslauf|anschreiben|bitte|ihre?|deine?|bewerbung)\b/;

/** Fields plus what each one is, with page-level context single fields can't give. */
export function analyse(doc: Document, opts: EngineOptions = {}): Page {
  const targets = collectTargets(doc, opts);
  const keyOf = new Map(targets.map((t) => [t, profileKeyFor(t)] as const));
  // German forms often pair "Vorname" with a plain "Name", which then means surname.
  const keys = new Set(keyOf.values());
  if (keys.has('firstName') && !keys.has('lastName')) {
    for (const [t, key] of keyOf) {
      if (key === 'fullName' && /^((ihr|dein|your) )?name$/.test(norm(t.question))) keyOf.set(t, 'lastName');
    }
  }
  const lang = doc.documentElement.lang.toLowerCase();
  const german = lang ? lang.startsWith('de') : targets.some((t) => GERMAN_LABEL.test(norm(t.question)));
  return { targets, keyOf, german };
}

function answerFor(t: Target, answers: SavedAnswer[]): SavedAnswer | undefined {
  return findAnswer(answers, t.question) ?? site?.answer(t.el, answers);
}

export function resolve(t: Target, data: FillData, key = profileKeyFor(t), german = false): Resolved | null {
  if (t.kind === 'consent') return null;
  if (key) {
    const raw = profileValue(data.profile, key);
    if (raw) {
      const value =
        key === 'birthDate' && t.inputType !== 'date' && t.kind !== 'dateParts'
          ? formatDate(raw, (t.el as HTMLInputElement).placeholder ?? '', german)
          : displayValue(key, raw, german);
      return { key, value, matcher: enumMatcher(key, raw), source: { kind: 'profile', key } };
    }
  }
  // A field the profile could have answered but is blank stays blank, rather than
  // being filled by a loosely similar saved answer.
  if (key) return null;
  const answer = answerFor(t, data.answers);
  if (!answer) return null;
  const matcher = ENUMS.yesNo.find((option) => norm(answer.answer) === option.value || norm(answer.answer) === norm(option.de ?? ''))?.match;
  const source: FillSource = answer.learnedFrom
    ? { kind: 'answer', learnedFrom: answer.learnedFrom }
    : { kind: 'answer' };
  return { value: answer.answer, matcher, source };
}

function fire(el: Element, type: string) {
  const event =
    type.startsWith('mouse') || type === 'click'
      ? new MouseEvent(type, { bubbles: true, cancelable: true })
      : new Event(type, { bubbles: true });
  el.dispatchEvent(event);
}

/** Set a value through the native setter so React/Vue-controlled inputs register it. */
export function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  focusEvents(el, 'focus');
  if (setter) setter.call(el, value);
  else el.value = value;
  fire(el, 'input');
  fire(el, 'change');
  focusEvents(el, 'blur');
}

/** Input types that take free text, where typing key by key is safe. Date and number pickers aren't. */
const TYPEABLE = new Set(['text', 'email', 'tel', 'url', '']);

export function isTypeable(el: Element): el is HTMLInputElement | HTMLTextAreaElement {
  return el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && TYPEABLE.has(el.type));
}

function keyCode(ch: string): string {
  if (/[a-z]/i.test(ch)) return `Key${ch.toUpperCase()}`;
  if (/\d/.test(ch)) return `Digit${ch}`;
  return ch === ' ' ? 'Space' : '';
}

export function focusEvents(el: HTMLElement, kind: 'focus' | 'blur') {
  // In a background tab focus()/blur() change nothing and fire no events, so send them.
  const doc = el.ownerDocument;
  if (kind === 'focus') {
    el.focus();
    if (doc.activeElement !== el) {
      el.dispatchEvent(new FocusEvent('focus'));
      el.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    }
  } else {
    const wasActive = doc.activeElement === el;
    el.blur();
    if (!wasActive) {
      el.dispatchEvent(new FocusEvent('blur'));
      el.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    }
  }
}

/**
 * Type `value` one character at a time with the events a keyboard produces, for sites
 * that only notice text arriving through key and input events (validation on keyup,
 * frameworks reading InputEvent.data). Runs synchronously, so it's as fast as setting
 * the value. Falls back to setting it outright if the page swallowed every keystroke.
 */
export function typeText(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  const set = (v: string) => (setter ? setter.call(el, v) : (el.value = v));

  focusEvents(el, 'focus');
  // Keep a prefix the field already holds when the value starts with it, e.g. the "+49"
  // a phone widget puts in; clearing it would make some widgets add it right back.
  if (el.value && !value.startsWith(el.value)) {
    el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward' }));
    set('');
    el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'deleteContentBackward' }));
    if (el.value && !value.startsWith(el.value)) set('');
  }

  for (const ch of value.slice(el.value.length)) {
    const key = ch === '\n' ? 'Enter' : ch;
    const keyInit = { key, code: keyCode(ch), bubbles: true, cancelable: true };
    const down = el.dispatchEvent(new KeyboardEvent('keydown', keyInit));
    el.dispatchEvent(new KeyboardEvent('keypress', { ...keyInit, charCode: ch.charCodeAt(0) }));
    const inputType = ch === '\n' ? 'insertLineBreak' : 'insertText';
    const before = el.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType, data: ch }));
    // A page that cancels the keystroke handles insertion itself (input masks do).
    if (down && before) {
      set(el.value + ch);
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType, data: ch }));
    }
    el.dispatchEvent(new KeyboardEvent('keyup', keyInit));
  }

  if (!el.value && value) {
    set(value);
    fire(el, 'input');
  }
  fire(el, 'change');
  focusEvents(el, 'blur');
}

export function currentValue(t: Target): string {
  const el = t.el;
  switch (t.kind) {
    case 'text': {
      const v = (el as HTMLInputElement).value.trim();
      // Phone widgets pre-fill the dialling code ("+49"); that isn't an answer yet.
      return /^\+\d{1,4}$/.test(v) ? '' : v;
    }
    case 'select': {
      const s = el as HTMLSelectElement;
      const opt = s.selectedOptions[0];
      return opt && !isPlaceholderOption(opt.text) && s.value ? opt.text.trim() : '';
    }
    case 'radio':
    case 'checkgroup':
      return t.group
        .filter((r) => r.checked)
        .map(optionText)
        .join(', ');
    case 'combobox':
      return comboboxValue(el);
    case 'prompt':
    case 'dateParts':
    case 'consent':
      return site?.value(t) ?? '';
    case 'file':
      return (el as HTMLInputElement).files?.length ? 'file' : '';
  }
}

function comboboxValue(el: HTMLElement): string {
  if (el instanceof HTMLButtonElement) {
    const text = textOf(el);
    return isPlaceholderOption(text) ? '' : text;
  }
  // react-select style widgets render the chosen value next to the input.
  let node: Element | null = el.parentElement;
  for (let i = 0; node && i < 4; i++, node = node.parentElement) {
    const single = node.querySelector('[class*="singleValue" i], [class*="single-value" i]');
    if (single?.textContent?.trim()) return single.textContent.trim();
  }
  return (el as HTMLInputElement).value?.trim() ?? '';
}

/** One native control's value in a form snapshot. A radio group is one entry with per-member states. */
interface NativeFieldState {
  /** Stable across a re-render: form owner plus name (or a DOM-order fallback). */
  key: string;
  el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  label: string;
  value?: string;
  checked?: boolean;
  /** File names only: an undo can clear an attached file but never put an old one back. */
  files?: string[];
  /** Radio group members; `radioStates` is one checked flag per member, in DOM order. */
  radioGroup?: HTMLInputElement[];
  radioStates?: boolean[];
  /** Member identities, so a regrouped radio can be reported instead of restored wrongly. */
  radioMembers?: string[];
}

/** A custom ARIA widget (button/listbox picker, Workday prompt) whose rendered choice is read, not written. */
interface CustomFieldState {
  key: string;
  label: string;
  value: string;
  read: () => string;
}

export interface FormState {
  fields: NativeFieldState[];
  custom: CustomFieldState[];
}

export interface RestoreResult {
  /** Controls put back to their pre-fill value. */
  restored: number;
  /** Changes Undo cannot reverse, by field label. */
  skipped: string[];
}

const fileNames = (el: HTMLInputElement) => Array.from(el.files ?? [], (file) => file.name);
const filesKey = (files: string[] | undefined) => (files ?? []).join('\n');

function formIndexOf(el: Element): number {
  return el instanceof HTMLInputElement && el.form ? Array.from(el.form.ownerDocument.forms).indexOf(el.form) : -1;
}

function memberKey(input: HTMLInputElement, index: number): string {
  return input.value || input.id || String(index);
}

/** Stable identity for undo matching when a page re-renders a field or a whole form. */
function nativeKey(el: NativeFieldState['el']): string {
  const doc = el.ownerDocument;
  const form = formIndexOf(el);
  if (el instanceof HTMLInputElement) {
    const group = el.name || el.closest('fieldset, [role="radiogroup"], [role="group"]')?.id;
    if (el.type === 'radio') return `radio:${form}:${group || Array.from(doc.querySelectorAll('input[type="radio"]')).indexOf(el)}`;
    if (el.type === 'checkbox') return `checkbox:${form}:${group || ''}:${el.value || el.id}`;
  }
  const named = el.getAttribute('name') || el.id;
  const fallback = Array.from(doc.querySelectorAll('input, select, textarea')).indexOf(el);
  return `control:${form}:${named || fallback}`;
}

function customKey(t: Target): string {
  return `${t.kind}:${t.el.id || t.el.getAttribute('name') || t.question}`;
}

function radioStates(group: HTMLInputElement[]): boolean[] {
  return group.map((input) => input.checked);
}

/**
 * Every control a fill can touch, with its value and, for custom pickers, what they display.
 * Compare the state before a fill with the state after it: only controls the fill changed are
 * candidates for undo.
 */
export function captureFormState(doc: Document, opts: EngineOptions = {}): FormState {
  const seen = new Set<Element>();
  const fields: NativeFieldState[] = [];
  const custom: CustomFieldState[] = [];
  const add = (el: Element, label: string) => {
    if (seen.has(el)) return;
    seen.add(el);
    if (el instanceof HTMLInputElement) {
      const type = el.type.toLowerCase();
      if (SKIP_TYPES.has(type)) return;
      if (type === 'file') {
        fields.push({ key: nativeKey(el), el, label, files: fileNames(el) });
        return;
      }
      if (type === 'radio' || type === 'checkbox') {
        fields.push({ key: nativeKey(el), el, label, checked: el.checked });
        return;
      }
      fields.push({ key: nativeKey(el), el, label, value: el.value });
      return;
    }
    if (el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
      fields.push({ key: nativeKey(el), el, label, value: el.value });
    }
  };

  for (const t of analyse(doc, opts).targets) {
    const label = labelOf(t);
    if (t.kind === 'combobox' || t.kind === 'prompt') {
      // The widget's own DOM is driven by the site; capture what it shows so Undo can say what it cannot reverse.
      custom.push({ key: customKey(t), label, value: currentValue(t), read: () => currentValue(t) });
      continue;
    }
    if (t.kind === 'radio') {
      // A radio group is one logical control: restoring single inputs could clobber the owner's later pick.
      const group = [...t.group];
      fields.push({
        key: nativeKey(group[0]!),
        el: group[0]!,
        label,
        radioGroup: group,
        radioStates: radioStates(group),
        radioMembers: group.map(memberKey),
      });
      continue;
    }
    if (t.kind === 'checkgroup') {
      for (const input of t.group) add(input, label);
      continue;
    }
    add(t.el, label);
    // A flow's date or prompt target can be a container holding several inputs.
    for (const inner of Array.from(t.el.querySelectorAll('input, select, textarea'))) add(inner, label);
  }
  return { fields, custom };
}

function nativeChanged(before: NativeFieldState, after: NativeFieldState): boolean {
  const el = before.el;
  if (before.radioGroup) return before.radioStates!.join() !== after.radioStates!.join();
  if (el instanceof HTMLInputElement && el.type === 'file') return filesKey(before.files) !== filesKey(after.files);
  if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) return before.checked !== after.checked;
  return before.value !== after.value;
}

function nativeStillMatches(el: NativeFieldState['el'], after: NativeFieldState): boolean {
  if (after.radioGroup) return radioStates(after.radioGroup).join() === after.radioStates!.join();
  if (el instanceof HTMLInputElement && el.type === 'file') return filesKey(fileNames(el)) === filesKey(after.files);
  if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) return el.checked === after.checked;
  return el.value === after.value;
}

/**
 * Put back the controls this fill changed and the owner has not touched since. Controls are matched
 * by stable key, so a re-rendered field is restored on its live element; a regrouped radio or a field
 * the page removed is reported as skipped instead of silently claiming the page already matches.
 * Checkables go through `click()` so React and other controlled forms see the change.
 */
export function restoreFormState(before: FormState, after: FormState): RestoreResult {
  const afterByKey = new Map(after.fields.map((field) => [field.key, field]));
  const skipped: string[] = [];
  let restored = 0;

  for (const b of before.fields) {
    const a = afterByKey.get(b.key);
    if (!a) {
      skipped.push(b.label);
      continue;
    }

    if (b.radioGroup) {
      const group = a.radioGroup;
      // A changed membership cannot be mapped safely (an option was inserted, removed or regrouped).
      if (!group || !group.every((radio) => radio.isConnected) || b.radioMembers!.join('\n') !== a.radioMembers!.join('\n')) {
        skipped.push(b.label);
        continue;
      }
      if (!nativeChanged(b, a) || !nativeStillMatches(a.el, a)) continue;
      const chosenIndex = b.radioStates!.indexOf(true);
      // A page cannot un-pick a group through its own handlers, so don't force it.
      if (chosenIndex < 0) {
        skipped.push(b.label);
        continue;
      }
      const chosen = group[chosenIndex];
      if (!chosen) {
        skipped.push(b.label);
        continue;
      }
      if (!chosen.checked) chosen.click();
      if (chosen.checked) restored++;
      else skipped.push(b.label);
      continue;
    }

    const el = a.el;
    if (!el.isConnected) {
      skipped.push(b.label);
      continue;
    }
    // An edit made after the fill wins: Undo only reverses what the fill itself did.
    if (!nativeChanged(b, a) || !nativeStillMatches(el, a)) continue;

    if (el instanceof HTMLInputElement && el.type === 'file') {
      if (!b.files?.length && a.files?.length) {
        el.value = '';
        // Some engines keep the file list after clearing the value; a fresh DataTransfer empties it.
        if (el.files?.length) {
          try {
            el.files = new DataTransfer().files;
          } catch {
            // No DataTransfer: the cleared value is the best this engine allows.
          }
        }
        fire(el, 'change');
        restored++;
      } else {
        // An old file cannot be put back into the input.
        skipped.push(b.label);
      }
      continue;
    }

    if (el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) {
      if (el.checked !== b.checked) el.click();
      if (el.checked === b.checked) restored++;
      else skipped.push(b.label);
      continue;
    }

    if (el instanceof HTMLSelectElement) {
      // An option the page replaced since the fill can't be restored; say so instead of counting it.
      if (!Array.from(el.options).some((option) => option.value === b.value)) {
        skipped.push(b.label);
        continue;
      }
      el.value = b.value!;
      fire(el, 'input');
      fire(el, 'change');
      restored++;
      continue;
    }

    setNativeValue(el, b.value!);
    restored++;
  }

  // Custom pickers are re-driven by the site, not writable here. Report only those the fill changed
  // and that still hold its choice, so the toast never claims a field came back when it didn't.
  const afterCustom = new Map(after.custom.map((field) => [field.key, field]));
  for (const b of before.custom) {
    const a = afterCustom.get(b.key);
    if (!a || a.value === b.value) continue;
    if (a.read() === a.value) skipped.push(b.label);
  }

  return { restored, skipped };
}

const FILLED_STYLE = '2px solid #2F9461';
const ATTENTION_STYLE = '2px solid #D99A1E';

function mark(t: Target, outline: string) {
  const el = t.el;
  // A radio group has no single box to outline, so outline its group instead.
  const group = t.kind === 'radio' || t.kind === 'checkgroup';
  const box = (group && (el.closest('fieldset, [role="radiogroup"], [role="group"]') as HTMLElement | null)) || el;
  box.style.setProperty('outline', outline, 'important');
  box.style.setProperty('outline-offset', '2px', 'important');
  box.addEventListener('input', clearMark);
  box.addEventListener('change', clearMark);
}

function clearMark(event: Event) {
  const box = event.currentTarget;
  if (!(box instanceof HTMLElement)) return;
  box.style.removeProperty('outline');
  box.style.removeProperty('outline-offset');
  box.removeEventListener('input', clearMark);
  box.removeEventListener('change', clearMark);
}

export const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The lists a combobox points at, or the whole document when it names none. */
export function optionLists(el: HTMLElement): ParentNode[] {
  const doc = el.ownerDocument;
  const ids = `${el.getAttribute('aria-controls') ?? ''} ${el.getAttribute('aria-owns') ?? ''}`.trim();
  const lists = ids
    .split(/\s+/)
    .map((i) => (i ? doc.getElementById(i) : null))
    .filter((n): n is HTMLElement => !!n);
  return lists.length ? lists : [doc];
}

/**
 * Options of the popup this combobox opened. Pages keep other option lists around (a
 * phone field's hidden country picker, for one), so prefer the listbox the combobox
 * points at and otherwise take only options that are on screen.
 */
function openOptions(el: HTMLElement, visible: (el: Element) => boolean): HTMLElement[] {
  return optionLists(el)
    .flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>('[role="option"]')))
    .filter((o) => !o.closest('[data-jobfill-ui], [aria-disabled="true"]') && visible(o));
}

async function waitForOptions(el: HTMLElement, visible: (el: Element) => boolean, timeoutMs: number): Promise<HTMLElement[]> {
  const deadline = Date.now() + timeoutMs;
  do {
    const options = openOptions(el, visible);
    if (options.length) return options;
    await wait(80);
  } while (Date.now() < deadline);
  return [];
}

async function fillCombobox(t: Target, r: Resolved, timeoutMs: number, visible: (el: Element) => boolean): Promise<boolean> {
  const el = t.el;
  el.focus();
  clickChoice(el);
  if (el instanceof HTMLInputElement) {
    // Typing filters long lists (countries, schools) down to a handful of options.
    setTypedValue(el, r.value);
  }
  let options = await waitForOptions(el, visible, timeoutMs);
  if (!options.length) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    options = await waitForOptions(el, visible, timeoutMs / 2);
  }
  const index = chooseOption(options.map((o) => o.textContent ?? ''), r.value, r.matcher);
  if (index < 0) {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    if (el instanceof HTMLInputElement) setTypedValue(el, '');
    return false;
  }
  const option = options[index]!;
  option.scrollIntoView?.({ block: 'nearest' });
  clickChoice(option);
  await wait(60);
  return true;
}

export function clickChoice(el: HTMLElement) {
  fire(el, 'mousedown');
  fire(el, 'mouseup');
  fire(el, 'click');
}

export function setTypedValue(el: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(el, value);
  fire(el, 'input');
}

function dataUrlToFile(dataUrl: string, name: string, type: string): File {
  const [, b64] = dataUrl.split(',');
  const bytes = Uint8Array.from(atob(b64 ?? ''), (c) => c.charCodeAt(0));
  return new File([bytes], name, { type });
}

/** An upload field's document match, and whether the field itself named the document. */
export interface UploadGuess {
  document: 'resume' | 'coverLetter';
  /** The label or hints named this document, rather than the single-file fallback */
  explicit: boolean;
}

/**
 * Which saved document an upload field wants. A page with exactly one file input and no
 * document wording is a guess, so callers must ask before attaching.
 */
export function uploadFor(t: Target, all: Target[]): UploadGuess | null {
  const text = norm(`${t.question} ${t.hints}`);
  const resume = /resume|\bcv\b|lebenslauf|curriculum/.test(text);
  if (/cover|anschreiben|motivationsschreiben|motivation letter|begleitschreiben/.test(text) && !resume) {
    return { document: 'coverLetter', explicit: true };
  }
  if (resume) return { document: 'resume', explicit: true };
  if (/letter|transcript|zeugnis|certificate|zertifikat|photo|picture|avatar|foto|\bbild\b|portfolio|sonstige|weitere|other|additional|anlage/.test(text)) {
    return null;
  }
  return all.filter((x) => x.kind === 'file').length === 1 ? { document: 'resume', explicit: false } : null;
}

/** Which saved document an upload field wants, if any. */
export function documentFor(t: Target, all: Target[]): 'resume' | 'coverLetter' | null {
  return uploadFor(t, all)?.document ?? null;
}

function fillSync(t: Target, r: Resolved, overwrite: boolean, flow: Flow | null, country: string): boolean {
  const el = t.el;
  switch (t.kind) {
    case 'text': {
      const input = el as HTMLInputElement;
      if (input.type === 'number' && !/^-?\d+(\.\d+)?$/.test(r.value)) {
        const digits = r.value.match(/\d+/)?.[0];
        if (!digits) return false;
        setNativeValue(input, digits);
        return true;
      }
      if (input.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(r.value)) return false;
      if (flow || !isTypeable(input)) setNativeValue(input, r.value);
      else typeText(input, r.value);
      return !flow || !!input.value.trim();
    }
    case 'dateParts':
      return flow?.fillDate(t, r, overwrite) ?? false;
    case 'select': {
      const select = el as HTMLSelectElement;
      const options = Array.from(select.options);
      const labels = options.map((o) => flow && o.disabled ? '' : o.text);
      const index = flow ? flow.option(t, r, country, labels) : chooseOption(labels, r.value, r.matcher);
      if (index < 0) return false;
      select.value = options[index]!.value;
      fire(select, 'input');
      fire(select, 'change');
      return true;
    }
    case 'radio':
    case 'checkgroup': {
      const index = chooseOption(t.group.map(optionText), r.value, r.matcher);
      if (index < 0) return false;
      const choice = t.group[index]!;
      if (!choice.checked) choice.click();
      return true;
    }
    default:
      return false;
  }
}

function labelOf(t: Target): string {
  return cleanLabel(t.question) || (t.kind === 'file' ? 'File upload' : 'Unlabelled field');
}

/** Plain-language reason a field was left empty, never an error code. */
function failReason(t: Target): string {
  if (t.kind === 'file') return 'The browser wouldn’t attach the file.';
  if (t.kind === 'select' || t.kind === 'combobox' || t.kind === 'prompt') return 'No matching option on the page.';
  if (t.kind === 'radio' || t.kind === 'checkgroup') return 'No matching choice on the page.';
  if (t.kind === 'dateParts') return 'The page’s date fields didn’t take the date.';
  return 'The page didn’t accept the value.';
}

/**
 * Fill every field we have an answer for. Never submits. Fields already holding a
 * value are left alone unless `data.overwrite` is set, so a second run is harmless.
 * The report lists labels and sources for the panel's transient "Last fill" summary;
 * it never carries the values themselves.
 */
export async function fillPage(doc: Document, data: FillData, opts: EngineOptions = {}): Promise<FillReport> {
  let page = analyse(doc, opts);
  const flow = flowFor(doc);
  const visible = opts.isVisible ?? defaultIsVisible;
  const active = (t: Target) => !flow || flow.usable(t.el, visible);
  // Location fields search a places API as you type, so give options time to arrive.
  const timeoutMs = opts.optionTimeoutMs ?? 2500;
  let filled = 0;
  const done = new Set<HTMLElement>();
  const failed = new Set<HTMLElement>();
  const comboboxes: [Target, Resolved][] = [];
  const results: { target: Target; field: FillFieldResult }[] = [];
  const noted = new Set<HTMLElement>();

  function note(t: Target, outcome: FillOutcome, source: FillSource, reason?: string) {
    if (!active(t) || noted.has(t.el)) return;
    noted.add(t.el);
    results.push({ target: t, field: { label: labelOf(t), source, outcome, ...(reason ? { reason } : {}) } });
  }

  /** The value's origin, for fields a flow filled without going through resolve(). */
  function sourceOf(t: Target, r?: Resolved): FillSource {
    if (r?.source) return r.source;
    const key = page.keyOf.get(t) ?? profileKeyFor(t);
    if (key) return { kind: 'profile', key };
    const answer = answerFor(t, data.answers);
    return answer?.learnedFrom ? { kind: 'answer', learnedFrom: answer.learnedFrom } : { kind: 'answer' };
  }

  function record(t: Target, ok: boolean, source?: FillSource) {
    if (!active(t)) return;
    if (!ok) {
      failed.add(t.el);
      note(t, 'failed', source ?? sourceOf(t), failReason(t));
      return;
    }
    filled++;
    done.add(t.el);
    note(t, 'filled', source ?? sourceOf(t));
    mark(t, FILLED_STYLE);
  }

  const savedCountry = profileValue(data.profile, 'country');
  const fillNative = (t: Target, r: Resolved) => fillSync(t, r, data.overwrite, flow, savedCountry);
  function fillChoice(t: Target, r: Resolved) {
    if (t.kind === 'select') return fillNative(t, r);
    return flow
      ? flow.choose(t, r, savedCountry, timeoutMs, visible)
      : fillCombobox(t, r, timeoutMs, visible);
  }

  const prep = flow && await flow.prepare(page, { analyse: () => analyse(doc, opts), record, choose: fillChoice }, data);
  if (prep) page = prep.page;

  const { targets, keyOf, german } = page;
  for (const t of targets) {
    if (!active(t) || prep?.skip(t)) continue;

    if (t.kind === 'file') {
      const guess = uploadFor(t, targets);
      if (!guess) continue;
      const file = guess.document === 'resume' ? data.resume : data.coverLetter;
      const source: FillSource = { kind: guess.document };
      // Nothing saved for this kind of document: the panel lists it as missing.
      if (!file) continue;
      if (currentValue(t) && !data.overwrite) {
        done.add(t.el);
        note(t, 'leftAlone', source, 'A file is already attached.');
        continue;
      }
      // A label that names the document fills directly; the single-file fallback asks first.
      if (!guess.explicit) {
        const attach = opts.confirmUpload ? await opts.confirmUpload({
          label: labelOf(t),
          document: guess.document,
          fileName: file.name,
          el: t.el as HTMLInputElement,
        }) : false;
        if (!attach) {
          note(t, 'awaitingConfirmation', source, 'Needs your confirmation before Jobfill attaches this file.');
          continue;
        }
      }
      try {
        const dt = new DataTransfer();
        dt.items.add(dataUrlToFile(file.dataUrl, file.name, file.type));
        (t.el as HTMLInputElement).files = dt.files;
        fire(t.el, 'input');
        fire(t.el, 'change');
        record(t, true, source);
      } catch {
        // DataTransfer is missing in some older engines; leave the upload to the user.
        record(t, false, source);
      }
      continue;
    }

    const r = resolve(t, data, keyOf.get(t) ?? null, german);
    if (!r) continue;
    const source = r.source ?? sourceOf(t, r);
    if (!data.overwrite && currentValue(t)) {
      done.add(t.el);
      note(t, 'leftAlone', source, 'Already filled on the page.');
      continue;
    }
    if (t.kind === 'combobox' || t.kind === 'prompt') {
      comboboxes.push([t, r]);
      continue;
    }
    if (prep && !prep.adjust(t, r)) {
      note(t, 'failed', source, failReason(t));
      continue;
    }
    record(t, fillNative(t, r), source);
  }

  // Custom dropdowns open one shared popup, so they have to go one at a time.
  for (const [t, r] of comboboxes) {
    if (active(t)) record(t, await fillChoice(t, r), r.source);
  }

  let needsYou = 0;
  for (const t of targets) {
    if (!active(t) || done.has(t.el) || t.kind === 'file' || !t.required || (!failed.has(t.el) && currentValue(t))) continue;
    needsYou++;
    mark(t, ATTENTION_STYLE);
  }
  results.sort((a, b) => byPagePosition(a.target, b.target));
  return { filled, needsYou, fields: results.map((r) => r.field) };
}

export type RowStatus = 'missing' | 'unknown' | 'ready' | 'confirm' | 'onPage';

/** One form field as the side panel shows it: what it is, and whether Jobfill can answer it. */
export interface FieldRow {
  target: Target;
  question: string;
  /** Profile key the field maps to, or null for questions the profile doesn't cover */
  key: string | null;
  /** Saved answer used for a question the profile doesn't cover */
  answer?: SavedAnswer;
  /** Upload fields: which saved document belongs there */
  document?: 'resume' | 'coverLetter' | null;
  /** What Jobfill would put in (raw profile value, answer text, or file name) */
  value: string;
  /** What the page field holds right now */
  pageValue: string;
  status: RowStatus;
  /** Options a dropdown or radio group on the page offers */
  choices: string[];
}

function choicesOf(t: Target): string[] {
  if (t.kind === 'select') {
    return Array.from((t.el as HTMLSelectElement).options)
      .map((o) => o.text.trim())
      .filter((text) => !isPlaceholderOption(text));
  }
  if (t.kind === 'radio' || t.kind === 'checkgroup') return t.group.map(optionText);
  return [];
}

/** Country-code pickers that sit beside phone fields. */
const DIAL_CODE = /vorwahl|country code|dial code|calling code|laendercode/;

const byPagePosition =(a: Target, b: Target) =>
  a.el === b.el ? 0 : a.el.compareDocumentPosition(b.el) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;

/** Every field on the page, in page order, with what Jobfill knows about it. */
export function describePage(doc: Document, data: FillData, opts: EngineOptions = {}): FieldRow[] {
  const { targets, keyOf } = analyse(doc, opts);
  const rows: FieldRow[] = [];
  for (const t of [...targets].sort(byPagePosition)) {
    const key = keyOf.get(t) ?? null;
    const question = cleanLabel(t.question);
    const pageValue = currentValue(t);
    if (t.kind === 'file') {
      const guess = uploadFor(t, targets);
      const file = guess ? (guess.document === 'resume' ? data.resume : data.coverLetter) : undefined;
      const status: RowStatus = pageValue
        ? 'onPage'
        : !guess
          ? 'unknown'
          : !file
            ? 'missing'
            : guess.explicit
              ? 'ready'
              : 'confirm';
      rows.push({ target: t, question: question || 'File upload', key: null, document: guess?.document ?? null, value: file?.name ?? '', pageValue, status, choices: [] });
      continue;
    }
    // Unlabelled widgets (a phone field's country-code picker) are noise in a list of questions.
    if (!key && (norm(question).length < 3 || DIAL_CODE.test(norm(question)))) continue;
    if (site?.hidesRow(t.el)) continue;
    const answer = key ? undefined : answerFor(t, data.answers);
    const value = key ? profileValue(data.profile, key) : (answer?.answer ?? '');
    const status: RowStatus = pageValue ? 'onPage' : value ? 'ready' : key ? 'missing' : 'unknown';
    rows.push({ target: t, question, key, answer, value, pageValue, status, choices: choicesOf(t) });
  }
  return rows;
}

/** Fields that look like a job application rather than a login or search box. */
export function looksLikeApplication(doc: Document, opts: EngineOptions = {}): boolean {
  const { targets, keyOf } = analyse(doc, opts);
  const flow = flowFor(doc);
  if (flow) return flow.looksLikeApplication(targets);
  if (targets.length < 3) return false;
  const keys = new Set(keyOf.values());
  const hasFile = targets.some((t) => t.kind === 'file');
  return (keys.has('email') || keys.has('firstName') || keys.has('fullName')) && (hasFile || targets.length >= 5);
}

/**
 * Questions the applicant answered that the profile doesn't cover, so they can be
 * offered next time. Called when the application is submitted.
 */
export function captureAnswers(doc: Document, opts: EngineOptions = {}): { question: string; answer: string }[] {
  const out: { question: string; answer: string }[] = [];
  const seen = new Set<string>();
  const { targets, keyOf } = analyse(doc, opts);
  for (const t of targets) {
    if (t.kind === 'file' || t.kind === 'consent' || keyOf.get(t)) continue;
    const question = cleanLabel(t.question);
    const answer = currentValue(t);
    const key = norm(question);
    if (key.length < 4 || !answer || answer.length > 5000 || seen.has(key)) continue;
    if (SENSITIVE.test(key) || SENSITIVE.test(t.hints)) continue;
    seen.add(key);
    out.push({ question, answer });
  }
  return out;
}

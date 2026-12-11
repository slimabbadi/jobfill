import { profileValue } from './fields';
import {
  clickChoice, currentValue, focusEvents, optionLists, optionText, resolve, setNativeValue, setTypedValue, wait,
} from './fill';
import type { Flow, FlowPrep, FlowRun, Page, Resolved, Target } from './fill';
import type { FillData, SavedAnswer } from './types';
import { chooseOption, norm } from './text';
import {
  chooseWorkdayCountry, WORKDAY_DATE_MONTH, WORKDAY_FIELD, WORKDAY_PROMPT, WORKDAY_SELECTION,
  workdayApplication, workdayDateParts, workdayDateValue, workdayDial, workdayKey, workdayOptionDial, workdayPhone, workdaySource,
} from './workday';

type Visible = (el: Element) => boolean;

const HIDDEN = '[hidden], [inert], [aria-hidden="true"]';
const SOURCE_QUESTION = /^how did you (hear|learn) about\b|^wie (haben sie .*erfahren|sind sie .*aufmerksam geworden)/;

function usable(el: HTMLElement, visible: Visible): boolean {
  const field = el.closest<HTMLElement>(WORKDAY_FIELD);
  if (!el.isConnected || el.matches(':disabled, [aria-disabled="true"]') || el.closest(HIDDEN)) return false;
  if (el.matches('select, input[type="file"], input[type="checkbox"], input[type="radio"]')) {
    const box = field ?? el.parentElement;
    return visible(el) || (box !== null && visible(box));
  }
  return visible(el);
}

/** Options of the popup this control opened, not the ones already open or chosen. */
function popupOptions(el: HTMLElement, visible: Visible, before: Set<HTMLElement>): HTMLElement[] {
  const lists = optionLists(el);
  const scoped = lists[0] !== el.ownerDocument;
  const excluded = `${WORKDAY_SELECTION}, ${HIDDEN}, [data-jobfill-ui], [aria-disabled="true"]`;
  return lists
    .flatMap((root) => Array.from(root.querySelectorAll<HTMLElement>('[role="option"], [data-automation-id="promptOption"]:not([role="option"] *)')))
    .filter((o) => (scoped || !before.has(o)) && !o.closest(excluded) && visible(o));
}

function option(t: Target, r: Resolved, country: string, labels: string[]): number {
  if (workdayDial(t.el)) {
    const indices = labels.flatMap((label, index) => workdayOptionDial(label) === r.value ? [index] : []);
    const names = indices.map((index) => (labels[index] ?? '').replace(/\(?\s*\+\d+\s*\)?/g, '').trim());
    const match = country ? chooseWorkdayCountry(names, country) : -1;
    return (indices[match] ?? indices[0]) ?? -1;
  }
  return r.key === 'country' ? chooseWorkdayCountry(labels, r.value) : chooseOption(labels, r.value, r.matcher);
}

async function choose(t: Target, r: Resolved, country: string, timeoutMs: number, visible: Visible): Promise<boolean> {
  const { el } = t;
  const prompt = t.kind === 'prompt' && el instanceof HTMLInputElement ? el : null;
  const active = () => usable(el, visible);
  const labelOf = (o: HTMLElement) => o.textContent?.trim() || o.getAttribute('aria-label') || '';
  const alreadyOpen = el.getAttribute('aria-expanded') === 'true';
  const before = new Set(popupOptions(el, visible, new Set()));
  const pick = (labels: string[]) => option(t, r, country, labels);
  const key = (name: string) => el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));
  const valueBefore = prompt?.value ?? '';
  focusEvents(el, 'focus');
  if (!alreadyOpen) {
    const icon = prompt?.closest(WORKDAY_PROMPT)?.querySelector<HTMLElement>('[data-automation-id="promptIcon"]');
    clickChoice(icon ?? el);
  }
  if (prompt && active()) {
    setTypedValue(prompt, workdayDial(el) ? `+${r.value}` : r.value);
    key('Enter');
  }

  try {
    const deadline = Date.now() + timeoutMs;
    while (active()) {
      const choices = popupOptions(el, visible, before);
      const chosen = choices[pick(choices.map(labelOf))];
      if (chosen) {
        chosen.scrollIntoView?.({ block: 'nearest' });
        clickChoice(chosen);
        await wait(60);
        return active() && pick([currentValue(t)]) === 0;
      }
      if (choices.length && !prompt) break;
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await wait(Math.min(80, remaining));
    }
    return false;
  } finally {
    if (active()) {
      key('Escape');
      if (el.getAttribute('aria-expanded') === 'true' && el instanceof HTMLButtonElement) clickChoice(el);
      if (prompt && prompt.value !== valueBefore) setTypedValue(prompt, valueBefore);
      focusEvents(el, 'blur');
    }
  }
}

function fillDate(t: Target, r: Resolved, overwrite: boolean): boolean {
  const parts = workdayDateParts(t.el);
  const date = workdayDateValue(r.value);
  if (!parts || !date || (parts.day && !date.day && !parts.day.value)) return false;
  const fields = ['month', 'year', 'day'] as const;
  if (!overwrite && fields.some((part) => parts[part]?.value && date[part] && Number(parts[part]?.value) !== Number(date[part]))) {
    return false;
  }
  for (const part of fields) {
    const input = parts[part];
    const value = date[part];
    if (input && value && (overwrite || !input.value)) setNativeValue(input, value);
  }
  return !!currentValue(t);
}

function value(t: Target): string {
  const el = t.el;
  switch (t.kind) {
    case 'prompt':
      return Array.from(el.closest(WORKDAY_PROMPT)?.querySelectorAll(WORKDAY_SELECTION) ?? [], (item) => item.textContent?.trim() ?? '')
        .filter(Boolean)
        .join(', ');
    case 'dateParts': {
      const parts = workdayDateParts(el);
      if (!parts?.month.value || !parts.year.value || (parts.day && !parts.day.value)) return '';
      return [parts.day?.value, parts.month.value, parts.year.value].filter(Boolean).join(parts.day ? '.' : '/');
    }
    case 'consent':
      return el instanceof HTMLInputElement && el.checked ? optionText(el) || '✓' : '';
    default:
      return '';
  }
}

/** Workday can rebuild the address controls when the country changes, so set the country and phone code first. */
async function prepare(start: Page, run: FlowRun, data: FillData): Promise<FlowPrep> {
  let page = start;
  const choice = (t: Target) => t.kind === 'combobox' || t.kind === 'select' || t.kind === 'prompt';
  const countryChoice = (t: Target) => choice(t) && page.keyOf.get(t) === 'country';
  const dialChoice = (t: Target) => choice(t) && workdayDial(t.el);

  const country = page.targets.find(countryChoice);
  if (country && (data.overwrite || !currentValue(country))) {
    const r = resolve(country, data, 'country', page.german);
    if (r) {
      run.record(country, await run.choose(country, r));
      page = run.analyse();
    }
  }
  const dial = page.targets.find(dialChoice);
  const phone = page.targets.find((t) => t.kind === 'text' && page.keyOf.get(t) === 'phone');
  const { dial: code, number } = workdayPhone(profileValue(data.profile, 'phone'));
  if (dial && phone && code && number && (data.overwrite || !currentValue(phone)) &&
      workdayOptionDial(currentValue(dial)) !== code) {
    run.record(dial, await run.choose(dial, { value: code }));
    page = run.analyse();
  }

  const phoneDial = page.targets.find(dialChoice);
  return {
    page,
    skip: (t) => countryChoice(t) || dialChoice(t),
    adjust(t, r) {
      if (!phoneDial || t.kind !== 'text' || r.key !== 'phone') return true;
      const { dial: code, number } = workdayPhone(r.value);
      if (!number || (code && workdayOptionDial(currentValue(phoneDial)) !== code)) return false;
      r.value = number;
      return true;
    },
  };
}

export const workdayFlow: Flow = {
  root: workdayApplication,
  blocked: (root, visible) =>
    Array.from(root.querySelectorAll<HTMLElement>('input[type="password"]')).some((el) => usable(el, visible)),
  usable,
  skip: (el, visible) => !usable(el, visible) || !!el.closest('[role="listbox"]'),
  field: (el) => el.closest<HTMLElement>(WORKDAY_FIELD),
  required: (el) =>
    /\b(required|erforderlich)$/i.test(el.getAttribute('aria-label') ?? '') ||
    /\*\s*$/.test(el.closest(WORKDAY_FIELD)?.querySelector('label, legend')?.textContent ?? ''),
  control(el, field, { base, isRequired, questionFor, textOf, visible }) {
    if (el instanceof HTMLButtonElement) return el.type === 'button' ? undefined : 'skip';
    if (!(el instanceof HTMLInputElement)) return undefined;
    if (field && el.matches(WORKDAY_DATE_MONTH)) {
      const parts = workdayDateParts(field);
      if (!parts || ![parts.month, parts.year, parts.day].every((part) => !part || (
        !part.disabled && !part.readOnly && usable(part, visible)
      ))) return 'skip';
      const question = textOf(field.querySelector('label, legend')) || questionFor(el);
      return base(field, 'dateParts', question, isRequired(el, question));
    }
    if (field && /dateSection(?:Year|Day)/.test(`${el.id} ${el.dataset.automationId ?? ''}`)) return 'skip';
    if (!el.readOnly && el.closest(WORKDAY_PROMPT)) return base(el, 'prompt', questionFor(el));
    return undefined;
  },
  key: (el) => {
    if (!el.closest('[data-automation-id="applyFlowPage" i]')) return undefined;
    return workdayDial(el) ? 'phone' : workdayKey(el);
  },
  answer: (el, answers: SavedAnswer[]) =>
    workdaySource(el) ? answers.find((a) => SOURCE_QUESTION.test(norm(a.question))) : undefined,
  value,
  option,
  fillDate,
  choose,
  prepare,
  hidesRow: workdayDial,
  looksLikeApplication: (targets) => targets.some((t) => t.el.closest(WORKDAY_FIELD) || workdayKey(t.el)),
};

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPanel } from '../src/content/panel';
import { clearLastFill, getLastFill, openLastFill, setLastFill } from '../src/content/last-fill';
import { clearReveal, revealField } from '../src/content/reveal-field';
import { editAnswer, updateProfile } from '../src/lib/store';
import type { FieldRow, Target } from '../src/lib/fill';
import { describePage } from '../src/lib/fill';
import type { FillData, FillReport } from '../src/lib/types';

vi.mock('@/lib/store', () => ({
  getAll: async () => ({ profile: {}, answers: [] }),
  editAnswer: vi.fn(),
  id: () => 'test-id',
  saveCoverLetter: vi.fn(),
  saveResume: vi.fn(),
  updateProfile: vi.fn(),
}));

const opts = { isVisible: () => true };

function load(name: string) {
  document.documentElement.lang = 'de';
  document.body.innerHTML = readFileSync(join(__dirname, 'fixtures', name), 'utf8');
}

const data: FillData = {
  profile: { firstName: 'Lena', lastName: 'Schröder', email: 'lena@example.de', linkedin: 'https://linkedin.com/in/lena' },
  answers: [],
  resume: { name: 'cv.pdf', type: 'application/pdf', size: 1, dataUrl: 'data:application/pdf;base64,' },
  overwrite: false,
};

describe('describePage', () => {
  it('sorts the DEMV form into ready, missing, unknown and already filled', () => {
    load('recruitee-demv.html');
    const rows = describePage(document, data, opts);
    const byQuestion = Object.fromEntries(rows.map((r) => [r.question, r.status]));
    expect(byQuestion).toMatchObject({
      'Vor- und Nachname': 'ready',
      'E-Mail-Adresse': 'ready',
      Telefonnummer: 'missing',
      Lebenslauf: 'ready',
      Gehaltsvorstellung: 'missing',
      Xing: 'missing',
      LinkedIn: 'ready',
      'Möchtest Du noch etwas los werden?': 'unknown',
    });
    // Rows follow the page's order, so the panel reads like the form.
    expect(rows.map((r) => r.question).slice(0, 3)).toEqual(['Vor- und Nachname', 'E-Mail-Adresse', 'Telefonnummer']);
  });

  it('marks fields the page already filled, and lists a dropdown’s choices', () => {
    load('german-form.html');
    (document.querySelector('#plz') as HTMLInputElement).value = '20095';
    const rows = describePage(document, data, opts);
    expect(rows.find((r) => r.question === 'PLZ')).toMatchObject({ status: 'onPage', pageValue: '20095', key: 'postalCode' });
    expect(rows.find((r) => r.question.startsWith('Wie sind Sie'))).toMatchObject({
      status: 'unknown',
      choices: ['LinkedIn', 'StepStone', 'XING', 'Sonstiges'],
    });
    expect(rows.find((r) => r.question === 'Anschreiben')).toMatchObject({ document: 'coverLetter', status: 'missing' });
    expect(rows.find((r) => r.question === 'Zeugnisse')).toMatchObject({ document: null, status: 'unknown' });
  });

  it('uses a saved answer for questions the profile does not cover', () => {
    load('german-form.html');
    const answers = [{ id: 'a', question: 'Wie sind Sie auf uns aufmerksam geworden?', answer: 'XING', updatedAt: 0 }];
    const row = describePage(document, { ...data, answers }, opts).find((r) => r.question.startsWith('Wie sind Sie'));
    expect(row).toMatchObject({ status: 'ready', value: 'XING' });
    expect(row?.answer?.id).toBe('a');
  });
});

const panels: ReturnType<typeof createPanel>[] = [];

afterEach(() => {
  for (const panel of panels.splice(0)) panel.destroy();
  clearLastFill();
  clearReveal();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, 'clipboard');
  Reflect.deleteProperty(document, 'execCommand');
  document.body.innerHTML = '';});

function targetOf(el: HTMLElement, kind: Target['kind'] = 'text'): Target {
  return { kind, el, group: [], question: el.getAttribute('aria-label') ?? 'Field', hints: '', autocomplete: '', inputType: '', required: false };
}

function emailRow(): { input: HTMLInputElement; row: FieldRow } {
  const input = document.createElement('input');
  input.type = 'email';
  input.setAttribute('aria-label', 'Email address');
  document.body.append(input);
  const row: FieldRow = {
    target: { ...targetOf(input), question: 'Email address', autocomplete: 'email', inputType: 'email', required: true },
    question: 'Email address',
    key: 'email',
    value: ' lena@example.de ',
    pageValue: '',
    status: 'ready',
    choices: [],
  };
  return { input, row };
}

function genderRow(): { select: HTMLSelectElement; row: FieldRow } {
  const select = document.createElement('select');
  select.setAttribute('aria-label', 'Gender');
  document.body.append(select);
  const row: FieldRow = {
    target: targetOf(select, 'select'),
    question: 'Gender',
    key: 'gender',
    value: 'female',
    pageValue: '',
    status: 'ready',
    choices: [],
  };
  return { select, row };
}

function birthDateRow(): { input: HTMLInputElement; row: FieldRow } {
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'TT.MM.JJJJ';
  input.setAttribute('aria-label', 'Date of birth');
  document.body.append(input);
  const row: FieldRow = {
    target: { ...targetOf(input), question: 'Date of birth', inputType: 'text' },
    question: 'Date of birth',
    key: 'birthDate',
    value: '1990-05-01',
    pageValue: '',
    status: 'ready',
    choices: [],
  };
  return { input, row };
}

/** Exactly the upload Jobfill will not attach without asking. */
function confirmUploadRow(): FieldRow {
  const input = document.createElement('input');
  input.type = 'file';
  input.setAttribute('aria-label', 'File upload');
  document.body.append(input);
  return {
    target: { ...targetOf(input, 'file'), question: 'File upload' },
    question: 'File upload',
    key: null,
    document: 'resume',
    value: 'cv.pdf',
    pageValue: '',
    status: 'confirm',
    choices: [],
  };
}

function hiddenPhoneRow(): { input: HTMLInputElement; row: FieldRow } {
  const box = document.createElement('div');
  box.hidden = true;
  const input = document.createElement('input');
  input.setAttribute('aria-label', 'Phone');
  box.append(input);
  document.body.append(box);
  const row: FieldRow = {
    target: targetOf(input),
    question: 'Phone',
    key: 'phone',
    value: '',
    pageValue: '',
    status: 'missing',
    choices: [],
  };
  return { input, row };
}

function stubClipboard(writeText?: (text: string) => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: writeText ? { writeText } : undefined });
}

/** Mount the real panel, capturing its closed shadow root the only way a test can. */
function openPanel(rows: FieldRow[], fill: () => Promise<FillReport> = async () => ({ filled: 0, needsYou: 0 })) {
  let shadow: ShadowRoot | null = null;
  const attach = Element.prototype.attachShadow;
  const spy = vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init: ShadowRootInit) {
    const root = attach.call(this, init);
    shadow = root;
    return root;
  });
  const panel = createPanel({ describe: () => rows, fill, openDashboard: () => {} });
  spy.mockRestore();
  panels.push(panel);
  panel.setVisible(true);
  if (!shadow) throw new Error('panel shadow root was not captured');
  const root: ShadowRoot = shadow;
  // No side tab: the popup or the fill toast opens the panel through its own message.
  expect(root.querySelector('.tab')).toBeNull();
  expect(root.querySelector<HTMLElement>('.panel')!.hidden).toBe(true);
  expect(panel.isOpen).toBe(false);
  // Nothing is painted on the page until the panel is opened.
  expect(document.querySelector('[data-jobfill-ui]')).toBeNull();
  panel.open();
  const host = document.querySelector<HTMLElement>('[data-jobfill-ui]');
  if (!host) throw new Error('panel host was not mounted');
  // A real closed shadow root: the page cannot read or query it.
  expect(host.shadowRoot).toBeNull();
  expect(root.querySelector<HTMLElement>('.panel')!.hidden).toBe(false);
  return { panel, host, root, fill };
}

async function rowsShown(root: ShadowRoot, count: number) {
  await vi.waitFor(() => expect(root.querySelectorAll('.row')).toHaveLength(count));
}

const statusText = (root: ShadowRoot) => root.querySelector('.status')?.textContent ?? '';

describe('panel copy', () => {
  it('copies the displayed value and announces the field', async () => {
    const write = vi.fn(() => Promise.resolve());
    stubClipboard(write);
    const { input, row } = emailRow();
    const { root } = openPanel([row]);
    await rowsShown(root, 1);

    roleButton(root, 'Copy Email address').click();

    await vi.waitFor(() => expect(write).toHaveBeenCalledWith('lena@example.de'));
    await vi.waitFor(() => expect(statusText(root)).toBe('Copied Email address'));
    // Copy only reads: the field itself is untouched.
    expect(input.value).toBe('');
  });

  it('copies an enum’s label, not its stored code', async () => {
    const write = vi.fn(() => Promise.resolve());
    stubClipboard(write);
    const { root } = openPanel([genderRow().row]);
    await rowsShown(root, 1);

    roleButton(root, 'Copy Gender').click();

    await vi.waitFor(() => expect(write).toHaveBeenCalledWith('Female'));
    await vi.waitFor(() => expect(statusText(root)).toBe('Copied Gender'));
  });

  it('copies a birth date in the format fill would type on the page', async () => {
    document.documentElement.lang = 'de';
    const write = vi.fn(() => Promise.resolve());
    stubClipboard(write);
    const { root } = openPanel([birthDateRow().row]);
    await rowsShown(root, 1);

    roleButton(root, 'Copy Date of birth').click();

    await vi.waitFor(() => expect(write).toHaveBeenCalledWith('01.05.1990'));
  });

  it('names the control after the field and leaves focus on it', async () => {
    stubClipboard(() => Promise.resolve());
    const { root } = openPanel([emailRow().row]);
    await rowsShown(root, 1);
    const copy = roleButton(root, 'Copy Email address');
    expect(copy.tagName).toBe('BUTTON');
    expect(copy.type).toBe('button');

    copy.focus();
    copy.click();

    await vi.waitFor(() => expect(statusText(root)).toBe('Copied Email address'));
    expect(root.activeElement).toBe(copy);
  });

  it('says the copy failed when the clipboard rejects, without throwing', async () => {
    stubClipboard(() => Promise.reject(new Error('Document is not focused')));
    (document as Document & { execCommand?: unknown }).execCommand = vi.fn(() => false);
    const { root } = openPanel([emailRow().row]);
    await rowsShown(root, 1);
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);

    roleButton(root, 'Copy Email address').click();

    await vi.waitFor(() => expect(statusText(root)).toBe("Couldn't copy Email address"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    process.off('unhandledRejection', unhandled);
    expect(unhandled).not.toHaveBeenCalled();
  });

  it('falls back to a selection copy when navigator.clipboard is missing, and gives focus back', async () => {
    stubClipboard();
    const exec = vi.fn(() => true);
    (document as Document & { execCommand?: unknown }).execCommand = exec;
    const { root } = openPanel([emailRow().row]);
    await rowsShown(root, 1);
    const copy = roleButton(root, 'Copy Email address');
    copy.focus();

    copy.click();

    await vi.waitFor(() => expect(statusText(root)).toBe('Copied Email address'));
    expect(exec).toHaveBeenCalledWith('copy');
    expect(root.activeElement).toBe(copy);
    expect(root.querySelector('textarea')).toBeNull();
  });

  it('keeps one message and one timer across rapid copies', async () => {
    stubClipboard(() => Promise.resolve());
    const { root } = openPanel([emailRow().row, genderRow().row]);
    await rowsShown(root, 2);
    vi.useFakeTimers();

    roleButton(root, 'Copy Email address').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(statusText(root)).toBe('Copied Email address');

    vi.advanceTimersByTime(1000);
    roleButton(root, 'Copy Gender').click();
    await vi.advanceTimersByTimeAsync(0);
    expect(root.querySelectorAll('.status')).toHaveLength(1);
    expect(statusText(root)).toBe('Copied Gender');

    // Past the first message's lifetime, but the second click restarted the one timer.
    vi.advanceTimersByTime(2000);
    expect(statusText(root)).toBe('Copied Gender');
    vi.advanceTimersByTime(600);
    expect(statusText(root)).toBe('');
  });

  it('offers no copy control on a row without a saved value', async () => {
    const { root } = openPanel([hiddenPhoneRow().row]);
    await rowsShown(root, 1);
    expect(root.querySelector('[aria-label^="Copy "]')).toBeNull();
  });

  it('copies an upload row as the file name, never the file', async () => {
    const write = vi.fn(() => Promise.resolve());
    stubClipboard(write);
    const input = document.createElement('input');
    input.type = 'file';
    document.body.append(input);
    const row: FieldRow = {
      target: targetOf(input, 'file'),
      question: 'Resume/CV',
      key: null,
      document: 'resume',
      value: 'cv.pdf',
      pageValue: '',
      status: 'ready',
      choices: [],
    };
    const { root } = openPanel([row]);
    await rowsShown(root, 1);

    roleButton(root, 'Copy Resume/CV').click();

    await vi.waitFor(() => expect(write).toHaveBeenCalledWith('cv.pdf'));
  });
});

function roleButton(root: ShadowRoot, label: string): HTMLButtonElement {
  const button = root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!button) throw new Error(`no button named ${label}`);
  return button;
}

describe('panel reveal', () => {
  it('moves focus to the field and a panel re-render leaves it there', async () => {
    const { input, row } = emailRow();
    row.status = 'missing';
    row.value = '';
    input.scrollIntoView = vi.fn();
    const { panel, root } = openPanel([row]);
    await rowsShown(root, 1);

    const go = root.querySelector<HTMLButtonElement>('button.link');
    expect(go?.textContent).toBe('Go to field');
    go!.click();

    expect(document.activeElement).toBe(input);
    expect(input.scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'center' }));

    panel.refresh();
    await rowsShown(root, 1);
    expect(document.activeElement).toBe(input);
  });

  it('says the field could not be reached instead of scrolling nowhere', async () => {
    const { input, row } = hiddenPhoneRow();
    input.scrollIntoView = vi.fn();
    const { root } = openPanel([row]);
    await rowsShown(root, 1);

    root.querySelector<HTMLButtonElement>('button.link')!.click();

    expect(statusText(root)).toBe("Couldn't reach this field on the page");
    expect(input.scrollIntoView).not.toHaveBeenCalled();
  });

  it('still closes on Escape from inside the panel', async () => {
    const { root } = openPanel([emailRow().row]);
    await rowsShown(root, 1);
    const panel = root.querySelector<HTMLElement>('.panel')!;

    panel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

    expect(panel.hidden).toBe(true);
  });

  it('returns focus to the page and drops the last fill when closed', async () => {
    const pageInput = document.createElement('input');
    document.body.append(pageInput);
    pageInput.focus();
    const { root } = openPanel([emailRow().row]);
    await rowsShown(root, 1);
    setLastFill({ filled: 1, needsYou: 0, fields: [{ label: 'Email address', outcome: 'filled', source: { kind: 'profile', key: 'email' } }] });
    await vi.waitFor(() => expect(root.querySelector('.last-fill')).not.toBeNull());

    roleButton(root, 'Close panel').click();

    expect(root.querySelector<HTMLElement>('.panel')!.hidden).toBe(true);
    expect(document.activeElement).toBe(pageInput);
    expect(getLastFill()).toBeNull();
  });

  it('puts an open panel back when a page re-render drops it', async () => {
    const { panel, host, root } = openPanel([emailRow().row]);
    await rowsShown(root, 1);
    host.remove();
    expect(document.querySelector('[data-jobfill-ui]')).toBeNull();

    panel.setVisible(true);

    expect(document.querySelector('[data-jobfill-ui]')).toBe(host);
    expect(root.querySelector<HTMLElement>('.panel')!.hidden).toBe(false);
  });
});

describe('panel upload confirmation', () => {
  it('shows an ambiguous upload as needing confirmation and keeps fill enabled', async () => {
    const fill = vi.fn(async () => ({ filled: 1, needsYou: 0 }));
    const { root } = openPanel([confirmUploadRow()], fill);
    await rowsShown(root, 1);

    expect(root.textContent).toContain('Needs your confirmation');
    expect(root.textContent).toContain('Jobfill asks before attaching this file.');
    const button = root.querySelector<HTMLButtonElement>('.btn.primary')!;
    expect(button.disabled).toBe(false);

    button.click();

    await vi.waitFor(() => expect(fill).toHaveBeenCalledOnce());
  });

  it('keeps fill disabled when there is nothing to fill', async () => {
    const { row } = emailRow();
    row.status = 'onPage';
    const { root } = openPanel([row]);
    await rowsShown(root, 1);

    expect(root.querySelector<HTMLButtonElement>('.btn.primary')!.disabled).toBe(true);
  });
});

describe('panel last fill', () => {
  const report = (): FillReport => ({
    filled: 2,
    needsYou: 1,
    fields: [
      { label: 'Email address', outcome: 'filled', source: { kind: 'profile', key: 'email' } },
      { label: 'How did you hear about us?', outcome: 'filled', source: { kind: 'answer', learnedFrom: 'Acme GmbH' } },
      { label: 'City', outcome: 'leftAlone', reason: 'Already filled on the page.', source: { kind: 'profile', key: 'city' } },
      { label: 'Which team?', outcome: 'failed', reason: 'No matching option on the page.', source: { kind: 'answer' } },
      { label: 'File upload', outcome: 'awaitingConfirmation', reason: 'Needs your confirmation before Jobfill attaches this file.', source: { kind: 'resume' } },
    ],
  });

  it('lists what changed, what it left alone and why, with sources and no values', async () => {
    const { root } = openPanel([emailRow().row]);
    await rowsShown(root, 1);
    vi.mocked(updateProfile).mockClear();
    vi.mocked(editAnswer).mockClear();

    setLastFill(report());

    await vi.waitFor(() => expect(root.querySelector('.last-fill')).not.toBeNull());
    const summary = root.querySelector('.last-fill')!;
    expect(summary.textContent).toContain('2 fields filled.');
    expect(summary.textContent).toContain('1 required field still needs you');
    expect(summary.textContent).toContain('Changed');
    expect(summary.textContent).toContain('Profile: Email');
    expect(summary.textContent).toContain('Saved answer, learned from Acme GmbH');
    expect(summary.textContent).toContain('Left alone');
    expect(summary.textContent).toContain('Profile: City (Ort)');
    expect(summary.textContent).toContain('Already filled on the page.');
    expect(summary.textContent).toContain("Couldn't fill");
    expect(summary.textContent).toContain('No matching option on the page.');
    expect(summary.textContent).toContain('Waiting for your confirmation');
    expect(summary.textContent).toContain('Your résumé');
    // Labels, sources and reasons only: never the saved value, page text or an option list.
    expect(summary.textContent).not.toContain('lena@example.de');
    // Showing a report only reads the store.
    expect(updateProfile).not.toHaveBeenCalled();
    expect(editAnswer).not.toHaveBeenCalled();
  });

  it('caps a long changed list and keeps the rest as a count', async () => {
    const { root } = openPanel([emailRow().row]);
    await rowsShown(root, 1);
    const fields = Array.from({ length: 11 }, (_, i) => ({
      label: `Field ${i}`,
      outcome: 'filled' as const,
      source: { kind: 'profile' as const, key: 'email' },
    }));

    setLastFill({ filled: 11, needsYou: 0, fields });

    await vi.waitFor(() => expect(root.querySelector('.last-fill .fill-list li')).not.toBeNull());
    const items = root.querySelectorAll('.last-fill .fill-list li');
    expect(items).toHaveLength(9);
    expect(items[8]?.textContent).toBe('and 3 more');
  });

  it('opens the panel at Last fill from the toast action', async () => {
    const { root } = openPanel([emailRow().row]);
    await rowsShown(root, 1);
    roleButton(root, 'Close panel').click();
    setLastFill(report());

    expect(openLastFill()).toBe(true);

    await vi.waitFor(() => expect(root.querySelector<HTMLElement>('.panel')!.hidden).toBe(false));
    await vi.waitFor(() => expect(root.querySelector('.last-fill')).not.toBeNull());
    expect(root.activeElement?.textContent).toContain('Last fill');
  });
});

/** The outline revealField sets, as the DOM serializes it (jsdom 31 and browsers write the color as rgb()). */
function revealOutline(): string {
  const probe = document.createElement('div');
  probe.style.setProperty('outline', '3px solid #2450C8');
  return probe.style.getPropertyValue('outline');
}

describe('revealField', () => {
  it('scrolls the field in under a sticky header, focuses it and outlines it', () => {
    const input = document.createElement('input');
    document.body.append(input);
    const scroll = vi.fn();
    input.scrollIntoView = scroll;

    expect(revealField(targetOf(input))).toBe(true);

    expect(document.activeElement).toBe(input);
    expect(scroll).toHaveBeenCalledWith({ block: 'center', inline: 'nearest', behavior: 'smooth' });
    expect(input.style.getPropertyValue('scroll-margin-top')).toBe('96px');
    expect(input.style.getPropertyValue('outline')).toBe(revealOutline());
  });

  it('uses the group container, not an arbitrary option, for a radio group', () => {
    document.body.innerHTML = `
      <fieldset id="permit">
        <legend>Work permit</legend>
        <label><input type="radio" name="permit" value="yes"> Yes</label>
        <label><input type="radio" name="permit" value="no"> No</label>
      </fieldset>`;
    const group = Array.from(document.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
    const fieldset = document.querySelector('fieldset')!;
    fieldset.scrollIntoView = vi.fn();
    const target: Target = { ...targetOf(group[0]!, 'radio'), group, question: 'Work permit' };

    expect(revealField(target)).toBe(true);

    expect(document.activeElement).toBe(fieldset);
    expect(fieldset.getAttribute('tabindex')).toBe('-1');
    expect(fieldset.style.getPropertyValue('outline')).toBe(revealOutline());
  });

  it('skips smooth scrolling when reduced motion is asked for', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduce'), media: query }));
    const input = document.createElement('input');
    document.body.append(input);
    const scroll = vi.fn();
    input.scrollIntoView = scroll;

    expect(revealField(targetOf(input))).toBe(true);
    expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ behavior: 'auto' }));
  });

  it('opens a closed details section before focusing', () => {
    document.body.innerHTML = '<details><summary>More</summary><input aria-label="Phone"></details>';
    const details = document.querySelector('details')!;
    const input = document.querySelector('input')!;
    expect(details.open).toBe(false);

    expect(revealField(targetOf(input))).toBe(true);

    expect(details.open).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  it('reports an unreachable field and leaves the page alone', () => {
    document.body.innerHTML = '<div hidden><input aria-label="Phone"></div>';
    const input = document.querySelector('input')!;
    const scroll = vi.fn();
    input.scrollIntoView = scroll;

    expect(revealField(targetOf(input))).toBe(false);
    expect(scroll).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(input);
  });

  it('replaces the previous highlight and clears it after the hold', () => {
    vi.useFakeTimers();
    const first = document.createElement('input');
    const second = document.createElement('input');
    document.body.append(first, second);

    revealField(targetOf(first));
    revealField(targetOf(second));

    expect(first.style.getPropertyValue('outline')).toBe('');
    expect(first.style.getPropertyValue('scroll-margin-top')).toBe('');
    expect(second.style.getPropertyValue('outline')).not.toBe('');

    vi.advanceTimersByTime(1700);
    expect(second.style.getPropertyValue('outline')).toBe('');
    expect(second.style.getPropertyValue('scroll-margin-top')).toBe('');
  });
});

import { browser } from 'wxt/browser';
import { FIELD_BY_KEY, formatDate } from '@/lib/fields';
import type { FieldRow, RowStatus } from '@/lib/fill';
import { buildFormReport, submitFormReport } from '@/lib/report';
import { editAnswer, getAll, id, saveCoverLetter, saveResume, updateProfile } from '@/lib/store';
import type { FillReport, Resume } from '@/lib/types';
import { copyText } from './copy-text';
import {
  clearLastFill,
  getLastFill,
  onLastFill,
  registerLastFillOpener,
  summariseFill,
} from './last-fill';
import type { FillSummaryEntry } from './last-fill';
import { PANEL_CSS } from './panel-css';
import { clearReveal, revealField } from './reveal-field';

export interface PanelDeps {
  /** Describe the fields on the page with the latest saved data */
  describe: (data: Awaited<ReturnType<typeof getAll>>) => FieldRow[];
  fill: () => Promise<FillReport>;
  openDashboard: () => void;
}

const SECTIONS: { status: RowStatus; title: string; note: string }[] = [
  { status: 'confirm', title: 'Needs your confirmation', note: 'Jobfill asks before attaching a saved document here.' },
  { status: 'missing', title: 'Missing from your profile', note: 'Jobfill knows these fields but has nothing saved for them.' },
  { status: 'unknown', title: 'No saved answer', note: 'Questions your profile doesn’t cover. Answers you add here are reused on later forms.' },
  { status: 'ready', title: 'Ready to fill', note: '' },
  { status: 'onPage', title: 'Already filled on the page', note: '' },
];

const LAST_FILL_CAP = 8;
const MAX_FILE = 8 * 1024 * 1024;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k === 'class') el.className = String(v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function sourceLabel(row: FieldRow): string {
  if (row.target.kind === 'file') {
    if (row.document === 'resume') return 'Your résumé';
    if (row.document === 'coverLetter') return 'Your cover letter';
    return 'Jobfill doesn’t upload this kind of file';
  }
  if (row.key === 'fullName') return 'Profile: first and last name';
  if (row.key) return `Profile: ${FIELD_BY_KEY.get(row.key)?.label ?? row.key}`;
  if (row.answer) return row.answer.learnedFrom ? `Saved answer, learned from ${row.answer.learnedFrom}` : 'Saved answer';
  return 'Not in your profile';
}

/** Display text for a saved value: enum labels instead of stored codes. */
function shownValue(row: FieldRow): string {
  if (!row.key) return row.value;
  return FIELD_BY_KEY.get(row.key)?.options?.find((o) => o.value === row.value)?.label ?? row.value;
}

function pageIsGerman(): boolean {
  return document.documentElement.lang.toLowerCase().startsWith('de');
}

/**
 * Exactly what fill would put in the field: trimmed, enum labels, a locale-formatted birth
 * date on text fields, and a file's name, never its contents.
 */
function copyValue(row: FieldRow): string {
  if (row.target.kind === 'file') return row.value.trim();
  if (row.key === 'birthDate' && row.target.inputType !== 'date' && row.target.kind !== 'dateParts') {
    const placeholder = row.target.el instanceof HTMLInputElement ? row.target.el.placeholder : '';
    return formatDate(row.value, placeholder, pageIsGerman()).trim();
  }
  return shownValue(row).trim();
}

/** One capped group of the last fill, with "and N more" so a long form stays readable. */
function fillGroup(title: string, entries: FillSummaryEntry[], more: number): HTMLElement | null {
  if (!entries.length) return null;
  const list = h('ul', { class: 'fill-list' });
  for (const entry of entries) {
    list.append(
      h(
        'li',
        {},
        h('span', { class: 'q' }, entry.label),
        h('span', { class: 'source' }, entry.source),
        entry.reason ? h('span', { class: 'reason' }, entry.reason) : null,
      ),
    );
  }
  if (more) list.append(h('li', { class: 'more' }, `and ${more} more`));
  return h(
    'div',
    { class: 'fill-group' },
    h('h4', {}, title, h('span', { class: 'n' }, String(entries.length + more))),
    list,
  );
}

/** The transient "Last fill" summary: labels, sources and reasons, never field values. */
function lastFillSection(report: FillReport): HTMLElement {
  const summary = summariseFill(report, LAST_FILL_CAP);
  const needed = report.needsYou
    ? ` ${report.needsYou} required ${report.needsYou === 1 ? 'field still needs' : 'fields still need'} you, outlined in amber.`
    : '';
  const headline = `${report.filled} ${report.filled === 1 ? 'field' : 'fields'} filled.${needed}`;
  const groups = [
    fillGroup('Changed', summary.changed, summary.moreChanged),
    fillGroup('Left alone', summary.leftAlone, summary.moreLeftAlone),
    fillGroup("Couldn't fill", summary.failed, summary.moreFailed),
    fillGroup('Waiting for your confirmation', summary.awaiting, summary.moreAwaiting),
  ].filter((group): group is HTMLElement => group !== null);
  return h(
    'section',
    { class: 'last-fill', 'aria-labelledby': 'jobfill-last-fill' },
    h('h3', { id: 'jobfill-last-fill', tabindex: '-1' }, 'Last fill'),
    h('p', { class: 'note' }, headline),
    ...groups,
  );
}

/** The page's side panel, opened from the popup or the fill toast. */
export function createPanel(deps: PanelDeps) {
  const host = document.createElement('div');
  host.setAttribute('data-jobfill-ui', '');
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483647; top: 0; right: 0; height: 0; width: 0;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${PANEL_CSS}</style>`;

  // Keep the page's own keyboard shortcuts from firing while typing in the panel.
  for (const type of ['keydown', 'keyup', 'keypress']) host.addEventListener(type, (e) => e.stopPropagation());

  const panel = h('aside', {
    class: 'panel',
    role: 'dialog',
    'aria-labelledby': 'jobfill-panel-title',
    tabindex: '-1',
    hidden: true,
  });
  root.append(panel);

  let open = false;
  let pending = false;
  let focusLastFill = false;
  let status = '';
  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let copyAttempt = 0;
  let returnFocus: HTMLElement | null = null;
  const expanded = new Set<FieldRow['target']['el']>();

  const mount = () => {
    if (!host.isConnected) (document.body ?? document.documentElement).append(host);
  };

  function setOpen(next: boolean, focusLast = false) {
    if (next) {
      mount();
      if (!open) {
        const active = document.activeElement;
        returnFocus = active instanceof HTMLElement && active !== host && !host.contains(active) ? active : null;
      }
      open = true;
      focusLastFill = focusLast;
      panel.hidden = false;
      panel.focus({ preventScroll: true });
      void render();
      return;
    }
    if (!open) {
      host.remove();
      clearLastFill();
      return;
    }
    open = false;
    focusLastFill = false;
    panel.hidden = true;
    // The summary lives only while the panel is open, and never outlives this page.
    clearLastFill();
    const back = returnFocus;
    returnFocus = null;
    if (back?.isConnected) back.focus({ preventScroll: true });
  }

  function flash(text: string) {
    status = text;
    // One message and one timer: a second flash replaces the first instead of stacking.
    clearTimeout(statusTimer);
    const el = root.querySelector('.status');
    if (el) el.textContent = text;
    statusTimer = setTimeout(() => {
      status = '';
      const s = root.querySelector('.status');
      if (s) s.textContent = '';
    }, 2500);
  }

  /** Copy what the panel shows, and say which field it was. Late results from older clicks lose. */
  async function copyRow(row: FieldRow) {
    const attempt = ++copyAttempt;
    const name = row.question || 'field';
    const copied = await copyText(copyValue(row), root);
    if (attempt !== copyAttempt) return;
    flash(copied ? `Copied ${name}` : `Couldn't copy ${name}`);
  }

  async function saveProfileValue(key: string, value: string) {
    await updateProfile({ [key]: value });
    flash('Saved to your profile');
  }

  async function saveAnswer(row: FieldRow, text: string) {
    const value = text.trim();
    const answerId = row.answer?.id ?? id();
    if (value) await editAnswer({ kind: 'set', id: answerId, question: row.question, answer: value });
    else if (row.answer) await editAnswer({ kind: 'delete', id: answerId });
    flash(value ? 'Answer saved' : 'Answer removed');
  }

  async function saveFile(which: 'resume' | 'coverLetter', file: File | undefined) {
    if (!file) return;
    if (file.size > MAX_FILE) {
      flash('That file is over 8 MB, so it wasn’t saved');
      return;
    }
    const doc: Resume = { name: file.name, type: file.type || 'application/pdf', size: file.size, dataUrl: await readAsDataUrl(file) };
    await (which === 'resume' ? saveResume(doc) : saveCoverLetter(doc));
    flash(which === 'resume' ? 'Resume saved' : 'Cover letter saved');
  }

  /**
   * The opt-in report for a page Jobfill can't read. The payload is shown in full before the
   * consent box can be ticked, and it never contains a field value or anything typed.
   */
  function reportSection(): HTMLElement | null {
    const report = buildFormReport(document, browser.runtime.getManifest().version);
    if (!report.formControls) return null;
    const consent = h('input', { type: 'checkbox' });
    const send = h('button', { type: 'button', class: 'btn small', disabled: true }, 'Send report');
    consent.addEventListener('change', () => { send.disabled = !consent.checked; });
    send.addEventListener('click', async () => {
      send.disabled = true;
      try {
        const result = await submitFormReport(report);
        flash(result.sent ? 'Thanks, the report was sent.' : result.reason ?? 'Nothing was sent.');
      } catch (error) {
        console.error('Jobfill: could not send the form report', error);
        flash('Couldn’t send the report. Try again.');
      } finally {
        consent.checked = false;
        send.disabled = true;
      }
    });
    return h(
      'section',
      { class: 'report', 'aria-labelledby': 'jobfill-report' },
      h('h3', { id: 'jobfill-report' }, 'Report this form'),
      h('p', {}, 'Jobfill found no fields it recognises on this page. You can send a short report so this form type can be supported. It never includes what you typed.'),
      h('p', {}, 'This is exactly what would be sent:'),
      h('pre', {}, JSON.stringify(report, null, 2)),
      h('label', { class: 'check' }, consent, h('span', {}, 'I understand this report leaves this browser and includes the site’s domain and field count.')),
      send,
    );
  }

  function editor(row: FieldRow, profile: Record<string, string>): HTMLElement {
    const label = `Your answer for ${row.question}`;

    if (row.target.kind === 'file') {
      if (!row.document) return h('span');
      const which = row.document;
      const input = h('input', { type: 'file', accept: '.pdf,.doc,.docx,.txt,.rtf,.odt', class: 'sr-only', 'aria-label': label });
      input.addEventListener('change', () => void saveFile(which, input.files?.[0]));
      return h('label', { class: 'btn small' }, row.value ? 'Replace file' : 'Choose file', input);
    }

    if (row.key === 'fullName') {
      const pair = h('div', { class: 'pair' });
      for (const [k, placeholder] of [
        ['firstName', 'First name'],
        ['lastName', 'Last name'],
      ] as const) {
        const input = h('input', { type: 'text', value: profile[k] ?? '', placeholder, 'aria-label': placeholder });
        input.addEventListener('change', () => void saveProfileValue(k, input.value.trim()));
        pair.append(input);
      }
      return pair;
    }

    const options = row.key ? FIELD_BY_KEY.get(row.key)?.options : undefined;
    if (row.key && options) {
      const select = h('select', { 'aria-label': label }, h('option', { value: '' }, 'Leave blank'));
      for (const o of options) select.append(h('option', { value: o.value, selected: profile[row.key] === o.value }, o.label));
      select.addEventListener('change', () => void saveProfileValue(row.key!, select.value));
      return select;
    }

    if (row.key) {
      const type = row.key === 'birthDate' ? 'date' : 'text';
      const input = h('input', { type, value: profile[row.key] ?? '', 'aria-label': label });
      const key = row.key;
      input.addEventListener('change', () => void saveProfileValue(key, input.value.trim()));
      return input;
    }

    // A question the profile doesn't cover: offer the page's own choices when it has them.
    if (row.choices.length) {
      const select = h('select', { 'aria-label': label }, h('option', { value: '' }, 'No saved answer'));
      for (const c of row.choices) select.append(h('option', { value: c, selected: row.answer?.answer === c }, c));
      select.addEventListener('change', () => void saveAnswer(row, select.value));
      return select;
    }
    const long = row.target.el instanceof HTMLTextAreaElement || (row.answer?.answer.length ?? 0) > 80;
    const input = long
      ? h('textarea', { rows: '3', 'aria-label': label, placeholder: 'Type an answer to save it' })
      : h('input', { type: 'text', value: row.answer?.answer ?? '', 'aria-label': label, placeholder: 'Type an answer to save it' });
    if (input instanceof HTMLTextAreaElement) input.value = row.answer?.answer ?? '';
    input.addEventListener('change', () => void saveAnswer(row, input.value));
    return input;
  }

  function rowEl(row: FieldRow, profile: Record<string, string>): HTMLElement {
    const el = row.target.el;
    const editable = row.status === 'missing' || row.status === 'unknown' || expanded.has(el);
    const unanswered = row.status === 'missing' || row.status === 'unknown';
    const go = h('button', { type: 'button', class: 'link' }, unanswered ? 'Go to field' : 'Show');
    go.addEventListener('click', () => {
      if (!revealField(row.target)) flash("Couldn't reach this field on the page");
    });
    // Only rows with a saved value are worth copying; the text is what fill would put in.
    const text = copyValue(row);
    const copy = text
      ? h('button', { type: 'button', class: 'link', 'aria-label': `Copy ${row.question || 'field'}` }, 'Copy')
      : null;
    copy?.addEventListener('click', () => void copyRow(row));

    const head = h(
      'div',
      { class: 'row-head' },
      h('span', { class: `dot ${row.status}`, 'aria-hidden': 'true' }),
      h('span', { class: 'q' }, row.question || 'Unlabelled field', row.target.required ? h('span', { class: 'req', title: 'Required' }, ' *') : null),
      go,
      copy,
    );

    const details: (Node | null)[] = [h('p', { class: 'source' }, sourceLabel(row))];
    if (row.status === 'onPage') details.push(h('p', { class: 'value' }, h('span', { class: 'muted' }, 'On the page: '), row.pageValue === 'file' ? 'a file is attached' : row.pageValue));
    // On-page rows only repeat the saved value when it differs from what the page holds.
    const differs = row.status !== 'onPage' || (row.target.kind === 'file' ? false : shownValue(row) !== row.pageValue);
    if (!editable && row.value && differs) details.push(h('p', { class: 'value' }, row.status === 'onPage' ? h('span', { class: 'muted' }, 'Saved: ') : null, shownValue(row)));
    if (row.status === 'confirm') details.push(h('p', { class: 'hint' }, 'Jobfill asks before attaching this file.'));

    if (editable) {
      details.push(editor(row, profile));
    } else if (row.target.kind !== 'file' || row.document) {
      const edit = h('button', { type: 'button', class: 'link' }, 'Edit');
      edit.addEventListener('click', () => {
        expanded.add(el);
        void render();
      });
      details.push(edit);
    }
    return h('li', { class: 'row' }, head, ...details);
  }

  async function render() {
    if (!open) return;
    // Rebuilding mid-typing would throw the cursor out of the field; wait for blur.
    if (!focusLastFill && root.activeElement && panel.contains(root.activeElement) && root.activeElement.matches('input, textarea, select')) {
      pending = true;
      return;
    }
    pending = false;
    const data = await getAll();
    // Closed while the store was loading: leave the hidden panel alone.
    if (!open) return;
    const rows = deps.describe(data);
    const count = (s: RowStatus) => rows.filter((r) => r.status === s).length;
    const report = getLastFill();

    const close = h('button', { type: 'button', class: 'close', 'aria-label': 'Close panel' }, '×');
    close.addEventListener('click', () => setOpen(false));
    // An upload that needs confirmation still gets filled: the fill asks first.
    const fillBtn = h('button', { type: 'button', class: 'btn primary', disabled: count('ready') + count('confirm') === 0 }, 'Fill empty fields');
    fillBtn.addEventListener('click', async () => {
      fillBtn.disabled = true;
      try {
        const result = await deps.fill();
        flash(`Filled ${result.filled} ${result.filled === 1 ? 'field' : 'fields'}`);
      } catch {
        flash("Couldn't fill this page. Try again.");
      } finally {
        void render();
      }
    });
    const dash = h('button', { type: 'button', class: 'btn' }, 'Dashboard');
    dash.addEventListener('click', deps.openDashboard);

    const waiting = count('confirm');
    const summary = rows.length
      ? h(
          'p',
          { class: 'summary' },
          [
            `${rows.length} ${rows.length === 1 ? 'field' : 'fields'} on this page`,
            `${count('ready')} ready to fill`,
            waiting ? `${waiting} waiting for your confirmation` : '',
            `${count('missing') + count('unknown')} without an answer`,
            `${count('onPage')} already filled`,
          ].filter(Boolean).join(', ') + '.',
        )
      : null;

    const body = h('div', { class: 'body' });
    if (summary) body.append(summary);
    if (report) body.append(lastFillSection(report));
    if (!rows.length) {
      const empty = h(
        'div',
        { class: 'empty' },
        h('p', {}, h('strong', {}, 'No form fields on this page.')),
        h('p', { class: 'muted' }, 'Open a job application and its fields are listed here, with what Jobfill can fill and what’s missing.'),
      );
      // Reporting is opt-in and off by default; when on, the payload is previewed before sending.
      if (data.settings.reportUnsupportedForms) {
        const report = reportSection();
        if (report) empty.append(report);
      }
      body.append(empty);
    } else {
      for (const section of SECTIONS) {
        const list = rows.filter((r) => r.status === section.status);
        if (!list.length) continue;
        body.append(
          h(
            'section',
            { class: 'section' },
            h('h3', {}, h('span', { class: `dot ${section.status}`, 'aria-hidden': 'true' }), section.title, h('span', { class: 'n' }, String(list.length))),
            section.note ? h('p', { class: 'note' }, section.note) : null,
            h('ul', { class: 'rows' }, ...list.map((r) => rowEl(r, data.profile))),
          ),
        );
      }
    }

    // Pages re-render often; keep the reader's place in the list across rebuilds.
    const scrollTop = panel.querySelector('.body')?.scrollTop ?? 0;
    panel.replaceChildren(
      h('header', { class: 'head' }, h('strong', { id: 'jobfill-panel-title' }, 'Jobfill'), h('span', { class: 'status', role: 'status' }, status), close),
      h('div', { class: 'actions' }, fillBtn, dash),
      body,
    );
    body.scrollTop = scrollTop;

    if (focusLastFill) {
      focusLastFill = false;
      const heading = root.querySelector<HTMLElement>('.last-fill h3');
      if (heading) {
        heading.focus({ preventScroll: true });
        heading.scrollIntoView?.({ block: 'nearest' });
      }
    }
  }

  const stopLastFill = onLastFill(() => {
    if (open) void render();
  });
  // The fill toast's "Review last fill" opens the panel straight at the summary.
  const unregisterOpener = registerLastFillOpener(() => setOpen(true, true));

  panel.addEventListener('focusout', () => {
    setTimeout(() => pending && void render(), 0);
  });
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') setOpen(false);
  });

  return {
    setVisible(visible: boolean) {
      // Mounting waits for the popup or the toast: nothing fixed sits on the page until asked.
      if (visible) {
        // A page that re-renders its body can drop our host; put an open panel back.
        if (open) mount();
        return;
      }
      setOpen(false);
      host.remove();
    },
    open(focusLast = false) {
      setOpen(true, focusLast);
    },
    refresh() {
      void render();
    },
    get isOpen() {
      return open;
    },
    destroy() {
      stopLastFill();
      unregisterOpener();
      clearTimeout(statusTimer);
      clearReveal();
      clearLastFill();
      host.remove();
    },
  };
}

export type Panel = ReturnType<typeof createPanel>;

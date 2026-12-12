import type { ContentScriptContext } from 'wxt/utils/content-script-context';
import { browser } from 'wxt/browser';
import { captureFormState, captureAnswers, describePage, fillPage, looksLikeApplication, restoreFormState } from '@/lib/fill';
import type { Flow, FormState, UploadPrompt } from '@/lib/fill';
import { createPanelLoader } from '@/content/panel-loader';
import { hasLastFillOpener, openLastFill, setLastFill } from '@/content/last-fill';
import { confirmUpload, dismissUploadConfirmation } from '@/content/upload-confirm';
import { extractJob, looksLikeConfirmation } from '@/lib/job';
import {
  findApplication,
  getAll,
  getApplications,
  getSettings,
  learnAnswers,
  onChange,
  recordJob,
  updateApplication,
} from '@/lib/store';
import type { FillReport, Message, PageInfo } from '@/lib/types';
import { relativeDay } from '@/lib/dates';
import { norm } from '@/lib/text';

/** Final submit buttons, in English and German (matched after norm(), so "Bewerbung absenden"). */
const SUBMIT_TEXT =
  /^(submit|send|apply|apply now|finish|complete)( (my |your )?application)?$|^submit\b|^(jetzt )?(bewerbung )?(jetzt )?(absenden|abschicken|senden|versenden|einreichen|uebermitteln)( bewerbung)?$|^(jetzt )?bewerben$/;

/**
 * The form filler for one page. `flow` is the site's own application flow (Workday), when this
 * script runs on a host that has one; everywhere else it is null and none of that code is loaded.
 */
export function startFiller(ctx: ContentScriptContext, flow: Flow | null = null) {
  const isTop = window === window.top;
  let hasForm = false;
  let filledHere = false;
  let lastSubmitAt = 0;
  let dismissed = false;
  const ui = createUi();
  // The panel lives in the top page only; one per tab, not one per embedded frame. Its
  // script is injected the first time something opens it.
  const panel = isTop
    ? createPanelLoader({
        describe: (data) =>
          describePage(document, {
            profile: data.profile,
            answers: data.answers,
            resume: data.resume ?? undefined,
            coverLetter: data.coverLetter ?? undefined,
            overwrite: false,
          }),
        fill: () => fill(),
        openDashboard: () => void browser.runtime.sendMessage({ type: 'open-dashboard' }),
      })
    : null;

  const job = () => extractJob(document, location.href);

  async function refresh() {
    const settings = await getSettings();
    hasForm = settings.enabled && looksLikeApplication(document);
    ui.setButtonVisible(hasForm && settings.showFloatingButton && !dismissed);
    panel?.setVisible(settings.enabled);
    ui.setEnabled(settings.enabled);
    if (settings.enabled && panel?.isOpen) panel.refresh();
  }

  let filling: Promise<FillReport> | undefined;
  function fill(): Promise<FillReport> {
    return filling ??= fillCurrentStep().finally(() => { filling = undefined; });
  }

  // The last fill's before/after state, offered as Undo until navigation, submit, or another fill.
  type UndoRecord = { before: FormState; after: FormState };
  let undo: UndoRecord | null = null;
  function clearUndo() {
    undo = null;
    ui.setUndo(null);
    stopWatchingNavigation();
  }
  /** `record` binds the action to the fill that created it: an old toast cannot undo a newer fill. */
  function undoFill(record: UndoRecord) {
    if (undo !== record) {
      ui.toast('That fill can no longer be undone.');
      return;
    }
    const result = restoreFormState(record.before, record.after);
    clearUndo();
    const parts: string[] = [];
    if (result.restored) {
      parts.push(`Put ${result.restored} ${result.restored === 1 ? 'field' : 'fields'} back the way ${result.restored === 1 ? 'it was' : 'they were'}.`);
    }
    if (result.skipped.length) {
      const names = result.skipped.join(', ');
      parts.push(`${result.skipped.length} ${result.skipped.length === 1 ? 'field' : 'fields'} couldn’t be undone automatically (${names}). Set ${result.skipped.length === 1 ? 'it' : 'them'} by hand.`);
    }
    ui.toast(parts.join(' ') || 'Nothing to undo: the page already matches what was there before.');
  }

  // A SPA route change drops the undo: the fields it knew belong to the page it was captured on.
  let pageHref = location.href;
  const navigation = window.navigation;
  let navigationTimer: ReturnType<typeof setInterval> | undefined;
  let watching = false;
  function watchNavigation() {
    if (location.href === pageHref) return;
    pageHref = location.href;
    clearUndo();
  }
  /** The URL fallback runs only while an undo exists, not on every page the extension fills. */
  function startWatchingNavigation() {
    if (watching) return;
    watching = true;
    pageHref = location.href;
    navigation?.addEventListener('currententrychange', watchNavigation);
    if (!navigation) navigationTimer = setInterval(watchNavigation, 500);
  }
  function stopWatchingNavigation() {
    if (!watching) return;
    watching = false;
    navigation?.removeEventListener('currententrychange', watchNavigation);
    clearInterval(navigationTimer);
    navigationTimer = undefined;
  }

  async function fillCurrentStep(): Promise<FillReport> {
    // The control that started the fill gets focus back when a confirmation closes.
    const returnFocus = ui.focusedControl();
    // A new fill replaces the previous undo, and captures the page's values first.
    clearUndo();
    const before = captureFormState(document);
    const data = await getAll();
    if (!data.settings.enabled) return { filled: 0, needsYou: 0, fields: [] };
    const confirm = (prompt: UploadPrompt) => confirmUpload(prompt, returnFocus);
    const report = await fillPage(document, {
      profile: data.profile,
      answers: data.answers,
      resume: data.resume ?? undefined,
      coverLetter: data.coverLetter ?? undefined,
      overwrite: data.settings.overwriteFilled,
    }, { confirmUpload: confirm });
    const after = captureFormState(document);
    setLastFill(report);
    filledHere = true;
    const record = report.filled ? { before, after } : null;
    undo = record;
    if (record) {
      ui.setUndo(() => undoFill(record));
      startWatchingNavigation();
    } else {
      ui.setUndo(null);
    }
    if (report.filled) await recordJob(job(), 'filled');
    const profileEmpty = !Object.values(data.profile).some((v) => v?.trim());
    if (profileEmpty) {
      ui.toast('Your profile is empty, so there was nothing to fill.', {
        label: 'Add your details',
        run: () => browser.runtime.sendMessage({ type: 'open-dashboard', tab: 'profile' }),
      });
    } else {
      const attention = report.needsYou ? ` ${report.needsYou} required ${report.needsYou === 1 ? 'field needs' : 'fields need'} you, outlined in amber.` : '';
      // The toast links to the panel's "Last fill" section before it disappears.
      const review = hasLastFillOpener()
        ? [{ label: 'Review last fill', run: () => { if (!openLastFill()) void panel?.open().catch(console.error); } }]
        : [];
      const undoAction = record ? [{ label: 'Undo fill', run: () => undoFill(record) }] : [];
      ui.toast(`Filled ${report.filled} ${report.filled === 1 ? 'field' : 'fields'}.${attention} Check them, then submit.`,
        ...undoAction,
        ...review,
        { label: 'Mark as applied', run: () => submitted(true) },
      );
    }
    return report;
  }

  /** Called when the applicant submits, or says they did. */
  async function submitted(manual = false) {
    // Submitting ends the fill: the values on the page are the applicant's act now.
    clearUndo();
    if (Date.now() - lastSubmitAt < 10_000) return;
    lastSubmitAt = Date.now();
    const settings = await getSettings();
    if (!settings.enabled) return;
    // Read answers now; the page may navigate away as soon as the submit goes through.
    const answers = settings.learnAnswers ? captureAnswers(document) : [];
    const info = job();
    const app = await recordJob(info, 'applied');
    const learned = await learnAnswers(answers, info.company);
    const extra = learned ? ` Saved ${learned} new ${learned === 1 ? 'answer' : 'answers'} for next time.` : '';
    ui.toast(`${manual ? 'Marked' : 'Logged'} as applied: ${app.title || 'this job'} at ${app.company}.${extra}`);
  }

  async function checkConfirmation() {
    if (!(await getSettings()).enabled || !looksLikeConfirmation(document)) return;
    const apps = await getApplications();
    const app = findApplication(apps, job());
    if (app?.status === 'filled') {
      await updateApplication(app.id, { status: 'applied' });
      ui.toast(`Logged as applied: ${app.title} at ${app.company}.`);
    }
  }

  async function warnIfApplied() {
    if (!isTop || !(await getSettings()).enabled) return;
    const app = findApplication(await getApplications(), job());
    if (app?.appliedAt && app.status !== 'saved' && app.status !== 'filled') {
      ui.banner(`You applied to this job ${relativeDay(app.appliedAt).toLowerCase()}.`);
    }
  }

  // Only real user actions count: pages fire synthetic clicks and submits of their own.
  function onClick(e: Event) {
    if (!e.isTrusted) return;
    const target = (e.target as Element | null)?.closest('button, [role="button"], input[type="submit"], a');
    if (!target || target.closest('[data-jobfill-ui]')) return;
    const text = norm((target as HTMLInputElement).value || target.textContent || '');
    if (!SUBMIT_TEXT.test(text)) return;
    // "Apply" on a job description just opens the form; only count it where a form is.
    if (filledHere || looksLikeApplication(document)) void submitted();
  }

  function onSubmit(e: Event) {
    const form = e.target;
    if (!e.isTrusted || !(form instanceof HTMLFormElement)) return;
    // Workday also submits forms to move between steps. Its final click or confirmation logs the job.
    if (flow?.root(document)) return;
    // A search box or newsletter signup elsewhere on the page is a form too.
    if (form.querySelectorAll('input, select, textarea').length < 3) return;
    if (filledHere || looksLikeApplication(document)) void submitted();
  }

  document.addEventListener('click', onClick, true);
  document.addEventListener('submit', onSubmit, true);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const observer = new MutationObserver((changes) => {
    if (!changes.some(({ target, type }) => type === 'childList' ||
      (target instanceof HTMLElement && !target.closest('[data-jobfill-ui]') && !target.matches('input, button, select, textarea')))) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      void refresh().catch(console.error);
      void checkConfirmation().catch(console.error);
    }, 700);
  });
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    ...(flow && { attributeFilter: ['hidden', 'inert', 'aria-hidden', 'class', 'style'] }),
  });
  ctx.onInvalidated(() => {
    clearTimeout(timer);
    observer.disconnect();
    clearUndo();
    document.removeEventListener('click', onClick, true);
    document.removeEventListener('submit', onSubmit, true);
    dismissUploadConfirmation();
    ui.destroy();
    panel?.destroy();
  });
  const stopWatching = onChange(() => void refresh());
  ctx.onInvalidated(stopWatching);

  ui.onFill(() => void fill().catch(console.error));
  ui.onDismiss(() => {
    dismissed = true;
    ui.setButtonVisible(false);
  });

  void refresh();
  void checkConfirmation();
  void warnIfApplied();

  browser.runtime.onMessage.addListener((raw: unknown) => {
    const msg = raw as Message;
    switch (msg.type) {
      case 'fill':
        // Every frame gets the message; only frames with a form answer, so the popup
        // hears from the one that did the work. Field labels and sources stay in this
        // page: the popup only needs the counts.
        hasForm = looksLikeApplication(document);
        return hasForm ? fill().then(({ filled, needsYou }) => ({ filled, needsYou })) : undefined;
      case 'page-info': {
        if (!isTop) return undefined;
        return getApplications().then((apps): PageInfo => {
          const info = job();
          return { job: info, hasForm: looksLikeApplication(document), existing: findApplication(apps, info) };
        });
      }
      case 'mark-applied':
        if (!isTop) return undefined;
        lastSubmitAt = 0;
        return submitted(true).then(() => true);
      case 'save-job':
        if (!isTop) return undefined;
        return getSettings().then((settings) => settings.enabled ? recordJob(job(), 'saved') : undefined);
      case 'open-panel':
        // The popup's trigger lands in every frame; only the top page owns the panel.
        if (!isTop || !panel) return undefined;
        return getSettings().then(async (settings) => {
          if (!settings.enabled) return false;
          await panel.open();
          return true;
        });
    }
    return undefined;
  });
}

interface ToastAction {
  label: string;
  run: () => unknown;
}

/** Floating button and messages, in a shadow root so page styles can't reach them. */
function createUi() {
  const host = document.createElement('div');
  host.setAttribute('data-jobfill-ui', '');
  host.style.cssText = 'all: initial; position: fixed; z-index: 2147483646; right: 20px; bottom: 96px;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>
      .stack, button { font: 13px/1.5 'Geist Variable', ui-sans-serif, system-ui, sans-serif; color: #ececef; }
      .stack { display: flex; flex-direction: column; align-items: flex-end; gap: 10px; }
      .fill { display: none; align-items: center; gap: 2px; background: #4560e0; border: 1px solid #4560e0;
        border-radius: 999px; box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.14), 0 12px 32px -8px rgb(0 0 0 / 0.6), 0 2px 6px rgb(0 0 0 / 0.35); }
      .fill.show { display: inline-flex; }
      .fill:hover { background: #4a69e8; border-color: #4a69e8; }
      .fill:active { background: #3f5bd9; border-color: #3f5bd9; }
      button { font: inherit; cursor: pointer; border: 0; background: none; color: inherit; }
      .go { color: #fff; font-weight: 500; padding: 9px 6px 9px 14px; display: inline-flex; align-items: center; gap: 7px; }
      .go svg { width: 16px; height: 16px; }
      .x { color: rgb(255 255 255 / 0.72); padding: 9px 12px 9px 6px; font-size: 16px; line-height: 1; }
      .x:hover { color: #fff; }
      .go:focus-visible, .x:focus-visible { outline: 2px solid #a5b6ff; outline-offset: 2px; border-radius: 999px; }
      .undo { background: #22232a; color: #ececef; border: 1px solid rgb(255 255 255 / 0.13); border-radius: 999px;
        padding: 7px 12px; font-weight: 500; box-shadow: 0 12px 32px -8px rgb(0 0 0 / 0.6), 0 2px 6px rgb(0 0 0 / 0.35); }
      .undo:hover { background: #2a2b33; }
      .undo:focus-visible { outline: 2px solid #a5b6ff; outline-offset: 2px; }
      .toast { max-width: 340px; background: #22232a; color: #ececef; border: 1px solid rgb(255 255 255 / 0.13);
        border-radius: 8px; padding: 12px 14px; box-shadow: 0 12px 32px -8px rgb(0 0 0 / 0.6), 0 2px 6px rgb(0 0 0 / 0.35); }
      .act { color: #a5b6ff; font-weight: 500; padding: 0; }
      .act:hover { text-decoration: underline; }
      .act:focus-visible { outline: 2px solid #5c7cfa; outline-offset: 2px; border-radius: 4px; }
      .acts { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 8px; }
      .acts .act { margin-top: 0; }
      .banner { max-width: 340px; background: rgb(245 181 68 / 0.12); border: 1px solid rgb(245 181 68 / 0.35);
        border-radius: 8px; padding: 10px 14px; }
      @media (prefers-reduced-motion: no-preference) { .toast { animation: rise 220ms cubic-bezier(0.16, 1, 0.3, 1); } }
      @keyframes rise { from { transform: translateY(8px); opacity: 0; } }
    </style>
    <div class="stack">
      <div class="msgs"></div>
      <button class="undo" type="button" hidden>Undo fill</button>
      <div class="fill" role="group" aria-label="Jobfill">
        <button class="go" type="button" title="Fill this application (Alt+Shift+F)">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <path d="M3 4.5h10M3 8h7M3 11.5h4" stroke-linecap="round"/><path d="m10 12 1.6 1.6L15 10" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>Fill application</button>
        <button class="x" type="button" aria-label="Hide on this page">×</button>
      </div>
    </div>`;
  const fillBox = root.querySelector('.fill')!;
  const msgs = root.querySelector('.msgs')!;
  const undoBtn = root.querySelector<HTMLButtonElement>('.undo')!;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  // What had focus inside this shadow root, for returning it after a modal dialog.
  let lastFocused: HTMLElement | null = null;
  let undoRun: (() => void) | null = null;
  undoBtn.addEventListener('click', () => undoRun?.());
  root.addEventListener('focusin', (event) => {
    if (event.target instanceof HTMLElement) lastFocused = event.target;
  });
  // Sites that render the whole document with React (Greenhouse, for one) throw away
  // nodes they didn't create when they hydrate, so re-attach whenever it goes missing.
  const mount = () => {
    if (!host.isConnected) (document.body ?? document.documentElement).append(host);
  };

  function show(el: HTMLElement, ms: number) {
    mount();
    msgs.replaceChildren(el);
    const timer = setTimeout(() => {
      timers.delete(timer);
      el.remove();
    }, ms);
    timers.add(timer);
  }

  return {
    setEnabled(enabled: boolean) {
      host.hidden = !enabled;
      if (!enabled) msgs.replaceChildren();
    },
    setButtonVisible(visible: boolean) {
      if (visible) mount();
      fillBox.classList.toggle('show', visible);
    },
    /** A fill that changed something offers Undo here until the next fill or a navigation. */
    setUndo(run: (() => void) | null) {
      undoRun = run;
      undoBtn.hidden = !run;
      if (run) mount();
    },
    onFill(fn: () => void) {
      const go = root.querySelector<HTMLButtonElement>('.go')!;
      go.addEventListener('click', () => {
        // Firefox doesn't focus buttons on click, so remember it as the fill's start.
        lastFocused = go;
        fn();
      });
    },
    /** The control that started the fill: our own button, or whatever the page had focused. */
    focusedControl(): HTMLElement | null {
      const active = document.activeElement;
      if (active === host) return lastFocused;
      return active instanceof HTMLElement ? active : null;
    },
    onDismiss(fn: () => void) {
      root.querySelector('.x')!.addEventListener('click', fn);
    },
    toast(text: string, ...actions: ToastAction[]) {
      const el = document.createElement('div');
      el.className = 'toast';
      el.setAttribute('role', 'status');
      el.textContent = text;
      if (actions.length) {
        const row = document.createElement('div');
        row.className = 'acts';
        for (const action of actions) {
          const btn = document.createElement('button');
          btn.className = 'act';
          btn.type = 'button';
          btn.textContent = action.label;
          btn.addEventListener('click', () => {
            el.remove();
            action.run();
          });
          row.append(btn);
        }
        el.append(row);
      }
      show(el, actions.length ? 12_000 : 6_000);
    },
    banner(text: string) {
      const el = document.createElement('div');
      el.className = 'banner';
      el.setAttribute('role', 'status');
      el.textContent = text;
      show(el, 10_000);
    },
    destroy() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      host.remove();
    },
  };
}

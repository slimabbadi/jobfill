import type { UploadPrompt } from '@/lib/fill';

const DOCUMENT_NAME = { resume: 'résumé', coverLetter: 'cover letter' } as const;

const CSS = `
:host { all: initial; }
*, *::before, *::after { box-sizing: border-box; }
.backdrop {
  position: fixed; inset: 0; display: grid; place-items: center; padding: 16px;
  background: rgb(8 9 10 / 0.55);
}
.dialog {
  width: min(420px, 100%); padding: 18px 20px;
  background: #15161a; color: #ececef;
  border: 1px solid rgb(255 255 255 / 0.13); border-radius: 12px;
  box-shadow: 0 12px 32px -8px rgb(0 0 0 / 0.6), 0 2px 6px rgb(0 0 0 / 0.35);
  font: 14px/1.5 'Geist Variable', ui-sans-serif, system-ui, sans-serif;
  font-feature-settings: 'ss01', 'cv11';
}
.dialog:focus { outline: none; }
h2 { margin: 0 0 6px; font-size: 15px; font-weight: 600; line-height: 1.25; letter-spacing: -0.011em; }
p { margin: 0 0 16px; color: #a0a3ad; font-size: 13px; }
.actions { display: flex; justify-content: flex-end; gap: 8px; }
button {
  font: inherit; font-size: 13px; font-weight: 500; height: 32px; padding: 0 12px;
  border-radius: 6px; cursor: pointer;
}
.skip { color: #ececef; background: #15161a; border: 1px solid rgb(255 255 255 / 0.13); }
.skip:hover { background: #1b1c21; }
.attach { color: #fff; background: #4560e0; border: 1px solid #4560e0; }
.attach:hover { background: #4a69e8; }
.attach:active { background: #3f5bd9; }
button:focus-visible { outline: 2px solid #5c7cfa; outline-offset: 2px; }
@media (prefers-reduced-motion: no-preference) {
  .dialog { animation: rise 160ms cubic-bezier(0.16, 1, 0.3, 1); }
  @keyframes rise { from { transform: translateY(8px); opacity: 0; } }
}
`;

const dialogs = new Set<() => void>();

/** Close any confirmation still open, e.g. when the extension is reloaded or disabled. */
export function dismissUploadConfirmation(): void {
  for (const close of dialogs) close();
  dialogs.clear();
}

/**
 * Ask before a saved document goes into an upload field that doesn't name it.
 * Modal and keyboard-safe: focus moves into the dialog, Escape skips, focus returns
 * to the control that started the fill. It only answers a question; it never fills,
 * submits or navigates.
 */
export function confirmUpload(prompt: UploadPrompt, returnFocus?: HTMLElement | null): Promise<boolean> {
  const back = returnFocus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const host = document.createElement('div');
  host.setAttribute('data-jobfill-ui', '');
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483647;';
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `
    <style>${CSS}</style>
    <div class="backdrop">
      <div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="jobfill-upload-title" aria-describedby="jobfill-upload-body" tabindex="-1">
        <h2 id="jobfill-upload-title" class="title"></h2>
        <p id="jobfill-upload-body" class="body"></p>
        <div class="actions">
          <button class="skip" type="button">Skip</button>
          <button class="attach" type="button">Attach</button>
        </div>
      </div>
    </div>`;

  const backdrop = root.querySelector<HTMLElement>('.backdrop')!;
  const dialog = root.querySelector<HTMLElement>('.dialog')!;
  const title = root.querySelector<HTMLElement>('.title')!;
  const body = root.querySelector<HTMLElement>('.body')!;
  const skip = root.querySelector<HTMLButtonElement>('.skip')!;
  const attach = root.querySelector<HTMLButtonElement>('.attach')!;

  const which = DOCUMENT_NAME[prompt.document];
  title.textContent = `Attach your ${which} (${prompt.fileName}) to this upload field?`;
  const field = prompt.label && prompt.label !== 'File upload' ? `“${prompt.label}” doesn’t say` : 'This upload field doesn’t say';
  body.textContent = `${field} which document it wants. Jobfill attaches the file only when you confirm.`;

  let settled = false;
  let resolve!: (value: boolean) => void;
  const answered = new Promise<boolean>((done) => { resolve = done; });
  function finish(value: boolean) {
    if (settled) return;
    settled = true;
    dialogs.delete(close);
    host.remove();
    if (back?.isConnected) back.focus();
    resolve(value);
  }
  const close = () => finish(false);
  dialogs.add(close);

  skip.addEventListener('click', () => finish(false));
  attach.addEventListener('click', () => finish(true));
  backdrop.addEventListener('click', (event) => {
    if (event.target === backdrop) finish(false);
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
      return;
    }
    // Keep Tab inside the two answers while the page behind is inert to the keyboard.
    if (event.key === 'Tab') {
      const active = root.activeElement;
      if (event.shiftKey && (active === skip || active === dialog)) {
        event.preventDefault();
        attach.focus();
      } else if (!event.shiftKey && active === attach) {
        event.preventDefault();
        skip.focus();
      }
    }
  });

  (document.body ?? document.documentElement).append(host);
  dialog.focus();
  return answered;
}

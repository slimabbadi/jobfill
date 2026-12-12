/**
 * Styles for the injected panel, in its shadow root. Dark-only app tokens straight from
 * `DESIGN.md`: three stepped grounds, white-alpha hairlines, one signal blue, amber for
 * what needs the owner. No page colours leak in, and nothing here is a filled status pill.
 */
export const PANEL_CSS = `
:host {
  all: initial;
  color-scheme: dark;
  --ground-sidebar: #08090a;
  --ground-canvas: #0d0e10;
  --ground-raised: #15161a;
  --ground-hover: #1b1c21;
  --ground-active: #22232a;
  --ground-input: #0a0b0d;
  --text: #ececef;
  --text-muted: #a0a3ad;
  --text-faint: #7d818c;
  --accent: #5c7cfa;
  --accent-text: #a5b6ff;
  --accent-fill: #4560e0;
  --accent-fill-hover: #4a69e8;
  --accent-fill-active: #3f5bd9;
  --attention: #f5b544;
  --danger: #f2727f;
  --success: #4cc38a;
  --line: rgb(255 255 255 / 0.07);
  --line-strong: rgb(255 255 255 / 0.13);
  --line-focus: rgb(255 255 255 / 0.24);
  --focus-glow: 0 0 0 3px rgb(92 124 250 / 0.14);
  --pop: 0 12px 32px -8px rgb(0 0 0 / 0.6), 0 2px 6px rgb(0 0 0 / 0.35);
}
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); }

.panel {
  position: fixed; top: 12px; right: 12px; z-index: 1;
  display: flex; flex-direction: column;
  width: min(392px, calc(100vw - 24px)); max-height: calc(100vh - 24px);
  overflow: hidden;
  background: var(--ground-raised); color: var(--text);
  border: 1px solid var(--line-strong); border-radius: 12px;
  box-shadow: var(--pop);
  font: 14px/1.5 'Geist Variable', ui-sans-serif, system-ui, sans-serif;
  font-feature-settings: 'ss01', 'cv11';
}
.panel:focus { outline: none; }
@media (prefers-reduced-motion: no-preference) {
  .panel { animation: panel-in 200ms cubic-bezier(0.16, 1, 0.3, 1); }
  @keyframes panel-in { from { transform: translateX(12px); opacity: 0.6; } }
}

.head {
  display: flex; align-items: center; gap: 12px;
  padding: 11px 12px 11px 16px;
  background: var(--ground-sidebar);
  border-bottom: 1px solid var(--line);
}
.head strong { font-size: 15px; font-weight: 600; line-height: 1.25; letter-spacing: -0.011em; }
.status { flex: 1; min-width: 0; font-size: 12.5px; line-height: 1.4; color: var(--text-muted); }
.close {
  flex: none; display: grid; place-items: center;
  width: 28px; height: 28px; padding: 0;
  background: transparent; color: var(--text-muted);
  border: 0; border-radius: 6px; cursor: pointer;
  font: 500 18px/1 'Geist Variable', ui-sans-serif, system-ui, sans-serif;
  transition: background 120ms, color 120ms;
}
.close:hover { background: var(--ground-hover); color: var(--text); }
.close:active { background: var(--ground-active); }

.actions { display: flex; gap: 8px; padding: 12px 16px 0; }
.summary { margin: 10px 0 0; color: var(--text-muted); font-size: 12.5px; line-height: 1.4; }

.btn {
  display: inline-flex; align-items: center; justify-content: center; gap: 7px;
  height: 32px; padding: 0 12px;
  background: var(--ground-raised); color: var(--text);
  border: 1px solid var(--line-strong); border-radius: 6px;
  font: 500 13px/1 'Geist Variable', ui-sans-serif, system-ui, sans-serif;
  cursor: pointer; text-decoration: none;
  transition: background 120ms, border-color 120ms, color 120ms;
}
.btn:hover { background: var(--ground-hover); border-color: var(--line-focus); }
.btn:active { background: var(--ground-active); }
.btn:disabled { opacity: 0.45; cursor: default; }
.btn.primary {
  background: var(--accent-fill); border-color: var(--accent-fill); color: #fff;
  box-shadow: inset 0 1px 0 rgb(255 255 255 / 0.14);
}
.btn.primary:hover { background: var(--accent-fill-hover); border-color: var(--accent-fill-hover); }
.btn.primary:active { background: var(--accent-fill-active); border-color: var(--accent-fill-active); }
.btn.small { align-self: flex-start; }

.body { flex: 1; overflow-y: auto; padding: 4px 16px 20px; scrollbar-width: thin; scrollbar-color: var(--ground-active) transparent; }

.section { margin-top: 16px; }
.section h3, .last-fill h3 {
  display: flex; align-items: center; gap: 8px;
  margin: 0 0 8px;
  font-size: 13px; font-weight: 600; line-height: 1.4; letter-spacing: -0.011em;
  color: var(--text-muted);
}
.section h3 .n, .last-fill h3 .n {
  margin-left: auto; font: 500 12px/1 'Geist Mono Variable', ui-monospace, 'SF Mono', monospace;
  color: var(--text-faint); font-variant-numeric: tabular-nums;
}
.note { margin: 0 0 8px; color: var(--text-faint); font-size: 12.5px; line-height: 1.4; }
ul { list-style: none; margin: 0; padding: 0; }

.rows { background: var(--ground-canvas); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.row { display: flex; flex-direction: column; gap: 4px; padding: 10px 12px; }
.row + .row { border-top: 1px solid var(--line); }
.row-head { display: flex; align-items: baseline; gap: 8px; }
.row-head .link { flex: none; }
.q { flex: 1; min-width: 0; font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
.req { color: var(--danger); }
.source { margin: 0; font-size: 12.5px; line-height: 1.4; color: var(--text-faint); overflow-wrap: anywhere; }
.value { margin: 0; font-size: 13px; overflow-wrap: anywhere; }
.hint { margin: 0; font-size: 12.5px; line-height: 1.4; color: var(--text-muted); }
.muted { color: var(--text-faint); }

.dot { display: inline-block; flex: none; width: 8px; height: 8px; border-radius: 50%; transform: translateY(-1px); }
.dot.missing, .dot.confirm { background: var(--attention); }
.dot.unknown { background: var(--text-faint); }
.dot.ready { background: var(--accent); }
.dot.onPage { background: var(--success); }

.link {
  align-self: flex-start; padding: 0;
  background: none; border: 0;
  color: var(--accent-text); font: 500 12.5px/1.4 'Geist Variable', ui-sans-serif, system-ui, sans-serif;
  cursor: pointer;
}
.link:hover { text-decoration: underline; }

.link:focus-visible, .btn:focus-visible, .close:focus-visible, .last-fill h3:focus-visible {
  outline: 2px solid var(--accent); outline-offset: 2px;
}
.link:focus-visible { border-radius: 4px; }

input, select, textarea {
  width: 100%; min-width: 0;
  background: var(--ground-input); color: var(--text);
  border: 1px solid var(--line-strong); border-radius: 6px;
  font: 400 13px/1.4 'Geist Variable', ui-sans-serif, system-ui, sans-serif;
  transition: border-color 120ms, box-shadow 120ms;
}
input, select { height: 34px; padding: 0 10px; }
textarea { min-height: 74px; padding: 8px 10px; resize: vertical; }
input::placeholder, textarea::placeholder { color: var(--text-faint); }
input:hover, select:hover, textarea:hover { border-color: var(--line-focus); }
input:focus, select:focus, textarea:focus {
  outline: none; border-color: var(--accent);
  box-shadow: var(--focus-glow);
}
.pair { display: flex; gap: 6px; }

.last-fill { margin-top: 16px; padding-top: 4px; }
.last-fill h3 { margin-bottom: 6px; }
.last-fill > .note { margin-bottom: 10px; }
.fill-group { margin-top: 10px; }
.fill-group h4 {
  display: flex; align-items: center; gap: 8px;
  margin: 0 0 4px;
  font-size: 12.5px; font-weight: 500; line-height: 1.4; color: var(--text-muted);
}
.fill-group h4 .n {
  margin-left: auto; font: 500 12px/1 'Geist Mono Variable', ui-monospace, 'SF Mono', monospace;
  color: var(--text-faint); font-variant-numeric: tabular-nums;
}
.fill-list { background: var(--ground-canvas); border: 1px solid var(--line); border-radius: 12px; overflow: hidden; }
.fill-list li { display: flex; flex-direction: column; gap: 1px; padding: 8px 12px; }
.fill-list li + li { border-top: 1px solid var(--line); }
.fill-list .q { flex: none; }
.fill-list .reason { font-size: 12.5px; line-height: 1.4; color: var(--text-muted); }
.fill-list .more { font-size: 12.5px; color: var(--text-faint); }

.empty { margin-top: 12px; padding: 16px; background: var(--ground-canvas); border: 1px dashed var(--line-strong); border-radius: 8px; }
.empty p { margin: 0 0 6px; }
.empty p:last-child { margin-bottom: 0; }

.report { display: flex; flex-direction: column; gap: 8px; margin-top: 14px; padding-top: 12px; border-top: 1px solid var(--line); }
.report h3 { margin: 0; font-size: 13px; font-weight: 600; line-height: 1.4; }
.report p { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--text-muted); }
.report pre {
  margin: 0; padding: 10px 12px; overflow-x: auto;
  background: var(--ground-input); border: 1px solid var(--line); border-radius: 6px;
  color: var(--text-muted); font: 400 11.5px/1.5 ui-monospace, 'SF Mono', monospace;
}
.report .check { display: flex; align-items: flex-start; gap: 8px; font-size: 12.5px; line-height: 1.4; color: var(--text-muted); cursor: pointer; }
.report .check input { flex: none; width: 15px; height: 15px; margin: 1px 0 0; padding: 0; }

@media (pointer: coarse) {
  .btn, .close { min-height: 44px; }
  .btn { height: 44px; }
  .close { width: 44px; height: 44px; }
  input, select { height: 44px; }
  .link { display: inline-flex; align-items: center; min-height: 44px; }
}
`;

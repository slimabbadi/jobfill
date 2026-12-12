import { browser } from 'wxt/browser';
import type { Panel, PanelDeps } from './panel';
import { registerLastFillOpener } from './last-fill';
import { PANEL_BRIDGE_KEY } from './panel-protocol';
import type { PanelBridge } from './panel-protocol';

/**
 * The handle the page's filler uses for the side panel. The panel's DOM, styles and field
 * editors live in `entrypoints/panel.content.ts`, which the background injects the first
 * time the popup, the toolbar or the fill toast asks to open it. Until then a page pays
 * only for this small handle.
 */
export function createPanelLoader(deps: PanelDeps) {
  let panel: Panel | null = null;
  let loading: Promise<void> | null = null;
  // Focus "Last fill" when the panel opens because the toast asked for it.
  let opened: { focusLast: boolean } | null = null;
  let destroyed = false;

  const bridge: PanelBridge = {
    deps,
    attached: false,
    attach(next) {
      if (destroyed) {
        next.destroy();
        return;
      }
      panel = next;
      bridge.attached = true;
    },
  };
  (globalThis as Record<string, unknown>)[PANEL_BRIDGE_KEY] = bridge;

  // The toast's "Review last fill" can open the panel before it has ever been loaded.
  const unregisterOpener = registerLastFillOpener(() => {
    void open(true).catch(console.error);
  });

  async function open(focusLast = false) {
    if (destroyed) return;
    opened = { focusLast: focusLast || (opened?.focusLast ?? false) };
    if (panel) {
      const focus = opened.focusLast;
      opened = null;
      panel.open(focus);
      return;
    }
    loading ??= browser.runtime.sendMessage({ type: 'panel-script' })
      .then((loaded) => {
        if (loaded !== true || !panel) throw new Error('The panel script did not load.');
        const queued = opened;
        opened = null;
        if (queued) panel.open(queued.focusLast);
      })
      .catch((error) => {
        // A later open can try again, for example after the page has loaded fully.
        loading = null;
        opened = null;
        throw error;
      });
    await loading;
  }

  return {
    setVisible(visible: boolean) {
      panel?.setVisible(visible);
    },
    open,
    refresh() {
      panel?.refresh();
    },
    get isOpen() {
      return panel?.isOpen ?? false;
    },
    destroy() {
      destroyed = true;
      unregisterOpener();
      panel?.destroy();
      panel = null;
      if ((globalThis as Record<string, unknown>)[PANEL_BRIDGE_KEY] === bridge) {
        delete (globalThis as Record<string, unknown>)[PANEL_BRIDGE_KEY];
      }
    },
  };
}

export type PanelLoader = ReturnType<typeof createPanelLoader>;

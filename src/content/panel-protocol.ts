import type { Panel, PanelDeps } from './panel';

/**
 * The filler and the panel are separate content scripts, so the panel script is injected
 * on demand. Both run in the same isolated world and meet on this global, which carries
 * the page-bound callbacks the panel needs. Nothing leaves the page or the extension.
 */
export const PANEL_BRIDGE_KEY = '__jobfillPanelBridge';

export interface PanelBridge {
  /** Read the page's fields, fill it, and open the dashboard, from the filler that owns them */
  deps: PanelDeps;
  /** Set once the panel script has built its UI; a second injection must not build another. */
  attached: boolean;
  attach(panel: Panel): void;
}

export function getPanelBridge(): PanelBridge | undefined {
  return (globalThis as Record<string, unknown>)[PANEL_BRIDGE_KEY] as PanelBridge | undefined;
}

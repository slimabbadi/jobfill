import { defineContentScript } from 'wxt/utils/define-content-script';
import { createPanel } from '@/content/panel';
import { getPanelBridge } from '@/content/panel-protocol';

/**
 * The side panel: its styles, field editors and "Last fill" summary. It is never declared
 * in the manifest. The background injects this script into the top frame the first time
 * the popup, the toolbar or the fill toast opens the panel, so ordinary pages never load it.
 */
export default defineContentScript({
  registration: 'runtime',
  matches: ['<all_urls>'],
  main() {
    const bridge = getPanelBridge();
    // No filler on this page (or a second injection): nothing to attach to.
    if (!bridge) return false;
    if (bridge.attached) return true;
    bridge.attach(createPanel(bridge.deps));
    return true;
  },
});

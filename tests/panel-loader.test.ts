import { afterEach, expect, it, vi } from 'vitest';
import type { FieldRow } from '../src/lib/fill';
import type { Panel } from '../src/content/panel';
import type { FillReport } from '../src/lib/types';

const state = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('wxt/browser', () => ({ browser: { runtime: { sendMessage: state.send } } }));

import { createPanelLoader } from '../src/content/panel-loader';
import { getPanelBridge, PANEL_BRIDGE_KEY } from '../src/content/panel-protocol';
import { clearLastFill, openLastFill, setLastFill } from '../src/content/last-fill';

/** Stands in for the panel script's real UI; records what the loader asks it to do. */
function fakePanel() {
  const calls: string[] = [];
  const panel = {
    setVisible: (visible: boolean) => calls.push(`visible:${visible}`),
    open: (focusLast = false) => calls.push(`open:${focusLast}`),
    refresh: () => calls.push('refresh'),
    isOpen: true,
    destroy: () => calls.push('destroy'),
  } as unknown as Panel;
  return { panel, calls };
}

const deps = {
  describe: () => [] as FieldRow[],
  fill: async () => ({ filled: 0, needsYou: 0 }) as FillReport,
  openDashboard: () => {},
};

afterEach(() => {
  clearLastFill();
  delete (globalThis as Record<string, unknown>)[PANEL_BRIDGE_KEY];
  state.send.mockReset();
});

it('injects the panel once, then opens it after it attaches', async () => {
  const { panel, calls } = fakePanel();
  // The real injection attaches while executeScript is still running, before it resolves.
  state.send.mockImplementation(async () => {
    getPanelBridge()!.attach(panel);
    return true;
  });
  const loader = createPanelLoader(deps);

  await loader.open();
  expect(state.send).toHaveBeenCalledExactlyOnceWith({ type: 'panel-script' });
  expect(calls).toEqual(['open:false']);

  await loader.open(true);
  expect(state.send).toHaveBeenCalledTimes(1);
  expect(calls).toEqual(['open:false', 'open:true']);

  loader.destroy();
  expect(calls).toEqual(['open:false', 'open:true', 'destroy']);
});

it('opens at "Last fill" before the panel has ever loaded, and stops after destroy', async () => {
  const { panel, calls } = fakePanel();
  state.send.mockImplementation(async () => {
    getPanelBridge()!.attach(panel);
    return true;
  });
  setLastFill({ filled: 1, needsYou: 0 });

  const loader = createPanelLoader(deps);
  expect(openLastFill()).toBe(true);
  await vi.waitFor(() => expect(calls).toEqual(['open:true']));

  loader.destroy();
  expect(getPanelBridge()).toBeUndefined();
  await loader.open();
  expect(state.send).toHaveBeenCalledTimes(1);
});

it('reports a failed injection so the popup can say the panel did not open', async () => {
  state.send.mockRejectedValue(new Error('no tab'));
  const loader = createPanelLoader(deps);
  await expect(loader.open()).rejects.toThrow('no tab');
});

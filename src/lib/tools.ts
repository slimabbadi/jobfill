import { browser } from 'wxt/browser';

export const TOOLS = {
  linkedinHighlighter: {
    id: 'linkedin-highlighter',
    name: 'LinkedIn job highlighter',
    description: 'Marks LinkedIn jobs you’ve applied to or been rejected from.',
    defaultEnabled: false,
  },
} as const;

export type Tool = (typeof TOOLS)[keyof typeof TOOLS];

const storageKey = (tool: Tool) => `tool:${tool.id}`;
const enabledValue = (tool: Tool, value: unknown) =>
  typeof value === 'boolean' ? value : tool.defaultEnabled;

export async function getToolEnabled(tool: Tool): Promise<boolean> {
  const key = storageKey(tool);
  const values = await browser.storage.local.get(key);
  return enabledValue(tool, values[key]);
}

export async function setToolEnabled(tool: Tool, enabled: boolean): Promise<void> {
  await browser.storage.local.set({ [storageKey(tool)]: enabled });
}

export function watchToolEnabled(tool: Tool, onValue: (enabled: boolean) => void, onError?: () => void): () => void {
  const key = storageKey(tool);
  let awaitingInitialValue = true;
  const onChange: Parameters<typeof browser.storage.onChanged.addListener>[0] = (changes, area) => {
    if (area !== 'local' || !changes[key]) return;
    awaitingInitialValue = false;
    onValue(enabledValue(tool, changes[key].newValue));
  };
  browser.storage.onChanged.addListener(onChange);
  void getToolEnabled(tool).then(
    (enabled) => { if (awaitingInitialValue) onValue(enabled); },
    () => { if (awaitingInitialValue) onError?.(); },
  );
  return () => {
    awaitingInitialValue = false;
    browser.storage.onChanged.removeListener(onChange);
  };
}

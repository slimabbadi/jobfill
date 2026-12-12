import { act, type ReactElement } from 'react';
import { createRoot } from 'react-dom/client';

// React only treats `act` as the test scheduler when this is set; jsdom has no runner to do it.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * A tiny DOM harness for the client components' flows: mount, type, click, submit, rerender.
 * jsdom is the test environment; React's own `act` flushes the updates an interaction causes.
 */
export async function mount(element: ReactElement) {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(element);
  });
  return {
    container,
    rerender: (next: ReactElement) => act(async () => {
      root.render(next);
    }),
    unmount: () => act(async () => root.unmount()),
  };
}

/** The first element whose trimmed text is exactly this, when the test does not need it to exist. */
export function maybeByText(container: ParentNode, text: string): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('button, summary, p, h2, h3, h4, span, label, legend')]
    .find((element) => element.textContent?.trim() === text);
}

export const buttons = (container: ParentNode) => [...container.querySelectorAll<HTMLButtonElement>('button')];

export async function click(element: Element, options: MouseEventInit = {}) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...options }));
  });
}

/** Sets a controlled field's value the way typing does, through the DOM's own setter. */
export async function type(field: HTMLInputElement | HTMLTextAreaElement, value: string) {
  await act(async () => {
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

/** Submits a form whose action is a React action, and lets the answered action land. */
export async function submit(form: HTMLFormElement) {
  await act(async () => {
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/** Lets updates started outside an interaction (a transition) finish. */
export async function settle() {
  await act(async () => {
    await Promise.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

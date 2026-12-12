// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { FollowUpTemplatesForm } from '@/components/follow-up-templates';
import { DEFAULT_FOLLOW_UP_TEMPLATES } from '@/lib/templates';
import { mount, submit, type } from './fixtures/dom';

const saveAction = vi.hoisted(() => vi.fn());

vi.mock('@/lib/actions', () => ({ saveTemplatesAction: saveAction }));

const languages = (container: HTMLElement) => [...container.querySelectorAll('fieldset')];

beforeEach(() => {
  saveAction.mockReset();
});

afterEach(() => {
  document.body.innerHTML = '';
});

describe('editing the follow-up templates', () => {
  it('keeps what the owner typed when the save is refused, and shows what to fix', async () => {
    saveAction.mockResolvedValueOnce({
      ok: false,
      message: 'Check the highlighted template fields.',
      issues: { 'de.subject': 'Keep this line to 200 characters or fewer.' },
    });
    const { container } = await mount(createElement(FollowUpTemplatesForm, { initial: DEFAULT_FOLLOW_UP_TEMPLATES }));
    const [german] = languages(container);

    await type(german!.querySelector('input')!, 'Rückfrage, neu formuliert');
    await submit(container.querySelector('form')!);

    expect(german!.querySelector('input')!.value).toBe('Rückfrage, neu formuliert');
    expect(container.textContent).toContain('Check the highlighted template fields.');
    expect(container.textContent).toContain('Keep this line to 200 characters or fewer.');
    expect(german!.querySelector('input')!.getAttribute('aria-invalid')).toBe('true');
  });

  it('shows exactly what was stored after a save', async () => {
    const stored = {
      de: { subject: 'Rückfrage', body: 'Guten Tag.' },
      en: { subject: 'Following up', body: 'Hello.' },
    };
    saveAction.mockResolvedValueOnce({ ok: true, value: stored });
    const { container } = await mount(createElement(FollowUpTemplatesForm, { initial: DEFAULT_FOLLOW_UP_TEMPLATES }));

    await submit(container.querySelector('form')!);

    const [german, english] = languages(container);
    expect(container.textContent).toContain('Saved.');
    expect(german!.querySelector('input')!.value).toBe('Rückfrage');
    expect(german!.querySelector('textarea')!.value).toBe('Guten Tag.');
    expect(english!.querySelector('input')!.value).toBe('Following up');
  });
});

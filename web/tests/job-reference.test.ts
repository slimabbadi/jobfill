// @vitest-environment jsdom
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { JobReferencePanel } from '@/components/job-reference';
import { buttons, click, mount, maybeByText } from './fixtures/dom';
import {
  EMPTY_JOB_REFERENCE,
  JOB_REFERENCE_LIMITS,
  MAX_SUBMITTED_CONTACTS,
  hasJobReference,
  mailtoHref,
  parseJobReference,
} from '@/lib/job-reference';
import type { JobReference } from '@/lib/job-reference';

const contact = (over: Partial<{ name: string; role: string; email: string }> = {}) => ({ name: '', role: '', email: '', ...over });
const value = (over: Partial<{ description: string; contacts: ReturnType<typeof contact>[] }> = {}) => ({
  description: '',
  contacts: [],
  ...over,
});
const parse = (input: unknown) => parseJobReference(input);

describe('saved posting text and contacts', () => {
  it('accepts an empty job, because clearing both is a valid save', () => {
    expect(parse(value())).toEqual({ ok: true, value: { description: '', contacts: [] } });
    expect(hasJobReference(value())).toBe(false);
  });

  it('saves a description with no contacts and contacts with no description', () => {
    expect(parse(value({ description: 'We are hiring.' }))).toEqual({
      ok: true,
      value: { description: 'We are hiring.', contacts: [] },
    });
    expect(parse(value({ contacts: [contact({ name: 'Anna Weber' })] }))).toEqual({
      ok: true,
      value: { description: '', contacts: [{ name: 'Anna Weber', role: '', email: '' }] },
    });
    expect(hasJobReference(value({ description: '   ' }))).toBe(false);
    expect(hasJobReference(value({ contacts: [contact({ email: 'anna@example.de' })] }))).toBe(true);
  });

  it('keeps plain text verbatim: line breaks, markup characters and trailing spaces are not rewritten', () => {
    const description = '  <b>Senior Engineer</b>\n\nSalary: 80k & up  ';
    expect(parse(value({ description }))).toEqual({ ok: true, value: { description, contacts: [] } });
  });

  it('normalizes Windows line endings and treats a whitespace-only description as cleared', () => {
    expect(parse(value({ description: 'one\r\ntwo\rthree' }))).toEqual({
      ok: true,
      value: { description: 'one\ntwo\nthree', contacts: [] },
    });
    expect(parse(value({ description: ' \n\t ' }))).toEqual({ ok: true, value: { description: '', contacts: [] } });
  });

  it('refuses an invisible character rather than storing a description that hides text', () => {
    const result = parse(value({ description: 'Software\u0000 Engineer' }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.description).toMatch(/invisible characters/i);
  });

  it('names an over-long description and keeps no truncated value', () => {
    const description = 'a'.repeat(JOB_REFERENCE_LIMITS.description + 1);
    const result = parse(value({ description }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.description).toContain('20,001 characters');
    expect(result.issues.description).toContain('20,000 or fewer');
    expect(result).not.toHaveProperty('value');
  });

  it('trims contact fields, drops untouched rows, and keeps one blank row from failing the save', () => {
    expect(parse(value({
      contacts: [
        contact({ name: '  Anna Weber ', role: ' Recruiter ', email: ' anna@example.de ' }),
        contact(),
        contact({ name: 'Jonas' }),
      ],
    }))).toEqual({
      ok: true,
      value: {
        description: '',
        contacts: [
          { name: 'Anna Weber', role: 'Recruiter', email: 'anna@example.de' },
          { name: 'Jonas', role: '', email: '' },
        ],
      },
    });
  });

  it('accepts a name alone or an email alone, but not a role with no way to reach or name the person', () => {
    expect(parse(value({ contacts: [contact({ name: 'Anna' })] })).ok).toBe(true);
    expect(parse(value({ contacts: [contact({ email: 'anna@example.de' })] })).ok).toBe(true);

    const result = parse(value({ contacts: [contact({ role: 'Technical recruiter' })] }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues['contacts.0']).toBe('Add a name or an email for this contact.');
    expect(result.message).toBe('Add a name or an email for this contact.');
  });

  it('reports an unknown email against the row and field that holds it', () => {
    const result = parse(value({ contacts: [contact({ name: 'Anna' }), contact({ name: 'Jonas', email: 'jonas@' })] }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues['contacts.1.email']).toBe('Check the email address.');
    expect(result.message).toBe('Check the email address.');
  });

  it.each(['anna@example.de', 'müller@example.de', 'anna+jobs@example.de', 'a.b@sub.example.co.uk'])('accepts %s', (email) => {
    expect(parse(value({ contacts: [contact({ name: 'Anna', email })] })).ok).toBe(true);
  });

  it.each(['anna@example', 'anna example@example.de', 'anna@example.de\nbcc@example.de', 'ann@example.'])('refuses %j', (email) => {
    expect(parse(value({ contacts: [contact({ name: 'Anna', email })] })).ok).toBe(false);
  });

  it('counts only filled contacts against the limit', () => {
    const filled = Array.from({ length: JOB_REFERENCE_LIMITS.contacts }, (_, index) => contact({ name: `Contact ${index}` }));
    const blanks = Array.from({ length: JOB_REFERENCE_LIMITS.contacts }, () => contact());
    expect(parse(value({ contacts: [...filled, ...blanks] })).ok).toBe(true);

    const result = parse(value({ contacts: [...filled, contact({ name: 'One too many' })] }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.contacts).toBe(`Add up to ${JOB_REFERENCE_LIMITS.contacts} contacts.`);
  });

  it('bounds the raw row count before dropping blanks', () => {
    const blanks = Array.from({ length: MAX_SUBMITTED_CONTACTS + 1 }, () => contact());
    const result = parse(value({ contacts: blanks }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues.contacts).toBe('That is too many contacts to save.');
  });

  it('refuses contact fields that are over their limit instead of cutting them', () => {
    const result = parse(value({
      contacts: [contact({ name: 'n'.repeat(JOB_REFERENCE_LIMITS.name + 1), role: 'r'.repeat(JOB_REFERENCE_LIMITS.role + 1) })],
    }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues['contacts.0.name']).toContain('120 characters');
    expect(result.issues['contacts.0.role']).toContain('120 characters');
  });

  it('strips unknown keys so only the typed value can reach the database', () => {
    const parsed = parse({ ...value({ description: 'Hi' }), notes: 'secret', contacts: [{ ...contact({ name: 'Anna' }), phone: '123' }] });
    expect(parsed).toEqual({
      ok: true,
      value: { description: 'Hi', contacts: [{ name: 'Anna', role: '', email: '' }] },
    });
  });

  it('rejects input that is not a value at all, without throwing', () => {
    for (const input of [null, 'text', 42, undefined]) {
      const result = parse(input);
      expect(result.ok).toBe(false);
      if (result.ok) continue;
      expect(result.issues.form).toBeTruthy();
      expect(result.message).toBeTruthy();
    }
  });

  it('is idempotent: saving a parsed value again changes nothing', () => {
    const first = parse(value({ description: 'Role\nDetails', contacts: [contact({ name: ' Anna ', email: 'anna@example.de' }), contact()] }));
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(parse(first.value)).toEqual(first);
  });

  it('shares one empty value for jobs with nothing saved', () => {
    expect(EMPTY_JOB_REFERENCE).toEqual({ description: '', contacts: [] });
  });
});

describe('panel read view', () => {
  const render = (initialValue: JobReference | null) => renderToStaticMarkup(createElement(JobReferencePanel, {
    jobId: 'job-1',
    initialValue,
    save: async () => ({ ok: true as const, value: EMPTY_JOB_REFERENCE }),
  }));

  it('invites the first details without scraping anything', () => {
    const html = render(null);
    expect(html).toContain('Posting &amp; contacts');
    expect(html).toContain('Add details');
    expect(html).toContain('Paste the posting and add the people you talk to.');
    expect(html).not.toContain('mailto:');
  });

  it('shows the description as text and links only the contact email', () => {
    const html = render({
      description: '<b>Senior Engineer</b>\nRemote',
      contacts: [{ name: 'Anna Weber', role: 'Technical recruiter', email: 'anna+jobs@example.de' }],
    });
    expect(html).toContain('&lt;b&gt;Senior Engineer&lt;/b&gt;\nRemote');
    expect(html).toContain('Technical recruiter');
    expect(html).toContain('mailto:anna%2Bjobs%40example.de');
    expect(html).toContain('Edit');
    expect(html).not.toContain('No contacts saved');
  });

  it('keeps the empty half visible when only contacts are saved', () => {
    const html = render({ description: '', contacts: [{ name: 'Anna', role: '', email: '' }] });
    expect(html).toContain('No description saved.');
    expect(html).toContain('Anna');
  });
});

describe('the posting-paste shortcut', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const synced = 'Senior Engineer\n\nWe build things. Ask about on-call.';
  const panel = (initialValue: JobReference | null, syncedPostingText: string) => {
    const save = vi.fn(async () => ({ ok: true as const, value: EMPTY_JOB_REFERENCE }));
    return mount(createElement(JobReferencePanel, { jobId: 'job-1', initialValue, syncedPostingText, save }))
      .then((mounted) => ({ ...mounted, save }));
  };
  const openEditor = async (container: HTMLElement) => {
    await click(buttons(container).find((button) => ['Add details', 'Edit'].includes(button.textContent ?? ''))!);
  };
  const description = (container: HTMLElement) => container.querySelector('textarea')!;

  it('previews the posting text the extension saved, without changing the field', async () => {
    const { container, save } = await panel(null, synced);
    await openEditor(container);
    await click(buttons(container).find((button) => button.textContent === 'Use posting text from Jobfill')!);

    expect(container.textContent).toContain('We build things. Ask about on-call.');
    expect(container.textContent).toContain(`${synced.trim().length} characters`);
    expect(maybeByText(container, 'Replace')).toBeTruthy();
    expect(maybeByText(container, 'Merge')).toBeTruthy();
    // Looking is not saving.
    expect(description(container).value).toBe('');
    expect(save).not.toHaveBeenCalled();
  });

  it('replaces the description only when Replace is chosen', async () => {
    const { container } = await panel({ description: 'My own notes', contacts: [] }, synced);
    await openEditor(container);
    await click(buttons(container).find((button) => button.textContent === 'Use posting text from Jobfill')!);
    expect(description(container).value).toBe('My own notes');

    await click(buttons(container).find((button) => button.textContent === 'Replace')!);
    expect(description(container).value).toBe(synced.trim());
  });

  it('merges the posting text below what the owner already wrote', async () => {
    const { container } = await panel({ description: 'My own notes', contacts: [] }, synced);
    await openEditor(container);
    await click(buttons(container).find((button) => button.textContent === 'Use posting text from Jobfill')!);
    await click(buttons(container).find((button) => button.textContent === 'Merge')!);

    expect(description(container).value).toBe(`My own notes\n\n${synced.trim()}`);
  });

  it('leaves the description alone when the preview is cancelled', async () => {
    const { container } = await panel(null, synced);
    await openEditor(container);
    await click(buttons(container).find((button) => button.textContent === 'Use posting text from Jobfill')!);
    await click(buttons(container).find((button) => button.textContent === 'Cancel')!);

    expect(description(container).value).toBe('');
    expect(maybeByText(container, 'Replace')).toBeUndefined();
  });

  it('says where to paste the text when the extension has none', async () => {
    const { container } = await panel(null, '');
    await openEditor(container);
    await click(buttons(container).find((button) => button.textContent === 'Use posting text from Jobfill')!);

    expect(container.textContent).toContain('No posting text is saved with this job in Jobfill.');
    expect(container.textContent).toContain('open Applications');
    expect(container.textContent).toContain('paste the posting into Posting text and save');
    expect(maybeByText(container, 'Replace')).toBeUndefined();
    expect(maybeByText(container, 'Merge')).toBeUndefined();
  });
});

describe('contact links', () => {
  it('makes a mail draft link from a valid address', () => {
    expect(mailtoHref('anna@example.de')).toBe('mailto:anna%40example.de');
    expect(mailtoHref(' anna+jobs@example.de ')).toBe('mailto:anna%2Bjobs%40example.de');
  });

  it('encodes characters that could otherwise add mail fields', () => {
    const href = mailtoHref('a?subject=Hired&to=evil@example.de');
    expect(href).toContain('%3Fsubject%3DHired%26to%3D');
    expect(href).not.toContain('?subject=');
  });

  it('makes no link for an address a browser should not open', () => {
    for (const email of ['', '  ', 'anna@example', 'two words@example.de', 'anna@example.de\nbcc@example.de', 'x'.repeat(250) + '@example.de']) {
      expect(mailtoHref(email)).toBeNull();
    }
  });
});

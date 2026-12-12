// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { InterviewPrep } from '@/components/interview-prep';
import type { PrepInterview, PrepNoteView } from '@/components/interview-prep';
import { DEFAULT_FOLLOW_UP_TEMPLATES } from '@/lib/templates';
import { buttons, click, maybeByText, mount, settle, submit, type } from './fixtures/dom';

const addAction = vi.hoisted(() => vi.fn());
const saveAction = vi.hoisted(() => vi.fn());
const deleteAction = vi.hoisted(() => vi.fn());

vi.mock('@/lib/actions', () => ({
  addPrepNoteAction: addAction,
  savePrepNoteAction: saveAction,
  deletePrepNoteAction: deleteAction,
}));

const interview: PrepInterview = {
  id: 'interview-1',
  day: '2026-12-15',
  time: '14:30',
  notes: '',
  done: false,
  label: 'Interview at 14:30',
  when: 'Tue 15 Dec',
};
const note = (id: string, notes: string): PrepNoteView => ({ id, notes, questions: '', when: '12 Dec 2026, 10:00' });

const props = {
  jobId: 'job-1',
  company: 'Acme GmbH',
  role: 'Senior Engineer',
  link: 'https://acme.de/jobs/1',
  location: 'Berlin',
  posting: 'We are hiring a senior engineer.',
  templates: DEFAULT_FOLLOW_UP_TEMPLATES,
  timeZone: 'Europe/Berlin',
};

const render = (over: Partial<Parameters<typeof InterviewPrep>[0]> = {}) =>
  mount(createElement(InterviewPrep, { ...props, interviews: [], notes: [], ...over }));

const fieldFor = (container: HTMLElement, label: string) => {
  const wrapper = [...container.querySelectorAll('label')].find((element) => {
    const first = element.firstElementChild;
    return first?.tagName === 'SPAN' && first.textContent?.trim() === label;
  });
  const element = wrapper?.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
  if (!element) throw new Error(`No field under “${label}”.`);
  return element;
};

beforeEach(() => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  addAction.mockReset();
  saveAction.mockReset();
  deleteAction.mockReset();
});

afterEach(() => {
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('the prep view’s calendar export', () => {
  it('is not offered at all for a job with no scheduled interview', async () => {
    const { container } = await render();

    expect(container.textContent).toContain('No interview is scheduled');
    expect(buttons(container).filter((button) => button.textContent === 'Export .ics')).toEqual([]);
    // The rest of the preparation still works without one.
    expect(maybeByText(container, 'Your notes')).toBeTruthy();
    expect(fieldFor(container, 'Notes')).toBeTruthy();
  });

  it('offers the editable event form once an interview exists', async () => {
    const { container } = await render({ interviews: [interview] });
    const exportButton = buttons(container).find((button) => button.textContent === 'Export .ics')!;
    expect(exportButton).toBeTruthy();
    expect(maybeByText(container, 'Download .ics')).toBeUndefined();

    await click(exportButton);

    expect(maybeByText(container, 'Download .ics')).toBeTruthy();
    expect(fieldFor(container, 'Event title')).toHaveProperty('value', 'Interview for Senior Engineer at Acme GmbH');
    expect(fieldFor(container, 'Location')).toHaveProperty('value', 'Berlin');
  });
});

describe('the prep view’s notes', () => {
  it('keeps a typed note when the server refuses it, and clears it after a save', async () => {
    addAction.mockResolvedValueOnce({ message: 'Write a note or a question first.' });
    const { container } = await render();
    const form = container.querySelector('form')!;
    const notes = fieldFor(container, 'Notes');

    await type(notes, 'Ask about on-call');
    await submit(form);

    expect(container.textContent).toContain('Write a note or a question first.');
    expect(fieldFor(container, 'Notes')).toHaveProperty('value', 'Ask about on-call');

    addAction.mockResolvedValueOnce({ message: 'Saved.' });
    await submit(form);
    expect(fieldFor(container, 'Notes')).toHaveProperty('value', '');
  });

  it('does not clear an unsaved draft when another note is deleted', async () => {
    deleteAction.mockResolvedValue(undefined);
    const { container, rerender } = await render({ notes: [note('n1', 'First round'), note('n2', 'Second round')] });

    await type(fieldFor(container, 'Notes'), 'Draft for the next interview');
    const deletes = buttons(container).filter((button) => button.textContent === 'Delete');
    expect(deletes).toHaveLength(2);
    await click(deletes[1]!);
    await settle();

    // The server page comes back with one note fewer, as it would after the delete.
    await rerender(createElement(InterviewPrep, { ...props, interviews: [], notes: [note('n1', 'First round')] }));

    expect(fieldFor(container, 'Notes')).toHaveProperty('value', 'Draft for the next interview');
    expect(document.body.textContent).not.toContain('Second round');
  });

  it('asks before an edited draft is replaced by another language', async () => {
    const { container } = await render();
    const confirm = vi.mocked(window.confirm);

    await click(buttons(container).find((button) => button.textContent === 'Deutsch')!);
    const message = fieldFor(container, 'Message');
    const germanSubject = fieldFor(container, 'Subject');
    expect(germanSubject).toHaveProperty('value', 'Rückfrage zu meiner Bewerbung als Senior Engineer bei Acme GmbH');

    await type(message, 'Edited by me');
    confirm.mockReturnValueOnce(false);
    await click(buttons(container).find((button) => button.textContent === 'English')!);

    expect(confirm).toHaveBeenCalledWith('Replace the message you edited with the English template?');
    expect(fieldFor(container, 'Message')).toHaveProperty('value', 'Edited by me');
    expect(fieldFor(container, 'Subject')).toHaveProperty('value', germanSubject.value);

    confirm.mockReturnValueOnce(true);
    await click(buttons(container).find((button) => button.textContent === 'English')!);
    expect(fieldFor(container, 'Subject')).toHaveProperty('value', 'Following up on my application for Senior Engineer at Acme GmbH');
    expect(fieldFor(container, 'Message')).toHaveProperty('value', expect.stringContaining('Hello,'));
  });

  it('keeps an edited note when its save is refused', async () => {
    saveAction.mockResolvedValueOnce({ message: 'Write a note or a question first.' });
    const { container } = await render({ notes: [note('n1', 'First round')] });

    await click(buttons(container).find((button) => button.textContent === 'Edit')!);
    const editForm = [...container.querySelectorAll('form')].find((form) => form.textContent?.includes('Save changes'))!;
    const notes = editForm.querySelector('textarea')!;
    await type(notes, 'Edited round');
    await submit(editForm);

    expect(container.textContent).toContain('Write a note or a question first.');
    expect(editForm.querySelector('textarea')).toHaveProperty('value', 'Edited round');
  });
});

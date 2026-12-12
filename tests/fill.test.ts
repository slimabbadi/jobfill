import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement, useState } from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import fc from 'fast-check';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureAnswers, captureFormState, collectTargets, describePage, documentFor, fillPage, looksLikeApplication, restoreFormState, useFlow } from '../src/lib/fill';
import { classify, COUNTED_PROFILE_FIELDS, OPTIONAL_PROFILE_KEYS, PROFILE_FIELDS, profileCompleteness, SENSITIVE_PROFILE_KEYS } from '../src/lib/fields';
import { summariseFill } from '../src/content/last-fill';
import { confirmUpload } from '../src/content/upload-confirm';
import type { FillData } from '../src/lib/types';
import { workdayFlow } from '../src/lib/workday-flow';
import { workdayFixture } from './workday-fixture';

const opts = { isVisible: () => true, optionTimeoutMs: 50 };

const resume = { name: 'cv.pdf', type: 'application/pdf', size: 8, dataUrl: 'data:application/pdf;base64,JVBERi0xLjQK' };

/**
 * jsdom has no DataTransfer and won't accept a plain array for input.files. Give the
 * engine a working stand-in so upload attachment is testable here.
 */
class TestDataTransfer {
  files: File[] = [];
  items = { add: (file: File) => { this.files = [...this.files, file]; } };
}
const filesDescriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'files')!;

beforeAll(() => {
  vi.stubGlobal('DataTransfer', TestDataTransfer);
  Object.defineProperty(HTMLInputElement.prototype, 'files', {
    configurable: true,
    get(this: HTMLInputElement & { attachedFiles?: File[] }) {
      return this.attachedFiles ?? filesDescriptor.get!.call(this);
    },
    set(this: HTMLInputElement & { attachedFiles?: File[] }, value: File[]) {
      this.attachedFiles = value;
    },
  });
});
afterAll(() => {
  vi.unstubAllGlobals();
  Object.defineProperty(HTMLInputElement.prototype, 'files', filesDescriptor);
});

function load(name: string) {
  document.body.innerHTML = readFileSync(join(__dirname, 'fixtures', name), 'utf8');
}

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const selectedText = (sel: string) => $<HTMLSelectElement>(sel).selectedOptions[0]?.text;

const data: FillData = {
  profile: {
    firstName: 'Ada',
    lastName: 'Lovelace',
    email: 'ada@example.com',
    phone: '+44 20 7946 0000',
    location: 'London, United Kingdom',
    linkedin: 'https://linkedin.com/in/ada',
    github: 'https://github.com/ada',
    portfolio: 'https://ada.dev',
    currentCompany: 'Analytical Engines Ltd',
    currentTitle: 'Principal Engineer',
    salary: '75000',
    noticePeriod: '3 months',
    workAuthorized: 'yes',
    needsSponsorship: 'no',
    willingToRelocate: 'yes',
    gender: 'female',
    veteran: 'no',
    disability: 'decline',
  },
  answers: [
    { id: '1', question: 'How did you hear about this job?', answer: 'LinkedIn', updatedAt: 0 },
    { id: '2', question: 'How did you hear about this opportunity? (select all that apply)', answer: 'LinkedIn', updatedAt: 0 },
    { id: '3', question: 'How did you hear about us?', answer: 'LinkedIn', updatedAt: 0 },
  ],
  overwrite: false,
};

describe('Greenhouse-style form', () => {
  beforeEach(() => load('greenhouse.html'));

  it('is recognised as an application', () => {
    expect(looksLikeApplication(document, opts)).toBe(true);
  });

  it('fills profile fields, dropdowns and saved answers', async () => {
    const report = await fillPage(document, data, opts);

    expect($<HTMLInputElement>('#first_name').value).toBe('Ada');
    expect($<HTMLInputElement>('#last_name').value).toBe('Lovelace');
    expect($<HTMLInputElement>('#email').value).toBe('ada@example.com');
    expect($<HTMLInputElement>('#phone').value).toBe('+44 20 7946 0000');
    expect($<HTMLInputElement>('#q1').value).toBe('https://linkedin.com/in/ada');
    expect($<HTMLInputElement>('#q2').value).toBe('https://ada.dev');
    expect(selectedText('#q3')).toBe('Yes');
    expect(selectedText('#q4')).toBe('No');
    expect($<HTMLInputElement>('#q5').value).toBe('LinkedIn');
    expect(selectedText('#gender')).toBe('Female');
    expect(selectedText('#veteran')).toBe('I am not a protected veteran');
    expect(selectedText('#disability')).toBe('I do not want to answer');
    expect(report.filled).toBe(12);
  });

  it('leaves pre-filled values and open questions alone, and flags required blanks', async () => {
    const report = await fillPage(document, data, opts);
    expect($<HTMLInputElement>('#q7').value).toBe('PREFILLED');
    expect($<HTMLTextAreaElement>('#q6').value).toBe('');
    expect(report.needsYou).toBe(1);
  });

  it('does not fill a field the profile covers but left blank', async () => {
    await fillPage(document, { ...data, profile: { ...data.profile, phone: '' } }, opts);
    expect($<HTMLInputElement>('#phone').value).toBe('');
  });

  it('captures answers to questions the profile does not cover', async () => {
    await fillPage(document, data, opts);
    $<HTMLTextAreaElement>('#q6').value = 'Because payments are fun.';
    const captured = captureAnswers(document, opts);
    expect(captured).toContainEqual({
      question: expect.stringMatching(/^Why do you want to work at Stripe/),
      answer: 'Because payments are fun.',
    });
    expect(captured.some((c) => c.question.startsWith('First Name'))).toBe(false);
  });
});

describe('Lever-style form', () => {
  beforeEach(() => load('lever.html'));

  it('reads labels from sibling containers and fills radios', async () => {
    await fillPage(document, data, opts);
    expect($<HTMLInputElement>('input[name="name"]').value).toBe('Ada Lovelace');
    expect($<HTMLInputElement>('input[name="email"]').value).toBe('ada@example.com');
    expect($<HTMLInputElement>('input[name="org"]').value).toBe('Analytical Engines Ltd');
    expect($<HTMLInputElement>('input[name="urls[GitHub]"]').value).toBe('https://github.com/ada');
    expect($<HTMLInputElement>('input[name="cards[abc][field0]"][value="Yes"]').checked).toBe(true);
  });

  it('remembers a radio answer and reuses it on the next form', async () => {
    $<HTMLInputElement>('input[value="CET"]').click();
    const captured = captureAnswers(document, opts);
    expect(captured).toContainEqual({ question: 'Which time zone do you work in?', answer: 'CET' });

    load('lever.html');
    const answers = captured.map((c, i) => ({ id: String(i), ...c, updatedAt: 0 }));
    await fillPage(document, { ...data, answers }, opts);
    expect($<HTMLInputElement>('input[value="CET"]').checked).toBe(true);
  });
});

describe('Ashby-style form', () => {
  beforeEach(() => load('ashby.html'));

  it('is recognised as an application', () => {
    expect(looksLikeApplication(document, opts)).toBe(true);
  });

  it('fills profile fields, location, radios and a saved checkbox answer', async () => {
    const report = await fillPage(document, data, opts);

    expect($<HTMLInputElement>('#full-name').value).toBe('Ada Lovelace');
    expect($<HTMLInputElement>('#preferred-name').value).toBe('Ada');
    expect($<HTMLInputElement>('#email').value).toBe('ada@example.com');
    expect($<HTMLInputElement>('#phone').value).toBe('+44 20 7946 0000');
    expect($<HTMLInputElement>('#linkedin').value).toBe('https://linkedin.com/in/ada');
    expect($<HTMLInputElement>('#company').value).toBe('Analytical Engines Ltd');
    expect($<HTMLInputElement>('#job-title').value).toBe('Principal Engineer');
    expect($<HTMLInputElement>('#salary').value).toBe('75000');
    expect($<HTMLInputElement>('#location').value).toBe('London, United Kingdom');
    expect($<HTMLInputElement>('input[name="work-authorization"][value="yes"]').checked).toBe(true);
    expect($<HTMLInputElement>('input[name="hear-about"][value="linkedin"]').checked).toBe(true);
    expect(report.filled).toBe(11);
  });

  it('detects the resume upload field and flags the required open question', async () => {
    const targets = collectTargets(document, opts);
    const resume = targets.find((t) => t.el.id === 'resume')!;
    expect(documentFor(resume, targets)).toBe('resume');

    const report = await fillPage(document, data, opts);
    expect($<HTMLTextAreaElement>('#open-question').value).toBe('');
    expect(report.needsYou).toBe(1);
  });
});

describe('fill report', () => {
  it('lists each changed field with its label and source, in page order', async () => {
    load('greenhouse.html');
    const report = await fillPage(document, data, opts);
    const fields = report.fields ?? [];

    expect(fields.filter((field) => field.outcome === 'filled')).toHaveLength(report.filled);
    expect(fields).toContainEqual({
      label: 'First Name',
      outcome: 'filled',
      source: { kind: 'profile', key: 'firstName' },
    });
    expect(fields).toContainEqual({
      label: 'How did you hear about this job?',
      outcome: 'filled',
      source: { kind: 'answer' },
    });
    expect(fields[0]?.label).toBe('First Name');
    // No field values, page text or option lists in the result.
    expect(fields.every((field) => !('value' in field) && !('pageValue' in field))).toBe(true);
  });

  it('names the company a saved answer was learned from', async () => {
    load('greenhouse.html');
    const answers = [{ id: '1', question: 'How did you hear about this job?', answer: 'LinkedIn', learnedFrom: 'Acme GmbH', updatedAt: 0 }];
    const report = await fillPage(document, { ...data, answers }, opts);
    expect(report.fields?.find((field) => field.label === 'How did you hear about this job?')?.source)
      .toEqual({ kind: 'answer', learnedFrom: 'Acme GmbH' });
  });

  it('reports a pre-filled field as left alone rather than filled', async () => {
    load('greenhouse.html');
    $<HTMLInputElement>('#first_name').value = 'Grace';
    const report = await fillPage(document, data, opts);
    const fields = report.fields ?? [];

    expect($<HTMLInputElement>('#first_name').value).toBe('Grace');
    expect(fields.find((field) => field.label === 'First Name')).toEqual({
      label: 'First Name',
      outcome: 'leftAlone',
      reason: 'Already filled on the page.',
      source: { kind: 'profile', key: 'firstName' },
    });
    expect(fields.filter((field) => field.outcome === 'filled')).toHaveLength(report.filled);
  });

  it('reports a failed combobox with a plain-language reason', async () => {
    document.body.innerHTML = `
      <form>
        <label for="team">Which team do you prefer?</label>
        <input id="team" role="combobox" aria-controls="teams">
        <ul id="teams" role="listbox"></ul>
      </form>`;
    const answers = [{ id: '1', question: 'Which team do you prefer?', answer: 'Platform', updatedAt: 0 }];
    const report = await fillPage(document, { ...data, profile: {}, answers }, opts);
    const field = report.fields?.find((entry) => entry.label === 'Which team do you prefer?');

    expect(field).toMatchObject({ outcome: 'failed', source: { kind: 'answer' } });
    expect(field?.reason).toMatch(/matching option/);
    expect(report.filled).toBe(0);
  });
});

describe('upload confirmation', () => {
  const fileData: FillData = { ...data, profile: { email: 'ada@example.com' }, resume };
  afterEach(() => document.documentElement.removeAttribute('lang'));

  function ambiguousForm(label: string) {
    document.body.innerHTML = `
      <form>
        <label for="email">Email</label><input id="email" type="email">
        <div>${label ? `<label for="attachment">${label}</label>` : ''}<input id="attachment" type="file"></div>
      </form>`;
    return $<HTMLInputElement>('#attachment');
  }

  const upload = (report: Awaited<ReturnType<typeof fillPage>>) =>
    report.fields?.find((field) => field.source.kind === 'resume' || field.source.kind === 'coverLetter');

  it('leaves a single unlabelled upload empty and reports it as awaiting confirmation', async () => {
    const input = ambiguousForm('');
    const report = await fillPage(document, fileData, opts);

    expect(upload(report)).toMatchObject({ label: 'File upload', outcome: 'awaitingConfirmation', source: { kind: 'resume' } });
    expect(input.files).toHaveLength(0);
    // The upload does not count as filled; only the email was.
    expect(report.filled).toBe(1);
    expect(report.fields?.filter((field) => field.outcome === 'filled')).toHaveLength(report.filled);
  });

  it('asks for a generic "Upload document" field too, naming the file and document', async () => {
    const input = ambiguousForm('Upload document');
    const confirm = vi.fn(() => true);
    const report = await fillPage(document, fileData, { ...opts, confirmUpload: confirm });

    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({
      document: 'resume',
      fileName: 'cv.pdf',
      label: 'Upload document',
      el: input,
    }));
    expect(upload(report)).toMatchObject({ outcome: 'filled', source: { kind: 'resume' } });
    expect(input.files?.[0]?.name).toBe('cv.pdf');
    expect(report.filled).toBe(2);
  });

  it('leaves the upload empty when confirmed as Skip', async () => {
    const input = ambiguousForm('');
    const report = await fillPage(document, fileData, { ...opts, confirmUpload: () => false });

    expect(upload(report)?.outcome).toBe('awaitingConfirmation');
    expect(input.files).toHaveLength(0);
  });

  it('fills a labelled résumé input directly, without asking', async () => {
    load('greenhouse.html');
    const confirm = vi.fn(() => true);
    const report = await fillPage(document, { ...data, resume }, { ...opts, confirmUpload: confirm });

    expect(confirm).not.toHaveBeenCalled();
    expect($<HTMLInputElement>('#resume').files?.[0]?.name).toBe('cv.pdf');
    expect(report.fields?.find((field) => field.label === 'Resume/CV')).toMatchObject({ outcome: 'filled', source: { kind: 'resume' } });
  });

  it('fills a labelled cover letter input directly, and never a certificate field', async () => {
    load('german-form.html');
    document.documentElement.lang = 'de';
    const coverLetter = { name: 'anschreiben.pdf', type: 'application/pdf', size: 8, dataUrl: resume.dataUrl };
    const confirm = vi.fn(() => true);
    const report = await fillPage(document, { ...data, resume, coverLetter }, { ...opts, confirmUpload: confirm });

    expect(confirm).not.toHaveBeenCalled();
    expect($<HTMLInputElement>('#cv').files?.[0]?.name).toBe('cv.pdf');
    expect($<HTMLInputElement>('#cover').files?.[0]?.name).toBe('anschreiben.pdf');
    expect($<HTMLInputElement>('#zeugnisse').files).toHaveLength(0);
    expect(report.fields?.find((field) => field.label === 'Lebenslauf')?.source).toEqual({ kind: 'resume' });
    expect(report.fields?.find((field) => field.label === 'Anschreiben')?.source).toEqual({ kind: 'coverLetter' });
    expect(report.fields?.some((field) => field.label === 'Zeugnisse')).toBe(false);
  });

  it('marks the ambiguous upload as needing confirmation in the panel rows', () => {
    ambiguousForm('Upload document');
    const row = describePage(document, fileData, opts).find((entry) => entry.target.kind === 'file');
    expect(row).toMatchObject({ document: 'resume', status: 'confirm', value: 'cv.pdf' });
  });
});

describe('upload confirmation dialog', () => {
  function open(prompt: Parameters<typeof confirmUpload>[0], back: HTMLElement) {
    let shadow: ShadowRoot | null = null;
    const attach = Element.prototype.attachShadow;
    const spy = vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, init: ShadowRootInit) {
      const root = attach.call(this, init);
      shadow = root;
      return root;
    });
    try {
      const answered = confirmUpload(prompt, back);
      return { answered, root: shadow as ShadowRoot | null };
    } finally {
      spy.mockRestore();
    }
  }

  it('names the file, takes focus, and Escape skips without attaching', async () => {
    const input = document.createElement('input');
    input.type = 'file';
    document.body.innerHTML = '';
    document.body.append(input);
    input.focus();

    const { answered, root } = open({ label: 'Upload document', document: 'resume', fileName: 'cv.pdf', el: input }, input);
    const dialog = root!.querySelector<HTMLElement>('.dialog')!;
    expect(dialog.textContent).toContain('Attach your résumé (cv.pdf) to this upload field?');
    expect(dialog.getAttribute('role')).toBe('alertdialog');
    expect(root!.activeElement).toBe(dialog);

    dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await expect(answered).resolves.toBe(false);
    expect(document.activeElement).toBe(input);
    expect(input.files).toHaveLength(0);
  });

  it('answers Attach only when the button is used, and adds no other page action', async () => {
    const input = document.createElement('input');
    input.type = 'file';
    document.body.innerHTML = '';
    document.body.append(input);

    const { answered, root } = open({ label: 'File upload', document: 'coverLetter', fileName: 'letter.pdf', el: input }, input);
    expect(root!.querySelector<HTMLElement>('.dialog')!.textContent).toContain('Attach your cover letter (letter.pdf)');
    root!.querySelector<HTMLButtonElement>('.attach')!.click();
    await expect(answered).resolves.toBe(true);
    // Answering the question never attaches the file itself.
    expect(input.files).toHaveLength(0);
  });
});

describe('fill summary', () => {
  it('caps a long changed list and keeps the rest as a count', () => {
    const fields = Array.from({ length: 12 }, (_, i) => ({
      label: `Field ${i}`,
      outcome: 'filled' as const,
      source: { kind: 'profile' as const, key: 'email' },
    }));
    const summary = summariseFill({
      filled: 12,
      needsYou: 0,
      fields: [
        ...fields,
        { label: 'Upload', outcome: 'awaitingConfirmation', source: { kind: 'resume' }, reason: 'Needs confirmation.' },
        { label: 'Team', outcome: 'failed', source: { kind: 'answer' }, reason: 'No matching option on the page.' },
        { label: 'Phone', outcome: 'leftAlone', source: { kind: 'profile', key: 'phone' }, reason: 'Already filled on the page.' },
      ],
    }, 8);

    expect(summary.changed).toHaveLength(8);
    expect(summary.moreChanged).toBe(4);
    expect(summary.changed[0]).toEqual({ label: 'Field 0', source: 'Profile: Email' });
    expect(summary.awaiting[0]).toMatchObject({ label: 'Upload', source: 'Your résumé' });
    expect(summary.failed[0]?.reason).toBe('No matching option on the page.');
    expect(summary.leftAlone[0]).toMatchObject({ label: 'Phone', source: 'Profile: Phone (Telefon)' });
  });
});

describe('SmartRecruiters-style form', () => {
  beforeEach(() => load('smartrecruiters.html'));

  it('is recognised as an application', () => {
    expect(looksLikeApplication(document, opts)).toBe(true);
  });

  it('fills the standard candidate fields and saved answer', async () => {
    const report = await fillPage(document, data, opts);

    expect($<HTMLInputElement>('#first-name').value).toBe('Ada');
    expect($<HTMLInputElement>('#last-name').value).toBe('Lovelace');
    expect($<HTMLInputElement>('#email').value).toBe('ada@example.com');
    expect($<HTMLInputElement>('#phone').value).toBe('+44 20 7946 0000');
    expect($<HTMLInputElement>('#location').value).toBe('London, United Kingdom');
    expect($<HTMLInputElement>('#linkedin').value).toBe('https://linkedin.com/in/ada');
    expect($<HTMLInputElement>('#website').value).toBe('https://ada.dev');
    expect($<HTMLInputElement>('#salary').value).toBe('75000');
    expect($<HTMLInputElement>('#notice-period').value).toBe('3 months');
    expect($<HTMLInputElement>('input[name="work-authorization"][value="yes"]').checked).toBe(true);
    expect(selectedText('#hear-about')).toBe('LinkedIn');
    expect(report.filled).toBe(11);
  });

  it('distinguishes resume and cover letter uploads and flags the required open question', async () => {
    const targets = collectTargets(document, opts);
    expect(documentFor(targets.find((t) => t.el.id === 'resume')!, targets)).toBe('resume');
    expect(documentFor(targets.find((t) => t.el.id === 'cover-letter')!, targets)).toBe('coverLetter');

    const report = await fillPage(document, data, opts);
    expect($<HTMLTextAreaElement>('#open-question').value).toBe('');
    expect(report.needsYou).toBe(1);
  });
});

describe('Workday application wizard', () => {
  const workdayOpts = { ...opts, optionTimeoutMs: 180 };
  const workdayData: FillData = {
    ...data,
    profile: {
      ...data.profile,
      country: 'Deutschland',
      phone: '+49 (0)151 2345678',
      address1: 'Musterstraße 1',
      city: 'Berlin',
      postalCode: '10115',
      startDate: '01.06.2027',
    },
    answers: [
      ...data.answers,
      { id: '2', question: 'Which shift do you prefer?', answer: 'Night', updatedAt: 0 },
      { id: '3', question: 'Welche Schicht bevorzugen Sie?', answer: 'Night', updatedAt: 0 },
      { id: '4', question: 'I accept the terms', answer: 'Yes', updatedAt: 0 },
    ],
  };

  function loadWorkday(lang: 'en' | 'de') {
    const { html, script } = workdayFixture(lang);
    document.documentElement.lang = lang;
    document.body.innerHTML = html;
    const widgets = document.createElement('script');
    widgets.textContent = script;
    document.body.append(widgets);
  }

  // The Workday content script registers this flow on Workday hosts; no other page loads it.
  beforeAll(() => useFlow(workdayFlow));
  afterAll(() => useFlow(null));
  afterEach(() => document.documentElement.removeAttribute('lang'));

  it.each([
    { lang: 'en', country: 'Germany', sponsorship: 'No' },
    { lang: 'de', country: 'Deutschland', sponsorship: 'Nein' },
  ] as const)('fills only the current step in $lang', async ({ lang, country, sponsorship }) => {
    loadWorkday(lang);
    expect(looksLikeApplication(document, workdayOpts)).toBe(true);

    expect(await fillPage(document, workdayData, workdayOpts)).toMatchObject({ filled: 9, needsYou: 0 });
    expect($('#country').textContent).toBe(country);
    expect($<HTMLInputElement>('#first').value).toBe('Ada');
    expect($('#first').dataset).toMatchObject({ reactValue: 'Ada', changed: 'Ada', blurred: 'Ada' });
    expect($<HTMLInputElement>('#last').value).toBe('Lovelace');
    expect($<HTMLInputElement>('#street').value).toBe('Musterstraße 1');
    expect($<HTMLInputElement>('#city').value).toBe('Berlin');
    expect($<HTMLInputElement>('#postal').value).toBe('10115');
    expect($<HTMLInputElement>('#email').value).toBe('ada@example.com');
    expect($('#phoneNumber--countryPhoneCode + ul').textContent).toBe(`${country} (+49)`);
    expect($<HTMLInputElement>('#phone').value).toBe('1512345678');
    expect($('#source--source + ul').textContent).toBe('LinkedIn');
    expect($<HTMLInputElement>('#authorized-yes').checked).toBe(false);
    expect($('#questions').hidden).toBe(true);
    expect(await fillPage(document, workdayData, workdayOpts)).toMatchObject({ filled: 0, needsYou: 0 });

    $('#information button[data-automation-id="pageFooterNextButton"]').click();

    expect(looksLikeApplication(document, workdayOpts)).toBe(true);
    const rows = describePage(document, workdayData, workdayOpts);
    expect(rows.some(({ target }) => target.el.id === 'first')).toBe(false);
    expect(rows.filter(({ key }) => key === 'startDate')).toHaveLength(1);
    expect(await fillPage(document, workdayData, workdayOpts)).toMatchObject({ filled: 3, needsYou: 2 });
    expect($<HTMLInputElement>('#authorized-yes').checked).toBe(true);
    expect($('#sponsorship').textContent).toBe(sponsorship);
    expect($<HTMLInputElement>('#start-dateSectionMonth-input').value).toBe('06');
    expect($<HTMLInputElement>('#start-dateSectionYear-input').value).toBe('2027');
    expect($('#shift').getAttribute('aria-expanded')).toBe('false');
    expect($('#shift').style.outline).toMatch(/#d99a1e|rgb\(217, 154, 30\)/i);
    expect($('#terms').style.outline).toMatch(/#d99a1e|rgb\(217, 154, 30\)/i);
    expect($<HTMLInputElement>('#terms').checked).toBe(false);
    expect($('#questions').dataset.submitted).toBeUndefined();
  });

  it('leaves the number blank when its international code is unavailable', async () => {
    loadWorkday('en');
    $('#phoneNumber--countryPhoneCode').dataset.options = 'India (+91)';
    await fillPage(document, workdayData, workdayOpts);

    expect($('#phoneNumber--countryPhoneCode + ul').textContent?.trim()).toBe('India (+91)');
    expect($<HTMLInputElement>('#phone').value).toBe('');
    expect($('#phone').style.outline).toMatch(/#d99a1e|rgb\(217, 154, 30\)/i);
  });

  it('fills only the missing part of an incomplete date when it matches the saved date', async () => {
    loadWorkday('en');
    $('#information').hidden = true;
    $('#questions').hidden = false;
    $<HTMLInputElement>('#start-dateSectionMonth-input').value = '6';
    await fillPage(document, workdayData, workdayOpts);

    expect($<HTMLInputElement>('#start-dateSectionMonth-input').value).toBe('6');
    expect($<HTMLInputElement>('#start-dateSectionYear-input').value).toBe('2027');
  });

  it('flags an incomplete date with a month that conflicts with the saved date', async () => {
    loadWorkday('en');
    $('#information').hidden = true;
    $('#questions').hidden = false;
    $<HTMLInputElement>('#start-dateSectionMonth-input').value = '04';
    await fillPage(document, workdayData, workdayOpts);

    expect($<HTMLInputElement>('#start-dateSectionMonth-input').value).toBe('04');
    expect($<HTMLInputElement>('#start-dateSectionYear-input').value).toBe('');
    expect($('[data-automation-id="formField-startDate"]').style.outline).toMatch(/#d99a1e|rgb\(217, 154, 30\)/i);
  });

  it('keeps candidate sign-in fields out of the application', async () => {
    loadWorkday('en');
    $('#information').insertAdjacentHTML('beforeend', '<input type="password" aria-label="Password">');
    expect(looksLikeApplication(document, workdayOpts)).toBe(false);
    expect(await fillPage(document, workdayData, workdayOpts)).toMatchObject({ filled: 0, needsYou: 0 });
    expect($<HTMLInputElement>('#email').value).toBe('');
  });

  it('reports custom Workday pickers Undo cannot restore instead of counting them', async () => {
    loadWorkday('en');
    const before = captureFormState(document, workdayOpts);
    await fillPage(document, workdayData, workdayOpts);
    expect($('#country').textContent).toBe('Germany');
    const after = captureFormState(document, workdayOpts);

    const result = restoreFormState(before, after);

    expect(result.restored).toBeGreaterThan(0);
    expect(result.skipped).toEqual(expect.arrayContaining(['Country']));
    // Native fields came back; the custom picker still shows the filled choice.
    expect($<HTMLInputElement>('#first').value).toBe('');
    expect($('#country').textContent).toBe('Germany');
  });

  it('asks before attaching the résumé to a Workday step with one unlabelled upload', async () => {
    loadWorkday('en');
    $('#information').insertAdjacentHTML(
      'beforeend',
      '<div data-automation-id="formField-attachments"><input id="attachment" type="file"></div>',
    );
    const input = $<HTMLInputElement>('#attachment');

    const skipped = await fillPage(document, { ...workdayData, resume }, workdayOpts);
    expect(skipped.fields?.find((field) => field.source.kind === 'resume')?.outcome).toBe('awaitingConfirmation');
    expect(input.files).toHaveLength(0);
    expect(skipped.filled).toBe(9);

    // A fresh step: the first fill already populated the page's own fields.
    loadWorkday('en');
    $('#information').insertAdjacentHTML(
      'beforeend',
      '<div data-automation-id="formField-attachments"><input id="attachment" type="file"></div>',
    );
    const confirm = vi.fn(() => true);
    const attached = await fillPage(document, { ...workdayData, resume }, { ...workdayOpts, confirmUpload: confirm });
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ document: 'resume', fileName: 'cv.pdf' }));
    expect($<HTMLInputElement>('#attachment').files?.[0]?.name).toBe('cv.pdf');
    expect(attached.filled).toBe(10);
    expect(attached.fields?.find((field) => field.source.kind === 'resume')).toMatchObject({ outcome: 'filled' });
  });
});

describe('profile completeness', () => {
  it('counts only non-sensitive fields and never lists sensitive ones as gaps', () => {
    const profile = {
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.com',
      salutation: 'ms',
      birthDate: '1990-05-01',
      nationality: 'German',
      gender: 'female',
      pronouns: 'she/her',
      hispanic: 'no',
      race: 'white',
      veteran: 'no',
      disability: 'decline',
    };
    const result = profileCompleteness(profile);

    expect(result.total).toBe(COUNTED_PROFILE_FIELDS.length);
    expect(result.total).toBe(PROFILE_FIELDS.filter(
      (field) => !SENSITIVE_PROFILE_KEYS.has(field.key) && !OPTIONAL_PROFILE_KEYS.has(field.key),
    ).length);
    expect(result.filled).toBe(3);
    const missing = result.missing.map((field) => field.key);
    for (const key of SENSITIVE_PROFILE_KEYS) expect(missing).not.toContain(key);
    for (const key of OPTIONAL_PROFILE_KEYS) expect(missing).not.toContain(key);
    // The gaps are exactly the required blanks, in profile order.
    expect(missing).toEqual(
      COUNTED_PROFILE_FIELDS.filter((field) => !(profile as Record<string, string>)[field.key]).map((field) => field.key),
    );
    // Optional fields are outside the count whether blank or filled.
    expect(profileCompleteness({ ...profile, academicTitle: 'Dr.', preferredName: 'Ada', xing: 'https://xing.com/ada' }))
      .toEqual(result);
  });

  it('counts a profile holding only sensitive answers as none of its counted fields', () => {
    const result = profileCompleteness({
      salutation: 'ms',
      gender: 'female',
      birthDate: '1990-05-01',
      nationality: 'German',
      disability: 'decline',
    });

    expect(result.filled).toBe(0);
    expect(result.missing).toHaveLength(result.total);
    expect(result.missing.every((field) => !SENSITIVE_PROFILE_KEYS.has(field.key))).toBe(true);
  });
});

describe('autofill undo', () => {
  it('restores every field the fill changed, including values the page already held', async () => {
    load('greenhouse.html');
    $<HTMLInputElement>('#first_name').value = 'Grace';
    const before = captureFormState(document, opts);

    await fillPage(document, { ...data, overwrite: true, resume }, opts);
    expect($<HTMLInputElement>('#first_name').value).toBe('Ada');
    expect(selectedText('#q3')).toBe('Yes');
    expect($<HTMLInputElement>('#resume').files?.[0]?.name).toBe('cv.pdf');
    const after = captureFormState(document, opts);

    const result = restoreFormState(before, after);

    expect(result.restored).toBeGreaterThan(0);
    expect(result.skipped).toEqual([]);
    expect($<HTMLInputElement>('#first_name').value).toBe('Grace');
    expect($<HTMLInputElement>('#last_name').value).toBe('');
    expect(selectedText('#q3')).toBe('--');
    expect($<HTMLSelectElement>('#gender').value).toBe('');
    expect($<HTMLInputElement>('#resume').files).toHaveLength(0);
  });

  it('leaves edits made after the fill alone and restores only untouched fields', async () => {
    load('greenhouse.html');
    const before = captureFormState(document, opts);
    await fillPage(document, data, opts);
    const after = captureFormState(document, opts);

    // The owner edits one filled field and types into one the fill left blank.
    $<HTMLInputElement>('#first_name').value = 'Ada L.';
    $<HTMLTextAreaElement>('#q6').value = 'A late answer';
    const result = restoreFormState(before, after);

    expect(result.restored).toBeGreaterThan(0);
    expect($<HTMLInputElement>('#first_name').value).toBe('Ada L.');
    expect($<HTMLTextAreaElement>('#q6').value).toBe('A late answer');
    expect($<HTMLInputElement>('#last_name').value).toBe('');
    expect(selectedText('#q3')).toBe('--');
  });

  it('does not overwrite a radio choice the owner made after the fill', async () => {
    document.body.innerHTML = `
      <form>
        <fieldset>
          <legend>Which office?</legend>
          <label><input type="radio" name="office" value="alpha" checked> Alpha</label>
          <label><input type="radio" name="office" value="beta"> Beta</label>
          <label><input type="radio" name="office" value="gamma"> Gamma</label>
        </fieldset>
      </form>`;
    const before = captureFormState(document, opts);
    await fillPage(document, { profile: {}, answers: [{ id: '1', question: 'Which office?', answer: 'Beta', updatedAt: 0 }], overwrite: true }, opts);
    const after = captureFormState(document, opts);
    ($<HTMLInputElement>('input[value="gamma"]')).click();

    const result = restoreFormState(before, after);

    expect(result).toEqual({ restored: 0, skipped: [] });
    expect($<HTMLInputElement>('input[value="gamma"]').checked).toBe(true);
    expect($<HTMLInputElement>('input[value="alpha"]').checked).toBe(false);
  });

  it('keeps same-named radio groups in two forms apart', async () => {
    const group = (checked: string) => `
      <fieldset><legend>Office</legend>
        <label><input type="radio" name="office" value="alpha" ${checked === 'alpha' ? 'checked' : ''}> Alpha</label>
        <label><input type="radio" name="office" value="beta" ${checked === 'beta' ? 'checked' : ''}> Beta</label>
        <label><input type="radio" name="office" value="gamma"> Gamma</label>
      </fieldset>`;
    document.body.innerHTML = `<form>${group('alpha')}</form><form>${group('beta')}</form>`;

    expect(collectTargets(document, opts).filter((target) => target.kind === 'radio')).toHaveLength(2);
    const before = captureFormState(document, opts);
    expect(before.fields.filter((field) => field.radioGroup)).toHaveLength(2);

    await fillPage(document, { profile: {}, answers: [{ id: '1', question: 'Office', answer: 'Gamma', updatedAt: 0 }], overwrite: true }, opts);
    const after = captureFormState(document, opts);

    expect(restoreFormState(before, after)).toEqual({ restored: 2, skipped: [] });
    const forms = Array.from(document.querySelectorAll('form'));
    expect($<HTMLInputElement>('form:first-of-type input[value="alpha"]').checked).toBe(true);
    expect(forms[1]!.querySelector<HTMLInputElement>('input[value="beta"]')!.checked).toBe(true);
  });

  it('restores controlled checkboxes and radios through the page’s own events', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    type State = { one: boolean; two: boolean; office: string };

    function ControlledForm() {
      const [state, setState] = useState<State>({ one: false, two: false, office: 'alpha' });
      const box = (value: string, key: 'one' | 'two') => createElement(
        'label',
        { key: value },
        createElement('input', {
          type: 'checkbox', name: 'check', value, checked: state[key],
          onChange: (event: { target: { checked: boolean } }) => setState({ ...state, [key]: event.target.checked }),
        }),
        ` ${value}`,
      );
      return createElement(
        'form',
        { 'data-state': JSON.stringify(state) },
        createElement('fieldset', null, createElement('legend', null, 'Question D'), box('One', 'one'), box('Two', 'two')),
        createElement(
          'fieldset',
          null,
          createElement('legend', null, 'Question C'),
          ...['alpha', 'beta', 'gamma'].map((value) => createElement(
            'label',
            { key: value },
            createElement('input', {
              type: 'radio', name: 'office', value, checked: state.office === value,
              onChange: () => setState({ ...state, office: value }),
            }),
            ` ${value}`,
          )),
        ),
      );
    }

    const container = document.createElement('div');
    document.body.replaceChildren(container);
    const root = createRoot(container);
    try {
      await act(async () => { root.render(createElement(ControlledForm)); });
      const form = container.querySelector('form')!;
      const state = () => JSON.parse(form.getAttribute('data-state') ?? '{}') as State;
      const answers = [
        { id: '1', question: 'Question D', answer: 'One', updatedAt: 0 },
        { id: '2', question: 'Question C', answer: 'Beta', updatedAt: 0 },
      ];
      const before = captureFormState(document, opts);

      await act(async () => { await fillPage(document, { profile: {}, answers, overwrite: true }, opts); });
      expect(state()).toEqual({ one: true, two: false, office: 'beta' });
      const after = captureFormState(document, opts);

      await act(async () => { restoreFormState(before, after); });
      // Property writes would leave React's state at the filled values.
      expect(state()).toEqual({ one: false, two: false, office: 'alpha' });
    } finally {
      await act(async () => { root.unmount(); });
    }
  });

  it('reports a changed field the page removed instead of claiming nothing changed', async () => {
    document.body.innerHTML = '<form><label for="first">First name</label><input id="first"></form>';
    const before = captureFormState(document, opts);
    await fillPage(document, { profile: { firstName: 'Ada' }, answers: [], overwrite: true }, opts);
    $<HTMLInputElement>('#first').remove();
    const after = captureFormState(document, opts);

    const result = restoreFormState(before, after);

    expect(result).toEqual({ restored: 0, skipped: ['First name'] });
  });

  it('reports a field the page replaced instead of claiming nothing changed', async () => {
    document.body.innerHTML = '<form><label for="first">First name</label><input id="first"></form>';
    const before = captureFormState(document, opts);
    await fillPage(document, { profile: { firstName: 'Ada' }, answers: [], overwrite: true }, opts);
    const old = $<HTMLInputElement>('#first');
    old.replaceWith(old.cloneNode() as HTMLInputElement);
    const after = captureFormState(document, opts);

    const result = restoreFormState(before, after);

    // The keyed field is still restorable on its live replacement.
    expect(result).toEqual({ restored: 1, skipped: [] });
    expect($<HTMLInputElement>('#first').value).toBe('');
  });

  it('reports a radio group whose members were regrouped', async () => {
    document.body.innerHTML = `
      <form>
        <fieldset><legend>Which office?</legend>
          <label><input type="radio" name="office" value="alpha" checked> Alpha</label>
          <label><input type="radio" name="office" value="beta"> Beta</label>
        </fieldset>
      </form>`;
    const before = captureFormState(document, opts);
    await fillPage(document, { profile: {}, answers: [{ id: '1', question: 'Which office?', answer: 'Beta', updatedAt: 0 }], overwrite: true }, opts);
    const fieldset = document.querySelector('fieldset')!;
    fieldset.insertAdjacentHTML('afterbegin', '<label><input type="radio" name="office" value="gamma"> Gamma</label>');
    const after = captureFormState(document, opts);

    const result = restoreFormState(before, after);

    expect(result).toEqual({ restored: 0, skipped: ['Which office?'] });
  });

  it('restores a radio group the fill answered', async () => {
    document.body.innerHTML = `
      <form>
        <fieldset>
          <legend>Will you require visa sponsorship?</legend>
          <label><input type="radio" name="sponsor" value="yes" checked> Yes</label>
          <label><input type="radio" name="sponsor" value="no"> No</label>
        </fieldset>
      </form>`;
    const before = captureFormState(document, opts);

    await fillPage(document, { ...data, profile: { needsSponsorship: 'no' }, overwrite: true }, opts);
    const yes = $<HTMLInputElement>('input[value="yes"]');
    const no = $<HTMLInputElement>('input[value="no"]');
    expect(no.checked).toBe(true);
    const after = captureFormState(document, opts);

    expect(restoreFormState(before, after)).toEqual({ restored: 1, skipped: [] });
    expect(yes.checked).toBe(true);
    expect(no.checked).toBe(false);
  });

  it('reports a radio fill it cannot un-pick because nothing was checked before', async () => {
    document.body.innerHTML = `
      <form>
        <fieldset>
          <legend>Will you require visa sponsorship?</legend>
          <label><input type="radio" name="sponsor" value="yes"> Yes</label>
          <label><input type="radio" name="sponsor" value="no"> No</label>
        </fieldset>
      </form>`;
    const before = captureFormState(document, opts);

    await fillPage(document, { ...data, profile: { needsSponsorship: 'no' } }, opts);
    const after = captureFormState(document, opts);

    expect(restoreFormState(before, after)).toEqual({ restored: 0, skipped: ['Will you require visa sponsorship?'] });
    expect($<HTMLInputElement>('input[value="no"]').checked).toBe(true);
  });
});

describe('autofill undo properties', () => {
  it('restores exactly the changed fields the owner did not touch', async () => {
    const scenario = fc.record({
      text: fc.record({ before: fc.constantFrom('', 'old'), fill: fc.stringMatching(/^[a-z]{4,8}$/), edit: fc.boolean() }),
      select: fc.record({ before: fc.constantFrom('', 'a', 'b'), fill: fc.constantFrom('a', 'b', 'c'), edit: fc.boolean() }),
      radio: fc.record({ fill: fc.constantFrom('alpha', 'beta', 'gamma'), edit: fc.boolean() }),
      check: fc.record({ before: fc.boolean(), fill: fc.constantFrom('One', 'Two', 'Three'), edit: fc.boolean() }),
    });

    await fc.assert(fc.asyncProperty(scenario, async ({ text, select, radio, check }) => {
      document.documentElement.lang = 'en';
      document.body.innerHTML = `
        <form>
          <label for="text">Question A</label><input id="text">
          <label for="select">Question B</label>
          <select id="select"><option value="">--</option><option value="a">Alpha</option><option value="b">Beta</option><option value="c">Charlie</option></select>
          <fieldset><legend>Question C</legend>
            <label><input type="radio" name="radio" value="alpha" checked> Alpha</label>
            <label><input type="radio" name="radio" value="beta"> Beta</label>
            <label><input type="radio" name="radio" value="gamma"> Gamma</label>
          </fieldset>
          <fieldset><legend>Question D</legend>
            <label><input type="checkbox" name="check" value="one"> One</label>
            <label><input type="checkbox" name="check" value="two"> Two</label>
            <label><input type="checkbox" name="check" value="three"> Three</label>
          </fieldset>
        </form>`;
      const input = $<HTMLInputElement>('#text');
      const selectEl = $<HTMLSelectElement>('#select');
      const radios = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="radio"]'));
      const checks = Array.from(document.querySelectorAll<HTMLInputElement>('input[name="check"]'));

      input.value = text.before;
      selectEl.value = select.before;
      checks[2]!.checked = check.before;

      const labels = { a: 'Alpha', b: 'Beta', c: 'Charlie' } as const;
      const answers = [
        { id: '1', question: 'Question A', answer: text.fill, updatedAt: 0 },
        { id: '2', question: 'Question B', answer: labels[select.fill], updatedAt: 0 },
        { id: '3', question: 'Question C', answer: radio.fill[0]!.toUpperCase() + radio.fill.slice(1), updatedAt: 0 },
        { id: '4', question: 'Question D', answer: check.fill, updatedAt: 0 },
      ];
      const before = captureFormState(document, opts);
      await fillPage(document, { profile: {}, answers, overwrite: true }, opts);

      // The fill really happened: a no-op fillPage fails here, before Undo is even involved.
      expect(input.value).toBe(text.fill);
      expect(selectEl.value).toBe(select.fill);
      expect(radios.find((choice) => choice.value === radio.fill)!.checked).toBe(true);
      expect(checks[0]!.checked).toBe(check.fill === 'One');
      expect(checks[1]!.checked).toBe(check.fill === 'Two');
      expect(checks[2]!.checked).toBe(check.before || check.fill === 'Three');

      const after = captureFormState(document, opts);
      const editedText = `${text.fill}-edited`;
      // Hand edits never reuse the pre-fill or filled choice.
      const editedSelect = (['a', 'b', 'c'] as const).find((value) => value !== select.before && value !== select.fill)!;
      const editedRadio = (['beta', 'gamma'] as const).find((value) => value !== radio.fill)!;
      const editedCheck = (['One', 'Two', 'Three'] as const).find((value) => value !== 'Three' && value !== check.fill)!;
      if (text.edit) input.value = editedText;
      if (select.edit) selectEl.value = editedSelect;
      if (radio.edit) radios.find((choice) => choice.value === editedRadio)!.click();
      if (check.edit) {
        // The owner clears the filled boxes and ticks one that is neither the before nor the fill.
        for (const box of checks) if (box.checked) box.click();
        checks.find((box) => box.value === editedCheck.toLowerCase())!.click();
      }

      const result = restoreFormState(before, after);

      // The owner's own edits survive; untouched fields return to their pre-fill value.
      expect(input.value).toBe(text.edit ? editedText : text.before);
      expect(selectEl.value).toBe(select.edit ? editedSelect : select.before);
      if (radio.edit) {
        expect(radios.find((choice) => choice.value === editedRadio)!.checked).toBe(true);
        expect(radios.find((choice) => choice.value === radio.fill)!.checked).toBe(false);
      } else {
        expect(radios[0]!.checked).toBe(true);
      }
      if (check.edit) {
        expect(checks[0]!.checked).toBe(editedCheck === 'One');
        expect(checks[1]!.checked).toBe(editedCheck === 'Two');
        expect(checks[2]!.checked).toBe(false);
      } else {
        expect(checks[0]!.checked).toBe(false);
        expect(checks[1]!.checked).toBe(false);
        expect(checks[2]!.checked).toBe(check.before);
      }

      // If Undo claims there was nothing to do, the page must really match every captured value.
      if (!text.edit && !select.edit && !radio.edit && !check.edit && result.restored === 0 && result.skipped.length === 0) {
        expect(input.value).toBe(text.before);
        expect(selectEl.value).toBe(select.before);
        expect(radios[0]!.checked).toBe(true);
        expect(checks[0]!.checked).toBe(false);
        expect(checks[1]!.checked).toBe(false);
        expect(checks[2]!.checked).toBe(check.before);
      }
    }), { numRuns: 30 });
  });
});

describe('classify', () => {
  const c = (question: string, hints = '') => classify({ question, hints, autocomplete: '', inputType: 'text' });

  it.each([
    ['Preferred First Name', 'preferredName'],
    ['Email address', 'email'],
    ['Street address', 'address1'],
    ['Will you require visa sponsorship?', 'needsSponsorship'],
    // Sponsorship questions that mention a work permit must not be answered as work authorisation.
    ['Do you require sponsorship for a work permit?', 'needsSponsorship'],
    ['Benötigen Sie für die Arbeitserlaubnis ein Visum?', 'needsSponsorship'],
    ['Do you have the legal right to work in the UK without sponsorship?', 'workAuthorized'],
    ['Are you authorized to work in Canada?', 'workAuthorized'],
    ['Desired salary', 'salary'],
    ['Graduation year', 'gradYear'],
    ['Field of study', 'major'],
    ['Please, provide us with your earliest starting date (including notice period, etc.)', 'startDate'],
    ['What is your notice period?', 'noticePeriod'],
    ['Your full official name', 'fullName'],
    ['Current/Most Recent Company Name', 'currentCompany'],
    ['Current/Most Recent Job Title', 'currentTitle'],
    ['Kündigungsfrist', 'noticePeriod'],
    ['Frühestmöglicher Eintrittstermin', 'startDate'],
    ['Referrer email', null],
    ['Emergency contact phone', null],
    ['Phone device type', null],
  ])('%s -> %s', (question, key) => {
    expect(c(question)).toBe(key);
  });

  it('recognises a long work-authorisation question when it is a choice field', () => {
    expect(classify({
      question: 'Do you currently have the legal right to work in the country where you are applying for this position, without requiring employer sponsorship?',
      hints: '',
      autocomplete: '',
      inputType: 'text',
      choice: true,
    })).toBe('workAuthorized');
  });

  it('falls back to name/id only when there is no label', () => {
    expect(c('', 'job application first name')).toBe('firstName');
    expect(c('Tell us something surprising', 'job application first name')).toBe(null);
  });

  it('ignores long free-form questions that mention a keyword', () => {
    expect(c('Describe a time you had to relocate a service between data centres and what you learned from the experience')).toBe(null);
  });
});

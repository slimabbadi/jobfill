import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { captureAnswers, collectTargets, describePage, documentFor, fillPage, looksLikeApplication, useFlow } from '../src/lib/fill';
import { classify } from '../src/lib/fields';
import type { FillData } from '../src/lib/types';
import { workdayFlow } from '../src/lib/workday-flow';
import { workdayFixture } from './workday-fixture';

const opts = { isVisible: () => true, optionTimeoutMs: 50 };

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

    expect(await fillPage(document, workdayData, workdayOpts)).toEqual({ filled: 9, needsYou: 0 });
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
    expect(await fillPage(document, workdayData, workdayOpts)).toEqual({ filled: 0, needsYou: 0 });

    $('#information button[data-automation-id="pageFooterNextButton"]').click();

    expect(looksLikeApplication(document, workdayOpts)).toBe(true);
    const rows = describePage(document, workdayData, workdayOpts);
    expect(rows.some(({ target }) => target.el.id === 'first')).toBe(false);
    expect(rows.filter(({ key }) => key === 'startDate')).toHaveLength(1);
    expect(await fillPage(document, workdayData, workdayOpts)).toEqual({ filled: 3, needsYou: 2 });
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
    expect(await fillPage(document, workdayData, workdayOpts)).toEqual({ filled: 0, needsYou: 0 });
    expect($<HTMLInputElement>('#email').value).toBe('');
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

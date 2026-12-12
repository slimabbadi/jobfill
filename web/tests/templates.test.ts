import { beforeEach, describe, expect, it } from 'vitest';
import { testDatabase } from './fixtures/database';
import { chosenJudge, chooseJudge } from '@/lib/judge';
import {
  DEFAULT_FOLLOW_UP_TEMPLATES,
  TEMPLATE_LIMITS,
  fillTemplate,
  parseFollowUpTemplates,
  templateText,
  templatesOrDefaults,
} from '@/lib/templates';
import { readFollowUpTemplates, saveFollowUpTemplates, storeFollowUpTemplates } from '@/lib/template-store';

const values = { company: 'Acme GmbH', role: 'Senior Engineer', link: 'https://acme.de/jobs/42' };
const db = testDatabase();

describe('filling in a follow-up template', () => {
  it('fills the German template with company, role and link', () => {
    const filled = fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.de, values);
    expect(filled.subject).toBe('Rückfrage zu meiner Bewerbung als Senior Engineer bei Acme GmbH');
    expect(filled.body).toContain('als Senior Engineer bei Acme GmbH');
    expect(filled.body).toContain('https://acme.de/jobs/42');
    expect(filled.body).toContain('Sehr geehrte Damen und Herren,');
    expect(filled.body).not.toMatch(/\{(company|role|link)\}/);
  });

  it('fills the English template with company, role and link', () => {
    const filled = fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.en, values);
    expect(filled.subject).toBe('Following up on my application for Senior Engineer at Acme GmbH');
    expect(filled.body).toContain('Senior Engineer at Acme GmbH');
    expect(filled.body).toContain('https://acme.de/jobs/42');
    expect(filled.body).toContain('Best regards');
    expect(filled.body).not.toMatch(/\{(company|role|link)\}/);
  });

  it('leaves out a line naming something the job does not have, in either language', () => {
    for (const language of ['de', 'en'] as const) {
      const filled = fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES[language], { company: 'Acme', role: 'Engineer', link: '' });
      expect(filled.body).not.toContain('here:');
      expect(filled.body).not.toContain('{link}');
      expect(filled.body).toContain('Acme');
      // The thanks is its own sentence, so a missing company cannot take it with it.
      expect(filled.body).toContain(
        language === 'de' ? 'vielen Dank für das Gespräch.' : 'Thank you for the conversation.',
      );
    }

    const empty = { company: '', role: '', link: '' };
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.de, empty).body).toContain('vielen Dank für das Gespräch.');
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.de, empty).body).not.toContain('Ich melde mich');
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.en, empty).body).toContain('Thank you for the conversation.');
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.en, empty).body).not.toContain('I am following up');
  });

  it('leaves no dangling preposition in the subject when the company or role is empty', () => {
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.de, { company: '', role: 'Senior Engineer' }).subject)
      .toBe('Rückfrage zu meiner Bewerbung als Senior Engineer');
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.de, { company: 'Acme GmbH', role: '' }).subject)
      .toBe('Rückfrage zu meiner Bewerbung bei Acme GmbH');
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.de, { company: '', role: '' }).subject)
      .toBe('Rückfrage zu meiner Bewerbung');
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.en, { company: '', role: 'Senior Engineer' }).subject)
      .toBe('Following up on my application for Senior Engineer');
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.en, { company: 'Acme GmbH', role: '' }).subject)
      .toBe('Following up on my application at Acme GmbH');
    expect(fillTemplate(DEFAULT_FOLLOW_UP_TEMPLATES.en, { company: '', role: '' }).subject)
      .toBe('Following up on my application');
  });

  it('keeps braces the owner wrote that are not placeholders', () => {
    const filled = fillTemplate(
      { subject: 'Frage zu {role}', body: 'Gehalt: {salary}\nBei {company}.' },
      { company: 'Acme', role: 'Engineer', link: '' },
    );
    expect(filled.body).toBe('Gehalt: {salary}\nBei Acme.');
  });

  it('copies the subject and the message, without a second blank line', () => {
    expect(templateText({ subject: 'Hallo', body: 'Text' })).toBe('Hallo\n\nText');
    expect(templateText({ subject: 'Hallo', body: '   ' })).toBe('Hallo');
  });
});

describe('validating the templates', () => {
  it('trims both languages and normalizes Windows line endings', () => {
    const parsed = parseFollowUpTemplates({
      de: { subject: '  Hallo  ', body: 'eins\r\nzwei' },
      en: { subject: 'Hello', body: 'one\ntwo' },
    });
    expect(parsed).toEqual({
      ok: true,
      value: { de: { subject: 'Hallo', body: 'eins\nzwei' }, en: { subject: 'Hello', body: 'one\ntwo' } },
    });
  });

  it('names the field that is wrong and keeps no value', () => {
    const parsed = parseFollowUpTemplates({
      de: { subject: 'a'.repeat(TEMPLATE_LIMITS.subject + 1), body: 'Hallo\u0000' },
      en: DEFAULT_FOLLOW_UP_TEMPLATES.en,
    });
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.issues['de.subject']).toContain('200');
    expect(parsed.issues['de.body']).toMatch(/invisible/i);
    expect(parsed).not.toHaveProperty('value');
  });

  it('shows the starter text for a language that was never saved', () => {
    expect(templatesOrDefaults(null)).toEqual(DEFAULT_FOLLOW_UP_TEMPLATES);
    expect(templatesOrDefaults({ de: { subject: 'Hallo', body: 'Text' } })).toEqual({
      de: { subject: 'Hallo', body: 'Text' },
      en: DEFAULT_FOLLOW_UP_TEMPLATES.en,
    });
  });
});

describe('storing the templates', () => {
  beforeEach(async () => {
    await chooseJudge(db, 'jev');
  });

  it('saves both languages and reads them back', async () => {
    const value = {
      de: { subject: 'Rückfrage', body: 'Guten Tag,\n\nzu {role} bei {company}.' },
      en: { subject: 'Following up', body: 'Hello,\n\nabout {role}.' },
    };
    await saveFollowUpTemplates(db, value);
    expect(await readFollowUpTemplates(db)).toEqual(value);
    // The templates share the settings row with the judge, which saving must not reset.
    expect(await chosenJudge(db)).toBe('jev');
  });

  it('refuses an invalid pair without writing either language', async () => {
    const good = parseFollowUpTemplates(DEFAULT_FOLLOW_UP_TEMPLATES);
    if (!good.ok) throw new Error('The starter templates did not parse.');
    await saveFollowUpTemplates(db, good.value);

    const result = await storeFollowUpTemplates(db, {
      de: { subject: 'Neu', body: 'Text' },
      en: { subject: 'x'.repeat(TEMPLATE_LIMITS.subject + 1), body: 'Text' },
    });
    expect(result).toMatchObject({ ok: false });
    expect(await readFollowUpTemplates(db)).toEqual(good.value);
  });

  it('stores the normalized value it answers with', async () => {
    const result = await storeFollowUpTemplates(db, {
      de: { subject: '  Rückfrage  ', body: 'Text' },
      en: { subject: '  Following up  ', body: 'Text' },
    });
    expect(result).toEqual({
      ok: true,
      value: { de: { subject: 'Rückfrage', body: 'Text' }, en: { subject: 'Following up', body: 'Text' } },
    });
    expect(await readFollowUpTemplates(db)).toEqual(result.ok ? result.value : null);
  });
});

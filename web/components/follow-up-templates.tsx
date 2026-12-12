'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { saveTemplatesAction } from '@/lib/actions';
import { TEMPLATE_LANGUAGES, TEMPLATE_LABEL, TEMPLATE_LIMITS } from '@/lib/templates';
import type { FollowUpTemplates, TemplatesSaveResult } from '@/lib/templates';
import styles from './follow-up-templates.module.css';

/**
 * The German and English follow-up messages, edited here and copied into a job's own field when
 * used. Nothing is sent from this page, and the placeholders are filled in on the job. The two
 * variants are held in state so a rejected save never wipes what the owner typed.
 */
export function FollowUpTemplatesForm({ initial }: { initial: FollowUpTemplates }) {
  const [draft, setDraft] = useState<FollowUpTemplates>(initial);
  const submitted = useRef<FollowUpTemplates | null>(null);
  const [result, action, busy] = useActionState<TemplatesSaveResult | null, FormData>(async (previous, form) => {
    const read = (code: 'de' | 'en') => ({
      subject: String(form.get(`${code}.subject`) ?? ''),
      body: String(form.get(`${code}.body`) ?? ''),
    });
    submitted.current = { de: read('de'), en: read('en') };
    return saveTemplatesAction(previous, form);
  }, null);
  const issues = result && !result.ok ? result.issues : {};

  // A save answers with the stored, trimmed value; show that unless the owner typed more meanwhile.
  useEffect(() => {
    if (!result?.ok) return;
    const sent = submitted.current;
    setDraft((current) => (sent && JSON.stringify(current) === JSON.stringify(sent) ? result.value : current));
  }, [result]);

  const set = (language: keyof FollowUpTemplates, field: 'subject' | 'body', value: string) =>
    setDraft((current) => ({ ...current, [language]: { ...current[language], [field]: value } }));

  return (
    <form action={action} aria-busy={busy || undefined}>
      <div className="setting-body">
        <h2 id="templates-h">Follow-up templates</h2>
        <p>
          One message in each language. A job fills in who it is for and its link when you use a template; here you write
          the words. Use the placeholders <code>{'{company}'}</code>, <code>{'{role}'}</code> and <code>{'{link}'}</code>.
        </p>
        {result && !result.ok && <p role="alert" className="problem">{result.message}</p>}
        {result?.ok && <p role="status" className={styles.saved}>Saved.</p>}
        <div className={styles.languages}>
          {TEMPLATE_LANGUAGES.map((code) => (
            <fieldset key={code} className={styles.language}>
              <legend>{TEMPLATE_LABEL[code]}</legend>
              <label className="field">
                <span>Subject</span>
                <input
                  type="text"
                  name={`${code}.subject`}
                  value={draft[code].subject}
                  maxLength={TEMPLATE_LIMITS.subject}
                  aria-invalid={issues[`${code}.subject`] ? true : undefined}
                  onChange={(event) => set(code, 'subject', event.target.value)}
                />
                {issues[`${code}.subject`] && <p className="problem">{issues[`${code}.subject`]}</p>}
              </label>
              <label className="field">
                <span>Message</span>
                <textarea
                  name={`${code}.body`}
                  value={draft[code].body}
                  rows={8}
                  maxLength={TEMPLATE_LIMITS.body}
                  aria-invalid={issues[`${code}.body`] ? true : undefined}
                  onChange={(event) => set(code, 'body', event.target.value)}
                />
                {issues[`${code}.body`] && <p className="problem">{issues[`${code}.body`]}</p>}
              </label>
            </fieldset>
          ))}
        </div>
        <p className="hint">Templates are copied into a job’s message field. Jobfill never sends mail.</p>
      </div>
      <div className="setting-foot">
        <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save templates'}</button>
      </div>
    </form>
  );
}

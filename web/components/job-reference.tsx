'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import type { FormEvent } from 'react';
import {
  EMPTY_JOB_REFERENCE,
  JOB_REFERENCE_LIMITS,
  hasJobReference,
  mailtoHref,
  parseJobReference,
} from '@/lib/job-reference';
import type { JobContact, JobReference, SaveJobReference } from '@/lib/job-reference';
import styles from './job-reference.module.css';

/** The fields a panel row edits, in the order they are shown. */
type ContactField = keyof JobContact;

interface Row extends JobContact {
  /** Stable across edits and removals, so focus can follow the right input. */
  key: string;
}

interface Draft {
  description: string;
  rows: Row[];
}

const draftOf = (value: JobReference | null): Draft => ({
  description: value?.description ?? '',
  rows: (value?.contacts ?? []).map((contact, index) => ({ ...contact, key: `saved-${index}` })),
});

const valueOf = (draft: Draft): JobReference => ({
  description: draft.description,
  contacts: draft.rows.map(({ name, role, email }) => ({ name, role, email })),
});

const count = (value: number) => value.toLocaleString('en-US');

export interface JobReferencePanelProps {
  jobId: string;
  /** What is saved now, or null when the job has neither posting text nor contacts. */
  initialValue: JobReference | null;
  /**
   * The posting text the owner pasted with this job in the extension, as sync delivered it. The
   * shortcut copies it into the description on request; it never overwrites without the owner
   * choosing Replace or Merge.
   */
  syncedPostingText?: string;
  /**
   * The server action that persists the value. It receives this job's id and the complete value,
   * so description and contacts can be changed independently or cleared.
   */
  save: SaveJobReference;
}

/**
 * Saved posting text and recruiter contacts for one job, shown as text and mail links. Editing is
 * local until Save; a description can be saved without contacts, contacts without a description,
 * and either can be cleared. Nothing is scraped or sent automatically.
 *
 * The page owns mounting: render one panel per job, and key it by job id if the same mounted route
 * can switch to another job.
 */
export function JobReferencePanel({ jobId, initialValue, syncedPostingText = '', save }: JobReferencePanelProps) {
  const [saved, setSaved] = useState<JobReference>(initialValue ?? EMPTY_JOB_REFERENCE);
  const [draft, setDraft] = useState<Draft>(() => draftOf(initialValue));
  const [editing, setEditing] = useState(false);
  const [issues, setIssues] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [savedNote, setSavedNote] = useState(false);
  const [errorTick, setErrorTick] = useState(0);
  const [busy, start] = useTransition();

  const base = useId();
  const titleId = `${base}-title`;
  const descriptionId = `${base}-description`;
  const descriptionError = issues.description;

  const editRef = useRef<HTMLButtonElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const rowRefs = useRef(new Map<string, HTMLInputElement>());
  const pendingFocus = useRef<{ kind: 'add'; key: string } | { kind: 'remove'; index: number } | null>(null);
  const returnFocus = useRef(false);
  const nextKey = useRef(0);

  // Focus follows the field the owner just asked for, not the top of the form.
  useEffect(() => {
    const move = pendingFocus.current;
    if (!move) return;
    pendingFocus.current = null;
    if (move.kind === 'add') {
      rowRefs.current.get(move.key)?.focus();
      return;
    }
    const row = draft.rows[Math.min(move.index, draft.rows.length - 1)];
    (row ? rowRefs.current.get(row.key) : addRef.current)?.focus();
  }, [draft.rows]);

  useEffect(() => {
    if (!editing) return;
    descriptionRef.current?.focus();
  }, [editing]);

  // Cancel and a successful save both leave edit mode; focus goes back to the button that opened it.
  useEffect(() => {
    if (editing || !returnFocus.current) return;
    returnFocus.current = false;
    editRef.current?.focus();
  }, [editing]);

  useEffect(() => {
    if (errorTick) errorRef.current?.focus();
  }, [errorTick]);

  useEffect(() => {
    if (!savedNote) return;
    const timer = setTimeout(() => setSavedNote(false), 6000);
    return () => clearTimeout(timer);
  }, [savedNote]);

  // A live refresh can bring a value saved in another tab. Adopt it when it differs from what this
  // panel already shows, and never while the owner is editing here, so concurrent work never
  // clobbers work in progress.
  const lastValue = useRef(initialValue);
  useEffect(() => {
    const next = initialValue;
    if (editing || JSON.stringify(lastValue.current) === JSON.stringify(next)) return;
    lastValue.current = next;
    setSaved(next ?? EMPTY_JOB_REFERENCE);
    setDraft(draftOf(next));
  }, [initialValue, editing]);

  const enterEdit = () => {
    setDraft(draftOf(saved));
    setIssues({});
    setFailure(null);
    setSavedNote(false);
    setEditing(true);
  };

  const cancel = () => {
    if (busy) return;
    setDraft(draftOf(saved));
    setIssues({});
    setFailure(null);
    returnFocus.current = true;
    setEditing(false);
  };

  const changeRow = (key: string, field: ContactField, text: string) =>
    setDraft((current) => ({
      ...current,
      rows: current.rows.map((row) => (row.key === key ? { ...row, [field]: text } : row)),
    }));

  const addRow = () => {
    if (draft.rows.length >= JOB_REFERENCE_LIMITS.contacts) return;
    const key = `new-${nextKey.current++}`;
    pendingFocus.current = { kind: 'add', key };
    setDraft((current) => ({ ...current, rows: [...current.rows, { key, name: '', role: '', email: '' }] }));
  };

  const removeRow = (index: number) => {
    pendingFocus.current = { kind: 'remove', index };
    setDraft((current) => ({ ...current, rows: current.rows.filter((_, at) => at !== index) }));
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;

    const parsed = parseJobReference(valueOf(draft));
    if (!parsed.ok) {
      setIssues(parsed.issues);
      setFailure(parsed.message);
      setErrorTick((tick) => tick + 1);
      return;
    }

    setIssues({});
    setFailure(null);
    start(async () => {
      try {
        const result = await save(jobId, parsed.value);
        if (!result.ok) {
          setIssues(result.issues ?? {});
          setFailure(result.message);
          setErrorTick((tick) => tick + 1);
          return;
        }
        setSaved(result.value);
        setDraft(draftOf(result.value));
        setSavedNote(true);
        returnFocus.current = true;
        setEditing(false);
      } catch {
        setFailure('The details didn’t save. Check your connection and try again.');
        setErrorTick((tick) => tick + 1);
      }
    });
  };

  const hasContent = hasJobReference(saved);
  const rows = draft.rows;
  const atLimit = rows.length >= JOB_REFERENCE_LIMITS.contacts;
  const length = draft.description.length;
  const over = length > JOB_REFERENCE_LIMITS.description;

  return (
    <section className={styles.panel} aria-labelledby={titleId}>
      <header className={styles.head}>
        <h2 id={titleId} className={styles.title}>{editing ? (hasContent ? 'Edit posting & contacts' : 'Add posting & contacts') : 'Posting & contacts'}</h2>
        {!editing && (
          <button ref={editRef} type="button" className={`btn quiet ${styles.edit}`} onClick={enterEdit}>
            {hasContent ? 'Edit' : 'Add details'}
          </button>
        )}
      </header>

      {editing ? (
        <form className={styles.form} onSubmit={submit} noValidate aria-busy={busy || undefined}>
          {failure && (
            <div ref={errorRef} className={styles.alert} role="alert" tabIndex={-1}>
              {failure}
            </div>
          )}

          <div className="field">
            <label className={styles.fieldLabel} htmlFor={descriptionId}>Description</label>
            <textarea
              ref={descriptionRef}
              id={descriptionId}
              className={styles.textarea}
              rows={8}
              value={draft.description}
              disabled={busy}
              onChange={(event) => setDraft((current) => ({ ...current, description: event.target.value }))}
              aria-invalid={descriptionError ? true : undefined}
              aria-describedby={[`${descriptionId}-hint`, `${descriptionId}-count`, descriptionError ? `${descriptionId}-error` : ''].filter(Boolean).join(' ')}
            />
            <div className={styles.meta}>
              <p className="hint" id={`${descriptionId}-hint`}>Plain text. Line breaks are kept.</p>
              <p className={styles.counter} id={`${descriptionId}-count`} data-over={over || undefined}>
                {count(length)} / {count(JOB_REFERENCE_LIMITS.description)}
              </p>
            </div>
            {descriptionError && <p className="problem" id={`${descriptionId}-error`}>{descriptionError}</p>}
          </div>

          <PostingShortcut
            text={syncedPostingText}
            current={draft.description}
            disabled={busy}
            apply={(description) => setDraft((value) => ({ ...value, description }))}
          />

          <div className={styles.contacts}>
            <div className={styles.contactsHead}>
              <h3 className={styles.fieldLabel} id={`${base}-contacts`}>
                Contacts {rows.length > 0 && <span className="count">{rows.length}</span>}
              </h3>
              <p className="hint">A name or an email is enough. Add a role when you know it.</p>
            </div>
            {issues.contacts && <p className="problem">{issues.contacts}</p>}

            {rows.length > 0 && (
              <ul className={styles.rows} aria-labelledby={`${base}-contacts`}>
                {rows.map((row, index) => (
                  <ContactFields
                    key={row.key}
                    row={row}
                    index={index}
                    idPrefix={`${base}-${row.key}`}
                    disabled={busy}
                    errors={{
                      name: issues[`contacts.${index}.name`],
                      role: issues[`contacts.${index}.role`],
                      email: issues[`contacts.${index}.email`],
                    }}
                    rowError={issues[`contacts.${index}`]}
                    inputRef={(element) => {
                      if (element) rowRefs.current.set(row.key, element);
                      else rowRefs.current.delete(row.key);
                    }}
                    onChange={(field, text) => changeRow(row.key, field, text)}
                    onRemove={() => removeRow(index)}
                  />
                ))}
              </ul>
            )}

            <button ref={addRef} type="button" className={`btn ${styles.add}`} onClick={addRow} disabled={busy || atLimit}>
              Add contact
            </button>
            {atLimit && <p className="hint">You can save up to {JOB_REFERENCE_LIMITS.contacts} contacts.</p>}
          </div>

          <div className={styles.footer}>
            <button type="button" className="btn" onClick={cancel} disabled={busy}>Cancel</button>
            <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save details'}</button>
          </div>
        </form>
      ) : (
        <div className={styles.body}>
          {savedNote && <p className={styles.notice} role="status">Saved.</p>}
          {hasContent ? (
            <>
              <div className={styles.block}>
                <h3 className={styles.fieldLabel}>Description</h3>
                {saved.description
                  ? <p className={styles.description}>{saved.description}</p>
                  : <p className={styles.missing}>No description saved.</p>}
              </div>
              <div className={styles.block}>
                <h3 className={styles.fieldLabel}>
                  Contacts {saved.contacts.length > 0 && <span className="count">{saved.contacts.length}</span>}
                </h3>
                {saved.contacts.length > 0 ? (
                  <ul className={styles.contactsRead}>
                    {saved.contacts.map((contact, index) => (
                      <ContactLine key={index} contact={contact} />
                    ))}
                  </ul>
                ) : (
                  <p className={styles.missing}>No contacts saved.</p>
                )}
              </div>
            </>
          ) : (
            <p className={styles.empty}>
              Paste the posting and add the people you talk to. Both stay with the job, even after the link stops working.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The posting text the owner saved with this job in the extension. Nothing moves until the owner
 * chooses Replace or Merge, and a job with nothing saved says where to paste it rather than doing
 * nothing.
 */
function PostingShortcut({ text, current, disabled, apply }: {
  text: string;
  current: string;
  disabled: boolean;
  apply: (description: string) => void;
}) {
  const [view, setView] = useState<'closed' | 'preview' | 'missing'>('closed');
  const saved = text.trim();
  const previewId = `${useId()}-preview`;
  const merged = current.trim() ? `${current.trimEnd()}\n\n${saved}` : saved;

  if (view === 'missing') {
    return (
      <div className={styles.shortcut} role="status">
        <p>No posting text is saved with this job in Jobfill.</p>
        <p className="hint">
          In the extension, open Applications, open this job, paste the posting into Posting text and save. It shows up
          here after the next sync. For now, paste it straight into the box above.
        </p>
        <button type="button" className="btn quiet" onClick={() => setView('closed')}>Close</button>
      </div>
    );
  }

  if (view === 'preview') {
    return (
      <div className={styles.shortcut}>
        <div className={styles.meta}>
          <h3 className={styles.fieldLabel}>Posting text saved in Jobfill</h3>
          <p className={styles.counter}>{count(saved.length)} characters</p>
        </div>
        <p className={styles.preview} id={previewId}>{saved}</p>
        <div className={styles.shortcutActions}>
          <button type="button" className="btn" disabled={disabled} onClick={() => { apply(merged); setView('closed'); }}>Merge</button>
          <button type="button" className="btn" disabled={disabled} onClick={() => { apply(saved); setView('closed'); }}>Replace</button>
          <button type="button" className="btn quiet" onClick={() => setView('closed')}>Cancel</button>
          <p className="hint">Merge adds it below what you have now. Save details to keep it.</p>
        </div>
      </div>
    );
  }

  return (
    <div className={styles.shortcutRow}>
      <button type="button" className="btn" disabled={disabled} onClick={() => setView(saved ? 'preview' : 'missing')}>
        Use posting text from Jobfill
      </button>
      <p className="hint">Pulls the text you pasted with this job in the extension, after you choose how to use it.</p>
    </div>
  );
}

function ContactLine({ contact }: { contact: JobContact }) {
  const href = mailtoHref(contact.email);
  return (
    <li className={styles.contact}>
      {contact.name
        ? <span className={styles.name}>{contact.name}</span>
        : href
          ? <a className={styles.name} href={href}>{contact.email}</a>
          : <span className={styles.name}>{contact.email}</span>}
      {contact.role && <span className={styles.role}>{contact.role}</span>}
      {contact.name && href && <a className={styles.email} href={href}>{contact.email}</a>}
    </li>
  );
}

interface ContactFieldsProps {
  row: Row;
  index: number;
  idPrefix: string;
  disabled: boolean;
  errors: Partial<Record<ContactField, string>>;
  rowError?: string;
  inputRef: (element: HTMLInputElement | null) => void;
  onChange: (field: ContactField, text: string) => void;
  onRemove: () => void;
}

function ContactFields({ row, index, idPrefix, disabled, errors, rowError, inputRef, onChange, onRemove }: ContactFieldsProps) {
  const rowErrorId = `${idPrefix}-row-error`;
  const describedBy = (field: ContactField) =>
    [errors[field] ? `${idPrefix}-${field}-error` : '', rowError && field !== 'role' ? rowErrorId : ''].filter(Boolean).join(' ') || undefined;

  const field = (name: ContactField, label: string, options: { placeholder: string; cell: string; inputMode?: 'email'; spellCheck?: boolean }) => {
    const id = `${idPrefix}-${name}`;
    const invalid = !!(errors[name] || (rowError && name !== 'role'));
    return (
      <div className={options.cell}>
        <label className={styles.srOnly} htmlFor={id}>{label}</label>
        <input
          ref={name === 'name' ? inputRef : undefined}
          id={id}
          type="text"
          value={row[name]}
          placeholder={options.placeholder}
          disabled={disabled}
          autoComplete="off"
          autoCapitalize={name === 'email' ? 'none' : undefined}
          inputMode={options.inputMode}
          spellCheck={options.spellCheck}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy(name)}
          onChange={(event) => onChange(name, event.target.value)}
        />
        {errors[name] && <p className="problem" id={`${idPrefix}-${name}-error`}>{errors[name]}</p>}
      </div>
    );
  };

  return (
    <li className={styles.editRow}>
      {field('name', `Contact ${index + 1} name`, { placeholder: 'Name', cell: styles.cellName })}
      {field('role', `Contact ${index + 1} role`, { placeholder: 'Role', cell: styles.cellRole })}
      {field('email', `Contact ${index + 1} email`, { placeholder: 'Email', cell: styles.cellEmail, inputMode: 'email', spellCheck: false })}
      <button type="button" className={styles.remove} onClick={onRemove} disabled={disabled} aria-label={`Remove contact ${index + 1}`}>
        <svg className="icon" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12" /></svg>
      </button>
      {rowError && <p className={`problem ${styles.rowError}`} id={rowErrorId}>{rowError}</p>}
    </li>
  );
}

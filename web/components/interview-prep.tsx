'use client';

import { useActionState, useEffect, useId, useRef, useState, useTransition } from 'react';
import type { FormResult } from '@/lib/actions';
import { addPrepNoteAction, deletePrepNoteAction, savePrepNoteAction } from '@/lib/actions';
import { buildEventIcs, eventSequence, icsFileName } from '@/lib/ics';
import type { IcsTiming } from '@/lib/ics';
import { TEMPLATE_LABEL, TEMPLATE_LANGUAGES, fillTemplate, templateText } from '@/lib/templates';
import type { FollowUpTemplate, FollowUpTemplates, TemplateLanguage } from '@/lib/templates';
import { timedEnd } from '@/lib/zone';
import styles from './interview-prep.module.css';

/** One interview on the job's schedule, with the words the page already knows. */
export interface PrepInterview {
  id: string;
  /** Calendar day in the owner's time zone, 2026-12-15. */
  day: string;
  time: string | null;
  notes: string;
  done: boolean;
  /** "Interview at 14:30". */
  label: string;
  /** "Tue 15 Dec". */
  when: string;
  /** The row's saved moments, in milliseconds, for the file's revision. */
  createdAt: number;
  updatedAt: number;
}

/** One saved round of preparation, newest first on the page. */
export interface PrepNoteView {
  id: string;
  notes: string;
  questions: string;
  /** When it was saved, already written in the owner's time zone. */
  when: string;
}

export interface InterviewPrepProps {
  jobId: string;
  company: string;
  role: string;
  link: string;
  location: string;
  /** The posting text saved for this job, or '' when none is. */
  posting: string;
  interviews: PrepInterview[];
  notes: PrepNoteView[];
  templates: FollowUpTemplates;
  /** The owner's time zone, so an interview's day and time become a real moment. */
  timeZone: string;
}

/**
 * Interview preparation for one job: the posting to reread, the scheduled interviews, the owner's
 * notes and questions over time, and the follow-up message. Everything stays on this page: an
 * interview downloads as a local `.ics` file and a template is only ever copied into a field the
 * owner can edit. Nothing is sent, and no calendar account is connected.
 */
export function InterviewPrep({ jobId, company, role, link, location, posting, interviews, notes, templates, timeZone }: InterviewPrepProps) {
  return (
    <section className={styles.panel} aria-labelledby="prep-h">
      <div className={styles.head}>
        <h2 id="prep-h" className="panel-title">Interview preparation</h2>
        <p className="hint">Reading, questions and your message. Nothing leaves this page on its own.</p>
      </div>

      <div className={styles.sections}>
        <section className={styles.block} aria-labelledby="prep-posting-h">
          <h3 className={styles.title} id="prep-posting-h">The posting</h3>
          {posting.trim()
            ? (
                <details className={styles.posting}>
                  <summary>Read the posting text</summary>
                  <p className={styles.postingText}>{posting}</p>
                </details>
              )
            : <p className={styles.empty}>No posting text is saved for this job. Paste it under Posting &amp; contacts above, or pull it from the extension there.</p>}
        </section>

        <section className={styles.block} aria-labelledby="prep-interviews-h">
          <h3 className={styles.title} id="prep-interviews-h">Interviews</h3>
          {interviews.length > 0 ? (
            <ul className={styles.interviews}>
              {interviews.map((interview) => (
                // Keyed on the schedule too: a rescheduled interview gets a form seeded from the new row.
                <li key={`${interview.id}:${interview.day}:${interview.time ?? ''}`}>
                  <InterviewExport
                    interview={interview}
                    company={company}
                    role={role}
                    location={location}
                    timeZone={timeZone}
                  />
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.empty}>
              No interview is scheduled. Add one under Schedule above; a job without one still keeps the notes below, and
              there is nothing to export until an interview exists.
            </p>
          )}
        </section>

        <section className={styles.block} aria-labelledby="prep-notes-h">
          <div className={styles.head}>
            <h3 className={styles.title} id="prep-notes-h">Your notes</h3>
            <p className="hint">Each save is its own entry, so notes from an earlier interview stay here.</p>
          </div>
          <PrepNoteForm jobId={jobId} />
          {notes.length > 0
            ? (
                <ol className={styles.notes}>
                  {notes.map((note) => <PrepNoteRow key={note.id} jobId={jobId} note={note} />)}
                </ol>
              )
            : <p className={styles.empty}>Nothing written yet. Add what to remember and the questions you want to ask.</p>}
        </section>

        <section className={styles.block} aria-labelledby="prep-message-h">
          <div className={styles.head}>
            <h3 className={styles.title} id="prep-message-h">Follow-up message</h3>
            <p className="hint">Filled in with this job, then yours to edit. Jobfill never sends it.</p>
          </div>
          <FollowUpMessage templates={templates} values={{ company, role, link }} />
        </section>
      </div>
    </section>
  );
}

/**
 * One new round of preparation. The fields are held here rather than in the DOM, so a validation
 * error never wipes what the owner typed. A save empties them only when they still hold exactly
 * what was sent, so text typed while the request was in flight is kept.
 */
function PrepNoteForm({ jobId }: { jobId: string }) {
  const [notes, setNotes] = useState('');
  const [questions, setQuestions] = useState('');
  const submitted = useRef({ notes: '', questions: '' });
  const [result, action, busy] = useActionState<FormResult | null, FormData>(async (previous, form) => {
    submitted.current = { notes: String(form.get('notes') ?? ''), questions: String(form.get('questions') ?? '') };
    return addPrepNoteAction(jobId, previous, form);
  }, null);
  const problem = result?.message === 'Saved.' ? null : result?.message;

  useEffect(() => {
    if (result?.message !== 'Saved.') return;
    setNotes((current) => (current === submitted.current.notes ? '' : current));
    setQuestions((current) => (current === submitted.current.questions ? '' : current));
  }, [result]);

  return (
    <form action={action} className={styles.noteForm}>
      <label className={styles.field}>
        <span>Notes</span>
        <textarea
          name="notes"
          rows={4}
          maxLength={20_000}
          value={notes}
          placeholder="What to remember, who you meet, what to reread"
          onChange={(event) => setNotes(event.target.value)}
        />
      </label>
      <label className={styles.field}>
        <span>Questions to ask</span>
        <textarea
          name="questions"
          rows={4}
          maxLength={5_000}
          value={questions}
          placeholder="One question per line"
          onChange={(event) => setQuestions(event.target.value)}
        />
      </label>
      <div className={styles.formFoot}>
        <p role="status">{problem}</p>
        <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save notes'}</button>
      </div>
    </form>
  );
}

function PrepNoteRow({ jobId, note }: { jobId: string; note: PrepNoteView }) {
  const [editing, setEditing] = useState(false);
  const [notes, setNotes] = useState(note.notes);
  const [questions, setQuestions] = useState(note.questions);
  const submitted = useRef({ notes: note.notes, questions: note.questions });
  const [result, action, busy] = useActionState<FormResult | null, FormData>(async (previous, form) => {
    submitted.current = { notes: String(form.get('notes') ?? ''), questions: String(form.get('questions') ?? '') };
    return savePrepNoteAction(jobId, note.id, previous, form);
  }, null);
  const [working, start] = useTransition();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (result?.message !== 'Updated.') return;
    // Edited again while the save was in flight: keep the form open so that text is not dropped.
    if (notes === submitted.current.notes && questions === submitted.current.questions) setEditing(false);
  }, [result, notes, questions]);

  const edit = () => {
    setNotes(note.notes);
    setQuestions(note.questions);
    setEditing(true);
  };

  if (editing) {
    return (
      <li className={styles.note}>
        <form action={action} className={styles.noteForm}>
          <label className={styles.field}>
            <span>Notes</span>
            <textarea name="notes" rows={4} maxLength={20_000} value={notes} onChange={(event) => setNotes(event.target.value)} />
          </label>
          <label className={styles.field}>
            <span>Questions to ask</span>
            <textarea name="questions" rows={4} maxLength={5_000} value={questions} onChange={(event) => setQuestions(event.target.value)} />
          </label>
          <div className={styles.formFoot}>
            <p role="status">{result?.message === 'Updated.' ? null : result?.message}</p>
            <button type="button" className="btn quiet" onClick={() => setEditing(false)} disabled={busy}>Cancel</button>
            <button type="submit" className="btn" disabled={busy}>{busy ? 'Saving…' : 'Save changes'}</button>
          </div>
        </form>
      </li>
    );
  }

  return (
    <li className={styles.note}>
      <div className={styles.noteHead}>
        <time className={styles.when}>{note.when}</time>
        <div className={styles.noteActions}>
          <button type="button" className="btn quiet" onClick={edit}>Edit</button>
          <button
            type="button"
            className="btn quiet danger"
            disabled={working}
            onClick={() => confirm('Delete these prep notes? You can’t undo this.') && start(async () => {
              setFailed(false);
              try {
                await deletePrepNoteAction(jobId, note.id);
              } catch {
                setFailed(true);
              }
            })}
          >
            Delete
          </button>
        </div>
      </div>
      {note.notes && <p className={styles.entry}>{note.notes}</p>}
      {note.questions && (
        <div className={styles.questions}>
          <h4>Questions to ask</h4>
          <p className={styles.entry}>{note.questions}</p>
        </div>
      )}
      {failed && <p role="alert" className="problem">That didn’t save. Check your connection and try again.</p>}
    </li>
  );
}

/** 14:30 plus an hour, wrapped inside the same day. */
function anHourLater(time: string): string {
  const [hour, minute] = time.split(':').map(Number);
  const end = (hour * 60 + minute + 60) % (24 * 60);
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

function InterviewExport({ interview, company, role, location, timeZone }: {
  interview: PrepInterview;
  company: string;
  role: string;
  location: string;
  timeZone: string;
}) {
  const base = useId();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [allDay, setAllDay] = useState(!interview.time);
  const [day, setDay] = useState(interview.day);
  const [start, setStart] = useState(interview.time ?? '09:00');
  const [end, setEnd] = useState(anHourLater(interview.time ?? '09:00'));
  const [place, setPlace] = useState(location);
  const [description, setDescription] = useState(interview.notes);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const show = () => {
    const what = role || 'this role';
    // Anything the owner already typed stays; only the first open fills the fields in.
    setTitle((value) => value || `Interview for ${what}${company ? ` at ${company}` : ''}`);
    setProblem(null);
    setSaved(false);
    setOpen(true);
  };

  const download = () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
      setProblem('Pick a date.');
      return;
    }
    if (!title.trim()) {
      setProblem('Give the event a title.');
      return;
    }
    let timing: IcsTiming;
    if (allDay) {
      timing = { kind: 'all-day', day };
    } else {
      // An end earlier than the start is the next morning: 23:30 to 00:30 crosses midnight.
      const times = timedEnd(day, start, end, timeZone);
      if (!times) {
        setProblem('Check the date and times.');
        return;
      }
      timing = { kind: 'timed', ...times };
    }
    const file = buildEventIcs({
      uid: `jobfill-${interview.id}`,
      title: title.trim(),
      timing,
      location: place,
      description,
      stamp: new Date(),
      sequence: eventSequence(interview.createdAt, interview.updatedAt),
    });
    const url = URL.createObjectURL(new Blob([file], { type: 'text/calendar;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = icsFileName(day);
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setProblem(null);
    setSaved(true);
  };

  return (
    <div className={styles.interview}>
      <div className={styles.interviewHead}>
        <div>
          <strong>{interview.label}</strong>
          <span className={styles.when}>{interview.done ? `Done · ${interview.when}` : interview.when}</span>
          {interview.notes && <span className={styles.interviewNotes}>{interview.notes}</span>}
        </div>
        <button type="button" className="btn" aria-expanded={open} aria-controls={`${base}-form`} onClick={() => (open ? setOpen(false) : show())}>
          {open ? 'Close export' : 'Export .ics'}
        </button>
      </div>
      {open && (
        <div className={styles.export} id={`${base}-form`}>
          <div className={styles.exportFields}>
            <label className={`${styles.field} ${styles.wide}`}>
              <span>Event title</span>
              <input type="text" value={title} maxLength={200} onChange={(event) => setTitle(event.target.value)} />
            </label>
            <label className={styles.field}>
              <span>Date</span>
              <input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
            </label>
            <div className={`${styles.field} ${styles.allDay}`}>
              <span>When</span>
              <label className={styles.checkbox}>
                <input type="checkbox" checked={allDay} onChange={(event) => setAllDay(event.target.checked)} />
                All day, no time
              </label>
            </div>
            {!allDay && (
              <>
                <label className={styles.field}>
                  <span>Starts</span>
                  <input type="time" value={start} onChange={(event) => { setStart(event.target.value); setEnd(anHourLater(event.target.value)); }} />
                </label>
                <label className={styles.field}>
                  <span>Ends</span>
                  <input type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
                </label>
              </>
            )}
            <label className={`${styles.field} ${styles.wide}`}>
              <span>Location</span>
              <input type="text" value={place} maxLength={300} onChange={(event) => setPlace(event.target.value)} />
            </label>
            <label className={`${styles.field} ${styles.wide}`}>
              <span>Description</span>
              <textarea rows={3} value={description} maxLength={5_000} onChange={(event) => setDescription(event.target.value)} />
            </label>
          </div>
          <div className={styles.formFoot}>
            <p className="hint">
              {allDay ? 'All-day events use the date only.' : `Times follow ${timeZone}; an end before the start is the next morning.`} The
              file downloads here; nothing is sent anywhere.
            </p>
            {problem && <p role="alert" className="problem">{problem}</p>}
            {saved && !problem && <p role="status" className={styles.saved}>Downloaded. Open the file to add it to your calendar.</p>}
            <button type="button" className="btn primary" onClick={download}>Download .ics</button>
          </div>
        </div>
      )}
    </div>
  );
}

function FollowUpMessage({ templates, values }: { templates: FollowUpTemplates; values: { company: string; role: string; link: string } }) {
  const [language, setLanguage] = useState<TemplateLanguage | null>(null);
  const [draft, setDraft] = useState<FollowUpTemplate>({ subject: '', body: '' });
  /** The template text as it was filled in, to tell untouched from edited. */
  const [filled, setFilled] = useState<FollowUpTemplate | null>(null);
  const [copied, setCopied] = useState(false);
  const [copyProblem, setCopyProblem] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 4000);
    return () => clearTimeout(timer);
  }, [copied]);

  const changed = filled
    ? draft.subject !== filled.subject || draft.body !== filled.body
    : draft.subject.trim() !== '' || draft.body.trim() !== '';

  const use = (next: TemplateLanguage) => {
    // Switching language replaces the fields, so an edited draft is only replaced with a yes.
    if (changed && !confirm(`Replace the message you edited with the ${TEMPLATE_LABEL[next]} template?`)) return;
    const text = fillTemplate(templates[next], values);
    setLanguage(next);
    setDraft(text);
    setFilled(text);
    setCopied(false);
    setCopyProblem(false);
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(templateText(draft));
      setCopyProblem(false);
      setCopied(true);
    } catch {
      setCopied(false);
      setCopyProblem(true);
    }
  };

  return (
    <div className={styles.message}>
      <div className={styles.languages} role="group" aria-label="Template language">
        {TEMPLATE_LANGUAGES.map((code) => (
          <button key={code} type="button" className="btn" aria-pressed={language === code} onClick={() => use(code)}>
            {TEMPLATE_LABEL[code]}
          </button>
        ))}
      </div>
      <p className="hint">
        {language
          ? 'Filled in from your Settings template. Edit it here; switching language asks first.'
          : 'Choose a language to fill in the template you saved in Settings.'}
      </p>
      <label className={styles.field}>
        <span>Subject</span>
        <input type="text" value={draft.subject} maxLength={200} onChange={(event) => setDraft((value) => ({ ...value, subject: event.target.value }))} />
      </label>
      <label className={styles.field}>
        <span>Message</span>
        <textarea rows={9} value={draft.body} maxLength={5_000} onChange={(event) => setDraft((value) => ({ ...value, body: event.target.value }))} />
      </label>
      <div className={styles.formFoot}>
        {copied && <p role="status" className={styles.saved}>Copied.</p>}
        {copyProblem && <p role="alert" className="problem">Couldn’t copy. Select the text and copy it yourself.</p>}
        <button type="button" className="btn" disabled={!language || !templateText(draft)} onClick={copy}>Copy message</button>
      </div>
    </div>
  );
}

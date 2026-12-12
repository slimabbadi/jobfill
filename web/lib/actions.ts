'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import type { Status } from '@shared/types';
import { STATUSES } from '@shared/types';
import { tagList } from '@shared/text';
import { getAuth, requireOwner } from './auth';
import { addActivity, completeActivity, deleteActivity, reopenActivity, updateActivity, readActivity } from './activities';
import { csvImportInput, importCsv, previewCsvImport, type CsvImportResult, type CsvPreview } from './csv-import';
import { dayMoment } from './dates';
import { db } from './db';
import { createDeviceToken, revokeDeviceToken } from './device-tokens';
import { acceptEmail, addFound, foundEmailEvidence, ignoreFound, ignoreEmail, rematchCached } from './emails';
import { forgetAccount, getAccount, gmailClient, revoke, unseal } from './gmail-account';
import { JUDGES } from './db/schema';
import { availableJudges, chooseJudge, currentJudge } from './judge';
import { CHANNEL, notify } from './live';
import { parseJobReference, type JobReferenceSaveResult } from './job-reference';
import { saveJobReference } from './references';
import * as store from './jobs';

// Actions are public endpoints: check who is calling, and what they sent, in each one.
const id = z.string().min(1).max(200);
const status = z.enum(STATUSES);
const refresh = () => revalidatePath('/', 'layout');

export interface FormResult {
  message: string;
  jobId?: string;
}

function readJob(form: FormData) {
  const day = String(form.get('appliedOn') ?? '');
  const arrangement = String(form.get('arrangement') ?? '');
  return store.jobInput.safeParse({
    company: form.get('company') ?? '',
    title: form.get('title') ?? '',
    location: form.get('location') ?? '',
    url: String(form.get('url') ?? '').trim(),
    notes: form.get('notes') ?? '',
    salary: form.get('salary') ?? '',
    arrangement: arrangement || null,
    tags: tagList(String(form.get('tags') ?? '')),
    favourite: form.get('favourite') === 'on',
    // A day, stored inside the owner's own calendar day so it can never slip to tomorrow.
    appliedAt: day ? dayMoment(day) : null,
  });
}

const JOB_FIELD_LABEL: Record<string, string> = {
  company: 'Company', title: 'Role', location: 'Location', url: 'Link', notes: 'Notes',
  salary: 'Salary', arrangement: 'Work arrangement', tags: 'Tags', favourite: 'Favourite',
  appliedAt: 'Applied on',
};

/** The failing field's own message, so a bad salary never blames the link. */
function jobFormError(error: z.ZodError): string {
  const issue = error.issues[0];
  const label = JOB_FIELD_LABEL[String(issue.path[0] ?? '')];
  return label ? `${label}: ${issue.message}` : issue.message;
}

/**
 * Replies are re-matched after a job write because the new text can name a company already in the
 * mail. This one helper is the only caller: the write is committed, so a rematch failure is logged
 * and never turns a success into an error reply.
 */
async function afterOwnerWrite(): Promise<void> {
  try {
    await rematchCached(db, undefined, await currentJudge(db));
  } catch (error) {
    console.error('Rematching replies after a job write failed', error);
  }
}

export async function addJobAction(_: FormResult | null, form: FormData): Promise<FormResult> {
  await requireOwner();
  const input = readJob(form);
  if (!input.success) return { message: jobFormError(input.error) };
  if (!input.data.company && !input.data.title) return { message: 'Add a company or a role.' };
  const result = await store.addJob(db, input.data, status.parse(form.get('status')));
  if (result.existed) return { message: 'You already track this job.', jobId: result.id };
  await afterOwnerWrite();
  refresh();
  redirect(`/jobs/${result.id}`);
}

export async function saveJobAction(jobId: string, _: FormResult | null, form: FormData): Promise<FormResult> {
  await requireOwner();
  const input = readJob(form);
  if (!input.success) return { message: jobFormError(input.error) };
  try {
    await store.updateJob(db, id.parse(jobId), input.data);
  } catch (error) {
    console.error('Saving the job failed', error);
    return { message: 'The job couldn’t be saved. Check your connection and try again.' };
  }
  await afterOwnerWrite();
  refresh();
  return { message: 'Saved.' };
}

export async function setStatusAction(jobId: string, next: Status): Promise<void> {
  await requireOwner();
  await store.setStatus(db, id.parse(jobId), status.parse(next));
  refresh();
}

export async function deleteJobAction(jobId: string): Promise<void> {
  await requireOwner();
  await store.deleteJob(db, id.parse(jobId));
  refresh();
  redirect('/board');
}

/** Puts an application an older add dated with its own run back on the job's own application date. */
export async function correctAppliedDateAction(jobId: string): Promise<boolean> {
  await requireOwner();
  const corrected = await store.correctImportedAppliedDate(db, id.parse(jobId));
  refresh();
  return corrected;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Puts one interview, offer or rejection on the day the owner says it happened. */
export async function setEventDateAction(jobId: string, eventId: string, expected: string, day: string): Promise<boolean> {
  await requireOwner();
  if (!DAY.test(day)) return false;
  const from = new Date(expected);
  if (Number.isNaN(from.getTime())) return false;
  // The store places the event inside that day, between its neighbours in the history.
  const saved = await store.retimeResponseEvent(db, id.parse(jobId), id.parse(eventId), from, dayMoment(day));
  if (saved) refresh();
  return saved;
}

export async function addActivityAction(jobId: string, _: FormResult | null, form: FormData): Promise<FormResult> {
  await requireOwner();
  const input = readActivity(form);
  if ('message' in input) return { message: input.message };
  const added = await addActivity(db, id.parse(jobId), input.data);
  if (!added) return { message: 'This job is no longer on your list, so nothing was scheduled.' };
  refresh();
  return { message: 'Scheduled.' };
}

export async function saveActivityAction(activityId: string, _: FormResult | null, form: FormData): Promise<FormResult> {
  await requireOwner();
  const input = readActivity(form);
  if ('message' in input) return { message: input.message };
  const saved = await updateActivity(db, id.parse(activityId), input.data);
  if (!saved) return { message: 'This scheduled item is no longer on your list.' };
  refresh();
  return { message: 'Rescheduled.' };
}

export async function completeActivityAction(activityId: string): Promise<void> {
  await requireOwner();
  await completeActivity(db, id.parse(activityId));
  refresh();
}

export async function reopenActivityAction(activityId: string): Promise<void> {
  await requireOwner();
  await reopenActivity(db, id.parse(activityId));
  refresh();
}

export async function deleteActivityAction(activityId: string): Promise<void> {
  await requireOwner();
  await deleteActivity(db, id.parse(activityId));
  refresh();
}

/** Saves the posting text and contacts for one job, exactly as the panel sends them. */
export async function saveJobReferenceAction(jobId: string, value: unknown): Promise<JobReferenceSaveResult> {
  await requireOwner();
  // The panel validated before sending, but an action is a public endpoint: parse again.
  const parsed = parseJobReference(value);
  if (!parsed.ok) return { ok: false, message: parsed.message, issues: parsed.issues };
  const saved = await saveJobReference(db, id.parse(jobId), parsed.value);
  if (!saved) return { ok: false, message: 'This job is no longer on your list, so the details weren’t saved.' };
  refresh();
  return { ok: true, value: parsed.value };
}

export async function acceptEmailAction(emailId: string, jobId: string, next: Status | null): Promise<void> {
  await requireOwner();
  await acceptEmail(db, id.parse(emailId), id.parse(jobId), status.nullable().parse(next));
  refresh();
}

export async function ignoreEmailAction(emailId: string): Promise<void> {
  await requireOwner();
  await ignoreEmail(db, id.parse(emailId));
  refresh();
}

export async function importAction(jobs: unknown): Promise<string> {
  await requireOwner();
  const parsed = store.backupJobs.safeParse(jobs);
  if (!parsed.success) return 'The job list in this backup is damaged, so nothing was imported.';
  const { added, skipped, filled } = await store.importJobs(db, parsed.data);
  await afterOwnerWrite();
  refresh();
  let message = `Added ${added} ${added === 1 ? 'job' : 'jobs'}.`;
  if (skipped) message += ` ${skipped} ${skipped === 1 ? 'was' : 'were'} already here.`;
  if (filled) message += ` Posting details and schedule were added where they were missing, for ${filled} of ${skipped === 1 ? 'it' : 'them'}.`;
  return message;
}

export type CsvPreviewResult = { ok: true; preview: CsvPreview } | { ok: false; message: string };
export type CsvImportResultMessage = { ok: true; result: CsvImportResult } | { ok: false; message: string };

/** The mapping is the owner's own choice; every other failure gets a plain message, not internals. */
const mapped = (input: ReturnType<typeof csvImportInput.parse>) =>
  typeof input.mapping.company === 'number' || typeof input.mapping.title === 'number';

/** The dry run for a spreadsheet: validates and finds duplicates without writing anything. */
export async function previewCsvImportAction(input: unknown): Promise<CsvPreviewResult> {
  await requireOwner();
  const parsed = csvImportInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: 'That file is too large or not a spreadsheet.' };
  if (!mapped(parsed.data)) return { ok: false, message: 'Map a Company or Role column before importing.' };
  try {
    return { ok: true, preview: await previewCsvImport(db, parsed.data) };
  } catch (error) {
    console.error('CSV preview failed', error);
    return { ok: false, message: 'The spreadsheet couldn’t be checked, so nothing was written.' };
  }
}

/** Writes a validated spreadsheet in one transaction, after the owner has seen the dry run. */
export async function importCsvAction(input: unknown): Promise<CsvImportResultMessage> {
  await requireOwner();
  const parsed = csvImportInput.safeParse(input);
  if (!parsed.success) return { ok: false, message: 'That file is too large or not a spreadsheet.' };
  if (!mapped(parsed.data)) return { ok: false, message: 'Map a Company or Role column before importing.' };
  let result: CsvImportResult;
  try {
    result = await importCsv(db, parsed.data);
  } catch (error) {
    console.error('CSV import failed', error);
    return { ok: false, message: 'Nothing was imported. Check your connection and try again.' };
  }
  // The write is committed. afterOwnerWrite logs any rematch failure and never throws.
  await afterOwnerWrite();
  refresh();
  return { ok: true, result };
}

export async function createDeviceTokenAction(_: { token: string } | { message: string } | null, form: FormData) {
  await requireOwner();
  const name = z.string().trim().min(1).max(80).safeParse(form.get('name'));
  if (!name.success) return { message: 'Enter a device name of up to 80 characters.' };
  const token = await createDeviceToken(db, name.data);
  revalidatePath('/settings');
  return { token };
}

export async function revokeDeviceTokenAction(form: FormData): Promise<void> {
  await requireOwner();
  await revokeDeviceToken(db, z.uuid().parse(form.get('id')));
  revalidatePath('/settings');
}

/** The worker checks and the page refreshes when it's done. */
export async function syncGmailAction(): Promise<void> {
  await requireOwner();
  await notify(db, CHANNEL.sync);
}

const foundIds = (form: FormData) => z.array(id).min(1).max(500).parse(form.getAll('id'));

/** The emails behind one found application card, loaded only when the owner opens it. */
export async function loadFoundEvidenceAction(ids: string[]) {
  await requireOwner();
  return foundEmailEvidence(db, z.array(id).min(1).max(500).parse(ids));
}

/** Adds an application found in the mail to the board. */
export async function addFoundAction(form: FormData): Promise<void> {
  await requireOwner();
  const company = z.string().trim().min(1).max(200).parse(form.get('company'));
  const role = z.string().trim().max(300).parse(form.get('role') ?? '');
  await addFound(db, foundIds(form), company, role);
  refresh();
}

export async function ignoreFoundAction(form: FormData): Promise<void> {
  await requireOwner();
  await ignoreFound(db, foundIds(form));
  refresh();
}

export async function chooseJudgeAction(form: FormData): Promise<void> {
  await requireOwner();
  const name = z.enum(JUDGES).parse(form.get('judge'));
  // Only a judge this install has a key for.
  if (!availableJudges().some((j) => j.name === name)) return;
  await chooseJudge(db, name);
  refresh();
}

export async function disconnectGmailAction(): Promise<void> {
  await requireOwner();
  const account = await getAccount(db);
  if (account) {
    await gmailClient(unseal(account.refreshToken))
      .stop()
      .catch(() => undefined);
  }
  const token = await forgetAccount(db);
  if (token) await revoke(token);
  refresh();
}

export async function signInAction(): Promise<void> {
  const { url } = await getAuth().api.signInSocial({ body: { provider: 'google', callbackURL: '/' } });
  if (url) redirect(url);
}

export async function signOutAction(): Promise<void> {
  await getAuth().api.signOut({ headers: await headers() });
  redirect('/sign-in');
}

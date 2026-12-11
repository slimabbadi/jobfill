'use server';

import { revalidatePath } from 'next/cache';
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import type { Status } from '@shared/types';
import { STATUSES } from '@shared/types';
import { getAuth, requireOwner } from './auth';
import { db } from './db';
import { createDeviceToken, revokeDeviceToken } from './device-tokens';
import { acceptEmail, addFound, foundEmailEvidence, ignoreFound, ignoreEmail, rematchCached } from './emails';
import { forgetAccount, getAccount, gmailClient, revoke, unseal } from './gmail-account';
import { JUDGES } from './db/schema';
import { availableJudges, chooseJudge, currentJudge } from './judge';
import { CHANNEL, notify } from './live';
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
  return store.jobInput.safeParse({
    company: form.get('company') ?? '',
    title: form.get('title') ?? '',
    location: form.get('location') ?? '',
    url: String(form.get('url') ?? '').trim(),
    notes: form.get('notes') ?? '',
    // Noon UTC, so the date doesn't slip a day across time zones.
    appliedAt: day ? new Date(`${day}T12:00:00Z`) : null,
  });
}

const BAD_FIELDS = 'Check the link. It should start with https://';

export async function addJobAction(_: FormResult | null, form: FormData): Promise<FormResult> {
  await requireOwner();
  const input = readJob(form);
  if (!input.success) return { message: BAD_FIELDS };
  if (!input.data.company && !input.data.title) return { message: 'Add a company or a role.' };
  const result = await store.addJob(db, input.data, status.parse(form.get('status')));
  if (result.existed) return { message: 'You already track this job.', jobId: result.id };
  await rematchCached(db, undefined, await currentJudge(db));
  refresh();
  redirect(`/jobs/${result.id}`);
}

export async function saveJobAction(jobId: string, _: FormResult | null, form: FormData): Promise<FormResult> {
  await requireOwner();
  const input = readJob(form);
  if (!input.success) return { message: BAD_FIELDS };
  await store.updateJob(db, id.parse(jobId), input.data);
  await rematchCached(db, undefined, await currentJudge(db));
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
  const { added, skipped } = await store.importJobs(db, parsed.data);
  await rematchCached(db, undefined, await currentJudge(db));
  refresh();
  return `Added ${added} ${added === 1 ? 'job' : 'jobs'}.${skipped ? ` ${skipped} already here.` : ''}`;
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

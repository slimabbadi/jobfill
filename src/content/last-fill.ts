import { FIELD_BY_KEY } from '@/lib/fields';
import type { FillFieldResult, FillReport, FillSource } from '@/lib/types';

/**
 * The most recent fill of this document, kept in memory so the panel can show what
 * changed. It holds labels and sources only: never values, page text, URLs or option
 * lists, and it is never written to storage or sent anywhere.
 *
 * The panel is a separate content script loaded on demand, so the state lives on the
 * isolated world's global: both scripts see the same fill and the same "open last fill".
 */
interface LastFillState {
  last: FillReport | null;
  listeners: Set<(report: FillReport | null) => void>;
  opener: (() => void) | null;
}

const STATE_KEY = '__jobfillLastFill';
const state: LastFillState = ((globalThis as Record<string, unknown>)[STATE_KEY] ??= {
  last: null,
  listeners: new Set(),
  opener: null,
}) as LastFillState;

export function setLastFill(report: FillReport): void {
  state.last = report;
  for (const listener of state.listeners) listener(report);
}

export function clearLastFill(): void {
  state.last = null;
  for (const listener of state.listeners) listener(null);
}

export function getLastFill(): FillReport | null {
  return state.last;
}

export function onLastFill(listener: (report: FillReport | null) => void): () => void {
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

/** The panel registers how to open its "Last fill" section; the toast action calls it. */
export function registerLastFillOpener(fn: (() => void) | null): () => void {
  state.opener = fn;
  return () => {
    if (state.opener === fn) state.opener = null;
  };
}

export function hasLastFillOpener(): boolean {
  return !!state.opener;
}

/** Shows the last fill in the panel. False when there is nothing to show or no panel. */
export function openLastFill(): boolean {
  if (!state.opener || !state.last) return false;
  state.opener();
  return true;
}

/** How a source reads in the panel and summary. Labels only, matching the panel's wording. */
export function sourceText(source: FillSource): string {
  switch (source.kind) {
    case 'profile':
      // fullName has no profile field of its own: it is built from the name pair.
      return source.key === 'fullName'
        ? 'Profile: first and last name'
        : `Profile: ${FIELD_BY_KEY.get(source.key)?.label ?? source.key}`;
    case 'answer':
      return source.learnedFrom ? `Saved answer, learned from ${source.learnedFrom}` : 'Saved answer';
    case 'resume':
      return 'Your résumé';
    case 'coverLetter':
      return 'Your cover letter';
  }
}

export interface FillSummaryEntry {
  label: string;
  source: string;
  reason?: string;
}

export interface FillSummary {
  changed: FillSummaryEntry[];
  moreChanged: number;
  leftAlone: FillSummaryEntry[];
  moreLeftAlone: number;
  failed: FillSummaryEntry[];
  moreFailed: number;
  awaiting: FillSummaryEntry[];
  moreAwaiting: number;
}

function entry(field: FillFieldResult): FillSummaryEntry {
  return { label: field.label, source: sourceText(field.source), ...(field.reason ? { reason: field.reason } : {}) };
}

function take(fields: FillFieldResult[], cap: number): [FillSummaryEntry[], number] {
  return [fields.slice(0, cap).map(entry), Math.max(0, fields.length - cap)];
}

/**
 * The report split into the summary's groups, capped so a long form stays readable.
 * The caller shows "and N more" for each remainder.
 */
export function summariseFill(report: FillReport, cap = 8): FillSummary {
  const limit = Math.max(1, cap);
  const fields = report.fields ?? [];
  const of = (outcome: FillFieldResult['outcome']) => fields.filter((field) => field.outcome === outcome);
  const [changed, moreChanged] = take(of('filled'), limit);
  const [leftAlone, moreLeftAlone] = take(of('leftAlone'), limit);
  const [failed, moreFailed] = take(of('failed'), limit);
  const [awaiting, moreAwaiting] = take(of('awaitingConfirmation'), limit);
  return { changed, moreChanged, leftAlone, moreLeftAlone, failed, moreFailed, awaiting, moreAwaiting };
}

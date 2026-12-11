import { norm } from './text';
import type { Application } from './types';

export const LINKEDIN_HOST = 'linkedin.com';
const JOBS_PATH = /^\/jobs(?:\/?$|\/(?:search|collections|view)(?:\/|$))/;
const VIEW_ID = /^\/jobs\/view\/(?:[^/]+-)?(\d+)(?:\/|$)/;

export const isLinkedInJobsPage = (url: URL) =>
  (url.hostname === LINKEDIN_HOST || url.hostname.endsWith(`.${LINKEDIN_HOST}`)) && JOBS_PATH.test(url.pathname);

export function linkedInJobId(value: string): string | undefined {
  const url = URL.parse(value) ?? URL.parse(`https://${value}`);
  if (!url || !isLinkedInJobsPage(url)) return undefined;
  const selected = url.searchParams.get('currentJobId');
  return VIEW_ID.exec(url.pathname)?.[1] ?? (selected && /^\d+$/.test(selected) ? selected : undefined);
}

interface Posting {
  id?: string;
  company: string;
  title: string;
}

type TrackedJob = Pick<Application, 'url' | 'urlKey' | 'company' | 'title' | 'status' | 'appliedAt' | 'updatedAt' | 'history'>;

export function postingNameKey({ company, title }: Posting): string | undefined {
  const name = norm(company);
  const role = norm(title);
  return name && role ? `${name}\0${role}` : undefined;
}

/** Index on storage updates so a DOM rescan doesn't walk the full job list for every card. */
export function createLinkedInMatcher(jobs: readonly TrackedJob[]) {
  const byId = new Map<string, TrackedJob>();
  const byName = new Map<string, { id?: string; job: TrackedJob }[]>();

  for (const job of jobs) {
    const id = linkedInJobId(job.url) ?? linkedInJobId(job.urlKey);
    if (id) {
      const previous = byId.get(id);
      if (!previous || job.updatedAt > previous.updatedAt) byId.set(id, job);
    }
    const name = postingNameKey(job);
    if (name) {
      const matches = byName.get(name) ?? [];
      matches.push({ id, job });
      byName.set(name, matches);
    }
  }

  return (posting: Posting): { confidence: 'id' | 'name'; job: TrackedJob } | undefined => {
    const exact = posting.id ? byId.get(posting.id) : undefined;
    if (exact) return { confidence: 'id', job: exact };

    const name = postingNameKey(posting);
    if (!name) return undefined;
    // Two different LinkedIn IDs are different postings, even when their titles coincide.
    const [candidate, second] = byName.get(name)?.filter(({ id }) => !posting.id || !id) ?? [];
    if (candidate && !second) return { confidence: 'name', job: candidate.job };
    return undefined;
  };
}

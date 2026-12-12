import { norm } from './text';
import type { Application, Status } from './types';

export const LINKEDIN_HOST = 'linkedin.com';
const JOBS_PATH = /^\/jobs(?:\/?$|\/(?:search|search-results|collections|view)(?:\/|$))/;
/**
 * LinkedIn's notification and email links go through /comm/jobs/view/<id> and redirect to the posting.
 * The posting id comes before any query string, so tracking parameters don't matter.
 */
const VIEW_ID = /^\/(?:comm\/)?jobs\/view\/(?:[^/]+-)?(\d+)(?:\/|$)/;

const isLinkedInHost = (url: URL) =>
  url.hostname === LINKEDIN_HOST || url.hostname.endsWith(`.${LINKEDIN_HOST}`);

export const isLinkedInJobsPage = (url: URL) => isLinkedInHost(url) && JOBS_PATH.test(url.pathname);

export function linkedInJobId(value: string): string | undefined {
  const url = URL.parse(value) ?? URL.parse(`https://${value}`);
  if (!url || !isLinkedInHost(url)) return undefined;
  const path = VIEW_ID.exec(url.pathname)?.[1];
  if (path) return path;
  if (!isLinkedInJobsPage(url)) return undefined;
  const selected = url.searchParams.get('currentJobId');
  return selected && /^\d+$/.test(selected) ? selected : undefined;
}

interface Posting {
  id?: string;
  company: string;
  title: string;
}

export type TrackedJob = Pick<Application, 'id' | 'url' | 'urlKey' | 'company' | 'title' | 'status' | 'appliedAt' | 'updatedAt' | 'history'>;

/** Statuses the highlighter shows: you applied (and maybe moved on) or were rejected. */
const MARKED = new Set<Status>(['applied', 'interviewing', 'offer', 'rejected']);
export const isMarked = (job: Pick<TrackedJob, 'status'>) => MARKED.has(job.status);

/**
 * "Platform Engineer (m/w/d)" and "Platform Engineer" are one posting. This mirrors cleanTitle in
 * job.ts, which every stored job went through when it was recorded; importing it here would pull
 * the ATS table into the highlighter's content-script bundle.
 */
const GENDER =
  /\s*[([]\s*(?:[mwfdxi*]\s*[/|,]\s*){1,3}[mwfdxi*]\s*[)\]]|\s*\((?:all genders?|alle geschlechter|gn)\)/gi;

/**
 * Company forms that employer pages, LinkedIn and imported mail disagree on: "Knots GmbH" is
 * "Knots". Only trailing forms are dropped, and a name never becomes empty.
 */
const LEGAL_FORM =
  /\b(?:gmbh|mbh|ag|se|kg|kgaa|ug|ohg|gbr|inc|ltd|limited|llc|corp|corporation|co|company|plc|group|gruppe|holding|bv|nv|sa|sas|sarl|oy|oyj|ab|as|aps|pty)$/;

function companyKey(company: string): string {
  let key = norm(company);
  // A name that is only a legal form, such as "SAS", stays as it is.
  for (let match = LEGAL_FORM.exec(key); match && match.index > 0; match = LEGAL_FORM.exec(key)) {
    key = key.slice(0, match.index).trimEnd();
  }
  return key;
}

export function postingNameKey({ company, title }: Posting): string | undefined {
  const name = companyKey(company);
  const role = norm(title.replace(GENDER, ' '));
  return name && role ? `${name}\0${role}` : undefined;
}

/** The row that says the most about a posting you have twice: one that's applied or rejected beats a newer save. */
const preferred = (a: TrackedJob, b: TrackedJob) =>
  isMarked(a) !== isMarked(b) ? isMarked(a) : a.updatedAt > b.updatedAt;

/** Index on storage updates so a DOM rescan doesn't walk the full job list for every card. */
export function createLinkedInMatcher(jobs: readonly TrackedJob[]) {
  const byId = new Map<string, TrackedJob>();
  const byName = new Map<string, { id?: string; job: TrackedJob }[]>();
  const byCompany = new Map<string, TrackedJob>();

  for (const job of jobs) {
    const id = linkedInJobId(job.url) ?? linkedInJobId(job.urlKey);
    if (id) {
      const previous = byId.get(id);
      if (!previous || preferred(job, previous)) byId.set(id, job);
    }
    const name = postingNameKey(job);
    if (name) {
      const matches = byName.get(name) ?? [];
      matches.push({ id, job });
      byName.set(name, matches);
    }
    const company = companyKey(job.company);
    if (company && isMarked(job)) {
      const previous = byCompany.get(company);
      if (!previous || job.updatedAt > previous.updatedAt) byCompany.set(company, job);
    }
  }

  // Another role at a company you applied to or were rejected by, when this posting isn't marked itself.
  const companyMatch = (posting: Posting) => {
    const job = byCompany.get(companyKey(posting.company));
    return job ? { confidence: 'company' as const, job } : undefined;
  };

  return (posting: Posting): { confidence: 'id' | 'name' | 'company'; job: TrackedJob } | undefined => {
    const exact = posting.id ? byId.get(posting.id) : undefined;
    if (exact && isMarked(exact)) return { confidence: 'id', job: exact };

    const name = postingNameKey(posting);
    // Two different LinkedIn IDs are different postings, even when their titles coincide. A row with
    // no ID can still be this posting: web imports and mail discovery keep no posting link. So when
    // the ID above matched a row the badge doesn't mark, such as a save, this is where the applied
    // row for the same posting is found.
    const [candidate, second] = (name && byName.get(name)?.filter(({ id }) => !posting.id || !id)) || [];
    if (candidate && !second && isMarked(candidate.job)) return { confidence: 'name', job: candidate.job };
    return companyMatch(posting);
  };
}

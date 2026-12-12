import { norm } from './text';

export interface NamedJob {
  id: string;
  company: string;
  title: string;
}

/**
 * The saved job an edit would duplicate, when the company or role was actually changed. An edit
 * that leaves the pair as it was never warns, even if another job already shares it: the owner
 * is correcting something else, not creating a twin. Company and role must both match, normalised.
 */
export function duplicateOf<T extends NamedJob>(
  draft: Pick<NamedJob, 'company' | 'title'>,
  current: (Pick<NamedJob, 'company' | 'title'> & Partial<Pick<NamedJob, 'id'>>) | null,
  others: T[],
): T | undefined {
  const company = norm(draft.company);
  const title = norm(draft.title);
  if (!company || !title) return undefined;
  if (current && norm(current.company) === company && norm(current.title) === title) return undefined;
  return others.find((other) => other.id !== current?.id
    && norm(other.company) === company && norm(other.title) === title);
}

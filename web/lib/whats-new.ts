/**
 * What the owner has already seen on Today, kept in this browser only. An event is one email waiting
 * for the owner (a reply to check, or one email of an application found in the mail), identified by a
 * one-way hash of its Gmail message id, so storage holds no mail content and no readable ids.
 */

/** Hashes of events already shown, oldest first. Lasts across visits. */
export const SEEN_KEY = 'jobfill:whats-new:seen';
/** Hashes shown in this tab, so a reload keeps them on screen without replaying the reveal. */
export const SHOWN_KEY = 'jobfill:whats-new:shown';
/** How many seen hashes are kept. Plenty for one person's open replies and found mail. */
export const SEEN_LIMIT = 500;

/** A 53-bit hash (cyrb53) of an email id, in base 36. Stable across visits, not reversible. */
export function eventKey(emailId: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < emailId.length; i++) {
    const c = emailId.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** The keys stored under a name: null when nothing is stored yet, undefined when storage can't be used. */
export function readKeys(storage: () => Storage, name: string): string[] | null | undefined {
  let raw: string | null;
  try {
    raw = storage().getItem(name);
  } catch {
    return undefined;
  }
  if (raw === null) return null;
  try {
    const keys: unknown = JSON.parse(raw);
    return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string') : null;
  } catch {
    // A damaged value starts over like a first visit.
    return null;
  }
}

/** Stores keys under a name. Says whether it worked, since a private window or full storage can refuse. */
export function writeKeys(storage: () => Storage, name: string, keys: readonly string[]): boolean {
  try {
    storage().setItem(name, JSON.stringify(keys));
    return true;
  } catch {
    return false;
  }
}

/** Adds keys to the seen list, newest last, dropping the oldest past the limit. */
export function remember(seen: readonly string[], keys: readonly string[], limit = SEEN_LIMIT): string[] {
  const added = new Set(keys);
  const next = [...seen.filter((k) => !added.has(k)), ...added];
  return next.slice(Math.max(0, next.length - limit));
}

export interface Step {
  /** The seen list to store, or null to leave storage alone. */
  seen: string[] | null;
  /** Keys on screen in this tab. */
  shown: string[];
  /** Keys revealed by this step, which animate in. */
  revealed: string[];
}

/**
 * Decides what to show for the events Today has now.
 * - The first visible visit (nothing stored) marks everything seen without showing it: a backlog isn't news.
 * - Unseen events are revealed only when the owner can see them (`canShow`: the tab is visible and the
 *   section's place is on screen). Until then they stay unseen and unshown.
 * - Keys already shown in this tab stay on screen while their event is still waiting.
 */
export function step(current: readonly string[], seen: readonly string[] | null, shown: readonly string[], canShow: boolean): Step {
  const now = new Set(current);
  const stillShown = shown.filter((k) => now.has(k));
  if (seen === null) return { seen: canShow ? remember([], current, Math.max(SEEN_LIMIT, now.size)) : null, shown: [], revealed: [] };
  const known = new Set([...seen, ...stillShown]);
  const fresh = current.filter((k) => !known.has(k));
  if (!fresh.length || !canShow) return { seen: null, shown: stillShown, revealed: [] };
  // Keep every currently waiting event, even when the queue exceeds the usual history limit.
  return { seen: remember(seen, current, Math.max(SEEN_LIMIT, now.size)), shown: [...stillShown, ...fresh], revealed: fresh };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** One plain sentence for what arrived. */
export function summary(replies: number, found: number): string {
  const parts = [
    replies && `${count(replies, 'reply', 'replies')} to check`,
    found && `${count(found, 'application', 'applications')} found in your email`,
  ].filter(Boolean);
  return `${parts.join(' and ')}.`;
}

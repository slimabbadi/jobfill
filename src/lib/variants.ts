import type { ResumeVariant, VariantLink } from './types';

/**
 * The storage budget for résumé variants. `unlimitedStorage` lifts the platform cap, so these are ours:
 * six files is a filing system the owner can still scan, and 30 MB keeps a backup under roughly 40 MB
 * once base64 inflates it. No UI in this slice; `variantCapProblem` is the one rule later steps share.
 */
export const MAX_VARIANTS = 6;
export const MAX_VARIANT_BYTES = 8 * 1024 * 1024;
export const MAX_VARIANT_TOTAL_BYTES = 30 * 1024 * 1024;
/** Room for any `data:` MIME type we store and its `;base64,` separator. */
const DATA_URL_PREFIX_ALLOWANCE = 128;
/** Base64 is 4 characters per 3 bytes, so an 8 MB file is at most this many characters plus the prefix. */
export const MAX_VARIANT_DATA_URL = Math.ceil(MAX_VARIANT_BYTES / 3) * 4 + DATA_URL_PREFIX_ALLOWANCE;
/** Corrections keep the trail without keeping every tap of a dropdown forever. */
export const MAX_CORRECTIONS = 20;

const megabytes = (bytes: number) => `${Math.round(bytes / (1024 * 1024))} MB`;

/**
 * How many bytes a base64 data URL decodes to, measured from the string itself. A restore trusts this, never
 * the sizes claimed beside the file: a hand-edited backup can declare one byte and carry a megabyte.
 */
export function dataUrlBytes(dataUrl: string): number | undefined {
  const comma = dataUrl.indexOf(',');
  if (comma < 0) return undefined;
  const payload = dataUrl.slice(comma + 1);
  const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
  return Math.floor((payload.length * 3) / 4) - padding;
}

/** Tombstones stay in the list so a past link can still read its name, but they hold no bytes. */
export const liveVariants = (variants: ResumeVariant[]): ResumeVariant[] =>
  variants.filter((variant) => !variant.deletedAt);

/**
 * The variant a recorded application gets when the owner picked none: the variant of the most recent
 * link, then (for links whose variant was deleted) the most recent link to a variant that still exists,
 * then the first live variant, then none. Derived from the links themselves, so there is no separate
 * "last choice" key to drift out of date.
 */
export function lastVariant(
  variants: ResumeVariant[],
  links: Record<string, VariantLink>,
): ResumeVariant | undefined {
  const live = liveVariants(variants);
  const newestFirst = Object.values(links).sort((a, b) => b.at - a.at);
  for (const link of newestFirst) {
    const found = live.find((variant) => variant.id === link.variantId);
    if (found) return found;
  }
  return live[0];
}

/**
 * The link to write when an application is recorded: the variant the owner picked, or the default above
 * when they picked none. A choice the owner made is never rewritten by a later fill, but an assumed link
 * is replaced when they pick one, and their pick then becomes the most recent choice. A variant that no
 * longer exists (not even as a tombstone) is never linked.
 */
export function linkFor(
  variants: ResumeVariant[],
  links: Record<string, VariantLink>,
  applicationId: string,
  variantId?: string,
  at = Date.now(),
): VariantLink | undefined {
  const existing = links[applicationId];
  if (existing?.source === 'chosen') return existing;
  if (variantId) {
    // Deleted variants keep their links, so a tombstone is a legitimate choice; an id nothing knows is not.
    const chosen = variants.find((variant) => variant.id === variantId);
    if (!chosen) return existing;
    return { variantId: chosen.id, at, source: 'chosen', corrections: [] };
  }
  if (existing) return existing;
  const fallback = lastVariant(variants, links);
  return fallback ? { variantId: fallback.id, at, source: 'default', corrections: [] } : undefined;
}

/**
 * The owner corrected which résumé a past application used. The link moves to the corrected variant and
 * the trail grows; correcting makes the record the owner's own, so it is no longer an assumption. The
 * link keeps when it was first recorded, and the job's `history` and `updatedAt` are none of this
 * function's business: a variant choice is not a status event.
 */
export function applyLinkCorrection(
  link: VariantLink | undefined,
  to: string,
  at = Date.now(),
): VariantLink {
  const corrections = [...(link?.corrections ?? []), { from: link?.variantId, to, at }];
  return {
    variantId: to,
    at: link?.at ?? at,
    source: 'chosen',
    corrections: corrections.slice(-MAX_CORRECTIONS),
  };
}

/** What the owner's variants cost: live records only, because a tombstone's bytes are gone. */
export function variantUsage(variants: ResumeVariant[]): { count: number; bytes: number } {
  const live = liveVariants(variants);
  return { count: live.length, bytes: live.reduce((sum, variant) => sum + variant.size, 0) };
}

/** The caps as one answer, so adding, replacing and restoring a variant refuse for the same reasons. */
export function variantCapProblem(variants: ResumeVariant[]): string | undefined {
  const { count, bytes } = variantUsage(variants);
  if (count > MAX_VARIANTS) return `${count} résumé variants is more than the ${MAX_VARIANTS} allowed.`;
  const tooBig = liveVariants(variants).find((variant) => variant.size > MAX_VARIANT_BYTES);
  if (tooBig) return `${tooBig.name || 'One file'} is larger than ${megabytes(MAX_VARIANT_BYTES)}.`;
  if (bytes > MAX_VARIANT_TOTAL_BYTES) {
    return `Your résumé variants add up to more than ${megabytes(MAX_VARIANT_TOTAL_BYTES)}.`;
  }
  return undefined;
}

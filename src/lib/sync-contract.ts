/**
 * The exact keys that cross the extension↔server sync boundary, pinned on purpose.
 *
 * PRODUCT.md ("Capabilities and Constraints" → the sync bullet) says what the owner's browser sends and
 * accepts. Changing a list here changes what leaves the browser, so it needs the owner's decision recorded in
 * PRODUCT.md in the same PR. The pr-guards workflow fails when this file, the sync protocol or the server's
 * sync endpoint change without PRODUCT.md. Never widen a list just to make a test pass: if a key is not here,
 * the code that sends it is the bug. Test data only: no shipped code imports this file.
 */
export const SYNC_JOB_KEYS = [
  'appliedAt', 'company', 'createdAt', 'history', 'id', 'location', 'notes', 'source', 'status', 'title',
  'updatedAt', 'url', 'urlKey',
];
export const SYNC_HISTORY_KEYS = ['at', 'status'];

/** What the extension sends to the server, by `kind`. */
export const SYNC_MUTATION_KEYS = {
  upsert: ['job', 'kind'],
  status: ['id', 'kind', 'status', 'updatedAt'],
  delete: ['id', 'kind', 'updatedAt'],
};

/** What the extension accepts from the server, by `kind`. */
export const SYNC_CHANGE_KEYS = {
  upsert: ['job', 'kind'],
  delete: ['id', 'kind'],
};

export const SYNC_PULL_KEYS = ['changes', 'cursor', 'epoch', 'more'];

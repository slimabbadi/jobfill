/**
 * The error `tabs.sendMessage` rejects with when the tab has no content script listening: a browser page, or a tab
 * opened before Jobfill was installed. Chrome and Firefox both say "Receiving end does not exist". Any other
 * rejection came from a listener that ran and failed.
 */
export function isMissingReceiver(error: unknown): boolean {
  return error instanceof Error && /Receiving end does not exist/i.test(error.message);
}

/** A `.catch` handler that drops only the missing-receiver error and rethrows everything else. */
export function ignoreMissingReceiver(error: unknown): void {
  if (!isMissingReceiver(error)) throw error;
}

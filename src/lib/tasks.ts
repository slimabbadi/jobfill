/**
 * Work that starts at an event and that nothing awaits. A rejection has nowhere to go, so it is handled
 * where the work is launched: logged here, and shown to the user where they started the action.
 */

/** A terminal `.catch` handler that logs, for `task().catch(logFailure('what it was doing'))`. */
export const logFailure = (what: string) => (error: unknown): void => {
  console.error(`Jobfill: ${what} failed:`, error);
};

/** Starts `work` and logs its failure. Use where nothing needs to tell the user. */
export function launch(what: string, work: () => Promise<unknown>): void {
  work().catch(logFailure(what));
}

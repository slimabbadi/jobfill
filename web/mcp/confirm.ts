import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { ErrorCode, McpError, type ElicitResult } from '@modelcontextprotocol/sdk/types.js';

export type ConfirmationFailure = 'unsupported' | 'declined' | 'cancelled' | 'invalid' | 'timeout' | 'error';

export type Confirmation =
  | { ok: true }
  | { ok: false; reason: ConfirmationFailure; message: string };

/**
 * Asks the person through the MCP client, never through the model.
 *
 * The confirmation is a fresh elicitation on every write. A tool argument can never stand in for
 * it, and anything other than an accepted form with `confirm: true` leaves the database untouched.
 * A client that does not advertise form elicitation is refused rather than assumed to agree.
 */
export async function confirmWithOwner(
  server: McpServer,
  message: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Confirmation> {
  const cancelled = {
    ok: false as const,
    reason: 'cancelled' as const,
    message: 'The request was cancelled, so nothing was changed.',
  };
  if (signal?.aborted) return cancelled;
  // Form elicitation is what shows the prompt; a client that only advertises URL elicitation
  // cannot display it, so the write is refused instead of attempted.
  if (!server.server.getClientCapabilities()?.elicitation?.form) {
    return {
      ok: false,
      reason: 'unsupported',
      message:
        'This client cannot show the owner confirmation (MCP elicitation is not supported), ' +
        'so nothing was changed. Use a client that supports elicitation, or make the change in Jobfill.',
    };
  }

  let answer: ElicitResult;
  try {
    answer = await server.server.elicitInput(
      {
        mode: 'form',
        message,
        requestedSchema: {
          type: 'object',
          properties: {
            confirm: {
              type: 'boolean',
              title: 'Confirm this change',
              description: 'Yes writes to your Jobfill database. No leaves everything as it is.',
              default: false,
            },
          },
          required: ['confirm'],
        },
      },
      { timeout: timeoutMs, signal },
    );
  } catch (error) {
    if (signal?.aborted) return cancelled;
    if (error instanceof Error && error.name === 'AbortError') return cancelled;
    if (error instanceof McpError && error.code === ErrorCode.RequestTimeout) {
      return { ok: false, reason: 'timeout', message: 'The confirmation timed out, so nothing was changed.' };
    }
    return {
      ok: false,
      reason: 'error',
      message: 'The confirmation could not be shown, so nothing was changed.',
    };
  }

  if (signal?.aborted) return cancelled;
  if (answer.action === 'decline') {
    return { ok: false, reason: 'declined', message: 'The owner declined, so nothing was changed.' };
  }
  if (answer.action === 'cancel') {
    return { ok: false, reason: 'cancelled', message: 'The owner cancelled, so nothing was changed.' };
  }
  if (answer.action !== 'accept' || answer.content?.confirm !== true) {
    return {
      ok: false,
      reason: 'invalid',
      message: 'The confirmation was not given explicitly, so nothing was changed.',
    };
  }
  return { ok: true };
}

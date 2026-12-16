import { errorMessage } from '../ids.js';

/**
 * Why a stored provider session can no longer be resumed. `request_too_large` is
 * not damage: the session's history has outgrown what the provider's endpoint
 * accepts in one request, so every further turn on it fails the same way.
 */
export type ProviderSessionCorruptionReason = 'missing_tool_output' | 'request_too_large' | 'turn_desync';

export class ProviderSessionCorruptionError extends Error {
  readonly name = 'ProviderSessionCorruptionError';

  constructor(
    readonly providerSessionId: string,
    readonly reason: ProviderSessionCorruptionReason,
    cause: unknown,
  ) {
    super(`Provider session ${providerSessionId} is corrupted (${reason}): ${errorMessage(cause)}`, {
      cause,
    });
  }
}

export function isProviderSessionCorruptionError(
  error: unknown,
): error is ProviderSessionCorruptionError {
  return error instanceof ProviderSessionCorruptionError;
}

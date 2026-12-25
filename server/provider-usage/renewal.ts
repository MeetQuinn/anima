import type { ProviderUsageError } from '../../shared/provider-usage.js';
import { decodeJwtPayload, numberValue, record, resetAtFromValue, stringValue } from './providers/common.js';

/** A provider CLI's stored sign-in, as far as it tells how long it lasts. */
export interface StoredSignIn {
  accessToken: string;
  expiresAt?: unknown;
  refreshToken?: unknown;
}

/**
 * A rejected token has two causes that look alike from here. Either it ran out
 * while the CLI wasn't running, and the CLI renews it the next time it runs; or
 * the sign-in itself is over. Only the second needs a person, so the first gets
 * its own error type. A sign-in that doesn't tell counts as over.
 */
export function explainUnauthorized(error: ProviderUsageError, signIn: StoredSignIn | undefined): ProviderUsageError {
  if (error.type !== 'unauthorized' || !signIn || !renewsOnRun(signIn)) return error;
  return { ...error, message: 'The sign-in is renewed the next time the provider runs.', type: 'awaiting_renewal' };
}

function renewsOnRun({ accessToken, expiresAt, refreshToken }: StoredSignIn): boolean {
  const renewal = stringValue(refreshToken);
  const now = Date.now();
  const ended = dateMs(expiresAt) ?? jwtEndMs(accessToken);
  if (!renewal || ended === undefined || ended > now) return false;
  const renewalEnds = jwtEndMs(renewal);
  return renewalEnds === undefined || renewalEnds > now;
}

function dateMs(value: unknown): number | undefined {
  const iso = resetAtFromValue(value);
  return iso ? Date.parse(iso) : undefined;
}

function jwtEndMs(token: string): number | undefined {
  const end = numberValue(record(decodeJwtPayload(token))?.exp);
  return end === undefined ? undefined : end * 1_000;
}

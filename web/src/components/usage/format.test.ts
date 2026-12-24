import { expect, it } from 'vitest';
import type { ProviderUsageRow } from '@shared/provider-usage';
import { extraValue, providerLine, providerUsageErrorMessage } from './format';

it.each([
  ['62500.0000000000', '62,500'],
  ['1234.0500', '1,234.05'],
  ['0.0000100', '0.00001'],
  ['9007199254740993.00002', '9,007,199,254,740,993.00002'],
  ['-1200.00', '-1,200'],
  ['Free', 'Free'],
])('formats balance %s without discarding precision or labels', (balance, expected) => {
  expect(extraValue({ label: 'Credits', balance })).toBe(expected);
});

it('keeps currencies, remaining amounts, unlimited and missing values distinct', () => {
  expect(extraValue({ label: 'Balance', balance: '1020.5000', currency: 'USD' })).toBe('1,020.5 USD');
  expect(extraValue({ label: 'Credits', limit: 5000, used: 1250 })).toBe('3,750');
  expect(extraValue({ label: 'Credits', limit: 5000, currency: 'credits' })).toBe('5,000 credits');
  expect(extraValue({ label: 'Credits', unlimited: true })).toBe('∞');
  expect(extraValue({ label: 'Credits' })).toBe('—');
});

it('shows a not_configured error, such as agy update, and hides an unknown one', () => {
  const row = (error: ProviderUsageRow['error']): ProviderUsageRow => ({
    checkedAt: '2026-11-27T08:00:00.000Z',
    error,
    extras: [],
    label: 'Antigravity',
    provider: 'antigravity-cli',
    source: 'native',
    status: 'unavailable',
    windows: [],
  });
  const update = 'Antigravity CLI 1.1.10 cannot report quota; 1.1.11 or later can (`agy update`).';
  expect(providerUsageErrorMessage(row({ message: update, type: 'not_configured' }))).toBe(update);
  expect(providerUsageErrorMessage(row({ message: 'agy exited with code 1', type: 'unknown' }))).toBeNull();
});

it('says in one line whose account it is and what is left, or what is wrong', () => {
  const row = (extra: Partial<ProviderUsageRow>): ProviderUsageRow => ({
    checkedAt: '2026-11-27T08:00:00.000Z',
    extras: [],
    label: 'Codex',
    provider: 'codex-cli',
    source: 'native',
    status: 'available',
    windows: [],
    ...extra,
  });
  const connection = { credential: 'helper', method: 'api-key', scope: 'machine-default', status: 'configured' } as const;
  expect(providerLine(row({
    account: 'op@example.com',
    extras: [{ balance: 'pro', label: 'Plan' }, { balance: '62487.4210000000', label: 'Credits' }],
  }))).toEqual({ text: 'op@example.com · Pro · 62,487 credits' });
  // An API key has no sign-in to be wrong and no quota to be missing.
  expect(providerLine(row({ connection: { ...connection, endpoint: 'http://127.0.0.1:18318' }, status: 'unavailable' })))
    .toEqual({ text: 'API key · 127.0.0.1:18318', trouble: false });
  expect(providerLine(row({ error: { message: 'expired', type: 'unauthorized' }, status: 'unavailable' })))
    .toEqual({ text: 'Sign-in expired', trouble: true });
  // One that only waits for its provider to run is not trouble.
  expect(providerLine(row({ error: { message: 'renews', type: 'awaiting_renewal' }, label: 'Codex', status: 'unavailable' })))
    .toEqual({ text: 'Usage shows after Codex runs again' });
  // Credentials that couldn't be told are neither signed out nor connected.
  expect(providerLine(row({ connection: { ...connection, credential: 'none', method: 'unknown', status: 'unknown' }, status: 'unavailable' })).text)
    .toBe('Credentials · Not checked');
  expect(providerLine(undefined)).toEqual({ text: 'Not configured' });
});

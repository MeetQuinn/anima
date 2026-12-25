import type {
  ProviderUsageExtra,
  ProviderUsageRow,
} from '@shared/provider-usage';

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

/** "1h 26m", "5d", "3m" from an ISO reset timestamp */
export function formatReset(resetsAt: string, now: Date): string {
  const ms = new Date(resetsAt).getTime() - now.getTime();
  if (ms <= 0) return 'now';
  const totalMin = Math.round(ms / 60_000);
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return h > 0 ? `${d}d ${h}h` : `${d}d`;
  if (h > 0) return m > 0 ? `${h}h ${m}m` : `${h}h`;
  return `${m}m`;
}

/** "12s ago", "3m ago", "1h ago" */
export function formatAgo(checkedAt: string, now: Date): string {
  const s = Math.round((now.getTime() - new Date(checkedAt).getTime()) / 1000);
  if (s < 60) return 'just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  return `${Math.floor(m / 60)}h ago`;
}

/** Green while there is room; it only changes when what's left is worth knowing. */
export function meterColor(remaining: number): string {
  if (remaining >= 20) return 'bg-health-ok';
  return remaining >= 5 ? 'bg-health-warn' : 'bg-health-error';
}

function planLabel(value: string): string {
  const labels: Record<string, string> = {
    TYPE_FREE: 'Free',
    TYPE_PURCHASE: 'Paid',
    TYPE_SUBSCRIPTION: 'Subscription',
    TYPE_TRIAL: 'Trial',
  };
  if (labels[value]) return labels[value];
  if (!value.startsWith('TYPE_')) return value.charAt(0).toUpperCase() + value.slice(1);
  return value
    .replace(/^TYPE_/, '')
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

function exactAmount(value: string | number): string {
  const raw = String(value);
  if (!/^-?\d+(?:\.\d+)?$/.test(raw)) return raw;
  const [integer, fraction] = raw.split('.');
  const grouped = integer!.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const decimals = fraction?.replace(/0+$/, '');
  return decimals ? `${grouped}.${decimals}` : grouped;
}

/** Providers report balances to ten decimals. At a glance nobody reads past the cents, or past the unit in the thousands. */
function roundAmount(value: string | number): string {
  const size = Math.abs(Number(value));
  if (!Number.isFinite(size) || String(value).trim() === '' || size < 0.01) return exactAmount(value);
  return Number(value).toLocaleString('en-US', { maximumFractionDigits: size >= 1_000 ? 0 : 2 });
}

/** Format a non-Plan extra row value (balances, credits, …), exact unless asked to round. */
export function extraValue(e: ProviderUsageExtra, { round = false } = {}): string {
  if (e.unlimited) return '∞';
  const amount = e.balance ?? (e.limit !== undefined && e.used !== undefined ? e.limit - e.used : e.limit);
  if (amount === undefined) return '—';
  const label = round ? roundAmount(amount) : exactAmount(amount);
  return e.currency ? `${label} ${e.currency}` : label;
}

export function providerUsageErrorMessage(row: ProviderUsageRow): string | null {
  if (!row.error || row.error.type === 'unknown' || row.error.type === 'awaiting_renewal') return null;
  if (row.error.type === 'network_error') {
    return `Usage check could not reach ${row.label}. Refresh to try again.`;
  }
  return row.error.message;
}

/** The Plan extra becomes a chip next to the provider name; the rest stay rows. */
export function splitExtras(extras: ProviderUsageExtra[]): {
  plan: string | null;
  rest: ProviderUsageExtra[];
} {
  const planExtra = extras.find((e) => e.label.toLowerCase() === 'plan' && e.balance !== undefined);
  return {
    plan: planExtra?.balance !== undefined ? planLabel(planExtra.balance) : null,
    rest: extras.filter((e) => e !== planExtra),
  };
}

export function formatContextTokens(tokens: number): string {
  if (tokens % 1024 === 0) return `${tokens / 1024}k`;
  return `${Math.round(tokens / 1_000)}k`;
}

const METHODS = { 'api-key': 'API key', cloud: 'Cloud provider', subscription: 'Subscription', unknown: 'Credentials' };

/** How the provider is reached. What isn't there, or couldn't be told, is said; what is there needs no word. */
export function connectionLabel(connection: NonNullable<ProviderUsageRow['connection']>): string {
  const missing = { configured: '', 'not-configured': ' · No credential detected', unknown: ' · Not checked' };
  return METHODS[connection.method] + missing[connection.status];
}

function endpointHost(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return endpoint;
  }
}

const TROUBLE: Record<string, string> = {
  network_error: 'Unreachable',
  not_configured: 'Not configured',
  unauthorized: 'Sign-in expired',
};

/** Its token ran out while it wasn't running, and it renews that itself. Nothing is wrong, and nothing is to be done. */
function awaitsRenewal(usage: ProviderUsageRow): boolean {
  return usage.error?.type === 'awaiting_renewal';
}

/** Why there is nothing to show, when a provider that should answer doesn't. */
export function usageTrouble(usage: ProviderUsageRow): string | null {
  if (usage.status === 'available') return null;
  if (usage.connection && usage.connection.method !== 'subscription') return null;
  if (awaitsRenewal(usage)) return `Shows after ${usage.label} runs again`;
  return (usage.error && TROUBLE[usage.error.type]) ?? 'Unavailable';
}

/** One line under a provider's name: the account it runs on, or what is wrong with it. */
export function providerLine(usage: ProviderUsageRow | undefined): { text: string; trouble?: boolean } {
  if (!usage) return { text: 'Not configured' };
  const connection = usage.connection;
  if (connection && connection.method !== 'subscription') {
    const at = connection.endpoint ? ` · ${endpointHost(connection.endpoint)}` : '';
    return { text: connectionLabel(connection) + at, trouble: connection.status === 'not-configured' };
  }
  if (awaitsRenewal(usage)) return { text: `Usage shows after ${usage.label} runs again` };
  const trouble = usageTrouble(usage);
  if (trouble) return { text: trouble, trouble: usage.error?.type !== 'not_configured' };
  const { plan, rest } = splitExtras(usage.extras);
  const amounts = rest
    .filter((extra) => extra.balance === undefined || Number.isFinite(Number(extra.balance)))
    .map((extra) => `${extra.unlimited ? 'Unlimited' : extraValue(extra, { round: true })} ${extra.label.toLowerCase()}`);
  const parts = [usage.account, plan, ...amounts, usage.stale ? 'cached' : null].filter(Boolean);
  return { text: parts.join(' · ') || (usage.windows.length > 0 ? '' : 'Available') };
}

/** Arguments as the editor holds them, one per line. */
export function runtimeArgsFromEditor(value: string): string[] {
  return value
    .replaceAll('\r\n', '\n')
    .split('\n')
    .filter((line) => line.trim().length > 0);
}

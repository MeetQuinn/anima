import type { ProviderCliRow } from '@shared/provider-cli';
import type { ProviderLoginRow } from '@shared/provider-login';
import type { ProviderUsageRow } from '@shared/provider-usage';
import { ChevronRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { BrandIcon } from './BrandIcon';
import { WindowRow } from './WindowRow';
import { providerLine } from './format';

/** Sign-in belongs to a provider whose own login is in use, not to an API key or a cloud account. */
export function usableLogin(login: ProviderLoginRow | undefined, usage: ProviderUsageRow | undefined) {
  const method = usage?.connection?.method;
  return login && login.state !== 'unsupported' && method !== 'api-key' && method !== 'cloud' ? login : undefined;
}

/**
 * A provider at a glance: whose account it runs on, how much is left of it, and
 * the one thing to do about it, if there is one. Everything else is in its dialog,
 * which the whole row opens.
 */
export function ProviderRow({
  management,
  usage,
  usageLoading,
  login: anyLogin,
  now,
  onOpen,
  onUpdate,
}: {
  management: ProviderCliRow;
  usage?: ProviderUsageRow;
  usageLoading: boolean;
  login?: ProviderLoginRow;
  now: Date;
  onOpen: () => void;
  onUpdate: () => void;
}) {
  const { label, operation: last } = management;
  const operation = last.provider === management.provider ? last.status : undefined;
  const login = usableLogin(anyLogin, usage);
  const signingIn = login?.operation.status === 'running';
  const installing = operation === 'running';
  const line = installing
    ? { text: 'Installing…' }
    : operation === 'failed'
      ? { text: 'Update failed', trouble: true }
      : signingIn
        ? { text: 'Waiting for you to sign in…' }
        : providerLine(usage);
  const action = installing
    ? null
    : signingIn || login?.state === 'signed_out'
      ? { label: signingIn ? 'Continue' : 'Sign in', run: onOpen }
      : management.updateAvailable
        ? { label: 'Update', run: onUpdate }
        : null;

  return (
    <li className="group relative py-4">
      <div className="flex items-center gap-4">
        <BrandIcon provider={management.provider} label={label} />
        <div className="min-w-0 flex-1">
          <p className="font-serif text-[16px] font-medium leading-snug text-text">{label}</p>
          {usageLoading ? (
            <span aria-hidden className="mt-1.5 block h-3 w-40 animate-pulse rounded-sm bg-surface-hover" />
          ) : (
            line.text && (
              <p className={`break-words font-sans text-[13px] leading-snug ${line.trouble ? 'text-health-error' : 'text-text-muted'}`}>
                {line.text}
              </p>
            )
          )}
        </div>
        {/* The whole row is its hit area. */}
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={`Manage ${label}`}
          onClick={onOpen}
          className="order-last inline-flex h-8 shrink-0 items-center rounded-md font-sans text-[13px] font-medium text-text-muted outline-none after:absolute after:-inset-x-2.5 after:inset-y-0 after:rounded-md focus-visible:after:outline focus-visible:after:-outline-offset-1 focus-visible:after:outline-accent"
        >
          <ChevronRight className="size-4 text-text-subtle transition-colors group-hover:text-text" aria-hidden="true" />
        </button>
        {action && (
          <Button
            variant="outline"
            aria-label={`${action.label} ${label}`}
            onClick={action.run}
            className="relative z-[1] h-11 rounded-md px-3 md:h-8"
          >
            {action.label}
          </Button>
        )}
      </div>
      {!usageLoading && usage && usage.windows.length > 0 && usage.status === 'available' && (
        <div className="mt-3 grid gap-x-10 gap-y-3 pl-15 sm:grid-cols-2 md:pr-8">
          {usage.windows.map((w) => (
            <WindowRow key={w.label} w={w} now={now} />
          ))}
        </div>
      )}
    </li>
  );
}

import type { ProviderCliRow } from '@shared/provider-cli';
import type { ProviderLoginRow } from '@shared/provider-login';
import type { ProviderUsageRow } from '@shared/provider-usage';
import { Button, RowButton } from '@/components/ui/button';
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
  const signIn = !installing && (signingIn ? 'Continue' : login?.state === 'signed_out' && 'Sign in');

  return (
    <li className="group relative py-4">
      <div className="flex items-center gap-4">
        <BrandIcon provider={management.provider} label={label} />
        <div className="min-w-0 flex-1">
          <p className="type-name font-medium text-text">{label}</p>
          {usageLoading ? (
            <span aria-hidden className="mt-1.5 block h-3 w-40 animate-pulse rounded-sm bg-surface-hover" />
          ) : (
            line.text && (
              <p className={`break-words type-ui ${line.trouble ? 'text-health-error' : 'text-text-muted'}`}>
                {line.text}
              </p>
            )
          )}
        </div>
        {!installing && !signIn && management.updateAvailable && (
          <Button variant="offer" aria-label={`Update ${label}`} onClick={onUpdate} size="row" className="z-1">
            Update
          </Button>
        )}
        <RowButton verb={signIn || 'Manage'} of={label} variant={signIn ? 'outline' : 'quiet'} onClick={onOpen} />
      </div>
      {!usageLoading && usage && usage.windows.length > 0 && usage.status === 'available' && (
        <div className="mt-3 grid gap-x-10 gap-y-3 pl-15 sm:grid-cols-2">
          {usage.windows.map((w) => (
            <WindowRow key={w.label} w={w} now={now} />
          ))}
        </div>
      )}
    </li>
  );
}

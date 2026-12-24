import { useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2 } from 'lucide-react';
import { PublicUrl, type PublicUrlCheck } from '@shared/public-url';
import { checkPublicUrl, fetchPublicUrl, publicUrlCheckKey, publicUrlKey, savePublicUrl } from '@/api/public-url';
import { linearSetupKey } from '@/api/linear';
import { Button } from '@/components/ui/button';
import { ConnectionHeader, Notice, OwnPage, fieldClass, inlineAction } from '@/views/agents/profile/Connection';
import { EditAffordance, Section } from '@/views/agents/profile/Primitives';

/**
 * One input + Save for the instance-wide public address. Used on the Server
 * page and inline in the Linear dialog when no address is set yet; both save
 * the same global setting.
 */
export function PublicAddressForm({
  initial,
  onSaved,
  onCancel,
  autoFocus = false,
}: {
  initial?: string;
  onSaved?: (publicUrl: string) => void;
  onCancel?: () => void;
  autoFocus?: boolean;
}) {
  const client = useQueryClient();
  const [value, setValue] = useState(initial ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const unchanged = Boolean(initial) && value.trim() === initial;
  async function save(event: FormEvent) {
    event.preventDefault();
    const parsed = PublicUrl.safeParse(value);
    if (!parsed.success) {
      setError('Use a public HTTPS address with no path, like https://anima.example.com.');
      return;
    }
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const result = await savePublicUrl(parsed.data);
      client.setQueryData(publicUrlKey, result);
      await client.invalidateQueries({ queryKey: linearSetupKey });
      await client.invalidateQueries({ queryKey: publicUrlCheckKey });
      setValue(result.publicUrl ?? parsed.data);
      setSaved(true);
      onSaved?.(result.publicUrl ?? parsed.data);
    } catch {
      setError('Couldn’t save the address. Try again.');
    } finally {
      setBusy(false);
    }
  }
  const ownPage = useContext(OwnPage);
  const inputId = useId();
  const errorId = `${inputId}-error`;
  return (
    <form
      noValidate
      onSubmit={(event) => void save(event)}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && onCancel && !busy) {
          event.preventDefault();
          onCancel();
        }
      }}
      className="space-y-2"
    >
      <label htmlFor={inputId} className="sr-only">
        Public address
      </label>
      <div className={`flex flex-col ${ownPage ? 'gap-4' : 'gap-2 md:flex-row'}`}>
        <input
          id={inputId}
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          autoFocus={autoFocus}
          value={value}
          disabled={busy}
          placeholder="https://anima.example.com"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => {
            setValue(event.target.value);
            setSaved(false);
            setError('');
          }}
          className={`${fieldClass} ${ownPage ? '!h-11 shrink-0 !text-[14px]' : 'md:flex-1'}`}
        />
        <div className="flex shrink-0 items-center gap-2">
          <Button type="submit" disabled={busy || unchanged || !value.trim()} className={`flex-1 ${ownPage ? 'text-[14px] md:h-11' : 'md:flex-none'}`}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
          {onCancel && (
            <Button type="button" variant="quiet" disabled={busy} onClick={onCancel} className="flex-1 md:flex-none">
              Cancel
            </Button>
          )}
        </div>
      </div>
      {error && (
        <p id={errorId} role="alert" className="font-sans text-[13px] leading-5 text-health-error">
          {error}
        </p>
      )}
      {saved && !error && (
        <p role="status" className="flex items-center gap-1.5 font-sans text-[13px] text-health-ok">
          <Check className="size-3.5" aria-hidden="true" /> Saved for all agents
        </p>
      )}
    </form>
  );
}

const REMOTE_ACCESS = 'https://anima.meetquinn.ai/guide/remote-access';
const GUIDE = `${REMOTE_ACCESS}#give-anima-a-public-address`;
const PASSWORD_GUIDE = `${REMOTE_ACCESS}#set-a-password`;

const textLink =
  'underline decoration-text-subtle/40 underline-offset-2 outline-none hover:text-text hover:decoration-text-muted focus-visible:outline focus-visible:outline-accent';

function GuideLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={textLink}>
      {children}
    </a>
  );
}

/** How to point an address here is a page of its own. */
export function PublicAddressGuide() {
  return <GuideLink href={GUIDE}>How to set one up</GuideLink>;
}

/** The first step of a platform that calls this computer, while there is no address to call. */
export function PublicAddressStep({
  platform,
  onSaved,
  ...logo
}: {
  platform: string;
  logo: string;
  logoFills?: boolean;
  onSaved: () => void;
}) {
  return (
    <div className="space-y-5">
      <ConnectionHeader {...logo} title="Give Anima a public address">
        {platform} needs an HTTPS address that reaches this machine. Every agent uses the same one. <PublicAddressGuide />
      </ConnectionHeader>
      <PublicAddressForm autoFocus onSaved={onSaved} />
    </div>
  );
}

function failureText(check: PublicUrlCheck): string {
  const http = check.status ? ` (HTTP ${check.status})` : '';
  switch (check.failure) {
    case 'gateway':
      return `A sign-in page or access rule answered${http}. Bypass /webhooks/ in your gateway (for example, Cloudflare Access).`;
    case 'elsewhere':
      return `Something responded${http}, but not this dashboard. Make sure this address forwards to this dashboard.`;
    case 'timeout':
      return 'Timed out after 5 seconds. Check that your tunnel or proxy is running.';
    case 'not_configured':
      return 'No public address is saved yet.';
    default:
      return `Couldn’t reach this dashboard at this address${http}. Check that your tunnel or proxy is running and points here.`;
  }
}

/**
 * Shown when the check opened the dashboard through the address without signing
 * in. A warning only: Anima serves the address either way.
 */
function OpenDashboardWarning() {
  return (
    <Notice title="Anyone can open the dashboard at this address">
      No sign-in was required, so anyone with this address can reach your agents and settings.{' '}
      <GuideLink href={PASSWORD_GUIDE}>Set a password</GuideLink>, or put a sign-in gateway in front of it that lets{' '}
      /webhooks/ through.
    </Notice>
  );
}

/**
 * Something in front asked for credentials (401) or refused (403). A redirect alone
 * is not that: an ordinary host or path redirect answers 3xx too.
 */
const asksFirst = (status: number) => status === 401 || status === 403;
const redirected = (status: number) => status >= 300 && status < 400;

/**
 * What the check saw at a reachable address that did not open the dashboard. Only
 * a 401 or 403 is reported as something asking first; any other answer, such as a
 * redirect, an error or an unexpected page, leaves the question open.
 */
function protection(check: PublicUrlCheck) {
  if (check.passwordSet) return 'A password protects it.';
  const status = check.dashboard?.status;
  const seen = status === undefined ? undefined : redirected(status) ? `was redirected (HTTP ${status})` : `returned HTTP ${status}`;
  if (status !== undefined && asksFirst(status))
    return `No dashboard password. The address asked for sign-in or refused access (HTTP ${status}).`;
  return (
    <>
      No dashboard password. {seen ? `The dashboard check ${seen}; access protection is unconfirmed.` : 'Access protection is unconfirmed.'}{' '}
      <GuideLink href={PASSWORD_GUIDE}>Set a password</GuideLink>
    </>
  );
}

function usePublicUrlCheck(publicUrl: string) {
  return useQuery({
    queryKey: [...publicUrlCheckKey, publicUrl],
    queryFn: checkPublicUrl,
    retry: false,
    staleTime: 60_000,
  });
}

/**
 * Whether requests through the saved address arrive at this dashboard, and whether
 * the dashboard opens there without signing in. It does not cover the runtime's
 * receiver or the app in Linear; "Last event" on a connected agent is that
 * evidence. Runs when shown and after every save.
 */
export function PublicAddressCheck({ publicUrl }: { publicUrl: string }) {
  const check = usePublicUrlCheck(publicUrl);
  const again = (
    <button
      type="button"
      disabled={check.isFetching}
      onClick={() => void check.refetch()}
      className={`${inlineAction} -my-3 md:-my-1`}
    >
      Check again
    </button>
  );
  if (check.isPending || (check.isFetching && !check.data?.reachable)) {
    return (
      <p role="status" className="flex items-center gap-1.5 font-sans text-[13px] leading-5 text-text-muted">
        <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> Checking the address…
      </p>
    );
  }
  if (check.isError || !check.data) {
    return (
      <p role="alert" className="font-sans text-[13px] leading-5 text-health-error">
        Couldn’t run the check. {again}
      </p>
    );
  }
  const result = check.data;
  const open = result.dashboard?.open === true;
  return (
    <div className="space-y-2.5">
      {result.reachable ? (
        <p role="status" className="font-sans text-[13px] leading-5 text-text-muted">
          <Check className="mr-1.5 inline size-3.5 text-health-ok" aria-hidden="true" />
          Reaches this dashboard. {!open && protection(result)} {again}
        </p>
      ) : (
        <Notice title="Not reachable">
          {failureText(result)} {again}
        </Notice>
      )}
      {open && <OpenDashboardWarning />}
    </div>
  );
}

/**
 * The same check where the address is not the subject: nothing until it finds
 * something wrong. After that it stays, so checking again shows the answer.
 */
export function PublicAddressTrouble({ publicUrl, children }: { publicUrl: string; children: ReactNode }) {
  const { data, isError } = usePublicUrlCheck(publicUrl);
  const wrong = isError || Boolean(data && (!data.reachable || data.dashboard?.open));
  const [shown, setShown] = useState(wrong);
  if (wrong && !shown) setShown(true);
  if (!shown) return null;
  return (
    <div className="space-y-1 border-t border-border-soft pt-4">
      {children}
      <PublicAddressCheck publicUrl={publicUrl} />
    </div>
  );
}

export default function PublicUrlSettings() {
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState(false);
  const address = useRef<HTMLDivElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (!editing && wasEditing.current) address.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const query = useQuery({ queryKey: publicUrlKey, queryFn: fetchPublicUrl, retry: false });
  const publicUrl = query.data?.publicUrl;
  return (
    <div id="public-url">
      <Section title="Public address">
        {query.isPending && (
          <p role="status" className="py-3 font-sans text-[13px] text-text-muted">
            Loading…
          </p>
        )}
        {query.isError && (
          <div className="flex items-center gap-3 py-2">
            <p role="alert" className="font-sans text-[13px] leading-5 text-health-error">
              Couldn’t load the public address.
            </p>
            <Button variant="outline" size="row" onClick={() => void query.refetch()}>
              Retry
            </Button>
          </div>
        )}
        {query.data && (
          <div className="space-y-2 py-3">
            {publicUrl && !editing ? (
              <>
                <EditAffordance
                  ref={address}
                  label={`Edit public address, ${publicUrl}`}
                  onEdit={() => {
                    setSaved(false);
                    setEditing(true);
                  }}
                >
                  <span className="break-all font-serif text-[15px] leading-6 text-text">{publicUrl}</span>
                </EditAffordance>
                {saved && (
                  <p role="status" className="font-sans text-[13px] leading-5 text-health-ok">
                    Saved for all agents
                  </p>
                )}
                <PublicAddressCheck publicUrl={publicUrl} />
              </>
            ) : (
              <>
                <p className="pb-1 font-sans text-[13px] leading-5 text-text-muted">
                  {publicUrl ? (
                    'If you change this address, update existing Linear apps’ webhook and callback URLs too.'
                  ) : (
                    <>
                      Linear and Zoom need an address that reaches this computer. Slack doesn’t.{' '}
                      <PublicAddressGuide />
                    </>
                  )}
                </p>
                <PublicAddressForm
                  initial={publicUrl}
                  autoFocus={editing}
                  onCancel={publicUrl ? () => setEditing(false) : undefined}
                  onSaved={() => {
                    setSaved(true);
                    setEditing(false);
                  }}
                />
              </>
            )}
          </div>
        )}
      </Section>
    </div>
  );
}

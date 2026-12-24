import { useContext, useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PublicUrl, type PublicUrlCheck } from '@shared/public-url';
import { checkPublicUrl, fetchPublicUrl, publicUrlCheckKey, publicUrlKey, savePublicUrl } from '@/api/public-url';
import { linearSetupKey } from '@/api/linear';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/field';
import { TextLink } from '@/components/ui/link';
import { Done, InlineError, LoadError, Notice, Working } from '@/components/ui/notice';
import { Editable, Row, RowNote } from '@/components/ui/rows';
import { OwnPage } from '@/components/ui/steps';
import { ConnectionHeader } from '@/views/agents/profile/Connection';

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
        <Input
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
          className={ownPage ? 'shrink-0 md:h-11' : 'md:flex-1'}
        />
        <div className="flex shrink-0 items-center gap-2">
          <Button type="submit" disabled={busy || unchanged || !value.trim()} className={`flex-1 ${ownPage ? 'md:h-11' : 'md:flex-none'}`}>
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
        <div id={errorId}>
          <InlineError>{error}</InlineError>
        </div>
      )}
      {saved && !error && <Done>Saved for all agents</Done>}
    </form>
  );
}

const REMOTE_ACCESS = 'https://anima.meetquinn.ai/guide/remote-access';
const GUIDE = `${REMOTE_ACCESS}#give-anima-a-public-address`;
const PASSWORD_GUIDE = `${REMOTE_ACCESS}#set-a-password`;
const SIGN_IN_GUIDE = `${REMOTE_ACCESS}#if-you-want-the-whole-dashboard-there-too`;

/** How to point an address here is a page of its own. */
export function PublicAddressGuide() {
  return <TextLink href={GUIDE}>How to set one up</TextLink>;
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
 * Whether requests through the saved address arrive at this dashboard, and whether
 * the dashboard opens there without signing in: Anima serves the address either way.
 * It does not cover the runtime's receiver or the app in Linear; "Last event" on a
 * connected agent is that evidence. Runs when shown and after every save.
 */
function PublicAddressCheck({ publicUrl }: { publicUrl: string }) {
  const check = usePublicUrlCheck(publicUrl);
  const again = (
    <Button variant="quiet" size="inline" disabled={check.isFetching} onClick={() => void check.refetch()}>
      Check again
    </Button>
  );
  if (check.isPending || (check.isFetching && isWrong(check.data))) return <Working>Checking the address…</Working>;
  if (check.isError) return <InlineError>Couldn’t run the check. {again}</InlineError>;
  const { reachable, dashboard } = check.data;
  if (reachable && !dashboard?.open) return <Done>It works</Done>;
  return (
    <div className="space-y-2.5">
      {!reachable && (
        <Notice title="Not reachable">
          {failureText(check.data)} {again}
        </Notice>
      )}
      {dashboard?.open && (
        <Notice title="Anyone can open the dashboard at this address">
          <TextLink href={PASSWORD_GUIDE}>Set a password</TextLink>, or{' '}
          <TextLink href={SIGN_IN_GUIDE}>put a sign-in page in front of it</TextLink>. {reachable && again}
        </Notice>
      )}
    </div>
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

const isWrong = (check?: PublicUrlCheck) => Boolean(check && (!check.reachable || check.dashboard?.open));

/** False until the check finds something wrong. After that it stays, so checking again shows the answer. */
function useTrouble(publicUrl: string) {
  const { data, isError } = usePublicUrlCheck(publicUrl);
  const wrong = isError || isWrong(data);
  const [trouble, setTrouble] = useState(wrong);
  if (wrong && !trouble) setTrouble(true);
  return trouble || wrong;
}

/** The check where the address is not the subject: nothing until it finds something wrong. */
export function PublicAddressTrouble({ publicUrl, children }: { publicUrl: string; children: ReactNode }) {
  if (!useTrouble(publicUrl)) return null;
  return (
    <div className="space-y-1 border-t border-border-soft pt-4">
      {children}
      <PublicAddressCheck publicUrl={publicUrl} />
    </div>
  );
}

/**
 * The dashboard has no password, and the check saw no one ask for a sign-in (401) or
 * refuse (403) at the address. Any other answer, such as a redirect or an error, may
 * or may not be something in front of it, so this says only what is known.
 */
function mayBeOpen(check?: PublicUrlCheck) {
  const status = check?.dashboard?.status;
  return Boolean(check?.reachable && !check.passwordSet && !check.dashboard?.open && status !== 401 && status !== 403);
}

/** Under the saved address: nothing while it works, unless it was saved just now. */
function SavedAddressNote({ publicUrl, justSaved }: { publicUrl: string; justSaved: boolean }) {
  const { data } = usePublicUrlCheck(publicUrl);
  const trouble = useTrouble(publicUrl);
  return (
    <>
      {(justSaved || trouble) && (
        <div className="mt-1.5">
          <PublicAddressCheck publicUrl={publicUrl} />
        </div>
      )}
      {mayBeOpen(data) && (
        <RowNote>
          The dashboard has no password. <TextLink href={PASSWORD_GUIDE}>Set a password</TextLink>
        </RowNote>
      )}
    </>
  );
}

/** Where Linear and Zoom reach this computer, for every agent. */
export function PublicAddressRow() {
  const [editing, setEditing] = useState(false);
  const [justSaved, setJustSaved] = useState(false);
  // The keyboard comes back to what opened the field.
  const opener = useRef<HTMLElement>(null);
  const wasEditing = useRef(false);
  useEffect(() => {
    if (!editing && wasEditing.current) opener.current?.focus();
    wasEditing.current = editing;
  }, [editing]);
  const opens = (element: HTMLElement | null) => {
    opener.current = element;
  };
  function edit() {
    setJustSaved(false);
    setEditing(true);
  }
  const query = useQuery({ queryKey: publicUrlKey, queryFn: fetchPublicUrl, retry: false });
  const publicUrl = query.data?.publicUrl;
  return (
    <Row
      id="public-url"
      label="Public address"
      field={editing}
      action={
        query.data &&
        !publicUrl &&
        !editing && (
          <Button ref={opens} variant="outline" size="row" onClick={edit}>
            Add address
          </Button>
        )
      }
    >
      {query.isError && !query.data && (
        <LoadError onRetry={() => void query.refetch()}>Couldn’t load the public address.</LoadError>
      )}
      {query.data && !editing && !publicUrl && 'Lets Linear and Zoom reach this computer'}
      {!editing && publicUrl && (
        <>
          <Editable ref={opens} label={`Edit public address, ${publicUrl}`} onEdit={edit}>
            <span className="break-all">{publicUrl}</span>
          </Editable>
          <SavedAddressNote key={publicUrl} publicUrl={publicUrl} justSaved={justSaved} />
        </>
      )}
      {editing && (
        <>
          <PublicAddressForm
            initial={publicUrl}
            autoFocus
            onCancel={() => setEditing(false)}
            onSaved={() => {
              setJustSaved(true);
              setEditing(false);
            }}
          />
          <RowNote className="mt-2">
            {publicUrl ? 'Update the webhook and callback URLs in your Linear apps too.' : <PublicAddressGuide />}
          </RowNote>
        </>
      )}
    </Row>
  );
}

import type { ReactNode } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { QRCode } from 'react-qr-code';

import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import { fieldClass, quietLink, StepActions, type StepAction } from './Connection';

export const FEISHU_CONNECT_SLOW_SOFTEN_MS = 15_000;

const sentence = 'font-sans text-[13px] leading-5 text-text-muted';

export function FeishuCreatingAppLabel() {
  return (
    <span className="inline-flex items-center gap-2">
      <Loader2 className="h-4 w-4 animate-spin" />
      Creating your Feishu app…
    </span>
  );
}

export function FeishuConnectingAppLabel() {
  return (
    <span className="inline-flex items-center gap-2">
      <Loader2 className="h-4 w-4 animate-spin" />
      Connecting…
    </span>
  );
}

export function FeishuSlowLine() {
  return (
    <p role="status" className={sentence}>
      This is taking longer than usual.
    </p>
  );
}

/** The new app waits to be confirmed in Feishu: scanned from here, or opened on the phone itself. */
export function FeishuConnectAffordances({
  verificationUrl,
  actions,
  children,
}: {
  verificationUrl: string;
  /** What the step ends with; on a phone, around the button that opens Feishu. */
  actions: (open?: ReactNode) => ReactNode;
  children?: ReactNode;
}) {
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <div>
        <div className="space-y-3">
          <p className={sentence}>Confirm the new app in Feishu to finish connecting.</p>
          {children}
        </div>
        {actions(
          <Button render={<a href={verificationUrl} rel="noreferrer" target="_blank" />}>
            Open Feishu
            <ExternalLink className="size-3.5" aria-hidden />
          </Button>,
        )}
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center gap-6">
        <span className="shrink-0 rounded-lg border border-border-soft bg-white p-3">
          <QRCode value={verificationUrl} size={144} bgColor="#ffffff" fgColor="#1c1a17" level="M" />
        </span>
        <div className="flex flex-col items-start gap-2.5">
          <p className="font-serif text-[15px] leading-6 text-text">Scan with Feishu to confirm the new app.</p>
          <a className={`${quietLink} gap-1.5`} href={verificationUrl} rel="noreferrer" target="_blank">
            Open in your browser
            <ExternalLink className="size-3" aria-hidden />
          </a>
          {children}
        </div>
      </div>
      {actions()}
    </div>
  );
}

export function FeishuExistingCredentialsCard({
  appId,
  appSecret,
  disabled,
  onAppId,
  onAppSecret,
  onSubmit,
  saving,
  back,
  other,
  children,
}: {
  appId: string;
  appSecret: string;
  disabled: boolean;
  onAppId: (value: string) => void;
  onAppSecret: (value: string) => void;
  onSubmit: () => void;
  saving: boolean;
  back?: StepAction;
  /** The other way to connect, beside this one. */
  other?: StepAction;
  /** What came of the last try. */
  children?: ReactNode;
}) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <div className="space-y-4">
        <FeishuCredentialField label="App ID" placeholder="cli_…" value={appId} onChange={onAppId} />
        <FeishuCredentialField label="App Secret" secret value={appSecret} onChange={onAppSecret} />
        <p className={sentence}>
          Find these under Credentials &amp; Basic Info in the Feishu Developer Console. The app must
          receive events over a long-lived connection.
        </p>
        {children}
      </div>
      <StepActions back={back} other={other}>
        <Button type="submit" disabled={disabled}>
          {saving ? <FeishuConnectingAppLabel /> : 'Connect Feishu app'}
        </Button>
      </StepActions>
    </form>
  );
}

function FeishuCredentialField({
  label,
  onChange,
  placeholder,
  secret = false,
  value,
}: {
  label: string;
  onChange: (value: string) => void;
  placeholder?: string;
  secret?: boolean;
  value: string;
}) {
  return (
    <label className="block space-y-1">
      <span className="block font-sans text-[13px] text-text-muted">{label}</span>
      <input
        autoComplete="off"
        className={`${fieldClass} font-mono`}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        spellCheck={false}
        type={secret ? 'password' : 'text'}
        value={value}
      />
    </label>
  );
}

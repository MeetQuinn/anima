import type { ReactNode } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { QRCode } from 'react-qr-code';

import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import { buttonRow, dialogButton, fieldClass, quietLink } from './Connection';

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
export function FeishuConnectAffordances({ verificationUrl, children }: { verificationUrl: string; children?: ReactNode }) {
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <>
        <p className={sentence}>Confirm the new app in Feishu to finish this step.</p>
        <div className={`${buttonRow} pt-1`}>
          <Button className={dialogButton} render={<a href={verificationUrl} rel="noreferrer" target="_blank" />}>
            Open Feishu
            <ExternalLink className="size-3.5" aria-hidden />
          </Button>
          {children}
        </div>
      </>
    );
  }

  return (
    <div className="flex items-center gap-5 pt-1">
      <span className="shrink-0 rounded-lg border border-border-soft bg-white p-2.5">
        <QRCode value={verificationUrl} size={136} bgColor="#ffffff" fgColor="#1c1a17" level="M" />
      </span>
      <div className="flex min-w-0 flex-col items-start gap-2.5">
        <p className={sentence}>Scan with Feishu to confirm it.</p>
        <a className={`${quietLink} gap-1.5`} href={verificationUrl} rel="noreferrer" target="_blank">
          Open in your browser
          <ExternalLink className="size-3" aria-hidden />
        </a>
        {children}
      </div>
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
  children,
}: {
  appId: string;
  appSecret: string;
  disabled: boolean;
  onAppId: (value: string) => void;
  onAppSecret: (value: string) => void;
  onSubmit: () => void;
  saving: boolean;
  /** The other way to connect, beside this one. */
  children?: ReactNode;
}) {
  return (
    <form
      className="space-y-3 pt-1"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
    >
      <FeishuCredentialField label="App ID" placeholder="cli_…" value={appId} onChange={onAppId} />
      <FeishuCredentialField label="App Secret" secret value={appSecret} onChange={onAppSecret} />
      <p className={sentence}>
        Find these under Credentials &amp; Basic Info in the Feishu Developer Console. The app must
        receive events over a long-lived connection.
      </p>
      <div className={buttonRow}>
        <Button type="submit" className={dialogButton} disabled={disabled}>
          {saving ? <FeishuConnectingAppLabel /> : 'Connect Feishu app'}
        </Button>
        {children}
      </div>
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

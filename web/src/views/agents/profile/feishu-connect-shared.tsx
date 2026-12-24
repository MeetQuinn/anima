import type { ReactNode } from 'react';
import { ExternalLink, Loader2 } from 'lucide-react';
import { QRCode } from 'react-qr-code';

import { Button, ButtonLink } from '@/components/ui/button';
import { FormField, Input } from '@/components/ui/field';
import { TextLink } from '@/components/ui/link';
import { ButtonRow } from '@/components/ui/steps';
import { useIsMobile } from '@/hooks/use-mobile';

export const FEISHU_CONNECT_SLOW_SOFTEN_MS = 15_000;

const sentence = 'type-ui text-text-muted';

export function FeishuCreatingAppLabel() {
  return (
    <span className="inline-flex items-center gap-2">
      <Loader2 className="animate-spin" aria-hidden="true" />
      Creating your Feishu app…
    </span>
  );
}

export function FeishuConnectingAppLabel() {
  return (
    <span className="inline-flex items-center gap-2">
      <Loader2 className="animate-spin" aria-hidden="true" />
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
        <ButtonRow className="pt-1">
          <ButtonLink href={verificationUrl}>
            Open Feishu
            <ExternalLink aria-hidden="true" />
          </ButtonLink>
          {children}
        </ButtonRow>
      </>
    );
  }

  return (
    <div className="flex items-center gap-5 pt-1">
      <span className="shrink-0 rounded-md border border-border-soft bg-white p-2.5">
        <QRCode value={verificationUrl} size={136} bgColor="#ffffff" fgColor="#1c1a17" level="M" />
      </span>
      <div className="flex min-w-0 flex-col items-start gap-2.5">
        <p className={sentence}>Scan with Feishu to confirm it.</p>
        <TextLink className="inline-flex items-center gap-1.5 type-ui text-text-muted" href={verificationUrl}>
          Open in your browser
          <ExternalLink className="size-3.5" aria-hidden="true" />
        </TextLink>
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
      <FormField label="App ID">
        {(field) => (
          <Input
            {...field}
            mono
            autoComplete="off"
            spellCheck={false}
            placeholder="cli_…"
            value={appId}
            onChange={(event) => onAppId(event.target.value)}
          />
        )}
      </FormField>
      <FormField label="App Secret">
        {(field) => (
          <Input
            {...field}
            mono
            type="password"
            autoComplete="off"
            spellCheck={false}
            value={appSecret}
            onChange={(event) => onAppSecret(event.target.value)}
          />
        )}
      </FormField>
      <p className={sentence}>
        Find these under Credentials &amp; Basic Info in the Feishu Developer Console. The app must
        receive events over a long-lived connection.
      </p>
      <ButtonRow>
        <Button type="submit" disabled={disabled}>
          {saving ? <FeishuConnectingAppLabel /> : 'Connect Feishu app'}
        </Button>
        {children}
      </ButtonRow>
    </form>
  );
}

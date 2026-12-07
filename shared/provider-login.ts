import { z } from 'zod';

import type { ProviderKind } from './provider-catalog.js';
import { ProviderUsageKind } from './provider-usage.js';

// Provider sign-in run from the dashboard. Anima never handles the credential:
// it runs the provider's own login subcommand with the runtime command the
// operator configured, relays the URL (and device code) the CLI prints, and
// reports how the child exited. The provider CLI writes its own credential
// store, so a wrapper such as a multi-account router receives the login too.
//
// A `paste` sign-in goes one step further: the sign-in page hands the person a
// one-time authorization code and the CLI waits for it on stdin, so the panel
// passes that code through. It is not the credential (the CLI redeems it with
// a verifier only that process holds); Anima writes it to the child and keeps
// no copy.

export const ProviderLoginMode = z.enum(['browser', 'device', 'paste']);
export type ProviderLoginMode = z.infer<typeof ProviderLoginMode>;

export interface ProviderLoginSpec {
  /** Login arguments per mode. The panel offers only the modes listed here. */
  args: Partial<Record<ProviderLoginMode, string[]>>;
  /** Minutes until the printed code or link stops working; the run is cut off then. */
  expiresAfterMinutes: number;
  /** Prompt the CLI prints while it waits for a pasted code; dropped from a reported failure line. */
  pastePrompt?: string;
  statusArgs: string[];
  /** Set when the status command prints one JSON object: the status line is this field of it. */
  statusJsonField?: string;
}

export const PROVIDER_LOGIN_SPECS: Partial<Record<ProviderKind, ProviderLoginSpec>> = {
  // `claude auth login` is one command for both cases: it opens the sign-in
  // page on the Anima machine when it can, and it always prints a link whose
  // page shows a code to paste back, which is how a remote machine signs in.
  'claude-code': {
    args: { paste: ['auth', 'login'] },
    expiresAfterMinutes: 15,
    pastePrompt: 'Paste code here if prompted >',
    statusArgs: ['auth', 'status'],
    statusJsonField: 'authMethod',
  },
  'codex-cli': {
    args: { browser: ['login'], device: ['login', '--device-auth'] },
    expiresAfterMinutes: 15,
    statusArgs: ['login', 'status'],
  },
};

export function providerLoginSpec(provider: ProviderKind): ProviderLoginSpec | undefined {
  return PROVIDER_LOGIN_SPECS[provider];
}

/** A provider's sign-in modes in the order the panel offers them. */
export function providerLoginModes(spec: ProviderLoginSpec | undefined): ProviderLoginModeOption[] {
  if (!spec) return [];
  return ProviderLoginMode.options.flatMap((mode) => {
    const args = spec.args[mode];
    return args ? [{ args, mode }] : [];
  });
}

export const ProviderLoginOperation = z.object({
  code: z.string().optional(),
  /** When a pasted code was last handed to the CLI. The code itself is not kept. */
  codeSubmittedAt: z.string().optional(),
  completedAt: z.string().optional(),
  error: z.string().optional(),
  expiresAt: z.string().optional(),
  mode: ProviderLoginMode.optional(),
  startedAt: z.string().optional(),
  status: z.enum(['idle', 'running', 'succeeded', 'failed', 'cancelled']),
  url: z.string().optional(),
});
export type ProviderLoginOperation = z.infer<typeof ProviderLoginOperation>;

export const ProviderLoginModeOption = z.object({
  /** What the mode runs after the runtime command, so the panel can name it. */
  args: z.array(z.string()),
  mode: ProviderLoginMode,
});
export type ProviderLoginModeOption = z.infer<typeof ProviderLoginModeOption>;

export const ProviderLoginRow = z.object({
  checkedAt: z.string().optional(),
  /** The runtime command the login runs through, as configured (name or absolute path). */
  command: z.string(),
  /** One line from `login status`, redacted; present when the CLI printed one. */
  detail: z.string().optional(),
  /** The sign-in modes this provider's CLI offers; empty when the dashboard cannot sign it in. */
  modes: z.array(ProviderLoginModeOption),
  operation: ProviderLoginOperation,
  provider: ProviderUsageKind,
  state: z.enum(['signed_in', 'signed_out', 'unknown', 'unsupported']),
});
export type ProviderLoginRow = z.infer<typeof ProviderLoginRow>;

export const ProviderLoginStatusResponse = z.object({
  providers: z.array(ProviderLoginRow),
});
export type ProviderLoginStatusResponse = z.infer<typeof ProviderLoginStatusResponse>;

export const ProviderLoginStartRequest = z.object({ mode: ProviderLoginMode }).strict();
export type ProviderLoginStartRequest = z.infer<typeof ProviderLoginStartRequest>;

// The code a sign-in page shows for pasting back: one line of printable
// characters. Whitespace inside it is refused so a request cannot type a
// second line into the CLI.
export const ProviderLoginCodeRequest = z
  .object({
    code: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .regex(/^[\x21-\x7e]+$/),
  })
  .strict();
export type ProviderLoginCodeRequest = z.infer<typeof ProviderLoginCodeRequest>;

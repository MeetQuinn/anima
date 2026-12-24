import { z } from "zod";

export const ProviderUsageKind = z.enum([
  "claude-code",
  "codex-cli",
  "kimi-cli",
  "grok-cli",
  "opencode-cli",
  "pi",
  "antigravity-cli",
]);
export type ProviderUsageKind = z.infer<typeof ProviderUsageKind>;

export const ProviderUsageErrorType = z.enum([
  // The token ran out while the provider wasn't running; it renews it itself when it runs.
  "awaiting_renewal",
  "network_error",
  "not_configured",
  "parse_error",
  "unauthorized",
  "unknown",
]);
export type ProviderUsageErrorType = z.infer<typeof ProviderUsageErrorType>;

export const ProviderUsageWindow = z.object({
  label: z.string(),
  remainingPercent: z.number().min(0).max(100),
  resetsAt: z.string().optional(),
  usedPercent: z.number().min(0).max(100).optional(),
  windowSeconds: z.number().int().positive().optional(),
});
export type ProviderUsageWindow = z.infer<typeof ProviderUsageWindow>;

export const ProviderUsageExtra = z.object({
  balance: z.string().optional(),
  currency: z.string().optional(),
  label: z.string(),
  limit: z.number().optional(),
  unlimited: z.boolean().optional(),
  used: z.number().optional(),
});
export type ProviderUsageExtra = z.infer<typeof ProviderUsageExtra>;

export const ProviderUsageError = z.object({
  attempts: z.number().int().positive().optional(),
  message: z.string(),
  status: z.number().int().min(100).max(599).optional(),
  type: ProviderUsageErrorType,
});
export type ProviderUsageError = z.infer<typeof ProviderUsageError>;

// Configuration evidence only, never proof that a request or credential works.
export const ProviderConnection = z.object({
  credential: z.enum([
    "environment",
    "helper",
    "stored-login",
    "stored-key",
    "none",
  ]),
  endpoint: z.string().optional(),
  method: z.enum(["subscription", "api-key", "cloud", "unknown"]),
  scope: z.literal("machine-default"),
  status: z.enum(["configured", "not-configured", "unknown"]),
});
export type ProviderConnection = z.infer<typeof ProviderConnection>;

export const ProviderUsageRow = z.object({
  account: z.string().max(320).optional(),
  accountId: z.string().optional(),
  active: z.boolean().optional(),
  checkedAt: z.string(),
  connection: ProviderConnection.optional(),
  error: ProviderUsageError.optional(),
  extras: z.array(ProviderUsageExtra),
  label: z.string(),
  provider: ProviderUsageKind,
  source: z.enum(["native", "private-api"]),
  stale: z.boolean().optional(),
  status: z.enum(["available", "unavailable"]),
  windows: z.array(ProviderUsageWindow),
});
export type ProviderUsageRow = z.infer<typeof ProviderUsageRow>;

export const ProviderUsageResponse = z.object({
  providers: z.array(ProviderUsageRow),
});
export type ProviderUsageResponse = z.infer<typeof ProviderUsageResponse>;

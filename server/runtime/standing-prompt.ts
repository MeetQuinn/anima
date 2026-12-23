import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveAnimaReferencePaths, type AnimaReferencePaths } from './anima-reference.js';
import { renderPromptTemplate } from './prompt-template.js';

const TEMPLATE_FILE = 'runtime-standing-prompt.md';
const DEFAULT_ROLE = 'general-purpose Anima agent';

let cachedTemplate: string | undefined;

export interface AnimaRuntimeProfile {
  displayName: string;
  referencePaths?: AnimaReferencePaths;
  role?: string;
  /** The agent's own Slack identity; when present, the standing prompt tells the agent who it is on Slack. */
  slackIdentity?: {
    handle?: string;
    userId: string;
  };
  /** The agent's Linear app user from its installation; the name is absent for older installations. */
  linearIdentity?: {
    appUserId: string;
    name?: string;
  };
  transports: {
    feishu: boolean;
    linear?: boolean;
    zoom?: boolean;
    slack: boolean;
  };
}

export function promptIdentity(profile: Pick<AnimaRuntimeProfile, 'displayName' | 'role'>) {
  const name = profile.displayName.trim() || 'Anima agent';
  const role = stripTrailingPeriod(profile.role?.trim() || DEFAULT_ROLE);
  return { name, role };
}

export function buildAnimaRuntimeProfile(profile: AnimaRuntimeProfile): string {
  const { name, role } = promptIdentity(profile);
  const referencePaths = profile.referencePaths ?? resolveAnimaReferencePaths();
  return renderPromptTemplate(readBundledTemplate(), {
    docsPath: referencePaths.docsPath ?? '',
    feishu: profile.transports.feishu,
    linear: profile.transports.linear === true,
    zoom: profile.transports.zoom === true,
    linearAppUserId: profile.linearIdentity?.appUserId ?? '',
    linearName: profile.linearIdentity?.name ?? '',
    hasDocs: Boolean(referencePaths.docsPath),
    hasLocalSource: Boolean(referencePaths.sourcePath),
    hasLinearIdentity: Boolean(profile.linearIdentity?.appUserId),
    hasLinearName: Boolean(profile.linearIdentity?.name),
    hasSlackIdentity: Boolean(profile.slackIdentity?.userId),
    name,
    role,
    slack: profile.transports.slack,
    slackHandle: normalizeSlackHandle(profile.slackIdentity?.handle) ?? name,
    slackUserId: profile.slackIdentity?.userId ?? '',
    sourcePath: referencePaths.sourcePath ?? '',
  });
}

function normalizeSlackHandle(handle: string | undefined): string | undefined {
  if (!handle) return undefined;
  return handle.startsWith('@') ? handle.slice(1) : handle;
}

function readBundledTemplate(): string {
  if (cachedTemplate !== undefined) return cachedTemplate;
  const moduleDir = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    // Runtime from compiled dist/server/runtime/standing-prompt.js.
    join(moduleDir, '..', '..', '..', 'templates', TEMPLATE_FILE),
    // Direct TS/dev execution from server/runtime/standing-prompt.ts.
    join(moduleDir, '..', '..', 'templates', TEMPLATE_FILE),
  ];
  for (const path of candidates) {
    try {
      cachedTemplate = readFileSync(path, 'utf8');
      return cachedTemplate;
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }
  throw new Error(`Runtime standing prompt template not found: ${TEMPLATE_FILE}`);
}

function stripTrailingPeriod(value: string): string {
  return value.endsWith('.') ? value.slice(0, -1) : value;
}

function isMissingFile(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT');
}

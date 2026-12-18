import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { resolveAnimaHome } from '../anima-home.js';
import { ignoreChildStdinErrors } from '../providers/child-process.js';
import { defaultServerSettingsService, type ServerSettingsService } from '../settings/settings.service.js';
import { cleanServiceEnv } from './env.js';
import { liveProviderModels } from './provider-model-probes.js';
import { readLastServicesRestart, servicesRestartLogPath, servicesRestartResultPath } from './restart-result.js';
import type { ProviderModelCatalog } from './model-list-parsers.js';
import type { ServerInfo, ServicesRestartResponse } from '../../shared/server-info.js';
import {
  PROVIDER_CATALOG,
  type ProviderAvailability,
  type ProviderKind,
} from '../../shared/provider-catalog.js';

const execFileAsync = promisify(execFile);
const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const RESTART_AFTER_RESPONSE_DELAY_MS = 250;

export interface PreparedServicesRestart {
  response: ServicesRestartResponse;
  spawn: () => Promise<void>;
}

export interface SystemServiceOptions {
  animactlScript?: string;
  commandPresent?: (command: string, args: string[]) => Promise<boolean>;
  commit?: Promise<string | undefined> | string;
  now?: () => Date;
  providerModels?: (command: string, kind: ProviderKind) => Promise<ProviderModelCatalog>;
  packageVersion?: () => Promise<string>;
  projectRoot?: string;
  restartDelayMs?: number;
  settings?: ServerSettingsService;
  startedAt?: string;
}

export type { ProviderModelCatalog } from './model-list-parsers.js';

export class SystemServiceError extends Error {}

export class SystemService {
  private readonly animactlScript: string;
  private readonly commandPresent: (command: string, args: string[]) => Promise<boolean>;
  private readonly commit: Promise<string | undefined>;
  private readonly now: () => Date;
  private readonly providerModels: (command: string, kind: ProviderKind) => Promise<ProviderModelCatalog>;
  private readonly packageVersion: () => Promise<string>;
  private readonly projectRoot: string;
  private readonly restartDelayMs: number;
  private readonly settings: ServerSettingsService;
  private readonly startedAt: string;

  constructor(options: SystemServiceOptions = {}) {
    this.projectRoot = options.projectRoot ?? PROJECT_ROOT;
    this.animactlScript = options.animactlScript ?? join(this.projectRoot, 'dist/server/cli/animactl.js');
    this.commandPresent = options.commandPresent ?? commandPresent;
    this.commit = Promise.resolve(options.commit ?? gitShortCommit(this.projectRoot));
    this.now = options.now ?? (() => new Date());
    this.providerModels = options.providerModels ?? liveProviderModels;
    this.packageVersion = options.packageVersion ?? (() => packageVersion(this.projectRoot));
    this.restartDelayMs = options.restartDelayMs ?? RESTART_AFTER_RESPONSE_DELAY_MS;
    this.settings = options.settings ?? defaultServerSettingsService;
    this.startedAt = options.startedAt ?? this.now().toISOString();
  }

  async providerAvailability(): Promise<{ providers: ProviderAvailability[] }> {
    return {
      providers: await Promise.all(
        PROVIDER_CATALOG.map(async (entry) => {
          const present = await this.commandPresent(entry.command, providerPresenceArgs(entry.kind));
          if (!present || !(entry.dynamicModels || entry.liveModels))
            return {
              kind: entry.kind,
              present,
            };
          const checkedAt = this.now().toISOString();
          try {
            return {
              checkedAt,
              kind: entry.kind,
              present,
              ...(await this.providerModels(entry.command, entry.kind)),
            };
          } catch (error) {
            return {
              checkedAt,
              kind: entry.kind,
              modelCheckError: error instanceof Error ? error.message : String(error),
              present,
            };
          }
        }),
      ),
    };
  }

  async serverInfo(): Promise<ServerInfo> {
    const animaHome = resolveAnimaHome();
    const [config, version, commit, lastRestart] = await Promise.all([
      this.settings.readConfig(),
      this.packageVersion(),
      this.commit,
      readLastServicesRestart(animaHome),
    ]);
    const track = config.track ?? config.releaseTrack ?? 'stable';
    return {
      animaHome,
      ...(commit ? { commit } : {}),
      dashboardPort: config.dashboardPort ?? 4174,
      docsUrl: docsUrl(track),
      ...(lastRestart ? { lastRestart } : {}),
      ok: true as const,
      startedAt: this.startedAt,
      track,
      uptimeSeconds: Math.max(0, Math.floor((this.now().getTime() - Date.parse(this.startedAt)) / 1000)),
      version,
    };
  }

  serverStartedAt(): string {
    return this.startedAt;
  }

  prepareServicesRestart(): PreparedServicesRestart {
    if (!existsSync(this.animactlScript)) {
      throw new SystemServiceError(`animactl not found: ${this.animactlScript}`);
    }
    const animaHome = resolveAnimaHome();
    const logPath = servicesRestartLogPath(animaHome);
    const resultPath = servicesRestartResultPath(animaHome);
    return {
      response: {
        ok: true,
        animaHome,
        delayMs: this.restartDelayMs,
        logPath,
        scheduled: true,
      },
      spawn: () =>
        restartServicesDetached({
          animaHome,
          animactlScript: this.animactlScript,
          logPath,
          now: this.now,
          projectRoot: this.projectRoot,
          resultPath,
        }),
    };
  }
}

export const defaultSystemService = new SystemService();

export interface ServicesRestartDetachedSpawnPlan {
  args: string[];
  command: string;
  cwd: string;
  detached: boolean;
  env: NodeJS.ProcessEnv;
  stdio: 'ignore' | 'log';
  waitForExit: boolean;
}

export interface ServicesRestartDetachedSpawnPlanInput {
  animaHome: string;
  animactlScript: string;
  env?: NodeJS.ProcessEnv;
  logPath: string;
  nodePath?: string;
  nowMs?: number;
  platform?: NodeJS.Platform;
  projectRoot: string;
  resultPath: string;
}

/**
 * Build the spawn plan for a web-requested services restart.
 *
 * On Linux systemd hosts a plain detached child stays in the web unit's
 * cgroup, so `systemctl --user stop` of the web unit SIGKILLs the restarter
 * mid-restart (#693). Prefer a transient `systemd-run --user` unit — same
 * shape as runtime-upgrade workers. Darwin/other keep detached node.
 *
 * Linux hosts without a reachable user systemd (pid-file mode, no linger,
 * containers) fall back to the detached-node plan when systemd-run fails —
 * that fallback is only unsafe where systemd-run would have succeeded.
 */
export function servicesRestartDetachedSpawnPlan(
  input: ServicesRestartDetachedSpawnPlanInput,
): ServicesRestartDetachedSpawnPlan {
  if ((input.platform ?? process.platform) === 'linux') {
    return servicesRestartDetachedSystemdRunPlan(input);
  }
  return servicesRestartDetachedNodePlan(input);
}

/** Detached node spawn used on non-Linux and as Linux systemd-run fallback. */
export function servicesRestartDetachedNodePlan(
  input: ServicesRestartDetachedSpawnPlanInput,
): ServicesRestartDetachedSpawnPlan {
  const nodePath = input.nodePath ?? process.execPath;
  return {
    args: [
      input.animactlScript,
      'services',
      'restart',
      '--drain-active',
      '--resume-running',
    ],
    command: nodePath,
    cwd: input.projectRoot,
    detached: true,
    env: servicesRestartDetachedEnv(input),
    stdio: 'log',
    waitForExit: false,
  };
}

export function servicesRestartDetachedSystemdRunPlan(
  input: ServicesRestartDetachedSpawnPlanInput,
): ServicesRestartDetachedSpawnPlan {
  const nodePath = input.nodePath ?? process.execPath;
  const env = servicesRestartDetachedEnv(input);
  return {
    args: [
      '--user',
      '--quiet',
      '--collect',
      `--unit=${servicesRestartDetachedUnitName(input)}`,
      `--property=WorkingDirectory=${input.projectRoot}`,
      `--property=StandardOutput=append:${input.logPath}`,
      `--property=StandardError=append:${input.logPath}`,
      ...Object.entries(env)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string')
        .map(([key, value]) => `--setenv=${key}=${value}`),
      nodePath,
      input.animactlScript,
      'services',
      'restart',
      '--drain-active',
      '--resume-running',
    ],
    command: 'systemd-run',
    cwd: input.projectRoot,
    detached: true,
    env,
    stdio: 'ignore',
    waitForExit: true,
  };
}

/** When systemd-run cannot launch, fall back to detached node (Linux only). */
export function servicesRestartDetachedFallbackPlan(
  failedPlan: ServicesRestartDetachedSpawnPlan,
  input: ServicesRestartDetachedSpawnPlanInput,
): ServicesRestartDetachedSpawnPlan | undefined {
  if (failedPlan.command !== 'systemd-run') return undefined;
  return servicesRestartDetachedNodePlan(input);
}

function servicesRestartDetachedEnv(
  input: ServicesRestartDetachedSpawnPlanInput,
): NodeJS.ProcessEnv {
  return {
    ...cleanServiceEnv(input.env),
    ANIMA_HOME: input.animaHome,
    ANIMA_RESTART_RESULT_FILE: input.resultPath,
  };
}

function servicesRestartDetachedUnitName(
  input: Pick<ServicesRestartDetachedSpawnPlanInput, 'nowMs'>,
): string {
  return `anima-services-restart-${process.pid}-${input.nowMs ?? Date.now()}`;
}

async function restartServicesDetached(input: {
  animaHome: string;
  animactlScript: string;
  logPath: string;
  now: () => Date;
  projectRoot: string;
  resultPath: string;
}): Promise<void> {
  let log: Awaited<ReturnType<typeof open>> | undefined;
  try {
    await mkdir(dirname(input.logPath), { recursive: true });
    await rm(input.resultPath, { force: true });
    log = await open(input.logPath, 'a');
    await log.write(`\n[${input.now().toISOString()}] web app requested services restart\n`);
  } catch (error) {
    console.error(
      `Failed to open restart log ${input.logPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const planInput: ServicesRestartDetachedSpawnPlanInput = {
    animaHome: input.animaHome,
    animactlScript: input.animactlScript,
    logPath: input.logPath,
    nodePath: process.execPath,
    nowMs: input.now().getTime(),
    projectRoot: input.projectRoot,
    resultPath: input.resultPath,
  };
  const primary = servicesRestartDetachedSpawnPlan(planInput);
  try {
    await spawnServicesRestartPlan(primary, log);
  } catch (error) {
    const fallback = servicesRestartDetachedFallbackPlan(primary, planInput);
    if (!fallback) {
      console.error(
        `Failed to start services restart: ${error instanceof Error ? error.message : String(error)}`,
      );
      await log?.close();
      return;
    }
    const reason = error instanceof Error ? error.message : String(error);
    const line = `systemd-run unavailable (${reason}); falling back to detached node spawn\n`;
    console.error(line.trim());
    try {
      await log?.write(line);
    } catch {
      /* ignore log write failures */
    }
    try {
      await spawnServicesRestartPlan(fallback, log);
    } catch (fallbackError) {
      console.error(
        `Failed to start services restart fallback: ${
          fallbackError instanceof Error ? fallbackError.message : String(fallbackError)
        }`,
      );
    }
  } finally {
    await log?.close();
  }
}

async function spawnServicesRestartPlan(
  plan: ServicesRestartDetachedSpawnPlan,
  log: Awaited<ReturnType<typeof open>> | undefined,
): Promise<void> {
  const child = spawn(plan.command, plan.args, {
    cwd: plan.cwd,
    detached: plan.detached,
    env: plan.env,
    stdio: plan.stdio === 'log' && log ? ['ignore', log.fd, log.fd] : 'ignore',
  });
  await waitForServicesRestartLaunch(plan, child);
  child.unref();
}

async function waitForServicesRestartLaunch(
  plan: ServicesRestartDetachedSpawnPlan,
  child: ReturnType<typeof spawn>,
): Promise<void> {
  await new Promise<void>((resolveSpawn, rejectSpawn) => {
    child.once('error', rejectSpawn);
    child.once('spawn', resolveSpawn);
  });
  if (!plan.waitForExit) return;
  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  // systemd-run --collect exits once the transient unit is queued; non-zero means
  // the restarter never escaped the web cgroup (or systemd-run is unavailable).
  if (result.signal) throw new Error(`${plan.command} exited from signal ${result.signal}`);
  if (result.code !== 0) {
    throw new Error(`${plan.command} exited with code ${result.code ?? 'unknown'}`);
  }
}

async function packageVersion(projectRoot: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(join(projectRoot, 'package.json'), 'utf8')) as { version?: unknown };
    return typeof pkg.version === 'string' && pkg.version ? pkg.version : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function gitShortCommit(projectRoot: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], { cwd: projectRoot });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

export function docsUrl(track: 'dev' | 'canary' | 'stable'): string {
  const configured = process.env.ANIMA_DOCS_URL?.trim();
  if (configured) return configured;
  if (track === 'dev') return 'http://127.0.0.1:14175/';
  return 'https://anima.meetquinn.ai/';
}

function providerPresenceArgs(kind: (typeof PROVIDER_CATALOG)[number]['kind']): string[] {
  return kind === 'grok-cli' ? ['--no-auto-update', '--version'] : ['--version'];
}

function commandPresent(command: string, args: string[]): Promise<boolean> {
  return new Promise((resolvePresent) => {
    const child = execFile(command, args, { encoding: 'utf8', timeout: 2_000 }, (error) => {
      resolvePresent(!error);
    });
    ignoreChildStdinErrors(child);
    child.stdin?.end();
  });
}

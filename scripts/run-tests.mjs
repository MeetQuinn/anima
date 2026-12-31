#!/usr/bin/env node
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const distTestsDir = 'dist/server/tests';
const sourceTestsDir = 'server/tests';
const minimumNodeMajor = 24;

const currentNodeMajor = Number.parseInt(process.versions.node.split('.')[0] ?? '', 10);
if (!Number.isFinite(currentNodeMajor) || currentNodeMajor < minimumNodeMajor) {
  throw new Error(
    `Anima repository tests require Node.js ${minimumNodeMajor} or newer; ` +
      `current runtime is ${process.version}. Use the version pinned in .nvmrc.`,
  );
}

const quarantine = [
  // No quarantined tests.
];

export const groups = {
  unit: [
    'acp-midturn-followup.test.js',
    'active-item.test.js',
    'active-runtime.test.js',
    'activity-emitters.test.js',
    'agent-channels.test.js',
    'agent-config.test.js',
    'agent-health.test.js',
    'agent-seed-memory.test.js',
    'agent-skills.test.js',
    'agent-token-usage.test.js',
    'attention-suggestion-activity.test.js',
    'background-interrupted.test.js',
    'channel-match.test.js',
    'claude-background-evidence.test.js',
    'claude-background-tasks.test.js',
    'claude-session-stats.test.js',
    'claude-subagent-transcript.test.js',
    'claude-task-names.test.js',
    'codex-session-file.test.js',
    'codex-turn-usage.test.js',
    'chat-target-options.test.js',
    'chat-target-resolver.test.js',
    'config.test.js',
    'contact-policy.test.js',
    'do-not-contact-ui.test.js',
    'do-not-contact-linear.test.js',
    'default-skills.test.js',
    'docs-retired-terms.test.js',
    'documents.test.js',
    'envelope.test.js',
    'failure-notice.test.js',
    'feishu-processing-reaction.test.js',
    'feishu-ingest.test.js',
    'feishu-registration.test.js',
    'feishu-messages.test.js',
    'feishu-files.test.js',
    'file-cache-eviction.test.js',
    'file-lines.test.js',
    'inbox.test.js',
    'linear-identity.test.js',
    'linear-reauthorize.test.js',
    'linear-client-secret.test.js',
    'linear-delivery.test.js',
    'linear-setup.test.js',
    'linear-actions.test.js',
    'linear-reply-files.test.js',
    'linear-runtime-posts.test.js',
    'linear-intake.test.js',
    'linear-notifications.test.js',
    'linear-listener-status.test.js',
    'linear-session.test.js',
    'linear-self-delegation.test.js',
    'linear-proactive-session.test.js',
    'linear-runtime.test.js',
    'linear-user-directory.test.js',
    'linear-prompt-context.test.js',
    'linear-contact-policy.test.js',
    'log-tail.test.js',
    'input-trace.test.js',
    'history-pagination.test.js',
    'history-tail-read.test.js',
    'jsonl-torn-line.test.js',
    'history-after.test.js',
    'deferred-wake-retry.test.js',
    'ingest-golden.test.js',
    'interactive-ask.test.js',
    'kb-file-types.test.js',
    'meeting-history.test.js',
    'memory-coherence.test.js',
    'message.service.test.js',
    'message-send-finalization.test.js',
    'message-profiles.test.js',
    'messages.test.js',
    'message-transport.test.js',
    'orientation.test.js',
    'outbound-effects.test.js',
    'outcome-line.test.js',
    'observed-conversation.test.js',
    'cursor-delivery.test.js',
    'observed-readable-names.test.js',
    'send-hold.test.js',
    'send-hold-tools.test.js',
    'service-log.test.js',
    'service-install.test.js',
    'install-script.test.js',
    'cursor-delivery-enable.test.js',
    'cursor-wake-journal-backfill.test.js',
    'workspace-directory.test.js',
    'prompt-attachments.test.js',
    'restart-subtasks.test.js',
    'prompt-template.test.js',
    'provider-failure.test.js',
    'provider-launch.test.js',
    'provider-line-buffer.test.js',
    'provider-cli.test.js',
    'provider-context-limits.test.js',
    'provider-quiescent-waiters.test.js',
    'provider-retry.test.js',
    'provider-login.test.js',
    'provider-runtime-commands.test.js',
    'provider-usage.test.js',
    'provider-usage-antigravity.test.js',
    'provider-connection.test.js',
    'provider-controller-slot.test.js',
    'grok-launch-args.test.js',
    'grok-tool-summary.test.js',
    'inbox-slack-events.test.js',
    'reminder-preflight-cli.test.js',
    'reminder-preflight.test.js',
    'reminders.test.js',
    'runtime-cli.test.js',
    'runtime-host-config-watch.test.js',
    'race-timeout.test.js',
    'runtime.test.js',
    'runtime-upgrade.test.js',
    'secret-handoff.test.js',
    'slack-ack.test.js',
    'slack-files.test.js',
    'slack-ingest.test.js',
    'slack-message-previews.test.js',
    'slack-shortcuts.test.js',
    'slack.test.js',
    'socket-mode-predicate.test.js',
    'state-cache.test.js',
    'storage-lock.test.js',
    'subscriptions.test.js',
    'system-service.test.js',
    'test-runner.test.js',
    'url-routes.test.js',
    'write-root.test.js',
    'screen-capture.test.js',
    'zoom-browser-capture.test.js',
    'zoom-cli.test.js',
    'zoom-faces.test.js',
    'zoom-live.test.js',
  ],
  api: [
    'zoom.test.js',
    'zoom-activity.test.js',
    'zoom-media.test.js',
    'zoom-page.test.js',
    'zoom-presentation.test.js',
    'zoom-talk.test.js',
    'raw-file-routes.test.js',
    'web-network.test.js',
    'client-error-routes.test.js',
    'kb.test.js',
    'read-only-runtime.test.js',
    'web-api-agent-home-files.test.js',
    'web-api-agent-ops.test.js',
    'web-api-provider-login.test.js',
    'web-api-server.test.js',
    'web-api-linear.test.js',
    'public-ingress.test.js',
    'web-api-slack.test.js',
    'web-api-snapshot.test.js',
  ],
  runtime: [
    'provider-child-process.test.js',
    'provider-termination-recovery.test.js',
    'agent-runtime-codex.test.js',
    'agent-runtime-claude.test.js',
    'agent-runtime-grok.test.js',
    'agent-runtime-kimi.test.js',
    'agent-runtime-opencode.test.js',
    'agent-runtime-pi.test.js',
    'agent-runtime-antigravity.test.js',
    'cli-env.test.js',
    'cli-errors.test.js',
    'cli-file.test.js',
    'cli-message.test.js',
    'provider-connection-keychain.test.js',
    'runtime-worker-coherence.test.js',
    'runtime-worker-context-limit.test.js',
    'runtime-worker-failures.test.js',
    'runtime-worker-stall.test.js',
    'runtime-worker-followups.test.js',
    'runtime-worker-intake-pause.test.js',
    'runtime-worker-interrupted.test.js',
    'team-run-limit.test.js',
    'runtime-worker-wake.test.js',
    'services.test.js',
  ],
  quarantine,
};

// CI runs the runtime tier as two jobs side by side. One file takes about as long
// as all the others together, so it is a job of its own.
const antigravityRuntimeFile = 'agent-runtime-antigravity.test.js';
groups['runtime-antigravity'] = [antigravityRuntimeFile];
groups['runtime-others'] = groups.runtime.filter((file) => file !== antigravityRuntimeFile);
groups.fast = [...groups.unit, ...groups.api];
groups.all = [...groups.unit, ...groups.api, ...groups.runtime].sort();

const runtimeTimeouts = { perTestMs: 60_000, suiteBaseMs: 60_000, suitePerFileMs: 15_000 };
const timeoutProfiles = {
  unit: { perTestMs: 30_000, suiteBaseMs: 30_000, suitePerFileMs: 2_000 },
  api: { perTestMs: 30_000, suiteBaseMs: 30_000, suitePerFileMs: 5_000 },
  fast: { perTestMs: 45_000, suiteBaseMs: 45_000 },
  runtime: runtimeTimeouts,
  'runtime-antigravity': runtimeTimeouts,
  'runtime-others': runtimeTimeouts,
  all: { perTestMs: 60_000, suiteBaseMs: 60_000 },
};

// Extra suite time for a file far above its tier's per-file allowance. The
// Antigravity runtime tests drive scripted agy sessions on real timers to check
// its background-work tracking; on CI that file alone takes over four minutes.
const extraSuiteMsByFile = { [antigravityRuntimeFile]: 300_000 };

// Each test file runs in its own process. Unit and api files use temp homes and
// the per-run provider CLI lock directory below, so four can run at once. Runtime
// files drive real child processes on tight timings and stay one at a time.
const fileConcurrency = { unit: 4, api: 4, fast: 4, runtime: 1, all: 1 };

function testConcurrencyFor(group) {
  return fileConcurrency[group] ?? 1;
}

export function nodeTestArgs({ group, perTestMs, testPaths }) {
  return ['--test', `--test-timeout=${perTestMs}`, `--test-concurrency=${testConcurrencyFor(group)}`, ...testPaths];
}

const fallbackTimeoutProfile = {
  perTestMs: 60_000,
  suiteBaseMs: 60_000,
  suitePerFileMs: 5_000,
};

export function testTimeoutsFor(group, testFiles) {
  const profile = timeoutProfiles[group] ?? fallbackTimeoutProfile;
  const suiteGrowthMs =
    group === 'fast' || group === 'all'
      ? testFiles.reduce((total, file) => total + compositeTierFileBudgetMs(group, file), 0)
      : testFiles.length * profile.suitePerFileMs;
  const extraSuiteMs = testFiles.reduce((total, file) => total + (extraSuiteMsByFile[file] ?? 0), 0);
  const derivedSuiteMs = profile.suiteBaseMs + suiteGrowthMs + extraSuiteMs;
  return {
    perTestMs: profile.perTestMs,
    // Let Node's named per-test timeout fire and flush before the process-tree
    // watchdog becomes eligible. The suite limit also grows with serial files.
    suiteMs: Math.max(derivedSuiteMs, profile.perTestMs + 30_000),
  };
}

export function runTestFiles({ group, testPaths, perTestMs, suiteMs }) {
  if (!Number.isFinite(perTestMs) || perTestMs <= 0) {
    throw new Error(`perTestMs must be positive; received ${perTestMs}`);
  }
  if (!Number.isFinite(suiteMs) || suiteMs <= perTestMs) {
    throw new Error(
      `suiteMs must exceed perTestMs so Node can report a named test timeout first; ` +
        `received suiteMs=${suiteMs}, perTestMs=${perTestMs}`,
    );
  }

  const concurrency = testConcurrencyFor(group);
  const args = nodeTestArgs({ group, perTestMs, testPaths });

  console.log(
    `Running ${group} tests (${testPaths.length} files, ${concurrency} at a time, ` +
      `per-test ${formatSeconds(perTestMs)}, suite ${formatSeconds(suiteMs)})`,
  );
  // Provider CLI locks are machine-wide by default and shared with any live
  // Anima service on this machine; give each run its own. Keep a value only
  // when launch-gate would use it (it ignores a blank one).
  const lockDir = process.env.ANIMA_PROVIDER_CLI_LOCK_DIR?.trim()
    ? undefined
    : mkdtempSync(join(tmpdir(), 'anima-test-provider-cli-locks-'));
  const child = spawn(process.execPath, args, {
    detached: process.platform !== 'win32',
    env: lockDir ? { ...process.env, ANIMA_PROVIDER_CLI_LOCK_DIR: lockDir } : process.env,
    stdio: 'inherit',
  });
  const removeLockDir = () => {
    if (lockDir) rmSync(lockDir, { force: true, recursive: true });
  };

  return new Promise((resolve) => {
    let didTimeout = false;
    let forceKillTimer;
    const timer = setTimeout(() => {
      didTimeout = true;
      console.error(
        `\n${group} tests exceeded suite budget ${formatSeconds(suiteMs)}; ` + 'terminating test process tree.',
      );
      killChildTree(child, 'SIGTERM');
      forceKillTimer = setTimeout(() => killChildTree(child, 'SIGKILL'), 2_000);
      forceKillTimer.unref();
    }, suiteMs);
    timer.unref();

    child.on('exit', (code, signal) => {
      removeLockDir();
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (didTimeout) {
        resolve(124);
        return;
      }
      if (signal) {
        console.error(`Test runner exited from signal ${signal}`);
        resolve(1);
        return;
      }
      resolve(code ?? 1);
    });

    child.on('error', (error) => {
      removeLockDir();
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      console.error(error);
      resolve(1);
    });
  });
}

async function main() {
  auditTierMembership();

  const group = process.argv[2] ?? 'fast';
  const tests = groups[group];
  if (!tests) {
    console.error(`Unknown test group "${group}". Expected one of: ${Object.keys(groups).join(', ')}`);
    return 2;
  }

  const { perTestMs, suiteMs } = testTimeoutsFor(group, tests);
  return runTestFiles({
    group,
    perTestMs,
    suiteMs,
    testPaths: tests.map((name) => join(distTestsDir, name)),
  });
}

function compositeTierFileBudgetMs(group, file) {
  const owners = group === 'fast' ? ['unit', 'api'] : ['unit', 'api', 'runtime'];
  for (const owner of owners) {
    if (groups[owner].includes(file)) return timeoutProfiles[owner].suitePerFileMs;
  }
  throw new Error(`Cannot derive ${group}-tier timeout budget for unknown test file: ${file}`);
}

if (isMainModule()) {
  process.exitCode = await main();
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    // Compare real paths on both sides. By default Node resolves symlinks in
    // the main module's URL but not in argv[1]; --preserve-symlinks-main keeps
    // the link in the URL. A plain comparison makes a symlinked path, such as
    // macOS /tmp, exit 0 without running any tests.
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    // argv[1] is not a file, e.g. `-` when the importing code comes from stdin.
    return false;
  }
}

function auditTierMembership() {
  const sourceTests = readdirSync(sourceTestsDir)
    .filter((name) => name.endsWith('.test.ts'))
    .map((name) => name.replace(/\.ts$/, '.js'))
    .sort();
  const sourceSet = new Set(sourceTests);
  const tieredTests = [...groups.unit, ...groups.api, ...groups.runtime, ...groups.quarantine];
  const tierCounts = new Map();
  for (const name of tieredTests) tierCounts.set(name, (tierCounts.get(name) ?? 0) + 1);
  const tieredSet = new Set(tieredTests);
  const untiered = sourceTests.filter((name) => !tieredSet.has(name));
  const stale = tieredTests.filter((name) => !sourceSet.has(name));
  const duplicated = Array.from(tierCounts)
    .filter(([, count]) => count > 1)
    .map(([name]) => name)
    .sort();

  if (untiered.length === 0 && stale.length === 0 && duplicated.length === 0) return;

  console.error('Test tier membership is out of date.');
  if (untiered.length > 0) {
    console.error('\nUntiered server/tests/*.test.ts files:');
    for (const name of untiered) console.error(`  - ${name}`);
  }
  if (stale.length > 0) {
    console.error('\nTier entries without a matching server/tests/*.test.ts file:');
    for (const name of stale) console.error(`  - ${name}`);
  }
  if (duplicated.length > 0) {
    console.error('\nTest files listed in more than one tier:');
    for (const name of duplicated) console.error(`  - ${name}`);
  }
  process.exit(1);
}

function killChildTree(childProcess, signal) {
  if (!childProcess.pid) return;
  try {
    if (process.platform === 'win32') {
      childProcess.kill(signal);
    } else {
      process.kill(-childProcess.pid, signal);
    }
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}

function formatSeconds(timeoutMs) {
  return timeoutMs < 1_000 ? `${timeoutMs}ms` : `${Math.round(timeoutMs / 1000)}s`;
}

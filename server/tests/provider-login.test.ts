import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  parseProviderLoginOutput,
  ProviderLoginError,
  ProviderLoginService,
  stripAnsi,
} from '../providers/login.service.js';

const ESC = String.fromCharCode(27);

test('provider login parser reads the codex device-auth transcript', () => {
  const lines = [
    '',
    `Welcome to Codex [v${ESC}[90m0.149.1${ESC}[0m]`,
    'Follow these steps to sign in with ChatGPT using device code authorization:',
    '',
    '1. Open this link in your browser and sign in to your account',
    `   ${ESC}[94mhttps://auth.openai.com/codex/device${ESC}[0m`,
    '',
    `2. Enter this one-time code ${ESC}[90m(expires in 15 minutes)${ESC}[0m`,
    `   ${ESC}[94mQWER-TY123${ESC}[0m`,
  ];
  assert.deepEqual(parseProviderLoginOutput(lines), {
    code: 'QWER-TY123',
    url: 'https://auth.openai.com/codex/device',
  });
});

test('provider login parser skips the local callback address in the browser transcript', () => {
  const lines = [
    'Starting local login server on http://localhost:1455.',
    'If your browser did not open, navigate to this URL to authenticate:',
    '',
    'https://auth.openai.com/oauth/authorize?client_id=abc&state=xyz',
    '',
    'On a remote or headless machine? Use `codex login --device-auth` instead.',
  ];
  assert.deepEqual(parseProviderLoginOutput(lines), {
    url: 'https://auth.openai.com/oauth/authorize?client_id=abc&state=xyz',
  });
  assert.deepEqual(parseProviderLoginOutput(['Starting local login server on http://localhost:1455.']), {});
  assert.equal(stripAnsi(`${ESC}[1mbold${ESC}[0m`), 'bold');
});

test('provider login parser reads the claude sign-in transcript', () => {
  const lines = [
    'Opening browser to sign in…',
    "If the browser didn't open, visit:",
    'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz',
  ];
  assert.deepEqual(parseProviderLoginOutput(lines), {
    url: 'https://claude.ai/oauth/authorize?code=true&client_id=abc&state=xyz',
  });
});

async function writeFakeCli(dir: string, body: string): Promise<string> {
  const path = join(dir, 'fake-codex');
  await writeFile(path, `#!/usr/bin/env node\n${body}\n`);
  await chmod(path, 0o755);
  return path;
}

async function until(predicate: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('provider login service runs the configured command and reports the code, then the sign-in', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anima-provider-login-'));
  try {
    const marker = join(dir, 'signed-in');
    const fake = await writeFakeCli(
      dir,
      [
        "const fs = require('node:fs');",
        `const marker = ${JSON.stringify(marker)};`,
        'const args = process.argv.slice(2);',
        "if (args.join(' ') === 'login status') {",
        "  if (fs.existsSync(marker)) { console.log('Logged in using ChatGPT'); process.exit(0); }",
        "  console.log('Not logged in'); process.exit(1);",
        '}',
        "if (args.join(' ') === 'login --device-auth') {",
        "  console.log('1. Open this link in your browser');",
        "  console.log('   https://example.test/device');",
        "  console.log('2. Enter this one-time code');",
        "  console.log('   ABCD-EFGH1');",
        "  setTimeout(() => { fs.writeFileSync(marker, 'ok'); process.exit(0); }, 300);",
        '  setInterval(() => {}, 1000);',
        '}',
      ].join('\n'),
    );
    const service = new ProviderLoginService({
      env: process.env,
      settings: { getProviderRuntimeCommands: async () => ({ 'claude-code': join(dir, 'no-claude'), 'codex-cli': fake }) },
    });

    const before = await service.status();
    const codex = before.providers.find((row) => row.provider === 'codex-cli');
    assert.equal(codex?.state, 'signed_out');
    assert.equal(codex?.detail, 'Not logged in');
    assert.equal(codex?.command, fake);
    assert.equal(codex?.operation.status, 'idle');
    assert.equal(before.providers.find((row) => row.provider === 'kimi-cli')?.state, 'unsupported');

    await service.start('codex-cli', 'device');
    await assert.rejects(service.start('codex-cli', 'device'), (error: unknown) => {
      assert.ok(error instanceof ProviderLoginError);
      assert.equal(error.statusCode, 409);
      return true;
    });
    await until(async () => {
      const row = (await service.status()).providers.find((r) => r.provider === 'codex-cli');
      return row?.operation.code === 'ABCD-EFGH1';
    }, 'the device code');
    const running = (await service.status()).providers.find((row) => row.provider === 'codex-cli');
    assert.equal(running?.operation.status, 'running');
    assert.equal(running?.operation.mode, 'device');
    assert.equal(running?.operation.url, 'https://example.test/device');
    assert.ok(running?.operation.expiresAt);

    await until(async () => {
      const row = (await service.status()).providers.find((r) => r.provider === 'codex-cli');
      return row?.operation.status === 'succeeded';
    }, 'the sign-in to finish');
    const after = (await service.status()).providers.find((row) => row.provider === 'codex-cli');
    assert.equal(after?.state, 'signed_in', 'status cache is dropped when the login finishes');
    assert.equal(after?.detail, 'Logged in using ChatGPT');
    assert.ok(after?.operation.completedAt);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test('provider login service admits exactly one of two concurrent starts', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anima-provider-login-race-'));
  try {
    const spawnLog = join(dir, 'spawn-log');
    const fake = await writeFakeCli(
      dir,
      [
        "const fs = require('node:fs');",
        'const args = process.argv.slice(2);',
        "if (args.join(' ') === 'login status') { console.log('Not logged in'); process.exit(1); }",
        "if (args.includes('--device-auth')) {",
        `  fs.appendFileSync(${JSON.stringify(spawnLog)}, 'spawn\\n');`,
        "  console.log('https://example.test/device');",
        '  setTimeout(() => process.exit(0), 300);',
        '  setInterval(() => {}, 1000);',
        '}',
      ].join('\n'),
    );
    const service = new ProviderLoginService({
      env: process.env,
      settings: {
        // Resolves on a later tick, so both starts are in flight before either
        // could reach the child spawn — the synchronous reservation must gate.
        getProviderRuntimeCommands: async () => {
          await new Promise((resolve) => setTimeout(resolve, 50));
          return { 'claude-code': join(dir, 'no-claude'), 'codex-cli': fake };
        },
      },
    });

    const [first, second] = await Promise.allSettled([
      service.start('codex-cli', 'device'),
      service.start('codex-cli', 'device'),
    ]);
    const outcomes = [first, second].map((result) => result.status).sort();
    assert.deepEqual(outcomes, ['fulfilled', 'rejected'], 'exactly one start wins');
    const loser = [first, second].find((result) => result.status === 'rejected');
    assert.ok(loser?.status === 'rejected' && loser.reason instanceof ProviderLoginError);
    assert.equal(loser.reason.statusCode, 409);

    await until(async () => {
      const row = (await service.status()).providers.find((r) => r.provider === 'codex-cli');
      return row?.operation.status === 'succeeded';
    }, 'the winning sign-in to finish');
    const { readFile } = await import('node:fs/promises');
    assert.equal(await readFile(spawnLog, 'utf8'), 'spawn\n', 'only one child was spawned');

    // A start that fails before the child exists releases the reservation.
    const missing = new ProviderLoginService({
      env: process.env,
      settings: { getProviderRuntimeCommands: async () => ({ 'codex-cli': join(dir, 'not-there') }) },
    });
    await assert.rejects(missing.start('codex-cli', 'device'), (error: unknown) => {
      assert.ok(error instanceof ProviderLoginError);
      assert.equal(error.statusCode, 409);
      return true;
    });
    await assert.rejects(missing.start('codex-cli', 'device'), (error: unknown) => {
      assert.ok(error instanceof ProviderLoginError);
      assert.ok(error.message.includes('not found'), 'the reservation was released, not leaked');
      return true;
    });
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

test('provider login service cancels a running sign-in and reports a failed one', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anima-provider-login-cancel-'));
  try {
    const fake = await writeFakeCli(
      dir,
      [
        'const args = process.argv.slice(2);',
        "if (args.join(' ') === 'login status') { console.log('Not logged in'); process.exit(1); }",
        "if (args.includes('--device-auth')) { console.log('https://example.test/device'); setInterval(() => {}, 1000); }",
        "else { console.error('error: browser login is disabled for this account'); process.exit(2); }",
      ].join('\n'),
    );
    const service = new ProviderLoginService({
      env: process.env,
      settings: { getProviderRuntimeCommands: async () => ({ 'claude-code': join(dir, 'no-claude'), 'codex-cli': fake }) },
    });
    await assert.rejects(service.cancel('codex-cli'), (error: unknown) => {
      assert.ok(error instanceof ProviderLoginError);
      assert.equal(error.statusCode, 409);
      return true;
    });
    // No dashboard sign-in at all, and a mode this provider's CLI does not have.
    for (const start of [() => service.start('kimi-cli', 'device'), () => service.start('claude-code', 'device')]) {
      await assert.rejects(start(), (error: unknown) => {
        assert.ok(error instanceof ProviderLoginError);
        assert.equal(error.statusCode, 404);
        return true;
      });
    }

    await service.start('codex-cli', 'device');
    // A device sign-in reads nothing from the dashboard: there is no stdin to type a code into.
    await assert.rejects(service.submitCode('codex-cli', 'ABCD'), (error: unknown) => {
      assert.ok(error instanceof ProviderLoginError);
      assert.equal(error.statusCode, 409);
      return true;
    });
    await until(async () => {
      const row = (await service.status()).providers.find((r) => r.provider === 'codex-cli');
      return row?.operation.url === 'https://example.test/device';
    }, 'the sign-in link');
    await service.cancel('codex-cli');
    await until(async () => {
      const row = (await service.status()).providers.find((r) => r.provider === 'codex-cli');
      return row?.operation.status === 'cancelled';
    }, 'the cancel');

    await service.start('codex-cli', 'browser');
    await until(async () => {
      const row = (await service.status()).providers.find((r) => r.provider === 'codex-cli');
      return row?.operation.status === 'failed';
    }, 'the failure');
    const failed = (await service.status()).providers.find((row) => row.provider === 'codex-cli');
    assert.equal(failed?.operation.mode, 'browser');
    assert.equal(failed?.operation.error, 'error: browser login is disabled for this account');
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

// Stands in for `claude auth`: status prints a JSON object and exits 1 when
// signed out; login prints the link, then waits on stdin behind a prompt that
// has no line break, and answers on that same line.
function fakeClaudeBody(marker: string, received: string): string {
  return [
    "const fs = require('node:fs');",
    `const marker = ${JSON.stringify(marker)};`,
    `const received = ${JSON.stringify(received)};`,
    "const args = process.argv.slice(2).join(' ');",
    "if (args === 'auth status') {",
    '  const loggedIn = fs.existsSync(marker);',
    '  console.log(JSON.stringify(loggedIn',
    "    ? { loggedIn, authMethod: 'claude.ai', email: 'person@example.test' }",
    "    : { loggedIn, authMethod: 'none' }, null, 2));",
    '  process.exit(loggedIn ? 0 : 1);',
    '}',
    "if (args === 'auth login') {",
    "  console.log('Opening browser to sign in…');",
    '  console.log("If the browser didn\'t open, visit:");',
    "  console.log('https://example.test/oauth/authorize?code=true&state=xyz');",
    "  process.stdout.write('Paste code here if prompted > ');",
    "  let input = '';",
    "  process.stdin.setEncoding('utf8');",
    "  process.stdin.on('data', (chunk) => {",
    '    input += chunk;',
    "    if (!input.includes('\\n')) return;",
    '    fs.writeFileSync(received, input);',
    "    if (input === 'good-code#xyz\\n') { fs.writeFileSync(marker, 'ok'); console.log('Login successful.'); process.exit(0); }",
    '    console.log("Couldn\'t log in: That code wasn\'t accepted.");',
    '    process.exit(1);',
    '  });',
    '}',
  ].join('\n');
}

test('provider login service hands a pasted code to the waiting CLI and keeps no copy', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'anima-provider-login-paste-'));
  try {
    const marker = join(dir, 'signed-in');
    const received = join(dir, 'received');
    const fake = await writeFakeCli(dir, fakeClaudeBody(marker, received));
    const service = new ProviderLoginService({
      env: process.env,
      settings: { getProviderRuntimeCommands: async () => ({ 'claude-code': fake, 'codex-cli': join(dir, 'no-codex') }) },
    });
    const claude = async () => (await service.status()).providers.find((row) => row.provider === 'claude-code');

    const before = await claude();
    assert.equal(before?.state, 'signed_out');
    assert.equal(before?.detail, 'none', 'the status line is the JSON field, not the last output line');
    await assert.rejects(service.submitCode('claude-code', 'good-code#xyz'), (error: unknown) => {
      assert.ok(error instanceof ProviderLoginError);
      assert.equal(error.statusCode, 409);
      return true;
    });
    await assert.rejects(service.start('claude-code', 'browser'), (error: unknown) => {
      assert.ok(error instanceof ProviderLoginError);
      assert.equal(error.statusCode, 404);
      return true;
    });

    // A code the CLI refuses: the failure is the CLI's own sentence, without its prompt.
    await service.start('claude-code', 'paste');
    await until(async () => Boolean((await claude())?.operation.url), 'the sign-in link');
    const waiting = await claude();
    assert.equal(waiting?.operation.mode, 'paste');
    assert.equal(waiting?.operation.url, 'https://example.test/oauth/authorize?code=true&state=xyz');
    assert.equal(waiting?.operation.code, undefined);
    assert.equal(waiting?.operation.codeSubmittedAt, undefined);
    await service.submitCode('claude-code', 'stale-code');
    await until(async () => (await claude())?.operation.status === 'failed', 'the refused code');
    assert.equal((await claude())?.operation.error, "Couldn't log in: That code wasn't accepted.");
    await assert.rejects(service.submitCode('claude-code', 'good-code#xyz'), (error: unknown) => {
      assert.ok(error instanceof ProviderLoginError, 'a finished sign-in takes no more codes');
      return true;
    });

    await service.start('claude-code', 'paste');
    await until(async () => Boolean((await claude())?.operation.url), 'the second sign-in link');
    const sent = await service.submitCode('claude-code', 'good-code#xyz');
    assert.ok(!JSON.stringify(sent).includes('good-code'), 'the code is not echoed back');
    await until(async () => (await claude())?.operation.status === 'succeeded', 'the sign-in to finish');
    const { readFile } = await import('node:fs/promises');
    assert.equal(await readFile(received, 'utf8'), 'good-code#xyz\n', 'the CLI got the code as one line');
    const after = await claude();
    assert.ok(after?.operation.codeSubmittedAt);
    assert.equal(after?.state, 'signed_in');
    assert.equal(after?.detail, 'claude.ai', 'the account email in the status object is not shown');
    assert.ok(!JSON.stringify(await service.status()).includes('good-code'), 'the code is not kept');
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

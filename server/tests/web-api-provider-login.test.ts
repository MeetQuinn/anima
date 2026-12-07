import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { withAnimaHome } from './anima-home.js';
import { writeAgentConfigs } from './helpers/harness.js';
import { createWebServer } from '../web/app.js';

// The default login service is a process singleton; each test uses its own
// provider command so a state written by one test cannot leak into the next.

async function withServer(run: (base: string, stateDir: string) => Promise<void>): Promise<void> {
  const stateDir = await mkdtemp(join(tmpdir(), 'anima-web-api-provider-login-'));
  const previousMachineWrites = process.env.ANIMA_ALLOW_MACHINE_WRITES;
  process.env.ANIMA_ALLOW_MACHINE_WRITES = '1';
  await writeAgentConfigs(stateDir);
  try {
    await withAnimaHome(stateDir, async () => {
      const server = await createWebServer();
      try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Expected TCP address');
        await run(`http://127.0.0.1:${address.port}`, stateDir);
      } finally {
        server.close();
      }
    });
  } finally {
    if (previousMachineWrites === undefined) delete process.env.ANIMA_ALLOW_MACHINE_WRITES;
    else process.env.ANIMA_ALLOW_MACHINE_WRITES = previousMachineWrites;
    await rm(stateDir, { force: true, recursive: true });
  }
}

interface LoginRow {
  command: string;
  detail?: string;
  operation: {
    code?: string;
    codeSubmittedAt?: string;
    error?: string;
    mode?: string;
    status: string;
    url?: string;
  };
  provider: string;
  state: string;
}

async function loginRow(base: string, provider: string): Promise<LoginRow | undefined> {
  const response = await fetch(`${base}/api/provider-login`);
  assert.equal(response.status, 200);
  const body = (await response.json()) as { providers: LoginRow[] };
  return body.providers.find((row) => row.provider === provider);
}

async function codexRow(base: string): Promise<LoginRow | undefined> {
  return loginRow(base, 'codex-cli');
}

async function configureCommand(base: string, provider: string, command: string): Promise<void> {
  const configured = await fetch(`${base}/api/provider-runtime-commands`, {
    body: JSON.stringify({ args: [], command, provider }),
    headers: { 'content-type': 'application/json' },
    method: 'PUT',
  });
  assert.equal(configured.status, 200);
}

// Every status read asks each provider that has a dashboard sign-in. Point the
// one a test is not about at a stand-in that only exits, so the read never
// reaches a real CLI installed on the machine running the tests.
async function withoutProvider(base: string, stateDir: string, provider: string): Promise<void> {
  const standIn = join(stateDir, `no-${provider}`);
  await writeFile(standIn, '#!/bin/sh\nexit 1\n');
  await chmod(standIn, 0o755);
  await configureCommand(base, provider, standIn);
}

async function until(predicate: () => Promise<boolean>, label: string): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

test('web API runs a device sign-in through the configured provider command', async () => {
  await withServer(async (base, stateDir) => {
    const marker = join(stateDir, 'signed-in');
    const fake = join(stateDir, 'mcodex');
    await writeFile(
      fake,
      [
        '#!/usr/bin/env node',
        "const fs = require('node:fs');",
        `const marker = ${JSON.stringify(marker)};`,
        'const args = process.argv.slice(2);',
        "if (args.join(' ') === 'login status') {",
        "  if (fs.existsSync(marker)) { console.log('Logged in using ChatGPT'); process.exit(0); }",
        "  console.log('Not logged in'); process.exit(1);",
        '}',
        "if (args.join(' ') === 'login --device-auth') {",
        "  console.log('   https://example.test/device');",
        "  console.log('   WXYZ-12345');",
        "  setTimeout(() => { fs.writeFileSync(marker, 'ok'); process.exit(0); }, 400);",
        '  setInterval(() => {}, 1000);',
        '}',
        '',
      ].join('\n'),
    );
    await chmod(fake, 0o755);
    await configureCommand(base, 'codex-cli', fake);
    await withoutProvider(base, stateDir, 'claude-code');

    const before = await codexRow(base);
    assert.equal(before?.command, fake);
    assert.equal(before?.state, 'signed_out');
    assert.equal(before?.operation.status, 'idle');

    const badProvider = await fetch(`${base}/api/provider-login/not-a-provider`, {
      body: JSON.stringify({ mode: 'device' }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    assert.equal(badProvider.status, 400);
    const badMode = await fetch(`${base}/api/provider-login/codex-cli`, {
      body: JSON.stringify({ mode: 'sms' }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    assert.equal(badMode.status, 400);
    // A provider with no dashboard sign-in, and a mode another provider's CLI does not have.
    for (const provider of ['kimi-cli', 'claude-code']) {
      const unsupported = await fetch(`${base}/api/provider-login/${provider}`, {
        body: JSON.stringify({ mode: 'device' }),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });
      assert.equal(unsupported.status, 404, provider);
    }

    const started = await fetch(`${base}/api/provider-login/codex-cli`, {
      body: JSON.stringify({ mode: 'device' }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    assert.equal(started.status, 200);
    const startedRow = ((await started.json()) as { providers: LoginRow[] }).providers.find(
      (row) => row.provider === 'codex-cli',
    );
    assert.equal(startedRow?.operation.status, 'running');
    assert.equal(startedRow?.operation.mode, 'device');

    const again = await fetch(`${base}/api/provider-login/codex-cli`, {
      body: JSON.stringify({ mode: 'device' }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    assert.equal(again.status, 409);

    await until(async () => (await codexRow(base))?.operation.code === 'WXYZ-12345', 'the device code');
    assert.equal((await codexRow(base))?.operation.url, 'https://example.test/device');

    await until(async () => (await codexRow(base))?.operation.status === 'succeeded', 'the sign-in');
    const after = await codexRow(base);
    assert.equal(after?.state, 'signed_in');
    assert.equal(after?.detail, 'Logged in using ChatGPT');

    const noRun = await fetch(`${base}/api/provider-login/codex-cli`, { method: 'DELETE' });
    assert.equal(noRun.status, 409);
  });
});

test('web API cancels a running browser sign-in', async () => {
  await withServer(async (base, stateDir) => {
    const fake = join(stateDir, 'mcodex');
    await writeFile(
      fake,
      [
        '#!/usr/bin/env node',
        'const args = process.argv.slice(2);',
        "if (args.join(' ') === 'login status') { console.log('Not logged in'); process.exit(1); }",
        "console.log('https://example.test/authorize');",
        'setInterval(() => {}, 1000);',
        '',
      ].join('\n'),
    );
    await chmod(fake, 0o755);
    await configureCommand(base, 'codex-cli', fake);
    await withoutProvider(base, stateDir, 'claude-code');

    // Read-only refusal of the POST/DELETE pair is covered by the governed-route
    // inventory test (read-only-runtime.test.ts); the mode is fixed at server boot.
    const started = await fetch(`${base}/api/provider-login/codex-cli`, {
      body: JSON.stringify({ mode: 'browser' }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    assert.equal(started.status, 200);
    await until(
      async () => (await codexRow(base))?.operation.url === 'https://example.test/authorize',
      'the browser link',
    );
    const cancelled = await fetch(`${base}/api/provider-login/codex-cli`, { method: 'DELETE' });
    assert.equal(cancelled.status, 200);
    await until(async () => (await codexRow(base))?.operation.status === 'cancelled', 'the cancel');
    assert.equal((await codexRow(base))?.operation.mode, 'browser');
  });
});

test('web API passes a pasted sign-in code to the waiting provider CLI', async () => {
  await withServer(async (base, stateDir) => {
    const marker = join(stateDir, 'signed-in');
    const fake = join(stateDir, 'mclaude');
    await writeFile(
      fake,
      [
        '#!/usr/bin/env node',
        "const fs = require('node:fs');",
        `const marker = ${JSON.stringify(marker)};`,
        "const args = process.argv.slice(2).join(' ');",
        "if (args === 'auth status') {",
        '  const loggedIn = fs.existsSync(marker);',
        "  console.log(JSON.stringify({ loggedIn, authMethod: loggedIn ? 'claude.ai' : 'none' }, null, 2));",
        '  process.exit(loggedIn ? 0 : 1);',
        '}',
        "if (args === 'auth login') {",
        "  console.log('https://example.test/oauth/authorize?code=true');",
        "  process.stdout.write('Paste code here if prompted > ');",
        "  process.stdin.setEncoding('utf8');",
        "  process.stdin.on('data', (chunk) => {",
        "    if (chunk === 'page-code#state\\n') { fs.writeFileSync(marker, 'ok'); process.exit(0); }",
        '    console.log("Couldn\'t log in: That code wasn\'t accepted.");',
        '    process.exit(1);',
        '  });',
        '}',
        '',
      ].join('\n'),
    );
    await chmod(fake, 0o755);
    await configureCommand(base, 'claude-code', fake);
    await withoutProvider(base, stateDir, 'codex-cli');
    const claudeRow = () => loginRow(base, 'claude-code');
    const sendCode = (body: unknown) =>
      fetch(`${base}/api/provider-login/claude-code/code`, {
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
        method: 'POST',
      });

    const refreshed = await fetch(`${base}/api/provider-login?refresh=1`);
    const before = ((await refreshed.json()) as { providers: LoginRow[] }).providers.find(
      (row) => row.provider === 'claude-code',
    );
    assert.equal(before?.command, fake);
    assert.equal(before?.state, 'signed_out');
    assert.equal((await sendCode({ code: 'page-code#state' })).status, 409, 'no sign-in is waiting yet');

    const started = await fetch(`${base}/api/provider-login/claude-code`, {
      body: JSON.stringify({ mode: 'paste' }),
      headers: { 'content-type': 'application/json' },
      method: 'POST',
    });
    assert.equal(started.status, 200);
    await until(
      async () => (await claudeRow())?.operation.url === 'https://example.test/oauth/authorize?code=true',
      'the sign-in link',
    );

    // One line of printable characters, and nothing else in the body.
    for (const body of [{}, { code: '' }, { code: 'two\nlines' }, { code: 'has space' }, { code: 'ok', extra: 1 }]) {
      const refused = await sendCode(body);
      assert.equal(refused.status, 400, JSON.stringify(body));
      assert.deepEqual(await refused.json(), { error: 'Invalid provider login code' });
    }
    assert.equal((await claudeRow())?.operation.status, 'running', 'a refused body reaches no CLI');
    assert.equal((await fetch(`${base}/api/provider-login/not-a-provider/code`, { method: 'POST' })).status, 400);

    const sent = await sendCode({ code: '  page-code#state  ' });
    assert.equal(sent.status, 200);
    assert.ok(!(await sent.text()).includes('page-code'), 'the code is not echoed back');
    await until(async () => (await claudeRow())?.operation.status === 'succeeded', 'the sign-in');
    const after = await claudeRow();
    assert.ok(after?.operation.codeSubmittedAt);
    assert.equal(after?.state, 'signed_in');
    assert.equal(after?.detail, 'claude.ai');
    assert.equal((await sendCode({ code: 'page-code#state' })).status, 409, 'a finished sign-in takes no more codes');
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Only the stub executables are on PATH. Record registry requests without sending them.
async function onboard(args, ghStatus) {
  const dir = await mkdtemp(join(tmpdir(), 'onboard-test-'));
  const calls = join(dir, 'calls');
  const preload = join(dir, 'preload.mjs');
  try {
    await writeFile(calls, '');
    for (const [command, status] of [['npm', 1], ['gh', ghStatus]]) {
      if (status === undefined) continue;
      await writeFile(join(dir, command), `#!/bin/sh
echo "${command} $*" >> "$CALLS"
exit ${status}
`, { mode: 0o755 });
    }
    await writeFile(preload, `
import { appendFileSync } from 'node:fs';
globalThis.fetch = async (url, { method = 'GET' }) => {
  appendFileSync(process.env.CALLS, 'registry ' + method + '\\n');
  return Response.json([]);
};
`);
    const result = spawnSync(process.execPath, ['--import', preload, 'scripts/onboard-package.js', ...args], {
      env: { PATH: dir, CALLS: calls, NPM_TOKEN: 'test-token' }, encoding: 'utf8', timeout: 10_000,
    });
    if (result.error) throw result.error;
    return { ...result, calls: (await readFile(calls, 'utf8')).trim().split('\n').filter(Boolean) };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test('missing gh stops onboarding before npm login or publishing', async () => {
  const result = await onboard(['@example/one']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GitHub CLI.*PATH/);
  assert.deepEqual(result.calls, []);
});

test('failed GitHub authentication stops the entire queue before trust changes', async () => {
  const result = await onboard(['--trust-only', '@example/one', '@example/two'], 1);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /gh auth login/);
  assert.deepEqual(result.calls, ['gh auth status --active --hostname github.com']);
});

test('a dry run can inspect npm trust without gh', async () => {
  const result = await onboard(['--dry-run', '--trust-only', '@example/one']);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(result.calls, ['registry GET']);
});

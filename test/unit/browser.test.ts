import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installArgs, runBounded } from '../../src/browser.js';

const BROWSER_TS = pathToFileURL(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'src', 'browser.ts')).href;

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('runBounded reads a child that writes 1 MB to stdout and keeps the last 8 KB', async () => {
  const script = "process.stdout.write('x'.repeat(1024 * 1024 - 3) + 'end')";
  const result = await runBounded(process.execPath, ['-e', script], { timeoutMs: 10_000 });
  assert.equal(result.timedOut, false);
  assert.equal(result.code, 0);
  assert.equal(result.output.length, 8 * 1024);
  assert.ok(result.output.endsWith('end'));
});

test('runBounded keeps stderr and the exit code of a failing child', async () => {
  const script = "process.stderr.write('apt failed'); process.exit(3)";
  const result = await runBounded(process.execPath, ['-e', script], { timeoutMs: 10_000 });
  assert.equal(result.timedOut, false);
  assert.equal(result.code, 3);
  assert.equal(result.output, 'apt failed');
});

test('runBounded settles on its timer and ends the process group of a child with a grandchild', async () => {
  // The grandchild inherits the pipes, so 'close' would never fire while it lives.
  const script = "require('child_process').spawn('sleep', ['300'], { stdio: 'inherit' }); setInterval(() => {}, 1000)";
  const started = Date.now();
  const result = await runBounded(process.execPath, ['-e', script], { timeoutMs: 1000 });
  assert.ok(Date.now() - started < 1500, `settled after ${Date.now() - started} ms`);
  assert.equal(result.timedOut, true);
  assert.ok(result.pid);

  const deadline = started + 7000;
  while (groupAlive(result.pid) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 100));
  }
  assert.equal(groupAlive(result.pid), false, 'process group still alive after 7 s');
});

test('runBounded rejects when the command cannot be started', async () => {
  await assert.rejects(runBounded('/nonexistent/command', [], { timeoutMs: 1000 }), /ENOENT/);
});

/** Runs `code` with runBounded imported, in a node process of its own, as the CLI would. */
function host(code: string) {
  const script = `const { runBounded } = await import(${JSON.stringify(BROWSER_TS)});\n${code}`;
  const proc = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  const firstLine = new Promise<number>((resolve, reject) => {
    let out = '';
    proc.stdout.on('data', (chunk) => {
      out += chunk;
      if (out.includes('\n')) resolve(Number(out.split('\n')[0]));
    });
    proc.once('exit', () => reject(new Error(`host exited before printing a pid: ${out}`)));
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    proc.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return { proc, firstLine, exited };
}

async function waitGone(pid: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (groupAlive(pid) && Date.now() < deadline) {
    await new Promise((done) => setTimeout(done, 50));
  }
  return !groupAlive(pid);
}

test('runBounded: when the host exits right after a timeout, a group that ignores SIGTERM gets SIGKILL', async () => {
  // sh and its sleep ignore SIGTERM; the host exits at once, as the CLI does after the timeout error.
  const { firstLine, exited } = host(
    "const r = await runBounded('sh', ['-c', \"trap '' TERM; sleep 300 & wait\"], { timeoutMs: 500 });\n"
    + "console.log(r.pid); process.exit(2);",
  );
  const pid = await firstLine;
  try {
    assert.equal((await exited).code, 2);
    assert.ok(await waitGone(pid, 2000), 'process group still alive 2 s after the host exited');
  } finally {
    if (groupAlive(pid)) process.kill(-pid, 'SIGKILL');
  }
});

test('runBounded: Ctrl-C on the host ends the child group as well', async () => {
  // The child prints its pid, which is also its group id.
  const { proc, firstLine, exited } = host(
    "await runBounded('sh', ['-c', 'echo $$; exec sleep 300'], { timeoutMs: 60_000, verbose: true });",
  );
  const pid = await firstLine;
  try {
    proc.kill('SIGINT');
    assert.equal((await exited).signal, 'SIGINT', 'the host ends on the signal as before');
    assert.ok(await waitGone(pid, 2000), 'process group still alive 2 s after Ctrl-C');
  } finally {
    if (groupAlive(pid)) process.kill(-pid, 'SIGKILL');
  }
});

test('installArgs installs only the headless shell unless headed', () => {
  assert.deepEqual(installArgs(), ['install', '--with-deps', '--only-shell', 'chromium']);
  assert.deepEqual(installArgs(false), ['install', '--with-deps', '--only-shell', 'chromium']);
  assert.deepEqual(installArgs(true), ['install', '--with-deps', 'chromium']);
});

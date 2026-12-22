#!/usr/bin/env node

import { createRequire } from 'module';
import { spawn } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';

/**
 * Resolve the path to the @playwright/test CLI bundled with this package.
 * Works both in dev (npx ts-node/tsx) and when installed via npx.
 */
export function resolvePlaywrightCli(): string {
  const require = createRequire(import.meta.url);
  try {
    const pkgJsonPath = require.resolve('@playwright/test/package.json');
    const pkgDir = path.dirname(pkgJsonPath);
    const cliPath = path.join(pkgDir, 'cli.js');

    if (!fs.existsSync(cliPath)) {
      throw new Error(`Playwright CLI not found at ${cliPath}`);
    }

    return cliPath;
  } catch (error) {
    throw new Error(
      'Could not resolve @playwright/test CLI. ' +
      'Ensure @playwright/test is installed as a dependency.'
    );
  }
}

const OUTPUT_TAIL_BYTES = 8 * 1024;
const KILL_GRACE_MS = 5000;
// Output still in the pipes when the process exits; a grandchild holding the pipes must not block us.
const DRAIN_AFTER_EXIT_MS = 500;

export interface BoundedOptions {
  timeoutMs: number;
  verbose?: boolean;
}

export interface BoundedResult {
  pid: number | undefined;
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  /** The last 8 KB of stdout and stderr. */
  output: string;
}

const POSIX = process.platform !== 'win32';

/** Signals the child's process group; Windows has no groups, so there only the child itself. */
function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(POSIX ? -pid : pid, signal);
  } catch {
    // The group is gone already.
  }
}

/**
 * Run a command in its own process group with a time limit.
 * Both streams are read, so a chatty child never blocks on a full pipe.
 * Settles on the child's exit or on the timer, never on 'close': a grandchild
 * that inherited the pipes would keep them open.
 *
 * The own group keeps the CLI's Ctrl-C from reaching the child, so until the
 * command settles SIGINT and SIGTERM are passed on to the group and then
 * raised again. After a timeout the group gets SIGKILL 5 s later, or when
 * this process exits, whichever comes first.
 */
export function runBounded(command: string, args: string[], options: BoundedOptions): Promise<BoundedResult> {
  return new Promise((resolve, reject) => {
    const proc = spawn(command, args, { detached: POSIX, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], shell: false });
    let tail = Buffer.alloc(0);
    let settled = false;

    const onSignal = (signal: NodeJS.Signals) => {
      if (proc.pid !== undefined) killGroup(proc.pid, signal);
      release();
      process.kill(process.pid, signal);
    };
    const release = () => {
      process.off('SIGINT', onSignal);
      process.off('SIGTERM', onSignal);
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);

    const keep = (chunk: Buffer, forward: NodeJS.WriteStream) => {
      tail = Buffer.concat([tail, chunk]);
      if (tail.length > OUTPUT_TAIL_BYTES) tail = tail.subarray(tail.length - OUTPUT_TAIL_BYTES);
      if (options.verbose) forward.write(chunk);
    };
    proc.stdout.on('data', (chunk: Buffer) => keep(chunk, process.stdout));
    proc.stderr.on('data', (chunk: Buffer) => keep(chunk, process.stderr));

    const settle = () => {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      release();
      // A grandchild may still hold the pipes; they must not keep this process alive.
      proc.stdout.destroy();
      proc.stderr.destroy();
      return true;
    };
    const finish = (result: Omit<BoundedResult, 'pid' | 'output'>) => {
      if (settle()) resolve({ pid: proc.pid, ...result, output: tail.toString('utf-8') });
    };

    const timer = setTimeout(() => {
      if (proc.pid !== undefined) {
        const pid = proc.pid;
        const kill = () => {
          process.off('exit', kill);
          killGroup(pid, 'SIGKILL');
        };
        killGroup(pid, 'SIGTERM');
        // The CLI exits right after a timeout; a timer alone would never fire.
        process.once('exit', kill);
        setTimeout(kill, KILL_GRACE_MS).unref();
      }
      finish({ code: null, signal: null, timedOut: true });
    }, options.timeoutMs);

    proc.on('exit', (code, signal) => {
      const drained = new Promise<void>((done) => {
        proc.once('close', () => done());
        setTimeout(done, DRAIN_AFTER_EXIT_MS);
      });
      drained.then(() => finish({ code, signal, timedOut: false }));
    });

    proc.on('error', (error) => {
      if (settle()) reject(error);
    });
  });
}

const INSTALL_TIMEOUT_MS = 180_000;

/**
 * A headless launch uses the headless shell; only --headed needs the full
 * Chromium, which is a download of 200 MB more.
 */
export function installArgs(headed?: boolean): string[] {
  return headed
    ? ['install', '--with-deps', 'chromium']
    : ['install', '--with-deps', '--only-shell', 'chromium'];
}

export interface BrowserInstallOptions {
  verbose?: boolean;
  headed?: boolean;
}

/**
 * Ensure Chromium browser is installed for the pinned Playwright version.
 * Runs `playwright install` using the package's own Playwright CLI,
 * guaranteeing the browser version matches the pinned dependency.
 *
 * This is idempotent — if the correct browser is already installed, it exits quickly.
 */
export async function ensureBrowserInstalled(options: BrowserInstallOptions = {}): Promise<void> {
  const { verbose, headed } = options;
  const cliPath = resolvePlaywrightCli();

  console.log('🔧 Ensuring Chromium browser is installed...');
  if (verbose) {
    console.log(`   Playwright CLI: ${cliPath}`);
  }

  const args = installArgs(headed);
  let result: BoundedResult;
  try {
    result = await runBounded('node', [cliPath, ...args], { timeoutMs: INSTALL_TIMEOUT_MS, verbose });
  } catch (error) {
    throw new Error(`Failed to run Playwright install: ${error instanceof Error ? error.message : error}`);
  }

  if (result.timedOut) {
    throw new Error(
      `Chromium download did not finish within ${INSTALL_TIMEOUT_MS / 1000} s (playwright ${args.join(' ')}). ` +
      'The download host may be unavailable. Re-run the job, or install the browser beforehand and pass --skip-install.'
    );
  }
  if (result.code !== 0) {
    throw new Error(
      `Failed to install Chromium (exit code ${result.code ?? result.signal}).` +
      (result.output ? `\n${result.output}` : '')
    );
  }
  console.log('✓ Chromium ready');
}

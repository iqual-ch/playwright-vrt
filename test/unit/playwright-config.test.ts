import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CONFIG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'playwright.config.js');

/** The config reads its environment once on import, so each case loads it in a fresh process. */
function retries(phase: string, ci: boolean): number {
  const env: NodeJS.ProcessEnv = { ...process.env, BASE_URL: 'http://127.0.0.1', VRT_PHASE: phase };
  delete env.CI;
  if (ci) env.CI = 'true';
  const code = `const { default: config } = await import(${JSON.stringify(pathToFileURL(CONFIG).href)}); console.log(config.retries);`;
  return Number(execFileSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf-8' }).trim());
}

test('playwright.config.js: the test phase retries once, the baseline phase twice in CI and once locally', () => {
  assert.deepEqual(
    { test: retries('test', false), testCi: retries('test', true), baseline: retries('baseline', false), baselineCi: retries('baseline', true) },
    { test: 1, testCi: 1, baseline: 1, baselineCi: 2 },
  );
});

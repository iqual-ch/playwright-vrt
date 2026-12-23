import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { baselineLine, describeFailure, failureBudget, invalidResults, keepReferenceRecords, testOnly, testOnlyLines, testOnlySentence, invalidSentence, noBaselineKind, noCaptureLine, referenceFailures, recordBaselineFailures, reusedBaseline, storedRunInvalid, writeSummary, parsePlaywrightResults, playwrightArgs, readPhaseResults, stoppedEarly, summarize } from '../../src/runner.js';
import { mergeConfig } from '../../src/config.js';
import { errorText } from '../../tests/capture.js';
import type { Plan } from '../../src/preflight.js';

function writeResults(outputDir: string, report: any): void {
  fs.writeFileSync(path.join(outputDir, 'results.json'), JSON.stringify(report), 'utf-8');
}

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-runner-test-'));
}

test('parsePlaywrightResults maps each Playwright status', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, {
    suites: [{
      specs: [
        {
          title: 'VRT: https://x/a',
          tests: [{ projectName: 'desktop', status: 'expected', results: [{ status: 'passed' }] }],
        },
        {
          title: 'VRT: https://x/b',
          tests: [{ projectName: 'desktop', status: 'flaky', results: [{ status: 'failed' }, { status: 'passed' }] }],
        },
        {
          title: 'VRT: https://x/c',
          tests: [{ projectName: 'desktop', status: 'skipped', results: [{ status: 'skipped' }] }],
        },
      ],
    }],
  });

  const outcomes = parsePlaywrightResults(outputDir);
  assert.equal(outcomes.find(o => o.url === 'https://x/a')?.status, 'passed');
  assert.equal(outcomes.find(o => o.url === 'https://x/b')?.status, 'flaky');
  assert.equal(outcomes.find(o => o.url === 'https://x/c')?.status, 'skipped');
});

test('parsePlaywrightResults: unexpected maps to failed with a stripped, first-line message from the last result', () => {
  const outputDir = tmpDir();
  const ESC = '';
  writeResults(outputDir, {
    suites: [{
      specs: [{
        title: 'VRT: https://x/d',
        tests: [{
          projectName: 'desktop',
          status: 'unexpected',
          results: [
            { status: 'failed', error: { message: 'ignored first attempt' } },
            { status: 'failed', error: { message: `${ESC}[31mExpect failed${ESC}[39m\nsecond line` } },
          ],
        }],
      }],
    }],
  });

  const outcomes = parsePlaywrightResults(outputDir);
  const outcome = outcomes.find(o => o.url === 'https://x/d');
  assert.equal(outcome?.status, 'failed');
  assert.equal(outcome?.message, 'Expect failed');
});

test('parsePlaywrightResults visits nested suites and strips the "VRT: " prefix', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, {
    suites: [{
      specs: [],
      suites: [{
        specs: [{
          title: 'VRT: https://x/nested',
          tests: [{ projectName: 'desktop', status: 'expected', results: [{ status: 'passed' }] }],
        }],
      }],
    }],
  });

  const outcomes = parsePlaywrightResults(outputDir);
  assert.equal(outcomes.length, 1);
  assert.equal(outcomes[0].url, 'https://x/nested');
});

test('parsePlaywrightResults returns an empty array when results.json is missing', () => {
  const outputDir = tmpDir();
  const outcomes = parsePlaywrightResults(outputDir);
  assert.deepEqual(outcomes, []);
});

test('parsePlaywrightResults reports the differing pixel count or the size mismatch of a screenshot failure', () => {
  const outputDir = tmpDir();
  const screenshotError = [
    'Error: expect(page).toHaveScreenshot(expected) failed',
    '',
    '  4200 pixels (ratio 0.01 of all image pixels) are different.',
    '',
    'Call log:',
    '  - Expect "toHaveScreenshot" with timeout 30000ms',
  ].join('\n');
  const sizeError = [
    'Error: expect(page).toHaveScreenshot(expected) failed',
    '',
    '  Expected an image 1920px by 5000px, received 1920px by 5100px. 12 pixels (ratio 0.01 of all image pixels) are different.',
  ].join('\n');
  writeResults(outputDir, {
    suites: [{
      specs: [
        {
          title: 'VRT: https://x/pixels',
          tests: [{ projectName: 'desktop', status: 'unexpected', results: [{ status: 'failed', error: { message: screenshotError } }] }],
        },
        {
          title: 'VRT: https://x/size',
          tests: [{ projectName: 'desktop', status: 'unexpected', results: [{ status: 'failed', error: { message: sizeError } }] }],
        },
      ],
    }],
  });

  const outcomes = parsePlaywrightResults(outputDir);
  assert.equal(outcomes.find(o => o.url === 'https://x/pixels')?.message, '4200 pixels differ (ratio 0.01)');
  assert.equal(outcomes.find(o => o.url === 'https://x/size')?.message, 'Expected an image 1920px by 5000px, received 1920px by 5100px. 12 pixels differ (ratio 0.01)');
});

// Messages as Playwright 1.64.1 writes them to results.json; call log lines are dimmed with ANSI codes.
const dim = (line: string) => `\u001b[2m${line}\u001b[22m`;
const matcherHeader = 'Error: \u001b[2mexpect(\u001b[22m\u001b[31mpage\u001b[39m\u001b[2m).\u001b[22mtoHaveScreenshot\u001b[2m(\u001b[22m\u001b[32mexpected\u001b[39m\u001b[2m)\u001b[22m failed';
const expectLine = dim('  - Expect "toHaveScreenshot" with timeout 30000ms');
const verifying = dim('    - verifying given screenshot expectation');
const capture = [dim('  - taking page screenshot'), dim('    - disabled all CSS animations'), dim('  - waiting for fonts to load...'), dim('  - fonts loaded')];
const compared = (line: string) => dim(`  - ${line}`);
const pixelLine = '2345 pixels (ratio 0.01 of all image pixels) are different.';
const sizeLine = 'Expected an image 1920px by 20000px, received 1920px by 20100px. 123456 pixels (ratio 0.01 of all image pixels) are different.';
const failureMessages = {
  diff: [matcherHeader, '', `  ${pixelLine}`, '', 'Call log:', expectLine, verifying, ...capture, compared(pixelLine), dim('  - waiting 100ms before taking screenshot'), ...capture, dim('  - captured a stable screenshot'), compared(pixelLine), ''],
  size: [matcherHeader, '', `  ${sizeLine}`, '', 'Call log:', expectLine, verifying, ...capture, compared(sizeLine), dim('  - waiting 100ms before taking screenshot'), ...capture, dim('  - captured a stable screenshot'), compared(sizeLine), ''],
  timeout: [matcherHeader, '', 'Timeout: 30000ms', '  Timeout 30000ms exceeded.', '', 'Call log:', expectLine, verifying, ...capture, compared(sizeLine), dim('  - waiting 100ms before taking screenshot'), dim('  - Timeout 30000ms exceeded.'), ''],
  unstable: [matcherHeader, '', 'Timeout: 30000ms', '  Failed to take two consecutive stable screenshots.', '', 'Call log:', expectLine, verifying, ...capture, compared('6789 pixels (ratio 0.01 of all image pixels) are different.'), dim('  - waiting 100ms before taking screenshot'), ...capture, compared('5432 pixels (ratio 0.01 of all image pixels) are different.'), dim('  - waiting 250ms before taking screenshot'), ...capture, ''],
  goto: ['TimeoutError: page.goto: Timeout 45000ms exceeded.', 'Call log:', dim('  - navigating to "https://www.example.com/de/", waiting until "load"'), ''],
};

test('describeFailure names the five failure shapes seen in CI runs', () => {
  const described = Object.fromEntries(Object.entries(failureMessages).map(([name, lines]) => [name, describeFailure(lines.join('\n'))]));
  assert.deepEqual(described, {
    diff: { reason: 'diff', text: '2345 pixels differ (ratio 0.01)' },
    size: { reason: 'diff', text: 'Expected an image 1920px by 20000px, received 1920px by 20100px. 123456 pixels differ (ratio 0.01)' },
    timeout: { reason: 'timeout', text: 'screenshot timeout after 30 s; first comparison: Expected an image 1920px by 20000px, received 1920px by 20100px. 123456 pixels differ (ratio 0.01)' },
    unstable: { reason: 'unstable', text: 'unstable page: no two consecutive screenshots matched within 30 s; first comparison: 6789 pixels differ (ratio 0.01)' },
    goto: { reason: 'error', text: 'TimeoutError: page.goto: Timeout 45000ms exceeded.' },
  });
});

test('describeFailure: a screenshot timeout before any comparison has no comparison to name', () => {
  const lines = [matcherHeader, '', 'Timeout: 30000ms', '  Timeout 30000ms exceeded.', '', 'Call log:', expectLine, verifying, ...capture, dim('  - Timeout 30000ms exceeded.'), ''];
  assert.deepEqual(describeFailure(lines.join('\n')), { reason: 'timeout', text: 'screenshot timeout after 30 s' });
});

test('writeSummary lists visual differences apart from captures that failed on the test host', () => {
  const config = mergeConfig({ referenceUrl: 'https://r.example', testUrl: 'https://t.example' });
  const r = summarize([
    { url: 'https://x/a', project: 'desktop', status: 'failed', message: '12 pixels differ (ratio 0.01)', reason: 'diff' },
    { url: 'https://x/b', project: 'desktop', status: 'failed', message: 'screenshot timeout after 30 s', reason: 'timeout' },
    { url: 'https://x/c', project: 'desktop', status: 'failed', message: 'unstable page: no two consecutive screenshots matched within 30 s', reason: 'unstable' },
    { url: 'https://x/d', project: 'desktop', status: 'failed', message: 'TimeoutError: page.goto: Timeout 45000ms exceeded.', reason: 'error' },
  ], plan([]));
  const dir = tmpDir();
  writeSummary(dir, config, r, plan([]), { source: 'captured', complete: true });
  const md = fs.readFileSync(path.join(dir, 'summary.md'), 'utf-8');
  assert.ok(md.includes([
    '### Visual differences', '',
    '- https://x/a [desktop]: 12 pixels differ (ratio 0.01)', '',
    '### Capture failed on the test host', '',
    '- https://x/b [desktop]: screenshot timeout after 30 s',
    '- https://x/c [desktop]: unstable page: no two consecutive screenshots matched within 30 s',
    '- https://x/d [desktop]: TimeoutError: page.goto: Timeout 45000ms exceeded.',
  ].join('\n')), md);
});

function spec(url: string, status: string, results: any[] = [{ status: 'passed' }]) {
  return { title: `VRT: ${url}`, tests: [{ projectName: 'desktop', status, results }] };
}

const failed = [{ status: 'failed', error: { message: 'Screenshot comparison failed' } }];

test('readPhaseResults fails when results.json is missing', () => {
  assert.throws(
    () => readPhaseResults(tmpDir(), 'test', 137),
    { message: 'Playwright ended with exit code 137 without results in the test phase.' },
  );
});

test('readPhaseResults fails when results.json cannot be parsed', () => {
  const outputDir = tmpDir();
  fs.writeFileSync(path.join(outputDir, 'results.json'), '{"suites": [', 'utf-8');
  assert.throws(
    () => readPhaseResults(outputDir, 'baseline', 1),
    { message: 'Playwright ended with exit code 1 without results in the baseline phase.' },
  );
});

test('readPhaseResults fails on zero outcomes, also with exit code 0', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, { suites: [], errors: [] });
  assert.throws(() => readPhaseResults(outputDir, 'baseline', 0), /exit code 0 without results in the baseline phase/);
  assert.throws(() => readPhaseResults(outputDir, 'test', 0), /exit code 0 without results in the test phase/);
});

test('readPhaseResults accepts a baseline phase with failed captures and a non-zero exit code', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, { suites: [{ specs: [spec('https://x/a', 'expected'), spec('https://x/b', 'unexpected', failed)] }] });
  assert.equal(readPhaseResults(outputDir, 'baseline', 1).length, 2);
});

test('readPhaseResults accepts a baseline phase in which every capture failed', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, { suites: [{ specs: [spec('https://x/a', 'unexpected', failed)] }] });
  assert.deepEqual(readPhaseResults(outputDir, 'baseline', 1).map(o => o.status), ['failed']);
});

test('readPhaseResults accepts a test phase whose failures explain its exit code', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, { suites: [{ specs: [spec('https://x/a', 'expected'), spec('https://x/b', 'unexpected', failed)] }] });
  assert.equal(readPhaseResults(outputDir, 'test', 1).length, 2);
});

test('readPhaseResults accepts a passing test phase, flaky tests included', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, {
    suites: [{ specs: [spec('https://x/a', 'expected'), spec('https://x/b', 'flaky', [failed[0], { status: 'passed' }])] }],
  });
  assert.deepEqual(readPhaseResults(outputDir, 'test', 0).map(o => o.status), ['passed', 'flaky']);
});

test('readPhaseResults fails a test phase with a non-zero exit code and no failed outcome', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, { suites: [{ specs: [spec('https://x/a', 'expected'), spec('https://x/b', 'flaky')] }] });
  assert.throws(
    () => readPhaseResults(outputDir, 'test', 1),
    { message: 'Playwright ended with exit code 1 in the test phase although no test failed: see the log above.' },
  );
});

test('readPhaseResults names the error Playwright reported outside a test', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, {
    suites: [{ specs: [spec('https://x/a', 'expected')] }],
    errors: [{ message: '\u001b[31mError: worker teardown timed out.\u001b[39m\n    at stack line' }],
  });
  assert.throws(
    () => readPhaseResults(outputDir, 'test', 1),
    { message: 'Playwright ended with exit code 1 in the test phase although no test failed: worker teardown timed out.' },
  );
});

function plan(entries: Plan['entries']): Plan {
  return { generatedAt: '', referenceUrl: 'https://x', testUrl: 'https://y', entries };
}

test('summarize fails a URL skipped for a missing baseline, with the reason from plan.json', () => {
  const outputDir = tmpDir();
  const explicitSkip = [{ status: 'skipped', annotations: [{ type: 'skip', description: 'no baseline: timeout' }] }];
  writeResults(outputDir, { suites: [{ specs: [spec('https://x/a', 'expected'), spec('https://x/b', 'skipped', explicitSkip)] }] });

  const results = summarize(parsePlaywrightResults(outputDir), plan([
    { url: 'https://x/a', path: '/a' },
    { url: 'https://x/b', path: '/b', baselineFailed: { desktop: 'timeout' } },
  ]));

  assert.equal(results.passed, 1);
  assert.equal(results.failed, 1);
  assert.equal(results.skipped, 0);
  const outcome = results.outcomes.find(o => o.url === 'https://x/b');
  assert.equal(outcome?.status, 'failed');
  assert.equal(outcome?.noBaseline, 'timeout');
});

test('noBaselineKind: the reference host, a page the config names, or the capture', () => {
  const challenge = 'reference unavailable: Cloudflare challenge (HTTP 403)';
  const missing = 'extra path not found on the reference host (HTTP 404)';
  assert.equal(noBaselineKind({ url: 'https://x/a', path: '/a', referenceBlocked: challenge }, challenge), 'unavailable');
  assert.equal(noBaselineKind(undefined, 'reference unavailable: HTTP 503'), 'unavailable');
  assert.equal(noBaselineKind(undefined, 'reference unavailable: page.goto: net::ERR_EMPTY_RESPONSE at https://x/a'), 'unavailable');
  assert.equal(noBaselineKind({ url: 'https://x/a', path: '/a', referenceBlocked: missing }, missing), 'config');
  assert.equal(noBaselineKind({ url: 'https://x/a', path: '/a' }, 'screenshot timeout after 30 s'), 'capture');
  assert.equal(noBaselineKind(undefined, 'baseline capture did not finish'), 'capture');
});

test('writeSummary lists unavailable reference URLs apart from other missing baselines', () => {
  const config = mergeConfig({ referenceUrl: 'https://r.example', testUrl: 'https://t.example' });
  const p = plan([
    { url: 'https://x/a', path: '/a', baselineFailed: { desktop: 'reference unavailable: HTTP 503' } },
    { url: 'https://x/b', path: '/b', baselineFailed: { desktop: 'screenshot timeout after 30 s' } },
    { url: 'https://x/c', path: '/c' },
  ]);
  const r = summarize(p.entries.map(e => ({ url: e.url, project: 'desktop', status: e.baselineFailed ? 'skipped' as const : 'passed' as const })), p);
  assert.deepEqual(r.outcomes.map(o => o.noBaselineKind), ['unavailable', 'capture', undefined]);
  const dir = tmpDir();
  writeSummary(dir, config, r, p, { source: 'captured', complete: false, missing: 2 });
  const md = fs.readFileSync(path.join(dir, 'summary.md'), 'utf-8');
  assert.ok(md.includes([
    '### Reference unavailable (not compared)', '',
    '- https://x/a [desktop]: reference unavailable: HTTP 503', '',
    '### No baseline from the reference host', '',
    '- https://x/b [desktop]: screenshot timeout after 30 s',
  ].join('\n')), md);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf-8')).outcomes[0].noBaselineKind, 'unavailable');
});

test('summarize keeps a failed baseline per project', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, { suites: [{ specs: [spec('https://x/a', 'expected')] }] });

  const results = summarize(parsePlaywrightResults(outputDir), plan([
    { url: 'https://x/a', path: '/a', baselineFailed: { mobile: 'timeout' } },
  ]));

  assert.equal(results.passed, 1);
  assert.equal(results.outcomes[0].noBaseline, undefined);
});

test('failureBudget: none below 10 tests, then 30 % rounded up', () => {
  const budgets = [1, 9, 10, 12, 25, 50, 80].map(failureBudget);
  assert.deepEqual(budgets, [undefined, undefined, 3, 4, 8, 15, 24]);
});

// Shapes Playwright 1.64 writes after a stop at --max-failures (workers 2, retries 1).
const interrupted = { status: 'interrupted' };
const stopShapes = [
  spec('https://x/a', 'unexpected', [failed[0], failed[0]]),
  spec('https://x/b', 'unexpected', [failed[0], interrupted]),
  spec('https://x/c', 'skipped', [interrupted]),
  spec('https://x/d', 'skipped', []),
  spec('https://x/e', 'skipped', [{ status: 'skipped' }]),
];

test('parsePlaywrightResults: tests interrupted or never started by a stop are notRun, an explicit skip is not', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, { suites: [{ specs: stopShapes }] });
  const statuses = parsePlaywrightResults(outputDir).map(o => `${o.url} ${o.status}`);
  assert.deepEqual(statuses, ['https://x/a failed', 'https://x/b notRun', 'https://x/c notRun', 'https://x/d notRun', 'https://x/e skipped']);
});

test('parsePlaywrightResults: a failed test whose retry the stop kept from starting is notRun', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, {
    config: { projects: [{ id: 'desktop', name: 'desktop', retries: 1 }, { id: 'mobile', name: 'mobile', retries: 2 }] },
    suites: [{
      specs: [
        spec('https://x/a', 'unexpected', [failed[0]]),
        spec('https://x/b', 'unexpected', [failed[0], failed[0]]),
        { title: 'VRT: https://x/c', tests: [{ projectId: 'mobile', projectName: 'mobile', status: 'unexpected', results: [failed[0], failed[0]] }] },
      ],
    }],
  });
  const statuses = parsePlaywrightResults(outputDir).map(o => `${o.url} ${o.project} ${o.status}`);
  assert.deepEqual(statuses, ['https://x/a desktop notRun', 'https://x/b desktop failed', 'https://x/c mobile notRun']);
});

test('readPhaseResults accepts a test phase that stopped early', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, { suites: [{ specs: [spec('https://x/a', 'expected'), spec('https://x/b', 'skipped', [])] }] });
  assert.equal(readPhaseResults(outputDir, 'test', 1).length, 2);
});

test('summarize counts notRun; a URL without a baseline stays failed, also when the stop kept it from starting', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, { suites: [{ specs: stopShapes }] });
  const results = summarize(parsePlaywrightResults(outputDir), plan([
    ...['a', 'b', 'c', 'd'].map(p => ({ url: `https://x/${p}`, path: `/${p}` })),
    { url: 'https://x/e', path: '/e', baselineFailed: { desktop: 'timeout' } },
  ]));
  assert.deepEqual({ failed: results.failed, notRun: results.notRun, skipped: results.skipped, total: results.total }, { failed: 2, notRun: 3, skipped: 0, total: 5 });
  assert.equal(results.outcomes.find(o => o.url === 'https://x/e')?.noBaseline, 'timeout');
});

function results(outcomes: Array<[string, 'passed' | 'failed' | 'notRun', string?]>) {
  return summarize(
    outcomes.map(([url, status]) => ({ url, project: 'desktop', status })),
    plan(outcomes.map(([url, , noBaseline]) => ({ url, path: '/', ...(noBaseline ? { baselineFailed: { desktop: noBaseline } } : {}) }))),
  );
}

test('stoppedEarly: set when the compared failures reached the budget and tests did not run', () => {
  const stopped = results([['https://x/a', 'failed'], ['https://x/b', 'failed'], ['https://x/c', 'failed', 'timeout'], ['https://x/d', 'notRun'], ['https://x/e', 'passed']]);
  assert.deepEqual(stoppedEarly(stopped, 2), { budget: 2, failedUrls: 3, totalUrls: 5, notTested: ['https://x/d'] });
  // A URL without a baseline is skipped by Playwright and does not count against the budget.
  assert.equal(stoppedEarly(stopped, 3), undefined);
  assert.equal(stoppedEarly(stopped, undefined), undefined);
  assert.equal(stoppedEarly(results([['https://x/a', 'failed'], ['https://x/b', 'failed']]), 2), undefined);
});

test('stoppedEarly: with two viewports a URL that failed in one is not also counted as not tested', () => {
  // Playwright runs the projects one after the other, so a stop in desktop leaves every mobile test unrun.
  const urls = ['https://x/a', 'https://x/b', 'https://x/c'];
  const outcomes = [
    ...urls.map((url, i) => ({ url, project: 'desktop', status: (i < 2 ? 'failed' : 'notRun') as 'failed' | 'notRun' })),
    ...urls.map(url => ({ url, project: 'mobile', status: 'notRun' as const })),
  ];
  const stopped = summarize(outcomes, plan(urls.map(url => ({ url, path: '/' }))));
  assert.deepEqual(stoppedEarly(stopped, 2), { budget: 2, failedUrls: 2, totalUrls: 3, notTested: ['https://x/c'] });
});

test('recordBaselineFailures records failed and unfinished baseline captures in the plan', () => {
  const p = plan(['a', 'b', 'c'].map(x => ({ url: `https://x/${x}`, path: `/${x}` })));
  const missed = recordBaselineFailures(p, [
    { url: 'https://x/a', project: 'desktop', status: 'passed' },
    { url: 'https://x/b', project: 'desktop', status: 'failed', message: 'timeout' },
    { url: 'https://x/c', project: 'desktop', status: 'notRun' },
  ]);
  assert.deepEqual(missed.map(o => `${o.url} ${o.message}`), ['https://x/b timeout', 'https://x/c baseline capture did not finish']);
  assert.deepEqual(p.entries.map(e => e.baselineFailed), [undefined, { desktop: 'timeout' }, { desktop: 'baseline capture did not finish' }]);
});

test('writeSummary: the "Not tested" heading names the early stop only when there was one', () => {
  const config = mergeConfig({ referenceUrl: 'https://r.example', testUrl: 'https://t.example' });
  const notRun = results([['https://x/a', 'passed'], ['https://x/b', 'notRun']]);
  const headings = (r: ReturnType<typeof results>) => {
    const dir = tmpDir();
    writeSummary(dir, config, r, plan([]), { source: 'captured', complete: true });
    return fs.readFileSync(path.join(dir, 'summary.md'), 'utf-8').split('\n').filter(l => l.startsWith('### Not tested'));
  };
  assert.deepEqual(headings(notRun), ['### Not tested']);
  notRun.stoppedEarly = { budget: 3, failedUrls: 3, totalUrls: 4, notTested: ['https://x/b'] };
  assert.deepEqual(headings(notRun), ['### Not tested (stopped early)']);
});

test('playwrightArgs: --max-failures in the test phase only, and not with failFast false', () => {
  const config = mergeConfig({ referenceUrl: 'https://r.example', testUrl: 'https://t.example' });
  const base = { configPath: 'pw.config.js', vrtConfig: config };
  assert.deepEqual(playwrightArgs({ ...base, phase: 'test', tests: 12 }), ['test', '--config', 'pw.config.js', '--max-failures', '4']);
  assert.deepEqual(playwrightArgs({ ...base, phase: 'test', tests: 9 }), ['test', '--config', 'pw.config.js']);
  assert.deepEqual(playwrightArgs({ ...base, phase: 'baseline', tests: 12 }), ['test', '--config', 'pw.config.js']);
  assert.deepEqual(playwrightArgs({ ...base, phase: 'baseline', tests: 12, maxFailures: 2 }), ['test', '--config', 'pw.config.js', '--max-failures', '2']);
  assert.deepEqual(
    playwrightArgs({ ...base, vrtConfig: { ...config, failFast: false }, phase: 'test', tests: 12, project: 'mobile', headed: true }),
    ['test', '--config', 'pw.config.js', '--project', 'mobile', '--headed'],
  );
});

test('baselineLine names the origin and completeness of the baseline', () => {
  assert.equal(baselineLine({ source: 'captured', complete: true, createdAt: '2026-12-01T10:00:00.000Z' }), 'Baseline: captured in this run');
  assert.equal(baselineLine({ source: 'captured', complete: false, missing: 2 }), 'Baseline: captured in this run, incomplete (2 without a baseline)');
  assert.equal(baselineLine({ source: 'reused', complete: true, createdAt: '2026-12-01T10:00:00.000Z' }), 'Baseline: reused, captured 2026-12-01T10:00:00.000Z');
  assert.equal(baselineLine({ source: 'reused', complete: false }), 'Baseline: reused (incomplete or of unknown age)');
});

test('baselineLine names the viewport of a --project capture, which is never complete', () => {
  assert.equal(baselineLine({ source: 'captured', complete: false, missing: 0, project: 'mobile' }), 'Baseline: captured in this run for mobile only');
  assert.equal(
    baselineLine({ source: 'captured', complete: false, missing: 2, project: 'mobile' }),
    'Baseline: captured in this run for mobile only, incomplete (2 without a baseline)',
  );
});

test('reusedBaseline trusts a marker only when it counts the tests of the plan, and removes any other', () => {
  const dir = tmpDir();
  const markerPath = path.join(dir, 'baseline-complete.json');
  const createdAt = '2026-12-01T10:00:00.000Z';
  fs.writeFileSync(markerPath, JSON.stringify({ createdAt, tests: 3 }));
  assert.deepEqual(reusedBaseline(markerPath, 3), { source: 'reused', complete: true, createdAt });
  assert.ok(fs.existsSync(markerPath));

  // A run that regenerated the URLs and ended before the capture leaves a plan of another size.
  assert.deepEqual(reusedBaseline(markerPath, 5), { source: 'reused', complete: false });
  assert.ok(!fs.existsSync(markerPath), 'the stale marker is removed');
  assert.deepEqual(reusedBaseline(markerPath, 5), { source: 'reused', complete: false });

  fs.writeFileSync(markerPath, '{');
  assert.deepEqual(reusedBaseline(markerPath, 3), { source: 'reused', complete: false });
});

// Ten URLs: two unavailable, one capture failure, one missing extra path, one stopped, five captured.
function invalidPlan(): Plan {
  const reasons: Record<string, Partial<Plan['entries'][number]>> = {
    a: { referenceBlocked: 'reference unavailable: Cloudflare challenge (HTTP 403)', baselineFailed: { desktop: 'reference unavailable: Cloudflare challenge (HTTP 403)' } },
    b: { baselineFailed: { desktop: 'reference unavailable: HTTP 503' } },
    c: { baselineFailed: { desktop: 'screenshot timeout after 30 s' } },
    d: { referenceBlocked: 'extra path not found on the reference host (HTTP 404)', baselineFailed: { desktop: 'extra path not found on the reference host (HTTP 404)' } },
    e: { baselineFailed: { desktop: 'baseline capture did not finish' } },
  };
  return plan('abcdefghij'.split('').map(x => ({ url: `https://x/${x}`, path: `/${x}`, ...reasons[x] })));
}

test('referenceFailures counts unavailable references and failed captures, not missing config pages or unfinished captures', () => {
  assert.equal(referenceFailures(invalidPlan(), ['desktop']), 3);
  assert.equal(referenceFailures(invalidPlan(), ['mobile']), 0);
});

test('invalidResults: the tests whose reference or capture failed are failed, the others were not compared', () => {
  const r = invalidResults(invalidPlan(), ['desktop']);
  assert.deepEqual({ failed: r.failed, notRun: r.notRun, passed: r.passed, total: r.total }, { failed: 4, notRun: 6, passed: 0, total: 10 });
  assert.equal(r.outcomes.find(o => o.url === 'https://x/e')?.status, 'notRun');
  assert.deepEqual(r.invalid, {
    referenceFailed: 3,
    total: 10,
    reasons: {
      'reference unavailable: Cloudflare challenge (HTTP 403)': 1,
      'reference unavailable: HTTP 503': 1,
      'screenshot timeout after 30 s': 1,
      'extra path not found on the reference host (HTTP 404)': 1,
      'baseline capture did not finish': 1,
    },
  });
  assert.equal(invalidSentence(r), 'Run invalid: no baseline for 5 of 10 URLs (2 reference unavailable, 1 capture failed, 1 not found, 1 not captured). Nothing was compared.');
});

test('invalidSentence counts tests, not URLs, with several viewports', () => {
  const p = plan(['a', 'b'].map(x => ({ url: `https://x/${x}`, path: `/${x}`, baselineFailed: { desktop: 'reference unavailable: HTTP 503', mobile: 'reference unavailable: HTTP 503' } })));
  assert.equal(invalidSentence(invalidResults(p, ['desktop', 'mobile'])), 'Run invalid: no baseline for 4 of 4 tests (4 reference unavailable, 0 capture failed). Nothing was compared.');
});

test('invalidResults counts reasons without the URL of a navigation error or the pixels of a comparison', () => {
  const failures = [
    'reference unavailable: page.goto: net::ERR_EMPTY_RESPONSE at https://x/a',
    'reference unavailable: page.goto: net::ERR_EMPTY_RESPONSE at https://x/b',
    'unstable page: no two consecutive screenshots matched within 30 s; first comparison: 1200 pixels differ (ratio 0.01)',
    'unstable page: no two consecutive screenshots matched within 30 s; first comparison: 3400 pixels differ (ratio 0.02)',
    'reference unavailable: page.goto: Timeout 45000ms exceeded.',
  ];
  const p = plan(failures.map((reason, i) => ({ url: `https://x/${i}`, path: `/${i}`, baselineFailed: { desktop: reason } })));
  assert.deepEqual(invalidResults(p, ['desktop']).invalid?.reasons, {
    'reference unavailable: page.goto: net::ERR_EMPTY_RESPONSE': 2,
    'unstable page: no two consecutive screenshots matched within 30 s': 2,
    'reference unavailable: page.goto: Timeout 45000ms exceeded.': 1,
  });
});

test('noCaptureLine: only when every test was tried and none was captured', () => {
  const failed = (url: string, noBaseline: string) => ({ url, project: 'desktop', status: 'failed' as const, noBaseline });
  const tried = [failed('https://x/a', 'reference unavailable: HTTP 503'), failed('https://x/b', 'reference unavailable: HTTP 503')];
  assert.equal(noCaptureLine('https://r.example', 0, false, tried), 'Baseline could not be created for any URL on https://r.example. Reference host unreachable or every page unstable.');
  assert.equal(noCaptureLine('https://r.example', 1, false, tried), undefined);
  assert.equal(noCaptureLine('https://r.example', 0, true, tried), undefined);
  // A stop of the baseline phase left a test unfinished: it was never tried.
  assert.equal(noCaptureLine('https://r.example', 0, false, [...tried, failed('https://x/c', 'baseline capture did not finish')]), undefined);
});

test('storedRunInvalid: the baseline of a run that reached the budget or captured nothing is not reused', () => {
  const failedAll = plan(['a', 'b', 'c'].map(x => ({ url: `https://x/${x}`, path: `/${x}`, baselineFailed: { desktop: 'reference unavailable: HTTP 503' } })));
  const failedOne = plan(['a', 'b', 'c'].map((x, i) => ({ url: `https://x/${x}`, path: `/${x}`, ...(i === 0 ? { baselineFailed: { desktop: 'reference unavailable: HTTP 503' } } : {}) })));
  // The budget rule: three of ten tests failed on the reference.
  assert.equal(storedRunInvalid(invalidPlan(), ['desktop'], 3), true);
  assert.equal(storedRunInvalid(invalidPlan(), ['desktop'], 4), false);
  // No test got a baseline: invalid also without a budget (failFast false or fewer than 10 tests).
  assert.equal(storedRunInvalid(failedAll, ['desktop'], undefined), true);
  assert.equal(storedRunInvalid(failedOne, ['desktop'], undefined), false);
  // Another viewport's baseline is untouched by the failures of this one.
  assert.equal(storedRunInvalid(failedAll, ['mobile'], undefined), false);
  assert.equal(storedRunInvalid(undefined, ['desktop'], 3), false);
  assert.equal(storedRunInvalid(plan([]), ['desktop'], undefined), false);
});

test('writeSummary: an invalid run says so below the Baseline line and in summary.json', () => {
  const config = mergeConfig({ referenceUrl: 'https://r.example', testUrl: 'https://t.example' });
  const p = plan('abcdefghij'.split('').map((x, i) => ({ url: `https://x/${x}`, path: `/${x}`, ...(i < 3 ? { baselineFailed: { desktop: 'reference unavailable: HTTP 503' } } : {}) })));
  const r = invalidResults(p, ['desktop']);
  const dir = tmpDir();
  writeSummary(dir, config, r, p, { source: 'captured', complete: false, missing: 3 });
  const lines = fs.readFileSync(path.join(dir, 'summary.md'), 'utf-8').split('\n');
  const at = lines.indexOf('Baseline: captured in this run, incomplete (3 without a baseline)');
  assert.deepEqual(lines.slice(at, at + 7), [
    'Baseline: captured in this run, incomplete (3 without a baseline)',
    '',
    '**Run invalid: no baseline for 3 of 10 URLs (3 reference unavailable, 0 capture failed). Nothing was compared.**',
    '',
    '| Passed | Failed | Not tested | Total |',
    '|---:|---:|---:|---:|',
    '| 0 | 3 | 7 | 10 |',
  ]);
  assert.ok(lines.includes('### Reference unavailable (not compared)'), lines.join('\n'));
  assert.ok(lines.includes('### Not tested (run invalid)'), lines.join('\n'));
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf-8'));
  assert.deepEqual(json.invalid, { referenceFailed: 3, total: 10, reasons: { 'reference unavailable: HTTP 503': 3 } });
});

function captureAttachment(record: unknown) {
  return { name: 'vrt-capture', contentType: 'application/json', body: Buffer.from(JSON.stringify(record)).toString('base64') };
}

test('parsePlaywrightResults reads the capture of the last attempt from its "vrt-capture" attachment', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, {
    suites: [{
      specs: [
        spec('https://x/a', 'expected', [{ status: 'passed', attachments: [{ name: 'screenshot', path: '/tmp/a.png' }, captureAttachment({ pageHeight: 2400, capturedHeight: 2400 })] }]),
        spec('https://x/b', 'unexpected', [
          { status: 'failed', attachments: [captureAttachment({ pageHeight: 24000, capturedHeight: 16000 })] },
          { status: 'failed', error: { message: 'Screenshot comparison failed' }, attachments: [captureAttachment({ pageHeight: 23990, capturedHeight: 16000 })] },
        ]),
        spec('https://x/c', 'expected', [{ status: 'passed', attachments: [captureAttachment({})] }]),
        spec('https://x/d', 'expected', [{ status: 'passed', attachments: [{ name: 'vrt-capture', body: 'not json' }] }]),
        spec('https://x/e', 'skipped', [{ status: 'skipped' }]),
      ],
    }],
  });
  const outcomes = parsePlaywrightResults(outputDir);
  assert.deepEqual(outcomes.map(o => o.capture), [
    { pageHeight: 2400, capturedHeight: 2400 },
    { pageHeight: 23990, capturedHeight: 16000 },
    undefined,
    undefined,
    undefined,
  ]);
});

test('writeSummary lists the captures that ended at the cap, and summary.json has every capture', () => {
  const config = mergeConfig({ referenceUrl: 'https://r.example', testUrl: 'https://t.example' });
  const r = summarize([
    { url: 'https://x/a', project: 'desktop', status: 'passed', capture: { pageHeight: 2400, capturedHeight: 2400 } },
    { url: 'https://x/b', project: 'desktop', status: 'passed', capture: { pageHeight: 24000, capturedHeight: 16000 } },
    { url: 'https://x/c', project: 'desktop', status: 'failed', message: '12 pixels differ (ratio 0.01)', reason: 'diff', capture: { pageHeight: 16001, capturedHeight: 16000 } },
    { url: 'https://x/d', project: 'desktop', status: 'passed', capture: { pageHeight: 500, capturedHeight: 1080 } },
  ], plan([]));
  const dir = tmpDir();
  writeSummary(dir, config, r, plan([]), { source: 'captured', complete: true });
  const md = fs.readFileSync(path.join(dir, 'summary.md'), 'utf-8');
  assert.ok(md.includes([
    '### Capped captures (bottom not compared)', '',
    '- https://x/b [desktop]: page 24,000 px on the test host; compared the first 16,000 px',
    '- https://x/c [desktop]: page 16,001 px on the test host; compared the first 16,000 px',
    '',
  ].join('\n')), md);
  const outcomes = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf-8')).outcomes;
  assert.deepEqual(outcomes.map((o: any) => o.capture?.pageHeight), [2400, 24000, 16001, 500]);

  const none = tmpDir();
  writeSummary(none, config, summarize([r.outcomes[0], r.outcomes[3]], plan([])), plan([]), { source: 'captured', complete: true });
  assert.doesNotMatch(fs.readFileSync(path.join(none, 'summary.md'), 'utf-8'), /Capped captures/);
});

const RECORD = { broken: ['image 404 /a.png'], brokenTotal: 1, jsErrors: ['boom'], jsErrorsTotal: 1 };

test('parsePlaywrightResults reads the broken resources and JS errors of the last attempt', () => {
  const outputDir = tmpDir();
  writeResults(outputDir, {
    suites: [{
      specs: [
        spec('https://x/a', 'flaky', [
          { status: 'failed', attachments: [captureAttachment({ ...RECORD, broken: ['script 404 /old.js'] })] },
          { status: 'passed', attachments: [captureAttachment({ pageHeight: 2400, capturedHeight: 2400, ...RECORD })] },
        ]),
        spec('https://x/b', 'expected', [{ status: 'passed', attachments: [captureAttachment({ pageHeight: 2400, capturedHeight: 2400 })] }]),
        spec('https://x/c', 'expected', [{ status: 'passed', attachments: [captureAttachment({ ...RECORD, broken: [404] })] }]),
      ],
    }],
  });
  const outcomes = parsePlaywrightResults(outputDir);
  assert.deepEqual(outcomes.map(o => o.record), [RECORD, undefined, undefined]);
  assert.deepEqual(outcomes[0].capture, { pageHeight: 2400, capturedHeight: 2400 });
});

test('keepReferenceRecords keeps the record of every captured baseline per viewport', () => {
  const p = plan([{ url: 'https://x/a', path: '/a' }, { url: 'https://x/b', path: '/b' }]);
  keepReferenceRecords(p, [
    { url: 'https://x/a', project: 'desktop', status: 'passed', record: RECORD },
    { url: 'https://x/a', project: 'mobile', status: 'flaky', record: { ...RECORD, jsErrors: [] } },
    { url: 'https://x/b', project: 'desktop', status: 'failed', record: RECORD },
    { url: 'https://x/b', project: 'mobile', status: 'passed' },
  ]);
  assert.deepEqual(p.entries[0].referenceCapture, { desktop: RECORD, mobile: { ...RECORD, jsErrors: [] } });
  assert.equal(p.entries[1].referenceCapture, undefined);
});

test('writeSummary leaves the capture records out of summary.json', () => {
  const config = mergeConfig({ referenceUrl: 'https://r.example', testUrl: 'https://t.example' });
  const r = summarize([{ url: 'https://x/a', project: 'desktop', status: 'passed', record: RECORD }], plan([]));
  const dir = tmpDir();
  writeSummary(dir, config, r, plan([]), { source: 'captured', complete: true });
  const json = JSON.parse(fs.readFileSync(path.join(dir, 'summary.json'), 'utf-8'));
  assert.deepEqual(json.outcomes, [{ url: 'https://x/a', project: 'desktop', status: 'passed' }]);
});

function record(broken: string[], jsErrors: string[] = [], totals: { brokenTotal?: number; jsErrorsTotal?: number } = {}) {
  return { broken, brokenTotal: totals.brokenTotal ?? broken.length, jsErrors, jsErrorsTotal: totals.jsErrorsTotal ?? jsErrors.length };
}

test('testOnly: the resources and JS errors the reference capture did not have, by type and status', () => {
  const reference = record(['image 404 /both.png', 'script 404 /old.js'], ['shared #']);
  const test_ = record(['image 404 /both.png', 'image 404 /new.png', 'script 404 /a.js', 'script 404 /b.js', 'stylesheet 500 /c.css', 'image 404 /d.png', 'image 404 /e.png'], ['shared #', 'TypeError: x is undefined']);
  assert.deepEqual(testOnly(test_, reference), {
    resources: { 'image 404': 3, 'script 404': 2, 'stylesheet 500': 1 },
    examples: ['image 404 /new.png', 'script 404 /a.js', 'script 404 /b.js', 'stylesheet 500 /c.css', 'image 404 /d.png'],
    jsErrors: ['TypeError: x is undefined'],
  });
  assert.equal(testOnly(record(['image 404 /both.png'], ['shared #']), reference), undefined);
});

test('testOnly: marks a cut list on either side', () => {
  const reference = record(['fetch 404 /a'], [], { brokenTotal: 150 });
  assert.deepEqual(testOnly(record(['fetch 404 /b']), reference), { resources: { 'fetch 404': 1 }, examples: ['fetch 404 /b'], jsErrors: [], referenceTruncated: true });
  assert.deepEqual(testOnly(record([], ['e'], { jsErrorsTotal: 25 }), record([])), { resources: {}, examples: [], jsErrors: ['e'], truncated: true });
});

test('summarize checks compared tests against the reference record of their viewport in plan.json, and counts those without one', () => {
  const ref = record(['image 404 /both.png']);
  const p = plan([
    { url: 'https://x/a', path: '/a', referenceCapture: { desktop: ref, mobile: record(['image 404 /both.png', 'script 404 /app.js']) } },
    { url: 'https://x/b', path: '/b', referenceCapture: { desktop: ref } },
    { url: 'https://x/c', path: '/c' },
    { url: 'https://x/d', path: '/d', baselineFailed: { desktop: 'reference unavailable: HTTP 503' }, referenceCapture: { desktop: ref } },
    { url: 'https://x/e', path: '/e', referenceCapture: { desktop: ref } },
    { url: 'https://x/f', path: '/f', referenceCapture: { desktop: { resources: ['image 404 /both.png'] } as any } },
  ]);
  const r = summarize([
    { url: 'https://x/a', project: 'desktop', status: 'passed', record: record(['image 404 /both.png', 'script 404 /app.js'], ['boom']) },
    { url: 'https://x/a', project: 'mobile', status: 'passed', record: record(['image 404 /both.png', 'image 404 /m.png', 'script 404 /app.js']) },
    { url: 'https://x/b', project: 'desktop', status: 'failed', message: '9 pixels differ (ratio 0.01)', reason: 'diff', record: record(['image 404 /both.png', 'script 404 /app.js'], ['boom']) },
    { url: 'https://x/c', project: 'desktop', status: 'passed', record: record(['script 404 /app.js']) },
    { url: 'https://x/d', project: 'desktop', status: 'skipped', record: record(['script 404 /app.js']) },
    { url: 'https://x/e', project: 'desktop', status: 'notRun', record: record(['script 404 /app.js']) },
    { url: 'https://x/f', project: 'desktop', status: 'passed', record: record(['script 404 /app.js']) },
  ], p);
  const found = { resources: { 'script 404': 1 }, examples: ['script 404 /app.js'], jsErrors: ['boom'] };
  // The mobile reference had the script too; a malformed record counts as none.
  const mobile = { resources: { 'image 404': 1 }, examples: ['image 404 /m.png'], jsErrors: [] };
  assert.deepEqual(r.outcomes.map(o => o.testOnly), [found, mobile, found, undefined, undefined, undefined, undefined]);
  // The same script and error on two URLs count once each, and URLs count once for all viewports.
  assert.deepEqual(r.testOnly, { urls: 2, checkedUrls: 2, resources: { 'image 404': 1, 'script 404': 1 }, jsErrors: 1, referenceCut: 0, noReference: 2 });
  // A report only: the statuses are those without it.
  assert.deepEqual(r.outcomes.map(o => o.status), ['passed', 'passed', 'failed', 'passed', 'failed', 'notRun', 'passed']);
  assert.deepEqual([r.passed, r.failed, r.notRun], [4, 2, 1]);
  assert.equal(summarize([{ url: 'https://x/b', project: 'desktop', status: 'passed' }], p).testOnly, undefined);
});

test('summarize lists a test whose reference list was cut, without counting it', () => {
  const p = plan([
    { url: 'https://x/a', path: '/a', referenceCapture: { desktop: record(['fetch 404 /1'], [], { brokenTotal: 150 }) } },
    { url: 'https://x/b', path: '/b', referenceCapture: { desktop: record([]) } },
  ]);
  const r = summarize([
    { url: 'https://x/a', project: 'desktop', status: 'passed', record: record(['fetch 404 /2'], ['boom']) },
    { url: 'https://x/b', project: 'desktop', status: 'passed', record: record(['image 404 /b.png']) },
  ], p);
  assert.equal(r.outcomes[0].testOnly?.referenceTruncated, true);
  assert.deepEqual(r.testOnly, { urls: 1, checkedUrls: 2, resources: { 'image 404': 1 }, jsErrors: 0, referenceCut: 1, noReference: 0 });
});

test('summarize does not throw for a malformed record: the report is left out', () => {
  const p = plan([{ url: 'https://x/a', path: '/a', referenceCapture: { desktop: record([]) } }]);
  const r = summarize([{ url: 'https://x/a', project: 'desktop', status: 'passed', record: { broken: null } as any }], p);
  assert.deepEqual([r.passed, r.testOnly, r.outcomes[0].testOnly], [1, undefined, undefined]);
});

test('testOnlySentence rolls up the resources by type and status, most frequent first', () => {
  assert.equal(
    testOnlySentence({ urls: 18, checkedUrls: 25, resources: { 'stylesheet 500': 3, 'image 404': 412 }, jsErrors: 2, referenceCut: 0, noReference: 0 }),
    '415 distinct broken resources (412 image 404, 3 stylesheet 500) and 2 distinct JS errors on 18 of 25 URLs did not occur on the reference host.',
  );
  assert.equal(testOnlySentence({ urls: 1, checkedUrls: 1, resources: {}, jsErrors: 1, referenceCut: 0, noReference: 0 }), '1 distinct JS error on 1 of 1 URLs did not occur on the reference host.');
  assert.equal(testOnlySentence({ urls: 0, checkedUrls: 3, resources: {}, jsErrors: 0, referenceCut: 1, noReference: 0 }), undefined);
});

test('testOnlyLines: a folded table with at most 3 paths and messages per URL, safe against markdown', () => {
  const outcomes = [{
    url: 'https://x/a|b', project: 'desktop', status: 'passed' as const,
    testOnly: {
      resources: { 'image 404': 4 },
      examples: ['image 404 /a|1.png', 'image 404 /`b`.png', 'image 404 /c.png', 'image 404 /d.png'],
      // As the recorder gives it for "first\rsecond <b>x</b>": a lone "\r" would end the table row.
      jsErrors: ['**bold** | <details>', errorText('first\rsecond <b>x</b>'), 'three', 'four'],
      truncated: true as const,
    },
  }];
  const lines = testOnlyLines({ urls: 1, checkedUrls: 3, resources: { 'image 404': 4 }, jsErrors: 4, referenceCut: 0, noReference: 0 }, outcomes);
  assert.deepEqual(lines, [
    '', '### Only on the test host (report only)', '',
    '4 distinct broken resources (4 image 404) and 4 distinct JS errors on 1 of 3 URLs did not occur on the reference host. The result does not depend on them. Lists are cut at 100 resources and 20 JS errors per page; "list cut" marks where.',
    '', '<details>', '<summary>1 test</summary>', '',
    '| URL | Broken resources | JS errors |', '|---|---|---|',
    '| https://x/a\\|b [desktop] (list cut) | 4 image 404: `/a\\|1.png`, `` /`b`.png ``, `/c.png` and 1 more | `**bold** \\| <details>`, `first`, `three` and 1 more |',
    '', '</details>',
  ]);
});

test('testOnlyLines lists the tests whose reference list was cut and says that they are not counted', () => {
  const outcomes = [{
    url: 'https://x/a', project: 'desktop', status: 'passed' as const,
    testOnly: { resources: { 'fetch 404': 1 }, examples: ['fetch 404 /2'], jsErrors: [], referenceTruncated: true as const },
  }];
  const lines = testOnlyLines({ urls: 0, checkedUrls: 1, resources: {}, jsErrors: 0, referenceCut: 1, noReference: 0 }, outcomes);
  assert.deepEqual(lines.slice(0, 4), [
    '', '### Only on the test host (report only)', '',
    'Tests with a cut reference list (1) are listed but not counted: their entries may occur on the reference host too. The result does not depend on them. Lists are cut at 100 resources and 20 JS errors per page; "list cut" marks where.',
  ]);
  assert.ok(lines.includes('| https://x/a [desktop] (reference list cut) | 1 fetch 404: `/2` |  |'), lines.join('\n'));
});

test('testOnlyLines names the tests whose baseline has no reference record', () => {
  const lines = testOnlyLines({ urls: 0, checkedUrls: 0, resources: {}, jsErrors: 0, referenceCut: 0, noReference: 3 }, []);
  assert.deepEqual(lines, [
    '', '### Only on the test host (report only)',
    '', "3 tests not checked: their baseline has no record of the reference's broken resources and JS errors. A new baseline (--update-baseline) adds it.",
  ]);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as os from 'node:os';
import { languagesLine, parsePlaywrightResults, readPhaseResults, selectionLines, type SelectionInfo } from '../../src/runner.js';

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
          tests: [{ projectName: 'desktop', status: 'skipped', results: [] }],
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

const SELECTION: SelectionInfo = {
  strategy: 'sectionRotation',
  source: 'sitemap',
  total: 105,
  filtered: 105,
  sections: [{ section: '/', total: 2, picked: 2 }, { section: '/news', total: 103, picked: 23 }],
};

test('selectionLines without languages are the lines of 0.8', () => {
  assert.deepEqual(selectionLines(SELECTION), [
    '', '### URL selection', '',
    '<details>',
    '<summary>sectionRotation: 25 of the 105 sitemap URLs in 2 sections tested (105 in the sitemap before include/exclude).</summary>',
    '',
    '| Section | Picked | URLs |',
    '|---|---:|---:|',
    '| `/` | 2 | 2 |',
    '| `/news` | 23 | 103 |',
    '',
    '</details>',
  ]);
});

test('selectionLines put the language table, main language first, before the section table', () => {
  const languages = [{ language: 'de', total: 60, picked: 22 }, { language: 'fr', total: 45, picked: 3 }];
  assert.deepEqual(selectionLines({ ...SELECTION, languages }), [
    '', '### URL selection', '',
    '<details>',
    '<summary>sectionRotation: 25 of the 105 sitemap URLs in 2 sections tested (105 in the sitemap before include/exclude).</summary>',
    '',
    '| Language | Picked | URLs |',
    '|---|---:|---:|',
    '| `de` (main) | 22 | 60 |',
    '| `fr` | 3 | 45 |',
    '',
    '| Section | Picked | URLs |',
    '|---|---:|---:|',
    '| `/` | 2 | 2 |',
    '| `/news` | 23 | 103 |',
    '',
    '</details>',
  ]);
});

test('selectionLines put each sitemap that was not read above the folded block', () => {
  const notRead = ['https://a.example/it/sitemap.xml: HTTP 404', 'https://a.example/sitemap.xml: 2 more sitemaps not read (3 sitemaps failed)'];
  assert.deepEqual(selectionLines({ ...SELECTION, notRead }).slice(0, 8), [
    '', '### URL selection', '',
    '⚠️ Sitemap incomplete: `https://a.example/it/sitemap.xml: HTTP 404`',
    '',
    '⚠️ Sitemap incomplete: `https://a.example/sitemap.xml: 2 more sitemaps not read (3 sitemaps failed)`',
    '',
    '<details>',
  ]);
  assert.deepEqual(selectionLines({ ...SELECTION, notRead }).slice(7), selectionLines(SELECTION).slice(3));
  assert.equal(selectionLines({ ...SELECTION, notRead: ['https://a.example/a`b.xml: HTTP 404'] })[3],
    '⚠️ Sitemap incomplete: `` https://a.example/a`b.xml: HTTP 404 ``');
});

test('selectionLines name at most 5 sitemaps that were not read', () => {
  const notRead = Array.from({ length: 7 }, (_, i) => `https://a.example/${i}.xml: HTTP 404`);
  const lines = selectionLines({ ...SELECTION, notRead });
  assert.deepEqual(lines.slice(3, lines.indexOf('<details>')), [
    ...notRead.slice(0, 5).flatMap(text => [`⚠️ Sitemap incomplete: \`${text}\``, '']),
    '⚠️ Sitemap incomplete: 2 more, listed in `notRead` of `summary.json`',
    '',
  ]);
});

test('languagesLine names the main language first', () => {
  assert.equal(
    languagesLine([{ language: 'de', total: 60, picked: 22 }, { language: 'fr', total: 45, picked: 3 }]),
    'de 22 of 60 (main), fr 3 of 45',
  );
});

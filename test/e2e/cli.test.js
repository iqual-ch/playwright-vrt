// End-to-end tests: two local fixture sites, the BUILT CLI (dist/src/cli.js) run against
// them in a fresh temp directory per scenario, assertions on exit code and output files.
// Build first: `npm run build`, then `node --test test/e2e/*.test.js`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSite } from './server.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(REPO_ROOT, 'dist', 'src', 'cli.js');

const HEADER = 'x-automated-by';
// Written to playwright-snapshots/ when every URL got a baseline.
const MARKER = 'baseline-complete.json';
const HEADER_VALUE = 'iqual/playwright-vrt';

// Each scenario runs Playwright twice (baseline + test) with retries; leave room for CI=true (baseline retries: 2).
const TEST_TIMEOUT = 240_000;
const CLI_TIMEOUT = 210_000;
// IMAGES_TIMEOUT in tests/vrt.spec.js
const IMAGES_TIMEOUT = 10_000;

// Three pages; "/" redirects to "/de/" so the plan has to resolve the final path.
const PAGES = { '/de/': 'home.html', '/de/about': 'about.html', '/de/contact': 'contact.html' };
const SITEMAP = ['/', '/de/about', '/de/contact'];
const REDIRECTS = { '/': '/de/' };

test.before(() => {
  assert.ok(fs.existsSync(CLI), `Built CLI not found at ${CLI}. Run "npm run build" first.`);
});

test('A: identical sites (reference redirects / to /de/) pass; the cached second run never contacts the reference', { timeout: TEST_TIMEOUT }, async (t) => {
  const reference = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS });
  const site = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);

  // First run: collect, pre-flight, baseline, test.
  const first = await runCli(cwd);
  assert.equal(first.code, 0, describeRun('first run', first, cwd));

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary.passed, 3, `summary.json.passed\n${describeRun('first run', first, cwd)}`);
  assert.equal(summary.failed, 0, `summary.json.failed\n${describeRun('first run', first, cwd)}`);
  assert.equal(summary.total, 3);
  assert.ok(fs.existsSync(path.join(cwd, 'playwright-report', 'summary.md')), 'summary.md is written');
  assert.ok(fs.existsSync(path.join(cwd, 'playwright-report', 'results.json')), 'results.json is written');
  assert.ok(fs.existsSync(path.join(cwd, 'playwright-report', 'index.html')), 'index.html is written');
  const summaryMd = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
  assert.match(summaryMd, /\| Passed \| Failed \| Total \|/);
  assert.match(summaryMd, /\| 3 \| 0 \| 3 \|/);
  // Every compared URL reports what was captured; none of these short pages was capped.
  for (const o of summary.outcomes) {
    assert.ok(o.capture?.pageHeight > 0 && o.capture.capturedHeight >= o.capture.pageHeight, `capture: ${JSON.stringify(o)}`);
  }
  assert.doesNotMatch(summaryMd, /### Capped captures/, `summary.md:\n${summaryMd}`);

  // The redirect on the reference host is followed and the final path is compared on both sides.
  // A sitemap with at most maxUrls URLs is tested in full, in sitemap order.
  assert.deepEqual(readJson(path.join(cwd, 'playwright-snapshots', 'urls.json')), SITEMAP.map((p) => `${reference.origin}${p}`));

  const plan = readJson(path.join(cwd, 'playwright-snapshots', 'plan.json'));
  const rootEntry = plan.entries.find((e) => e.url === `${reference.origin}/`);
  assert.ok(rootEntry, `plan.json has an entry for ${reference.origin}/: ${JSON.stringify(plan.entries.map((e) => e.url))}`);
  assert.equal(rootEntry.path, '/de/', `plan.json entry for / follows the redirect: ${JSON.stringify(rootEntry)}`);
  assert.equal(plan.entries.length, 3);

  const pngs = listPngs(path.join(cwd, 'playwright-snapshots'));
  assert.equal(pngs.length, 3, `three baseline snapshots: ${JSON.stringify(pngs)}`);

  // Every URL got a baseline, so it is marked complete.
  const marker = readJson(path.join(cwd, 'playwright-snapshots', MARKER));
  assert.equal(marker.tests, 3, JSON.stringify(marker));
  assert.ok(summaryMd.split('\n').includes('Baseline: captured in this run'), `summary.md:\n${summaryMd}`);
  assert.deepEqual(summary.baseline, { source: 'captured', complete: true, createdAt: marker.createdAt });

  // Every request to either host (sitemap, pre-flight, browser) carries the automation header.
  assert.ok(reference.requests.some((r) => r.path === '/sitemap.xml'), 'the sitemap was fetched from the reference host');
  assert.ok(reference.requests.some((r) => r.path === '/de/about'), 'the reference host served /de/about');
  assert.ok(site.requests.some((r) => r.path === '/de/about'), 'the test host served /de/about');
  assertHeaderOnEveryRequest(reference.requests, 'reference host');
  assertHeaderOnEveryRequest(site.requests, 'test host');

  // Second run in the same cwd: baseline and reference probes are reused; the reference host stays untouched.
  const referenceRequestsAfterFirstRun = reference.requests.length;
  const siteRequestsAfterFirstRun = site.requests.length;
  const second = await runCli(cwd);
  assert.equal(second.code, 0, describeRun('second run', second, cwd));
  assert.match(second.stdout, /Using existing baseline snapshots/, describeRun('second run', second, cwd));
  assert.doesNotMatch(second.stdout, /Creating baseline snapshots/, describeRun('second run', second, cwd));
  const extraReferenceRequests = reference.requests.slice(referenceRequestsAfterFirstRun).map((r) => `${r.method} ${r.path}`);
  assert.deepEqual(extraReferenceRequests, [], `the cached run must not contact the reference host, but it requested: ${JSON.stringify(extraReferenceRequests)}`);
  assert.ok(site.requests.length > siteRequestsAfterFirstRun, 'the cached run still tests the test host');
  const summary2 = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary2.passed, 3, describeRun('second run', second, cwd));
  assert.equal(summary2.failed, 0, describeRun('second run', second, cwd));
  assert.equal(listPngs(path.join(cwd, 'playwright-snapshots')).length, 3, 'no extra snapshots after the cached run');
  assert.deepEqual(readJson(path.join(cwd, 'playwright-snapshots', MARKER)), marker, 'the cached run keeps the marker');
  const summaryMd2 = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
  assert.ok(summaryMd2.split('\n').includes(`Baseline: reused, captured ${marker.createdAt}`), `summary.md:\n${summaryMd2}`);

  ws.passed();
});

test('B: a page that renders differently on the test host fails with a visual difference', { timeout: TEST_TIMEOUT }, async (t) => {
  const reference = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS });
  const site = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS, overrides: { '/de/about': 'about-changed.html' } });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);
  const changedUrl = `${reference.origin}/de/about`;

  // CI=true: the test phase still retries a failed comparison only once.
  const run = await runCli(cwd, { env: { CI: 'true' } });
  assert.equal(run.code, 1, describeRun('run', run, cwd));
  const attempts = testAttempts(readJson(path.join(cwd, 'playwright-report', 'results.json')), changedUrl);
  assert.equal(attempts, 2, `the changed URL is compared twice in the test phase\n${describeRun('run', run, cwd)}`);

  const summaryMd = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
  assert.match(summaryMd, /### Visual differences/, `summary.md:\n${summaryMd}`);
  assert.match(summaryMd, /\d+ pixels differ \(ratio [\d.]+\)/, `summary.md carries the pixel count:\n${summaryMd}`);
  assert.ok(summaryMd.includes(changedUrl), `summary.md names ${changedUrl}:\n${summaryMd}`);
  assert.doesNotMatch(summaryMd, /### No baseline from the reference host/, `summary.md:\n${summaryMd}`);
  assert.match(summaryMd, /\| 2 \| 1 \| 3 \|/, `summary.md:\n${summaryMd}`);

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary.passed, 2, describeRun('run', run, cwd));
  assert.equal(summary.failed, 1, describeRun('run', run, cwd));
  assert.equal(summary.total, 3);
  const changed = summary.outcomes.find((o) => o.url === changedUrl);
  assert.ok(changed, `outcome for ${changedUrl}: ${JSON.stringify(summary.outcomes)}`);
  assert.equal(changed.status, 'failed');
  assert.equal(changed.project, 'desktop');
  assert.ok(!changed.noBaseline, `a visual difference is not a missing baseline: ${JSON.stringify(changed)}`);
  assert.match(changed.message || '', /screenshot|pixels|differ/i, `failure message mentions the comparison: ${JSON.stringify(changed)}`);
  for (const o of summary.outcomes.filter((o) => o.url !== changedUrl)) {
    assert.equal(o.status, 'passed', `other URLs pass: ${JSON.stringify(o)}`);
  }

  // Baseline exists for every URL, including the changed one (it was captured on the reference host).
  assert.equal(listPngs(path.join(cwd, 'playwright-snapshots')).length, 3);

  ws.passed();
});

test('C: a URL the reference host cannot serve gets no baseline and fails in the test phase', { timeout: TEST_TIMEOUT }, async (t) => {
  const reference = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS, destroy: ['/de/contact'] });
  const site = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);
  const brokenUrl = `${reference.origin}/de/contact`;

  // CI=true: the baseline phase keeps two retries.
  const run = await runCli(cwd, { env: { CI: 'true' } });
  assert.equal(run.code, 1, describeRun('run', run, cwd));
  const referenceLoads = reference.requests.filter((r) => r.path === '/de/contact' && r.headers['sec-fetch-dest'] === 'document').length;
  assert.equal(referenceLoads, 3, `three page loads of the broken URL on the reference host\n${describeRun('run', run, cwd)}`);

  const plan = readJson(path.join(cwd, 'playwright-snapshots', 'plan.json'));
  const broken = plan.entries.find((e) => e.url === brokenUrl);
  assert.ok(broken, `plan.json has an entry for ${brokenUrl}`);
  assert.equal(typeof broken.baselineFailed?.desktop, 'string', `plan.json records the failed baseline: ${JSON.stringify(broken)}`);
  assert.ok(broken.notes?.some((n) => /reference unreachable/.test(n)), `pre-flight noted the unreachable reference: ${JSON.stringify(broken)}`);
  for (const e of plan.entries.filter((e) => e.url !== brokenUrl)) {
    assert.equal(e.baselineFailed, undefined, `other entries have a baseline: ${JSON.stringify(e)}`);
  }

  const summaryMd = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
  // A connection reset on the reference is the reference's failure, not the capture's.
  assert.match(summaryMd, /### Reference unavailable \(not compared\)/, `summary.md:\n${summaryMd}`);
  assert.doesNotMatch(summaryMd, /### No baseline from the reference host/, `summary.md:\n${summaryMd}`);
  assert.ok(summaryMd.includes(brokenUrl), `summary.md names ${brokenUrl}:\n${summaryMd}`);
  assert.doesNotMatch(summaryMd, /### Visual differences/, `summary.md:\n${summaryMd}`);

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary.passed, 2, describeRun('run', run, cwd));
  assert.equal(summary.failed, 1, describeRun('run', run, cwd));
  const outcome = summary.outcomes.find((o) => o.url === brokenUrl);
  assert.ok(outcome, `outcome for ${brokenUrl}: ${JSON.stringify(summary.outcomes)}`);
  assert.equal(outcome.status, 'failed');
  assert.ok(outcome.noBaseline, `outcome carries noBaseline: ${JSON.stringify(outcome)}`);
  assert.match(outcome.noBaseline, /^reference unavailable: page\.goto: net::ERR_/, JSON.stringify(outcome));
  assert.equal(outcome.noBaselineKind, 'unavailable', JSON.stringify(outcome));

  // The test phase skips the URL without a baseline instead of capturing it.
  const testLoads = site.requests.filter((r) => r.path === '/de/contact' && r.headers['sec-fetch-dest'] === 'document');
  assert.equal(testLoads.length, 0, `the test host never loads the URL without a baseline in the browser\n${describeRun('run', run, cwd)}`);

  // The test phase runs with updateSnapshots 'none': no golden is written for the URL without a baseline.
  const pngs = listPngs(path.join(cwd, 'playwright-snapshots'));
  assert.equal(pngs.length, SITEMAP.length - 1, `one snapshot per URL minus the broken one: ${JSON.stringify(pngs)}`);
  assert.ok(pngs.every((p) => !p.includes('contact')), `no golden for the broken URL: ${JSON.stringify(pngs)}`);

  assert.match(run.stdout, /baseline screenshot\(s\) could not be captured/, describeRun('run', run, cwd));
  // The summary takes the first line; the Playwright output keeps the call log of the navigation.
  assert.ok(!outcome.noBaseline.includes('\n'), JSON.stringify(outcome));
  assert.ok(run.stdout.includes(`navigating to "${brokenUrl}"`), `the call log of the failed navigation\n${describeRun('run', run, cwd)}`);

  assertNoMarker(cwd);
  assert.ok(summaryMd.split('\n').includes('Baseline: captured in this run, incomplete (1 without a baseline)'), `summary.md:\n${summaryMd}`);
  assert.deepEqual(summary.baseline, { source: 'captured', complete: false });

  ws.passed();
});

test('E: a reference URL behind a Cloudflare challenge is not loaded, gets no baseline and is named in the summary', { timeout: TEST_TIMEOUT }, async (t) => {
  const reference = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS, challenge: ['/de/contact'] });
  const site = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);
  const blockedUrl = `${reference.origin}/de/contact`;

  const run = await runCli(cwd);
  assert.equal(run.code, 1, describeRun('run', run, cwd));

  const plan = readJson(path.join(cwd, 'playwright-snapshots', 'plan.json'));
  const blocked = plan.entries.find((e) => e.url === blockedUrl);
  assert.ok(blocked, `plan.json has an entry for ${blockedUrl}`);
  assert.match(blocked.referenceBlocked || '', /Cloudflare challenge \(HTTP 403\)/, `pre-flight flagged the challenge: ${JSON.stringify(blocked)}`);
  assert.match(blocked.baselineFailed?.desktop || '', /Cloudflare challenge/, `the baseline failed with the challenge reason: ${JSON.stringify(blocked)}`);

  const summaryMd = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
  assert.match(summaryMd, /### Reference unavailable \(not compared\)/, `summary.md:\n${summaryMd}`);
  assert.doesNotMatch(summaryMd, /### No baseline from the reference host/, `summary.md:\n${summaryMd}`);
  assert.match(summaryMd, /### Pre-flight notes/, `summary.md:\n${summaryMd}`);
  assert.ok(summaryMd.includes(`${blockedUrl} [desktop]: reference unavailable: Cloudflare challenge (HTTP 403)`), `summary.md names the reason:\n${summaryMd}`);
  const outcome = readJson(path.join(cwd, 'playwright-report', 'summary.json')).outcomes.find((o) => o.url === blockedUrl);
  assert.equal(outcome?.noBaselineKind, 'unavailable', JSON.stringify(outcome));

  // The baseline phase skips the blocked URL: the browser never loads it on either host.
  const loads = (host) => host.requests.filter((r) => r.path === '/de/contact' && r.headers['sec-fetch-dest'] === 'document').length;
  assert.equal(loads(reference), 0, `browser navigations to the blocked URL on the reference host\n${describeRun('run', run, cwd)}`);
  assert.equal(loads(site), 0, `browser navigations to the blocked URL on the test host\n${describeRun('run', run, cwd)}`);
  // So the pre-flight notes in the console do not claim that it is still tested.
  assert.match(run.stdout, /Pre-flight notes for 1 URL\(s\) \(use "exclude"/, describeRun('run', run, cwd));

  // No interstitial screenshot becomes a golden.
  const pngs = listPngs(path.join(cwd, 'playwright-snapshots'));
  assert.equal(pngs.length, SITEMAP.length - 1, `one snapshot per URL minus the blocked one: ${JSON.stringify(pngs)}`);
  assert.ok(pngs.every((p) => !p.includes('contact')), `no golden for the blocked URL: ${JSON.stringify(pngs)}`);
  assertNoMarker(cwd);

  ws.passed();
});

test('D: when no baseline can be created at all the run is invalid and the CLI exits 2', { timeout: TEST_TIMEOUT }, async (t) => {
  const reference = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS, destroy: ['/', '/de/', '/de/about', '/de/contact'] });
  const site = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);

  const run = await runCli(cwd);
  assert.equal(run.code, 2, describeRun('run', run, cwd));
  assert.ok(
    (run.stdout + run.stderr).includes('Baseline could not be created for any URL'),
    describeRun('run', run, cwd),
  );
  assert.equal(listPngs(path.join(cwd, 'playwright-snapshots')).length, 0, 'no snapshot was written');
  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary.invalid?.referenceFailed, 3, JSON.stringify(summary.invalid));
  assert.equal(summary.invalid.total, 3, JSON.stringify(summary.invalid));
  const summaryMd = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
  assert.ok(summaryMd.split('\n').includes('**Run invalid: no baseline for 3 of 3 URLs (3 reference unavailable, 0 capture failed). Nothing was compared.**'), `summary.md:\n${summaryMd}`);
  assertNoMarker(cwd);

  ws.passed();
});

test('F: images reloaded during the capture come from the browser cache and requests keep the header', { timeout: TEST_TIMEOUT }, async (t) => {
  const pages = { '/de/': 'images.html' };
  const reference = await startSite({ pages, sitemap: ['/de/'] });
  const site = await startSite({ pages, sitemap: ['/de/'] });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);

  const run = await runCli(cwd);
  assert.equal(run.code, 0, describeRun('run', run, cwd));

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary.passed, 1, describeRun('run', run, cwd));
  assert.equal(summary.failed, 0, describeRun('run', run, cwd));

  for (const [label, host] of [['reference host', reference], ['test host', site]]) {
    const images = host.requests.filter((r) => r.path === '/image.png').length;
    const documents = host.requests.filter((r) => r.path === '/de/' && r.headers['sec-fetch-dest'] === 'document').length;
    assert.equal(images, documents, `${label}: the image was requested once per page load (${images} image requests, ${documents} page loads)`);
    assert.ok(host.requests.some((r) => r.path === '/resize-ping'), `${label}: the page called the host during the capture`);
    assertHeaderOnEveryRequest(host.requests, label);
  }

  ws.passed();
});

test('G: requests to a blocked host are aborted and third-party hosts never get the header', { timeout: TEST_TIMEOUT }, async (t) => {
  // One third-party server under two names: 127.0.0.1 (blocked) and [::1]. The sites under test are "localhost".
  const thirdParty = await startSite({ pages: {}, sitemap: [] });
  const vars = { blocked: `http://127.0.0.1:${thirdParty.port}`, third: `http://[::1]:${thirdParty.port}` };
  const pages = { '/de/': 'third-party.html' };
  const reference = await startSite({ pages, sitemap: ['/de/'], vars });
  const site = await startSite({ pages, sitemap: ['/de/'], vars });
  t.after(() => Promise.all([reference.close(), site.close(), thirdParty.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin, { blockHosts: ['127.0.0.1'] });
  const ws = keepOnFailure(t, cwd);

  const run = await runCli(cwd);
  assert.equal(run.code, 0, describeRun('run', run, cwd));

  const blocked = thirdParty.requests.filter((r) => r.path.includes('blocked'));
  assert.deepEqual(blocked, [], 'the blocked host was never contacted');
  const third = thirdParty.requests.filter((r) => r.path.includes('third'));
  assert.ok(third.length > 0, 'the third-party host was contacted');
  assert.ok(third.every((r) => r.headers[HEADER] === undefined), `no "${HEADER}" header on third-party requests: ${JSON.stringify(third.map((r) => r.headers[HEADER]))}`);
  assertHeaderOnEveryRequest(site.requests, 'test host');

  ws.passed();
});

test('H: images that cannot appear in the screenshot are not waited for', { timeout: TEST_TIMEOUT }, async (t) => {
  // Lazy images in a hidden tab and an off-screen slide never load; waiting for them takes the full image timeout.
  const pages = { '/de/': 'lazy.html' };
  const reference = await startSite({ pages, sitemap: ['/de/'] });
  const site = await startSite({ pages, sitemap: ['/de/'] });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);

  const run = await runCli(cwd);
  assert.equal(run.code, 0, describeRun('run', run, cwd));

  const durations = testDurations(readJson(path.join(cwd, 'playwright-report', 'results.json')));
  assert.ok(durations.length > 0 && durations.every((ms) => ms < IMAGES_TIMEOUT), `each test finished within ${IMAGES_TIMEOUT} ms: ${JSON.stringify(durations)}`);

  for (const [label, host] of [['reference host', reference], ['test host', site]]) {
    const requested = new Set(host.requests.filter((r) => r.path.startsWith('/image.png')).map((r) => r.path.split('?')[1]));
    assert.ok(requested.has('slide') && requested.has('below'), `${label}: the images in the screenshot loaded: ${JSON.stringify([...requested])}`);
    assert.ok(!requested.has('hidden') && !requested.has('offscreen'), `${label}: hidden and off-screen images were not loaded: ${JSON.stringify([...requested])}`);
  }

  ws.passed();
});

test('I: a slow lazy image without dimensions is waited for, so its removal is a visual difference', { timeout: TEST_TIMEOUT }, async (t) => {
  // While loading, an image without width/height has no height.
  const pages = { '/de/': 'slow.html' };
  const reference = await startSite({ pages, sitemap: ['/de/'], vars: { src: '/image.png' }, delays: { '/image.png': 5000 } });
  const site = await startSite({ pages, sitemap: ['/de/'], vars: { src: '/removed.png' } });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);

  const run = await runCli(cwd);
  assert.equal(run.code, 1, describeRun('run', run, cwd));
  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary.failed, 1, describeRun('run', run, cwd));

  ws.passed();
});

// More URLs than maxUrls: a homepage, a language root, a large section first, two small sections and two single pages.
const SELECTION_SITEMAP = [
  '/', '/fr',
  '/de/products', ...Array.from({ length: 8 }, (_, i) => `/de/products/p${i + 1}`),
  '/de/news', '/de/news/n1', '/de/news/n2',
  '/de/jobs', '/de/jobs/j1',
  '/de/contact', '/de/imprint',
];

/** Every sitemap path (except `omit`) and /de/cart, which is not in the sitemap, rendered from one template. */
function selectionSite({ omit = [] } = {}) {
  const pages = Object.fromEntries([...SELECTION_SITEMAP, '/de/cart'].filter((p) => !omit.includes(p)).map((p) => [p, 'page.html']));
  return startSite({ pages, sitemap: SELECTION_SITEMAP });
}

test('J: sectionRotation picks the homepage, language roots and section index pages; the cached run keeps them, another CLI version regenerates them', { timeout: TEST_TIMEOUT }, async (t) => {
  const reference = await selectionSite();
  const site = await selectionSite();
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin, { maxUrls: 6 });
  const ws = keepOnFailure(t, cwd);
  const urlsPath = path.join(cwd, 'playwright-snapshots', 'urls.json');

  const first = await runCli(cwd);
  assert.equal(first.code, 0, describeRun('first run', first, cwd));

  // One URL per section per round after the roots: /de/products takes one slot, not five as with "ordered".
  const expected = ['/', '/fr', '/de/products', '/de/news', '/de/jobs', '/de/contact'].map((p) => `${reference.origin}${p}`);
  assert.deepEqual(readJson(urlsPath), expected, describeRun('first run', first, cwd));

  const sections = [
    { section: '/', total: 2, picked: 2 },
    { section: '/products', total: 9, picked: 1 },
    { section: '/news', total: 3, picked: 1 },
    { section: '/jobs', total: 2, picked: 1 },
    { section: '(single pages)', total: 2, picked: 1 },
  ];
  const selection = readJson(path.join(cwd, 'playwright-snapshots', 'selection.json'));
  assert.deepEqual(selection, { strategy: 'sectionRotation', source: 'sitemap', total: 18, filtered: 18, sections });

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary.passed, 6, describeRun('first run', first, cwd));
  assert.deepEqual(summary.selection, selection);
  const summaryMd = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
  for (const line of [
    '### URL selection',
    '<details>',
    '<summary>sectionRotation: 6 of the 18 sitemap URLs in 5 sections tested (18 in the sitemap before include/exclude).</summary>',
    '| `/products` | 1 | 9 |',
    '| `(single pages)` | 1 | 2 |',
    '</details>',
  ]) {
    assert.ok(summaryMd.split('\n').includes(line), `summary.md has the line ${JSON.stringify(line)}:\n${summaryMd}`);
  }

  // Cached run: same URLs, and the summary still carries the selection.
  const second = await runCli(cwd);
  assert.equal(second.code, 0, describeRun('second run', second, cwd));
  assert.match(second.stdout, /Using cached URLs from previous run/, describeRun('second run', second, cwd));
  assert.deepEqual(readJson(urlsPath), expected);
  assert.deepEqual(readJson(path.join(cwd, 'playwright-report', 'summary.json')).selection, selection);
  assert.match(fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8'), /<summary>sectionRotation: 6 of the 18 sitemap URLs/);

  // A cache from another CLI version, or from one that did not store it (<= 0.7), is not reused: the selection may differ.
  const hashPath = path.join(cwd, 'playwright-snapshots', '.cache-hash.json');
  const version = readJson(hashPath).version;
  assert.equal(typeof version, 'string', `.cache-hash.json stores the CLI version: ${fs.readFileSync(hashPath, 'utf-8')}`);
  for (const [label, stored] of [['other version', '0.0.0'], ['no version', undefined]]) {
    fs.writeFileSync(hashPath, JSON.stringify({ ...readJson(hashPath), version: stored }), 'utf-8');
    const sitemapRequests = reference.requests.filter((r) => r.path === '/sitemap.xml').length;
    const run = await runCli(cwd);
    assert.equal(run.code, 0, describeRun(label, run, cwd));
    assert.match(run.stdout, /CLI version changed, regenerating URLs/, describeRun(label, run, cwd));
    assert.ok(reference.requests.filter((r) => r.path === '/sitemap.xml').length > sitemapRequests, `${label}: the sitemap is fetched again`);
    assert.deepEqual(readJson(urlsPath), expected);
    assert.equal(readJson(hashPath).version, version, `${label}: the cache stores the current version again`);
  }

  ws.passed();
});

test('K: "selection": "ordered" tests the first maxUrls sitemap entries, as before v0.8', { timeout: TEST_TIMEOUT }, async (t) => {
  const reference = await selectionSite();
  const site = await selectionSite();
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin, { maxUrls: 5, selection: 'ordered' });
  const ws = keepOnFailure(t, cwd);

  const run = await runCli(cwd);
  assert.equal(run.code, 0, describeRun('run', run, cwd));
  assert.deepEqual(
    readJson(path.join(cwd, 'playwright-snapshots', 'urls.json')),
    SELECTION_SITEMAP.slice(0, 5).map((p) => `${reference.origin}${p}`),
  );
  assert.equal(readJson(path.join(cwd, 'playwright-report', 'summary.json')).selection.strategy, 'ordered');

  ws.passed();
});

test('L: extra paths come first and count against maxUrls; a missing one fails, a missing sitemap URL does not', { timeout: TEST_TIMEOUT }, async (t) => {
  // /de/news is in the sitemap but answers 404 on both hosts; /de/missing is an extra path that answers 404.
  const reference = await selectionSite({ omit: ['/de/news'] });
  const site = await selectionSite({ omit: ['/de/news'] });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin, { maxUrls: 6, extraPaths: ['/de/cart', '/de/missing'] });
  const ws = keepOnFailure(t, cwd);
  const url = (p) => `${reference.origin}${p}`;

  const run = await runCli(cwd);
  assert.equal(run.code, 1, describeRun('run', run, cwd));

  // Two extra paths leave four slots for the sitemap.
  assert.deepEqual(
    readJson(path.join(cwd, 'playwright-snapshots', 'urls.json')),
    ['/de/cart', '/de/missing', '/', '/fr', '/de/products', '/de/news'].map(url),
    describeRun('run', run, cwd),
  );

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  const outcome = (p) => summary.outcomes.find((o) => o.url === url(p));
  assert.equal(summary.passed, 5, describeRun('run', run, cwd));
  assert.equal(summary.failed, 1, describeRun('run', run, cwd));

  // The extra path outside the sitemap gets a baseline and is compared on the test host.
  assert.equal(outcome('/de/cart')?.status, 'passed', JSON.stringify(summary.outcomes));
  assert.ok(listPngs(path.join(cwd, 'playwright-snapshots')).some((p) => p.includes('cart')), 'baseline for /de/cart');
  assert.ok(site.requests.some((r) => r.path === '/de/cart'), 'the test host served /de/cart');

  assert.equal(outcome('/de/missing')?.status, 'failed', JSON.stringify(summary.outcomes));
  assert.equal(outcome('/de/missing').noBaseline, 'extra path not found on the reference host (HTTP 404)');
  assert.equal(outcome('/de/missing').noBaselineKind, 'config');
  // Pre-flight found it missing, so the browser never loads it on the reference host.
  assert.ok(!reference.requests.some((r) => r.path === '/de/missing' && r.headers['sec-fetch-dest'] === 'document'), 'no browser navigation to the missing extra path');
  assert.equal(outcome('/de/news')?.status, 'passed', `a 404 from the sitemap only gets a note: ${JSON.stringify(summary.outcomes)}`);
  assert.deepEqual(summary.preflightNotes.find((n) => n.url === url('/de/news'))?.notes, ['reference HTTP 404', 'test HTTP 404']);

  assert.deepEqual(summary.selection.sections[0], { section: '(extra paths)', total: 2, picked: 2 });
  const summaryMd = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
  const lines = summaryMd.split('\n');
  assert.ok(lines.includes('| `(extra paths)` | 2 | 2 |'), `summary.md:\n${summaryMd}`);
  assert.ok(lines.includes(`- ${url('/de/missing')} [desktop]: extra path not found on the reference host (HTTP 404)`), `summary.md:\n${summaryMd}`);
  assert.ok(
    lines.includes('<summary>sectionRotation: 6 of 20 URLs tested: 2 extra paths and 4 of the other 18 sitemap URLs in 5 sections (18 in the sitemap before include/exclude).</summary>'),
    `summary.md:\n${summaryMd}`,
  );
  assertNoMarker(cwd);

  ws.passed();
});

test('R: when the Playwright process of the test phase dies without results the CLI exits 2', { timeout: TEST_TIMEOUT }, async (t) => {
  // The test host differs, so stale results from the baseline phase would report a false pass.
  const reference = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS });
  const site = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS, overrides: { '/de/about': 'about-changed.html' } });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);

  // The runner spawns Playwright as "node" from PATH. This shim kills the test phase like an
  // out-of-memory kill, before any reporter runs, and passes everything else to the real node.
  const bin = path.join(cwd, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'node'), [
    '#!/bin/sh',
    'if [ "$VRT_PHASE" = "test" ]; then echo "shim: test phase killed" >&2; exit 137; fi',
    `exec "${process.execPath}" "$@"`,
    '',
  ].join('\n'), { mode: 0o755 });

  // A non-default output directory: the guard must look where Playwright writes.
  const run = await runCli(cwd, {
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    args: ['--output', 'custom-report'],
  });
  const output = run.stdout + run.stderr;
  assert.equal(run.code, 2, describeRun('run', run, cwd));
  assert.match(run.stderr, /shim: test phase killed/, describeRun('run', run, cwd));
  assert.ok(output.includes('Playwright ended with exit code 137 without results in the test phase.'), describeRun('run', run, cwd));
  assert.doesNotMatch(output, /All visual tests passed/, describeRun('run', run, cwd));

  // The baseline phase ran on the real node and passed the guard.
  assert.match(run.stdout, /Baseline created/, describeRun('run', run, cwd));
  assert.equal(listPngs(path.join(cwd, 'playwright-snapshots')).length, 3);
  // Its results.json was removed before the test phase, and no summary is written for an aborted run.
  assert.ok(!fs.existsSync(path.join(cwd, 'custom-report', 'results.json')), 'stale results.json removed');
  assert.ok(!fs.existsSync(path.join(cwd, 'custom-report', 'summary.json')), 'no summary for an aborted run');

  ws.passed();
});

test('S: the test phase stops once 30 % of the URLs failed and reports the rest as not tested', { timeout: TEST_TIMEOUT }, async (t) => {
  // Ten URLs that all differ on the test host; one worker, so the stop comes after exactly three failed URLs.
  const paths = Array.from({ length: 10 }, (_, i) => `/de/p${i + 1}`);
  const pages = Object.fromEntries(paths.map((p) => [p, 'page.html']));
  const reference = await startSite({ pages, sitemap: paths });
  const site = await startSite({ pages, sitemap: paths, overrides: Object.fromEntries(paths.map((p) => [p, 'page-changed.html'])) });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin, { workers: 1 });
  const ws = keepOnFailure(t, cwd);

  const run = await runCli(cwd);
  assert.equal(run.code, 1, describeRun('run', run, cwd));
  assert.equal(listPngs(path.join(cwd, 'playwright-snapshots')).length, 10, 'the baseline phase captures every URL');

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary.failed, 3, describeRun('run', run, cwd));
  assert.equal(summary.notRun, 7, describeRun('run', run, cwd));
  assert.equal(summary.passed, 0);
  assert.equal(summary.total, 10);
  assert.equal(summary.stoppedEarly?.budget, 3, JSON.stringify(summary.stoppedEarly));
  assert.equal(summary.stoppedEarly.notTested.length, 7, JSON.stringify(summary.stoppedEarly));

  const lines = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8').split('\n');
  const hint = 'Set "failFast": false in the config to test every URL.';
  assert.ok(lines.includes(`**Stopped early: 3 of 10 URLs failed; 7 not tested.** ${hint}`), lines.join('\n'));
  assert.ok(lines.includes('| 0 | 3 | 7 | 10 |'), lines.join('\n'));
  assert.ok(lines.includes('### Not tested (stopped early)'), lines.join('\n'));
  assert.match(run.stdout, /Stopped early: 3 of 10 URLs failed, 7 not tested\./, describeRun('run', run, cwd));

  // The browser loaded three URLs on the test host and no other.
  const loaded = new Set(site.requests.filter((r) => r.headers['sec-fetch-dest'] === 'document').map((r) => r.path));
  assert.equal(loaded.size, 3, `document requests on the test host: ${JSON.stringify([...loaded])}`);

  ws.passed();
});

test('U: a reference URL that answers 503 to the browser gets no baseline and is not compared', { timeout: TEST_TIMEOUT }, async (t) => {
  // Pre-flight gets the page, so only the browser's own check can catch the error page.
  const reference = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS, statuses: { '/de/about': 503 }, browserOnly: true });
  const site = await startSite({ pages: PAGES, sitemap: SITEMAP, redirects: REDIRECTS });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin);
  const ws = keepOnFailure(t, cwd);
  const unavailableUrl = `${reference.origin}/de/about`;

  const run = await runCli(cwd);
  assert.equal(run.code, 1, describeRun('run', run, cwd));
  assert.ok(reference.requests.some((r) => r.path === '/de/about' && r.headers['sec-fetch-dest'] === 'document'), 'the browser loaded the URL on the reference host');

  const pngs = listPngs(path.join(cwd, 'playwright-snapshots'));
  assert.equal(pngs.length, SITEMAP.length - 1, `the error page is no baseline: ${JSON.stringify(pngs)}`);
  assert.ok(pngs.every((p) => !p.includes('about')), `no golden for the unavailable URL: ${JSON.stringify(pngs)}`);

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.equal(summary.passed, 2, describeRun('run', run, cwd));
  assert.equal(summary.failed, 1, describeRun('run', run, cwd));
  const outcome = summary.outcomes.find((o) => o.url === unavailableUrl);
  assert.equal(outcome?.status, 'failed', JSON.stringify(summary.outcomes));
  assert.equal(outcome.noBaseline, 'reference unavailable: HTTP 503', JSON.stringify(outcome));
  assert.equal(outcome.noBaselineKind, 'unavailable', JSON.stringify(outcome));
  const lines = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8').split('\n');
  assert.ok(lines.includes('### Reference unavailable (not compared)'), lines.join('\n'));
  assert.ok(lines.includes(`- ${unavailableUrl} [desktop]: reference unavailable: HTTP 503`), lines.join('\n'));

  const testLoads = site.requests.filter((r) => r.path === '/de/about' && r.headers['sec-fetch-dest'] === 'document');
  assert.equal(testLoads.length, 0, `the test host never loads the URL without a baseline\n${describeRun('run', run, cwd)}`);
  assertNoMarker(cwd);

  ws.passed();
});

test('V: when the reference fails for 30 % of the URLs the run is invalid, nothing is compared and the CLI exits 2; a challenge on 30 % skips the baseline phase', { timeout: TEST_TIMEOUT }, async (t) => {
  // Ten URLs, three answer 503 on the reference; one worker, so the baseline phase stops at the third.
  const paths = Array.from({ length: 10 }, (_, i) => `/de/p${i + 1}`);
  const pages = Object.fromEntries(paths.map((p) => [p, 'page.html']));
  const reference = await startSite({ pages, sitemap: paths, statuses: { '/de/p2': 503, '/de/p5': 503, '/de/p8': 503 } });
  const site = await startSite({ pages, sitemap: paths });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin, { workers: 1 });
  const ws = keepOnFailure(t, cwd);

  const run = await runCli(cwd);
  assert.equal(run.code, 2, describeRun('run', run, cwd));
  const sentence = 'Run invalid: no baseline for 5 of 10 URLs (3 reference unavailable, 0 capture failed, 2 not captured). Nothing was compared.';
  assert.ok(run.stdout.includes(`❌ ${sentence}`), describeRun('run', run, cwd));

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.deepEqual(summary.invalid, {
    referenceFailed: 3,
    total: 10,
    reasons: { 'reference unavailable: HTTP 503': 3, 'baseline capture did not finish': 2 },
  }, describeRun('run', run, cwd));
  assert.deepEqual({ passed: summary.passed, failed: summary.failed, notRun: summary.notRun }, { passed: 0, failed: 3, notRun: 7 });
  const lines = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8').split('\n');
  assert.ok(lines.includes(`**${sentence}**`), lines.join('\n'));
  assert.ok(lines.includes('### Reference unavailable (not compared)'), lines.join('\n'));

  // The stop left p9 and p10 without a capture, and the test host was never loaded in the browser.
  assert.ok(!reference.requests.some((r) => ['/de/p9', '/de/p10'].includes(r.path) && r.headers['sec-fetch-dest'] === 'document'), 'the baseline phase stopped at the third failure');
  const testLoads = site.requests.filter((r) => r.headers['sec-fetch-dest'] === 'document').map((r) => r.path);
  assert.deepEqual(testLoads, [], `document requests on the test host\n${describeRun('run', run, cwd)}`);
  assertNoMarker(cwd);

  ws.passed();

  // When pre-flight already finds a challenge on 3 of 10 URLs, the baseline phase does not start.
  const blockedRef = await startSite({ pages, sitemap: paths, challenge: ['/de/p2', '/de/p5', '/de/p8'] });
  const blockedSite = await startSite({ pages, sitemap: paths });
  t.after(() => Promise.all([blockedRef.close(), blockedSite.close()]));
  const blockedCwd = makeWorkspace(blockedRef.origin, blockedSite.origin);
  const blockedWs = keepOnFailure(t, blockedCwd);

  const blocked = await runCli(blockedCwd);
  assert.equal(blocked.code, 2, describeRun('blocked run', blocked, blockedCwd));
  assert.ok(blocked.stdout.includes('Skipped: pre-flight found the reference unavailable for 3 of 10 tests.'), describeRun('blocked run', blocked, blockedCwd));
  const loads = [...blockedRef.requests, ...blockedSite.requests].filter((r) => r.headers['sec-fetch-dest'] === 'document');
  assert.deepEqual(loads, [], 'no page is loaded in the browser');
  // Playwright did not run, so there is no HTML report to name; the summary is written.
  assert.ok(!blocked.stdout.includes('Report:'), describeRun('blocked run', blocked, blockedCwd));
  assert.equal(readJson(path.join(blockedCwd, 'playwright-report', 'summary.json')).invalid?.referenceFailed, 3);
  assertNoMarker(blockedCwd);
  blockedWs.passed();
});

test('W: a page taller than maxCaptureHeight is compared down to the cap only', { timeout: TEST_TIMEOUT }, async (t) => {
  // Two pages of 12,000 px that differ on the test host: /de/upper at 1,000 px, /de/lower at 5,000 px.
  const pages = { '/de/upper': 'tall.html', '/de/lower': 'tall.html' };
  const sitemap = Object.keys(pages);
  const reference = await startSite({ pages, sitemap, vars: { variant: 'same' } });
  const site = await startSite({ pages, sitemap, vars: { variant: 'changed' } });
  t.after(() => Promise.all([reference.close(), site.close()]));
  const cwd = makeWorkspace(reference.origin, site.origin, { maxCaptureHeight: 3000 });
  const ws = keepOnFailure(t, cwd);

  const run = await runCli(cwd);
  assert.equal(run.code, 1, describeRun('run', run, cwd));

  const pngs = listPngs(path.join(cwd, 'playwright-snapshots'));
  assert.equal(pngs.length, 2, JSON.stringify(pngs));
  for (const png of pngs) {
    assert.deepEqual(pngSize(path.join(cwd, 'playwright-snapshots', png)), { width: 1920, height: 3000 }, png);
  }

  // Settling stops at the cap plus one viewport, so the lazy image far below it is never loaded.
  const belowCap = [...reference.requests, ...site.requests].filter((r) => r.path === '/image.png?below-cap');
  assert.deepEqual(belowCap, [], 'no request for the image below the cap');

  const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  const status = Object.fromEntries(summary.outcomes.map((o) => [new URL(o.url).pathname, o.status]));
  assert.deepEqual(status, { '/de/upper': 'failed', '/de/lower': 'passed' }, describeRun('run', run, cwd));

  // Both pages are reported as capped, with the height of the page on the test host.
  for (const o of summary.outcomes) {
    assert.deepEqual(o.capture, { pageHeight: 12000, capturedHeight: 3000 }, JSON.stringify(o));
  }
  const lines = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8').split('\n');
  const section = lines.indexOf('### Capped captures (bottom not compared)');
  assert.ok(section > 0, lines.join('\n'));
  assert.deepEqual(lines.slice(section + 2, section + 4).sort(), sitemap.map((p) => `- ${reference.origin}${p} [desktop]: page 12,000 px on the test host; compared the first 3,000 px`).sort(), lines.join('\n'));

  ws.passed();
});

test('X: broken resources and JS errors of the test host only are reported without changing the result, also from a cached baseline', { timeout: TEST_TIMEOUT }, async (t) => {
  // /de/gone answers 404 on both hosts; the reference redirects /de/moved to another host name, [::1].
  const pages = { '/de/assets': 'assets.html', '/de/many': 'many.html', '/de/moved': 'gone.html' };
  const sitemap = [...Object.keys(pages), '/de/gone'];
  const thirdParty = await startSite({ pages: {}, sitemap: [] });
  const third = `http://[::1]:${thirdParty.port}`;
  // The stylesheet and the first script exist on the reference only.
  const referencePages = { ...pages, '/assets/site.css': 'empty.js', '/assets/site.js': 'empty.js', '/de/moved-here': 'gone.html' };
  const redirects = {};
  const reference = await startSite({ pages: referencePages, sitemap, redirects, vars: { variant: 'same', third } });
  redirects['/de/moved'] = `http://[::1]:${reference.port}/de/moved-here`;
  const site = await startSite({ pages, sitemap, vars: { variant: 'changed', third } });
  t.after(() => Promise.all([reference.close(), site.close(), thirdParty.close()]));
  // The test host under another name than the reference, so the two origins in a JS error differ.
  const cwd = makeWorkspace(reference.origin, `http://127.0.0.1:${site.port}`);
  const ws = keepOnFailure(t, cwd);
  const url = (p) => `${reference.origin}${p}`;

  const expectAssets = {
    resources: { 'script 404': 1, 'stylesheet 404': 1 },
    examples: ['script 404 /assets/site.js', 'stylesheet 404 /assets/site.css'],
    jsErrors: ['TypeError: test only # | `boom`'],
  };
  const sentence = '102 distinct broken resources (100 fetch 404, 1 script 404, 1 stylesheet 404) and 21 distinct JS errors on 2 of 4 URLs did not occur on the reference host.';
  const check = (label, run) => {
    assert.equal(run.code, 0, describeRun(label, run, cwd));
    const summary = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
    assert.equal(summary.passed, 4, describeRun(label, run, cwd));
    assert.ok(summary.outcomes.every((o) => o.status === 'passed'), JSON.stringify(summary.outcomes));
    const only = Object.fromEntries(summary.outcomes.map((o) => [new URL(o.url).pathname, o.testOnly]));
    // The error with the origin occurs on both hosts, the third-party image is not recorded.
    assert.deepEqual(only['/de/assets'], expectAssets, `${label}: ${JSON.stringify(only['/de/assets'])}`);
    // The script missing on both hosts is matched also where the reference page ended on another host.
    assert.deepEqual([only['/de/gone'], only['/de/moved']], [undefined, undefined], `${label}: ${JSON.stringify(only)}`);
    // A page with more than a capture keeps: 100 resources, 20 errors of at most 200 characters, marked as cut.
    const many = only['/de/many'];
    assert.deepEqual(many.resources, { 'fetch 404': 100 }, `${label}: ${JSON.stringify(many)}`);
    assert.equal(many.examples.length, 5);
    assert.equal(many.truncated, true);
    assert.equal(many.jsErrors.length, 20);
    assert.ok(many.jsErrors.every((m) => m.length === 200 && m.startsWith('many ')), JSON.stringify(many.jsErrors));
    assert.deepEqual(summary.testOnly, { urls: 2, checkedUrls: 4, resources: { 'fetch 404': 100, 'script 404': 1, 'stylesheet 404': 1 }, jsErrors: 21, referenceCut: 0, noReference: 0 });
    const md = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
    assert.ok(md.includes(sentence), md);
    assert.ok(md.includes(`| ${url('/de/assets')} [desktop] | 1 script 404, 1 stylesheet 404: \`/assets/site.js\`, \`/assets/site.css\` | \`\` TypeError: test only # \\| \`boom\` \`\` |`), md);
    assert.ok(md.includes(`| ${url('/de/many')} [desktop] (list cut) | 100 fetch 404: `), md);
    assert.ok(!md.includes('### Visual differences'), md);
    assert.ok(run.stdout.includes(`ℹ️  Only on the test host (report only): ${sentence}`), describeRun(label, run, cwd));
    return summary;
  };

  const first = await runCli(cwd);
  check('first run', first);
  assert.ok(thirdParty.requests.some((r) => r.path === '/third.png'), 'the test host loaded the third-party image');
  const plan = readJson(path.join(cwd, 'playwright-snapshots', 'plan.json'));
  const referenceCapture = (p) => plan.entries.find((e) => e.url === url(p)).referenceCapture;
  const goneScript = { desktop: { broken: ['script 404 /assets/gone.js'], brokenTotal: 1, jsErrors: [], jsErrorsTotal: 0 } };
  assert.deepEqual(referenceCapture('/de/assets'), { desktop: { ...goneScript.desktop, jsErrors: ['origin <host>/x.js'], jsErrorsTotal: 1 } });
  assert.deepEqual(referenceCapture('/de/moved'), goneScript);
  // The 404 of the page itself is not a broken resource.
  assert.deepEqual(referenceCapture('/de/gone'), { desktop: { broken: [], brokenTotal: 0, jsErrors: [], jsErrorsTotal: 0 } });

  // The cached run reports the same from the record in plan.json, without a request to the reference.
  const before = reference.requests.length;
  const second = await runCli(cwd);
  assert.match(second.stdout, /Using existing baseline snapshots/, describeRun('second run', second, cwd));
  assert.deepEqual(reference.requests.slice(before).map((r) => r.path), [], 'the cached run does not contact the reference');
  check('second run', second);

  // A baseline kept from a version without the record: nothing is reported as test only, the tests are counted as not checked.
  for (const entry of plan.entries) delete entry.referenceCapture;
  fs.writeFileSync(path.join(cwd, 'playwright-snapshots', 'plan.json'), JSON.stringify(plan, null, 2));
  const thirdRun = await runCli(cwd);
  assert.equal(thirdRun.code, 0, describeRun('third run', thirdRun, cwd));
  const summary3 = readJson(path.join(cwd, 'playwright-report', 'summary.json'));
  assert.deepEqual(summary3.outcomes.map((o) => o.testOnly), [undefined, undefined, undefined, undefined]);
  assert.deepEqual(summary3.testOnly, { urls: 0, checkedUrls: 0, resources: {}, jsErrors: 0, referenceCut: 0, noReference: 4 });
  const md3 = fs.readFileSync(path.join(cwd, 'playwright-report', 'summary.md'), 'utf-8');
  assert.ok(md3.includes('4 tests not checked: their baseline has no record'), md3);

  ws.passed();
});

// --- helpers -------------------------------------------------------------------------

function makeWorkspace(referenceUrl, testUrl, config = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'playwright-vrt-e2e-'));
  fs.writeFileSync(
    path.join(cwd, 'playwright-vrt.config.json'),
    JSON.stringify({ referenceUrl, testUrl, maxUrls: 10, ...config }, null, 2),
    'utf-8',
  );
  return cwd;
}

/** Remove the temp workspace after the test unless it failed (kept for diagnosis; the path is in every message). */
function keepOnFailure(t, cwd) {
  let passed = false;
  t.after(() => {
    if (passed) fs.rmSync(cwd, { recursive: true, force: true });
  });
  return { passed: () => { passed = true; } };
}

/**
 * @param {string} cwd
 * @param {{ env?: Record<string, string>, args?: string[] }} [options] extra environment variables and CLI arguments
 */
function runCli(cwd, options = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, ...options.env };
    // Do not leak the node:test context into the CLI's child processes. CI is passed through unchanged.
    delete env.NODE_TEST_CONTEXT;

    const proc = spawn(process.execPath, [CLI, 'run', '--config', 'playwright-vrt.config.json', '--skip-install', ...(options.args || [])], {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });

    const timer = setTimeout(() => {
      proc.kill('SIGKILL');
      reject(new Error(`CLI did not finish within ${CLI_TIMEOUT} ms\n${formatOutput(stdout, stderr)}`));
    }, CLI_TIMEOUT);

    proc.on('error', (error) => { clearTimeout(timer); reject(error); });
    proc.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

function describeRun(label, run, cwd) {
  return `${label}: exit ${run.code}${run.signal ? ` (signal ${run.signal})` : ''}, workspace ${cwd}\n${formatOutput(run.stdout, run.stderr)}`;
}

function formatOutput(stdout, stderr) {
  const cap = (s) => (s.length > 20_000 ? `…(${s.length - 20_000} chars trimmed)\n${s.slice(-20_000)}` : s);
  return `--- stdout ---\n${cap(stdout)}\n--- stderr ---\n${cap(stderr)}\n--------------`;
}

function readJson(file) {
  assert.ok(fs.existsSync(file), `${file} exists`);
  return JSON.parse(fs.readFileSync(file, 'utf-8'));
}

/** Relative paths of every .png under dir (recursively). */
function listPngs(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.png')) out.push(path.relative(dir, full));
    }
  };
  walk(dir);
  return out;
}

/** Number of attempts of the test of a URL in a Playwright JSON report. */
function testAttempts(report, url) {
  let attempts;
  const walk = (suite) => {
    for (const child of suite.suites || []) walk(child);
    for (const spec of suite.specs || []) if (spec.title === `VRT: ${url}`) attempts = spec.tests[0].results.length;
  };
  walk(report);
  assert.ok(attempts !== undefined, `results.json has a test for ${url}`);
  return attempts;
}

/** Durations (ms) of every test attempt in a Playwright JSON report. */
function testDurations(report) {
  const durations = [];
  const walk = (suite) => {
    for (const child of suite.suites || []) walk(child);
    for (const spec of suite.specs || []) for (const t of spec.tests) for (const r of t.results) durations.push(r.duration);
  };
  walk(report);
  return durations;
}

/** Width and height of a PNG, from its IHDR chunk. */
function pngSize(file) {
  const header = fs.readFileSync(file).subarray(0, 24);
  return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) };
}

function assertNoMarker(cwd) {
  assert.ok(!fs.existsSync(path.join(cwd, 'playwright-snapshots', MARKER)), 'a baseline with a missing URL is not marked complete');
}

function assertHeaderOnEveryRequest(requests, label) {
  assert.ok(requests.length > 0, `${label} received requests`);
  const missing = requests.filter((r) => r.headers[HEADER] !== HEADER_VALUE).map((r) => `${r.method} ${r.path} (${HEADER}: ${JSON.stringify(r.headers[HEADER])})`);
  assert.deepEqual(missing, [], `${label}: every request carries "${HEADER}: ${HEADER_VALUE}"; ${missing.length} of ${requests.length} did not`);
}

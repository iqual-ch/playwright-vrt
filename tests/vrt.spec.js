import { test, expect } from '@playwright/test';
import { readFileSync, existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { hostPatternToRegExp, hostPatternToUrlPatterns } from './host-pattern.js';
import { REFERENCE_UNAVAILABLE, unavailableReason, DEFAULT_MAX_CAPTURE_HEIGHT, effectiveCap, clipHeight, captureTimeout, CAPTURE_ATTACHMENT, createRecorder, pageErrorText } from './capture.js';

// ESM equivalent of __dirname
const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Run state lives in playwright-snapshots/ next to the baseline
const snapshotDir = join(process.cwd(), 'playwright-snapshots');
const planPath = join(snapshotDir, 'plan.json');
const urlsPath = join(snapshotDir, 'urls.json');

// CSS file is in the same directory as this test file
const stylePath = join(__dirname, 'vrt.css');

// Config passed in by the CLI, already merged with defaults
const vrtConfig = process.env.VRT_CONFIG
  ? JSON.parse(process.env.VRT_CONFIG)
  : {};

// 'baseline' (reference host) or 'test' (test host)
const phase = process.env.VRT_PHASE || 'test';


// The plan is written by the CLI: one entry per URL with the path to navigate to.
function loadPlan() {
  if (existsSync(planPath)) {
    return JSON.parse(readFileSync(planPath, 'utf-8')).entries;
  }
  if (!existsSync(urlsPath)) {
    throw new Error(`URLs file not found at ${urlsPath}. Did you run URL collection?`);
  }
  return JSON.parse(readFileSync(urlsPath, 'utf-8')).map((url) => {
    const u = new URL(url);
    return { url, path: u.pathname + u.search };
  });
}

const entries = loadPlan();

const threshold = vrtConfig.threshold || { maxDiffPixels: 500 };
const settle = { scroll: true, waitForImages: true, ...(vrtConfig.settle || {}) };
const maskSelectors = vrtConfig.mask || [];
const hideSelectors = vrtConfig.hide || [];
const blockHostPatterns = vrtConfig.blockHosts || [];
const blockHosts = blockHostPatterns.map(hostPatternToRegExp);
const maxCaptureHeight = vrtConfig.maxCaptureHeight || DEFAULT_MAX_CAPTURE_HEIGHT;

// Headers go to the hosts under test only; on third-party hosts they would fail the CORS preflight.
const scopedHeaders = Object.entries(vrtConfig.extraHTTPHeaders || {});
const scopedHeaderNames = new Set(scopedHeaders.map(([name]) => name.toLowerCase()));
const ownHosts = new Set(
  [vrtConfig.referenceUrl, vrtConfig.testUrl, process.env.BASE_URL]
    .filter(Boolean)
    .map((u) => new URL(u).hostname),
);

const GOTO_TIMEOUT = 45_000;
const NETWORK_IDLE_TIMEOUT = 10_000;
const IMAGES_TIMEOUT = 10_000;
const SCROLL_STEP_DELAY = 150;
const MAX_SCROLL_STEPS = 80;
const WARMUP_CAPTURE_TIMEOUT = 10_000;
// Test timeout when the capture gets 60 s; the 120 s of playwright.config.js are for a 30 s capture.
const TALL_TEST_TIMEOUT = 150_000;

// Add the headers and abort blocked hosts via CDP; page.route() would disable the HTTP cache.
test.beforeEach(async ({ page }) => {
  const patterns = [...ownHosts, ...blockHostPatterns].flatMap(hostPatternToUrlPatterns);
  if (patterns.length === 0) return;
  const cdp = await page.context().newCDPSession(page);
  cdp.on('Fetch.requestPaused', ({ requestId, request }) => {
    // A request that cannot be continued fails instead of staying paused.
    const fail = (errorReason) => cdp.send('Fetch.failRequest', { requestId, errorReason }).catch(() => undefined);
    let hostname;
    try {
      hostname = new URL(request.url).hostname;
    } catch {
      hostname = undefined;
    }
    if (hostname !== undefined && blockHosts.some((re) => re.test(hostname))) {
      return fail('BlockedByClient');
    }
    if (!ownHosts.has(hostname) || scopedHeaders.length === 0) {
      return cdp.send('Fetch.continueRequest', { requestId }).catch(() => fail('Failed'));
    }
    const headers = Object.entries(request.headers)
      .filter(([name]) => !scopedHeaderNames.has(name.toLowerCase()))
      .concat(scopedHeaders)
      .map(([name, value]) => ({ name, value: String(value) }));
    return cdp.send('Fetch.continueRequest', { requestId, headers }).catch(() => fail('Failed'));
  });
  await cdp.send('Fetch.enable', { patterns: patterns.map((urlPattern) => ({ urlPattern, requestStage: 'Request' })) });
});

// What the attempt captured, attached as "vrt-capture" for the summary. The hook also runs after a timeout.
let capture;
let recorder;
let captureHosts;
test.beforeEach(() => {
  capture = undefined;
  recorder = undefined;
});
test.afterEach(async ({}, testInfo) => {
  if (!capture) return;
  // The record is a report only: whatever goes wrong here must not fail the capture.
  try {
    recorder.stop();
    Object.assign(capture, recorder.result(captureHosts));
  } catch {
    // Attach the capture without the record.
  }
  await testInfo.attach(CAPTURE_ATTACHMENT, { body: JSON.stringify(capture), contentType: 'application/json' });
});

// Broken resources of the own hosts and JS errors, recorded on both hosts for the "test only" report.
function recordPage(page) {
  recorder = createRecorder();
  captureHosts = new Set(ownHosts);
  page.on('response', (response) => {
    try {
      const request = response.request();
      // The status of the page itself is checked by pre-flight and, on the reference, before the capture.
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) return;
      recorder.response({ url: response.url(), type: request.resourceType(), status: response.status() });
    } catch {
      // A request without a frame (service worker) or an odd URL: not recorded.
    }
  });
  page.on('pageerror', (error) => {
    try {
      recorder.pageError(pageErrorText(error));
    } catch {
      // Not recorded.
    }
  });
}

// The host the page ended on after redirects is an own host too.
function addPageHost(page) {
  try {
    captureHosts.add(new URL(page.url()).hostname);
  } catch {
    // about:blank after a failed navigation.
  }
}

// Create a test for each URL
for (const entry of entries) {
  test(`VRT: ${entry.url}`, async ({ page }, testInfo) => {
    // Without a baseline there is nothing to compare, and a reference that pre-flight found blocked is not
    // captured; the runner sets the reason in plan.json before either phase, and the summary reports it.
    const reason = entry.baselineFailed?.[testInfo.project.name];
    test.skip(!!reason, `no baseline: ${reason}`);
    capture = {};
    recordPage(page);

    // Wait for `load`, then give the network a bounded chance to settle; `networkidle` alone can hang on polling widgets.
    if (phase === 'baseline') await gotoReference(page, entry.path);
    else await page.goto(entry.path, { waitUntil: 'load', timeout: GOTO_TIMEOUT });
    addPageHost(page);
    await page.waitForLoadState('networkidle', { timeout: NETWORK_IDLE_TIMEOUT }).catch(() => undefined);

    if (hideSelectors.length > 0) {
      await page.addStyleTag({ content: `${hideSelectors.join(', ')} { display: none !important; }` });
    }

    const viewport = testInfo.project.use.viewport || { width: 1920, height: 1080 };
    // A page taller than the cap is settled only as far as the capture reaches; below that, nothing changes.
    const cap = effectiveCap(maxCaptureHeight, viewport.width);
    const bottom = (await scrollHeight(page, 0)) > cap ? cap + viewport.height : undefined;
    await settlePage(page, viewport.height, bottom);
    await prepareCapture(page, viewport.width, bottom);

    // Clip the full-page capture to the viewport width so an overflowing element cannot widen the image,
    // and to the cap, below which the page is not compared.
    const pageHeight = await scrollHeight(page, viewport.height);
    const clip = { x: 0, y: 0, width: viewport.width, height: clipHeight(viewport.height, pageHeight, cap) };
    Object.assign(capture, { pageHeight, capturedHeight: clip.height });

    const screenshotOptions = {
      fullPage: true,
      animations: 'disabled',
      stylePath,
      timeout: captureTimeout(clip.height),
      mask: maskSelectors.map((selector) => page.locator(selector)),
      maskColor: '#FF00FF',
    };
    if (threshold.maxDiffPixels !== undefined) screenshotOptions.maxDiffPixels = threshold.maxDiffPixels;
    if (threshold.maxDiffPixelRatio !== undefined) screenshotOptions.maxDiffPixelRatio = threshold.maxDiffPixelRatio;
    if (threshold.threshold !== undefined) screenshotOptions.threshold = threshold.threshold;
    if (screenshotOptions.timeout > 30_000) test.setTimeout(TALL_TEST_TIMEOUT);

    try {
      await expect(page).toHaveScreenshot({ ...screenshotOptions, clip });
    } catch (error) {
      // The page shrank after measuring; capture without the clip instead, or with a new one while the cap applies.
      if (!/clip/i.test(String(error && error.message))) throw error;
      if (pageHeight <= cap) {
        await expect(page).toHaveScreenshot(screenshotOptions);
      } else {
        const shrunk = await scrollHeight(page, viewport.height);
        const height = clipHeight(viewport.height, shrunk, cap);
        Object.assign(capture, { pageHeight: shrunk, capturedHeight: height });
        await expect(page).toHaveScreenshot({ ...screenshotOptions, clip: { ...clip, height } });
      }
    }
  });
}

function scrollHeight(page, fallback) {
  return page.evaluate(() => document.documentElement.scrollHeight).catch(() => fallback);
}

// An error page or a failed navigation of the reference must not become the baseline.
async function gotoReference(page, path) {
  let response;
  try {
    response = await page.goto(path, { waitUntil: 'load', timeout: GOTO_TIMEOUT });
  } catch (error) {
    // The whole message keeps Playwright's call log in the report; the summary takes its first line.
    throw new Error(REFERENCE_UNAVAILABLE + String(error && error.message).trim());
  }
  const reason = response ? unavailableReason(response.status(), response.headers()) : undefined;
  if (reason) throw new Error(REFERENCE_UNAVAILABLE + reason);
}

// Start lazy images and scroll through the page so scroll-triggered reveals fire, then wait for images and fonts.
// With a bottom set, only the part of the page above it.
async function settlePage(page, viewportHeight, bottom) {
  await page.evaluate(captureImages, { action: 'eager', bottom }).catch(() => undefined);
  if (settle.scroll) {
    const pageHeight = await scrollHeight(page, 0);
    const totalHeight = bottom === undefined ? pageHeight : Math.min(pageHeight, bottom);
    const step = Math.max(200, Math.floor(viewportHeight * 0.8));
    for (let y = step, i = 0; y < totalHeight && i < MAX_SCROLL_STEPS; y += step, i++) {
      await page.evaluate((top) => window.scrollTo({ top, left: 0, behavior: 'instant' }), y).catch(() => undefined);
      await page.waitForTimeout(SCROLL_STEP_DELAY);
    }
    await page.evaluate(() => window.scrollTo({ top: 0, left: 0, behavior: 'instant' })).catch(() => undefined);
  }

  await waitForMedia(page, bottom);
}

// Wait for images (when enabled) and fonts, then let the layout settle.
async function waitForMedia(page, bottom) {
  if (settle.waitForImages) {
    await Promise.race([
      page.evaluate(captureImages, { action: 'wait', bottom }).catch(() => undefined),
      page.waitForTimeout(IMAGES_TIMEOUT),
    ]);
  }

  // Wait for fonts to load
  await page.evaluate(() => document.fonts.ready).catch(() => undefined);

  // Let the layout settle after the scroll
  await nextFrames(page);
  await page.waitForTimeout(500);
}

// A full-page capture resizes the viewport (resize handlers, lazy images); a throwaway one settles that first.
// On a page taller than the cap, one row at the bottom fires the same resize at a fraction of the cost.
async function prepareCapture(page, viewportWidth, bottom) {
  const warmup = { fullPage: true, animations: 'disabled', stylePath, timeout: WARMUP_CAPTURE_TIMEOUT };
  if (bottom !== undefined) {
    const height = await scrollHeight(page, 1);
    warmup.clip = { x: 0, y: Math.max(0, height - 1), width: viewportWidth, height: 1 };
  }
  await page.screenshot(warmup).catch(() => undefined);
  const pending = await page.evaluate(captureImages, { action: 'pending', bottom }).catch(() => 1);
  if (pending > 0) await waitForMedia(page, bottom);
  else await nextFrames(page);
}

function nextFrames(page) {
  return page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))).catch(() => undefined);
}

/**
 * Runs in the browser, on the <img> that can appear in the capture: rendered, within the page width (lazy
 * images in hidden tabs or off-screen slides never load) and starting above `bottom` when it is set.
 * 'eager' starts the lazy ones, 'pending' counts the unfinished ones, 'wait' resolves once those have loaded
 * or failed.
 */
function captureImages({ action, bottom }) {
  const width = document.documentElement.clientWidth;
  const images = Array.from(document.images).filter((img) => {
    const r = img.getBoundingClientRect();
    return img.checkVisibility() && r.right >= 0 && r.left < width && (bottom == null || r.top + window.scrollY < bottom);
  });
  if (action === 'eager') {
    for (const img of images) if (img.loading === 'lazy') img.loading = 'eager';
    return images.length;
  }
  const pending = images.filter((img) => !img.complete);
  if (action === 'pending') return pending.length;
  return Promise.all(pending.map((img) => new Promise((resolve) => {
    img.addEventListener('load', resolve, { once: true });
    img.addEventListener('error', resolve, { once: true });
  })));
}

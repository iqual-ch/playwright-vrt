// Pure helpers of the capture in vrt.spec.js, kept apart so that unit tests can import them.

/** Prefix of a baseline failure that the reference host caused; the runner sorts these into their own section. */
export const REFERENCE_UNAVAILABLE = 'reference unavailable: ';

/**
 * Why the reference's answer to the page navigation cannot serve as a
 * baseline, or undefined when it can. A 403 without a challenge header can be
 * the site's own page, and a 404 or 410 is compared with the test host's.
 * @param {number} status
 * @param {Record<string, string>} headers response headers, names in lower case
 * @returns {string | undefined}
 */
export function unavailableReason(status, headers = {}) {
  if (headers['cf-mitigated'] === 'challenge') return `Cloudflare challenge (HTTP ${status})`;
  if (status === 401) return 'HTTP 401 (authentication required; see extraHTTPHeaders)';
  if (status === 429) return 'HTTP 429';
  if (status >= 500 && status <= 599) return `HTTP ${status}`;
  return undefined;
}

/** Name of the JSON attachment with what an attempt captured: { pageHeight, capturedHeight }. */
export const CAPTURE_ATTACHMENT = 'vrt-capture';

/** maxCaptureHeight when the config has none, as in src/config.ts. */
export const DEFAULT_MAX_CAPTURE_HEIGHT = 16000;

/**
 * Pixels per capture up to which Chromium renders the whole image. Beyond about 1.25e8 most of it stays
 * white without an error (Playwright 1.64.1, measured on one machine), so the margin is small.
 */
const MAX_CAPTURE_AREA = 120_000_000;

/**
 * Height at which a full-page capture ends in a viewport of this width: the
 * configured cap, lower for a viewport so wide that the capture would reach
 * Chromium's area limit.
 * @param {number} cap
 * @param {number} width
 */
export function effectiveCap(cap, width) {
  return Math.min(cap, Math.floor(MAX_CAPTURE_AREA / width));
}

/**
 * Height of the clip of a full-page capture: the page, at least the
 * viewport, at most the cap.
 * @param {number} viewportHeight
 * @param {number} pageHeight
 * @param {number} cap
 */
export function clipHeight(viewportHeight, pageHeight, cap) {
  return Math.min(Math.max(viewportHeight, pageHeight), cap);
}

/** Clip height above which a capture gets more time. */
const TALL_CAPTURE = 10_000;

/**
 * Timeout of toHaveScreenshot for a clip of this height: on the diff path
 * the stability loop captures a tall page twice and compares it three times.
 * @param {number} height
 */
export function captureTimeout(height) {
  return height > TALL_CAPTURE ? 60_000 : 30_000;
}

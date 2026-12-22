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

/**
 * Name of the JSON attachment with what an attempt captured: { pageHeight, capturedHeight } and the
 * record of createRecorder(): { broken, brokenTotal, jsErrors, jsErrorsTotal }.
 */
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

/** Distinct broken resources and JS errors kept per capture, and the length to which a path or message is cut. */
export const MAX_BROKEN = 100;
export const MAX_JS_ERRORS = 20;
export const MAX_TEXT = 200;

/**
 * Records the broken resources (status 400 or above) and the uncaught JS
 * errors of one capture, each once. result() keeps the resources on the
 * given hosts and writes these hosts in the errors as "<host>" (errorText),
 * sorted so that a cut list is the same on every run, with the number of
 * distinct entries before the cut. After stop() nothing more is recorded.
 */
export function createRecorder() {
  const broken = new Map();
  const errors = new Set();
  let open = true;
  return {
    /** @param {{ url: string, type: string, status: number }} response */
    response({ url, type, status }) {
      if (!open || status < 400) return;
      const { hostname, pathname } = new URL(url);
      broken.set(`${hostname} ${resourceKey(type, status, pathname)}`, hostname);
    },
    /** @param {string} message */
    pageError(message) {
      if (open) errors.add(errorLine(message));
    },
    stop() {
      open = false;
    },
    /** @param {Set<string>} hosts */
    result(hosts) {
      const keys = distinctSorted([...broken].filter(([, host]) => hosts.has(host)).map(([key]) => key.slice(key.indexOf(' ') + 1)));
      const messages = distinctSorted([...errors].map((line) => withoutHosts(line, hosts).slice(0, MAX_TEXT)));
      return {
        broken: keys.slice(0, MAX_BROKEN),
        brokenTotal: keys.length,
        jsErrors: messages.slice(0, MAX_JS_ERRORS),
        jsErrorsTotal: messages.length,
      };
    },
  };
}

/** "<resourceType> <status> <pathname>", the path cut to MAX_TEXT characters. */
export function resourceKey(type, status, pathname) {
  return `${type} ${status} ${pathname.slice(0, MAX_TEXT)}`;
}

/**
 * First line of a JS error as the report compares it: digits as "#" so that
 * ids, line numbers and ports do not make it new, the given hosts as "<host>"
 * because the reference and the test host always differ, cut to MAX_TEXT.
 * @param {string} message
 * @param {Set<string>} hosts
 */
export function errorText(message, hosts = new Set()) {
  return withoutHosts(errorLine(message), hosts).slice(0, MAX_TEXT);
}

/** Length of the first line kept until result() knows the hosts. */
const MAX_LINE = 1000;

/** First non-empty line, other control characters as spaces (a lone "\r" would end a markdown table row), digits as "#". */
function errorLine(message) {
  const line = String(message).split(/\r\n|\r|\n/).map((l) => l.replace(/[\u0000-\u001f\u007f]/g, ' ').trim()).find(Boolean) || '(no message)';
  return line.replace(/\d+/g, '#').slice(0, MAX_LINE);
}

/**
 * The hosts in a line whose digits are already "#": "http://localhost:#/a.js"
 * and "http://#.#.#.#:#/a.js" both become "<host>/a.js". A bare name is
 * replaced only when it has a letter, so that "#.#.#.#" in a version stays.
 */
function withoutHosts(line, hosts) {
  const names = [...hosts].map((h) => h.replace(/\d+/g, '#')).sort((a, b) => b.length - a.length);
  if (names.length === 0) return line;
  const pattern = (list) => list.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const withOrigin = line.replace(new RegExp(`https?://(?:${pattern(names)})(?::#)?`, 'gi'), '<host>');
  const bare = names.filter((n) => /[a-z]/i.test(n));
  if (bare.length === 0) return withOrigin;
  return withOrigin.replace(new RegExp(`(?<![\\w.-])(?:${pattern(bare)})(?![\\w-]|\\.[\\w-])`, 'gi'), '<host>');
}

/** Message of an uncaught page error, with its type unless that is plain "Error": "TypeError: x is not a function". */
export function pageErrorText(error) {
  if (!(error instanceof Error)) return String(error);
  return error.name && error.name !== 'Error' ? `${error.name}: ${error.message}` : error.message;
}

function distinctSorted(values) {
  return [...new Set(values)].sort();
}

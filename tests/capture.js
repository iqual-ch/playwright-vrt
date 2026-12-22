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

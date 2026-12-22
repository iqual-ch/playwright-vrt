import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unavailableReason, effectiveCap, clipHeight, captureTimeout } from '../../tests/capture.js';

test('unavailableReason: a challenge, 401, 429 and 5xx make the reference unavailable', () => {
  assert.equal(unavailableReason(403, { 'cf-mitigated': 'challenge' }), 'Cloudflare challenge (HTTP 403)');
  assert.equal(unavailableReason(200, { 'cf-mitigated': 'challenge' }), 'Cloudflare challenge (HTTP 200)');
  assert.equal(unavailableReason(401), 'HTTP 401 (authentication required; see extraHTTPHeaders)');
  assert.equal(unavailableReason(429), 'HTTP 429');
  assert.equal(unavailableReason(500), 'HTTP 500');
  assert.equal(unavailableReason(503, {}), 'HTTP 503');
  assert.equal(unavailableReason(599), 'HTTP 599');
});

test('unavailableReason: a page, a plain 403, a 404 and a 410 are still compared', () => {
  for (const status of [200, 204, 304, 400, 403, 404, 410, 600]) {
    assert.equal(unavailableReason(status, { 'content-type': 'text/html' }), undefined, `HTTP ${status}`);
  }
});

test('effectiveCap: the configured cap, lower only where the capture would pass 120 million pixels', () => {
  assert.equal(effectiveCap(16000, 1920), 16000);
  assert.equal(effectiveCap(60000, 1920), 60000);
  assert.equal(effectiveCap(60000, 375), 60000);
  assert.equal(effectiveCap(60000, 2560), 46875);
  assert.equal(effectiveCap(16000, 7500), 16000);
  assert.equal(effectiveCap(16000, 10000), 12000);
  assert.equal(effectiveCap(16000, 7501), 15997);
});

test('clipHeight: the page height, at least the viewport, at most the cap', () => {
  assert.equal(clipHeight(1080, 500, 16000), 1080);
  assert.equal(clipHeight(1080, 1080, 16000), 1080);
  assert.equal(clipHeight(1080, 9900, 16000), 9900);
  assert.equal(clipHeight(1080, 16000, 16000), 16000);
  assert.equal(clipHeight(1080, 16001, 16000), 16000);
  assert.equal(clipHeight(1080, 60000, 3000), 3000);
  // A cap below the viewport height wins.
  assert.equal(clipHeight(1080, 5000, 1000), 1000);
});

test('captureTimeout: 30 s up to a clip of 10,000 px, 60 s above', () => {
  assert.equal(captureTimeout(1080), 30_000);
  assert.equal(captureTimeout(9900), 30_000);
  assert.equal(captureTimeout(10_000), 30_000);
  assert.equal(captureTimeout(10_001), 60_000);
  assert.equal(captureTimeout(16_000), 60_000);
  assert.equal(captureTimeout(60_000), 60_000);
});

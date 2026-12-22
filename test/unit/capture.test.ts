import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unavailableReason } from '../../tests/capture.js';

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

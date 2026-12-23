import { test } from 'node:test';
import assert from 'node:assert/strict';
import { unavailableReason, effectiveCap, clipHeight, captureTimeout, createRecorder, errorText, pageErrorText, resourceKey } from '../../tests/capture.js';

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

const OWN = new Set(['www.example.com', 'test.example']);

test('createRecorder: broken resources of the own hosts, each once, by type, status and path', () => {
  const recorder = createRecorder();
  recorder.response({ url: 'https://www.example.com/a.png?itok=1', type: 'image', status: 404 });
  recorder.response({ url: 'https://www.example.com/a.png?itok=2', type: 'image', status: 404 });
  recorder.response({ url: 'https://test.example/a.png', type: 'image', status: 404 });
  recorder.response({ url: 'https://test.example/app.js', type: 'script', status: 500 });
  recorder.response({ url: 'https://test.example/ok.css', type: 'stylesheet', status: 200 });
  recorder.response({ url: 'https://test.example/moved', type: 'fetch', status: 301 });
  recorder.response({ url: 'https://cdn.example/b.png', type: 'image', status: 404 });
  assert.deepEqual(recorder.result(OWN), {
    broken: ['image 404 /a.png', 'script 500 /app.js'],
    brokenTotal: 2,
    jsErrors: [],
    jsErrorsTotal: 0,
  });
});

test('createRecorder: JS errors each once by their first line, digits as "#"', () => {
  const recorder = createRecorder();
  recorder.pageError('TypeError: item 12 is undefined\n    at app.js:3:14');
  recorder.pageError('TypeError: item 7 is undefined');
  recorder.pageError('boom');
  assert.deepEqual(recorder.result(OWN), { broken: [], brokenTotal: 0, jsErrors: ['TypeError: item # is undefined', 'boom'], jsErrorsTotal: 2 });
});

test('createRecorder: keeps 100 resources and 20 errors, the same ones in any order, and counts all', () => {
  const forward = createRecorder();
  const backward = createRecorder();
  const paths = Array.from({ length: 130 }, (_, i) => `/missing/${String(i).padStart(3, '0')}`);
  const words = Array.from({ length: 25 }, (_, i) => `error ${String.fromCharCode(97 + i)}`);
  for (const p of paths) forward.response({ url: `https://test.example${p}`, type: 'fetch', status: 404 });
  for (const p of [...paths].reverse()) backward.response({ url: `https://test.example${p}`, type: 'fetch', status: 404 });
  for (const w of words) forward.pageError(w);
  for (const w of [...words].reverse()) backward.pageError(w);
  const result = forward.result(OWN);
  assert.deepEqual(backward.result(OWN), result);
  assert.equal(result.broken.length, 100);
  assert.equal(result.brokenTotal, 130);
  assert.equal(result.broken[99], 'fetch 404 /missing/099');
  assert.equal(result.jsErrors.length, 20);
  assert.equal(result.jsErrorsTotal, 25);
});

test('createRecorder: records nothing after stop()', () => {
  const recorder = createRecorder();
  recorder.stop();
  recorder.response({ url: 'https://test.example/a.png', type: 'image', status: 404 });
  recorder.pageError('late');
  assert.deepEqual(recorder.result(OWN), { broken: [], brokenTotal: 0, jsErrors: [], jsErrorsTotal: 0 });
});

test('resourceKey and errorText cut paths and messages at 200 characters', () => {
  assert.equal(resourceKey('image', 404, `/${'a'.repeat(300)}`), `image 404 /${'a'.repeat(199)}`);
  assert.equal(errorText(`${'x'.repeat(300)}\nsecond line`).length, 200);
  assert.equal(errorText('\n  \n'), '(no message)');
});

test('errorText: the first line ends at any line break, and other control characters become spaces', () => {
  // A lone "\r" ends a markdown table row, so the rest of the message would be rendered as markdown.
  assert.equal(errorText('first\rsecond | <b>x</b>'), 'first');
  assert.equal(errorText('first\r\nsecond'), 'first');
  assert.equal(errorText('\r  \rtab\there\u0007bell'), 'tab here bell');
});

test('errorText: the own hosts become "<host>", so the same error on the reference and the test host gives the same text', () => {
  const hosts = new Set(['www.example.com', '127.0.0.1']);
  const reference = [
    'TypeError: Failed to fetch dynamically imported module: https://www.example.com/m.js',
    'SecurityError: Blocked a frame with origin "https://www.example.com" from accessing a cross-origin frame.',
    "SecurityError: Failed to execute 'pushState' on 'History': cannot be created in a document with origin 'www.example.com'",
  ];
  const test_ = [
    'TypeError: Failed to fetch dynamically imported module: http://127.0.0.1:8080/m.js',
    'SecurityError: Blocked a frame with origin "http://127.0.0.1:8080" from accessing a cross-origin frame.',
    "SecurityError: Failed to execute 'pushState' on 'History': cannot be created in a document with origin 'WWW.example.com'",
  ];
  assert.deepEqual(reference.map(m => errorText(m, hosts)), [
    'TypeError: Failed to fetch dynamically imported module: <host>/m.js',
    'SecurityError: Blocked a frame with origin "<host>" from accessing a cross-origin frame.',
    "SecurityError: Failed to execute 'pushState' on 'History': cannot be created in a document with origin '<host>'",
  ]);
  assert.deepEqual(test_.map(m => errorText(m, hosts)), reference.map(m => errorText(m, hosts)));
  // Other hosts, longer names and a bare IP address stay as they are.
  assert.equal(errorText('failed: https://cdn.example/x.js, cdn.www.example.com, www.example.com.evil.example, v127.0.0.1', hosts), 'failed: https://cdn.example/x.js, cdn.www.example.com, www.example.com.evil.example, v#.#.#.#');
});

test('createRecorder: the reference and the test capture give the same text for an error that names their own host', () => {
  const reference = createRecorder();
  const test_ = createRecorder();
  reference.pageError(`TypeError: Failed to fetch dynamically imported module: https://www.example.com/${'a'.repeat(190)}.js`);
  test_.pageError(`TypeError: Failed to fetch dynamically imported module: http://127.0.0.1:41234/${'a'.repeat(190)}.js`);
  // The page host of the test capture is added after a redirect; the reference capture has the own hosts only.
  const own = new Set(['www.example.com', '127.0.0.1']);
  const result = reference.result(own);
  assert.deepEqual(test_.result(new Set([...own, 'example.com'])), result);
  assert.equal(result.jsErrors[0], `TypeError: Failed to fetch dynamically imported module: <host>/${'a'.repeat(190)}`.slice(0, 200));
});

test('pageErrorText: the error type unless it is plain Error, and thrown values as text', () => {
  assert.equal(pageErrorText(new TypeError('x is not a function')), 'TypeError: x is not a function');
  assert.equal(pageErrorText(new Error('boom')), 'boom');
  assert.equal(pageErrorText('thrown string'), 'thrown string');
});

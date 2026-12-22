import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import {
  mergeConfig,
  validateConfig,
  computeConfigHash,
  unknownConfigKeys,
  KNOWN_CONFIG_KEYS,
  DEFAULT_CONFIG,
  DEFAULT_BLOCK_HOSTS,
  DEFAULT_MASK,
  DEFAULT_HIDE,
  type VRTConfig,
} from '../../src/config.js';

test('mergeConfig applies defaults', () => {
  const merged = mergeConfig({});
  assert.deepEqual(merged.threshold, { maxDiffPixels: 500 });
  assert.deepEqual(merged.extraHTTPHeaders, { 'X-Automated-By': 'iqual/playwright-vrt' });
  assert.deepEqual(merged.blockHosts, DEFAULT_BLOCK_HOSTS);
  assert.deepEqual(merged.mask, DEFAULT_MASK);
  assert.deepEqual(merged.hide, DEFAULT_HIDE);
});

test('mergeConfig: a user pixel-ratio budget replaces the default pixel budget', () => {
  const merged = mergeConfig({ threshold: { maxDiffPixelRatio: 0.02 } });
  assert.deepEqual(merged.threshold, { maxDiffPixelRatio: 0.02 });
  assert.equal(merged.threshold.maxDiffPixels, undefined);
});

test('mergeConfig: a user per-pixel tolerance keeps the default pixel budget', () => {
  const merged = mergeConfig({ threshold: { threshold: 0.3 } });
  assert.deepEqual(merged.threshold, { maxDiffPixels: 500, threshold: 0.3 });
});

test('mergeConfig: extraHTTPHeaders are merged with the default header', () => {
  const merged = mergeConfig({ extraHTTPHeaders: { Authorization: 'x' } });
  assert.deepEqual(merged.extraHTTPHeaders, {
    'X-Automated-By': 'iqual/playwright-vrt',
    Authorization: 'x',
  });
});

test('mergeConfig: blockDefaultHosts false uses only the user list', () => {
  const merged = mergeConfig({ blockDefaultHosts: false, blockHosts: ['a.example'] });
  assert.deepEqual(merged.blockHosts, ['a.example']);
});

test('mergeConfig: blockHosts duplicates between defaults and user list are removed', () => {
  const merged = mergeConfig({ blockHosts: [DEFAULT_BLOCK_HOSTS[0]] });
  const occurrences = merged.blockHosts.filter(h => h === DEFAULT_BLOCK_HOSTS[0]);
  assert.equal(occurrences.length, 1);
});

test('mergeConfig: maskDefaults false uses only the user list', () => {
  const merged = mergeConfig({ maskDefaults: false, mask: ['.custom'] });
  assert.deepEqual(merged.mask, ['.custom']);
});

test('mergeConfig: mask duplicates between defaults and user list are removed', () => {
  const merged = mergeConfig({ mask: [DEFAULT_MASK[0]] });
  const occurrences = merged.mask.filter(m => m === DEFAULT_MASK[0]);
  assert.equal(occurrences.length, 1);
});

test('mergeConfig: hideDefaults false uses only the user list', () => {
  const merged = mergeConfig({ hideDefaults: false, hide: ['.custom-hide'] });
  assert.deepEqual(merged.hide, ['.custom-hide']);
});

test('mergeConfig: hide duplicates between defaults and user list are removed', () => {
  const merged = mergeConfig({ hide: [DEFAULT_HIDE[0]] });
  const occurrences = merged.hide.filter(h => h === DEFAULT_HIDE[0]);
  assert.equal(occurrences.length, 1);
});

test('validateConfig throws for workers: 0', () => {
  const config = mergeConfig({ testUrl: 'https://a.example', referenceUrl: 'https://b.example', workers: 0 });
  assert.throws(() => validateConfig(config));
});

test('validateConfig accepts a positive integer maxUrls and rejects anything else', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  assert.doesNotThrow(() => validateConfig(mergeConfig(base)));
  for (const maxUrls of [1, 20, 25, 500]) {
    assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, maxUrls })));
  }
  for (const maxUrls of [0, -1, 2.5, '10', null]) {
    assert.throws(() => validateConfig(mergeConfig({ ...base, maxUrls: maxUrls as any })), { message: 'maxUrls must be a positive integer' });
  }
});

test('failFast defaults to true and must be a boolean', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  assert.equal(mergeConfig(base).failFast, true);
  assert.equal(mergeConfig({ ...base, failFast: false }).failFast, false);
  for (const failFast of [true, false]) {
    assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, failFast })));
  }
  for (const failFast of ['false', 0, 1, null]) {
    assert.throws(() => validateConfig(mergeConfig({ ...base, failFast: failFast as any })), { message: 'failFast must be true or false' });
  }
});

test('maxCaptureHeight defaults to 16000 and must be an integer between 1000 and 60000', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  assert.equal(mergeConfig(base).maxCaptureHeight, 16000);
  for (const maxCaptureHeight of [1000, 16000, 32000, 60000]) {
    assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, maxCaptureHeight })));
  }
  for (const maxCaptureHeight of [0, 999, 60001, 16000.5, '16000', null, -1]) {
    assert.throws(
      () => validateConfig(mergeConfig({ ...base, maxCaptureHeight: maxCaptureHeight as any })),
      { message: 'maxCaptureHeight must be an integer between 1000 and 60000' },
    );
  }
});

test('a config without maxCaptureHeight hashes like one with the default', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  assert.equal(computeConfigHash(mergeConfig(base)), computeConfigHash(mergeConfig({ ...base, maxCaptureHeight: 16000 })));
  assert.notEqual(computeConfigHash(mergeConfig(base)), computeConfigHash(mergeConfig({ ...base, maxCaptureHeight: 15999 })));
});

test('validateConfig throws for an out-of-range maxDiffPixelRatio', () => {
  const config = mergeConfig({
    testUrl: 'https://a.example',
    referenceUrl: 'https://b.example',
    threshold: { maxDiffPixelRatio: 2 },
  });
  assert.throws(() => validateConfig(config));
});

test('validateConfig throws for a missing testUrl', () => {
  const config = mergeConfig({ referenceUrl: 'https://b.example' }) as VRTConfig;
  assert.throws(() => validateConfig(config));
});

test('known config keys cover the defaults and the example config', () => {
  const example = JSON.parse(fs.readFileSync(new URL('../../playwright-vrt.config.example.json', import.meta.url), 'utf-8'));
  for (const key of [...Object.keys(DEFAULT_CONFIG), ...Object.keys(example)]) {
    assert.ok(KNOWN_CONFIG_KEYS.has(key), `${key} is missing from the known config keys`);
  }
  assert.deepEqual(unknownConfigKeys(mergeConfig(example)), []);
});

test('validateConfig warns once about unknown top-level keys and does not throw', (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };

  validateConfig(mergeConfig({ ...base, maxUrls: 10, blockHosts: ['127.0.0.1'] }));
  assert.equal(warn.mock.callCount(), 0);

  const config = mergeConfig({ ...base, selectoin: 'ordered', extraPath: ['/de'] } as any);
  assert.deepEqual(unknownConfigKeys(config), ['selectoin', 'extraPath']);
  assert.doesNotThrow(() => validateConfig(config));
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(warn.mock.calls[0].arguments[0], '⚠️ Unknown config key(s) ignored: selectoin, extraPath');
});

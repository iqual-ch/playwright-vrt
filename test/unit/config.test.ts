import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  loadConfig,
  mergeConfig,
  validateConfig,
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

test('validateConfig: paths must be a non-empty list of paths on the reference host', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  for (const value of ['x', null]) {
    assert.throws(() => validateConfig(mergeConfig({ ...base, paths: value as any })), {
      message: 'paths must be a list of paths on the reference host starting with "/"',
    });
  }
  assert.throws(() => validateConfig(mergeConfig({ ...base, paths: [] })), {
    message: 'paths must not be empty: list the paths to test, or remove "paths" to test the sitemap',
  });
  for (const entry of ['de', 42, '//evil.example/x', 'https://other.example/x']) {
    assert.throws(() => validateConfig(mergeConfig({ ...base, paths: ['/', entry as any] })), {
      message: `paths: ${JSON.stringify(entry)} must be a path on the reference host starting with "/"`,
    });
  }
  // A fragment is accepted as in extraPaths.
  assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, paths: ['/', '/de?x=1', '/de/', '/a#b'] })));
});

test('validateConfig: paths and extraPaths together are a config error', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  // Also an empty extraPaths: the two keys are never combined.
  for (const extraPaths of [['/de'], []]) {
    assert.throws(() => validateConfig(mergeConfig({ ...base, paths: ['/'], extraPaths })), {
      message: 'paths and extraPaths cannot be combined: "paths" is the complete list of URLs to test; move the extra paths into "paths"',
    });
  }
});

test('validateConfig: the extraPaths messages are unchanged', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  assert.throws(() => validateConfig(mergeConfig({ ...base, extraPaths: 'x' as any })), {
    message: 'extraPaths must be a list of paths on the reference host starting with "/"',
  });
  assert.throws(() => validateConfig(mergeConfig({ ...base, extraPaths: ['de'] })), {
    message: 'extraPaths: "de" must be a path on the reference host starting with "/"',
  });
  assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, extraPaths: [] })));
  assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, extraPaths: ['/a#b'] })));
});

test('paths is a known config key', (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  assert.deepEqual(unknownConfigKeys({ paths: ['/'] }), []);
  validateConfig(mergeConfig({ testUrl: 'https://a.example', referenceUrl: 'https://b.example', paths: ['/'] }));
  assert.equal(warn.mock.callCount(), 0);
});

test('loadConfig warns once about the keys that paths ignores', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vrt-config-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'config.json');
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  const warn = t.mock.method(console, 'warn', () => undefined);

  fs.writeFileSync(file, JSON.stringify({ ...base, paths: ['/'], include: ['*'], maxUrls: 5, selection: 'ordered', viewports: [] }));
  await loadConfig(file);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(warn.mock.calls[0].arguments[0], '⚠️ "paths" lists the URLs to test; these keys are ignored: maxUrls, selection, include');

  fs.writeFileSync(file, JSON.stringify({
    ...base, paths: ['/'], crawlOptions: { maxDepth: 1 }, sitemapPath: '/vrt.xml', exclude: [], include: ['*'], selection: 'ordered', maxUrls: 5,
  }));
  await loadConfig(file);
  assert.equal(warn.mock.callCount(), 2);
  assert.equal(warn.mock.calls[1].arguments[0], '⚠️ "paths" lists the URLs to test; these keys are ignored: maxUrls, selection, include, exclude, sitemapPath, crawlOptions');

  // The defaults merged into the config are not the user's keys.
  fs.writeFileSync(file, JSON.stringify({ ...base, paths: ['/'] }));
  await loadConfig(file);
  fs.writeFileSync(file, JSON.stringify({ ...base, maxUrls: 5, include: ['*'] }));
  await loadConfig(file);
  assert.equal(warn.mock.callCount(), 2);
});

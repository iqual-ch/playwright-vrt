import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'fs';
import {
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

test('languages defaults to "weighted" and mainLanguage is unset', () => {
  const merged = mergeConfig({});
  assert.equal(merged.languages, 'weighted');
  assert.equal('mainLanguage' in merged, false);
});

test('validateConfig accepts the languages modes and language codes', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  for (const languages of ['weighted', 'off'] as const) {
    assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, languages })));
  }
  for (const mainLanguage of ['de', 'FR', 'fr-CH', 'rm', 'gsw', 'zh-Hant-TW', 'es-419']) {
    assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, mainLanguage })), mainLanguage);
  }
});

test('validateConfig rejects an unknown languages mode', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  for (const languages of ['main', 'on', '', true, null]) {
    assert.throws(() => validateConfig(mergeConfig({ ...base, languages: languages as any })), { message: 'languages must be one of: weighted, off' });
  }
});

test('validateConfig rejects a mainLanguage that is not a language code', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  for (const mainLanguage of ['', 'd', 'deutsch', '/de', 'de_CH', 'de-', 'x-default', 42, ['de']]) {
    assert.throws(
      () => validateConfig(mergeConfig({ ...base, mainLanguage: mainLanguage as any })),
      { message: 'mainLanguage must be a language code such as "de" or "fr-CH"' },
      JSON.stringify(mainLanguage),
    );
  }
});

test('the unknown-key warning does not name languages or mainLanguage', (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  const config = mergeConfig({ testUrl: 'https://a.example', referenceUrl: 'https://b.example', languages: 'off', mainLanguage: 'de' });
  assert.deepEqual(unknownConfigKeys(config), []);
  validateConfig(config);
  assert.equal(warn.mock.callCount(), 0);
});

test('validateConfig takes a sitemapPath string as before, without a check', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  for (const sitemapPath of ['/sitemap.xml', 'sitemap.xml', 'https://c.example/sitemap.xml', '', null]) {
    assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, sitemapPath: sitemapPath as any })), JSON.stringify(sitemapPath));
  }
});

test('validateConfig accepts a list of sitemap paths on the reference host', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example/de/' };
  const ten = Array.from({ length: 10 }, (_, i) => `/sitemap-${i}.xml`);
  for (const sitemapPath of [['/sitemap.xml'], ['/de/sitemap.xml', '/fr/sitemap.xml?page=1'], ten]) {
    assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, sitemapPath })), JSON.stringify(sitemapPath));
  }
});

test('validateConfig rejects a sitemapPath that is neither a path nor a list', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  for (const sitemapPath of [42, true, false, { de: '/de/sitemap.xml' }]) {
    assert.throws(
      () => validateConfig(mergeConfig({ ...base, sitemapPath: sitemapPath as any })),
      { message: 'sitemapPath must be a path such as "/sitemap.xml" or a list of such paths' },
      JSON.stringify(sitemapPath),
    );
  }
});

test('validateConfig rejects an empty sitemapPath list', () => {
  assert.throws(
    () => validateConfig(mergeConfig({ testUrl: 'https://a.example', referenceUrl: 'https://b.example', sitemapPath: [] })),
    { message: 'sitemapPath must not be empty: list at least one sitemap, or remove "sitemapPath" to read /sitemap.xml' },
  );
});

test('validateConfig names the first sitemapPath entry that is not a path on the reference host', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  const cases: [unknown[], string][] = [
    [['/de/sitemap.xml', 'fr/sitemap.xml'], '"fr/sitemap.xml"'],
    [['https://b.example/sitemap.xml'], '"https://b.example/sitemap.xml"'],
    [['//c.example/sitemap.xml'], '"//c.example/sitemap.xml"'],
    [['/sitemap.xml', 3], '3'],
    [[null], 'null'],
  ];
  for (const [sitemapPath, entry] of cases) {
    assert.throws(
      () => validateConfig(mergeConfig({ ...base, sitemapPath: sitemapPath as any })),
      { message: `sitemapPath: ${entry} must be a path on the reference host starting with "/"` },
      JSON.stringify(sitemapPath),
    );
  }
});

test('validateConfig rejects more than 10 sitemaps', () => {
  const sitemapPath = Array.from({ length: 11 }, (_, i) => `/sitemap-${i}.xml`);
  assert.throws(
    () => validateConfig(mergeConfig({ testUrl: 'https://a.example', referenceUrl: 'https://b.example', sitemapPath })),
    { message: 'sitemapPath lists more than 10 sitemaps' },
  );
});

test('validateConfig keeps the extraPaths messages', () => {
  const base = { testUrl: 'https://a.example', referenceUrl: 'https://b.example' };
  assert.throws(() => validateConfig(mergeConfig({ ...base, extraPaths: '/de/cart' as any })),
    { message: 'extraPaths must be a list of paths on the reference host starting with "/"' });
  assert.throws(() => validateConfig(mergeConfig({ ...base, extraPaths: ['/de/cart', 'de/checkout'] })),
    { message: 'extraPaths: "de/checkout" must be a path on the reference host starting with "/"' });
  assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, extraPaths: [] })));
});

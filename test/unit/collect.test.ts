import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { collectURLs } from '../../src/collect.js';
import { mergeConfig } from '../../src/config.js';

/** A local host that serves only /sitemap.xml with the given paths. */
async function sitemapHost(paths: string[]): Promise<{ origin: string; close: () => Promise<void> }> {
  let origin = '';
  const server = http.createServer((req, res) => {
    if (req.url !== '/sitemap.xml') {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    res.end([
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      ...paths.map(p => `<url><loc>${origin}${p}</loc></url>`),
      '</urlset>',
    ].join('\n'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { origin, close: () => new Promise(resolve => server.close(() => resolve())) };
}

test('collectURLs: extra paths ignore include/exclude, come first and count once', async (t) => {
  // The sitemap lists /de/news/ with a trailing slash, the extra path without: still the same page.
  const host = await sitemapHost(['/de/news/', '/de/news/a', '/de/private/x', '/fr/news', '/de/news/', '/de/jobs/b']);
  t.after(() => host.close());
  const result = await collectURLs(mergeConfig({
    referenceUrl: host.origin,
    testUrl: 'https://test.example.com',
    maxUrls: 5,
    include: ['/de/**'],
    exclude: ['**/private/**'],
    extraPaths: ['/de/private/cart', '/fr/contact', '/de/news'],
  }));

  const url = (p: string) => `${host.origin}${p}`;
  // The sitemap URLs after include/exclude and without the duplicate follow the extra paths in sitemap order.
  assert.deepEqual(result.urls, ['/de/private/cart', '/fr/contact', '/de/news', '/de/news/a', '/de/jobs/b'].map(url));
  assert.equal(result.source, 'sitemap');
  assert.equal(result.total, 6, 'source URLs before include/exclude and before duplicates are removed');
  assert.equal(result.filtered, 5, '/de/news is an extra path and, as /de/news/, a sitemap URL, so it counts once');
  assert.deepEqual(result.sections[0], { section: '(extra paths)', total: 3, picked: 3 });
});

test('collectURLs: warns when extra paths fill maxUrls', async (t) => {
  const host = await sitemapHost(['/de', '/de/news', '/de/news/a']);
  t.after(() => host.close());
  const warn = t.mock.method(console, 'warn', () => undefined);
  const result = await collectURLs(mergeConfig({
    referenceUrl: host.origin,
    testUrl: 'https://test.example.com',
    maxUrls: 2,
    extraPaths: ['/de/cart', '/de/checkout'],
  }));

  assert.deepEqual(result.urls, ['/de/cart', '/de/checkout'].map(p => `${host.origin}${p}`));
  assert.equal(warn.mock.callCount(), 1);
  assert.match(String(warn.mock.calls[0].arguments[0]), /extraPaths \(2\) fill maxUrls \(2\)/);
});

test('collectURLs: skips sitemap entries that are not URLs and tests the rest', async (t) => {
  let origin = '';
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    res.end([
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
      `<url><loc>${origin}/de/a</loc></url>`,
      '<url><loc>/de/relative</loc></url>',
      '<url><loc>12345</loc></url>',
      '<url><lastmod>2024-01-01</lastmod></url>',
      `<url><loc>${origin}/de/b</loc></url>`,
      '</urlset>',
    ].join('\n'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));

  const result = await collectURLs(mergeConfig({ referenceUrl: origin, testUrl: 'https://test.example.com' }));
  assert.deepEqual(result.urls, [`${origin}/de/a`, `${origin}/de/b`]);
  assert.equal(result.source, 'sitemap');
  assert.equal(result.total, 4, 'the entries with a loc, before they are filtered');
  assert.equal(result.filtered, 2);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { collectFromSitemap, collectURLs } from '../../src/collect.js';
import { mergeConfig, type VRTConfig } from '../../src/config.js';
import { filterURLs } from '../../src/filter.js';
import { countCandidates, resolvePaths, selectWithExtraPaths } from '../../src/select.js';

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

/** A local host whose /sitemap.xml has the given <url> elements; "{origin}" is replaced with its origin, "{https}" with it on https. */
async function urlsetHost(t: { after: (fn: () => Promise<void>) => void }, urls: string[]): Promise<string> {
  let origin = '';
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/sitemap.xml' ? 200 : 404, { 'Content-Type': 'application/xml' });
    res.end(req.url !== '/sitemap.xml' ? '' : [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      ...urls.map(x => x.replaceAll('{origin}', origin).replaceAll('{https}', origin.replace('http:', 'https:'))),
      '</urlset>',
    ].join('\n'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return origin;
}

/** A <url> with its hreflang alternates. */
function urlElement(loc: string, alternates: [string, string][] = []): string {
  const links = alternates.map(([hreflang, href]) => `<xhtml:link rel="alternate" hreflang="${hreflang}" href="${href}"/>`);
  return `<url><loc>${loc}</loc>${links.join('')}</url>`;
}

/** German pages, each with a French alternate on the same host, an x-default and an English one on another host. */
function translatedUrlset(paths: string[]): string[] {
  return paths.map(p => urlElement(`{origin}/de${p}`, [
    ['de', `{origin}/de${p}`], ['fr', `{origin}/fr${p}`], ['x-default', `{origin}/x${p}`], ['en', `https://b.example/en${p}`],
  ]));
}

const SECTIONS = ['', '/news', '/news/1', '/news/2', '/news/3', '/jobs', '/jobs/1', '/jobs/2', '/products', '/products/1', '/products/2', '/products/3'];

/** What the base selection returns for the locs: include/exclude, duplicates removed, selectWithExtraPaths. */
async function asBefore(origin: string, config: Partial<VRTConfig>) {
  const merged = mergeConfig({ referenceUrl: origin, testUrl: 'https://test.example.com', ...config });
  const { entries } = await collectFromSitemap(origin, '/sitemap.xml', {});
  const locs = Array.from(new Set(filterURLs(entries.map(e => e.loc), origin, merged.include!, merged.exclude!)));
  const selection = selectWithExtraPaths(locs, resolvePaths(merged.extraPaths || [], origin), merged.maxUrls!, merged.selection);
  return { urls: selection.urls, source: 'sitemap', total: entries.length, filtered: countCandidates(selection.sections), strategy: selection.strategy, sections: selection.sections };
}

test('collectURLs: same-host alternates come after the <loc> URLs and get their share', async (t) => {
  const origin = await urlsetHost(t, translatedUrlset(SECTIONS));
  const warn = t.mock.method(console, 'warn', () => undefined);
  const result = await collectURLs(mergeConfig({ referenceUrl: origin, testUrl: 'https://test.example.com', maxUrls: 8 }));

  // 12 <loc> do not fit into 8 slots: 7 German, 1 French (2 languages: share floor(8 / 7) = 1).
  assert.deepEqual(result.languages, [{ language: 'de', total: 12, picked: 7 }, { language: 'fr', total: 12, picked: 1 }]);
  assert.deepEqual(result.urls.slice(-1), [`${origin}/fr`], 'the alternate comes after the <loc> URLs');
  assert.ok(result.urls.slice(0, 7).every(url => url.startsWith(`${origin}/de`)));
  assert.equal(result.urls.some(url => url.includes('/x') || url.includes('b.example')), false, 'x-default and other hosts are dropped');
  assert.equal(result.total, 24, '12 <loc> and 12 French alternates; x-default and other hosts not counted');
  assert.equal(result.filtered, 24);
  assert.equal(warn.mock.callCount(), 0, 'dropped alternates give no message');
});

test('collectURLs: an http alternate of an https <loc> is the same URL', async (t) => {
  const origin = await urlsetHost(t, [
    urlElement('{origin}/de', [['de', '{origin}/de'], ['fr', '{origin}/fr']]),
    urlElement('{https}/de/a', [['de', '{origin}/de/a'], ['fr', '{origin}/fr/a']]),
    urlElement('{origin}/fr', [['fr', '{origin}/fr'], ['de', '{origin}/de']]),
  ]);
  const result = await collectURLs(mergeConfig({ referenceUrl: origin, testUrl: 'https://test.example.com', maxUrls: 10 }));
  const https = origin.replace('http:', 'https:');
  // /de/a is listed as https <loc> and as http alternate: one candidate. /fr/a is the only alternate added.
  assert.deepEqual(result.urls, [`${origin}/de`, `${https}/de/a`, `${origin}/fr`, `${origin}/fr/a`]);
  assert.equal(result.total, 4, '3 <loc> and 1 alternate that is not a <loc>');
  assert.deepEqual(result.languages, [{ language: 'de', total: 2, picked: 2 }, { language: 'fr', total: 2, picked: 2 }]);
});

test('collectURLs: include and exclude apply to the alternates', async (t) => {
  const origin = await urlsetHost(t, translatedUrlset(SECTIONS));
  const base = { referenceUrl: origin, testUrl: 'https://test.example.com', maxUrls: 8 };

  // Only German pages: one language, the selection of 0.8.
  const onlyDe = await collectURLs(mergeConfig({ ...base, include: ['/de/**', '/de'] }));
  assert.deepEqual(onlyDe, await asBefore(origin, { ...base, include: ['/de/**', '/de'] }));
  assert.equal('languages' in onlyDe, false);

  // exclude removes the French alternates of /news, so French has 8 URLs.
  const result = await collectURLs(mergeConfig({ ...base, exclude: ['/fr/news/**', '/fr/news'] }));
  assert.equal(result.urls.some(url => url.startsWith(`${origin}/fr/news`)), false);
  assert.deepEqual(result.languages, [{ language: 'de', total: 12, picked: 7 }, { language: 'fr', total: 8, picked: 1 }]);
  assert.equal(result.total, 24, 'total is before include/exclude');
  assert.equal(result.filtered, 20);
});

test('collectURLs: "ordered", "reverse" and "languages": "off" return the selection of 0.8 without languages', async (t) => {
  const origin = await urlsetHost(t, translatedUrlset(SECTIONS));
  const base = { referenceUrl: origin, testUrl: 'https://test.example.com', maxUrls: 5 };
  for (const extra of [{ selection: 'ordered' }, { selection: 'reverse' }, { languages: 'off' }, { languages: 'off', extraPaths: ['/de/cart'] }] as Partial<VRTConfig>[]) {
    const result = await collectURLs(mergeConfig({ ...base, ...extra }));
    assert.deepEqual(result, await asBefore(origin, { ...base, ...extra }), JSON.stringify(extra));
    assert.equal(result.total, 12, 'the <loc> entries only');
  }
});

test('collectURLs: a site in one language is selected as in 0.8, also with alternates in that language', async (t) => {
  const origin = await urlsetHost(t, SECTIONS.map(p => urlElement(`{origin}/de${p}`, [['de', `{origin}/de${p}`], ['de-ch', `{origin}/de${p}?ch`]])));
  const base = { referenceUrl: origin, testUrl: 'https://test.example.com', maxUrls: 5 };
  const result = await collectURLs(mergeConfig(base));
  assert.deepEqual(result, await asBefore(origin, base));
  assert.equal(result.total, 12, 'alternates are not counted when the languages are not used');
});

/** A local host that serves each path of `documents` as a urlset of its <url> elements ("{origin}" replaced); anything else answers 404. */
async function sitemapsHost(t: { after: (fn: () => Promise<void>) => void }, documents: Record<string, string[]>): Promise<{ origin: string; requested: string[] }> {
  let origin = '';
  const requested: string[] = [];
  const server = http.createServer((req, res) => {
    requested.push(req.url || '/');
    const urls = documents[req.url || '/'];
    res.writeHead(urls ? 200 : 404, { 'Content-Type': 'application/xml' });
    res.end(!urls ? '' : [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
      ...urls.map(x => x.replaceAll('{origin}', origin)),
      '</urlset>',
    ].join('\n'));
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  return { origin, requested };
}

const locElements = (...paths: string[]) => paths.map(p => urlElement(`{origin}${p}`));

test('collectURLs: a sitemapPath list is read in order and merged; a URL in two sitemaps is tested once', async (t) => {
  const { origin, requested } = await sitemapsHost(t, {
    '/b.xml': locElements('/de/b1', '/de/shared', '/de/b2'),
    '/a.xml': locElements('/de/a1', '/de/shared'),
  });
  const warn = t.mock.method(console, 'warn', () => undefined);
  const result = await collectURLs(mergeConfig({ referenceUrl: origin, testUrl: 'https://test.example.com', sitemapPath: ['/a.xml', '/b.xml'] }));

  assert.deepEqual(requested, ['/a.xml', '/b.xml'], 'one request per sitemap, in list order');
  assert.deepEqual(result.urls, ['/de/a1', '/de/shared', '/de/b1', '/de/b2'].map(p => `${origin}${p}`));
  assert.equal(result.source, 'sitemap');
  assert.equal(result.total, 5, 'the entries of both sitemaps, before duplicates are removed');
  assert.equal(result.filtered, 4);
  assert.equal('notRead' in result, false);
  assert.equal(warn.mock.callCount(), 0);
});

test('collectURLs: the main language comes from the first sitemap that returned entries', async (t) => {
  // German has more URLs, but the French sitemap comes first in the list; the missing one before it returned nothing.
  const { origin } = await sitemapsHost(t, {
    '/fr/sitemap.xml': locElements('/fr', '/fr/news', '/fr/news/1'),
    '/de/sitemap.xml': locElements('/de', '/de/news', '/de/news/1', '/de/news/2', '/de/jobs', '/de/jobs/1'),
  });
  const warn = t.mock.method(console, 'warn', () => undefined);
  const result = await collectURLs(mergeConfig({
    referenceUrl: origin,
    testUrl: 'https://test.example.com',
    maxUrls: 7,
    sitemapPath: ['/it/sitemap.xml', '/fr/sitemap.xml', '/de/sitemap.xml'],
  }));

  assert.deepEqual(result.languages, [{ language: 'fr', total: 3, picked: 3 }, { language: 'de', total: 6, picked: 4 }]);
  assert.deepEqual(result.notRead, [`${origin}/it/sitemap.xml: HTTP 404`]);
  assert.deepEqual(warn.mock.calls.map(c => c.arguments[0]), [`⚠️ Sitemap incomplete: ${origin}/it/sitemap.xml: HTTP 404`]);
});

test('collectURLs: without a URL left in the first sitemap, the language with the most URLs is the main language', async (t) => {
  // The Italian sitemap returned entries, but exclude removes all of them; the detection then counts all sitemaps.
  const { origin } = await sitemapsHost(t, {
    '/it/sitemap.xml': locElements('/it', '/it/news', '/it/news/1', '/it/news/2', '/it/jobs', '/it/jobs/1', '/it/jobs/2'),
    '/fr/sitemap.xml': locElements('/fr', '/fr/news'),
    '/de/sitemap.xml': locElements('/de', '/de/news', '/de/news/1', '/de/jobs'),
  });
  const result = await collectURLs(mergeConfig({
    referenceUrl: origin,
    testUrl: 'https://test.example.com',
    maxUrls: 4,
    exclude: ['/it', '/it/**'],
    sitemapPath: ['/it/sitemap.xml', '/fr/sitemap.xml', '/de/sitemap.xml'],
  }));
  assert.equal(result.languages?.[0].language, 'de');
});

test('collectURLs: a sitemap listed twice is read once, also with a fragment or dot segments', async (t) => {
  const { origin, requested } = await sitemapsHost(t, { '/de.xml': locElements('/de/a', '/de/b') });
  const result = await collectURLs(mergeConfig({
    referenceUrl: origin,
    testUrl: 'https://test.example.com',
    sitemapPath: ['/de.xml', '/x/../de.xml', '/de.xml#part', '/de.xml'],
  }));
  assert.deepEqual(requested, ['/de.xml']);
  assert.equal(result.total, 2);
  assert.equal('notRead' in result, false);
});

test('collectURLs: a list of one sitemap is the same as the string', async (t) => {
  const { origin } = await sitemapsHost(t, { '/sitemap.xml': translatedUrlset(SECTIONS) });
  const base = { referenceUrl: origin, testUrl: 'https://test.example.com', maxUrls: 8 };
  assert.deepEqual(await collectURLs(mergeConfig({ ...base, sitemapPath: ['/sitemap.xml'] })), await collectURLs(mergeConfig(base)));
  assert.deepEqual(
    await collectURLs(mergeConfig({ ...base, sitemapPath: ['/sitemap.xml'], selection: 'ordered' })),
    await collectURLs(mergeConfig({ ...base, sitemapPath: '/sitemap.xml', selection: 'ordered' })),
  );
});

test('collectURLs: an index child that is not read is in notRead, also with a sitemapPath string', async (t) => {
  let origin = '';
  const server = http.createServer((req, res) => {
    const index = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`
      + `<sitemap><loc>${origin}/1.xml</loc></sitemap><sitemap><loc>${origin}/2.xml</loc></sitemap></sitemapindex>`;
    const body = req.url === '/sitemap.xml' ? index
      : req.url === '/1.xml' ? `<?xml version="1.0"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/de/a</loc></url></urlset>`
      : undefined;
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/xml' });
    res.end(body ?? '');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const warn = t.mock.method(console, 'warn', () => undefined);

  const result = await collectURLs(mergeConfig({ referenceUrl: origin, testUrl: 'https://test.example.com' }));
  assert.deepEqual(result.urls, [`${origin}/de/a`]);
  assert.deepEqual(result.notRead, [`${origin}/2.xml: HTTP 404`]);
  assert.deepEqual(warn.mock.calls.map(c => c.arguments[0]), [`⚠️ Sitemap incomplete: ${origin}/2.xml: HTTP 404`]);
});

test('collectURLs: a problem is one line of at most 300 characters', async (t) => {
  let origin = '';
  const server = http.createServer((req, res) => {
    const index = `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">`
      + `<sitemap><loc>${origin}/1.xml</loc></sitemap>`
      + '<sitemap><loc>javascript:x`\n\n## Heading\n\n&lt;details open&gt;</loc></sitemap>'
      + `<sitemap><loc>${origin}/${'a'.repeat(400)}.xml</loc></sitemap></sitemapindex>`;
    const body = req.url === '/sitemap.xml' ? index
      : req.url === '/1.xml' ? `<?xml version="1.0"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${origin}/de/a</loc></url></urlset>`
      : undefined;
    res.writeHead(body ? 200 : 404, { 'Content-Type': 'application/xml' });
    res.end(body ?? '');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const warn = t.mock.method(console, 'warn', () => undefined);

  const result = await collectURLs(mergeConfig({ referenceUrl: origin, testUrl: 'https://test.example.com' }));
  const long = `${origin}/${'a'.repeat(400)}.xml: HTTP 404`;
  assert.deepEqual(result.notRead, ['javascript:x` ## Heading <details open>: not an http or https URL', `${long.slice(0, 299)}…`]);
  assert.deepEqual(warn.mock.calls.map(c => c.arguments[0]), result.notRead!.map(text => `⚠️ Sitemap incomplete: ${text}`));
});

test('collectFromSitemap: a list whose sitemaps all fail throws with every problem, so the crawler takes over', async (t) => {
  const { origin } = await sitemapsHost(t, { '/empty.xml': [] });
  await assert.rejects(
    collectFromSitemap(origin, ['/de/sitemap.xml', '/empty.xml', '/fr/sitemap.xml'], {}),
    { message: `${origin}/de/sitemap.xml: HTTP 404; ${origin}/empty.xml: no <url> with a <loc>; ${origin}/fr/sitemap.xml: HTTP 404` },
  );
});

test('collectFromSitemap: each path of the list is resolved against the reference URL', async (t) => {
  const { origin, requested } = await sitemapsHost(t, { '/de/sitemap.xml': locElements('/de/a'), '/fr/sitemap.xml': locElements('/fr/a') });
  const read = await collectFromSitemap(`${origin}/de/`, ['/de/sitemap.xml', '/fr/sitemap.xml'], {});
  assert.deepEqual(read.entries.map(e => [e.loc, e.source]), [[`${origin}/de/a`, 0], [`${origin}/fr/a`, 1]]);
  assert.deepEqual(read.notRead, []);
  assert.deepEqual(requested, ['/de/sitemap.xml', '/fr/sitemap.xml']);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { decodeEntities, parseSitemap, readSitemaps, type ParsedSitemap, type ReadOptions } from '../../src/sitemap.js';

interface Reply { status?: number; headers?: Record<string, string>; body?: string | Buffer; delayMs?: number }
/** A reply, or `hang` to never answer. */
type Route = Reply | 'hang' | ((req: http.IncomingMessage, hit: number) => Reply | 'hang');

interface Host { origin: string; port: number; requests: http.IncomingMessage[] }

/** A local host that answers each path from `routes` and everything else with 404. */
async function serve(t: { after: (fn: () => Promise<void>) => void }, routes: (origin: string, port: number) => Record<string, Route>): Promise<Host> {
  const requests: http.IncomingMessage[] = [];
  const hits = new Map<string, number>();
  let table: Record<string, Route> = {};
  const server = http.createServer((req, res) => {
    requests.push(req);
    const path = req.url || '/';
    const hit = (hits.get(path) || 0) + 1;
    hits.set(path, hit);
    const route = table[path];
    const reply = typeof route === 'function' ? route(req, hit) : route || { status: 404, body: 'Not found' };
    if (reply === 'hang') return;
    setTimeout(() => {
      res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/xml', ...reply.headers });
      res.end(reply.body ?? '');
    }, reply.delayMs ?? 0);
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  const origin = `http://127.0.0.1:${port}`;
  table = routes(origin, port);
  t.after(() => new Promise(resolve => {
    server.closeAllConnections();
    server.close(() => resolve());
  }));
  return { origin, port, requests };
}

const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"'
  + ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"';
const urlset = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset ${NS}>${body}</urlset>`;
const locs = (...urls: string[]) => urlset(urls.map(u => `<url><loc>${u}</loc></url>`).join(''));
const index = (...urls: string[]) => '<?xml version="1.0" encoding="UTF-8"?>'
  + `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(u => `<sitemap><loc>${u}</loc></sitemap>`).join('')}</sitemapindex>`;

const options: ReadOptions = { headers: { 'X-Automated-By': 'iqual/playwright-vrt' }, referenceHost: '127.0.0.1' };
/** Short waits between attempts, for the tests that count attempts. */
const quick: ReadOptions = { ...options, retryDelaysMs: [10, 20] };

function locsOf(parsed: ParsedSitemap): string[] {
  assert.equal(parsed.kind, 'urlset', JSON.stringify(parsed));
  return parsed.kind === 'urlset' ? parsed.entries.map(e => e.loc) : [];
}

function alternatesOf(parsed: ParsedSitemap) {
  assert.equal(parsed.kind, 'urlset', JSON.stringify(parsed));
  return parsed.kind === 'urlset' ? parsed.entries.map(e => e.alternates) : [];
}

// Parsing

test('decodeEntities: decodes the five XML entities and numeric references in one pass', () => {
  assert.equal(decodeEntities('&amp;&lt;&gt;&quot;&apos;&#38;&#x26;&#X26;'), '&<>"\'&&&#X26;');
  assert.equal(decodeEntities('&amp;lt;'), '&lt;', 'decoded once, not twice');
  assert.equal(decodeEntities('&nbsp;&#0;&#xD800;&#1114112;&h;'), '&nbsp;&#0;&#xD800;&#1114112;&h;', 'everything else stays as text');
});

test('parseSitemap P1: the loc is the first <loc>, decoded, with CDATA taken literally and trimmed', () => {
  const parsed = parseSitemap(urlset(
    '<url><loc>https://a.example/one</loc><loc>https://a.example/two</loc></url>'
    + '<url><loc>https://a.example/e?a=1&amp;b=2&#38;c=3&#x26;d=&apos;4&apos;</loc></url>'
    + '<url><loc>\n  <![CDATA[ https://a.example/x?a=1&amp;b=2 ]]>\n</loc></url>'
    + '<url><loc type="x">  https://a.example/attr  </loc></url>',
  ));
  assert.deepEqual(locsOf(parsed), ['https://a.example/one', "https://a.example/e?a=1&b=2&c=3&d='4'", 'https://a.example/x?a=1&amp;b=2', 'https://a.example/attr']);
});

test('parseSitemap P1: every numeric reference is decoded, also those sitemapper kept as text', () => {
  const parsed = parseSitemap(locs('https://a.example/caf&#233;', 'https://a.example/q&#039;s', 'https://a.example/b?x=1&#x3c;', 'https://a.example/p&#124;q'));
  assert.deepEqual(locsOf(parsed), ['https://a.example/caf\u00e9', "https://a.example/q's", 'https://a.example/b?x=1<', 'https://a.example/p|q']);
});

test('parseSitemap P1: a <url> without a loc is skipped, also an empty <url/>', () => {
  const parsed = parseSitemap(urlset('<url/><url></url><url><loc/></url><url><loc>  </loc></url><url><lastmod>2024-01-01</lastmod></url><url><loc>https://a.example/ok</loc></url>'));
  assert.deepEqual(locsOf(parsed), ['https://a.example/ok']);
});

test('parseSitemap P2: alternates in every form', () => {
  const parsed = parseSitemap(urlset('<url><loc>https://a.example/de/x</loc>'
    + '<xhtml:link rel="alternate" hreflang="de" href="https://a.example/de/x"/>'
    + '<xhtml:link href=\'https://a.example/fr/x?a=1&amp;b=2\' hreflang=\'fr\' rel=\'alternate\'/>'
    + '<xhtml:link rel="ALTERNATE" hreflang="x-default" href="https://a.example/x"/>'
    + '<link rel=" alternate " hreflang=" de-CH " href=" https://a.example/de-ch/x "/>'
    + '<xhtml:link rel="canonical" hreflang="it" href="https://a.example/it/x"/>'
    + '<xhtml:link rel="alternate" hreflang="" href="https://a.example/rm/x"/>'
    + '<xhtml:link rel="alternate" hreflang="en"/>'
    + '<xhtml:link rel="alternate" hreflang="en" href="https://other.example/en/x"/>'
    + '</url>'));
  assert.deepEqual(alternatesOf(parsed), [[
    { hreflang: 'de', href: 'https://a.example/de/x' },
    { hreflang: 'fr', href: 'https://a.example/fr/x?a=1&b=2' },
    { hreflang: 'x-default', href: 'https://a.example/x' },
    { hreflang: 'de-ch', href: 'https://a.example/de-ch/x' },
    { hreflang: 'en', href: 'https://other.example/en/x' },
  ]]);
});

test('parseSitemap P3: document order, duplicates kept, image locs ignored', () => {
  const parsed = parseSitemap(urlset('<url><loc>https://a.example/b</loc><image:image><image:loc>https://a.example/i.jpg</image:loc></image:image></url>'
    + '<url><loc>https://a.example/a</loc></url><url><loc>https://a.example/b</loc></url>'));
  assert.deepEqual(locsOf(parsed), ['https://a.example/b', 'https://a.example/a', 'https://a.example/b']);
});

test('parseSitemap P4: what is not a usable sitemap is unknown', () => {
  const cases: [string, string][] = [
    [urlset('<url><loc>https://a.example/a</loc></url><!-- open'), 'not XML'],
    ['<!DOCTYPE html><html><body>Just a moment...</body></html>', 'no <urlset> or <sitemapindex>'],
    ['<?xml version="1.0"?><rss><channel><item><link>https://a.example/r</link></item></channel></rss>', 'no <urlset> or <sitemapindex>'],
    ['', 'no <urlset> or <sitemapindex>'],
    [urlset(''), 'no <url> with a <loc>'],
    ['<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>', 'no <url> with a <loc>'],
    [urlset('<url><lastmod>2024-01-01</lastmod></url>'), 'no <url> with a <loc>'],
    ['<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></sitemapindex>', 'empty sitemap index'],
    ['<sitemapindex><sitemap><lastmod>2024-01-01</lastmod></sitemap></sitemapindex>', 'empty sitemap index'],
    [urlset('<url><loc>https://a.example/a</loc></url><url><loc>https://a.example/b</loc></url>').replace('</urlset>', ''), 'document ends before </urlset>'],
    [urlset('<url><loc>https://a.example/a</loc></url><url><loc>https://a.example/b</loc></url>').replace('</urlset>', '<url><loc>https://a.example/c'), 'document ends before </urlset>'],
    [index('https://a.example/1.xml', 'https://a.example/2.xml').replace('</sitemapindex>', '<sitemap>'), 'document ends before </sitemapindex>'],
  ];
  for (const [xml, reason] of cases) {
    const parsed = parseSitemap(xml);
    assert.equal(parsed.kind, 'unknown', xml);
    assert.ok(parsed.kind === 'unknown' && parsed.reason.startsWith(reason), `${xml}: ${JSON.stringify(parsed)}`);
  }
});

test('parseSitemap P4: what follows the closing tag of a document does not matter', () => {
  assert.deepEqual(locsOf(parseSitemap(locs('https://a.example/a') + '\n<!-- generated -->\r\n<?cache x?>\n')), ['https://a.example/a']);
  assert.deepEqual(locsOf(parseSitemap(locs('https://a.example/a') + '\nGenerated in 0.12 s')), ['https://a.example/a']);
  assert.deepEqual(locsOf(parseSitemap(locs('https://a.example/a') + '<script>var a = 1;</script><div>')), ['https://a.example/a']);
  assert.deepEqual(locsOf(parseSitemap('<sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9"><sm:url><sm:loc>https://a.example/p</sm:loc></sm:url></sm:urlset >')), ['https://a.example/p']);
});

test('parseSitemap: an index lists its child locs in order, decoded', () => {
  assert.deepEqual(parseSitemap(index('https://a.example/1.xml', '/2.xml?a=1&amp;b=2')), { kind: 'index', children: ['https://a.example/1.xml', '/2.xml?a=1&b=2'] });
});

test('parseSitemap P5: a DOCTYPE entity is not expanded', () => {
  const xml = '<?xml version="1.0"?><!DOCTYPE urlset [<!ENTITY h "https://a.example">]>'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>&h;/ent</loc></url></urlset>';
  assert.deepEqual(locsOf(parseSitemap(xml)), ['&h;/ent']);
});

test('parseSitemap: 1,500 &apos; in one document are decoded', () => {
  const parsed = parseSitemap(urlset(Array.from({ length: 1500 }, (_, i) => `<url><loc>https://a.example/l&apos;x${i}</loc></url>`).join('')));
  const result = locsOf(parsed);
  assert.equal(result.length, 1500);
  assert.equal(result[1499], "https://a.example/l'x1499");
});

test('parseSitemap: 50,000 URLs with alternates parse within a time budget', () => {
  const body = Array.from({ length: 50_000 }, (_, i) => `<url><loc>https://a.example/de/p${i}</loc>`
    + `<xhtml:link rel="alternate" hreflang="fr" href="https://a.example/fr/p${i}"/></url>`).join('\n');
  const xml = urlset(body);
  const start = performance.now();
  const parsed = parseSitemap(xml);
  const ms = performance.now() - start;
  assert.equal(locsOf(parsed).length, 50_000);
  assert.ok(ms < 10_000, `took ${Math.round(ms)} ms`);
});

// Reading

test('readSitemaps P5: the body is read as UTF-8 whatever the declaration says', async (t) => {
  const latin1 = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><urlset><url><loc>https://a.example/caf\u00e9</loc></url></urlset>', 'latin1');
  const utf8 = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><urlset><url><loc>https://a.example/caf\u00e9</loc></url></urlset>', 'utf-8');
  const host = await serve(t, () => ({ '/latin1.xml': { body: latin1 }, '/utf8.xml': { body: utf8 } }));
  const result = await readSitemaps([`${host.origin}/latin1.xml`, `${host.origin}/utf8.xml`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/caf\ufffd', 'https://a.example/caf\u00e9']);
});

test('readSitemaps H9: a list is read in order and each entry names its source', async (t) => {
  const host = await serve(t, origin => ({
    '/de.xml': { body: urlset(`<url><loc>https://a.example/de/</loc><xhtml:link rel="alternate" hreflang="fr" href="https://a.example/fr/"/></url>`) },
    '/fr.xml': { body: index(`${origin}/fr-1.xml`) },
    '/fr-1.xml': { body: locs('https://a.example/fr/a') },
  }));
  const result = await readSitemaps([`${host.origin}/de.xml`, `${host.origin}/missing.xml`, `${host.origin}/fr.xml`], options);
  assert.deepEqual(result.entries, [
    { loc: 'https://a.example/de/', alternates: [{ hreflang: 'fr', href: 'https://a.example/fr/' }], source: 0 },
    { loc: 'https://a.example/fr/a', alternates: [], source: 2 },
  ]);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/missing.xml`, message: 'HTTP 404' }]);
});

test('readSitemaps H3: only status 200 is a document', async (t) => {
  const host = await serve(t, () => ({
    '/204.xml': { status: 204 },
    '/203.xml': { status: 203, body: locs('https://a.example/a') },
    '/301.xml': { status: 301 },
  }));
  const urls = ['/204.xml', '/203.xml', '/301.xml'].map(p => `${host.origin}${p}`);
  const result = await readSitemaps(urls, options);
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.problems.map(p => p.message), ['HTTP 204', 'HTTP 203', 'HTTP 301']);
});

test('readSitemaps H4: reads a gzip body, with Content-Encoding or without', async (t) => {
  const host = await serve(t, () => ({
    '/ce.xml': { headers: { 'Content-Encoding': 'gzip' }, body: zlib.gzipSync(locs('https://a.example/ce')) },
    '/raw.xml.gz': { headers: { 'Content-Type': 'application/x-gzip' }, body: zlib.gzipSync(locs('https://a.example/raw')) },
  }));
  const result = await readSitemaps([`${host.origin}/ce.xml`, `${host.origin}/raw.xml.gz`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/ce', 'https://a.example/raw']);
  assert.deepEqual(result.problems, []);
});

test('readSitemaps H4: stops above the size cap, for a plain and a gzip body', async (t) => {
  const big = locs(...Array.from({ length: 200 }, (_, i) => `https://a.example/p${i}`));
  const host = await serve(t, () => ({
    '/plain.xml': { body: big },
    '/chunked.xml': (_req, _hit) => ({ headers: { 'Transfer-Encoding': 'chunked' }, body: big }),
    '/raw.xml.gz': { body: zlib.gzipSync(big) },
    '/ce.xml': { headers: { 'Content-Encoding': 'gzip' }, body: zlib.gzipSync(big) },
    '/small.xml': { body: locs('https://a.example/small') },
  }));
  const limits = { bytes: 4096 };
  const urls = ['/plain.xml', '/chunked.xml', '/raw.xml.gz', '/ce.xml', '/small.xml'].map(p => `${host.origin}${p}`);
  assert.ok(zlib.gzipSync(big).length < limits.bytes, 'the gzip body itself is below the cap');
  const result = await readSitemaps(urls, { ...options, limits });
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/small']);
  assert.deepEqual(result.problems.map(p => p.message), Array(4).fill('larger than 4096 bytes'));
  assert.equal(host.requests.length, urls.length, 'a body that is too large is not tried again');
});

test('readSitemaps H4: a gzip stream that ends early is a problem, not a shorter list', async (t) => {
  const gzip = zlib.gzipSync(locs(...Array.from({ length: 200 }, (_, i) => `https://a.example/p${i}`)));
  const host = await serve(t, () => ({ '/cut.xml': { headers: { 'Content-Encoding': 'gzip' }, body: gzip.subarray(0, gzip.length - 20) } }));
  const result = await readSitemaps([`${host.origin}/cut.xml`], quick);
  assert.deepEqual(result.entries, []);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/cut.xml`, message: 'document ends before </urlset>' }]);
});

test('readSitemaps H5: a document that does not answer in time fails', async (t) => {
  const host = await serve(t, () => ({ '/hang.xml': 'hang', '/ok.xml': { body: locs('https://a.example/ok') } }));
  const start = Date.now();
  const result = await readSitemaps([`${host.origin}/hang.xml`, `${host.origin}/ok.xml`], { ...options, timeoutMs: 200 });
  assert.ok(Date.now() - start < 2000);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/ok']);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/hang.xml`, message: 'timed out after 200 ms' }]);
});

test('readSitemaps H5: the time also covers a body that stops', async (t) => {
  let port = 0;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/xml' });
    res.write('<?xml version="1.0"?><urlset><url><loc>https://a.example/a</loc></url>');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  t.after(() => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }));
  const result = await readSitemaps([`http://127.0.0.1:${port}/sitemap.xml`], { ...options, timeoutMs: 200 });
  assert.deepEqual(result, { entries: [], problems: [{ url: `http://127.0.0.1:${port}/sitemap.xml`, message: 'timed out after 200 ms' }] });
});

test('readSitemaps H5: the time covers all attempts together', async (t) => {
  const host = await serve(t, () => ({
    '/sitemap.xml': (_req, hit) => (hit === 1 ? { status: 500, delayMs: 200 } : 'hang'),
  }));
  const start = Date.now();
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], { ...quick, timeoutMs: 300 });
  const ms = Date.now() - start;
  assert.ok(ms < 450, `took ${ms} ms`);
  assert.equal(host.requests.length, 2);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/sitemap.xml`, message: 'timed out after 300 ms' }]);
});

test('readSitemaps H6: Retry-After of 1 s is waited for', async (t) => {
  const host = await serve(t, () => ({
    '/sitemap.xml': (_req, hit) => (hit === 1 ? { status: 429, headers: { 'Retry-After': '1' } } : { body: locs('https://a.example/after-429') }),
  }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/after-429']);
  assert.equal(host.requests.length, 2);
});

test('readSitemaps H6: a Retry-After beyond the time fails at once', async (t) => {
  const host = await serve(t, () => ({ '/sitemap.xml': { status: 503, headers: { 'Retry-After': '120' } } }));
  const start = Date.now();
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], options);
  assert.ok(Date.now() - start < 1000);
  assert.equal(host.requests.length, 1);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/sitemap.xml`, message: 'HTTP 503, no time left to try again' }]);
});

test('readSitemaps H6: a status that keeps failing is tried three times in all', async (t) => {
  const host = await serve(t, () => ({ '/sitemap.xml': { status: 500 } }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], quick);
  assert.equal(host.requests.length, 3);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/sitemap.xml`, message: 'HTTP 500' }]);
});

test('readSitemaps H6: which statuses are tried again', async (t) => {
  const retried = [408, 413, 429, 500, 502, 503, 504, 521, 522, 524];
  const final = [400, 401, 403, 404, 410, 418, 501, 505, 520, 523];
  const routes: Record<string, Route> = {};
  for (const status of [...retried, ...final]) routes[`/${status}.xml`] = (_req, hit) => (hit === 1 ? { status } : { body: locs(`https://a.example/${status}`) });
  const host = await serve(t, () => routes);
  for (const status of [...retried, ...final]) {
    const result = await readSitemaps([`${host.origin}/${status}.xml`], quick);
    const attempts = host.requests.filter(r => r.url === `/${status}.xml`).length;
    assert.equal(attempts, retried.includes(status) ? 2 : 1, `HTTP ${status}`);
    assert.equal(result.entries.length, retried.includes(status) ? 1 : 0, `HTTP ${status}`);
  }
});

test('readSitemaps H6: Retry-After as an HTTP date is waited for', async (t) => {
  const host = await serve(t, () => ({
    '/sitemap.xml': (_req, hit) => (hit === 1
      ? { status: 503, headers: { 'Retry-After': new Date(Date.now() + 2000).toUTCString() } }
      : { body: locs('https://a.example/after-date') }),
  }));
  const start = Date.now();
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], quick);
  assert.ok(Date.now() - start >= 900, `waited ${Date.now() - start} ms`);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/after-date']);
});

test('readSitemaps H6: an error that would come again is not tried again', async (t) => {
  const host = await serve(t, () => ({ '/sitemap.xml': { body: locs('https://a.example/a') } }));
  const start = Date.now();
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], { ...options, headers: { 'X Bad': '1' } });
  assert.ok(Date.now() - start < 500, `took ${Date.now() - start} ms`);
  assert.equal(result.problems.length, 1);
  assert.match(result.problems[0].message, /invalid header name/);
});

test('readSitemaps H6: a closed connection is tried again; a 404 is not', async (t) => {
  const host = await serve(t, () => ({
    '/reset.xml': (req, hit) => {
      if (hit === 1) req.socket.destroy();
      return hit === 1 ? 'hang' : { body: locs('https://a.example/after-reset') };
    },
  }));
  const start = Date.now();
  const result = await readSitemaps([`${host.origin}/reset.xml`, `${host.origin}/missing.xml`], options);
  assert.ok(Date.now() - start >= 900, 'the first wait is 1 s');
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/after-reset']);
  assert.deepEqual(host.requests.map(r => r.url), ['/reset.xml', '/reset.xml', '/missing.xml']);
});

test('readSitemaps H2: follows up to 10 redirects; 11 fail', async (t) => {
  const routes: Record<string, Route> = { '/doc.xml': { body: locs('https://a.example/end') } };
  for (let i = 0; i < 11; i++) routes[`/r${i}`] = { status: i % 2 ? 302 : 301, headers: { Location: i === 10 ? '/doc.xml' : `/r${i + 1}` } };
  const host = await serve(t, () => routes);
  const ten = await readSitemaps([`${host.origin}/r1`], options);
  assert.deepEqual(ten.entries.map(e => e.loc), ['https://a.example/end']);
  const eleven = await readSitemaps([`${host.origin}/r0`], options);
  assert.deepEqual(eleven, { entries: [], problems: [{ url: `${host.origin}/r0`, message: 'more than 10 redirects' }] });
});

test('readSitemaps H2: follows 300, 303, 307 and 308 too', async (t) => {
  const host = await serve(t, () => ({
    '/300': { status: 300, headers: { Location: '/303' } },
    '/303': { status: 303, headers: { Location: '/307' } },
    '/307': { status: 307, headers: { Location: '/308' } },
    '/308': { status: 308, headers: { Location: '/doc.xml' } },
    '/doc.xml': { body: locs('https://a.example/end') },
  }));
  const result = await readSitemaps([`${host.origin}/300`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/end']);
});

test('readSitemaps H2: a Location with raw UTF-8 bytes is read as UTF-8', async (t) => {
  const host = await serve(t, () => ({
    '/sitemap.xml': { status: 301, headers: { Location: Buffer.from('/d\u00fc/sitemap.xml', 'utf-8').toString('latin1') } },
    '/d%C3%BC/sitemap.xml': { body: locs('https://a.example/d\u00fc') },
  }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], options);
  assert.deepEqual(result, { entries: [{ loc: 'https://a.example/d\u00fc', alternates: [], source: 0 }], problems: [] });
});

test('readSitemaps H2: credentials in the URL are sent as Basic auth and never shown', async (t) => {
  const expected = `Basic ${Buffer.from('user:se cret').toString('base64')}`;
  const guarded = (body: string): Route => req => (req.headers.authorization === expected ? { body } : { status: 401 });
  const host = await serve(t, () => ({
    '/sitemap.xml': guarded(index('/a.xml')),
    '/a.xml': guarded(locs('https://a.example/a')),
    '/moved.xml': { status: 301, headers: { Location: '/sitemap.xml' } },
  }));
  const withCredentials = host.origin.replace('://', '://user:se%20cret@');
  const result = await readSitemaps([`${withCredentials}/moved.xml`, `${withCredentials}/missing.xml`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/a']);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/missing.xml`, message: 'HTTP 404' }]);

  const own = await readSitemaps([`${withCredentials}/sitemap.xml`], { ...options, headers: { authorization: 'Bearer t' } });
  assert.deepEqual(own.problems, [{ url: `${host.origin}/sitemap.xml`, message: 'HTTP 401' }], 'a configured Authorization header wins');
});

test('readSitemaps H2: Authorization and Cookie do not follow a redirect to another port', async (t) => {
  const target = await serve(t, () => ({ '/target.xml': { body: locs('https://a.example/target') } }));
  const host = await serve(t, () => ({ '/hop.xml': { status: 302, headers: { Location: `${target.origin}/target.xml` } } }));
  const headers = { 'X-Automated-By': 'vrt', Authorization: 'Basic x', Cookie: 'c=1' };
  const result = await readSitemaps([`${host.origin}/hop.xml`], { ...options, headers });
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/target']);
  const sent = (r: http.IncomingMessage) => [r.headers['x-automated-by'] ?? '-', r.headers.authorization ?? '-', r.headers.cookie ?? '-'].join(' ');
  assert.deepEqual(host.requests.map(sent), ['vrt Basic x c=1']);
  assert.deepEqual(target.requests.map(sent), ['vrt - -']);
});

test('readSitemaps H2: the headers go to the reference host only', async (t) => {
  // localhost reaches the same server under another hostname.
  const host = await serve(t, (origin, port) => ({
    '/sitemap.xml': { body: index(`${origin}/own.xml`, `http://localhost:${port}/child.xml`, '/hop.xml') },
    '/own.xml': { body: locs('https://a.example/own') },
    '/child.xml': { body: locs('https://a.example/child') },
    '/hop.xml': { status: 302, headers: { Location: `http://localhost:${port}/target.xml` } },
    '/target.xml': { body: locs('https://a.example/target') },
  }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], { ...options, headers: { 'X-Automated-By': 'vrt', Authorization: 'Basic x' } });
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/own', 'https://a.example/child', 'https://a.example/target']);
  const sent = Object.fromEntries(host.requests.map(r => [r.url, [r.headers['x-automated-by'] ?? '-', r.headers.authorization ?? '-'].join(' ')]));
  assert.deepEqual(sent, {
    '/sitemap.xml': 'vrt Basic x',
    '/own.xml': 'vrt Basic x',
    '/child.xml': '- -',
    '/hop.xml': 'vrt Basic x',
    '/target.xml': '- -',
  });
});

test('readSitemaps H7: an index that lists itself ends', async (t) => {
  const host = await serve(t, origin => ({ '/sitemap.xml': { body: index(`${origin}/sitemap.xml`) } }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], options);
  assert.deepEqual(result, { entries: [], problems: [] });
  assert.equal(host.requests.length, 1);
});

test('readSitemaps H7: a child listed twice is read once; a relative child is resolved', async (t) => {
  const host = await serve(t, origin => ({
    '/maps/index.xml': { body: index(`${origin}/maps/a.xml`, 'b.xml', `${origin}/maps/a.xml`, '/maps/b.xml') },
    '/maps/a.xml': { body: locs('https://a.example/a') },
    '/maps/b.xml': { body: locs('https://a.example/b') },
  }));
  const result = await readSitemaps([`${host.origin}/maps/index.xml`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/a', 'https://a.example/b']);
  assert.deepEqual(host.requests.map(r => r.url), ['/maps/index.xml', '/maps/a.xml', '/maps/b.xml']);
});

test('readSitemaps H7: index, index, urlset is read; a third index level is not', async (t) => {
  const host = await serve(t, origin => ({
    '/0.xml': { body: index(`${origin}/1.xml`, `${origin}/ok.xml`) },
    '/1.xml': { body: index(`${origin}/2.xml`, `${origin}/deep.xml`) },
    '/2.xml': { body: index(`${origin}/never.xml`) },
    '/deep.xml': { body: locs('https://a.example/deep') },
    '/ok.xml': { body: locs('https://a.example/ok') },
  }));
  const result = await readSitemaps([`${host.origin}/0.xml`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/deep', 'https://a.example/ok']);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/2.xml`, message: 'sitemap index nested deeper than 2 levels' }]);
});

test('readSitemaps H7: a failing child of a nested index keeps the rest', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(`${origin}/inner.xml`, `${origin}/c.xml`) },
    '/inner.xml': { body: index(`${origin}/a.xml`, `${origin}/missing.xml`) },
    '/a.xml': { body: locs('https://a.example/a') },
    '/c.xml': { body: locs('https://a.example/c') },
  }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/a', 'https://a.example/c']);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/missing.xml`, message: 'HTTP 404' }]);
});

test('readSitemaps H8: 60 children give 49 and one problem for the rest', async (t) => {
  const routes = (origin: string) => {
    const table: Record<string, Route> = { '/sitemap.xml': { body: index(...Array.from({ length: 60 }, (_, i) => `${origin}/n/${i}`)) } };
    for (let i = 0; i < 60; i++) table[`/n/${i}`] = { body: locs(`https://a.example/n${i}`) };
    return table;
  };
  const host = await serve(t, routes);
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], options);
  assert.equal(result.entries.length, 49);
  assert.equal(result.entries[48].loc, 'https://a.example/n48');
  assert.deepEqual(result.problems, [{ url: `${host.origin}/sitemap.xml`, message: '11 more sitemaps not read (limit of 50 sitemaps reached)' }]);
});

test('readSitemaps H8: three failing children stop the rest', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(...['a', 'x1', 'x2', 'x3', 'b', 'c'].map(n => `${origin}/${n}.xml`)) },
    '/a.xml': { body: locs('https://a.example/a') },
    '/b.xml': { body: locs('https://a.example/b') },
    '/c.xml': { body: locs('https://a.example/c') },
  }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/a']);
  assert.deepEqual(result.problems.map(p => p.message), ['HTTP 404', 'HTTP 404', 'HTTP 404', '2 more sitemaps not read (3 sitemaps failed)']);
  assert.ok(!host.requests.some(r => r.url === '/b.xml'));
});

test('readSitemaps H8: children that parse to nothing do not count as failed', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(...['e1', 'e2', 'e3', 'e4', 'ok'].map(n => `${origin}/${n}.xml`)) },
    '/e1.xml': { body: urlset('') },
    '/e2.xml': { body: urlset('') },
    '/e3.xml': { body: urlset('') },
    '/e4.xml': { body: urlset('') },
    '/ok.xml': { body: locs('https://a.example/ok') },
  }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], options);
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/ok']);
  assert.equal(result.problems.length, 4);
});

test('readSitemaps H8: failures are counted per sitemap of the list', async (t) => {
  const host = await serve(t, () => ({
    '/de/ok.xml': { body: locs('https://a.example/de') },
    '/fr/ok.xml': { body: locs('https://a.example/fr') },
  }));
  const urls = ['/x1.xml', '/x2.xml', '/x3.xml', '/de/ok.xml', '/fr/ok.xml'].map(p => `${host.origin}${p}`);
  const result = await readSitemaps(urls, options);
  assert.deepEqual(result.entries.map(e => [e.loc, e.source]), [['https://a.example/de', 3], ['https://a.example/fr', 4]]);
  assert.deepEqual(result.problems.map(p => p.message), ['HTTP 404', 'HTTP 404', 'HTTP 404']);
});

test('readSitemaps H8: no document is read once the entries reach the limit', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(`${origin}/a.xml`, `${origin}/b.xml`) },
    '/a.xml': { body: locs('https://a.example/a1', 'https://a.example/a2', 'https://a.example/a3') },
    '/b.xml': { body: locs('https://a.example/b') },
  }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`], { ...options, limits: { entries: 3 } });
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/a1', 'https://a.example/a2', 'https://a.example/a3']);
  assert.deepEqual(result.problems, [{ url: `${host.origin}/sitemap.xml`, message: '1 more sitemap not read (limit of 3 URLs reached)' }]);
});

test('readSitemaps H8: a sitemap of the list that the limit leaves out is named as not read', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(`${origin}/a.xml`, `${origin}/b.xml`) },
    '/a.xml': { body: locs('https://a.example/a') },
    '/b.xml': { body: locs('https://a.example/b') },
    '/fr.xml': { body: locs('https://a.example/fr') },
  }));
  const result = await readSitemaps([`${host.origin}/sitemap.xml`, `${host.origin}/fr.xml`], { ...options, limits: { documents: 2 } });
  assert.deepEqual(result.entries.map(e => e.loc), ['https://a.example/a']);
  assert.deepEqual(result.problems, [
    { url: `${host.origin}/sitemap.xml`, message: '1 more sitemap not read (limit of 2 sitemaps reached)' },
    { url: `${host.origin}/fr.xml`, message: 'not read (limit of 2 sitemaps reached)' },
  ]);
});

test('readSitemaps: a sitemap URL that is not http or https is a problem', async () => {
  const result = await readSitemaps(['ftp://a.example/sitemap.xml', 'not a url'], options);
  assert.deepEqual(result, { entries: [], problems: [
    { url: 'ftp://a.example/sitemap.xml', message: 'not an http or https URL' },
    { url: 'not a url', message: 'not an http or https URL' },
  ] });
});

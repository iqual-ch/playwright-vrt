import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { collectFromSitemap as readEntries } from '../../src/collect.js';

// These tests pin how the sitemap is read, whatever reads it.

/** The locs of the entries that collectFromSitemap reads. */
async function collectFromSitemap(...args: Parameters<typeof readEntries>): Promise<string[]> {
  return (await readEntries(...args)).entries.map(entry => entry.loc);
}

interface Reply { status?: number; headers?: Record<string, string>; body?: string | Buffer }
type Route = Reply | ((req: http.IncomingMessage, hit: number) => Reply);

interface Host { origin: string; requests: http.IncomingMessage[] }

/** A local host that answers each path from `routes` and everything else with 404. */
async function serve(t: { after: (fn: () => Promise<void>) => void }, routes: (origin: string) => Record<string, Route>): Promise<Host> {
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
    res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/xml', ...reply.headers });
    res.end(reply.body ?? '');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  table = routes(origin);
  t.after(() => new Promise(resolve => server.close(() => resolve())));
  return { origin, requests };
}

const NS = 'xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml"'
  + ' xmlns:image="http://www.google.com/schemas/sitemap-image/1.1" xmlns:video="http://www.google.com/schemas/sitemap-video/1.1"';
const urlset = (body: string) => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset ${NS}>\n${body}\n</urlset>`;
const locs = (...urls: string[]) => urlset(urls.map(u => `<url><loc>${u}</loc></url>`).join('\n'));
const index = (...urls: string[]) => '<?xml version="1.0" encoding="UTF-8"?>\n'
  + `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(u => `<sitemap><loc>${u}</loc></sitemap>`).join('')}</sitemapindex>`;

/** Serves `xml` as /sitemap.xml and returns what collectFromSitemap reads from it. */
async function read(t: { after: (fn: () => Promise<void>) => void }, xml: string): Promise<string[]> {
  const host = await serve(t, () => ({ '/sitemap.xml': { body: xml } }));
  return collectFromSitemap(host.origin, '/sitemap.xml', {});
}

test('collectFromSitemap: returns the locs of a plain urlset in document order', async (t) => {
  const xml = locs('https://a.example/', 'https://a.example/de/', 'https://a.example/de/news');
  assert.deepEqual(await read(t, xml), ['https://a.example/', 'https://a.example/de/', 'https://a.example/de/news']);
});

test('collectFromSitemap: a single <url> is a list of one', async (t) => {
  assert.deepEqual(await read(t, locs('https://a.example/only')), ['https://a.example/only']);
});

test('collectFromSitemap: keeps duplicates and the order of the document', async (t) => {
  const xml = locs('https://a.example/b', 'https://a.example/a', 'https://a.example/b', 'https://a.example/c');
  assert.deepEqual(await read(t, xml), ['https://a.example/b', 'https://a.example/a', 'https://a.example/b', 'https://a.example/c']);
});

test('collectFromSitemap: decodes the XML entities and numeric references', async (t) => {
  const xml = locs('https://a.example/e?a=1&amp;b=2', 'https://a.example/e?c=1&#38;d=2&#x26;e=3', 'https://a.example/k&apos;s');
  assert.deepEqual(await read(t, xml), ['https://a.example/e?a=1&b=2', 'https://a.example/e?c=1&d=2&e=3', "https://a.example/k's"]);
});

test('collectFromSitemap: keeps an HTML entity such as &nbsp; as text', async (t) => {
  const xml = locs('https://a.example/a&nbsp;b', 'https://a.example/ok');
  assert.deepEqual(await read(t, xml), ['https://a.example/a&nbsp;b', 'https://a.example/ok']);
});

test('collectFromSitemap: takes a CDATA loc literally', async (t) => {
  const xml = urlset('<url><loc><![CDATA[https://a.example/x?a=1&b=2]]></loc></url>\n<url><loc>https://a.example/y</loc></url>');
  assert.deepEqual(await read(t, xml), ['https://a.example/x?a=1&b=2', 'https://a.example/y']);
});

test('collectFromSitemap: reads a document that starts with a byte order mark', async (t) => {
  assert.deepEqual(await read(t, '\uFEFF' + locs('https://a.example/bom', 'https://a.example/bom2')), ['https://a.example/bom', 'https://a.example/bom2']);
});

test('collectFromSitemap: trims CRLF and whitespace around the loc', async (t) => {
  const xml = urlset('\r\n<url>\r\n  <loc>\r\n    https://a.example/crlf\r\n  </loc>\r\n</url>\r\n<url><loc>  https://a.example/c2\t</loc></url>\r\n');
  assert.deepEqual(await read(t, xml), ['https://a.example/crlf', 'https://a.example/c2']);
});

test('collectFromSitemap: ignores comments, also a commented-out <url>', async (t) => {
  const xml = urlset('<!-- c1 --><url><!-- c2 --><loc>https://a.example/a<!-- c3 --></loc></url>'
    + '<!-- <url><loc>https://a.example/commented</loc></url> --><url><loc>https://a.example/b</loc></url>');
  assert.deepEqual(await read(t, xml), ['https://a.example/a', 'https://a.example/b']);
});

test('collectFromSitemap: reads a document with a stylesheet instruction', async (t) => {
  const xml = locs('https://a.example/s1', 'https://a.example/s2')
    .replace('?>\n', '?>\n<?xml-stylesheet type="text/xsl" href="/sitemap.xsl"?>\n');
  assert.deepEqual(await read(t, xml), ['https://a.example/s1', 'https://a.example/s2']);
});

test('collectFromSitemap: reads elements with a namespace prefix', async (t) => {
  const xml = '<?xml version="1.0"?><sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">'
    + '<sm:url><sm:loc>https://a.example/p</sm:loc></sm:url><sm:url><sm:loc>https://a.example/q</sm:loc></sm:url></sm:urlset>';
  assert.deepEqual(await read(t, xml), ['https://a.example/p', 'https://a.example/q']);
});

test('collectFromSitemap: image and video locs are not pages', async (t) => {
  const xml = urlset('<url><loc>https://a.example/page</loc>'
    + '<image:image><image:loc>https://a.example/img.jpg</image:loc></image:image>'
    + '<video:video><video:content_loc>https://a.example/v.mp4</video:content_loc><video:player_loc>https://a.example/p</video:player_loc></video:video>'
    + '</url><url><loc>https://a.example/page2</loc></url>');
  assert.deepEqual(await read(t, xml), ['https://a.example/page', 'https://a.example/page2']);
});

test('collectFromSitemap: hreflang alternates are not in the list', async (t) => {
  const xml = urlset('<url><loc>https://a.example/de/x</loc>'
    + '<xhtml:link rel="alternate" hreflang="de" href="https://a.example/de/x"/>'
    + '<xhtml:link rel="alternate" hreflang="fr" href="https://a.example/fr/x"/></url>');
  assert.deepEqual(await read(t, xml), ['https://a.example/de/x']);
});

test('collectFromSitemap: returns the entries with their alternates', async (t) => {
  const xml = urlset('<url><loc>https://a.example/de/x</loc>'
    + '<xhtml:link rel="alternate" hreflang="de" href="https://a.example/de/x"/>'
    + '<xhtml:link rel="alternate" hreflang="fr" href="https://a.example/fr/x"/></url>');
  const host = await serve(t, () => ({ '/sitemap.xml': { body: xml } }));
  assert.deepEqual((await readEntries(host.origin, '/sitemap.xml', {})).entries, [{
    loc: 'https://a.example/de/x',
    alternates: [{ hreflang: 'de', href: 'https://a.example/de/x' }, { hreflang: 'fr', href: 'https://a.example/fr/x' }],
    source: 0,
  }]);
});

test('collectFromSitemap: reads a body with Content-Encoding gzip', async (t) => {
  const xml = locs('https://a.example/gz1', 'https://a.example/gz2');
  const host = await serve(t, () => ({ '/sitemap.xml': { headers: { 'Content-Encoding': 'gzip' }, body: zlib.gzipSync(xml) } }));
  assert.deepEqual(await collectFromSitemap(host.origin, '/sitemap.xml', {}), ['https://a.example/gz1', 'https://a.example/gz2']);
});

test('collectFromSitemap: reads a gzip file without Content-Encoding', async (t) => {
  const xml = locs('https://a.example/raw1', 'https://a.example/raw2');
  const host = await serve(t, () => ({ '/sitemap.xml.gz': { headers: { 'Content-Type': 'application/x-gzip' }, body: zlib.gzipSync(xml) } }));
  assert.deepEqual(await collectFromSitemap(host.origin, '/sitemap.xml.gz', {}), ['https://a.example/raw1', 'https://a.example/raw2']);
});

test('collectFromSitemap: follows a redirect', async (t) => {
  const host = await serve(t, () => ({
    '/sitemap.xml': { status: 301, headers: { Location: '/de/sitemap.xml' } },
    '/de/sitemap.xml': { body: locs('https://a.example/moved') },
  }));
  assert.deepEqual(await collectFromSitemap(host.origin, '/sitemap.xml', {}), ['https://a.example/moved']);
});

test('collectFromSitemap: sends the configured headers', async (t) => {
  const host = await serve(t, () => ({ '/sitemap.xml': { body: locs('https://a.example/h') } }));
  await collectFromSitemap(host.origin, '/sitemap.xml', { 'X-Automated-By': 'iqual/playwright-vrt', 'X-Custom': 'yes' });
  const request = host.requests.find(r => r.url === '/sitemap.xml');
  assert.equal(request?.headers['x-automated-by'], 'iqual/playwright-vrt');
  assert.equal(request?.headers['x-custom'], 'yes');
});

test('collectFromSitemap: sends credentials in the reference URL as Basic auth', async (t) => {
  const expected = `Basic ${Buffer.from('user:secret').toString('base64')}`;
  const host = await serve(t, () => ({
    '/sitemap.xml': req => (req.headers.authorization === expected ? { body: locs('https://a.example/private') } : { status: 401 }),
  }));
  const withCredentials = host.origin.replace('://', '://user:secret@');
  assert.deepEqual(await collectFromSitemap(withCredentials, '/sitemap.xml', {}), ['https://a.example/private']);
});

const rejected: [string, Reply][] = [
  ['a 404', { status: 404, body: 'Not found' }],
  ['a 204', { status: 204 }],
  ['an HTML page', { headers: { 'Content-Type': 'text/html' }, body: '<!DOCTYPE html><html><head><title>Home</title></head><body><a href="/x">x</a></body></html>' }],
  ['a 403 challenge page', { status: 403, headers: { 'Content-Type': 'text/html' }, body: '<!DOCTYPE html><html><head><script>window.challenge={};</script></head><body>Just a moment...</body></html>' }],
  ['an empty urlset', { body: urlset('') }],
  ['an empty urlset element', { body: '<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>' }],
  ['an RSS feed', { body: '<?xml version="1.0"?><rss><channel><item><link>https://a.example/r</link></item></channel></rss>' }],
  ['an empty index', { body: '<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></sitemapindex>' }],
];
for (const [name, reply] of rejected) {
  test(`collectFromSitemap: rejects ${name}`, async (t) => {
    const host = await serve(t, () => ({ '/sitemap.xml': reply }));
    await assert.rejects(collectFromSitemap(host.origin, '/sitemap.xml', {}));
  });
}

test('collectFromSitemap: rejects an index whose children all fail', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(`${origin}/missing.xml`, `${origin}/page.xml`) },
    '/page.xml': { headers: { 'Content-Type': 'text/html' }, body: '<!DOCTYPE html><html><body>Not a sitemap</body></html>' },
  }));
  await assert.rejects(collectFromSitemap(host.origin, '/sitemap.xml', {}));
});

test('collectFromSitemap: reads the children of an index in index order', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(`${origin}/1.xml`, `${origin}/2.xml`, `${origin}/3.xml`) },
    '/1.xml': { body: locs('https://a.example/1a', 'https://a.example/1b') },
    '/2.xml': { body: locs('https://a.example/2a') },
    '/3.xml': { body: locs('https://a.example/3a', 'https://a.example/3b') },
  }));
  assert.deepEqual(await collectFromSitemap(host.origin, '/sitemap.xml', {}),
    ['https://a.example/1a', 'https://a.example/1b', 'https://a.example/2a', 'https://a.example/3a', 'https://a.example/3b']);
});

test('collectFromSitemap: returns the other children when one child of an index fails', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(`${origin}/1.xml`, `${origin}/missing.xml`, `${origin}/3.xml`) },
    '/1.xml': { body: locs('https://a.example/1a') },
    '/3.xml': { body: locs('https://a.example/3a') },
  }));
  assert.deepEqual(await collectFromSitemap(host.origin, '/sitemap.xml', {}), ['https://a.example/1a', 'https://a.example/3a']);
});

test('collectFromSitemap: reads a nested index with a gzip child', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(`${origin}/inner.xml`) },
    '/inner.xml': { body: index(`${origin}/1.xml`, `${origin}/2.xml.gz`) },
    '/1.xml': { body: locs('https://a.example/1a') },
    '/2.xml.gz': { headers: { 'Content-Type': 'application/x-gzip' }, body: zlib.gzipSync(locs('https://a.example/2a', 'https://a.example/2b')) },
  }));
  assert.deepEqual(await collectFromSitemap(host.origin, '/sitemap.xml', {}), ['https://a.example/1a', 'https://a.example/2a', 'https://a.example/2b']);
});

test('collectFromSitemap: tries again after a 500', async (t) => {
  const host = await serve(t, () => ({
    '/sitemap.xml': (_req, hit) => (hit < 3 ? { status: 500 } : { body: locs('https://a.example/after-retry') }),
  }));
  assert.deepEqual(await collectFromSitemap(host.origin, '/sitemap.xml', {}), ['https://a.example/after-retry']);
  assert.equal(host.requests.length, 3);
});

test('collectFromSitemap: warns once per problem and goes on with what was read', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(`${origin}/1.xml`, `${origin}/missing.xml`, `${origin}/empty.xml`) },
    '/1.xml': { body: locs('https://a.example/1a') },
    '/empty.xml': { body: urlset('') },
  }));
  const warn = t.mock.method(console, 'warn', () => undefined);
  assert.deepEqual(await collectFromSitemap(host.origin, '/sitemap.xml', {}), ['https://a.example/1a']);
  assert.deepEqual(warn.mock.calls.map(c => c.arguments[0]), [
    `⚠️ Sitemap incomplete: ${host.origin}/missing.xml: HTTP 404`,
    `⚠️ Sitemap incomplete: ${host.origin}/empty.xml: no <url> with a <loc>`,
  ]);
});

test('collectFromSitemap: no warning when the sitemap is read completely', async (t) => {
  const warn = t.mock.method(console, 'warn', () => undefined);
  await read(t, locs('https://a.example/a'));
  assert.equal(warn.mock.callCount(), 0);
});

test('collectFromSitemap: without a URL, the error names every problem', async (t) => {
  const host = await serve(t, origin => ({
    '/sitemap.xml': { body: index(`${origin}/missing.xml`, `${origin}/page.xml`) },
    '/page.xml': { headers: { 'Content-Type': 'text/html' }, body: '<!DOCTYPE html><html><body>Not a sitemap</body></html>' },
    '/loop.xml': { body: index(`${origin}/loop.xml`) },
  }));
  await assert.rejects(collectFromSitemap(host.origin, '/sitemap.xml', {}),
    { message: `${host.origin}/missing.xml: HTTP 404; ${host.origin}/page.xml: no <urlset> or <sitemapindex>` });
  await assert.rejects(collectFromSitemap(host.origin, '/loop.xml', {}), { message: 'No URLs found in sitemap' });
});

// Tiny fixture site for the E2E tests: static HTML from test/e2e/fixtures, a generated
// /sitemap.xml and optional further sitemaps, a request log, and per-path overrides
// (redirect, destroyed socket, alternative body).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const FIXTURE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');

/**
 * @param {object} options
 * @param {Record<string, string>} options.pages     path -> fixture file name ("{{path}}" in it is the requested path)
 * @param {string[]} options.sitemap                 paths listed in /sitemap.xml (for this server's own origin)
 * @param {Record<string, string>} [options.redirects] path -> Location of a 302
 * @param {string[]} [options.destroy]               paths whose socket is destroyed without a response
 * @param {string[]} [options.challenge]             paths answered with a 403 Cloudflare challenge page
 * @param {Record<string, string>} [options.overrides] path -> fixture file served instead of pages[path]
 * @param {Record<string, number>} [options.delays]  path -> milliseconds before the response
 * @param {Record<string, [string, string][]>} [options.alternates] sitemap path -> [hreflang, path or absolute URL] of its hreflang alternates
 * @param {Record<string, string[]>} [options.sitemaps] more sitemaps: path of the sitemap -> paths it lists, like options.sitemap
 * @param {string} [options.fixtureDir]
 */
export async function startSite(options) {
  const {
    pages,
    sitemap,
    redirects = {},
    destroy = [],
    challenge = [],
    overrides = {},
    vars = {},
    delays = {},
    alternates = {},
    sitemaps = {},
    fixtureDir = FIXTURE_DIR,
  } = options;

  /** @type {{ method: string, path: string, headers: Record<string, string | string[] | undefined> }[]} */
  const requests = [];
  let origin = '';

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    const pathname = url.pathname;
    requests.push({ method: req.method || 'GET', path: pathname + url.search, headers: { ...req.headers } });
    if (delays[pathname]) await new Promise((resolve) => setTimeout(resolve, delays[pathname]));

    if (destroy.includes(pathname)) {
      req.socket.destroy();
      return;
    }

    if (challenge.includes(pathname)) {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'cf-mitigated': 'challenge', 'Cache-Control': 'no-store' });
      res.end('<!doctype html><html><body><h1>Just a moment...</h1></body></html>');
      return;
    }

    if (redirects[pathname]) {
      res.writeHead(302, { Location: redirects[pathname], 'Cache-Control': 'no-store' });
      res.end();
      return;
    }

    const listed = pathname === '/sitemap.xml' ? sitemap : sitemaps[pathname];
    if (listed) {
      const xhtml = Object.keys(alternates).length > 0 ? ' xmlns:xhtml="http://www.w3.org/1999/xhtml"' : '';
      const links = (p) => (alternates[p] || [])
        .map(([hreflang, href]) => `<xhtml:link rel="alternate" hreflang="${hreflang}" href="${href.startsWith('/') ? origin + href : href}"/>`)
        .join('');
      const body = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"${xhtml}>`,
        ...listed.map((p) => `  <url><loc>${origin}${p}</loc>${links(p)}</url>`),
        '</urlset>',
        '',
      ].join('\n');
      res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(body);
      return;
    }

    // Cacheable, like a CDN image.
    if (pathname.endsWith('.png')) {
      const image = path.join(fixtureDir, path.basename(pathname));
      if (fs.existsSync(image)) {
        const body = fs.readFileSync(image);
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': body.length, 'Cache-Control': 'max-age=3600' });
        res.end(body);
        return;
      }
    }

    const file = overrides[pathname] || pages[pathname];
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }

    // "{{name}}" in a page is replaced with vars[name]; "{{path}}" with the requested path, so one template serves many pages.
    const html = Object.entries({ path: pathname, ...vars }).reduce((text, [name, value]) => text.replaceAll(`{{${name}}}`, value), fs.readFileSync(path.join(fixtureDir, file), 'utf-8'));
    const body = Buffer.from(html, 'utf-8');
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': body.length,
      'Cache-Control': 'no-store',
    });
    res.end(body);
  });

  // No host: dual-stack listener, so "localhost" resolves to a served address over IPv4 and IPv6.
  await new Promise((resolve) => server.listen(0, resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  origin = `http://localhost:${port}`;

  return {
    port,
    origin,
    requests,
    server,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

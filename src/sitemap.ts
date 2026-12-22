/**
 * Read sitemaps: urlsets, sitemap indexes, gzip, with their hreflang alternates.
 *
 * The parser decodes no entity itself (its entity handling changed between
 * patch releases); decodeEntities does it, the same on every parser version.
 * Every request is sequential, so the result does not depend on timing.
 */

import zlib from 'node:zlib';
import { XMLParser } from 'fast-xml-parser';

export interface SitemapAlternate {
  /** Trimmed, in lower case. */
  hreflang: string;
  href: string;
}

export interface SitemapEntry {
  loc: string;
  alternates: SitemapAlternate[];
  /** Index of the sitemap in the list given to readSitemaps. */
  source: number;
}

export interface SitemapProblem {
  url: string;
  message: string;
}

export type ParsedSitemap =
  | { kind: 'urlset'; entries: { loc: string; alternates: SitemapAlternate[] }[] }
  | { kind: 'index'; children: string[] }
  | { kind: 'unknown'; reason: string };

export interface Limits {
  /** Documents read in one run. */
  documents: number;
  /** Entries after which no further document is read. */
  entries: number;
  /** Documents that could not be fetched before the rest is skipped. */
  failedDocuments: number;
  /** Size of one document, after decompression. */
  bytes: number;
}

const DEFAULT_LIMITS: Limits = {
  documents: 50,
  entries: 100_000,
  failedDocuments: 3,
  bytes: 50 * 1024 * 1024,
};

/** Time for one document: all attempts and the body. */
const SITEMAP_TIMEOUT_MS = 15_000;

export interface ReadOptions {
  headers: Record<string, string>;
  /** Hostname that gets the headers; no other host does. */
  referenceHost: string;
  timeoutMs?: number;
  limits?: Partial<Limits>;
  /** Waits before the second and the third attempt. */
  retryDelaysMs?: number[];
}

const MAX_REDIRECTS = 10;
const MAX_INDEX_DEPTH = 2;
const RETRY_DELAYS_MS = [1000, 2000];
const RETRY_STATUS = new Set([408, 413, 429, 500, 502, 503, 504, 521, 522, 524]);
const REDIRECT_STATUS = new Set([300, 301, 302, 303, 307, 308]);
/** Network errors worth another attempt; any other error (TLS, invalid header) would fail again. */
const RETRY_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'ENETUNREACH', 'EHOSTUNREACH', 'EAI_AGAIN', 'EADDRINUSE',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT', 'UND_ERR_CLOSED',
]);
/** Headers that do not follow a redirect to another host or port, as with got. */
const CREDENTIAL_HEADERS = new Set(['authorization', 'cookie']);

const ARRAY_PATHS = new Set(['urlset.url', 'urlset.url.loc', 'urlset.url.link', 'sitemapindex.sitemap', 'sitemapindex.sitemap.loc']);

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '',
  attributesGroupName: '@',
  removeNSPrefix: true,
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: true,
  processEntities: false,
  cdataPropName: '#cdata',
  isArray: (_name, jPath, _isLeaf, isAttribute) => !isAttribute && ARRAY_PATHS.has(jPath),
});

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decode the five XML entities and numeric references in one pass; anything else stays as text. */
export function decodeEntities(text: string): string {
  return text.replace(/&(amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g, (match, entity: string) => {
    if (entity[0] !== '#') return NAMED_ENTITIES[entity];
    const code = entity[1] === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
    const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return valid ? String.fromCodePoint(code) : match;
  });
}

/** Text of the first element: decoded text plus literal CDATA, trimmed. */
function textOf(value: unknown): string {
  const first = Array.isArray(value) ? value[0] : value;
  if (first === undefined || first === null) return '';
  if (typeof first !== 'object') return decodeEntities(String(first)).trim();
  const node = first as Record<string, unknown>;
  const cdata = node['#cdata'] === undefined ? [] : ([] as unknown[]).concat(node['#cdata']);
  return (decodeEntities(String(node['#text'] ?? '')) + cdata.join('')).trim();
}

function alternatesOf(links: unknown): SitemapAlternate[] {
  const alternates: SitemapAlternate[] = [];
  for (const link of Array.isArray(links) ? links : []) {
    if (!link || typeof link !== 'object') continue;
    const attributes = (link as Record<string, unknown>)['@'] as Record<string, unknown> | undefined;
    if (!attributes || typeof attributes.href !== 'string' || typeof attributes.hreflang !== 'string') continue;
    if (String(attributes.rel).trim().toLowerCase() !== 'alternate') continue;
    const href = decodeEntities(attributes.href).trim();
    const hreflang = attributes.hreflang.trim().toLowerCase();
    if (href && hreflang) alternates.push({ hreflang, href });
  }
  return alternates;
}

/**
 * Whether the document has the closing tag of `root`. A document that was cut
 * off has none; text after the tag does not matter, the parser ignores it.
 */
function rootClosed(xml: string, root: string): boolean {
  return new RegExp(`</(?:[^\\s<>/:]+:)?${root}\\s*>`).test(xml);
}

/** Parse one sitemap document. Never throws. */
export function parseSitemap(xml: string): ParsedSitemap {
  let doc: any;
  try {
    doc = parser.parse(xml);
  } catch (error) {
    return { kind: 'unknown', reason: `not XML (${error instanceof Error ? error.message : error})` };
  }

  const urls = doc?.urlset?.url;
  const sitemaps = doc?.sitemapindex?.sitemap;
  // The parser accepts a document that was cut off, such as a gzip stream that ends early.
  if (Array.isArray(urls) && !rootClosed(xml, 'urlset')) return { kind: 'unknown', reason: 'document ends before </urlset>' };
  if (Array.isArray(sitemaps) && !rootClosed(xml, 'sitemapindex')) return { kind: 'unknown', reason: 'document ends before </sitemapindex>' };

  if (Array.isArray(urls)) {
    const entries: { loc: string; alternates: SitemapAlternate[] }[] = [];
    for (const url of urls) {
      // An empty <url/> parses to a string.
      if (!url || typeof url !== 'object') continue;
      const loc = textOf(url.loc);
      if (loc) entries.push({ loc, alternates: alternatesOf(url.link) });
    }
    return entries.length > 0 ? { kind: 'urlset', entries } : { kind: 'unknown', reason: 'no <url> with a <loc>' };
  }

  if (Array.isArray(sitemaps)) {
    const children = sitemaps.map(s => (s && typeof s === 'object' ? textOf(s.loc) : '')).filter(Boolean);
    return children.length > 0 ? { kind: 'index', children } : { kind: 'unknown', reason: 'empty sitemap index' };
  }

  if (doc?.urlset !== undefined) return { kind: 'unknown', reason: 'no <url> with a <loc>' };
  if (doc?.sitemapindex !== undefined) return { kind: 'unknown', reason: 'empty sitemap index' };
  return { kind: 'unknown', reason: 'no <urlset> or <sitemapindex>' };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function isTimeout(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
}

function tooLarge(bytes: number): Error {
  const mb = bytes / 1024 / 1024;
  return new Error(`larger than ${Number.isInteger(mb) ? `${mb} MB` : `${bytes} bytes`}`);
}

/** The body as UTF-8 text, read as a stream up to `maxBytes`; a gzip body is unpacked with the same cap. */
async function readBody(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get('content-length'));
  if (declared > maxBytes && !response.headers.get('content-encoding')) {
    await response.body?.cancel();
    throw tooLarge(maxBytes);
  }

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body?.getReader();
  for (let chunk = await reader?.read(); chunk && !chunk.done; chunk = await reader?.read()) {
    size += chunk.value.length;
    if (size > maxBytes) {
      await reader?.cancel();
      throw tooLarge(maxBytes);
    }
    chunks.push(chunk.value);
  }

  let body = Buffer.concat(chunks);
  if (body.length > 2 && body[0] === 0x1f && body[1] === 0x8b) {
    try {
      body = zlib.gunzipSync(body, { maxOutputLength: maxBytes });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge(maxBytes);
      throw new Error(`gzip: ${error instanceof Error ? error.message : error}`);
    }
  }
  return body.toString('utf-8');
}

/** Credentials in a URL as a Basic Authorization value; fetch refuses such a URL, got sent them. */
function basicAuth(url: URL): string | undefined {
  if (!url.username && !url.password) return undefined;
  const decode = (part: string) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  };
  return `Basic ${Buffer.from(`${decode(url.username)}:${decode(url.password)}`).toString('base64')}`;
}

/** The URL without user name and password, for requests and messages. */
function withoutCredentials(url: string): string {
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return url;
    parsed.username = '';
    parsed.password = '';
    return parsed.toString();
  } catch {
    return url;
  }
}

/** The headers for one request: none for another host, no credentials once a redirect changed the host or port. */
function headersFor(url: URL, options: ReadOptions, auth: string | undefined, withCredentials: boolean): Record<string, string> {
  if (url.hostname !== options.referenceHost) return {};
  const headers = { ...options.headers };
  const names = Object.keys(headers).map(name => name.toLowerCase());
  if (auth && !names.includes('authorization')) headers.Authorization = auth;
  if (!withCredentials) {
    for (const name of Object.keys(headers)) if (CREDENTIAL_HEADERS.has(name.toLowerCase())) delete headers[name];
  }
  return headers;
}

/** GET that follows redirects by hand, so the headers reach the reference host only. */
async function request(url: string, options: ReadOptions, signal: AbortSignal): Promise<Response> {
  let current = new URL(url);
  const auth = basicAuth(current);
  let withCredentials = true;
  for (let redirects = 0; ; redirects++) {
    current = new URL(withoutCredentials(current.toString()));
    const headers = headersFor(current, options, auth, withCredentials);
    const response = await fetch(current, { headers, redirect: 'manual', signal });
    const location = response.headers.get('location');
    if (!REDIRECT_STATUS.has(response.status) || !location) return response;
    await response.body?.cancel();
    if (redirects === MAX_REDIRECTS) throw new Error(`more than ${MAX_REDIRECTS} redirects`);
    // fetch reads header bytes as Latin-1; got read a raw UTF-8 Location as UTF-8.
    const next = httpUrl(Buffer.from(location, 'latin1').toString('utf-8'), current.toString());
    if (!next) throw new Error(`redirect to ${location} is not followed`);
    const target = new URL(next);
    if (target.hostname !== current.hostname || target.port !== current.port) withCredentials = false;
    current = target;
  }
}

/** Seconds or an HTTP date, in milliseconds from now. */
function retryAfterMs(header: string | null): number {
  if (!header) return 0;
  const ms = /^\d+$/.test(header.trim()) ? Number(header.trim()) * 1000 : Date.parse(header) - Date.now();
  return Number.isFinite(ms) ? ms : 0;
}

type ErrorCause = { code?: string; message?: string; errors?: { code?: string }[] };

function networkMessage(error: unknown): string {
  const cause = (error as { cause?: ErrorCause }).cause;
  return cause?.code || cause?.message || (error instanceof Error ? error.message : String(error));
}

function isNetworkError(error: unknown): boolean {
  const cause = (error as { cause?: ErrorCause }).cause;
  const code = cause?.code ?? cause?.errors?.[0]?.code;
  return code !== undefined && RETRY_CODES.has(code);
}

/** One document as text. Throws with a short reason. */
async function fetchDocument(url: string, options: ReadOptions, timeoutMs: number, maxBytes: number): Promise<string> {
  const delays = options.retryDelaysMs ?? RETRY_DELAYS_MS;
  const deadline = Date.now() + timeoutMs;
  const timedOut = `timed out after ${timeoutMs} ms`;

  for (let attempt = 0; ; attempt++) {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error(timedOut);
    let failure: string;
    let wait = delays[attempt] ?? 0;
    let retry: boolean;

    try {
      const response = await request(url, options, AbortSignal.timeout(left));
      if (response.status === 200) return await readBody(response, maxBytes);
      await response.body?.cancel();
      failure = `HTTP ${response.status}`;
      retry = RETRY_STATUS.has(response.status);
      if (retry) wait = Math.max(wait, retryAfterMs(response.headers.get('retry-after')));
    } catch (error) {
      if (isTimeout(error)) throw new Error(timedOut);
      failure = networkMessage(error);
      retry = isNetworkError(error);
    }

    if (!retry || attempt >= delays.length) throw new Error(failure);
    if (Date.now() + wait >= deadline) throw new Error(`${failure}, no time left to try again`);
    await sleep(wait);
  }
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/**
 * The entries of the sitemaps at `urls`, in list order; an index is replaced
 * by its children in index order. A document that cannot be read becomes a
 * problem and the rest is read. Never throws.
 */
export async function readSitemaps(urls: string[], options: ReadOptions): Promise<{ entries: SitemapEntry[]; problems: SitemapProblem[] }> {
  const limits = { ...DEFAULT_LIMITS, ...options.limits };
  const timeoutMs = options.timeoutMs ?? SITEMAP_TIMEOUT_MS;
  const entries: SitemapEntry[] = [];
  const problems: SitemapProblem[] = [];
  const seen = new Set<string>();
  // Failures and skipped documents are counted per sitemap of the list.
  let failed = 0;
  let skipped: { count: number; url: string; reason: string } | undefined;

  function limitReached(): string | undefined {
    if (failed >= limits.failedDocuments) return `${plural(failed, 'sitemap')} failed`;
    if (entries.length >= limits.entries) return `limit of ${limits.entries} URLs reached`;
    if (seen.size >= limits.documents) return `limit of ${limits.documents} sitemaps reached`;
    return undefined;
  }

  async function read(url: string, depth: number, source: number, parent: string): Promise<void> {
    if (seen.has(url)) return;
    const limit = limitReached();
    if (limit && depth === 0) {
      // A sitemap of the list that the ones before it left no room for.
      problem(url, `not read (${limit})`);
      return;
    }
    if (limit) {
      skipped ??= { count: 0, url: parent, reason: limit };
      skipped.count++;
      return;
    }
    seen.add(url);

    let parsed: ParsedSitemap;
    try {
      parsed = parseSitemap(await fetchDocument(url, options, timeoutMs, limits.bytes));
    } catch (error) {
      failed++;
      problem(url, error instanceof Error ? error.message : String(error));
      return;
    }

    if (parsed.kind === 'urlset') {
      for (const entry of parsed.entries) entries.push({ ...entry, source });
    } else if (parsed.kind === 'unknown') {
      problem(url, parsed.reason);
    } else if (depth >= MAX_INDEX_DEPTH) {
      problem(url, `sitemap index nested deeper than ${MAX_INDEX_DEPTH} levels`);
    } else {
      for (const child of parsed.children) {
        const resolved = httpUrl(child, url);
        if (resolved) await read(resolved, depth + 1, source, url);
        else problem(child, 'not an http or https URL');
      }
    }
  }

  function problem(url: string, message: string): void {
    problems.push({ url: withoutCredentials(url), message });
  }

  function reportSkipped(): void {
    if (skipped) problem(skipped.url, `${plural(skipped.count, 'more sitemap')} not read (${skipped.reason})`);
  }

  for (const [source, url] of urls.entries()) {
    failed = 0;
    skipped = undefined;
    const resolved = httpUrl(url);
    if (resolved) await read(resolved, 0, source, resolved);
    else problem(url, 'not an http or https URL');
    reportSkipped();
  }
  return { entries, problems };
}

function httpUrl(url: string, base?: string): string | undefined {
  try {
    const parsed = new URL(url, base);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? parsed.toString() : undefined;
  } catch {
    return undefined;
  }
}

#!/usr/bin/env node

import * as fs from 'fs';
import { chromium } from 'playwright';
import type { VRTConfig } from './config.js';
import { selectWithLanguages, type LanguageEntry, type LanguageStat } from './languages.js';
import { readSitemaps, type SitemapEntry, type SitemapProblem } from './sitemap.js';
import { countCandidates, extraPathsWarning, type SectionStat, type SelectionStrategy } from './select.js';

export interface URLCollectionResult {
  urls: string[];
  source: 'sitemap' | 'crawl';
  total: number;
  filtered: number;
  strategy: SelectionStrategy;
  sections: SectionStat[];
  /** URLs and picks per language, main language first; only on a site in several languages. */
  languages?: LanguageStat[];
  /** The sitemaps that could not be read, "<url>: <reason>"; only when the run went on with the others. */
  notRead?: string[];
}

/** What the sitemaps returned, and what could not be read, "<url>: <reason>". */
export interface SitemapRead {
  entries: SitemapEntry[];
  notRead: string[];
}

export async function collectURLs(config: VRTConfig): Promise<URLCollectionResult> {
  let entries: LanguageEntry[];
  let source: 'sitemap' | 'crawl' = 'sitemap';
  let notRead: string[] = [];
  const headers = config.extraHTTPHeaders || {};

  // Try sitemap first
  try {
    ({ entries, notRead } = await collectFromSitemap(config.referenceUrl, config.sitemapPath || '/sitemap.xml', headers));
  } catch (error) {
    console.warn(`⚠️ Sitemap fetch failed (${error instanceof Error ? error.message : error}), falling back to crawler`);
    // Fallback to crawling; crawled URLs have no alternates.
    const urls = await crawlWebsite(config.referenceUrl, config.crawlOptions, headers);
    entries = urls.map(loc => ({ loc, alternates: [], source: 0 }));
    source = 'crawl';
  }

  // Filter and pick up to maxUrls, per language on a site in several languages.
  const selection = selectWithLanguages(entries, config);
  for (const warning of selection.warnings) console.warn(warning);
  const warning = extraPathsWarning(selection.sections, config.maxUrls || 25);
  if (warning) console.warn(warning);

  return {
    urls: selection.urls,
    source,
    total: selection.total,
    filtered: countCandidates(selection.sections),
    strategy: selection.strategy,
    sections: selection.sections,
    ...(selection.languages ? { languages: selection.languages } : {}),
    ...(notRead.length > 0 ? { notRead } : {}),
  };
}

/**
 * The entries of the sitemaps with their hreflang alternates, in list order;
 * each path is resolved against the reference URL. Throws when no entry can be read.
 */
export async function collectFromSitemap(baseUrl: string, sitemapPath: string | string[], headers: Record<string, string>): Promise<SitemapRead> {
  const sitemapUrls = Array.isArray(sitemapPath)
    // Without the fragment, so that a sitemap listed twice is read once.
    ? sitemapPath.map(p => Object.assign(new URL(p, baseUrl), { hash: '' }).toString())
    : [new URL(sitemapPath, baseUrl).toString()];
  const { entries, problems } = await readSitemaps(sitemapUrls, { headers, referenceHost: new URL(baseUrl).hostname });

  if (entries.length === 0) {
    throw new Error(problems.length > 0 ? problems.map(describeProblem).join('; ') : 'No URLs found in sitemap');
  }
  // The run goes on with what was read.
  const notRead = problems.map(describeProblem);
  for (const text of notRead) console.warn(`⚠️ Sitemap incomplete: ${text}`);

  return { entries, notRead };
}

/** The longest problem text; the rest is cut. */
const MAX_PROBLEM_LENGTH = 300;

/** "<url>: <message>" on one line, as the URL can be any text taken from a sitemap. */
function describeProblem(problem: SitemapProblem): string {
  const text = `${problem.url}: ${problem.message}`.replace(/\s+/g, ' ').trim();
  return text.length > MAX_PROBLEM_LENGTH ? `${text.slice(0, MAX_PROBLEM_LENGTH - 1)}…` : text;
}

async function crawlWebsite(
  baseUrl: string,
  options?: VRTConfig['crawlOptions'],
  headers?: Record<string, string>,
): Promise<string[]> {
  const urls = new Set<string>();

  console.log('   Using crawler (homepage links only)...');

  const browser = await chromium.launch({ headless: true });
  // The crawler only visits the reference host.
  const page = await browser.newPage({ extraHTTPHeaders: headers });

  const baseUrlObj = new URL(baseUrl);

  try {
    // Visit the homepage
    await page.goto(baseUrl, {
      waitUntil: 'load',
      timeout: 30000
    });
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => undefined);

    // Add the homepage itself, by adding the current page URL
    urls.add(page.url());

    // Extract all links from the page
    const links = await page.evaluate(() => {
      // @ts-ignore - runs in browser context
      const anchors = Array.from(document.querySelectorAll('a[href]'));
      // @ts-ignore - runs in browser context
      return anchors.map(a => (a as HTMLAnchorElement).href);
    });

    // Filter links to same domain and add to set
    for (const link of links) {
      try {
        const linkUrl = new URL(link);

        // Only include links from the same domain
        if (linkUrl.hostname === baseUrlObj.hostname) {
          // Normalize URL (remove hash)
          linkUrl.hash = '';
          const normalizedUrl = linkUrl.toString();

          if (options?.removeTrailingSlash) {
            // Remove trailing slash for consistency (except for root)
            const cleanUrl = normalizedUrl.endsWith('/') && normalizedUrl !== baseUrl + '/'
              ? normalizedUrl.slice(0, -1)
              : normalizedUrl;
            urls.add(cleanUrl);
          } else {
            urls.add(normalizedUrl);
          }
        }
      } catch {
        // Skip invalid URLs
      }
    }

    console.log(`   Found ${urls.size} URLs from homepage`);

  } catch (error) {
    console.error('   Crawler error:', error instanceof Error ? error.message : error);
    // At minimum, return the base URL
    urls.add(baseUrl);
  } finally {
    await browser.close();
  }

  return Array.from(urls);
}

export function saveURLs(urls: string[], filepath: string): void {
  const content = JSON.stringify(urls, null, 2);
  fs.writeFileSync(filepath, content, 'utf-8');
}

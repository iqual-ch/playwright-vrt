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
}

export async function collectURLs(config: VRTConfig): Promise<URLCollectionResult> {
  let entries: LanguageEntry[];
  let source: 'sitemap' | 'crawl' = 'sitemap';
  const headers = config.extraHTTPHeaders || {};

  // Try sitemap first
  try {
    entries = await collectFromSitemap(config.referenceUrl, config.sitemapPath || '/sitemap.xml', headers);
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
  };
}

/** The entries of the sitemap with their hreflang alternates; throws when no entry can be read. */
export async function collectFromSitemap(baseUrl: string, sitemapPath: string, headers: Record<string, string>): Promise<SitemapEntry[]> {
  const sitemapUrl = new URL(sitemapPath, baseUrl).toString();
  const { entries, problems } = await readSitemaps([sitemapUrl], { headers, referenceHost: new URL(baseUrl).hostname });

  if (entries.length === 0) {
    throw new Error(problems.length > 0 ? problems.map(describeProblem).join('; ') : 'No URLs found in sitemap');
  }
  // The run goes on with what was read.
  for (const problem of problems) console.warn(`⚠️ Sitemap incomplete: ${describeProblem(problem)}`);

  return entries;
}

function describeProblem(problem: SitemapProblem): string {
  return `${problem.url}: ${problem.message}`;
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

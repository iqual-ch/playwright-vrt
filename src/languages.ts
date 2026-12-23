/**
 * Split maxUrls between the languages of a site, for sectionRotation.
 *
 * The candidates are the sitemap URLs (<loc>) and, after them, their
 * hreflang alternates on the reference host. A URL belongs to the language
 * of its first path segment if that is a language code, else to the
 * hreflang that names it, else to the one language that hreflang gives to
 * unprefixed URLs, else to the main language. A site with URLs in
 * one language only is selected exactly as by selectWithExtraPaths. On a
 * site in several languages each language gets a share of the slots, about
 * 6 to 1 for the main language, and sectionRotation picks inside each
 * language. Everything follows the order of the input, so the result does
 * not depend on locale, time or timing.
 */

import type { VRTConfig } from './config.js';
import { filterURLs } from './filter.js';
import type { SitemapEntry } from './sitemap.js';
import {
  DEFAULT_LANGUAGES,
  groupBySection,
  resolvePaths,
  selectURLs,
  selectWithExtraPaths,
  type SectionStat,
  type Selection,
} from './select.js';

/** Slots of the main language for each slot of another language. */
export const MAIN_LANGUAGE_WEIGHT = 6;

/** Name of the language of URLs without a language prefix or hreflang. */
export const NO_PREFIX = '(no prefix)';

/** The input of the selection: a sitemap entry, or a crawled URL without alternates. */
export type LanguageEntry = Pick<SitemapEntry, 'loc' | 'alternates' | 'source'>;

export interface LanguageStat {
  language: string;
  /** Candidates of this language after include/exclude. */
  total: number;
  picked: number;
}

export interface LanguageSelection extends Selection {
  /**
   * URLs in the source before include/exclude: the <loc> entries, and when
   * the languages are used, the distinct same-host alternates that are not
   * a <loc>.
   */
  total: number;
  /** Main language first; only on a site with two or more languages. */
  languages?: LanguageStat[];
  warnings: string[];
}

interface Candidate {
  url: string;
  /** A <loc> of the sitemap, not an alternate. */
  loc: boolean;
  /** Language code, or '' for a URL without a language. */
  label: string;
}

/**
 * Slots per language when the <loc> URLs do not fit into the budget:
 * main language first, then each other language. Every other language gets
 * the same share; if the share rounds down to 0, each gets one slot in turn
 * as long as one slot stays for the main language.
 */
export function languageQuotas(budget: number, others: number): number[] {
  const share = Math.floor(budget / (MAIN_LANGUAGE_WEIGHT + others));
  const quotas: number[] = [];
  let used = 0;
  for (let i = 0; i < others; i++) {
    const quota = share > 0 ? share : (used < budget - 1 ? 1 : 0);
    quotas.push(quota);
    used += quota;
  }
  return [Math.max(0, budget - used), ...quotas];
}

export function selectWithLanguages(entries: LanguageEntry[], config: VRTConfig): LanguageSelection {
  const referenceUrl = config.referenceUrl;
  const include = config.include || ['*'];
  const exclude = config.exclude || [];
  const maxUrls = config.maxUrls || 25;
  const strategy = config.selection || 'sectionRotation';
  const extra = resolvePaths(config.extraPaths || [], referenceUrl);
  const locs = Array.from(new Set(filterURLs(entries.map(e => e.loc), referenceUrl, include, exclude)));

  // The selection of 0.8: <loc> URLs only, alternates unused.
  const asBefore = (warnings: string[] = []): LanguageSelection => ({
    ...selectWithExtraPaths(locs, extra, maxUrls, strategy),
    total: entries.length,
    warnings,
  });
  if (strategy !== 'sectionRotation' || config.languages === 'off') return asBefore();

  const extras = selectWithExtraPaths([], extra, maxUrls);
  const budget = maxUrls - extras.urls.length;
  // The extra paths take every slot: nothing to split.
  if (budget <= 0) return asBefore();

  const host = new URL(referenceUrl).hostname;
  const extraKeys = new Set(extras.urls.map(urlKey));
  const candidates = candidatesOf(entries, locs, host, include, exclude, referenceUrl)
    .filter(c => !extraKeys.has(urlKey(c.url)));

  const warnings: string[] = [];
  const main = mainLanguageOf(entries, candidates, config.mainLanguage, warnings);
  const pools = poolsOf(candidates, main);
  if (Array.from(pools.values()).filter(pool => pool.length > 0).length < 2) return asBefore(warnings);

  // Main language first, then the others, largest first (ties: first appearance).
  const firstSeen = Array.from(pools.keys());
  const others = firstSeen
    .filter(l => l !== main)
    .sort((a, b) => pools.get(b)!.length - pools.get(a)!.length || firstSeen.indexOf(a) - firstSeen.indexOf(b));
  const order = [main, ...others];
  const picked = pickPerLanguage(order, order.map(l => pools.get(l)!), budget);

  const languages = order.map(l => ({
    language: displayName(l),
    total: pools.get(l)!.length,
    picked: pools.get(l)!.filter(c => picked.has(c.url)).length,
  }));
  const missing = languages.filter(l => l.total > 0 && l.picked === 0).map(l => l.language);
  if (missing.length > 0) {
    warnings.push(`⚠️ maxUrls (${maxUrls}) leaves no slot for: ${missing.join(', ')}. Raise maxUrls to test ${missing.length === 1 ? 'it' : 'them'}.`);
  }

  return {
    strategy,
    urls: [...extras.urls, ...candidates.filter(c => picked.has(c.url)).map(c => c.url)],
    sections: [...extras.sections, ...sectionRows(order, pools, picked)],
    total: entries.length + countOwnAlternates(entries, host),
    languages,
    warnings,
  };
}

/**
 * The <loc> URLs, then the alternates on the reference host by first
 * appearance, each with its language. The language is the first path
 * segment if that is a language code, else the hreflang that names the URL.
 * URLs without either take the one code that names unprefixed URLs, if
 * there is exactly one: a site that writes hreflang on its translated pages
 * only is still one language.
 */
function candidatesOf(
  entries: LanguageEntry[], locs: string[], host: string, include: string[], exclude: string[], referenceUrl: string,
): Candidate[] {
  const codes = new Set(DEFAULT_LANGUAGES);
  // First hreflang that names a URL; a later one does not change it.
  const named = new Map<string, string>();
  const seen = new Set(locs.map(urlKey));
  // Each translation often lists all translations: drop repeats before the pattern matching.
  const hrefs = new Set<string>();
  for (const entry of entries) {
    for (const alternate of entry.alternates) {
      const hreflang = alternate.hreflang.toLowerCase();
      if (hreflang === 'x-default' || hostnameOf(alternate.href) !== host) continue;
      codes.add(hreflang);
      codes.add(hreflang.split('-')[0]);
      const key = urlKey(alternate.href);
      if (!named.has(key)) named.set(key, hreflang);
      if (!seen.has(key)) hrefs.add(alternate.href);
    }
  }
  const added = filterURLs(Array.from(hrefs), referenceUrl, include, exclude).filter(url => {
    const key = urlKey(url);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  const all = [...locs.map(url => ({ url, loc: true })), ...added.map(url => ({ url, loc: false }))];
  const prefixed = (url: string) => codes.has(firstSegment(url));
  const unprefixedCodes = new Set(all.filter(c => !prefixed(c.url)).map(c => named.get(urlKey(c.url))).filter((l): l is string => l !== undefined));
  const fallback = unprefixedCodes.size === 1 ? Array.from(unprefixedCodes)[0] : '';
  return all.map(c => ({
    ...c,
    label: prefixed(c.url) ? firstSegment(c.url) : named.get(urlKey(c.url)) ?? fallback,
  }));
}

/**
 * mainLanguage if it names a language of the candidates, or the unprefixed
 * URLs when they are the detected main language; else the detected one,
 * with a warning.
 */
function mainLanguageOf(entries: LanguageEntry[], candidates: Candidate[], mainLanguage: string | undefined, warnings: string[]): string {
  const detected = detectMainLanguage(entries, candidates);
  if (mainLanguage === undefined) return detected;
  const wanted = mainLanguage.toLowerCase();
  const known = candidates.some(c => c.label === wanted) || (detected === '' && candidates.some(c => c.label === ''));
  if (known) return wanted;
  const found = Array.from(poolsOf(candidates, detected)).filter(([, pool]) => pool.length > 0).map(([l]) => displayName(l)).join(', ') || 'none';
  warnings.push(`⚠️ mainLanguage "${mainLanguage}" has no URLs (languages found: ${found}); using ${displayName(detected)}`);
  return detected;
}

/** The picked URLs; `order` and `pools` are in the order of the slots, main language first. */
function pickPerLanguage(order: string[], pools: Candidate[][], budget: number): Set<string> {
  const picked = new Set<string>();
  const others = pools.slice(1).map((_, i) => i + 1);
  const pick = (urls: string[], slots: number, language: string) => {
    if (slots > 0) selectURLs(urls, slots, 'sectionRotation', languagesOf(language)).urls.forEach(url => picked.add(url));
  };

  const locCount = sum(pools.map(pool => pool.filter(c => c.loc).length));
  if (locCount <= budget) {
    // The sitemap fits: all of it stays, and the free slots go to the alternates.
    for (const pool of pools) for (const c of pool) if (c.loc) picked.add(c.url);
    const rest = pools.map(pool => pool.filter(c => !c.loc).map(c => c.url));
    // Others in order, then main.
    const slots = roundRobin(budget - locCount, pools.map(() => 0), rest.map(r => r.length), [...others, 0]);
    order.forEach((l, i) => pick(rest[i], slots[i], l));
  } else {
    const sizes = pools.map(pool => pool.length);
    const slots = languageQuotas(budget, others.length).map((quota, i) => Math.min(quota, sizes[i]));
    // Unused slots go to the main language first, then to the others in turn.
    let left = budget - sum(slots);
    const toMain = Math.min(left, sizes[0] - slots[0]);
    slots[0] += toMain;
    left -= toMain;
    const filled = roundRobin(left, slots, sizes, others);
    pools.forEach((pool, i) => pick(pool.map(c => c.url), filled[i], order[i]));
  }
  return picked;
}

/** Section rows language by language, main first; rows of the same name are added up. */
function sectionRows(order: string[], pools: Map<string, Candidate[]>, picked: Set<string>): SectionStat[] {
  const rows = new Map<string, SectionStat>();
  for (const l of order) {
    for (const e of groupBySection(pools.get(l)!.map(c => c.url), languagesOf(l))) {
      if (!rows.has(e.section)) rows.set(e.section, { section: e.section, total: 0, picked: 0 });
      const row = rows.get(e.section)!;
      row.total++;
      if (picked.has(e.url)) row.picked++;
    }
  }
  return Array.from(rows.values());
}

/**
 * The language with the most <loc> candidates of the first sitemap that
 * returned entries ('' counts as a language; ties: first appearance). Without
 * such a candidate, the language with the most candidates.
 */
function detectMainLanguage(entries: LanguageEntry[], candidates: Candidate[]): string {
  let first = Infinity;
  for (const e of entries) first = Math.min(first, e.source);
  const firstLocs = new Set(entries.filter(e => e.source === first).map(e => urlKey(e.loc)));
  const fromFirst = candidates.filter(c => c.loc && firstLocs.has(urlKey(c.url)));
  return mostFrequent((fromFirst.length > 0 ? fromFirst : candidates).map(c => c.label));
}

function mostFrequent(labels: string[]): string {
  const counts = new Map<string, number>();
  for (const l of labels) counts.set(l, (counts.get(l) ?? 0) + 1);
  let best = '';
  let bestCount = 0;
  for (const [l, n] of counts) {
    if (n > bestCount) {
      best = l;
      bestCount = n;
    }
  }
  return best;
}

/** Candidates per language, main language first; URLs without a language join the main language. */
function poolsOf(candidates: Candidate[], main: string): Map<string, Candidate[]> {
  const pools = new Map<string, Candidate[]>([[main, []]]);
  for (const c of candidates) {
    const l = c.label === '' ? main : c.label;
    if (!pools.has(l)) pools.set(l, []);
    pools.get(l)!.push(c);
  }
  return pools;
}

/** Give `free` slots one per round to the languages in `turns` that still have URLs left. */
function roundRobin(free: number, slots: number[], sizes: number[], turns: number[]): number[] {
  const result = [...slots];
  let left = free;
  for (let any = true; left > 0 && any;) {
    any = false;
    for (const i of turns) {
      if (left > 0 && result[i] < sizes[i]) {
        result[i]++;
        left--;
        any = true;
      }
    }
  }
  return result;
}

/** Distinct alternates on the reference host (x-default aside) that are not a <loc>. */
function countOwnAlternates(entries: LanguageEntry[], host: string): number {
  const locKeys = new Set(entries.map(e => urlKey(e.loc)));
  const keys = new Set<string>();
  for (const e of entries) {
    for (const a of e.alternates) {
      if (a.hreflang.toLowerCase() === 'x-default' || hostnameOf(a.href) !== host) continue;
      const key = urlKey(a.href);
      if (!locKeys.has(key)) keys.add(key);
    }
  }
  return keys.size;
}

function languagesOf(language: string): string[] {
  return language === '' ? DEFAULT_LANGUAGES : [...DEFAULT_LANGUAGES, language];
}

function displayName(language: string): string {
  return language === '' ? NO_PREFIX : language;
}

function sum(values: number[]): number {
  return values.reduce((n, v) => n + v, 0);
}

function hostnameOf(url: string): string | undefined {
  try {
    return new URL(url).hostname;
  } catch {
    return undefined;
  }
}

function firstSegment(url: string): string {
  try {
    return new URL(url).pathname.split('/').filter(Boolean)[0]?.toLowerCase() ?? '';
  } catch {
    return '';
  }
}

/** Comparison key, the same as in select.ts: host, path without trailing slash, query. */
function urlKey(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname.replace(/\/+$/, '') || '/'}${u.search}`;
  } catch {
    return url;
  }
}

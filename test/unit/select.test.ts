import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  countCandidates,
  extraPathsWarning,
  groupBySection,
  selectListedPaths,
  selectURLs,
  selectWithExtraPaths,
  resolvePaths,
  EXTRA_PATHS_SECTION,
  LISTED_PATHS_SECTION,
  ROOT_SECTION,
  SINGLE_PAGES_SECTION,
} from '../../src/select.js';
import { mergeConfig, validateConfig } from '../../src/config.js';
import { selectionLines, selectionSentence } from '../../src/runner.js';

const host = 'https://www.example.com';
const u = (p: string) => `${host}${p}`;

/** One large section first in the sitemap, then several small ones. */
function bigFirstSitemap(): string[] {
  const urls = [u('/de')];
  urls.push(u('/de/products'));
  for (let i = 1; i <= 40; i++) urls.push(u(`/de/products/item-${i}`));
  for (const section of ['news', 'jobs', 'about', 'services', 'events']) {
    urls.push(u(`/de/${section}`));
    for (let i = 1; i <= 5; i++) urls.push(u(`/de/${section}/page-${i}`));
  }
  urls.push(u('/de/contact'), u('/de/imprint'), u('/de/privacy'));
  return urls;
}

test('groupBySection strips language prefixes and groups by first segment', () => {
  const entries = groupBySection([
    u('/'), u('/fr'), u('/de/news'), u('/de/news/a'), u('/fr/news/b'), u('/de/news/a/b'),
  ]);
  assert.deepEqual(entries.map(e => [e.section, e.depth]), [
    [ROOT_SECTION, 0], [ROOT_SECTION, 0], ['/news', 1], ['/news', 2], ['/news', 2], ['/news', 3],
  ]);
});

test('groupBySection: a two-letter segment is only a language when listed', () => {
  const entries = groupBySection([u('/ch/shop'), u('/ch/shop/x'), u('/es/a/b')], ['de', 'es']);
  assert.deepEqual(entries.map(e => e.section), ['/ch', '/ch', '/a']);
});

test('groupBySection: single top-level pages share one group', () => {
  const entries = groupBySection([u('/contact'), u('/imprint'), u('/news'), u('/news/a'), u('/faq/x')]);
  assert.deepEqual(entries.map(e => e.section), [
    SINGLE_PAGES_SECTION, SINGLE_PAGES_SECTION, '/news', '/news', '/faq',
  ]);
});

test('sectionRotation covers every section when one section comes first', () => {
  const selection = selectURLs(bigFirstSitemap(), 25);
  const bySection = new Map(selection.sections.map(s => [s.section, s]));
  assert.equal(selection.urls.length, 25);
  for (const section of ['/news', '/jobs', '/about', '/services', '/events', '/products', SINGLE_PAGES_SECTION]) {
    assert.ok(bySection.get(section)!.picked >= 1, `${section} not picked`);
  }
  assert.equal(bySection.get(ROOT_SECTION)!.picked, 1);
  assert.ok(bySection.get('/products')!.picked <= 4);
  assert.ok(selection.urls.includes(u('/de/news')), 'index page picked first');
});

test('sectionRotation: the worked example in the README', () => {
  const urls = [
    '/de', '/fr', '/de/products', '/de/products/chairs', '/de/products/chairs/oak', '/de/products/tables',
    '/de/news/2026/launch', '/de/news', '/de/news/award', '/de/kontakt', '/fr/contact', '/de/imprint',
  ].map(u);
  const selection = selectURLs(urls, 6);
  // Roots, then one URL per section, largest first; inside a section the lowest depth first, so /de/news before /de/news/2026/launch.
  assert.deepEqual(selection.urls, ['/de', '/fr', '/de/products', '/de/products/chairs', '/de/news', '/de/kontakt'].map(u));
  assert.deepEqual(selection.sections, [
    { section: ROOT_SECTION, total: 2, picked: 2 },
    { section: '/products', total: 4, picked: 2 },
    { section: '/news', total: 3, picked: 1 },
    { section: SINGLE_PAGES_SECTION, total: 3, picked: 1 },
  ]);
  assert.deepEqual(selectURLs(urls, 6, 'ordered').urls, urls.slice(0, 6));
});

test('sectionRotation: the largest section gets a round first, ties go to the first in the sitemap', () => {
  // /c is the largest section but appears last; /b and /a tie.
  const urls = ['/', '/b/1', '/b/2', '/a/1', '/a/2', '/c/1', '/c/2', '/c/3'].map(u);
  assert.deepEqual(selectURLs(urls, 2).urls, ['/', '/c/1'].map(u));
  assert.deepEqual(selectURLs(urls, 3).urls, ['/', '/b/1', '/c/1'].map(u));
});

test('ordered keeps the first maxUrls entries', () => {
  const urls = bigFirstSitemap();
  assert.deepEqual(selectURLs(urls, 25, 'ordered').urls, urls.slice(0, 25));
});

test('reverse keeps the last maxUrls entries in sitemap order', () => {
  const urls = bigFirstSitemap();
  assert.deepEqual(selectURLs(urls, 10, 'reverse').urls, urls.slice(-10));
});

test('selection is returned in sitemap order', () => {
  const urls = bigFirstSitemap();
  const picked = selectURLs(urls, 25).urls;
  const positions = picked.map(p => urls.indexOf(p));
  assert.deepEqual(positions, [...positions].sort((a, b) => a - b));
});

test('a sitemap with at most maxUrls URLs keeps the same URL set', () => {
  const urls = bigFirstSitemap().slice(0, 20);
  for (const strategy of ['sectionRotation', 'ordered', 'reverse'] as const) {
    assert.deepEqual(selectURLs(urls, 25, strategy).urls, urls);
  }
});

test('selection is identical across runs', () => {
  assert.deepEqual(selectURLs(bigFirstSitemap(), 25), selectURLs(bigFirstSitemap(), 25));
});

test('adding one news item changes at most one selected URL', () => {
  const urls = bigFirstSitemap();
  const before = new Set(selectURLs(urls, 25).urls);
  const withNews = [...urls];
  withNews.splice(withNews.indexOf(u('/de/news/page-5')) + 1, 0, u('/de/news/page-6'));
  const after = new Set(selectURLs(withNews, 25).urls);
  const removed = [...before].filter(x => !after.has(x));
  assert.ok(removed.length <= 1, `removed: ${removed.join(', ')}`);
});

test('flat site without language prefix rotates through the single pages', () => {
  const urls = [u('/')];
  for (let i = 1; i <= 30; i++) urls.push(u(`/page-${i}`));
  const selection = selectURLs(urls, 10);
  assert.deepEqual(selection.urls, urls.slice(0, 10));
  assert.deepEqual(selection.sections, [
    { section: ROOT_SECTION, total: 1, picked: 1 },
    { section: SINGLE_PAGES_SECTION, total: 30, picked: 9 },
  ]);
});

test('multilingual roots come first', () => {
  const urls = [u('/de/a/1'), u('/de/a/2'), u('/de/a/3'), u('/de'), u('/fr'), u('/it')];
  assert.deepEqual(selectURLs(urls, 4).urls, [u('/de/a/1'), u('/de'), u('/fr'), u('/it')]);
});

test('homepage variants with a query string are single pages, not roots', () => {
  const urls = [u('/')];
  for (let i = 1; i <= 30; i++) urls.push(u(`/?page=${i}`));
  const real = [u('/news'), u('/news/a'), u('/jobs'), u('/jobs/a'), u('/jobs/b')];
  urls.push(...real);
  const selection = selectURLs(urls, 25);
  assert.equal(selection.urls.length, 25);
  assert.equal(groupBySection([u('/de?filter=x')])[0].section, SINGLE_PAGES_SECTION);
  for (const url of [u('/'), ...real]) assert.ok(selection.urls.includes(url), `${url} not picked`);
  assert.deepEqual(selection.sections.find(s => s.section === ROOT_SECTION), { section: ROOT_SECTION, total: 1, picked: 1 });
});

test('config: sectionRotation is the default and unknown values are rejected', () => {
  const base = { referenceUrl: u('/'), testUrl: 'https://test.example.com' };
  assert.equal(mergeConfig(base).selection, 'sectionRotation');
  assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, selection: 'ordered' })));
  assert.throws(() => validateConfig(mergeConfig({ ...base, selection: 'random' as any })), /selection must be one of/);
});

test('summary lists the sections and picks', () => {
  const lines = selectionLines({
    strategy: 'sectionRotation',
    source: 'sitemap',
    total: 50,
    filtered: 40,
    sections: [{ section: '/', total: 1, picked: 1 }, { section: '/news', total: 39, picked: 4 }],
  });
  assert.deepEqual(lines, [
    '', '### URL selection', '',
    '<details>',
    '<summary>sectionRotation: 5 of the 40 sitemap URLs in 2 sections tested (50 in the sitemap before include/exclude).</summary>',
    '',
    '| Section | Picked | URLs |',
    '|---|---:|---:|',
    '| `/` | 1 | 1 |',
    '| `/news` | 4 | 39 |',
    '',
    '</details>',
  ]);
});

test('summary sentence with extra paths outside the sitemap', () => {
  const selection = selectWithExtraPaths([u('/de'), u('/de/news')], resolvePaths(['/de/cart', '/de/checkout'], host), 10);
  assert.equal(
    selectionSentence({ ...selection, source: 'sitemap', total: 2, filtered: countCandidates(selection.sections) }),
    'sectionRotation: 4 of 4 URLs tested: 2 extra paths and 2 of the other 2 sitemap URLs in 2 sections (2 in the sitemap before include/exclude).',
  );
  const one = selectWithExtraPaths([u('/de')], resolvePaths(['/de/cart'], host), 10);
  assert.equal(
    selectionSentence({ ...one, source: 'sitemap', total: 1, filtered: 2 }),
    'sectionRotation: 2 of 2 URLs tested: 1 extra path and 1 of the other 1 sitemap URL in 1 section (1 in the sitemap before include/exclude).',
  );
});

test('summary sentence when extra paths fill maxUrls', () => {
  const selection = selectWithExtraPaths(bigFirstSitemap(), resolvePaths(['/a', '/b', '/c'], host), 2, 'ordered');
  assert.equal(
    selectionSentence({ ...selection, source: 'sitemap', total: 80, filtered: countCandidates(selection.sections) }),
    'ordered: 3 of 78 URLs tested: 3 extra paths and 0 of the other 75 sitemap URLs in 8 sections (80 in the sitemap before include/exclude).',
  );
});

test('summary sentence for the crawler fallback', () => {
  assert.equal(
    selectionSentence({ strategy: 'reverse', source: 'crawl', total: 15, filtered: 12, sections: [{ section: '/', total: 12, picked: 10 }] }),
    'reverse: 10 of the 12 crawled URLs in 1 section tested (15 found by the crawler before include/exclude).',
  );
});

test('summary table escapes pipes and backticks in section names', () => {
  const lines = selectionLines({
    strategy: 'ordered',
    source: 'sitemap',
    total: 2,
    filtered: 2,
    sections: [{ section: '/a|b', total: 1, picked: 1 }, { section: '/c`d', total: 1, picked: 1 }],
  });
  assert.ok(lines.includes('| `/a\\|b` | 1 | 1 |'));
  assert.ok(lines.includes('| `` /c`d `` | 1 | 1 |'));
});

test('extra paths come first and count against maxUrls', () => {
  const extra = resolvePaths(['/de/cart', '/de/checkout'], host);
  const selection = selectWithExtraPaths(bigFirstSitemap(), extra, 25);
  assert.equal(selection.urls.length, 25);
  assert.deepEqual(selection.urls.slice(0, 2), [u('/de/cart'), u('/de/checkout')]);
  assert.deepEqual(selection.sections[0], { section: EXTRA_PATHS_SECTION, total: 2, picked: 2 });
  assert.deepEqual(selection.urls.slice(2), selectURLs(bigFirstSitemap(), 23).urls);
});

test('an extra path that is also in the sitemap counts once', () => {
  const urls = bigFirstSitemap();
  const selection = selectWithExtraPaths(urls, resolvePaths(['/de/news/page-3/'], host), 25);
  assert.equal(selection.urls.length, 25);
  assert.equal(selection.urls.filter(x => x.includes('/de/news/page-3')).length, 1);
  assert.equal(selection.sections.find(s => s.section === '/news')!.total, 5);
});

test('an extra path differing only by trailing slash or protocol is one candidate', () => {
  const urls = ['http://www.example.com/de', 'http://www.example.com/de/news/', 'http://www.example.com/de/jobs'];
  const extra = resolvePaths(['/de/news', '/de/cart'], host);
  const selection = selectWithExtraPaths(urls, extra, 25);
  assert.equal(selection.urls.length, 4);
  assert.equal(countCandidates(selection.sections), 4);
  assert.equal(countCandidates(selectURLs(urls, 25).sections), 3);
});

test('extra paths beyond maxUrls are all tested, without sitemap URLs', () => {
  const extra = resolvePaths(['/a', '/b', '/c'], host);
  for (const strategy of ['sectionRotation', 'ordered', 'reverse'] as const) {
    assert.deepEqual(selectWithExtraPaths(bigFirstSitemap(), extra, 2, strategy).urls, extra);
  }
});

test('a warning says when extra paths leave no room for sitemap URLs', () => {
  const extra = resolvePaths(['/a', '/b', '/b/', '/c'], host);
  assert.equal(
    extraPathsWarning(selectWithExtraPaths(bigFirstSitemap(), extra, 3).sections, 3),
    '⚠️ extraPaths (3) fill maxUrls (3): no URL from the sitemap is tested. Raise maxUrls to add sitemap URLs.',
  );
  assert.match(extraPathsWarning(selectWithExtraPaths(bigFirstSitemap(), extra, 2).sections, 2)!, /extraPaths \(3\) fill maxUrls \(2\)/);
  assert.equal(extraPathsWarning(selectWithExtraPaths(bigFirstSitemap(), extra, 4).sections, 4), undefined);
  assert.equal(extraPathsWarning(selectWithExtraPaths(bigFirstSitemap(), [], 1).sections, 1), undefined);
  assert.equal(extraPathsWarning(selectWithExtraPaths([], extra, 3).sections, 3), undefined, 'nothing from the sitemap left out');
});

test('config: extraPaths must start with a slash', () => {
  const base = { referenceUrl: u('/'), testUrl: 'https://test.example.com' };
  assert.doesNotThrow(() => validateConfig(mergeConfig({ ...base, extraPaths: ['/de/cart'] })));
  assert.throws(
    () => validateConfig(mergeConfig({ ...base, extraPaths: ['/de/cart', 'de/cart'] })),
    { message: 'extraPaths: "de/cart" must be a path on the reference host starting with "/"' },
  );
  assert.throws(() => validateConfig(mergeConfig({ ...base, extraPaths: ['//other.example.com/x'] })), /extraPaths: "\/\/other\.example\.com\/x" must be/);
  assert.throws(() => validateConfig(mergeConfig({ ...base, extraPaths: [42 as any] })), /extraPaths: 42 must be/);
  assert.throws(
    () => validateConfig(mergeConfig({ ...base, extraPaths: '/de/cart' as any })),
    { message: 'extraPaths must be a list of paths on the reference host starting with "/"' },
  );
  assert.equal('extraPaths' in mergeConfig(base), false, 'no default, so the config hash is unchanged');
});

test('selectListedPaths keeps the config order and the first spelling of a duplicate', () => {
  const listed = selectListedPaths([u('/de/b'), u('/'), u('/de/a'), u('/de/b/'), 'http://www.example.com/de/a', u('/de/a?x=1')]);
  assert.deepEqual(listed.urls, [u('/de/b'), u('/'), u('/de/a'), u('/de/a?x=1')]);
  assert.deepEqual(listed.sections, [{ section: LISTED_PATHS_SECTION, total: 4, picked: 4 }]);
  assert.equal(countCandidates(listed.sections), 4);
  assert.equal(extraPathsWarning(listed.sections, 1), undefined);
});

test('summary sentence and table for paths', () => {
  const sections = [{ section: LISTED_PATHS_SECTION, total: 2, picked: 2 }];
  const sentence = selectionSentence({ strategy: 'none', source: 'paths', total: 2, filtered: 2, sections });
  assert.equal(sentence, '2 paths from "paths" in the config tested.');
  assert.doesNotMatch(sentence, /sitemap|include\/exclude/);
  assert.equal(
    selectionSentence({ strategy: 'none', source: 'paths', total: 3, filtered: 2, sections }),
    '2 paths from "paths" in the config tested (1 duplicate removed).',
  );
  assert.equal(
    selectionSentence({ strategy: 'none', source: 'paths', total: 1, filtered: 1, sections: [{ section: LISTED_PATHS_SECTION, total: 1, picked: 1 }] }),
    '1 path from "paths" in the config tested.',
  );
  const lines = selectionLines({ strategy: 'none', source: 'paths', total: 2, filtered: 2, sections });
  assert.ok(lines.includes('| `(paths)` | 2 | 2 |'));
  assert.equal(lines.filter(l => l.startsWith('| `')).length, 1);
});

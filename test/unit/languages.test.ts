import { test } from 'node:test';
import assert from 'node:assert/strict';
import { languageQuotas, selectWithLanguages, type LanguageEntry } from '../../src/languages.js';
import { mergeConfig, type VRTConfig } from '../../src/config.js';
import { resolvePaths, selectWithExtraPaths, EXTRA_PATHS_SECTION, ROOT_SECTION, SINGLE_PAGES_SECTION } from '../../src/select.js';
import type { SitemapAlternate } from '../../src/sitemap.js';

const host = 'https://www.example.com';
const u = (p: string) => `${host}${p}`;

/** A sitemap entry for a path, with alternates given as [hreflang, path or absolute URL]. */
function entry(path: string, alternates: [string, string][] = [], source = 0): LanguageEntry {
  const href = (p: string) => (p.startsWith('/') ? u(p) : p);
  return { loc: u(path), alternates: alternates.map(([hreflang, p]): SitemapAlternate => ({ hreflang, href: href(p) })), source };
}

/** Entries for paths without alternates. */
const locs = (...paths: string[]) => paths.map(p => entry(p));

function config(extra: Partial<VRTConfig> = {}): VRTConfig {
  return mergeConfig({ referenceUrl: u('/'), testUrl: 'https://test.example.com', ...extra });
}

/** What 0.8 selects from the same entries: <loc> only. */
function asBefore(entries: LanguageEntry[], cfg: VRTConfig) {
  const extra = resolvePaths(cfg.extraPaths || [], cfg.referenceUrl);
  return {
    ...selectWithExtraPaths(Array.from(new Set(entries.map(e => e.loc))), extra, cfg.maxUrls!, cfg.selection),
    total: entries.length,
    warnings: [],
  };
}

/** n pages in each of the sections under a language prefix ('' for none). */
function pages(prefix: string, sections: string[], n: number): string[] {
  return sections.flatMap(s => [`${prefix}/${s}`, ...Array.from({ length: n }, (_, i) => `${prefix}/${s}/${i + 1}`)]);
}

test('languageQuotas: the slots of the main language and each other language when the sitemap does not fit', () => {
  // Rows: budget; columns: 2, 3, 4 and 5 languages.
  const table: [number, number[][]][] = [
    [10, [[9, 1], [8, 1, 1], [7, 1, 1, 1], [6, 1, 1, 1, 1]]],
    [20, [[18, 2], [16, 2, 2], [14, 2, 2, 2], [12, 2, 2, 2, 2]]],
    [25, [[22, 3], [19, 3, 3], [19, 2, 2, 2], [17, 2, 2, 2, 2]]],
    [50, [[43, 7], [38, 6, 6], [35, 5, 5, 5], [30, 5, 5, 5, 5]]],
  ];
  for (const [budget, rows] of table) {
    rows.forEach((expected, i) => assert.deepEqual(languageQuotas(budget, i + 1), expected, `budget ${budget}, ${i + 2} languages`));
  }
});

test('languageQuotas: each other language gets one slot at least while one stays for the main language', () => {
  assert.deepEqual(languageQuotas(5, 1), [4, 1]);
  assert.deepEqual(languageQuotas(5, 4), [1, 1, 1, 1, 1]);
  assert.deepEqual(languageQuotas(6, 4), [2, 1, 1, 1, 1]);
  assert.deepEqual(languageQuotas(3, 3), [1, 1, 1, 0], 'with 3 slots and 4 languages the main language keeps 1');
  assert.deepEqual(languageQuotas(1, 2), [1, 0, 0]);
});

test('one language: the result is the selection of 0.8', () => {
  const cfg = config({ maxUrls: 10 });
  const entries = locs('/de', ...pages('/de', ['news', 'jobs', 'products'], 6));
  assert.deepEqual(selectWithLanguages(entries, cfg), asBefore(entries, cfg));
});

test('no language prefix: the result is the selection of 0.8', () => {
  const cfg = config({ maxUrls: 8 });
  const entries = locs('/', ...pages('', ['news', 'jobs'], 6), '/contact');
  assert.deepEqual(selectWithLanguages(entries, cfg), asBefore(entries, cfg));
});

test('"/" next to "/de/..." is one language: the result is the selection of 0.8', () => {
  const cfg = config({ maxUrls: 6 });
  const entries = locs('/', ...pages('/de', ['news', 'jobs'], 5));
  assert.deepEqual(selectWithLanguages(entries, cfg), asBefore(entries, cfg));
});

test('alternates that name the page itself or another page of the same language keep the selection of 0.8', () => {
  const cfg = config({ maxUrls: 6 });
  const paths = pages('/de', ['news', 'jobs'], 5);
  const entries = paths.map(p => entry(p, [['de', p], ['de-ch', p.replace('/de/', '/de/ch-')], ['x-default', p]]));
  assert.deepEqual(selectWithLanguages(entries, cfg), asBefore(entries, cfg));
});

// The sitemap of e2e test J.
const J_SITEMAP = [
  '/', '/fr',
  '/de/products', ...Array.from({ length: 8 }, (_, i) => `/de/products/p${i + 1}`),
  '/de/news', '/de/news/n1', '/de/news/n2',
  '/de/jobs', '/de/jobs/j1',
  '/de/contact', '/de/imprint',
];

test('the sitemap of e2e test J gives the URLs and section rows of 0.8, and a language table', () => {
  const entries = locs(...J_SITEMAP);
  const cfg = config({ maxUrls: 6 });
  const result = selectWithLanguages(entries, cfg);
  const before = asBefore(entries, cfg);
  assert.deepEqual(result.urls, ['/', '/fr', '/de/products', '/de/news', '/de/jobs', '/de/contact'].map(u));
  assert.deepEqual(result.urls, before.urls);
  assert.deepEqual(result.sections, before.sections);
  assert.equal(result.total, 18);
  assert.deepEqual(result.languages, [{ language: 'de', total: 17, picked: 5 }, { language: 'fr', total: 1, picked: 1 }]);
  assert.deepEqual(result.warnings, []);

  // e2e test L: two extra paths leave 4 slots.
  const withExtra = config({ maxUrls: 6, extraPaths: ['/de/cart', '/de/missing'] });
  const l = selectWithLanguages(entries, withExtra);
  assert.deepEqual(l.urls, ['/de/cart', '/de/missing', '/', '/fr', '/de/products', '/de/news'].map(u));
  assert.deepEqual(l.sections, asBefore(entries, withExtra).sections);
});

test('the worked example of the README gives the URLs and section rows of 0.8', () => {
  const entries = locs(
    '/de', '/fr', '/de/products', '/de/products/chairs', '/de/products/chairs/oak', '/de/products/tables',
    '/de/news/2026/launch', '/de/news', '/de/news/award', '/de/kontakt', '/fr/contact', '/de/imprint',
  );
  const result = selectWithLanguages(entries, config({ maxUrls: 6 }));
  assert.deepEqual(result.urls, ['/de', '/fr', '/de/products', '/de/products/chairs', '/de/news', '/de/kontakt'].map(u));
  assert.deepEqual(result.sections, [
    { section: ROOT_SECTION, total: 2, picked: 2 },
    { section: '/products', total: 4, picked: 2 },
    { section: '/news', total: 3, picked: 1 },
    { section: SINGLE_PAGES_SECTION, total: 3, picked: 1 },
  ]);
  assert.deepEqual(result.languages, [{ language: 'de', total: 10, picked: 5 }, { language: 'fr', total: 2, picked: 1 }]);
});

/** German pages in the sitemap, each with a French and an Italian alternate. */
function translatedSite(sections: string[], n: number): LanguageEntry[] {
  return ['', ...pages('', sections, n)].map(p =>
    entry(`/de${p}`, [['de', `/de${p}`], ['fr', `/fr${p}`], ['it', `/it${p}`], ['x-default', `/de${p}`]]));
}

test('alternates become candidates after the <loc> URLs, and each language gets its share', () => {
  // 1 + 4 * 6 = 25 German pages, as many French and Italian alternates.
  const entries = translatedSite(['news', 'jobs', 'products', 'events'], 5);
  const result = selectWithLanguages(entries, config({ maxUrls: 25 }));
  // 25 <loc> fit into 25 slots, so the sitemap fits and no slot is left.
  assert.equal(result.urls.length, 25);

  const weighted = selectWithLanguages(entries, config({ maxUrls: 20 }));
  // 3 languages, budget 20: 16 + 2 + 2.
  assert.deepEqual(weighted.languages, [
    { language: 'de', total: 25, picked: 16 },
    { language: 'fr', total: 25, picked: 2 },
    { language: 'it', total: 25, picked: 2 },
  ]);
  const de = weighted.urls.filter(x => x.startsWith(u('/de')));
  assert.deepEqual(weighted.urls, [...de, u('/fr'), u('/it'), u('/fr/news'), u('/it/news')], 'the <loc> URLs first, then the alternates by first appearance');
  assert.equal(weighted.total, 75, 'the <loc> entries and the distinct alternates that are not a <loc>');
  assert.equal(weighted.sections.reduce((n, s) => n + s.total, 0), 75);
  assert.equal(weighted.sections.reduce((n, s) => n + s.picked, 0), 20);
  assert.deepEqual(weighted.sections.find(s => s.section === ROOT_SECTION), { section: ROOT_SECTION, total: 3, picked: 3 });
});

test('unused slots go to the main language first, then to the other languages in turn', () => {
  // de 31, it 31 and fr 1: budget 25 gives 19 + 3 + 3; fr can take 1, so de gets the other 2.
  const de = ['/de', ...pages('/de', ['news', 'jobs', 'products'], 9)];
  const entries = [
    ...locs(...de),
    ...locs(...de.map(p => p.replace('/de', '/it'))),
    ...locs('/fr'),
  ];
  const result = selectWithLanguages(entries, config({ maxUrls: 25 }));
  assert.deepEqual(result.languages, [
    { language: 'de', total: 31, picked: 21 },
    { language: 'it', total: 31, picked: 3 },
    { language: 'fr', total: 1, picked: 1 },
  ]);

  // The main language is small: what it cannot take goes to the others, one per round, the larger first.
  const small = selectWithLanguages(entries, config({ maxUrls: 25, mainLanguage: 'fr' }));
  assert.deepEqual(small.languages, [
    { language: 'fr', total: 1, picked: 1 },
    { language: 'de', total: 31, picked: 12 },
    { language: 'it', total: 31, picked: 12 },
  ]);
  assert.equal(small.urls.length, 25);
});

test('pages without a language prefix form the main language when they are the most', () => {
  const entries = locs('/', ...pages('', ['news', 'jobs'], 5), '/fr', ...pages('/fr', ['news'], 3));
  const result = selectWithLanguages(entries, config({ maxUrls: 8 }));
  assert.deepEqual(result.languages, [{ language: '(no prefix)', total: 13, picked: 7 }, { language: 'fr', total: 5, picked: 1 }]);
  assert.ok(result.urls.includes(u('/')) && result.urls.includes(u('/fr')));
});

test('mainLanguage overrides the detected main language and is compared in lower case', () => {
  const entries = locs('/de', ...pages('/de', ['news', 'jobs'], 9), '/fr', ...pages('/fr', ['news', 'jobs'], 5));
  assert.equal(selectWithLanguages(entries, config({ maxUrls: 10 })).languages![0].language, 'de');
  const result = selectWithLanguages(entries, config({ maxUrls: 10, mainLanguage: 'FR' }));
  assert.deepEqual(result.languages, [{ language: 'fr', total: 13, picked: 9 }, { language: 'de', total: 21, picked: 1 }]);
  assert.deepEqual(result.warnings, []);
});

test('a mainLanguage without URLs gives a warning and the detected main language', () => {
  const entries = locs('/de', ...pages('/de', ['news', 'jobs'], 9), '/fr', ...pages('/fr', ['news'], 5), '/it/a');
  const result = selectWithLanguages(entries, config({ maxUrls: 10, mainLanguage: 'rm' }));
  assert.deepEqual(result.warnings, ['⚠️ mainLanguage "rm" has no URLs (languages found: de, fr, it); using de']);
  assert.deepEqual(result, { ...selectWithLanguages(entries, config({ maxUrls: 10 })), warnings: result.warnings });

  // Also on a site in one language, where the selection is the one of 0.8.
  const one = locs('/de', ...pages('/de', ['news'], 3));
  const cfg = config({ maxUrls: 2, mainLanguage: 'fr' });
  assert.deepEqual(selectWithLanguages(one, cfg), { ...asBefore(one, cfg), warnings: ['⚠️ mainLanguage "fr" has no URLs (languages found: de); using de'] });
});

test('the main language is the one with the most <loc> URLs of the first sitemap; a tie goes to the first', () => {
  const tie = locs('/fr', '/fr/a', '/de', '/de/a', '/de/b/c', '/fr/b/c');
  assert.equal(selectWithLanguages(tie, config({ maxUrls: 4 })).languages![0].language, 'fr');
  // The second sitemap has more German pages, but the first one decides.
  const twoSitemaps = [...locs('/fr', '/fr/a', '/de'), entry('/de/a', [], 1), entry('/de/b', [], 1)];
  assert.equal(selectWithLanguages(twoSitemaps, config({ maxUrls: 4 })).languages![0].language, 'fr');
});

test('hreflang codes are languages: a prefix such as /es/ and a page named by its hreflang', () => {
  const entries = [
    ...['', '/productos', '/productos/a', '/productos/b'].map(p => entry(`/es${p}`, [['es', `/es${p}`]])),
    ...['/produtos', '/produtos/a'].map(p => entry(`/br${p}`, [['pt-BR', `/br${p}`]])),
    ...locs('/de', ...pages('/de', ['produkte'], 8)),
  ];
  const result = selectWithLanguages(entries, config({ maxUrls: 8 }));
  assert.deepEqual(result.languages!.map(l => [l.language, l.total]), [['de', 10], ['es', 4], ['pt-br', 2]]);
  // Inside /es/ the prefix is stripped, so /es/productos is a section, not the root.
  assert.ok(result.sections.some(s => s.section === '/productos'));
});

test('the sitemap fits: every <loc> URL stays and the free slots add the roots of the other languages', () => {
  const entries = translatedSite(['news', 'jobs'], 4);
  // 11 German <loc>, 11 French and 11 Italian alternates; 13 slots leave 2 free.
  const result = selectWithLanguages(entries, config({ maxUrls: 13 }));
  assert.deepEqual(result.urls, [...entries.map(e => e.loc), u('/fr'), u('/it')]);
  assert.deepEqual(result.languages, [
    { language: 'de', total: 11, picked: 11 },
    { language: 'fr', total: 11, picked: 1 },
    { language: 'it', total: 11, picked: 1 },
  ]);
  assert.deepEqual(result.warnings, []);

  // Enough slots for everything: all 33 are tested.
  assert.equal(selectWithLanguages(entries, config({ maxUrls: 40 })).urls.length, 33);
});

test('25 <loc> URLs with maxUrls 25 leave no slot for the other languages, with a warning', () => {
  const entries = translatedSite(['news', 'jobs', 'products', 'events'], 5);
  assert.equal(entries.length, 25);
  const cfg = config({ maxUrls: 25 });
  const result = selectWithLanguages(entries, cfg);
  assert.deepEqual(result.urls, asBefore(entries, cfg).urls);
  assert.deepEqual(result.languages!.map(l => l.picked), [25, 0, 0]);
  assert.deepEqual(result.warnings, ['⚠️ maxUrls (25) leaves no slot for: fr, it. Raise maxUrls to test them.']);

  const one = selectWithLanguages(entries.map(e => ({ ...e, alternates: e.alternates.filter(a => a.hreflang !== 'it') })), cfg);
  assert.deepEqual(one.warnings, ['⚠️ maxUrls (25) leaves no slot for: fr. Raise maxUrls to test it.']);
});

test('extra paths come first and are taken out of the candidates', () => {
  const entries = translatedSite(['news', 'jobs'], 4);
  const result = selectWithLanguages(entries, config({ maxUrls: 6, extraPaths: ['/fr/news/', '/de/cart'] }));
  assert.deepEqual(result.urls.slice(0, 2), [u('/fr/news/'), u('/de/cart')]);
  assert.equal(result.urls.length, 6);
  assert.equal(result.urls.filter(x => x.replace(/\/$/, '') === u('/fr/news')).length, 1);
  assert.deepEqual(result.sections[0], { section: EXTRA_PATHS_SECTION, total: 2, picked: 2 });
  // Budget 4 for 11 <loc>: 2 + 1 + 1; /fr/news is an extra path, so French is now the smaller language.
  assert.deepEqual(result.languages, [
    { language: 'de', total: 11, picked: 2 },
    { language: 'it', total: 11, picked: 1 },
    { language: 'fr', total: 10, picked: 1 },
  ]);

  // Extra paths that take every slot leave nothing to split: the selection of 0.8.
  const full = config({ maxUrls: 2, extraPaths: ['/de/cart', '/de/checkout'] });
  assert.deepEqual(selectWithLanguages(entries, full), asBefore(entries, full));
});

test('the same input gives the same output', () => {
  const entries = [...translatedSite(['news', 'jobs', 'products'], 7), ...locs('/en', '/en/news', '/rm')];
  const cfg = config({ maxUrls: 12 });
  const first = selectWithLanguages(entries, cfg);
  assert.deepEqual(selectWithLanguages(structuredClone(entries), cfg), first);
  assert.deepEqual(selectWithLanguages(entries, cfg), first);
});

test('unprefixed pages that only some hreflang links name are one language with the unnamed ones', () => {
  // 40 pages without a prefix; 12 name themselves "de", 28 have no hreflang.
  const paths = ['/', ...pages('', ['news', 'jobs', 'products'], 12)];
  assert.equal(paths.length, 40);
  const entries = paths.map((p, i) => entry(p, i % 3 === 0 && i < 36 ? [['de', p]] : []));
  assert.equal(entries.filter(e => e.alternates.length > 0).length, 12);
  const cfg = config({ maxUrls: 25 });
  assert.deepEqual(selectWithLanguages(entries, cfg), asBefore(entries, cfg));

  // 30 translated German pages, 40 untranslated ones and the French translations.
  const translated = pages('', ['news', 'jobs'], 14);
  const untranslated = pages('', ['events', 'team', 'shop', 'press'], 9);
  const site = [
    ...translated.map(p => entry(p, [['de', p], ['fr', `/fr${p}`]])),
    ...untranslated.map(p => entry(p)),
  ];
  assert.deepEqual(selectWithLanguages(site, cfg).languages, [
    { language: 'de', total: 70, picked: 22 },
    { language: 'fr', total: 30, picked: 3 },
  ]);

  // More French <loc> URLs than named German ones: German is still the largest language.
  const more = [
    ...pages('', ['news', 'jobs'], 14).map(p => entry(p, [['de', p]])),
    ...pages('', ['events'], 24).map(p => entry(p)),
    ...locs('/fr', ...pages('/fr', ['news', 'jobs'], 14)),
  ];
  assert.deepEqual(selectWithLanguages(more, cfg).languages!.map(l => [l.language, l.total]), [['de', 55], ['fr', 31]]);
});

test('unprefixed pages named by several hreflang codes keep their codes; the unnamed ones join the main language', () => {
  const entries = [
    ...Array.from({ length: 10 }, (_, i) => entry(`/seite-${i}`, [['de', `/seite-${i}`], ['en', `/page-${i}`]])),
    entry('/impressum'),
  ];
  const result = selectWithLanguages(entries, config({ maxUrls: 8 }));
  assert.deepEqual(result.languages!.map(l => [l.language, l.total]), [['de', 11], ['en', 10]]);
});

test('a mainLanguage that names no language of the site gives a warning, also when the site has unprefixed URLs', () => {
  const entries = locs('/', '/de', ...pages('/de', ['news', 'jobs'], 24), '/fr', ...pages('/fr', ['news', 'jobs'], 14));
  const detected = selectWithLanguages(entries, config({ maxUrls: 25 }));
  assert.equal(detected.languages![0].language, 'de');
  for (const typo of ['dee', 'en']) {
    const result = selectWithLanguages(entries, config({ maxUrls: 25, mainLanguage: typo }));
    assert.deepEqual(result, { ...detected, warnings: [`⚠️ mainLanguage "${typo}" has no URLs (languages found: de, fr); using de`] });
  }
});

test('mainLanguage can name the language of the unprefixed URLs when they are the main language', () => {
  const entries = locs('/', ...pages('', ['news', 'jobs'], 5), '/fr', ...pages('/fr', ['news'], 3));
  const result = selectWithLanguages(entries, config({ maxUrls: 8, mainLanguage: 'de' }));
  assert.deepEqual(result.languages, [{ language: 'de', total: 13, picked: 7 }, { language: 'fr', total: 5, picked: 1 }]);
  assert.deepEqual(result.warnings, []);
});

test('alternates on other hosts and alternates that are not URLs add no language code', () => {
  // /es/only-here is a German page while "es" is named only on another host.
  const entries = [
    ...pages('/de', ['news', 'jobs'], 5).map(p => entry(p, [['es', `https://b.example${p.replace('/de', '/es')}`], ['es', 'not a url']])),
    entry('/es/only-here'),
  ];
  const cfg = config({ maxUrls: 6 });
  assert.deepEqual(selectWithLanguages(entries, cfg), asBefore(entries, cfg));
});

test('an hreflang code adds its primary subtag, and the first hreflang that names a URL wins', () => {
  const entries = [
    ...locs('/de', ...pages('/de', ['news'], 8)),
    entry('/de/a', [['pt-BR', '/br/a'], ['fr', '/x']]),
    entry('/de/b', [['it', '/x']]),
    entry('/pt/a'),
  ];
  const result = selectWithLanguages(entries, config({ maxUrls: 6 }));
  assert.deepEqual(result.languages!.map(l => l.language), ['de', 'pt', 'pt-br', 'fr']);
});

test('the sitemap fits: the other languages get the free slots before the main language', () => {
  // 11 German <loc>, each with a German alternate that is not a <loc> and a French one.
  const paths = ['', ...pages('', ['news', 'jobs'], 4)];
  const entries = paths.map(p => entry(`/de${p}`, [['de', `/de/neu${p}`], ['fr', `/fr${p}`]]));
  const result = selectWithLanguages(entries, config({ maxUrls: 12 }));
  assert.deepEqual(result.languages!.map(l => [l.language, l.picked]), [['de', 11], ['fr', 1]]);
  assert.deepEqual(result.urls.slice(11), [u('/fr')]);
});

test('an extra path that is a <loc> with another protocol and a trailing slash is tested once', () => {
  const entries = [
    ...locs('/de', ...pages('/de', ['news'], 8), '/fr', ...pages('/fr', ['news'], 8)),
    { loc: 'http://www.example.com/de/cart', alternates: [], source: 0 },
  ];
  const result = selectWithLanguages(entries, config({ maxUrls: 6, extraPaths: ['/de/cart/'] }));
  assert.equal(result.urls.length, 6);
  assert.equal(result.urls.filter(x => x.includes('/de/cart')).length, 1);
});

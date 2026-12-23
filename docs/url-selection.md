# URL selection

This page explains which URLs a run tests and why.

## Collect, filter, select

The URLs are chosen in three steps:

1. **Collect** - All URLs of the sitemap at `sitemapPath`, and their hreflang alternates on the reference host. `sitemapPath` is a path on the reference host, an absolute URL or a list of paths. Sitemap indexes are followed; see [Reading the sitemap](#reading-the-sitemap). If no URL can be read from any sitemap, the crawler takes the homepage of the reference host and the links on it instead. It records the homepage URL after redirects and the links to the same hostname, without the fragment and, by default, without a trailing slash (`crawlOptions.removeTrailingSlash`). It does not follow the links. If the homepage cannot be loaded, the reference URL is the only URL.
2. **Filter** - Only URLs on the reference host that match `include` and not `exclude` are kept, alternates included. A sitemap entry that is not an absolute URL is skipped. Duplicates are removed; the first occurrence keeps its place.
3. **Select** - The `extraPaths` come first and take their slots from `maxUrls`. If the other URLs fit into the remaining slots, all of them are tested; otherwise `selection` picks as many as fit. On a site in several languages each language gets its share of the slots, and `sectionRotation` picks inside each language; see [Languages](#languages).

The tested URLs keep their sitemap order, after the extra paths; alternates come after the sitemap URLs. The list is cached; see [When the cache is reused](baseline-and-cache.md#when-the-cache-is-reused).

## Reading the sitemap

`sitemapPath` can be a list of up to 10 paths on the reference host, for a site with one sitemap per language or per content type:

```json
{
  "sitemapPath": ["/de/sitemap.xml", "/fr/sitemap.xml"]
}
```

The sitemaps are read one after the other, in the order of the list and, in a sitemap index, in the order of the index. Their URLs follow each other in that order. A sitemap listed twice is read once. Gzip files are unpacked. These limits apply:

- Each sitemap may take 15 s, retries included, and may be 50 MB in size, unpacked.
- A sitemap index is followed two levels deep.
- Reading stops after 50 sitemaps or 100,000 URLs, both for the whole list. The sitemap that passes the 100,000 URLs is still read in full.
- After 3 sitemaps that cannot be fetched, the rest of the same list entry is skipped, and reading goes on with the next entry.

A network error or a temporary HTTP status (such as 429 or 503) is tried again up to two times; a `Retry-After` header is respected. A sitemap that is cut off before its closing tag is not used at all.

When a part cannot be read, the run goes on with the URLs that were read. The console names each gap in a line `Sitemap incomplete: <url>: <reason>`, and the [run summary](reports.md#url-selection) names it too. Which hosts get the configured headers is described under [Request headers](how-it-works.md#request-headers).

## Strategies

| `selection` | Picks |
|---|---|
| `sectionRotation` (default) | The homepage and the language roots, then one URL per section in turn, so one large section can't take the whole budget. |
| `ordered` | The first `maxUrls` URLs of the sitemap. This is the selection before v0.8. |
| `reverse` | The last `maxUrls` URLs of the sitemap (often the newest content). |

`ordered` and `reverse` use the `<loc>` URLs of the sitemap only, without alternates and without languages.

## How sectionRotation groups URLs

`sectionRotation` groups the URLs by path. On a site in several languages it does so for each [language](#languages) on its own; with `"languages": "off"` all URLs are one list.

- A first path segment `de`, `fr`, `it`, `en` or `rm` is a language prefix and is ignored for the grouping, so `/de/news/a` and `/fr/news/b` belong to the same section name. Any other prefix is ignored only for the URLs of the language with exactly that code (`/es/...` for `es`).
- `/` and the language roots (`/de`, `/fr`, ...) are taken first. A variant with a query string such as `/?page=2` is not a root.
- The first remaining path segment is the section: `/de/news/a` belongs to `/news`.
- A top-level page that is the only URL of its section (`/de/imprint`) has no section of its own. All such pages share the group `(single pages)`. A top-level page with the same path in several languages (`/de/faq`, `/en/faq`) is two URLs in one list, so it stays a section when the languages are not grouped on their own.
- Then the sections take turns, one URL each per round, the largest section first (on a tie, the one that appears first in the sitemap). Inside a section the URL with the fewest path segments comes first, then sitemap order, so the first pick of a section is its index page if the sitemap lists it.

## Languages

On a site in several languages the main language and each other language get their own share of `maxUrls`, and `sectionRotation` picks inside each language. The translations that the sitemap lists only as hreflang alternates (`<xhtml:link rel="alternate" hreflang="fr" href="...">`) are tested too. Crawled URLs have no alternates, but are split between the languages in the same way.

- **Language of a URL.** A first path segment `de`, `fr`, `it`, `en` or `rm`, or an hreflang code of the sitemap (`es`, `pt-br` and its `pt`), is the language. Otherwise the hreflang that names the URL in the sitemap is its language. A URL without either belongs to the main language, unless the sitemap names its unprefixed URLs with one single hreflang code: then all unprefixed URLs have that language, also those without an hreflang. A top-level section named like a language code (`/en/...` on a German site) counts as a language.
- **Main language.** The language with the most URLs in the sitemap (after `include`/`exclude`), not counting the alternates; on a tie the one that comes first. With a list in `sitemapPath` only the first sitemap that returned URLs counts, so list the sitemap of the main language first. If `include` and `exclude` leave none of its URLs, the language with the most URLs of all sitemaps, alternates included, is the main language. URLs without a language belong to the main language.
- **`mainLanguage`.** Set it where two languages have about the same number of pages, so that one page more or less does not switch the main language. It must name a language that has URLs, or the URLs without a prefix when they are the detected main language; otherwise the CLI prints a warning and uses the detected one. It only matters for `sectionRotation` with `"languages": "weighted"`. When the sitemap fits, it changes only which language gets the free slots last.
- **Shares.** When the sitemap URLs do not fit into the slots that the extra paths leave of `maxUrls`, each other language gets `floor(slots / (6 + number of other languages))` of them and the main language the rest, about 6 to 1. With `maxUrls: 25`: 22 + 3 for two languages, 19 + 3 + 3 for three, 19 + 2 + 2 + 2 for four. Each other language gets one slot at least, as long as one slot is left for the main language. Slots a language cannot use go to the main language, then to the others in turn.
- **The sitemap fits.** When all sitemap URLs (after `include`/`exclude`) fit into those slots, all of them are tested, and the free slots go to the alternates, one per language in turn. With exactly as many sitemap URLs as slots, no slot is left for a language that has only alternates. The CLI prints a warning that names the languages without a slot.
- **Left out.** Alternates on other hosts (a separate domain per language) and `hreflang="x-default"` are ignored. Alternates are used only when URLs in two or more languages remain after `include`/`exclude`: `"include": ["/fr/**"]` on a site whose French pages are only alternates finds no URL.
- **One language.** A site in one language is selected as in 0.8, also when it has alternates in that language.
- **Off.** `"languages": "off"` selects as in 0.8: the sitemap URLs only, all languages in one list.

The [run summary](reports.md#url-selection) shows the URLs and picks per language.

## Example

Example with `maxUrls: 6`:

| Sitemap | Group | `sectionRotation` | `ordered` |
|---|---|:---:|:---:|
| `/de` | root | yes | yes |
| `/fr` | root | yes | yes |
| `/de/products` | `/products` | yes | yes |
| `/de/products/chairs` | `/products` | yes | yes |
| `/de/products/chairs/oak` | `/products` | | yes |
| `/de/products/tables` | `/products` | | yes |
| `/de/news/2026/launch` | `/news` | | |
| `/de/news` | `/news` | yes | |
| `/de/news/award` | `/news` | | |
| `/de/kontakt` | `(single pages)` | yes | |
| `/fr/contact` | `(single pages)` | | |
| `/de/imprint` | `(single pages)` | | |

The site has German and French URLs. French gets one of the six slots, which its root `/fr` takes, and German the other five. The German root `/de` comes first. In the first round `/products`, `/news` and `(single pages)` each give their first URL: `/de/products`, `/de/news` (one path segment, before `/de/news/2026/launch`) and `/de/kontakt`. The second round starts with the largest section, `/products` with 4 URLs, and its next URL, `/de/products/chairs`, fills the last slot. With `"languages": "off"` the picks are the same here.

## Guarantees

- The selection is deterministic: it depends only on the collected URL list and the config. There is no randomness and no request beyond the sitemaps read.
- A site in one language is selected exactly as in 0.8.
- A site with at most `maxUrls` URLs (after `include`/`exclude`) is tested in full and in sitemap order, with every strategy, as before v0.8. On a site in several languages free slots then go to the alternates, after the sitemap URLs.
- On a site in one language, and with `"languages": "off"`, one added or removed page changes little. Measured over real sitemaps of sites with more URLs than `maxUrls`, it usually changed no or one selected URL, and up to two when a section appeared or disappeared. This is a measurement, not a promise.
- On a site in several languages one page can change more. When the two largest languages have about the same number of sitemap URLs, one page more or less can switch the main language and change most of the selection; set `mainLanguage` to prevent this. When the sitemap URLs just fit into `maxUrls`, one page more moves the site from "all sitemap URLs" to the shares per language and changes a few URLs.

## Limits

- **Flat URLs.** If all content is on the top level (`/my-article`), all of it is in `(single pages)` and the picks follow the sitemap order. Add a typical detail page with `extraPaths`.
- **Test and internal pages.** A section with test or internal pages gets a slot like any other section. Check the section table in the [run summary](reports.md#url-selection) once and add such sections to `exclude`.
- **Several languages.** Each language is selected on its own, so a language with few slots gets its root and the index pages of its largest sections, and seldom a page below them. With a small `maxUrls` add a typical detail page of such a language with `extraPaths`, or `exclude` a language that uses the same templates. With `"languages": "off"` all languages are one list: the language prefix is then ignored for the depth too, so `/fr/products` comes before `/de/products/chairs`. Top-level pages with translated paths (`/de/kontakt`, `/fr/contact`) are then separate single pages, and a top-level page with the same path in several languages (`/de/faq`, `/en/faq`) forms a section of its own and gets a pick per round.
- **Priority by order.** A hand-written sitemap that lists the important pages first should use `"selection": "ordered"`.
- **Other language prefixes.** A prefix outside `de`, `fr`, `it`, `en` and `rm` (`/es/...`) is a language only if the sitemap names it as an hreflang. Otherwise, and with `"languages": "off"`, each such prefix is one section of its own and gets one URL per round; if one language is enough, `exclude` the others. A prefix that differs from the hreflang code of its pages (`/ch-de/...` named `de-ch`) makes them a language, but the prefix is not ignored for the grouping, so all pages of that language are one section.

## Extra paths

`extraPaths` lists pages that must always be tested, also pages that are not in the sitemap:

```json
{
  "maxUrls": 25,
  "extraPaths": ["/de/cart", "/de/checkout"]
}
```

- Each entry is a path on the reference host starting with `/`; anything else is a config error.
- They are tested first, in the order of the config, and ignore `include` and `exclude`.
- They count against `maxUrls`: two extra paths with `maxUrls: 25` leave 23 URLs for the selection.
- A path that is also in the sitemap is tested and counted once (a trailing slash or the protocol does not matter).
- With as many extra paths as `maxUrls` or more, all of them are tested and no sitemap URL is added, not even the homepage. The CLI prints a warning.
- With pre-flight on (the default), an extra path that the reference host answers with 404 or 410 gets no baseline and fails with "extra path not found on the reference host", also on a cached run, so a typo or a removed page can't pass by comparing two error pages. Other errors are reported like on any other URL.

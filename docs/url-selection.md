# URL selection

This page explains which URLs a run tests and why.

## Collect, filter, select

The URLs are chosen in three steps:

1. **Collect** - All URLs of the sitemap at `sitemapPath`. `sitemapPath` is a path on the reference host or an absolute URL. Sitemap indexes are followed; see [Reading the sitemap](#reading-the-sitemap). If the sitemap can't be read or is empty, the crawler takes the homepage of the reference host and the links on it instead. It records the homepage URL after redirects and the links to the same hostname, without the fragment and, by default, without a trailing slash (`crawlOptions.removeTrailingSlash`). It does not follow the links. If the homepage cannot be loaded, the reference URL is the only URL.
2. **Filter** - Only URLs on the reference host that match `include` and not `exclude` are kept. A sitemap entry that is not an absolute URL is skipped. Duplicates are removed; the first occurrence keeps its place.
3. **Select** - The `extraPaths` come first and take their slots from `maxUrls`. If the other URLs fit into the remaining slots, all of them are tested; otherwise `selection` picks as many as fit.

The tested URLs keep their sitemap order, after the extra paths. The list is cached; see [When the cache is reused](baseline-and-cache.md#when-the-cache-is-reused).

## Reading the sitemap

The sitemaps are read one after the other, in the order in which an index lists them. A sitemap listed twice is read once. Gzip files are unpacked. These limits apply:

- Each sitemap may take 15 s, retries included, and may be 50 MB in size, unpacked.
- A sitemap index is followed two levels deep.
- Reading stops after 50 sitemaps, 100,000 URLs or 3 sitemaps that cannot be fetched. The sitemap that passes the 100,000 URLs is still read in full.

A network error or a temporary HTTP status (such as 429 or 503) is tried again up to two times; a `Retry-After` header is respected. A sitemap that is cut off before its closing tag is not used at all.

When a part cannot be read, the run goes on with the URLs that were read. The console names each gap in a line `Sitemap incomplete: <url>: <reason>`. Which hosts get the configured headers is described under [Request headers](how-it-works.md#request-headers).

## Strategies

| `selection` | Picks |
|---|---|
| `sectionRotation` (default) | The homepage and the language roots, then one URL per section in turn, so one large section can't take the whole budget. |
| `ordered` | The first `maxUrls` URLs of the sitemap. This is the selection before v0.8. |
| `reverse` | The last `maxUrls` URLs of the sitemap (often the newest content). |

## How sectionRotation groups URLs

`sectionRotation` groups the URLs by path:

- A first path segment `de`, `fr`, `it`, `en` or `rm` is a language prefix and is ignored for the grouping, so `/de/news/a` and `/fr/news/b` are in the same section.
- `/` and the language roots (`/de`, `/fr`, ...) are taken first. A variant with a query string such as `/?page=2` is not a root.
- The first remaining path segment is the section: `/de/news/a` belongs to `/news`.
- A top-level page that is the only URL of its section (`/de/imprint`) has no section of its own. All such pages share the group `(single pages)`. A top-level page with the same path in several languages (`/de/faq`, `/en/faq`) is two URLs, so it stays a section.
- Then the sections take turns, one URL each per round, the largest section first (on a tie, the one that appears first in the sitemap). Inside a section the URL with the fewest path segments comes first, then sitemap order, so the first pick of a section is its index page if the sitemap lists it.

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

The two roots come first. In the first round `/products`, `/news` and `(single pages)` each give their first URL: `/de/products`, `/de/news` (one path segment, before `/de/news/2026/launch`) and `/de/kontakt`. The second round starts with the largest section, `/products` with 4 URLs, and its next URL, `/de/products/chairs`, fills the sixth slot.

## Guarantees

- The selection is deterministic: it depends only on the collected URL list and the config. There is no randomness and no extra request.
- A site with at most `maxUrls` URLs (after `include`/`exclude`) is tested in full and in sitemap order, with every strategy, as before v0.8.
- One added or removed page changes little. Measured over real sitemaps of sites with more URLs than `maxUrls`, it usually changed no or one selected URL, and up to two when a section appeared or disappeared. This is a measurement, not a promise.

## Limits

- **Flat URLs.** If all content is on the top level (`/my-article`), all of it is in `(single pages)` and the picks follow the sitemap order. Add a typical detail page with `extraPaths`.
- **Test and internal pages.** A section with test or internal pages gets a slot like any other section. Check the section table in the [run summary](reports.md#url-selection) once and add such sections to `exclude`.
- **Several languages.** The language prefix is ignored for the depth too, so `/fr/products` comes before `/de/products/chairs`. Top-level pages with translated paths (`/de/kontakt`, `/fr/contact`) are separate single pages; a top-level page with the same path in several languages (`/de/faq`, `/en/faq`) forms a section of its own and gets a pick per round. On a site in two or more languages with a small `maxUrls`, the picks can be index and top-level pages in each language and no page below them. Add a typical detail page with `extraPaths`, or `exclude` a language that uses the same templates.
- **Priority by order.** A hand-written sitemap that lists the important pages first should use `"selection": "ordered"`.
- **Other language prefixes.** On a site with a language prefix outside the list above (`/es/...`), each such language is one section of its own and gets one URL per round. If one language is enough, `exclude` the others.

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

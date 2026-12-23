# Upgrading

This page lists, newest first, the changes of each release that alter behaviour or need action. The full list of changes is in the [GitHub releases](https://github.com/iqual-ch/playwright-vrt/releases).

## Unreleased

Sites in several languages test other URLs than with 0.8, and they get new baselines: translations that the sitemap lists only as hreflang alternates are now tested, and each language gets a share of `maxUrls`; see [Languages](url-selection.md#languages). Small sites may test a few more URLs.

- `exclude` patterns written for one language (`/de/suche`) do not match its translations.
- A language whose only URL is its root (`/en`, listed as alternate of the homepage) now takes a slot. `exclude` it (`"/en"`) where the language is not in use.
- Check the language and section tables of the first run. Set `mainLanguage` where two languages have about the same number of pages.
- To keep the 0.8 picks, set `"languages": "off"`.

`sitemapPath` can now be a list; see [Reading the sitemap](url-selection.md#reading-the-sitemap). A list of two or more sitemaps needs this version: an older CLI requests them as one joined path, finds no sitemap there and falls back to the crawler. A value that is neither a string nor a list, such as `false` or `0`, is now a config error; before, `false` and `0` meant `/sitemap.xml`. `null` still does.

The CLI reads the sitemap with its own reader instead of the `sitemapper` package. A valid sitemap within the [limits](url-selection.md#reading-the-sitemap) gives the same URLs in the same order. These differences can matter:

- A sitemap index is read up to the limits; before, all of its sitemaps were read. A larger index gives fewer URLs, so the selection can change.
- A sitemap of an index that cannot be read is named in a warning. Before, the gap went unnoticed. A sitemap that is cut off is not used; before, the part up to the cut was.
- Numeric character references such as `&#233;` in a URL are decoded. Before, most of them stayed as text.
- A sitemap entry that is not an absolute URL is skipped. Before, it stopped the run with an error.
- The sitemap requests send `extraHTTPHeaders` to the reference host only. A sitemap on another host that needs one of these headers, also after a redirect, cannot be read any more. The run goes on with the URLs of the other sitemaps, or with the crawler when there are none.
- The requests have other standard headers, for example the `User-Agent` `node` and the `Accept-Language` `*`. Check firewall rules, and sites that choose the content of the sitemap by language.

## 0.8.1

A run in which Playwright ends without results now stops with exit code 2. Before, when the Playwright process of the test phase was killed, the run could report "All visual tests passed" although nothing was compared. A run also stops with exit code 2 when Playwright fails outside a test although every test passed, or when it runs no test, for example because of a mistyped `--project`. See [Exit codes](cli.md#exit-codes).

## 0.8

`sectionRotation` is the new default. On most sites with more than `maxUrls` URLs (after `include`/`exclude`) it tests other URLs than 0.7, and they get new baselines. `exclude`, `mask` or `hide` settings tuned for the old URLs may need a look: check the section table and the results of the first run. To keep the previous picks, set `"selection": "ordered"`.

`maxUrls` must now be a positive integer. 0.7 read `0` and `null` as 25 and accepted a number in a string (`"10"`); now these values and a negative `--max-urls` stop the run with a config error.

The local cache is now tied to the CLI version, so the first run after the upgrade regenerates the URLs. A run without a reference URL (testing a site against its own baseline) then stops with "No baseline snapshots found"; run it once with `--update-baseline`.

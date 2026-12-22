# How a run works

This page describes what a run does, step by step, and how a page is prepared before it is compared.

## Steps

1. **Collect URLs** - Parse sitemap or crawl site. The list is cached; see [Baseline and cache](baseline-and-cache.md).
2. **Filter & select** - Apply `include`/`exclude`, put the `extraPaths` first and fill up to `maxUrls` by `selection` (see [URL selection](url-selection.md))
3. **Pre-flight** - One request per URL on both hosts (warm-up, redirects, status log). See [Pre-flight](#pre-flight).
4. **Create baseline** - Screenshot all URLs from `referenceUrl`. The baseline is cached; see [Baseline and cache](baseline-and-cache.md). URLs whose reference screenshot fails (timeout, unstable page, HTTP error) are listed with the reason and fail in the test phase as "no baseline"; the test phase never writes a baseline, so a test screenshot can't become the golden.
5. **Run tests** - Screenshot all URLs from `testUrl` and compare. See [Capture](#capture).
6. **Generate report** - Playwright HTML report with diffs, plus `summary.md` / `summary.json` in the output directory. See [Reports](reports.md#summary).

## Pre-flight

One plain request per URL on both hosts before the screenshots: warms up a cold test site, follows an on-host redirect of the reference (e.g. `/` → `/de`) so both sides are compared on the same path, and logs status anomalies to the summary. A reference URL answered by a Cloudflare challenge, or an `extraPaths` entry answered with 404 or 410, gets no baseline and fails with that reason. Nothing else is excluded by pre-flight.

## Capture

Before each capture the page is scrolled through once, images and fonts are awaited, third-party hosts from `blockHosts` are blocked, and `mask`/`hide` selectors are applied. A throwaway full-page capture settles what the capture itself triggers (resize handlers, lazy images).

- Scrolling through the page makes lazy images and scroll-triggered effects fire identically on both sides (`settle.scroll`).
- The wait for images is at most 10 s; it covers all `<img>` that can appear in the screenshot, until they have loaded or failed. Lazy images are loaded right away; hidden or off-screen ones (closed tabs, slides outside the page width) are skipped (`settle.waitForImages`).

## Request headers

`extraHTTPHeaders` are sent to the reference and test hosts only (sitemap fetch, crawler, pre-flight, screenshots), never to third-party hosts. Own headers are merged with the default.

## Blocked hosts

The hosts in `blockHosts` (`"host"` or `"*.domain"`) are blocked during screenshots: requests are aborted and the hosts are made unresolvable in the browser. They are merged with the built-in list (Cloudflare Turnstile, analytics, tag managers, consent CDNs, chat widgets). `blockDefaultHosts: false` disables the built-in list.

## Masking and hiding

The selectors in `mask` are masked in the screenshot (geometry kept, content ignored). They are merged with the built-in list (captchas, Google Maps / YouTube / Vimeo iframes, `<video>`). `maskDefaults: false` disables the built-in list.

The selectors in `hide` are removed with `display: none`. They are merged with the built-in list (common cookie banners and chat widgets; see also `tests/vrt.css`). `hideDefaults: false` disables the built-in list.

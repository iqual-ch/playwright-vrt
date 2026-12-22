# How a run works

This page describes what a run does, step by step, and how a page is prepared before it is compared.

## Steps

1. **Collect URLs** - Parse sitemap or crawl site (cached after first run)
2. **Filter & select** - Apply `include`/`exclude`, put the `extraPaths` first and fill up to `maxUrls` by `selection` (see [URL selection](url-selection.md))
3. **Pre-flight** - One request per URL on both hosts (warm-up, redirects, status log)
4. **Create baseline** - Screenshot all URLs from `referenceUrl` (cached after first run). URLs whose reference screenshot fails (timeout, unstable page, HTTP error) are listed with the reason and fail in the test phase as "no baseline"; the test phase never writes a baseline, so a test screenshot can't become the golden.
5. **Run tests** - Screenshot all URLs from `testUrl` and compare. Before each capture the page is scrolled through once, images and fonts are awaited, third-party hosts from `blockHosts` are blocked, and `mask`/`hide` selectors are applied. A throwaway full-page capture settles what the capture itself triggers (resize handlers, lazy images).
6. **Generate report** - Playwright HTML report with diffs, plus `summary.md` / `summary.json` (visual differences with their pixel count, missing baselines with reasons, pre-flight notes, the [URL selection](reports.md#url-selection)) in the output directory.

All URLs and baseline snapshots are cached in `playwright-snapshots/` to minimize load on your production system.

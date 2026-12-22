# Configuration

This page lists every key of the config file, its default and how the config is validated.

## Example

Full config example (includes URLs + advanced settings):

```json
{
  "referenceUrl": "https://production.com",
  "testUrl": "https://staging.com",
  "sitemapPath": "/sitemap.xml",
  "maxUrls": 25,
  "selection": "sectionRotation",
  "exclude": ["**/admin/**", "**/user/**"],
  "include": ["**"],
  "viewports": [
    { "name": "desktop", "width": 1920, "height": 1080 },
    { "name": "mobile", "width": 375, "height": 667 }
  ],
  "threshold": {
    "maxDiffPixels": 500
  },
  "extraHTTPHeaders": {
    "Authorization": "Basic dXNlcjpwYXNz"
  },
  "blockHosts": ["*.example-chat-widget.com"],
  "mask": [".my-random-teaser"],
  "hide": ["#my-cookie-banner"],
  "locale": "de-CH",
  "timezoneId": "Europe/Zurich",
  "workers": 3,
  "preflight": true,
  "settle": { "scroll": true, "waitForImages": true }
}
```

`extraPaths` is not in this example: a path that does not exist on your site fails the run. See [Extra paths](url-selection.md#extra-paths).

## Keys

| Key | Default | Description |
|-----|---------|-------------|
| `referenceUrl` / `testUrl` | – | Hosts to compare. Baselines are taken from `referenceUrl`. |
| `sitemapPath` | `/sitemap.xml` | Sitemap on the reference host; crawler fallback (homepage links) if it fails. |
| `maxUrls` | `25` | Upper limit of URLs tested (a positive integer), `extraPaths` included; only `extraPaths` can exceed it. `--max-urls` overrides it. See [URL selection](url-selection.md). |
| `selection` | `sectionRotation` | How the URLs are picked when there are more than `maxUrls`: `sectionRotation`, `ordered` (the first `maxUrls`, as before v0.8) or `reverse` (the last `maxUrls`). See [URL selection](url-selection.md). |
| `extraPaths` | unset | Paths always tested, before the selected URLs, e.g. `["/de/cart"]`. They count against `maxUrls`; see [Extra paths](url-selection.md#extra-paths). |
| `include` / `exclude` | `["*"]` / `[]` | Glob patterns (micromatch) matched against `pathname + search`, e.g. `"/de"` or `"**/user/**"`. Use `exclude` for URLs that behave differently on the two hosts (redirects to other domains, SSO, search). |
| `viewports` | desktop 1920×1080 | One Playwright project per viewport. |
| `threshold.maxDiffPixels` | `500` | Differing pixels tolerated per screenshot. Same budget on every URL regardless of page length. |
| `threshold.maxDiffPixelRatio` | unset | Share of differing pixels tolerated (0–1). When both budgets are set, Playwright applies the stricter one; setting either one replaces the default budget. |
| `threshold.threshold` | `0.2` | Per-pixel colour tolerance (0–1). |
| `extraHTTPHeaders` | `X-Automated-By: iqual/playwright-vrt` | Sent to the reference and test hosts only (sitemap fetch, crawler, pre-flight, screenshots), never to third-party hosts. Own headers are merged with the default. |
| `blockHosts` | `[]` | Additional hosts to block during screenshots (`"host"` or `"*.domain"`): requests are aborted and the hosts are made unresolvable in the browser. Merged with the built-in list (Cloudflare Turnstile, analytics, tag managers, consent CDNs, chat widgets). `blockDefaultHosts: false` disables the built-in list. |
| `mask` | `[]` | Additional CSS selectors masked in the screenshot (geometry kept, content ignored). Merged with the built-in list (captchas, Google Maps / YouTube / Vimeo iframes, `<video>`). `maskDefaults: false` disables the built-in list. |
| `hide` | `[]` | Additional CSS selectors removed with `display: none`. Merged with the built-in list (common cookie banners and chat widgets; see also `tests/vrt.css`). `hideDefaults: false` disables the built-in list. |
| `locale` / `timezoneId` | `de-CH` / `Europe/Zurich` | Browser locale and timezone for both sides. |
| `workers` | `3` | Parallel Playwright workers. |
| `preflight` | `true` | One plain request per URL on both hosts before the screenshots: warms up a cold test site, follows an on-host redirect of the reference (e.g. `/` → `/de`) so both sides are compared on the same path, and logs status anomalies to the summary. A reference URL answered by a Cloudflare challenge, or an `extraPaths` entry answered with 404 or 410, gets no baseline and fails with that reason. Nothing else is excluded by pre-flight. |
| `settle.scroll` | `true` | Scroll through the page once before the capture so lazy images and scroll-triggered effects fire identically on both sides. |
| `settle.waitForImages` | `true` | Wait (max 10 s) until all `<img>` that can appear in the screenshot have loaded or failed. Lazy images are loaded right away; hidden or off-screen ones (closed tabs, slides outside the page width) are skipped. |

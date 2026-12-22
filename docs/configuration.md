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
|---|---|---|
| `referenceUrl` | – | Host the baselines are taken from. |
| `testUrl` | – | Host compared against the baselines. |
| `sitemapPath` | `/sitemap.xml` | Sitemap on the reference host; crawler fallback (homepage links) if it fails. |
| `maxUrls` | `25` | Upper limit of URLs tested (a positive integer), `extraPaths` included; only `extraPaths` can exceed it. `--max-urls` overrides it. See [URL selection](url-selection.md). |
| `selection` | `sectionRotation` | How the URLs are picked when there are more than `maxUrls`: `sectionRotation`, `ordered` (the first `maxUrls`, as before v0.8) or `reverse` (the last `maxUrls`). See [URL selection](url-selection.md). |
| `extraPaths` | unset | Paths always tested, before the selected URLs, e.g. `["/de/cart"]`. They count against `maxUrls`; see [Extra paths](url-selection.md#extra-paths). |
| `exclude` | `[]` | Glob patterns (micromatch) matched against `pathname + search`, e.g. `"**/user/**"`. Use `exclude` for URLs that behave differently on the two hosts (redirects to other domains, SSO, search). |
| `include` | `["*"]` | Glob patterns (micromatch) matched against `pathname + search`, e.g. `"/de"`. |
| `viewports` | desktop 1920×1080 | One Playwright project per viewport. |
| `threshold.maxDiffPixels` | `500` | Differing pixels tolerated per screenshot. Same budget on every URL regardless of page length. |
| `threshold.maxDiffPixelRatio` | unset | Share of differing pixels tolerated (0–1). When both budgets are set, Playwright applies the stricter one; setting either one replaces the default budget. |
| `threshold.threshold` | `0.2` | Per-pixel colour tolerance (0–1). |
| `extraHTTPHeaders` | `X-Automated-By: iqual/playwright-vrt` | Request headers for the reference and test hosts. Own headers are merged with the default. See [Request headers](how-it-works.md#request-headers). |
| `blockHosts` | `[]` | Additional hosts to block during screenshots (`"host"` or `"*.domain"`), merged with the built-in list. `blockDefaultHosts: false` disables the built-in list. See [Blocked hosts](how-it-works.md#blocked-hosts). |
| `mask` | `[]` | Additional CSS selectors masked in the screenshot, merged with the built-in list. `maskDefaults: false` disables the built-in list. See [Masking and hiding](how-it-works.md#masking-and-hiding). |
| `hide` | `[]` | Additional CSS selectors removed with `display: none`, merged with the built-in list. `hideDefaults: false` disables the built-in list. See [Masking and hiding](how-it-works.md#masking-and-hiding). |
| `locale` | `de-CH` | Browser locale for both sides. |
| `timezoneId` | `Europe/Zurich` | Browser timezone for both sides. |
| `workers` | `3` | Parallel Playwright workers. |
| `preflight` | `true` | One plain request per URL on both hosts before the screenshots. See [Pre-flight](how-it-works.md#pre-flight). |
| `settle.scroll` | `true` | Scroll through the page once before the capture. See [Capture](how-it-works.md#capture). |
| `settle.waitForImages` | `true` | Wait until the images that can appear in the screenshot have loaded or failed. See [Capture](how-it-works.md#capture). |

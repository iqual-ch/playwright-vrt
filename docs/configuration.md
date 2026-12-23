# Configuration

This page lists every key of the config file, its default and how the config is validated.

## Config file

The config is a JSON file passed with `--config <path>`. The CLI does not look for a config file on its own. The GitHub Action passes the file named in its [`config` input](github-action.md#inputs).

Without a config file every key has its default. Some keys can be overridden on the command line; see [Command line](cli.md#options).

## Example

```json
{
  "referenceUrl": "https://production.example.com",
  "testUrl": "https://staging.example.com",
  "exclude": ["**/admin/**", "**/user/**"],
  "viewports": [
    { "name": "desktop", "width": 1920, "height": 1080 },
    { "name": "mobile", "width": 375, "height": 667 }
  ],
  "extraHTTPHeaders": {
    "Authorization": "Basic dXNlcjpwYXNz"
  },
  "blockHosts": ["*.chat-widget.example.com"],
  "mask": [".my-random-teaser"],
  "hide": ["#my-cookie-banner"]
}
```

The example sets only keys that differ from the defaults. [`playwright-vrt.config.example.json`](../playwright-vrt.config.example.json) is a longer starting point; some of its values differ from the defaults in the table below.

`extraPaths` is not in this example: a path that does not exist on your site fails the run. See [Extra paths](url-selection.md#extra-paths). `paths` is not in it either: it replaces the sitemap and the selection. See [Closed set of paths](url-selection.md#closed-set-of-paths).

## Keys

Nested keys are written as objects: `settle.scroll` is `"settle": { "scroll": false }`.

| Key | Default | Description |
|---|---|---|
| `referenceUrl` | unset | Host the baselines are taken from. If unset, the test host is its own reference; see [Baseline and cache](baseline-and-cache.md#where-the-baseline-comes-from). |
| `testUrl` | unset | Host compared against the baselines. Required, in the file or with `--test`. |
| `sitemapPath` | `/sitemap.xml` | Path of the sitemap on the reference host, or an absolute URL. Ignored with `paths`. See [URL selection](url-selection.md#collect-filter-select). |
| `maxUrls` | `25` | Upper limit of URLs tested (a positive integer), `extraPaths` included; only `extraPaths` can exceed it. `--max-urls` overrides it. Ignored with `paths`. See [URL selection](url-selection.md). |
| `selection` | `sectionRotation` | How the URLs are picked when there are more than `maxUrls`: `sectionRotation`, `ordered` (the first `maxUrls`) or `reverse` (the last `maxUrls`). Ignored with `paths`. See [Strategies](url-selection.md#strategies). |
| `extraPaths` | unset | Paths always tested, before the selected URLs, for example `["/de/cart"]`. They count against `maxUrls`; see [Extra paths](url-selection.md#extra-paths). Cannot be combined with `paths`. |
| `paths` | unset | Closed list of paths on the reference host, for example `["/", "/de/contact"]`. Exactly these are tested, and the sitemap is not read. See [Closed set of paths](url-selection.md#closed-set-of-paths). |
| `exclude` | `[]` | Glob patterns (micromatch) matched against the path and query string. `"/de/**"` matches `/de` and everything below it; `"/de"` matches only the page `/de`. A matching URL is not tested. Use it for URLs that behave differently on the two hosts (redirects to other domains, SSO, search). Ignored with `paths`. |
| `include` | `["*"]` | Glob patterns like in `exclude`; only matching URLs are tested. `*` matches every path. An empty list tests every URL. Ignored with `paths`. |
| `crawlOptions.maxDepth` | `1` | Has no effect: the crawler reads the homepage and the links on it only. |
| `crawlOptions.removeTrailingSlash` | `true` | The crawler removes the trailing slash from the links it finds. Ignored with `paths`. See [URL selection](url-selection.md#collect-filter-select). |
| `viewports` | `desktop`, 1920×1080 | One Playwright project per viewport. A list in the config replaces the default. Each entry needs `name`, `width` and `height`. |
| `threshold.maxDiffPixels` | `500` | Differing pixels tolerated per screenshot. Same budget on every URL regardless of page length. |
| `threshold.maxDiffPixelRatio` | unset | Share of differing pixels tolerated (0–1). When both budgets are set, Playwright applies the stricter one; setting either one replaces the default budget. |
| `threshold.threshold` | unset (Playwright's default, 0.2) | Per-pixel colour tolerance (0–1). |
| `extraHTTPHeaders` | `X-Automated-By: iqual/playwright-vrt` | Request headers for the reference and test hosts. Own headers are merged with the default. See [Request headers](how-it-works.md#request-headers). |
| `blockHosts` | `[]` | Additional hosts to block during screenshots (`"host"` or `"*.domain"`), added to the built-in list. See [Blocked hosts](how-it-works.md#blocked-hosts). |
| `blockDefaultHosts` | `true` | `false` drops the built-in list of blocked hosts. |
| `mask` | `[]` | Additional CSS selectors masked in the screenshot, added to the built-in list. See [Masking and hiding](how-it-works.md#masking-and-hiding). |
| `maskDefaults` | `true` | `false` drops the built-in list of masked selectors. |
| `hide` | `[]` | Additional CSS selectors removed with `display: none`, added to the built-in list. See [Masking and hiding](how-it-works.md#masking-and-hiding). |
| `hideDefaults` | `true` | `false` drops the built-in list of hidden selectors. |
| `locale` | `de-CH` | Browser locale for both sides. |
| `timezoneId` | `Europe/Zurich` | Browser timezone for both sides. |
| `workers` | `3` | Parallel Playwright workers, a positive integer. |
| `preflight` | `true` | One plain request per URL on both hosts before the screenshots. See [Pre-flight](how-it-works.md#pre-flight). |
| `settle.scroll` | `true` | Scroll through the page once before the capture. See [Capture](how-it-works.md#capture). |
| `settle.waitForImages` | `true` | Wait until the images that can appear in the screenshot have loaded or failed. See [Capture](how-it-works.md#capture). |

## Validation

The config is checked before Chromium is installed and before any request is sent. A config error stops the run with exit code 2. These are config errors:

- The file does not exist or is not valid JSON.
- `testUrl` is missing, or `testUrl` or `referenceUrl` is not a valid URL.
- `viewports` is empty, or a viewport has no `name` or a `width` or `height` of 0 or less.
- `threshold.maxDiffPixelRatio` or `threshold.threshold` is outside 0–1, or `threshold.maxDiffPixels` is below 0.
- `maxUrls` or `workers` is not a positive integer.
- `selection` is not one of `sectionRotation`, `ordered` or `reverse`.
- `extraPaths` or `paths` is not a list, or an entry is not a path on the reference host starting with `/`.
- `paths` is an empty list, or `paths` and `extraPaths` are both set.

An unknown top-level key prints `Unknown config key(s) ignored: ...` and is ignored. Unknown keys inside `threshold`, `settle` and `crawlOptions` are not reported. Keys that have no effect because `paths` is set print a warning too; see [Closed set of paths](url-selection.md#closed-set-of-paths).

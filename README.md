# iqual VRT

**Standalone Visual Regression Testing CLI tool using [Playwright](https://github.com/microsoft/playwright) 🎭**

Zero-installation visual regression testing (VRT) that runs directly in CI/CD. Scale your visual regression testing efforst with a simple config file.

## Quick Start

```sh
npx @iqual/playwright-vrt run \
  --reference https://production.example.com \
  --test https://staging.example.com
```

That's it! The tool will:

- Auto-install the correct Chromium version (matching the pinned Playwright dependency)
- Auto-discover URLs from your sitemap (or crawl the homepage)
- Create baseline screenshots from the reference URL
- Compare against test environment
- Generate visual diff report in `playwright-report/`

> [!TIP]
> Using `--reference` is optional, but requires a baseline if it is not set. You can always (re-)create a baseline with `--udpate-baseline`.

## Why Use This?

- **No per-project code setup** - Just run `npx @iqual/playwright-vrt run --test <url>` or `--config <file>`
- **Smart defaults** - Works without a config file
- **Flexible** - Use CLI args for quick tests, config files for complex setups
- **CI/CD optimized** - Allows caching baselines, auto-detects config changes

## Usage with config

For more advanced setups, or to allow the generation of configuration files it is also possible
to add a `playwright-vrt.config.json` config file in your current working directory:

```json
{
  "referenceUrl": "https://production.example.com",
  "testUrl": "https://staging.example.com",
  "maxUrls": 25,
  "exclude": ["**/admin/**"]
}
```

Then run the VRT using the `--config` flag:

```bash
# Run with config file (includes both URLs)
npx @iqual/playwright-vrt run --config ./playwright-vrt.config.json
```

## Features

- ✅ **Zero code** - Run with `npx`, no custom code needed
- ✅ **Auto browser install** - Automatically installs the correct Chromium version
- ✅ **Auto URL discovery** - Sitemap parsing + crawler fallback
- ✅ **Smart caching** - Reuses URLs and baselines, avoids hitting production
- ✅ **Multi-viewport** - Test desktop, mobile, tablet simultaneously
- ✅ **Standard reports** - Playwright HTML reports with visual diffs
- ✅ **CI/CD ready** - Built for GitHub Actions, GitLab CI, etc.

## Configuration

Full config example (includes URLs + advanced settings):

```json
{
  "referenceUrl": "https://production.com",
  "testUrl": "https://staging.com",
  "sitemapPath": "/sitemap.xml",
  "maxUrls": 25,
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

### Options

| Key | Default | Description |
|-----|---------|-------------|
| `referenceUrl` / `testUrl` | – | Hosts to compare. Baselines are taken from `referenceUrl`. |
| `sitemapPath` | `/sitemap.xml` | Sitemap on the reference host; crawler fallback (homepage links) if it fails. |
| `maxUrls` | `25` | Upper limit of URLs tested (a positive integer), `extraPaths` included. A smaller list (after `include`/`exclude`) is tested in full; only `extraPaths` can exceed it (see there). `--max-urls` overrides it. |
| `selection` | `sectionRotation` | How the `maxUrls` URLs are picked from the filtered list. `sectionRotation`: homepage and language roots first (a variant with a query string such as `/?page=2` counts as a single top-level page), then one URL per section per round, largest sections first (a section is the first path segment after an optional language prefix; single top-level pages share one group), so one large section can't take the whole budget. `ordered`: the first `maxUrls` entries in sitemap order (behaviour before v0.8). `reverse`: the last `maxUrls` entries. All are deterministic; a sitemap with at most `maxUrls` URLs is tested in full. Language prefixes are `de`, `fr`, `it`, `en` and `rm`; on a site with another language prefix each language becomes a section of its own, and the selection stays deterministic. The sections and their picks are listed in a folded table in `summary.md` and under `selection` in `summary.json`, together with the source (sitemap or crawler). |
| `extraPaths` | unset | Paths always tested in addition to the sitemap, e.g. `["/de/cart", "/de/checkout"]` (pages the automatic selection can't know are important, also ones not in the sitemap). They ignore `include`/`exclude`, come first and count against `maxUrls`: 2 paths with `maxUrls: 25` leave 23 URLs from the sitemap. A path that is also in the sitemap counts once. With as many or more paths than `maxUrls`, every path is still tested (so more than `maxUrls` URLs can run) and no URL from the sitemap is added, not even the homepage; the CLI then prints a warning. An extra path that the reference host answers with 404 or 410 gets no baseline and fails with that reason (also on a cached run), so a typo or a removed page does not pass by comparing two error pages; other errors on an extra path are reported like on any other URL. |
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

## CLI Options

```bash
npx @iqual/playwright-vrt run \
  --test <url>           # Test URL (required if no config)
  --config <path>        # Config file (required if no --test)
  --reference <url>      # Reference URL (optional, for comparison)
  --output <dir>         # Output directory
  --max-urls <number>    # Limit URLs to test
  --project <name>       # Test specific viewport only
  --verbose              # Detailed logging
  --update-baseline      # Force regenerate URLs and baseline snapshots
  --skip-install         # Skip automatic Chromium installation
  --clean                # Remove all cached data

Note: If no --reference is provided and no baseline exists, you must use --update-baseline
```

## Caching & Performance

## Baseline Behavior

The tool requires a **reference URL** or an **existing baseline** to run:

**With explicit reference URL:**

- Provided via `--reference` flag or `referenceUrl` in config
- Baseline is created/updated from the reference system
- Test URL is compared against this baseline

**Without explicit reference URL:**

- **First run**: You must use `--update-baseline` to create initial baseline from test URL
- **Subsequent runs**: Compares test URL against cached baseline
- Fails if no baseline exists and `--update-baseline` not set

This prevents accidentally creating baselines from the wrong environment.

The tool intelligently caches URLs and baseline snapshots based on your **configuration**:

**First run:**

- Collects URLs from sitemap/crawler
- Creates baseline snapshots from `referenceUrl`
- Stores cache validation hashes
- Tests against `testUrl`

**Subsequent runs:**

- Validates cache by checking config and test file hashes
- If cache is valid: reuses URLs and baseline snapshots
- If cache is invalid: automatically regenerates (config/test changed)
- Only tests against `testUrl` (reference system not touched when cache is valid!)

**Automatic cache invalidation:**

The cache is automatically invalidated and regenerated when:

- Configuration changes (URLs, viewports, filters, thresholds, etc.)
- Test file (`vrt.spec.js`) changes in the package

The hash is based on the **final merged config object**, not the config file itself.

**Force update:**

```bash
npx @iqual/playwright-vrt run --config config.json --update-baseline
```

This regenerates both URLs and baseline snapshots from the reference system regardless of cache validity.

**Directory structure:**

- `playwright-snapshots/` - Cached URLs + baseline screenshots + `plan.json` (cache this in CI!)
- `playwright-report/` - HTML test report + results
- `playwright-tmp/` - Temporary test artifacts (auto-cleared)

## GitHub Actions

This project provides a composite GitHub Action for easy integration. It handles Node.js setup, baseline caching, running the tests, and uploading the report artifact.

```yaml
- name: Visual Regression Tests
  uses: iqual-ch/playwright-vrt@v0
  with:
    config: playwright-vrt.config.json
```

### Action Inputs

| Input | Description | Required | Default |
|-------|-------------|----------|---------|
| `config` | Path to `playwright-vrt.config.json` file | No | |
| `node-version` | Node.js version to use | No | `24` |
| `cache` | Enable caching of baseline snapshots | No | `true` |
| `cache-key` | Additional cache key for baseline snapshots. The CLI version and the config file hash are always part of the key, and the cache is only saved when the run succeeds. | No | `default` |
| `upload-report` | Upload Playwright HTML report as artifact | No | `true` |
| `report-name` | Name of the uploaded report artifact | No | `vrt-report` |
| `working-directory` | Working directory for the VRT run | No | `.` |
| `summary-retention-days` | Retention of the small `<report-name>-summary` artifact (`summary.md`, `summary.json`, `results.json`, `plan.json`) | No | `90` |

The action appends `summary.md` to the GitHub step summary and uploads it as a separate, long-lived artifact so post-mortems survive the retention period of the full report.

## How It Works

1. **Collect URLs** - Parse sitemap or crawl site (cached after first run)
2. **Filter & select** - Apply include/exclude patterns, add the `extraPaths`, fill up to maxUrls from the sitemap (`selection`, section rotation by default)
3. **Pre-flight** - One request per URL on both hosts (warm-up, redirects, status log)
4. **Create baseline** - Screenshot all URLs from `referenceUrl` (cached after first run). URLs whose reference screenshot fails (timeout, unstable page, HTTP error) are listed with the reason and fail in the test phase as "no baseline"; the test phase never writes a baseline, so a test screenshot can't become the golden.
5. **Run tests** - Screenshot all URLs from `testUrl` and compare. Before each capture the page is scrolled through once, images and fonts are awaited, third-party hosts from `blockHosts` are blocked, and `mask`/`hide` selectors are applied. A throwaway full-page capture settles what the capture itself triggers (resize handlers, lazy images).
6. **Generate report** - Playwright HTML report with diffs, plus `summary.md` / `summary.json` (visual differences with their pixel count, missing baselines with reasons, pre-flight notes) in the output directory.

All URLs and baseline snapshots are cached in `playwright-snapshots/` to minimize load on your production system.

## Exit Codes

- `0` - All tests passed
- `1` - Visual differences detected, or URLs without a baseline from the reference host
- `2` - Configuration or runtime error, or no baseline could be created at all

## Development

```bash
npm ci
npm run typecheck
npm run build
npm run test:unit
npm run test:e2e
```

Unit tests live in `test/unit/` (run with tsx against the sources). E2E tests in `test/e2e/` start two local HTTP servers and run the built CLI against them (they need the built `dist/` and an installed Chromium). Both run on GitHub Actions for pushes to `main` and pull requests.

## Requirements

- [Node.js](https://nodejs.org) v24+ (for `npx` command)
- Chromium is installed automatically (use `--skip-install` to disable)

# How a run works

This page describes what a run does, step by step, and how a page is prepared before it is compared.

## Steps

1. **Collect the URLs.** The run reads the sitemap of the reference host, or a list of sitemaps, with the hreflang alternates. When no URL can be read from any sitemap, it takes the links on the homepage of the reference host instead. The list is cached; see [Baseline and cache](baseline-and-cache.md).
2. **Filter and select.** It applies `include` and `exclude`, puts the `extraPaths` first and fills up to `maxUrls` by `selection`, with a share per language on a site in several languages. See [URL selection](url-selection.md).
3. **Pre-flight.** It sends one request per URL to both hosts, to warm them up, follow redirects and log status differences. See [Pre-flight](#pre-flight).
4. **Create the baseline.** It takes a screenshot of every URL on the reference host. The baseline is cached; see [Baseline and cache](baseline-and-cache.md). A URL whose reference screenshot fails (a timeout, an unstable page, a Cloudflare challenge or a missing extra path found by pre-flight) is listed with the reason and fails in the test phase as "no baseline"; see [Comparison](#comparison).
5. **Run the tests.** It takes a screenshot of every URL on the test host and compares it with the baseline. See [Capture](#capture).
6. **Write the report.** It writes the Playwright HTML report with the diffs, and `summary.md` and `summary.json`, to the output directory. See [Reports](reports.md).

## Pre-flight

With `preflight: true` (the default), the run sends one plain GET request per URL to both hosts before the screenshots. Each request follows up to 10 redirects and times out after 60 s. The reference host gets four requests in parallel, the test host one at a time. `preflight: false` skips the requests.

- It warms up a cold test site, so that every page has been rendered once before the timed screenshots.
- It follows an on-host redirect of the reference host (for example `/` → `/de`), so both sides are compared on the same path.
- It logs status anomalies to the summary; see [Pre-flight notes and plan.json](reports.md#pre-flight-notes-and-planjson).
- A Cloudflare challenge is recognised by the response header `cf-mitigated: challenge`. A reference URL answered by a Cloudflare challenge, or an `extraPaths` entry answered with 404 or 410, gets no baseline and fails with that reason. Nothing else is excluded by pre-flight.

The test host gets one request per URL on every run. Which requests the reference host gets with a valid cache is described under [When the cache is reused](baseline-and-cache.md#when-the-cache-is-reused).

## Capture

Each page is prepared in the same way on both hosts, in this order:

1. Open the page and wait for the `load` event, up to 45 s.
2. Wait for the network to become idle, up to 10 s. When it does not, the capture goes on; this is not an error.
3. Hide the `hide` selectors; see [Masking and hiding](#masking-and-hiding).
4. Switch lazy images to eager loading.
5. Scroll through the page once (`settle.scroll`), so that lazy images and scroll-triggered effects fire identically on both sides.
6. Wait for the images (`settle.waitForImages`), up to 10 s, until all `<img>` that can appear in the screenshot have loaded or failed. Hidden or off-screen ones (closed tabs, slides outside the page width) are skipped.
7. Wait for the fonts.
8. Take a throwaway full-page capture. It settles what the capture itself triggers (resize handlers, lazy images); images that start loading then are awaited again.
9. Take the screenshot, up to 30 s, and compare it; see [Comparison](#comparison).

The screenshot settings:

- Full page, clipped to the viewport width so that an overflowing element cannot widen the image.
- Device scale factor 1, reduced motion, and animations disabled.
- The locale and timezone of `locale` and `timezoneId`.
- Each entry of `viewports` is a Playwright project with its own baselines.
- TLS certificate errors are ignored on `localhost`, `*.localhost` and hosts ending in `ddev.site`, also in pre-flight.

## Request headers

The headers in `extraHTTPHeaders` are sent with the sitemap requests, the pre-flight requests and the screenshots. During the screenshots they go to the reference and test hosts only. The sitemap requests send them to the hostname of the reference host only: a sitemap on another host gets none, whether `sitemapPath`, a sitemap index or a redirect leads there. After a redirect to another host or port, `Authorization` and `Cookie` are not sent any more. The crawler fallback sends them with every request the homepage makes, third-party hosts included. Own headers are merged with the default `X-Automated-By: iqual/playwright-vrt`.

## Blocked hosts

During the screenshots, requests to blocked hosts are aborted and the hosts are made unresolvable in the browser. A pattern is a host (`"cdn.example.com"`) or a domain with all its subdomains (`"*.example.com"`).

The built-in list covers Cloudflare challenges, analytics and tag managers, ad and social network hosts, session recording, consent management and chat widgets. The list is `DEFAULT_BLOCK_HOSTS` in [`src/config.ts`](../src/config.ts). `blockHosts` adds hosts to it; `blockDefaultHosts: false` drops the built-in list.

## Masking and hiding

The selectors in `mask` are masked in the screenshot: the element keeps its size and position and is drawn as a magenta (`#FF00FF`) box, so its content is not compared. The built-in list (`DEFAULT_MASK` in [`src/config.ts`](../src/config.ts)) covers captchas, Google Maps, YouTube and Vimeo iframes, and `<video>`. `maskDefaults: false` drops it.

The selectors in `hide` are removed with `display: none` before the page is scrolled, so they take no space. The built-in list (`DEFAULT_HIDE` in [`src/config.ts`](../src/config.ts)) covers the reCAPTCHA badge and common cookie banners and chat widgets. `hideDefaults: false` drops the list in `src/config.ts` only.

The rules in [`tests/vrt.css`](../tests/vrt.css) always apply: animations and transitions are set to zero, and `#cookiebanner`, `#usercentrics-root`, `#CybotCookiebotDialog`, `.cookiebot-page-overlay`, `#klaro`, `.cc-window`, `.cc-compliance` and `#drupal-live-announce` are hidden.

## Comparison

Playwright's `toHaveScreenshot` compares the screenshot of the test host with the baseline of the same URL and viewport. `threshold.threshold` decides whether a pixel differs; `threshold.maxDiffPixels` and `threshold.maxDiffPixelRatio` decide how many pixels may differ. See the [threshold keys](configuration.md#keys). A screenshot with another size than the baseline fails.

The test phase never writes a baseline, so a test screenshot cannot become the baseline: a URL without a baseline fails.

## Retries and timeouts

- A failed test is retried once, or twice when the environment variable `CI` is set, as on GitHub Actions. A test that passes on a retry is reported as flaky and counts as passed.
- Each test (one URL in one viewport) times out after 120 s.
- The timeouts within a test are listed under [Capture](#capture), the timeout of a pre-flight request under [Pre-flight](#pre-flight), the timeout and the retries of a sitemap under [Reading the sitemap](url-selection.md#reading-the-sitemap).

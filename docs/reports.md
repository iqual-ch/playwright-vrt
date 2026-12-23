# Reports

This page describes the files a run writes and how to read them when a run fails.

## Files written

| Directory | Contents |
|---|---|
| `playwright-snapshots/` | The cache, kept between runs: `urls.json` (the selected URLs), `selection.json` (the selection data; see [URL selection](#url-selection)), `plan.json` (the pre-flight results), `.cache-hash.json`, `baseline-complete.json` (only with a [complete baseline](baseline-and-cache.md#complete-baseline)) and the baseline screenshots. See [Baseline and cache](baseline-and-cache.md). |
| `playwright-report/` | The HTML report, `results.json` (Playwright's JSON report), `summary.md` and `summary.json`. `--output` sets another directory. |
| `playwright-tmp/` | Temporary test artifacts of Playwright (screenshots, and traces of failed tests). Playwright clears it at the start of each run. |

`playwright-snapshots/` and `playwright-tmp/` are always in the working directory.

## HTML report

`playwright-report/index.html` is the Playwright HTML report of the test phase. It has one test per URL and viewport, with the screenshot, and for a failed comparison the expected, actual and diff images. A trace is kept for failed tests. A URL whose baseline capture failed appears as skipped, and so does a test that an [early stop](how-it-works.md#early-stop) kept from starting. Code snippets are left out. Open it with:

```sh
npx playwright show-report playwright-report
```

The baseline phase writes its report to the same directory first; the test phase replaces it.

## Summary

The run writes `summary.md` and `summary.json` to the output directory. `summary.md` has these sections, in this order:

1. A header with the Reference and Test hosts.
2. The "Baseline:" line; see [Baseline line](#baseline-line).
3. "Stopped early: ...", with the number of failed and not tested URLs, after an [early stop](how-it-works.md#early-stop).
4. A table with Passed, Failed and Total, and Not tested when a test did not run to the end. Passed includes the flaky tests; their number is shown in brackets.
5. "Visual differences": failed tests that have a baseline, with the number of differing pixels and their ratio, or the size mismatch. A page that failed for another reason on the test host is listed here too, with the first line of the error.
6. "No baseline from the reference host": tests that failed because the baseline capture failed, with the error of that capture.
7. "Not tested (stopped early)": tests that did not run to the end because of the early stop. The title is "Not tested" when the test phase ended early for another reason.
8. "Flaky (passed on retry)".
9. "Pre-flight notes"; see [Pre-flight notes and plan.json](#pre-flight-notes-and-planjson).
10. "URL selection", folded; see [URL selection](#url-selection).

Items 3 and 5 to 9 appear only when they have entries.

### Baseline line

The line says where the baseline of the run comes from:

- `Baseline: captured in this run`: every URL has a baseline.
- `Baseline: captured in this run, incomplete (<n> without a baseline)`.
- `Baseline: captured in this run for <viewport> only`: a run with `--project`. `, incomplete (<n> without a baseline)` follows when a capture failed.
- `Baseline: reused, captured <time>`: a cached baseline that is complete.
- `Baseline: reused (incomplete or of unknown age)`: a cached baseline without a valid [`baseline-complete.json`](baseline-and-cache.md#complete-baseline).

### summary.json

`summary.json` has the same data:

| Field | Meaning |
|---|---|
| `generatedAt` | Time of the summary (ISO 8601). |
| `referenceUrl`, `testUrl` | The two hosts. |
| `passed`, `failed`, `flaky`, `notRun`, `total` | Test counts. `passed` includes the flaky tests; `notRun` are the tests that did not run to the end. |
| `stoppedEarly` | Only after an early stop: `budget` (the number of failed tests that stops the phase), `failedUrls`, `totalUrls` and `notTested` (the URLs not tested and not failed). |
| `baseline` | `source` (`captured` or `reused`), `complete`, and `createdAt` for a complete baseline. |
| `outcomes[]` | One entry per URL and viewport: `url`, `project` (the viewport name), `status` (`passed`, `failed`, `flaky`, `skipped` or `notRun`), `message` (the error of a failed test) and `noBaseline` (the error of the baseline capture, when the test failed for lack of a baseline). |
| `preflightNotes[]` | `url` and `notes` of every URL with pre-flight notes. |
| `selection` | The URL selection; see [URL selection](#url-selection). |

## URL selection

`summary.md` ends with a folded "URL selection" block: one sentence with the strategy, how many URLs were tested out of how many (extra paths counted apart) and the source, then a table with the URLs and picks per section. For example:

> sectionRotation: 6 of the 12 sitemap URLs in 4 sections tested (12 in the sitemap before include/exclude).

This is the sentence for the [example](url-selection.md#example); the homepage and language roots count as the section `/`.

`summary.json` has the same data under `selection`, and `playwright-snapshots/selection.json` keeps it for cached runs:

| Field | Meaning |
|---|---|
| `strategy` | The `selection` used. |
| `source` | `sitemap`, or `crawl` when the crawler fallback was used. |
| `total` | URLs in the source, before `include`/`exclude` and before duplicates are removed. |
| `filtered` | Distinct URLs the selection picked from: the filtered source URLs plus the extra paths not among them. |
| `sections` | `section`, `total` and `picked` per group; the extra paths are the group `(extra paths)`. |

## Pre-flight notes and plan.json

[Pre-flight](how-it-works.md#pre-flight) writes `playwright-snapshots/plan.json`: `generatedAt`, `referenceUrl`, `testUrl` and one entry per URL with these fields:

| Field | Meaning |
|---|---|
| `url` | The URL as collected from the reference host. |
| `path` | Path and query string opened on both hosts. After an on-host redirect of the reference host, the final path. |
| `reference`, `test` | The pre-flight request on each host: `status` (0 on a network error or timeout), `finalUrl`, `error`, `challenge` (`cloudflare`) and `ms`. |
| `notes` | The pre-flight notes. |
| `extraPath` | `true` for a URL from `extraPaths`. |
| `referenceBlocked` | Why the reference is not captured; the baseline fails with this reason. |
| `baselineFailed` | The error of the failed baseline capture, per viewport. |

The pre-flight notes are:

- `reference unreachable: <error>` and `test unreachable: <error>`
- `reference redirects off-host to <origin>` and `test redirects off-host to <origin>`
- `reference HTTP <status>` and `test HTTP <status>`, for a status of 400 or above
- `status mismatch: reference <status>, test <status>`
- `test blocked by a Cloudflare challenge (HTTP <status>)`
- `reference blocked by a Cloudflare challenge (HTTP <status>)`
- `extra path not found on the reference host (HTTP <status>)`, for an extra path answered with 404 or 410

A URL with notes is still tested. The last two notes also set `referenceBlocked`: the URL gets no baseline and fails with that reason.

## Reading a failed run

Go through the sections of `summary.md`:

- **Visual differences.** The test host differs from the baseline by more than the [threshold](configuration.md#keys) allows. Open the HTML report to see the diff. If the change is intended, create a new baseline ([Forcing a new baseline](baseline-and-cache.md#forcing-a-new-baseline)). If the difference comes from content that changes on every load, mask or hide it ([Masking and hiding](how-it-works.md#masking-and-hiding)), or `exclude` the URL. A size mismatch means the page height differs. An entry without a pixel count is a page that could not be captured on the test host; the message is the first line of the error. `A snapshot doesn't exist at ...` means that the baseline file for this viewport and operating system is missing, for example because the baseline was created on another operating system or with `--project` for another viewport; see [Where the baseline comes from](baseline-and-cache.md#where-the-baseline-comes-from). Create a new baseline: [`--update-baseline`](baseline-and-cache.md#forcing-a-new-baseline) on the command line, or [a new cache key](github-action.md#regenerating-the-baseline) in the GitHub Action.
- **No baseline from the reference host.** The capture on the reference host failed; the entry gives the error, and the [pre-flight note](#pre-flight-notes-and-planjson) of the URL often names the cause. Fix the cause first: for a Cloudflare challenge, let the runner's requests pass the firewall of the reference host (for example a rule that matches a header set with `extraHTTPHeaders`); for `extra path not found`, correct or remove the entry in `extraPaths`; for a timeout, check the page on the reference host or `exclude` it. Then create a new baseline with [`--update-baseline`](baseline-and-cache.md#forcing-a-new-baseline). In the GitHub Action the next run does this by itself, because an incomplete baseline is [not saved](github-action.md#baseline-cache).
- **Not tested.** The run stopped early because too many tests failed, or the test phase was interrupted. Look at the failed pages first: after a broken deploy they often share one cause. To see every difference, set `"failFast": false`; see [Early stop](how-it-works.md#early-stop).
- **Flaky (passed on retry).** These tests passed and do not fail the run. A page that is often flaky is a candidate for `mask`, `hide` or `exclude`.
- **Pre-flight notes.** Differences between the hosts that pre-flight found before the screenshots. Use `exclude` for URLs where they are expected; extra paths ignore `exclude`.
- **URL selection.** Check that the tested pages are the ones you expect; see [URL selection](url-selection.md).

A run that ends with exit code 2 stopped before or during the tests and may have written no summary; the console output names the error. See [Exit codes](cli.md#exit-codes).

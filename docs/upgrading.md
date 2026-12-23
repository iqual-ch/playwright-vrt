# Upgrading

This page lists, newest first, the changes of each release that alter behaviour or need action. The full list of changes is in the [GitHub releases](https://github.com/iqual-ch/playwright-vrt/releases).

## Unreleased

- **Retries.** A failed comparison is retried once, also in CI, where it was retried twice. The baseline phase keeps two retries in CI. See [Retries and timeouts](how-it-works.md#retries-and-timeouts).
- **Early stop.** From 10 tests on, the test phase stops once 30 % of them failed. The run ends with exit code 1 and lists the rest as "Not tested". Set `"failFast": false` to compare every URL. See [Early stop](how-it-works.md#early-stop).
- **Browser install.** The run downloads only the headless shell of Chromium, or the full Chromium with `--headed`, and installs system libraries only in CI and only when Chromium cannot start. Runners no longer get Playwright's font packages, so text the runner has no font for may look different from 0.8. Outside CI a missing library stops the run with the command to run, instead of calling `sudo`. See [Browser install](how-it-works.md#browser-install).
- **Baseline cache in the GitHub Action.** The action saves a complete baseline also when the comparison fails, so "Re-run failed jobs" compares against the same baseline. An incomplete baseline is no longer saved. See [Baseline cache](github-action.md#baseline-cache).
- **Tall pages.** Pages taller than 16,000 px are compared on their first 16,000 px only, and their baseline images are shorter than before. See [`maxCaptureHeight`](how-it-works.md#capture-height).
- **Reference unavailable.** A reference page that answers with 5xx, 401 or 429, or with a Cloudflare challenge that only the browser sees, no longer becomes the baseline. The URL fails as "Reference unavailable", also when the test host answers with the same error page. A run that compared two error pages and passed now fails. `exclude` such URLs, or set the `Authorization` header for basic auth. See [Baseline capture](how-it-works.md#baseline-capture).
- **Invalid run.** When the reference fails for 30 % of the tests (from 10 tests on, unless `failFast` is `false`) or for every test, nothing is compared and the run ends with exit code 2. See [Invalid run](how-it-works.md#invalid-run).
- **Summary.** Screenshot timeouts and unstable pages are listed under "Capture failed on the test host" instead of "Visual differences".
- **Test-only report.** The summary has the new section "Only on the test host (report only)" with broken resources and JS errors that the reference host did not have. It adds no request and never changes the result. See [Test-only report](test-only-report.md).

## 0.8.1

A run in which Playwright ends without results now stops with exit code 2. Before, when the Playwright process of the test phase was killed, the run could report "All visual tests passed" although nothing was compared. A run also stops with exit code 2 when Playwright fails outside a test although every test passed, or when it runs no test, for example because of a mistyped `--project`. See [Exit codes](cli.md#exit-codes).

## 0.8

`sectionRotation` is the new default. On most sites with more than `maxUrls` URLs (after `include`/`exclude`) it tests other URLs than 0.7, and they get new baselines. `exclude`, `mask` or `hide` settings tuned for the old URLs may need a look: check the section table and the results of the first run. To keep the previous picks, set `"selection": "ordered"`.

`maxUrls` must now be a positive integer. 0.7 read `0` and `null` as 25 and accepted a number in a string (`"10"`); now these values and a negative `--max-urls` stop the run with a config error.

The local cache is now tied to the CLI version, so the first run after the upgrade regenerates the URLs. A run without a reference URL (testing a site against its own baseline) then stops with "No baseline snapshots found"; run it once with `--update-baseline`.

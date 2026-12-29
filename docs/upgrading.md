# Upgrading

This page lists, newest first, the changes of each release that alter behaviour or need action. The full list of changes is in the [GitHub releases](https://github.com/iqual-ch/playwright-vrt/releases).

## Unreleased

The built-in cookie banner of iqual CMS (`[data-icms-consent]`) is hidden by default. Placeholders of embeds that wait for consent stay visible, because they are page content.

## 0.8.1

A run in which Playwright ends without results now stops with exit code 2. Before, when the Playwright process of the test phase was killed, the run could report "All visual tests passed" although nothing was compared. A run also stops with exit code 2 when Playwright fails outside a test although every test passed, or when it runs no test, for example because of a mistyped `--project`. See [Exit codes](cli.md#exit-codes).

## 0.8

`sectionRotation` is the new default. On most sites with more than `maxUrls` URLs (after `include`/`exclude`) it tests other URLs than 0.7, and they get new baselines. `exclude`, `mask` or `hide` settings tuned for the old URLs may need a look: check the section table and the results of the first run. To keep the previous picks, set `"selection": "ordered"`.

`maxUrls` must now be a positive integer. 0.7 read `0` and `null` as 25 and accepted a number in a string (`"10"`); now these values and a negative `--max-urls` stop the run with a config error.

The local cache is now tied to the CLI version, so the first run after the upgrade regenerates the URLs. A run without a reference URL (testing a site against its own baseline) then stops with "No baseline snapshots found"; run it once with `--update-baseline`.

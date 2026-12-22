# Baseline and cache

This page explains where the baseline comes from, what is cached between runs and when the cache is regenerated.

## Where the baseline comes from

The run needs a reference host or an existing baseline:

- With a reference host (`--reference` or `referenceUrl`), the baseline is created from the reference host, and the test host is compared against it.
- Without a reference host, the test host is its own reference. The first run needs `--update-baseline` to create the baseline from the test host; later runs compare the test host against that baseline. Without a valid cache and without `--update-baseline`, the run stops with an error; see [Exit codes](cli.md#exit-codes).

This prevents creating a baseline from the wrong environment by accident.

The baseline screenshots are stored in `playwright-snapshots/vrt.spec.js-snapshots/`. Their file names end in `-<viewport>-<platform>.png`, for example `-desktop-linux.png`, so a baseline is only found on the operating system that created it.

## What is cached

The first run collects the URLs, creates the baseline from the reference host, stores the cache hashes and tests the test host. It keeps the result in `playwright-snapshots/`; [Files written](reports.md#files-written) lists the files.

`playwright-snapshots/.cache-hash.json` holds the CLI version, the hash of the config, the hash of the shipped test file `tests/vrt.spec.js` and a timestamp.

## Complete baseline

A baseline is complete when every URL was captured in every viewport. The run then writes `playwright-snapshots/baseline-complete.json` with the time, the CLI version and the number of tests (URLs × viewports).

The file is removed when a run starts to capture a new baseline, or when the number of tests no longer matches. A run with `--project` never writes it, because it captures one viewport only.

## When the cache is reused

Each run compares `.cache-hash.json` with the current CLI version, config and test file. If they match, the cache is valid: the run reuses the URLs and the baseline and takes screenshots of the test host only. If they do not match, the URLs and the baseline are regenerated.

With a valid cache the reference host gets no request for the URLs whose pre-flight result is stored in `plan.json`. The stored list (`playwright-snapshots/urls.json`) is reused, so the [URL selection](url-selection.md) only runs again when the cache is regenerated.

- A URL whose baseline capture failed stays without a baseline until the cache is regenerated.
- The baseline of an [invalid run](how-it-works.md#invalid-run) is not reused. The next run keeps the stored URLs, but checks the reference host again and captures the baseline again.
- A baseline created with `--project` exists for that viewport only. A later cached run without `--project` fails the other viewports with `A snapshot doesn't exist at ...`.

## When the cache is regenerated

The cache is regenerated when:

- the config changes (URLs, viewports, filters, thresholds, etc.);
- the test file (`vrt.spec.js`) changes in the package;
- the CLI version changes (another version may select other URLs).

The hash covers the config merged with the defaults and the command-line overrides, not the file itself: another layout or key order in the file does not regenerate the cache. The hash includes `testUrl`, `referenceUrl` and `--max-urls`. A run with another `--test` URL, for example one preview environment per pull request, regenerates the URLs and the baseline. `--output`, `--project`, `--verbose` and `--headed` are not part of it.

## Forcing a new baseline

```sh
npx @iqual/playwright-vrt run --config playwright-vrt.config.json --update-baseline
```

This regenerates both the URLs and the baseline from the reference host, whether the cache is valid or not. The GitHub Action has no such option; see [Regenerating the baseline](github-action.md#regenerating-the-baseline). `--update-baseline` overwrites baselines but does not delete the PNG files of URLs that are no longer selected; [`--clean`](cli.md#options) removes everything.

## Caching in CI

Keep `playwright-snapshots/` between runs, separately for each operating system, so that later runs reuse the URLs and the baseline instead of loading every page on the reference host again. Keep `playwright-report/` as an artifact of each run, also when it fails. Save `playwright-snapshots/` only when it holds `baseline-complete.json`: with an incomplete baseline every later run fails on the missing URLs. The GitHub Action does this, except that jobs on different operating systems need their own `cache-key`; see [Baseline cache](github-action.md#baseline-cache).

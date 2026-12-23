# GitHub Action

This page describes the composite action `iqual-ch/playwright-vrt`: its inputs and output, the baseline cache, the artifacts and the CLI version it runs.

The action sets up Node.js, restores the baseline cache, runs the CLI with the config file, adds the summary to the job summary and uploads the report.

## Usage

```yaml
name: Visual regression tests

on: workflow_dispatch

jobs:
  vrt:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - name: Visual regression tests
        uses: iqual-ch/playwright-vrt@v0
        with:
          config: playwright-vrt.config.json
          # Optional:
          # working-directory: frontend
          # report-name: vrt-report
```

The action runs `npx @iqual/playwright-vrt run --config <config>` and passes no other option. There are no inputs for URLs or CLI flags, so the config file sets `testUrl`, and `referenceUrl` to create the baseline. The step fails with the exit code of the CLI; see [Exit codes](cli.md#exit-codes).

### Testing a preview environment

To test another host per pull request, write the config file in a step before the action, for example with `jq` from a committed base file:

```yaml
- name: Write the VRT config
  run: jq --arg url "$PREVIEW_URL" '.testUrl = $url' vrt.base.json > playwright-vrt.config.json
  env:
    PREVIEW_URL: https://pr-${{ github.event.number }}.staging.example.com
```

Each new `testUrl` gives a new cache key and a new baseline; see [When the cache is regenerated](baseline-and-cache.md#when-the-cache-is-regenerated).

## Inputs

| Input | Default | Description |
|---|---|---|
| `config` | `playwright-vrt.config.json` | Config file, relative to `working-directory`. |
| `node-version` | `24.15` | Node.js version to use. |
| `cache` | `true` | Restore and save `playwright-snapshots/`. See [Baseline cache](#baseline-cache). |
| `cache-key` | `default` | Additional cache key for baseline snapshots. See [Baseline cache](#baseline-cache). |
| `upload-report` | `true` | Upload the artifacts `<report-name>` and `<report-name>-summary`. `false` uploads neither. |
| `report-name` | `vrt-report` | Name of the uploaded report artifact. |
| `working-directory` | `.` | Working directory for the VRT run. |
| `summary-retention-days` | `90` | Retention in days of the `<report-name>-summary` artifact. |

## Outputs

| Output | Description |
|---|---|
| `result` | `passed` when the CLI exits with 0, otherwise `failed`. |

## Baseline cache

With `cache: true` the action restores `playwright-snapshots/` in the working directory before the run and saves it after the run. The key is `vrt-baseline-<cache-key>-<CLI version>-<hash of the config file>`. The CLI version is the latest one on npm.

The cache is restored on an exact key match only. It is saved when no cache was restored and the run captured a [complete baseline](baseline-and-cache.md#complete-baseline), also when the comparison then fails. "Re-run failed jobs" therefore compares against the same baseline. The first complete baseline for a key is kept until the config file, the CLI version or `cache-key` changes.

An incomplete baseline is not saved, and a cancelled run saves nothing. The next run then creates the baseline again. A CLI of version 0.8.1 or older does not mark a complete baseline, so nothing is saved with it.

A restored cache is used only if the CLI finds it valid; see [When the cache is reused](baseline-and-cache.md#when-the-cache-is-reused).

The key does not contain the operating system of the runner, and a baseline is only found on the operating system that created it. When jobs on different operating systems use the same config file, give each its own `cache-key`.

## Regenerating the baseline

The action cannot pass `--update-baseline`. To create a new baseline from the reference host, do one of these:

- Change `cache-key`, for example from `default` to `v2`. The next run finds no cache and creates the baseline again. The key can also hold a value that changes by itself, such as the commit SHA, or an input of a `workflow_dispatch` run.
- Delete the cache whose key starts with `vrt-baseline-` in the repository's Actions caches, in the web interface or with `gh cache delete`.

A change of the config file or a new CLI release also leads to a new baseline.

## Artifacts and job summary

The action appends `summary.md` (with the folded [URL selection](reports.md#url-selection) at the end) to the job summary, also when the run fails.

With `upload-report: true` it uploads two artifacts, also when the run fails:

- `<report-name>`: all of `playwright-report/`, with the HTML report. Its traces contain the request headers; see the [warning](how-it-works.md#reference-behind-cloudflare-or-basic-auth).
- `<report-name>-summary`: `summary.md`, `summary.json`, `results.json` and `plan.json`, kept for `summary-retention-days`, so post-mortems survive the retention period of the full report. Missing files are ignored.

To read the full report, download the `<report-name>` artifact, unzip it and run `npx playwright show-report <folder>`. See [Reports](reports.md) for the contents of these files.

## CLI version

The action runs `npx @iqual/playwright-vrt` without a version. `@v0` and `@v0.8.0` select the version of the action file, not of the CLI: every run uses the latest CLI on npm. If the working directory has `@iqual/playwright-vrt` installed in `node_modules`, npx runs that version instead. The `v0` tag is moved to each new 0.x release.

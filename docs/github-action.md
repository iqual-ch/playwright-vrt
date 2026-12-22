# GitHub Action

This project provides a composite GitHub Action for easy integration. It handles Node.js setup, baseline caching, running the tests, and uploading the report artifact.

## Inputs

| Input | Description | Required | Default |
|-------|-------------|----------|---------|
| `config` | Path to `playwright-vrt.config.json` file | No | |
| `node-version` | Node.js version to use | No | `24` |
| `cache` | Enable caching of baseline snapshots | No | `true` |
| `cache-key` | Additional cache key for baseline snapshots. See [Baseline cache](#baseline-cache). | No | `default` |
| `upload-report` | Upload Playwright HTML report as artifact | No | `true` |
| `report-name` | Name of the uploaded report artifact | No | `vrt-report` |
| `working-directory` | Working directory for the VRT run | No | `.` |
| `summary-retention-days` | Retention of the small `<report-name>-summary` artifact (`summary.md`, `summary.json`, `results.json`, `plan.json`) | No | `90` |

## Baseline cache

The CLI version and the config file hash are always part of the cache key, and the cache is only saved when the run succeeds.

## Artifacts and job summary

The action appends `summary.md` (with the folded [URL selection](reports.md#url-selection) at the end) to the GitHub step summary and uploads it as a separate, long-lived artifact so post-mortems survive the retention period of the full report.

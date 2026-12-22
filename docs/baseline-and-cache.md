# Baseline and cache

This page explains where the baseline comes from, what is cached between runs and when the cache is regenerated.

## Where the baseline comes from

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

## What is cached

The tool intelligently caches URLs and baseline snapshots based on your **configuration**:

**First run:**

- Collects URLs from sitemap/crawler
- Creates baseline snapshots from `referenceUrl`
- Stores cache validation hashes
- Tests against `testUrl`

## When the cache is reused

- Validates cache by checking config and test file hashes
- If cache is valid: reuses URLs and baseline snapshots
- If cache is invalid: automatically regenerates (config/test changed)
- Only tests against `testUrl` (reference system not touched when cache is valid!)

With a valid cache the stored list (`playwright-snapshots/urls.json`) is reused, so the selection only runs again when the cache is regenerated.

## When the cache is regenerated

The cache is automatically invalidated and regenerated when:

- Configuration changes (URLs, viewports, filters, thresholds, etc.)
- Test file (`vrt.spec.js`) changes in the package
- The CLI version changes (another version may select other URLs)

The hash is based on the **final merged config object**, not the config file itself.

## Forcing a new baseline

```bash
npx @iqual/playwright-vrt run --config config.json --update-baseline
```

This regenerates both URLs and baseline snapshots from the reference system regardless of cache validity.

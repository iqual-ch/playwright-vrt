# Reports

This page describes the files a run writes and how to read them when a run fails.

## Files written

- `playwright-snapshots/` - Cached URLs (`urls.json`, `selection.json`) + baseline screenshots + `plan.json` (cache this in CI!)
- `playwright-report/` - HTML test report + results
- `playwright-tmp/` - Temporary test artifacts (auto-cleared)

## Summary

The run writes `summary.md` and `summary.json` to the output directory: the visual differences with their pixel count, the missing baselines with reasons, the pre-flight notes and the [URL selection](#url-selection).

## URL selection

`summary.md` ends with a folded "URL selection" block: one sentence with the strategy, how many URLs were tested out of how many (extra paths counted apart) and the source, then a table with the URLs and picks per section. For example:

> sectionRotation: 6 of the 18 sitemap URLs in 5 sections tested (18 in the sitemap before include/exclude).

`summary.json` has the same data under `selection`, and `playwright-snapshots/selection.json` keeps it for cached runs:

| Field | Meaning |
|---|---|
| `strategy` | The `selection` used. |
| `source` | `sitemap`, or `crawl` when the crawler fallback was used. |
| `total` | URLs in the source, before `include`/`exclude` and before duplicates are removed. |
| `filtered` | Distinct URLs the selection picked from: the filtered source URLs plus the extra paths not among them. |
| `sections` | `section`, `total` and `picked` per group; the extra paths are the group `(extra paths)`. |

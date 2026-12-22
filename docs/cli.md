# Command line

This page lists the command-line options of `npx @iqual/playwright-vrt run`, with examples and the exit codes.

## Options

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

## Exit codes

- `0` - All tests passed
- `1` - Visual differences detected, or URLs without a baseline from the reference host
- `2` - Configuration or runtime error, no baseline could be created at all, or Playwright ended without results (for example when its process was killed)

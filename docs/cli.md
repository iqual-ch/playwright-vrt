# Command line

This page lists the command-line options of `npx @iqual/playwright-vrt run`, with examples and the exit codes.

## Usage

```sh
npx @iqual/playwright-vrt run [options]
```

Either `--config` or `--test` is required. `--test`, `--reference` and `--max-urls` override the values of the config file. Without `--config` every config key has its [default](configuration.md#keys).

## Options

| Option | Description |
|---|---|
| `--test <url>` | Test host. Overrides `testUrl`. Required without `--config`. |
| `--config <path>` | Config file; see [Configuration](configuration.md). Required without `--test`. |
| `--reference <url>` | Reference host. Overrides `referenceUrl`. Without a reference host the test host is its own reference; see [Baseline and cache](baseline-and-cache.md#where-the-baseline-comes-from). |
| `--output <dir>` | Directory for the HTML report, `results.json`, `summary.md` and `summary.json`. Default `playwright-report`. `playwright-snapshots/` and `playwright-tmp/` stay in the working directory. |
| `--max-urls <number>` | Overrides `maxUrls`. `0` or a value that is not a number is ignored; a negative number is a config error. |
| `--project <name>` | Runs one viewport only: the `name` of one entry in `viewports`. A name that is not in `viewports` runs no test, and the run stops with exit code 2. |
| `--verbose` | Detailed logging. |
| `--headed` | Shows the browser window. The run then installs the full Chromium; see [Browser install](how-it-works.md#browser-install). |
| `--update-baseline` | Collects the URLs and creates the baseline again, also when the cache is valid. See [Forcing a new baseline](baseline-and-cache.md#forcing-a-new-baseline). |
| `--skip-install` | Skips the whole [browser install](how-it-works.md#browser-install), the check that Chromium starts included. Use it when Chromium is already installed. |
| `--clean` | Deletes `playwright-snapshots/`, `playwright-report/` and `playwright-tmp/` in the working directory and exits with 0 without running. A directory set with `--output` is not deleted. |
| `--help`, `-h` | Prints the usage and exits with 0. |

Options the CLI does not know are ignored without a message.

## Examples

Compare a test host with a reference host:

```sh
npx @iqual/playwright-vrt run \
  --reference https://production.example.com \
  --test https://staging.example.com
```

Run with a config file that contains `testUrl` and `referenceUrl`:

```sh
npx @iqual/playwright-vrt run --config playwright-vrt.config.json
```

Run with a config file, but test another host:

```sh
npx @iqual/playwright-vrt run \
  --config playwright-vrt.config.json \
  --test https://preview-123.staging.example.com
```

Test a host against its own baseline: run once with `--test https://staging.example.com --update-baseline`; later runs without `--update-baseline` compare against that baseline.

```sh
npx @iqual/playwright-vrt run --test https://staging.example.com --update-baseline
npx @iqual/playwright-vrt run --test https://staging.example.com
```

## Exit codes

- `0`: every test ran and none failed. A test that passed on a retry (flaky) counts as passed. [Capped captures](how-it-works.md#capture-height) and the [test-only report](test-only-report.md) never change the exit code.
- `1`: at least one test failed or was not tested. The page differs from the baseline, has no baseline from the reference host, could not be captured on the test host, or was not tested after an [early stop](how-it-works.md#early-stop). See [Reading a failed run](reports.md#reading-a-failed-run).
- `2`: the run stopped with an error:
  - neither `--config` nor `--test` is given;
  - a [config error](configuration.md#validation);
  - the [browser install](how-it-works.md#browser-install) failed or timed out, or Chromium cannot start;
  - `No baseline snapshots found and no reference URL provided`: no reference host, no valid cache and no `--update-baseline`;
  - `No URLs found to test`;
  - the [run is invalid](how-it-works.md#invalid-run): no URL got a baseline, or the reference failed for too many URLs. This run writes a summary;
  - `Playwright ended with exit code <n> without results in the <phase> phase`: Playwright ran no test, or its process ended before it wrote its report, for example because it was killed;
  - `Playwright ended with exit code <n> in the test phase although no test failed`: an error outside a test, such as a failed teardown; the message names it;
  - any other error.

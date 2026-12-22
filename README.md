# iqual VRT

[![npm version](https://img.shields.io/npm/v/@iqual/playwright-vrt)](https://www.npmjs.com/package/@iqual/playwright-vrt)
[![Test](https://github.com/iqual-ch/playwright-vrt/actions/workflows/test.yml/badge.svg)](https://github.com/iqual-ch/playwright-vrt/actions/workflows/test.yml)
[![License](https://img.shields.io/npm/l/@iqual/playwright-vrt)](LICENSE)

`@iqual/playwright-vrt` is a command-line tool and a GitHub Action for visual regression testing of websites with [Playwright](https://playwright.dev). It takes screenshots of a reference host (for example production) as the baseline, takes screenshots of the same pages on a test host (for example staging) and fails when they differ. The pages come from the sitemap, so a project needs a config file at most and no test code.

## Quick start

```sh
npx @iqual/playwright-vrt run \
  --reference https://production.example.com \
  --test https://staging.example.com
```

The run does this:

1. It installs the Chromium build that matches its Playwright version.
2. It reads the sitemap of the reference host, or the links on its homepage when the sitemap cannot be read or is empty, and selects up to 25 pages.
3. It takes a full-page screenshot of each page on the reference host (the baseline) and on the test host, in a 1920×1080 viewport.
4. It writes an HTML report and a summary to `playwright-report/`.

The exit code is `0` when every page matches and `1` when a page fails; `2` is a configuration or runtime error. See [exit codes](docs/cli.md#exit-codes).

When a run fails, open the report with `npx playwright show-report playwright-report` and see [Reading a failed run](docs/reports.md#reading-a-failed-run).

The URLs and the baseline are stored in `playwright-snapshots/`. The next run with the same settings and the same CLI version reuses them and takes screenshots of the test host only.

Without a reference host (`--reference` or `referenceUrl`), the baseline is taken from the test host itself. The first such run needs `--update-baseline`; later runs compare against that baseline. See [Baseline and cache](docs/baseline-and-cache.md).

## Configuration

The settings go into a JSON file that is passed with `--config`:

```json
{
  "referenceUrl": "https://production.example.com",
  "testUrl": "https://staging.example.com",
  "exclude": ["**/admin/**"],
  "viewports": [
    { "name": "desktop", "width": 1920, "height": 1080 },
    { "name": "mobile", "width": 375, "height": 667 }
  ]
}
```

```sh
npx @iqual/playwright-vrt run --config playwright-vrt.config.json
```

`--test`, `--reference` and `--max-urls` override the file. Every key and its default is in the [configuration reference](docs/configuration.md), every flag in the [command line reference](docs/cli.md).

## GitHub Action

```yaml
- uses: actions/checkout@v6
- name: Visual regression tests
  uses: iqual-ch/playwright-vrt@v0
  with:
    config: playwright-vrt.config.json
```

The action sets up Node.js, restores the cached baseline, runs the CLI with the config file, adds the summary to the job summary and uploads the report as an artifact. It passes no other option to the CLI, so `referenceUrl` and `testUrl` are set in the config file. See [GitHub Action](docs/github-action.md) for the inputs, the output, the cache and the CLI version that runs.

## Documentation

- [Configuration](docs/configuration.md): every config key, its default and the validation.
- [Command line](docs/cli.md): flags, examples and exit codes.
- [GitHub Action](docs/github-action.md): inputs, output, baseline cache, artifacts and the CLI version.
- [URL selection](docs/url-selection.md): which pages are tested, the selection strategies and extra paths.
- [How a run works](docs/how-it-works.md): pre-flight, capture, request headers, blocked hosts, masking and hiding, comparison, retries.
- [Baseline and cache](docs/baseline-and-cache.md): where the baseline comes from and when it is regenerated.
- [Reports](docs/reports.md): the files a run writes, the summary and how to read a failed run.
- [Test-only report](docs/test-only-report.md): broken resources and JS errors that occur on the test host only.
- [Upgrading](docs/upgrading.md): changes that need attention, per version.

## Requirements

- [Node.js](https://nodejs.org) 24. This is the version the tests run on.
- Chromium. The run installs it; see [Browser install](docs/how-it-works.md#browser-install). `--skip-install` skips the step when Chromium is already installed.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for the development setup, the tests, the documentation rules and the release process.

## License

[Apache-2.0](LICENSE)

# Contributing

This page describes how to set up the project, run the checks, write the documentation and publish a release.

## Setup and checks

The project is developed and tested with Node.js 24, as on GitHub Actions.

```sh
npm ci
npm run typecheck
npm run build
npm run test:unit
npx playwright install --with-deps chromium
npm run test:e2e
```

Unit tests live in `test/unit/` (run with tsx against the sources). E2E tests in `test/e2e/` start two local HTTP servers and run the built CLI against them (they need the built `dist/` and an installed Chromium). Both run on GitHub Actions for pushes to `main` and pull requests. `npm test` runs both.

To run the CLI from the sources, pass its arguments after `--`. Copy `playwright-vrt.config.example.json` to `playwright-vrt.config.json` and set your own hosts first:

```sh
npm run dev -- run --config playwright-vrt.config.json
```

## Project layout

- `src/`: the CLI. `cli.ts` reads the options and checks the cache, `config.ts` has the config keys, defaults and validation, `collect.ts` and `select.ts` collect and select the URLs, `sitemap.ts` reads the sitemaps, `filter.ts` applies `include` and `exclude`, `languages.ts` splits `maxUrls` between the languages, `preflight.ts` and `runner.ts` run pre-flight and Playwright and write the summary, `browser.ts` installs Chromium.
- `tests/`: the Playwright spec `vrt.spec.js`, `vrt.css` and `host-pattern.js`. They are shipped in the package and run in the user's working directory. A change to `tests/vrt.spec.js` regenerates every user's cache.
- `playwright.config.js`: the Playwright config shipped in the package.
- `test/unit/` and `test/e2e/`: the tests of this repository.
- `action.yml`: the GitHub Action.
- `docs/`: the documentation.

## Documentation

1. The README is an overview. It has no reference tables. A feature changes it only if the quick start or the minimal config changes.
2. Each fact has one home; other pages link to it.
   - Config keys: `docs/configuration.md`, one row per key in the order of `CONFIG_KEYS`.
   - CLI flags and exit codes: `docs/cli.md`.
   - Action inputs and outputs: `docs/github-action.md`, in the order of `action.yml`.
   - Report files and fields: `docs/reports.md`.
3. A table row says what a thing is in two lines at most. Behaviour goes into the topic page.
4. Lists that live in the code (built-in hosts and selectors) are described and linked, not copied.
5. A change that alters behaviour or needs action adds a note under `## Unreleased` in `docs/upgrading.md`, and adds that heading above the newest version if there is none. The release commit renames the heading to the version.
6. A new page is added when a topic passes about 150 lines in its home. It gets one line in the README's Documentation list.
7. Plain sentences, no emoji, example hosts under `example.com` only.

## Releases

1. Set the new version in `package.json`. The published version is the one in `package.json`. In `docs/upgrading.md`, rename `## Unreleased` to the version, if there is one.
2. Commit this to `main` and publish a GitHub release `vX.Y.Z` with target `main`. The release creates the tag, and the tag runs `publish.yml` in `iqual-ch/playwright-vrt`: build, unit tests, `npm publish`.
3. Afterwards `update-major-tag.yml` moves the `vN` tag, for example `v0`, to the head of `main`. Merge nothing into `main` until it has finished, otherwise `vN` includes that change too.

Every project that uses the action, or `npx @iqual/playwright-vrt` without a version, runs a new release with its next run, so a release has to work with existing config files.

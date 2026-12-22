# Contributing

This page describes how to set up the project, run the checks, write the documentation and publish a release.

## Setup and checks

```bash
npm ci
npm run typecheck
npm run build
npm run test:unit
npm run test:e2e
```

Unit tests live in `test/unit/` (run with tsx against the sources). E2E tests in `test/e2e/` start two local HTTP servers and run the built CLI against them (they need the built `dist/` and an installed Chromium). Both run on GitHub Actions for pushes to `main` and pull requests.

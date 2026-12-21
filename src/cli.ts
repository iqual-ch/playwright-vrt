#!/usr/bin/env node

import * as path from 'path';
import * as fs from 'fs';
import { fileURLToPath } from 'url';
import { loadConfig, mergeConfig, validateConfig, computeConfigHash, type CLIOptions, type VRTConfig } from './config.js';
import { collectURLs } from './collect.js';
import { runVisualTests, printResults, type SelectionInfo } from './runner.js';
import { countExtraPaths } from './select.js';
import { ensureBrowserInstalled } from './browser.js';
import { createHash } from 'crypto';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Compute SHA-256 hash of a file
 */
function computeFileHash(filePath: string): string {
  const content = fs.readFileSync(filePath, 'utf-8');
  return createHash('sha256').update(content).digest('hex');
}

/**
 * Version of this package, or undefined when package.json can't be read
 * (the cache is then never reused). The built CLI (dist/src/cli.js) sits one
 * directory deeper below package.json than src/cli.ts run with tsx.
 */
function cliVersion(): string | undefined {
  for (const dir of [path.join(__dirname, '..'), path.join(__dirname, '..', '..')]) {
    try {
      const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf-8'));
      if (pkg.name === '@iqual/playwright-vrt' && typeof pkg.version === 'string') return pkg.version;
    } catch {
      // Not here, try one level up.
    }
  }
  return undefined;
}

/**
 * Check if cache is valid by comparing stored hashes and the CLI version:
 * another version may select other URLs from the same config.
 */
function isCacheValid(snapshotDir: string, config: any): boolean {
  const hashFile = path.join(snapshotDir, '.cache-hash.json');

  if (!fs.existsSync(hashFile)) {
    return false;
  }

  try {
    const stored = JSON.parse(fs.readFileSync(hashFile, 'utf-8'));
    const packageDir = path.join(__dirname, '..');
    const testFilePath = path.join(packageDir, 'tests', 'vrt.spec.js');

    const currentHashes = {
      config: computeConfigHash(config),
      testFile: fs.existsSync(testFilePath) ? computeFileHash(testFilePath) : '',
    };

    // Log cache timestamp
    console.log(`   Cache timestamp: ${stored.timestamp}`);

    const version = cliVersion();
    return version !== undefined &&
           stored.version === version &&
           stored.config === currentHashes.config &&
           stored.testFile === currentHashes.testFile;
  } catch {
    return false;
  }
}

/**
 * Save current config and test file hashes to cache
 */
function saveCacheHashes(snapshotDir: string, config: any): void {
  const packageDir = path.join(__dirname, '..');
  const testFilePath = path.join(packageDir, 'tests', 'vrt.spec.js');

  const hashes = {
    version: cliVersion(),
    config: computeConfigHash(config),
    testFile: fs.existsSync(testFilePath) ? computeFileHash(testFilePath) : '',
    timestamp: new Date().toISOString(),
  };

  const hashFile = path.join(snapshotDir, '.cache-hash.json');
  fs.writeFileSync(hashFile, JSON.stringify(hashes, null, 2), 'utf-8');
}

async function main() {
  const args = parseArgs();

  // Either --config or --test is required
  if (!args.config && !args.test) {
    console.error('Error: Either --config or --test is required');
    printUsage();
    process.exit(2);
  }

  try {
    // Load and validate configuration
    let config: VRTConfig;
    let configPath: string | undefined;

    if (args.config) {
      // Load from config file
      configPath = path.resolve(args.config);
      config = await loadConfig(configPath);
    } else {
      // Use defaults
      config = mergeConfig({});
    }

    // Override with CLI args
    if (args.test) config.testUrl = args.test;
    if (args.reference) config.referenceUrl = args.reference;

    let hasExplicitReference = true;

    // If no reference URL set, default to test URL
    if (!config.referenceUrl && config.testUrl) {
      config.referenceUrl = config.testUrl;
      hasExplicitReference = false;
    }

    // "paths" is the complete list, so the flag must not change the config (and its hash).
    if (args.maxUrls && config.paths === undefined) config.maxUrls = args.maxUrls;

    validateConfig(config);

    // Ensure Chromium is installed (unless --skip-install)
    if (!args.skipInstall) {
      await ensureBrowserInstalled(args.verbose);
    }

    console.log('🚀 Starting Visual Regression Testing');
    console.log(`   Reference: ${config.referenceUrl}`);
    console.log(`   Test: ${config.testUrl}`);

    // Create snapshot directory for URLs and snapshots
    const snapshotDir = path.resolve('playwright-snapshots');
    const outputDir = path.resolve(args.output || 'playwright-report');

    if (!fs.existsSync(snapshotDir)) {
      fs.mkdirSync(snapshotDir, { recursive: true });
    }

    if (args.verbose) {
      console.log(`📁 Snapshots: ${snapshotDir}`);
      console.log(`📁 Output: ${outputDir}`);
    }

    // Check if URLs already exist (unless --update-baseline)
    const urlsPath = path.join(snapshotDir, 'urls.json');
    let urls: string[] = [];

    // Check cache validity based on config object and test file hashes
    const cacheValid = isCacheValid(snapshotDir, config);
    const shouldRegenerate = args.updateBaseline || !cacheValid;

    if (!hasExplicitReference && !cacheValid && !args.updateBaseline) {
      console.error('\n❌ Error: No baseline snapshots found and no reference URL provided.');
      console.error('   Either:');
      console.error('   1. Provide --reference <url> to create baseline from a reference system');
      console.error('   2. Use --update-baseline to create baseline from test URL');
      console.error('   3. Add referenceUrl to your config file\n');
      process.exit(2);
    }

    if (fs.existsSync(urlsPath) && !shouldRegenerate) {
      // Load existing URLs
      console.log('\n📋 Using cached URLs from previous run');
      urls = JSON.parse(fs.readFileSync(urlsPath, 'utf-8'));
      console.log(`✓ Loaded ${urls.length} URLs from cache`);

      if (args.verbose) {
        console.log('   (Use --update-baseline to regenerate URLs)');
      }
    } else {
      // Collect URLs from sitemap/crawler, or take "paths" from the config
      if (args.updateBaseline) {
        console.log('\n🔄 Updating baseline (regenerating URLs)...');
      } else if (!cacheValid && fs.existsSync(urlsPath)) {
        console.log('\n🔄 Config, test file or CLI version changed, regenerating URLs...');
      } else {
        console.log('\n🔍 Collecting URLs (first run)...');
      }

      if (config.paths !== undefined) {
        console.log(`   Source: ${config.paths.length} path${config.paths.length === 1 ? '' : 's'} from "paths" in the config (sitemap not read)`);
      } else {
        console.log(`   Source: ${config.referenceUrl}${config.sitemapPath || '/sitemap.xml'}`);
      }
      const urlResult = await collectURLs(config);

      if (urlResult.source === 'paths') {
        const duplicates = urlResult.total - urlResult.filtered;
        console.log(`✓ ${urlResult.filtered} path${urlResult.filtered === 1 ? '' : 's'} from the config${duplicates ? ` (${duplicates} duplicate${duplicates === 1 ? '' : 's'} removed)` : ''}, testing ${urlResult.urls.length}`);
        console.log(`  Source: ${urlResult.source}`);
      } else {
        const extra = countExtraPaths(urlResult.sections);
        console.log(`✓ Found ${urlResult.total} URLs, ${urlResult.filtered} after include/exclude${extra ? ' and extraPaths' : ''}, testing ${urlResult.urls.length}`);
        console.log(`  Source: ${urlResult.source}`);
        const sections = urlResult.sections.length - (extra ? 1 : 0);
        console.log(`  Selection: ${urlResult.strategy}, ${sections} section${sections === 1 ? '' : 's'}${extra ? `, ${extra} extra path${extra === 1 ? '' : 's'}` : ''}`);
      }
      if (args.verbose) {
        for (const s of urlResult.sections) console.log(`    ${s.section}: ${s.picked}/${s.total}`);
      }

      urls = urlResult.urls;

      // Save URLs to snapshot directory (co-located with snapshots for easy caching)
      fs.writeFileSync(urlsPath, JSON.stringify(urls, null, 2), 'utf-8');
      const selection: SelectionInfo = {
        strategy: urlResult.strategy,
        source: urlResult.source,
        total: urlResult.total,
        filtered: urlResult.filtered,
        sections: urlResult.sections,
      };
      fs.writeFileSync(path.join(snapshotDir, 'selection.json'), JSON.stringify(selection, null, 2), 'utf-8');

      // Save cache hashes based on final config object
      saveCacheHashes(snapshotDir, config);
    }

    if (urls.length === 0) {
      throw new Error('No URLs found to test');
    }

    if (args.verbose) {
      console.log('\n📝 URLs to test:');
      urls.forEach((url, i) => console.log(`  ${i + 1}. ${url}`));
    }

    // Run visual regression tests using shipped Playwright config and tests
    const results = await runVisualTests({
      config,
      outputDir,
      verbose: args.verbose,
      project: args.project,
      updateBaseline: shouldRegenerate,
      hasExplicitReference,
      headed: args.headed,
    });

    // Print results
    printResults(results, config);

    // Report location
    const reportPath = path.join(outputDir, 'index.html');
    console.log(`\n📊 Report: ${reportPath}`);
    console.log(`📄 Summary: ${path.join(outputDir, 'summary.md')}`);

    if (args.verbose) {
      console.log(`📁 Snapshots: ${snapshotDir}`);
    }

    process.exit(results.failed > 0 ? 1 : 0);
  } catch (error) {
    console.error('\n❌ Error:', error instanceof Error ? error.message : error);
    if (args.verbose && error instanceof Error) {
      console.error(error.stack);
    }
    process.exit(2);
  }
}

function parseArgs(): CLIOptions {
  const args: CLIOptions = {
    config: '',
  };

  for (let i = 2; i < process.argv.length; i++) {
    const arg = process.argv[i];
    const next = process.argv[i + 1];

    switch (arg) {
      case '--reference':
        args.reference = next;
        i++;
        break;
      case '--test':
        args.test = next;
        i++;
        break;
      case '--config':
        args.config = next;
        i++;
        break;
      case '--output':
        args.output = next;
        i++;
        break;
      case '--max-urls':
        args.maxUrls = parseInt(next, 10);
        i++;
        break;
      case '--project':
        args.project = next;
        i++;
        break;
      case '--verbose':
        args.verbose = true;
        break;
      case '--headed':
        args.headed = true;
        break;
      case '--update-baseline':
        args.updateBaseline = true;
        break;
      case '--skip-install':
        args.skipInstall = true;
        break;
      case '--clean':
        // Clean snapshots and reports
        console.log('🗑️  Cleaning...');
        ['playwright-snapshots', 'playwright-report', 'playwright-tmp'].forEach(dir => {
          const fullPath = path.resolve(dir);
          if (fs.existsSync(fullPath)) {
            fs.rmSync(fullPath, { recursive: true, force: true });
            console.log(`   Removed: ${dir}/`);
          }
        });
        console.log('✓ Clean complete');
        process.exit(0);
        break;
      case '--help':
      case '-h':
        printUsage();
        process.exit(0);
        break;
    }
  }

  return args;
}

function printUsage(): void {
  console.log(`
Usage: playwright-vrt run [options]

Required (one of):
  --test <url>           Test URL
  --config <path>        Path to config file with testUrl/referenceUrl

Optional:
  --reference <url>      Reference URL (defaults to --test URL or config)
  --output <dir>         Output directory (default: ./playwright-report)
  --max-urls <number>    Override config maxUrls (ignored with "paths")
  --project <name>       Playwright project to run (default: all)
  --verbose              Detailed logging
  --headed               Run browser in headed mode (visible)
  --update-baseline      Force regenerate URLs and baseline snapshots
  --skip-install         Skip automatic Chromium browser installation
  --clean                Clean playwright-snapshots/ and playwright-report/
  --help, -h             Show this help message

Examples:
  # Minimal - compare staging against itself (first run creates baseline)
  npx @iqual/playwright-vrt run --test https://staging.example.com

  # Compare staging against production
  npx @iqual/playwright-vrt run \\
    --reference https://production.com \\
    --test https://staging.com

  # With config file only (contains testUrl and referenceUrl)
  npx @iqual/playwright-vrt run --config ./playwright-vrt.config.json

  # With config file + URL override
  npx @iqual/playwright-vrt run \\
    --test https://preview-123.staging.com \\
    --config ./playwright-vrt.config.json

Directories:
  playwright-snapshots/  Baseline snapshots and URLs (cache this!)
  playwright-report/     HTML test report
  playwright-tmp/        Temporary test artifacts (cleared on each run)

  Clean with: playwright-vrt run --clean
  Or manually: rm -rf playwright-snapshots playwright-report playwright-tmp

Exit codes:
  0  all tests passed
  1  visual differences or missing baselines
  2  configuration/runtime error, no baseline could be created at all, or Playwright ended without results
`);
}

// Run the CLI
main();

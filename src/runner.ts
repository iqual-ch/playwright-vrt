#!/usr/bin/env node

import { spawn } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { fileURLToPath } from 'url';
import type { VRTConfig } from './config.js';
import { resolvePlaywrightCli } from './browser.js';
import { buildPlan, pathOf, probeHost, REFERENCE_UNAVAILABLE, type CaptureRecord, type HostProbe, type Plan, type PlanEntry } from './preflight.js';
import { countCandidates, countExtraPaths, EXTRA_PATHS_SECTION, type SectionStat, type SelectionStrategy } from './select.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Playwright's JSON report in the output directory; the json reporter in playwright.config.js writes it. */
const RESULTS_FILE = 'results.json';

/**
 * Written to playwright-snapshots/ after a baseline phase that captured every
 * URL in every viewport. The GitHub Action saves the baseline cache only when
 * it exists, so a partial baseline is never reused.
 */
export const BASELINE_MARKER = 'baseline-complete.json';

interface BaselineMarker {
  createdAt: string;
  cliVersion?: string;
  tests: number;
}

/** Where the baseline of the run comes from; summary.json `baseline`. */
export interface BaselineInfo {
  source: 'captured' | 'reused';
  /** A complete baseline has the marker. */
  complete: boolean;
  createdAt?: string;
}

/** For the "Baseline:" line: the tests without a baseline, and the --project filter of the capture. */
type BaselineState = BaselineInfo & { missing?: number; project?: string };

/** Reference host: parallel. */
const REFERENCE_PROBE = { timeout: 60_000, concurrency: 4 };
/** Test host: sequential, so a cold site renders every page once before the timed run. */
const TEST_PROBE = { timeout: 60_000, concurrency: 1 };

/** Share of failed tests that stops the test phase, and the number of tests below which it never stops. */
const FAILURE_SHARE = 0.3;
const MIN_TESTS_FOR_BUDGET = 10;

export interface TestOutcome {
  url: string;
  project: string;
  /** notRun: not tested to the end, because the test phase stopped early. */
  status: 'passed' | 'failed' | 'flaky' | 'skipped' | 'notRun';
  /** Error message of the last attempt. */
  message?: string;
  /** Kind of the failure of the last attempt. */
  reason?: FailureReason;
  /** Set when the failure is a missing baseline; holds the baseline capture error. */
  noBaseline?: string;
  /** Why there is no baseline: the reference host failed, the capture failed, or the config named a missing page. */
  noBaselineKind?: NoBaselineKind;
  /** What the last attempt captured, from its "vrt-capture" attachment. */
  capture?: CaptureInfo;
  /** Broken resources and JS errors of the last attempt; not written to summary.json. */
  record?: CaptureRecord;
  /** Broken resources and JS errors of the test host that the reference capture did not have. */
  testOnly?: TestOnly;
}

/** Broken resources and JS errors of a test-host capture that its reference capture did not have. */
export interface TestOnly {
  /** Broken resources per "<resourceType> <status>". */
  resources: Record<string, number>;
  /** Up to 5 of them, as "<resourceType> <status> <pathname>". */
  examples: string[];
  /** First lines, digits as "#". */
  jsErrors: string[];
  /** The test host's list was cut at its limit, so there are more. */
  truncated?: true;
  /** The reference's list was cut at its limit, so some of these may occur there too. */
  referenceTruncated?: true;
}

/**
 * summary.json `testOnly`: totals over the compared tests. Each resource and
 * JS error counts once, however many URLs and viewports have it.
 */
export interface TestOnlyTotals {
  /** Distinct URLs with something on the test host only, out of the distinct URLs checked. */
  urls: number;
  checkedUrls: number;
  /** Distinct broken resources per "<resourceType> <status>". */
  resources: Record<string, number>;
  /** Distinct JS errors. */
  jsErrors: number;
  /** Tests with test-only entries whose reference list was cut: listed, not counted, as the entries may occur on the reference too. */
  referenceCut: number;
  /** Compared tests whose baseline has no valid reference record; not checked. */
  noReference: number;
}

export interface CaptureInfo {
  /** Height of the page when it was captured, in px. */
  pageHeight: number;
  /** Height of the capture; below pageHeight when the page was taller than maxCaptureHeight. */
  capturedHeight: number;
}

export type NoBaselineKind = 'unavailable' | 'capture' | 'config';

export interface TestResults {
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  notRun: number;
  total: number;
  exitCode: number;
  outcomes: TestOutcome[];
  /** Set when the test phase stopped at the failure budget. */
  stoppedEarly?: StoppedEarly;
  /** Set when the reference failed for too many tests; nothing was compared. */
  invalid?: RunInvalid;
  /** Set when the test phase recorded broken resources and JS errors. */
  testOnly?: TestOnlyTotals;
}

export interface RunInvalid {
  /** Tests without a baseline because the reference was unavailable or its capture failed. */
  referenceFailed: number;
  total: number;
  /** Tests without a baseline per recorded reason. */
  reasons: Record<string, number>;
}

export interface StoppedEarly {
  /** --max-failures: failed tests that stop the test phase. */
  budget: number;
  /** Distinct URLs with a failed test, URLs without a baseline included. */
  failedUrls: number;
  totalUrls: number;
  /** Distinct URLs with a test that did not run to the end and no failed test. */
  notTested: string[];
}

export interface RunnerOptions {
  config: VRTConfig;
  outputDir: string;
  verbose?: boolean;
  project?: string;
  updateBaseline?: boolean;
  hasExplicitReference?: boolean;
  headed?: boolean;
  /** Stored in the baseline marker. */
  cliVersion?: string;
}

/**
 * Check if baseline snapshots already exist and are valid
 */
export function hasExistingSnapshots(snapshotDir: string): boolean {
  if (!fs.existsSync(snapshotDir)) {
    return false;
  }

  // Recursively check for any .png files
  function hasSnapshotFiles(dir: string): boolean {
    const entries = fs.readdirSync(dir, { withFileTypes: true });

    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (hasSnapshotFiles(fullPath)) {
          return true;
        }
      } else if (entry.name.endsWith('.png')) {
        return true;
      }
    }

    return false;
  }

  return hasSnapshotFiles(snapshotDir);
}

/**
 * Pre-flight both hosts, create the baseline from the reference host (unless
 * cached), then screenshot the test host and compare.
 */
export async function runVisualTests(options: RunnerOptions): Promise<TestResults> {
  const { config, outputDir, verbose, project, updateBaseline, headed, cliVersion } = options;

  // Find the playwright-vrt package directory
  const packageDir = path.join(__dirname, '..');
  const playwrightConfigPath = path.join(packageDir, 'playwright.config.js');
  const snapshotDir = path.join(process.cwd(), 'playwright-snapshots');
  const planPath = path.join(snapshotDir, 'plan.json');
  const markerPath = path.join(snapshotDir, BASELINE_MARKER);
  const urls: string[] = JSON.parse(fs.readFileSync(path.join(snapshotDir, 'urls.json'), 'utf-8'));

  const projects = project ? [project] : (config.viewports || []).map(v => v.name);
  const tests = urls.length * projects.length;
  const budget = failFastBudget(config, tests);

  // Check if baseline snapshots already exist (look for any .png files in snapshots).
  // The baseline of an invalid run is captured again: it says nothing about the test host.
  const snapshotsExist = !updateBaseline && hasExistingSnapshots(snapshotDir);
  const storedPlan = snapshotsExist ? readPlan(planPath) : undefined;
  const storedInvalid = storedRunInvalid(storedPlan, projects, budget);
  const hasBaseline = snapshotsExist && !storedInvalid;
  const previousPlan = hasBaseline ? storedPlan : undefined;
  // The baseline is recaptured, so it is no longer complete, also when this run ends before the capture.
  if (!hasBaseline) fs.rmSync(markerPath, { force: true });

  // Step 1: Pre-flight
  let plan: Plan;
  if (config.preflight !== false) {
    plan = await preflight(urls, config, hasBaseline, previousPlan, verbose);
  } else {
    plan = buildPlan(urls, config, undefined, undefined, previousPlan);
  }
  writePlan(planPath, plan);

  let baseline: BaselineState;
  if (hasBaseline) {
    baseline = reusedBaseline(markerPath, plan.entries.length * (config.viewports?.length ?? 1));
    console.log('\n📸 Using existing baseline snapshots');
    if (verbose) {
      console.log('   (Use --update-baseline to regenerate from reference URL)');
    }
  } else {
    if (updateBaseline) {
      console.log('\n🔄 Updating baseline snapshots...');
    } else if (storedInvalid) {
      console.log('\n📸 Creating baseline snapshots (the previous run was invalid)...');
    } else {
      console.log('\n📸 Creating baseline snapshots (first run)...');
    }
    console.log(`   Source: ${config.referenceUrl}`);

    // Step 2: Create baseline screenshots
    resetBaselineFailures(plan, projects);
    writePlan(planPath, plan);

    // Once the reference failed for the failure budget the run is invalid, so the phase stops there.
    const blocked = referenceFailures(plan, projects);
    let baselineOutcomes: TestOutcome[] = [];
    let baselineExitCode = 0;
    const skipped = budget !== undefined && blocked >= budget;
    if (skipped) {
      console.log(`   Skipped: pre-flight found the reference unavailable for ${blocked} of ${tests} tests.`);
      // No Playwright run, so neither its results nor its report belong to this run.
      for (const file of [RESULTS_FILE, 'index.html']) fs.rmSync(path.join(outputDir, file), { force: true });
      recordBaselineFailures(plan, notCaptured(plan, projects));
      writePlan(planPath, plan);
    } else {
      baselineExitCode = await runPlaywright({
        configPath: playwrightConfigPath,
        baseURL: config.referenceUrl,
        vrtConfig: config,
        outputDir,
        phase: 'baseline',
        verbose: true,
        project,
        headed,
        maxFailures: budget !== undefined ? budget - blocked : undefined,
      });
      baselineOutcomes = readPhaseResults(outputDir, 'baseline', baselineExitCode);
      recordBaselineFailures(plan, baselineOutcomes);
      keepReferenceRecords(plan, baselineOutcomes);
      writePlan(planPath, plan);
    }

    const missed = withoutBaseline(plan, projects);
    const captured = countCaptured(baselineOutcomes, plan, projects);
    const invalid = captured === 0 || (budget !== undefined && referenceFailures(plan, projects) >= budget);
    if (missed.length > 0) {
      console.log(`\n⚠️  ${missed.length} baseline screenshot(s) could not be captured on ${config.referenceUrl}:`);
      for (const outcome of missed) {
        console.log(`   - ${outcome.url} [${outcome.project}]: ${outcome.noBaseline}`);
      }
      const noneCaptured = noCaptureLine(config.referenceUrl, captured, skipped, missed);
      if (noneCaptured) {
        console.log(`\n⚠️  ${noneCaptured}`);
      } else if (!invalid) {
        console.log('   These URLs have no baseline and fail in the test phase.');
      }
    } else {
      console.log('✓ Baseline created');
    }

    const missing = tests - captured;
    // A --project run captures one viewport only, so its baseline is never complete.
    const marker = !project && missing === 0 ? writeMarker(markerPath, { createdAt: new Date().toISOString(), cliVersion, tests }) : undefined;
    baseline = { source: 'captured', complete: marker !== undefined, createdAt: marker?.createdAt, missing, project };

    if (invalid) {
      const results = invalidResults(plan, projects);
      results.exitCode = baselineExitCode;
      writeSummary(outputDir, config, results, plan, baseline, readSelection(path.join(snapshotDir, 'selection.json')));
      return results;
    }
  }

  console.log(`\n🧪 Testing ${config.testUrl}`);

  // Step 3: Run tests against test URL
  const exitCode = await runPlaywright({
    configPath: playwrightConfigPath,
    baseURL: config.testUrl,
    vrtConfig: config,
    outputDir,
    phase: 'test',
    verbose: true,
    project,
    headed,
    tests,
  });

  const results = summarize(readPhaseResults(outputDir, 'test', exitCode), plan);
  results.exitCode = exitCode;
  results.stoppedEarly = stoppedEarly(results, budget);

  writeSummary(outputDir, config, results, plan, baseline, readSelection(path.join(snapshotDir, 'selection.json')));

  return results;
}

/**
 * One plain request per URL on both hosts. The reference host is only probed
 * when the baseline is (re)created or a URL is new; otherwise the cached probe is reused.
 */
async function preflight(
  urls: string[],
  config: VRTConfig,
  hasBaseline: boolean,
  previousPlan: Plan | undefined,
  verbose?: boolean,
): Promise<Plan> {
  const paths = urls.map(pathOf);
  const headers = config.extraHTTPHeaders || {};

  console.log('\n🔎 Pre-flight: one request per URL on both hosts (warm-up, redirects)');

  let referenceProbes: Map<string, HostProbe> | undefined;
  const knownReference = new Set((previousPlan?.entries || []).filter(e => e.reference).map(e => e.url));
  const referencePaths = hasBaseline && previousPlan
    ? urls.filter(u => !knownReference.has(u)).map(pathOf)
    : paths;
  if (referencePaths.length > 0) {
    console.log(`   Reference ${config.referenceUrl} (${referencePaths.length} URLs)`);
    referenceProbes = await probeHost(config.referenceUrl, referencePaths, { ...REFERENCE_PROBE, headers, verbose });
  } else {
    console.log(`   Reference ${config.referenceUrl}: reusing probes from cached plan`);
  }

  console.log(`   Test ${config.testUrl} (${paths.length} URLs, sequential, also warms up the site)`);
  const testProbes = await probeHost(config.testUrl, paths, { ...TEST_PROBE, headers, verbose });

  const plan = buildPlan(urls, config, referenceProbes, testProbes, previousPlan);

  const redirected = plan.entries.filter(e => e.path !== pathOf(e.url));
  if (redirected.length > 0) {
    console.log(`\n↪️  ${redirected.length} URL(s) redirect on the reference host; comparing the final path on both sides:`);
    for (const e of redirected) {
      console.log(`   - ${pathOf(e.url)} → ${e.path}`);
    }
  }
  const noted = plan.entries.filter(e => e.notes && e.notes.length > 0);
  if (noted.length > 0) {
    // "exclude" does not apply to extra paths, so it is only suggested for the other URLs.
    const extra = noted.some(e => e.extraPath);
    // The notes promise no comparison: an unavailable reference or a missing extra path gets none.
    const hint = noted.some(e => !e.extraPath) ? ` (use "exclude" in the config if these are expected${extra ? '; extra paths ignore it' : ''})` : '';
    console.log(`\n⚠️  Pre-flight notes for ${noted.length} URL(s)${hint}:`);
    for (const e of noted) {
      console.log(`   - ${e.url}${e.extraPath ? ' (extra path)' : ''}: ${e.notes!.join('; ')}`);
    }
  } else {
    console.log(`✓ All ${plan.entries.length} URLs answer with the same status on both hosts`);
  }

  return plan;
}

/**
 * Clears the baseline failures and reference records of an earlier capture. A reference that
 * pre-flight found blocked gets its reason in every viewport, so that the
 * baseline phase skips it instead of loading it.
 */
function resetBaselineFailures(plan: Plan, projects: string[]): void {
  for (const entry of plan.entries) {
    delete entry.baselineFailed;
    delete entry.referenceCapture;
    if (entry.referenceBlocked) {
      entry.baselineFailed = Object.fromEntries(projects.map(p => [p, entry.referenceBlocked!]));
    }
  }
}

/** Plan entries × viewports without a baseline, in plan order, with the reason and its kind. */
function withoutBaseline(plan: Plan, projects: string[]): TestOutcome[] {
  return plan.entries.flatMap(entry => projects
    .filter(p => entry.baselineFailed?.[p])
    .map(p => ({ url: entry.url, project: p, status: 'failed' as const, noBaseline: entry.baselineFailed![p], noBaselineKind: noBaselineKind(entry, entry.baselineFailed![p]) })));
}

/**
 * Kind of a missing baseline: the reference host failed (error status,
 * challenge, network error), a page named in the config is missing on the
 * reference, or the capture itself failed (timeout, unstable page).
 */
export function noBaselineKind(entry: PlanEntry | undefined, reason: string): NoBaselineKind {
  if (reason.startsWith(REFERENCE_UNAVAILABLE)) return 'unavailable';
  if (entry?.referenceBlocked === reason) return 'config';
  return 'capture';
}

/** The tests the baseline phase would capture, as not run. */
function notCaptured(plan: Plan, projects: string[]): TestOutcome[] {
  return plan.entries.flatMap(e => projects.filter(p => !e.baselineFailed?.[p]).map(p => ({ url: e.url, project: p, status: 'notRun' as const })));
}

/**
 * Tests whose reference was unavailable or whose capture failed. A capture
 * that a stop of the baseline phase kept from finishing does not count: the
 * stop comes only once the run is invalid.
 */
export function referenceFailures(plan: Plan, projects: string[]): number {
  return withoutBaseline(plan, projects).filter(o => o.noBaselineKind !== 'config' && o.noBaseline !== BASELINE_NOT_RUN).length;
}

/**
 * Whether the stored plan is that of an invalid run: the reference failed
 * for the failure budget, or no test got a baseline. Its snapshots are not
 * reused; the next run captures the baseline again.
 */
export function storedRunInvalid(plan: Plan | undefined, projects: string[], budget: number | undefined): boolean {
  if (!plan || plan.entries.length === 0) return false;
  const noneCaptured = plan.entries.every(e => projects.every(p => e.baselineFailed?.[p]));
  return noneCaptured || (budget !== undefined && referenceFailures(plan, projects) >= budget);
}

/**
 * The console line for a baseline phase that captured nothing, once every
 * test was tried. After a stop or a skipped phase most tests were never
 * loaded, and the "Run invalid" sentence says what happened.
 */
export function noCaptureLine(referenceUrl: string, captured: number, skipped: boolean, missed: TestOutcome[]): string | undefined {
  if (captured > 0 || skipped || missed.some(o => o.noBaseline === BASELINE_NOT_RUN)) return undefined;
  return `Baseline could not be created for any URL on ${referenceUrl}. Reference host unreachable or every page unstable.`;
}

/** A baseline failure without its per-URL part (" at <url>", "; first comparison: ..."), for counting. */
export function reasonKey(reason: string): string {
  return reason.replace(/ at \S+$/, '').replace(/; first comparison: .*$/, '');
}

/**
 * Outcomes of an invalid run: the tests whose reference or capture failed
 * are failed, the others were not compared, also those the baseline phase
 * did not capture because it stopped or did not run.
 */
export function invalidResults(plan: Plan, projects: string[]): TestResults {
  const reasons: Record<string, number> = {};
  const outcomes: TestOutcome[] = plan.entries.flatMap(entry => projects.map(project => {
    const reason = entry.baselineFailed?.[project];
    if (reason) reasons[reasonKey(reason)] = (reasons[reasonKey(reason)] ?? 0) + 1;
    return reason && reason !== BASELINE_NOT_RUN
      ? { url: entry.url, project, status: 'failed' as const, noBaseline: reason, noBaselineKind: noBaselineKind(entry, reason) }
      : { url: entry.url, project, status: 'notRun' as const };
  }));
  const failed = outcomes.filter(o => o.status === 'failed').length;
  return {
    passed: 0, failed, flaky: 0, skipped: 0, notRun: outcomes.length - failed, total: outcomes.length, exitCode: 0, outcomes,
    invalid: { referenceFailed: referenceFailures(plan, projects), total: outcomes.length, reasons },
  };
}

/** The "Run invalid" sentence of summary.md and the console. */
export function invalidSentence(results: TestResults): string {
  const kind = (k: NoBaselineKind) => results.outcomes.filter(o => o.noBaseline && o.noBaselineKind === k).length;
  const reasons = results.invalid?.reasons ?? {};
  const missing = Object.values(reasons).reduce((n, c) => n + c, 0);
  const parts = [`${kind('unavailable')} reference unavailable`, `${kind('capture')} capture failed`];
  if (kind('config') > 0) parts.push(`${kind('config')} not found`);
  if (reasons[BASELINE_NOT_RUN]) parts.push(`${reasons[BASELINE_NOT_RUN]} not captured`);
  // With several viewports the counts are tests, not URLs.
  const unit = new Set(results.outcomes.map(o => o.project)).size > 1 ? 'tests' : 'URLs';
  return `Run invalid: no baseline for ${missing} of ${results.total} ${unit} (${parts.join(', ')}). Nothing was compared.`;
}

/** Plan entries × viewports whose baseline was captured (passed or flaky). */
function countCaptured(outcomes: TestOutcome[], plan: Plan, projects: string[]): number {
  const captured = new Set(outcomes.filter(o => o.status === 'passed' || o.status === 'flaky').map(o => `${o.project} ${o.url}`));
  return plan.entries.reduce((n, e) => n + projects.filter(p => captured.has(`${p} ${e.url}`)).length, 0);
}

function writeMarker(markerPath: string, marker: BaselineMarker): BaselineMarker {
  fs.writeFileSync(markerPath, JSON.stringify(marker, null, 2), 'utf-8');
  return marker;
}

/**
 * A reused baseline is complete only when its marker counts the tests of this
 * plan. Any other marker is removed, so that it never reaches the cache.
 */
export function reusedBaseline(markerPath: string, tests: number): BaselineInfo {
  const marker = readMarker(markerPath);
  if (marker?.tests !== tests) {
    fs.rmSync(markerPath, { force: true });
    return { source: 'reused', complete: false };
  }
  return { source: 'reused', complete: true, createdAt: marker.createdAt };
}

function readMarker(markerPath: string): BaselineMarker | undefined {
  try {
    const marker = JSON.parse(fs.readFileSync(markerPath, 'utf-8'));
    return typeof marker?.createdAt === 'string' ? marker : undefined;
  } catch {
    return undefined;
  }
}

/** The "Baseline:" line of summary.md. */
export function baselineLine(baseline: BaselineState): string {
  if (baseline.source === 'captured' && baseline.project) {
    const missing = baseline.missing ? `, incomplete (${baseline.missing} without a baseline)` : '';
    return `Baseline: captured in this run for ${baseline.project} only${missing}`;
  }
  if (baseline.source === 'captured') {
    return baseline.complete
      ? 'Baseline: captured in this run'
      : `Baseline: captured in this run, incomplete (${baseline.missing ?? 0} without a baseline)`;
  }
  return baseline.complete
    ? `Baseline: reused, captured ${baseline.createdAt}`
    : 'Baseline: reused (incomplete or of unknown age)';
}

function readPlan(planPath: string): Plan | undefined {
  try {
    return JSON.parse(fs.readFileSync(planPath, 'utf-8')) as Plan;
  } catch {
    return undefined;
  }
}

function writePlan(planPath: string, plan: Plan): void {
  fs.mkdirSync(path.dirname(planPath), { recursive: true });
  fs.writeFileSync(planPath, JSON.stringify(plan, null, 2), 'utf-8');
}

interface PlaywrightRunOptions {
  configPath: string;
  baseURL: string;
  vrtConfig: VRTConfig;
  outputDir: string;
  phase: 'baseline' | 'test';
  verbose?: boolean;
  project?: string;
  headed?: boolean;
  /** Tests in the run; the test phase stops at the failure budget for this number. */
  tests?: number;
  /** Failed tests after which the baseline phase stops. */
  maxFailures?: number;
}

/**
 * Failed tests after which the test phase stops: 30 % of the tests, rounded
 * up. None below 10 tests, where a stop saves little and hides most of the site.
 */
export function failureBudget(tests: number): number | undefined {
  return tests >= MIN_TESTS_FOR_BUDGET ? Math.ceil(FAILURE_SHARE * tests) : undefined;
}

/** Failure budget of a run, unless failFast is off. */
function failFastBudget(config: VRTConfig, tests: number): number | undefined {
  return config.failFast !== false ? failureBudget(tests) : undefined;
}

export function playwrightArgs(options: Pick<PlaywrightRunOptions, 'configPath' | 'vrtConfig' | 'phase' | 'project' | 'headed' | 'tests' | 'maxFailures'>): string[] {
  const args = ['test', '--config', options.configPath];
  if (options.project) args.push('--project', options.project);
  if (options.headed) args.push('--headed');
  // The baseline phase stops only where the run becomes invalid; the caller passes that limit.
  const budget = options.phase === 'baseline'
    ? options.maxFailures
    : options.tests !== undefined ? failFastBudget(options.vrtConfig, options.tests) : undefined;
  if (budget !== undefined) args.push('--max-failures', String(budget));
  return args;
}

async function runPlaywright(options: PlaywrightRunOptions): Promise<number> {
  // A results.json left by an earlier phase or run must not stand in for this one.
  fs.rmSync(path.join(options.outputDir, RESULTS_FILE), { force: true });

  return new Promise((resolve, reject) => {
    const cliPath = resolvePlaywrightCli();
    const args = playwrightArgs(options);

    const env = {
      ...process.env,
      BASE_URL: options.baseURL,
      VRT_CONFIG: JSON.stringify(options.vrtConfig),
      VRT_PHASE: options.phase,
      OUTPUT_DIR: options.outputDir,
    };

    const proc = spawn('node', [cliPath, ...args], {
      env,
      stdio: options.verbose ? 'inherit' : 'pipe',
      shell: false,
      cwd: process.cwd(),
    });

    let stderr = '';

    if (!options.verbose) {
      proc.stdout?.on('data', () => undefined);
      proc.stderr?.on('data', (data) => {
        stderr += data.toString();
      });
    }

    proc.on('close', (code, signal) => {
      resolve(code ?? signalExitCode(signal));
    });

    proc.on('error', (error) => {
      reject(new Error(`Failed to run Playwright: ${error.message}${stderr ? `\n${stderr}` : ''}`));
    });
  });
}

/** Exit code of a process killed by a signal, as a shell reports it (SIGKILL gives 137). */
function signalExitCode(signal: NodeJS.Signals | null): number {
  const number = signal ? os.constants.signals[signal] : undefined;
  return number ? 128 + number : 0;
}

/** Reason in plan.json for a baseline capture that a stop, an interruption or an invalid run kept from finishing. */
const BASELINE_NOT_RUN = 'baseline capture did not finish';

/**
 * Records in the plan every baseline test that left no baseline: failed, or
 * not run to the end. Returns them, with the recorded reason as message.
 */
export function recordBaselineFailures(plan: Plan, outcomes: TestOutcome[]): TestOutcome[] {
  const missed: TestOutcome[] = [];
  for (const outcome of outcomes) {
    if (outcome.status !== 'failed' && outcome.status !== 'notRun') continue;
    const entry = plan.entries.find(e => e.url === outcome.url);
    if (!entry) continue;
    const reason = outcome.status === 'notRun' ? BASELINE_NOT_RUN : outcome.message || 'baseline capture failed';
    entry.baselineFailed = { ...entry.baselineFailed, [outcome.project]: reason };
    missed.push({ ...outcome, message: reason });
  }
  return missed;
}

/**
 * Keeps in the plan the broken resources and JS errors of every reference
 * capture that became a baseline, so that a run with a cached baseline can
 * tell what occurs on the test host only.
 */
export function keepReferenceRecords(plan: Plan, outcomes: TestOutcome[]): void {
  for (const outcome of outcomes) {
    if ((outcome.status !== 'passed' && outcome.status !== 'flaky') || !outcome.record) continue;
    const entry = plan.entries.find(e => e.url === outcome.url);
    if (entry) entry.referenceCapture = { ...entry.referenceCapture, [outcome.project]: outcome.record };
  }
}

/**
 * Outcomes of a Playwright phase. Throws when Playwright ended without
 * results, for example because it was killed before its reporters ran.
 */
export function readPhaseResults(outputDir: string, phase: 'baseline' | 'test', exitCode: number): TestOutcome[] {
  const outcomes = parsePlaywrightResults(outputDir);
  if (outcomes.length === 0) {
    throw new Error(`Playwright ended with exit code ${exitCode} without results in the ${phase} phase.`);
  }
  if (phase === 'test' && exitCode !== 0 && !explainsFailure(outcomes)) {
    throw new Error(`Playwright ended with exit code ${exitCode} in the test phase although no test failed: ${reportError(outputDir) ?? 'see the log above'}.`);
  }
  return outcomes;
}

/** First line of the first error Playwright reported outside a test, such as a failed teardown. */
function reportError(outputDir: string): string | undefined {
  try {
    const message = JSON.parse(fs.readFileSync(path.join(outputDir, RESULTS_FILE), 'utf-8')).errors?.[0]?.message;
    return typeof message === 'string' ? firstLine(stripAnsi(message)).replace(/^Error: /, '').replace(/\.$/, '') : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the outcomes account for a non-zero exit code of the test phase:
 * a failure, or a stop at the failure budget.
 * In the baseline phase failed captures are expected and the exit code is not checked.
 */
function explainsFailure(outcomes: TestOutcome[]): boolean {
  return outcomes.some(o => o.status === 'failed' || o.status === 'notRun');
}

/**
 * Read Playwright's JSON report and return one outcome per (URL, project);
 * none when the file is missing or cannot be parsed.
 */
export function parsePlaywrightResults(outputDir: string): TestOutcome[] {
  const resultsPath = path.join(outputDir, RESULTS_FILE);
  const outcomes: TestOutcome[] = [];

  let report: any;
  try {
    report = JSON.parse(fs.readFileSync(resultsPath, 'utf-8'));
  } catch {
    return outcomes;
  }

  // Retries per project: a failed test with fewer attempts did not get its retry.
  const retries = new Map<string, number>();
  for (const p of report.config?.projects || []) {
    if (typeof p.retries === 'number') retries.set(p.id ?? p.name, p.retries);
  }

  const visit = (suite: any) => {
    for (const spec of suite.specs || []) {
      const url = String(spec.title || '').replace(/^VRT: /, '');
      for (const test of spec.tests || []) {
        const project = test.projectName || test.projectId || 'default';
        const attempts: any[] = test.results || [];
        const last = attempts[attempts.length - 1];
        let status: TestOutcome['status'];
        let failure: ReturnType<typeof describeFailure> | undefined;

        // A stop at --max-failures leaves tests that never started (skipped, no result), were
        // interrupted (last result interrupted, also after a failed first attempt), or failed
        // a first attempt whose retry never started.
        const allowed = retries.get(test.projectId ?? project);
        const retryNotRun = test.status === 'unexpected' && allowed !== undefined && attempts.length <= allowed;
        if (last?.status === 'interrupted' || (test.status === 'skipped' && !last) || retryNotRun) {
          outcomes.push({ url, project, status: 'notRun' });
          continue;
        }

        switch (test.status) {
          case 'expected':
            status = 'passed';
            break;
          case 'flaky':
            status = 'flaky';
            break;
          case 'skipped':
            status = 'skipped';
            break;
          default:
            status = 'failed';
            failure = describeFailure(last?.error?.message || last?.errors?.[0]?.message || 'failed');
        }

        const outcome: TestOutcome = failure ? { url, project, status, message: failure.text, reason: failure.reason } : { url, project, status };
        const capture = captureOf(last);
        if (capture) outcome.capture = capture;
        const record = recordOf(last);
        if (record) outcome.record = record;
        outcomes.push(outcome);
      }
    }
    for (const child of suite.suites || []) {
      visit(child);
    }
  };

  for (const suite of report.suites || []) {
    visit(suite);
  }

  return outcomes;
}

/** Attachment of tests/vrt.spec.js with what an attempt captured; its body is base64 in results.json. */
const CAPTURE_ATTACHMENT = 'vrt-capture';

/** The "vrt-capture" attachment of a Playwright test result, parsed, if it has one. */
function captureAttachment(result: any): any {
  const attachment = (result?.attachments || []).find((a: any) => a?.name === CAPTURE_ATTACHMENT && typeof a.body === 'string');
  if (!attachment) return undefined;
  try {
    return JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf-8'));
  } catch {
    return undefined;
  }
}

/** The page and capture height of a Playwright test result, if it has valid ones. */
function captureOf(result: any): CaptureInfo | undefined {
  const { pageHeight, capturedHeight } = captureAttachment(result) ?? {};
  return Number.isFinite(pageHeight) && Number.isFinite(capturedHeight) ? { pageHeight, capturedHeight } : undefined;
}

/** The broken resources and JS errors of a Playwright test result, if it has a valid record. */
function recordOf(result: any): CaptureRecord | undefined {
  const { broken, brokenTotal, jsErrors, jsErrorsTotal } = captureAttachment(result) ?? {};
  const record = { broken, brokenTotal, jsErrors, jsErrorsTotal };
  return isCaptureRecord(record) ? record : undefined;
}

/** Whether a value read from an attachment or from plan.json has the shape of a capture record. */
function isCaptureRecord(value: any): value is CaptureRecord {
  const strings = (list: unknown) => Array.isArray(list) && list.every(item => typeof item === 'string');
  return strings(value?.broken) && strings(value?.jsErrors) && Number.isFinite(value?.brokenTotal) && Number.isFinite(value?.jsErrorsTotal);
}

/** Whether the capture ended at the cap, above the bottom of the page. */
function isCapped(capture: CaptureInfo | undefined): boolean {
  return capture !== undefined && capture.capturedHeight < capture.pageHeight;
}

export function summarize(outcomes: TestOutcome[], plan: Plan): TestResults {
  const results: TestResults = { passed: 0, failed: 0, flaky: 0, skipped: 0, notRun: 0, total: outcomes.length, exitCode: 0, outcomes };
  const byUrl = new Map(plan.entries.map(e => [e.url, e]));
  for (const o of outcomes) {
    // The test phase skips a URL without a baseline; it fails whatever Playwright reported.
    const entry = byUrl.get(o.url);
    const reason = entry?.baselineFailed?.[o.project];
    if (reason) {
      o.status = 'failed';
      o.noBaseline = reason;
      o.noBaselineKind = noBaselineKind(entry, reason);
    }
    if (o.status === 'passed') results.passed++;
    else if (o.status === 'flaky') { results.passed++; results.flaky++; }
    else if (o.status === 'skipped') results.skipped++;
    else if (o.status === 'notRun') results.notRun++;
    else results.failed++;
  }
  try {
    results.testOnly = checkTestOnly(outcomes, byUrl);
  } catch {
    // A report only: whatever goes wrong here must not change the run.
    for (const o of outcomes) delete o.testOnly;
  }
  return results;
}

/** Examples of test-only resources per outcome in summary.json. */
const MAX_EXAMPLES = 5;

/**
 * Sets `testOnly` on every compared outcome whose capture had broken
 * resources or JS errors that the reference capture of its baseline did not
 * have, and returns the totals. A report only: no status changes.
 */
function checkTestOnly(outcomes: TestOutcome[], byUrl: Map<string, PlanEntry>): TestOnlyTotals | undefined {
  let referenceCut = 0;
  let noReference = 0;
  const checked = new Set<string>();
  const found = new Set<string>();
  const keys = new Set<string>();
  const messages = new Set<string>();
  for (const o of outcomes) {
    if (!o.record || o.noBaseline || o.status === 'notRun') continue;
    const reference = byUrl.get(o.url)?.referenceCapture?.[o.project];
    if (!isCaptureRecord(reference)) {
      noReference++;
      continue;
    }
    checked.add(o.url);
    const only = testOnly(o.record, reference);
    if (!only) continue;
    o.testOnly = only;
    if (only.referenceTruncated) {
      referenceCut++;
      continue;
    }
    found.add(o.url);
    for (const key of testOnlyKeys(o.record, reference)) keys.add(key);
    for (const message of only.jsErrors) messages.add(message);
  }
  if (checked.size === 0 && noReference === 0) return undefined;
  return { urls: found.size, checkedUrls: checked.size, resources: countBuckets([...keys]), jsErrors: messages.size, referenceCut, noReference };
}

/** What the test capture recorded and the reference capture did not; undefined when nothing. */
export function testOnly(test: CaptureRecord, reference: CaptureRecord): TestOnly | undefined {
  const referenceErrors = new Set(reference.jsErrors);
  const keys = testOnlyKeys(test, reference);
  const jsErrors = test.jsErrors.filter(m => !referenceErrors.has(m));
  if (keys.length === 0 && jsErrors.length === 0) return undefined;
  const only: TestOnly = { resources: countBuckets(keys), examples: keys.slice(0, MAX_EXAMPLES), jsErrors };
  if (isCut(test)) only.truncated = true;
  if (isCut(reference)) only.referenceTruncated = true;
  return only;
}

function testOnlyKeys(test: CaptureRecord, reference: CaptureRecord): string[] {
  const referenceKeys = new Set(reference.broken);
  return test.broken.filter(k => !referenceKeys.has(k));
}

/** Resource keys counted per "<resourceType> <status>". */
function countBuckets(keys: string[]): Record<string, number> {
  const buckets: Record<string, number> = {};
  for (const key of keys) {
    const bucket = key.split(' ', 2).join(' ');
    buckets[bucket] = (buckets[bucket] ?? 0) + 1;
  }
  return buckets;
}

/** Whether a record lost entries at its limits. */
function isCut(record: CaptureRecord): boolean {
  return record.brokenTotal > record.broken.length || record.jsErrorsTotal > record.jsErrors.length;
}

/**
 * Set when the test phase stopped at the failure budget. Playwright counts
 * the compared tests that failed; a URL without a baseline is skipped and
 * does not count.
 */
export function stoppedEarly(results: TestResults, budget: number | undefined): StoppedEarly | undefined {
  const compared = results.outcomes.filter(o => o.status === 'failed' && !o.noBaseline).length;
  if (budget === undefined || results.notRun === 0 || compared < budget) return undefined;
  const urls = (status: TestOutcome['status']) => distinct(results.outcomes.filter(o => o.status === status).map(o => o.url));
  const failedUrls = urls('failed');
  // With several viewports a URL can fail in one and not run in another; it counts as failed only.
  return {
    budget,
    failedUrls: failedUrls.length,
    totalUrls: distinct(results.outcomes.map(o => o.url)).length,
    notTested: urls('notRun').filter(url => !failedUrls.includes(url)),
  };
}

function distinct(values: string[]): string[] {
  return Array.from(new Set(values));
}

const FAIL_FAST_HINT = 'Set "failFast": false in the config to test every URL.';

/**
 * The URL selection, written to playwright-snapshots/selection.json and
 * copied to summary.json as `selection`.
 */
export interface SelectionInfo {
  strategy: SelectionStrategy;
  /** Where the URLs came from: the sitemap, or the crawler when the sitemap failed. */
  source: 'sitemap' | 'crawl';
  /** URLs in the source, before include/exclude and before duplicates are removed. */
  total: number;
  /**
   * Distinct URLs the selection picked from: the source URLs after
   * include/exclude plus the extra paths not already among them. Equals the
   * sum of the section totals.
   */
  filtered: number;
  /** URLs and picks per section; the extra paths form the section "(extra paths)". */
  sections: SectionStat[];
}

function readSelection(file: string): SelectionInfo | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch {
    return undefined;
  }
}

const SOURCE_WORDS: Record<string, { url: string; total: string }> = {
  sitemap: { url: 'sitemap URL', total: 'in the sitemap' },
  crawl: { url: 'crawled URL', total: 'found by the crawler' },
};

/** One sentence on what was tested out of what, for the summary of the section table. */
export function selectionSentence(selection: SelectionInfo): string {
  const words = SOURCE_WORDS[selection.source] || { url: 'URL', total: 'in the source' };
  const picked = selection.sections.reduce((n, s) => n + s.picked, 0);
  const extra = countExtraPaths(selection.sections);
  const sourceSections = selection.sections.filter(s => s.section !== EXTRA_PATHS_SECTION);
  const sourceUrls = countCandidates(sourceSections);
  const inSections = `${plural(sourceUrls, words.url)} in ${plural(sourceSections.length, 'section')}`;
  const before = `(${selection.total} ${words.total} before include/exclude)`;
  if (extra === 0) {
    return `${selection.strategy}: ${picked} of the ${inSections} tested ${before}.`;
  }
  // Extra paths are always tested in full; the rest of the budget goes to the source.
  return `${selection.strategy}: ${picked} of ${selection.filtered} URLs tested: ${plural(extra, 'extra path')} `
    + `and ${picked - extra} of the other ${inSections} ${before}.`;
}

/**
 * Markdown lines with the selection sentence and the section table, folded
 * in a <details> block so that the step summary of a passing run stays short.
 * GitHub renders the table only with the blank lines around it.
 */
export function selectionLines(selection: SelectionInfo): string[] {
  const lines = [
    '', '### URL selection', '',
    '<details>',
    `<summary>${selectionSentence(selection)}</summary>`,
    '',
    '| Section | Picked | URLs |',
    '|---|---:|---:|',
  ];
  for (const s of selection.sections) lines.push(`| ${codeCell(s.section)} | ${s.picked} | ${s.total} |`);
  lines.push('', '</details>');
  return lines;
}

/** Pixels with a thousands separator: 24,000. */
function px(n: number): string {
  return n.toLocaleString('en-US');
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * Code span for a table cell: a path segment may contain "|", which would
 * end the cell, or backticks, which need a longer fence.
 */
function codeCell(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) || []).map(run => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = longest > 0 ? ' ' : '';
  return `${fence}${pad}${text.replace(/\|/g, '\\|')}${pad}${fence}`;
}

/** Paths and messages per URL in the summary.md table. */
const MD_EXAMPLES = 3;

/**
 * The roll-up sentence of the test-only report, each resource and error
 * counted once: "3 distinct broken resources (2 script 404, 1 stylesheet
 * 404) and 1 distinct JS error on 2 of 25 URLs ...".
 */
export function testOnlySentence(totals: TestOnlyTotals): string | undefined {
  if (totals.urls === 0) return undefined;
  const buckets = Object.entries(totals.resources).sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  const resources = buckets.reduce((n, [, c]) => n + c, 0);
  const parts: string[] = [];
  if (resources > 0) parts.push(`${plural(resources, 'distinct broken resource')} (${buckets.map(([b, c]) => `${c} ${b}`).join(', ')})`);
  if (totals.jsErrors > 0) parts.push(plural(totals.jsErrors, 'distinct JS error'));
  return `${parts.join(' and ')} on ${totals.urls} of ${totals.checkedUrls} URLs did not occur on the reference host.`;
}

/**
 * The section "Only on the test host (report only)": the roll-up sentence,
 * then one table row per test, folded, with a few paths and messages each.
 */
export function testOnlyLines(totals: TestOnlyTotals, outcomes: TestOutcome[]): string[] {
  const rows = outcomes.filter(o => o.testOnly);
  const heading = ['', '### Only on the test host (report only)'];
  const lines: string[] = [];
  if (rows.length > 0) {
    const cut = rows.some(o => o.testOnly!.truncated || o.testOnly!.referenceTruncated);
    const text = [
      testOnlySentence(totals),
      totals.referenceCut > 0 ? `Tests with a cut reference list (${totals.referenceCut}) are listed but not counted: their entries may occur on the reference host too.` : undefined,
      'The result does not depend on them.',
      cut ? 'Lists are cut at 100 resources and 20 JS errors per page; "list cut" marks where.' : undefined,
    ];
    lines.push(...heading, '', text.filter(Boolean).join(' '));
    lines.push('', '<details>', `<summary>${plural(rows.length, 'test')}</summary>`, '');
    lines.push('| URL | Broken resources | JS errors |', '|---|---|---|');
    for (const o of rows) lines.push(testOnlyRow(o));
    lines.push('', '</details>');
  }
  if (totals.noReference > 0) {
    if (rows.length === 0) lines.push(...heading);
    lines.push('', `${plural(totals.noReference, 'test')} not checked: their baseline has no record of the reference's broken resources and JS errors. A new baseline (--update-baseline) adds it.`);
  }
  return lines;
}

function testOnlyRow(o: TestOutcome): string {
  const only = o.testOnly!;
  const marks = [only.truncated ? 'list cut' : '', only.referenceTruncated ? 'reference list cut' : ''].filter(Boolean);
  const url = `${o.url.replace(/\|/g, '\\|')} [${o.project}]${marks.length ? ` (${marks.join(', ')})` : ''}`;
  const buckets = Object.entries(only.resources).map(([b, n]) => `${n} ${b}`).join(', ');
  const paths = only.examples.slice(0, MD_EXAMPLES).map(k => codeCell(k.split(' ').slice(2).join(' ')));
  const resources = buckets ? `${buckets}: ${paths.join(', ')}${moreText(Object.values(only.resources).reduce((n, c) => n + c, 0) - paths.length)}` : '';
  const errors = only.jsErrors.slice(0, MD_EXAMPLES).map(codeCell).join(', ') + moreText(only.jsErrors.length - MD_EXAMPLES);
  return `| ${url} | ${resources} | ${errors} |`;
}

function moreText(n: number): string {
  return n > 0 ? ` and ${n} more` : '';
}

export function writeSummary(
  outputDir: string,
  config: VRTConfig,
  results: TestResults,
  plan: Plan,
  baseline: BaselineState,
  selection?: SelectionInfo,
): void {
  fs.mkdirSync(outputDir, { recursive: true });

  const compared = results.outcomes.filter(o => o.status === 'failed' && !o.noBaseline);
  // A failure without a reason is listed as a visual difference.
  const failed = compared.filter(o => !o.reason || o.reason === 'diff');
  const captureFailed = compared.filter(o => o.reason && o.reason !== 'diff');
  const missing = results.outcomes.filter(o => o.status === 'failed' && o.noBaseline);
  const unavailable = missing.filter(o => o.noBaselineKind === 'unavailable');
  const noBaseline = missing.filter(o => o.noBaselineKind !== 'unavailable');
  const flaky = results.outcomes.filter(o => o.status === 'flaky');
  const notRun = results.outcomes.filter(o => o.status === 'notRun');
  const capped = results.outcomes.filter(o => isCapped(o.capture));
  const stop = results.stoppedEarly;
  const noted = plan.entries.filter(e => e.notes && e.notes.length > 0);

  const lines: string[] = [];
  lines.push('## Visual Regression Test summary');
  lines.push('');
  lines.push(`Reference: ${config.referenceUrl}  `);
  lines.push(`Test: ${config.testUrl}`);
  lines.push('');
  lines.push(baselineLine(baseline));
  lines.push('');
  if (results.invalid) {
    lines.push(`**${invalidSentence(results)}**`, '');
  }
  if (stop) {
    lines.push(`**Stopped early: ${stop.failedUrls} of ${stop.totalUrls} URLs failed; ${stop.notTested.length} not tested.** ${FAIL_FAST_HINT}`, '');
  }
  const passed = `${results.passed}${results.flaky ? ` (${results.flaky} flaky)` : ''}`;
  if (notRun.length > 0) {
    lines.push('| Passed | Failed | Not tested | Total |');
    lines.push('|---:|---:|---:|---:|');
    lines.push(`| ${passed} | ${results.failed} | ${results.notRun} | ${results.total} |`);
  } else {
    lines.push('| Passed | Failed | Total |');
    lines.push('|---:|---:|---:|');
    lines.push(`| ${passed} | ${results.failed} | ${results.total} |`);
  }
  if (failed.length > 0) {
    lines.push('', '### Visual differences', '');
    for (const o of failed) lines.push(`- ${o.url} [${o.project}]: ${o.message || ''}`);
  }
  if (captureFailed.length > 0) {
    lines.push('', '### Capture failed on the test host', '');
    for (const o of captureFailed) lines.push(`- ${o.url} [${o.project}]: ${o.message || ''}`);
  }
  if (unavailable.length > 0) {
    lines.push('', '### Reference unavailable (not compared)', '');
    for (const o of unavailable) lines.push(`- ${o.url} [${o.project}]: ${o.noBaseline}`);
  }
  if (noBaseline.length > 0) {
    lines.push('', '### No baseline from the reference host', '');
    for (const o of noBaseline) lines.push(`- ${o.url} [${o.project}]: ${o.noBaseline}`);
  }
  if (notRun.length > 0) {
    lines.push('', stop ? '### Not tested (stopped early)' : results.invalid ? '### Not tested (run invalid)' : '### Not tested', '');
    for (const o of notRun) lines.push(`- ${o.url} [${o.project}]`);
  }
  if (flaky.length > 0) {
    lines.push('', '### Flaky (passed on retry)', '');
    for (const o of flaky) lines.push(`- ${o.url} [${o.project}]`);
  }
  if (capped.length > 0) {
    lines.push('', '### Capped captures (bottom not compared)', '');
    for (const o of capped) {
      lines.push(`- ${o.url} [${o.project}]: page ${px(o.capture!.pageHeight)} px on the test host; compared the first ${px(o.capture!.capturedHeight)} px`);
    }
  }
  if (results.testOnly) lines.push(...testOnlyLines(results.testOnly, results.outcomes));
  if (noted.length > 0) {
    lines.push('', '### Pre-flight notes', '');
    for (const e of noted) lines.push(`- ${e.url}: ${e.notes!.join('; ')}`);
  }
  if (selection) lines.push(...selectionLines(selection));
  lines.push('');

  fs.writeFileSync(path.join(outputDir, 'summary.md'), lines.join('\n'), 'utf-8');
  fs.writeFileSync(path.join(outputDir, 'summary.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    referenceUrl: config.referenceUrl,
    testUrl: config.testUrl,
    passed: results.passed,
    failed: results.failed,
    flaky: results.flaky,
    notRun: results.notRun,
    total: results.total,
    stoppedEarly: results.stoppedEarly,
    invalid: results.invalid,
    testOnly: results.testOnly,
    baseline: { source: baseline.source, complete: baseline.complete, createdAt: baseline.createdAt },
    outcomes: results.outcomes.map(({ record, ...outcome }) => outcome),
    preflightNotes: noted.map(e => ({ url: e.url, notes: e.notes })),
    selection,
  }, null, 2), 'utf-8');
}

export function printResults(results: TestResults, config: VRTConfig): void {
  console.log('\n📊 Test Results:');
  console.log(`   Total:  ${results.total}`);
  console.log(`   Passed: ${results.passed}${results.flaky ? ` (${results.flaky} flaky)` : ''}`);
  console.log(`   Failed: ${results.failed}`);
  if (results.notRun > 0) console.log(`   Not tested: ${results.notRun}`);

  const unavailable = results.outcomes.filter(o => o.noBaseline && o.noBaselineKind === 'unavailable');
  if (unavailable.length > 0) {
    console.log('\n⚠️  Reference unavailable (not compared):');
    for (const o of unavailable) console.log(`   - ${o.url} [${o.project}]: ${o.noBaseline}`);
  }
  const noBaseline = results.outcomes.filter(o => o.noBaseline && o.noBaselineKind !== 'unavailable');
  if (noBaseline.length > 0) {
    console.log('\n⚠️  Failed without a baseline (reference capture failed):');
    for (const o of noBaseline) {
      console.log(`   - ${o.url} [${o.project}]: ${o.noBaseline}`);
    }
  }

  const stop = results.stoppedEarly;
  if (stop) {
    console.log(`\n⏹️  Stopped early: ${stop.failedUrls} of ${stop.totalUrls} URLs failed, ${stop.notTested.length} not tested. ${FAIL_FAST_HINT}`);
  }

  const testOnly = results.testOnly && testOnlySentence(results.testOnly);
  if (testOnly) console.log(`\nℹ️  Only on the test host (report only): ${testOnly}`);

  if (results.invalid) {
    console.log(`\n❌ ${invalidSentence(results)}`);
  } else if (results.failed > 0) {
    console.log(`\n❌ ${results.failed} test(s) failed`);
  } else if (results.notRun > 0) {
    console.log(`\n❌ ${results.notRun} test(s) not run`);
  } else if (results.total > 0) {
    console.log('\n✅ All visual tests passed');
  }
}

function stripAnsi(text: string): string {
  return text.replace(/\[[0-9;]*m/g, '');
}

/**
 * Kind of a failed comparison: a visual difference, a page that never held
 * still, a screenshot that ran out of time, or any other error.
 */
export type FailureReason = 'diff' | 'unstable' | 'timeout' | 'error';

const SIZE_TEXT = /Expected an image \d+px by \d+px, received \d+px by \d+px\./;
const PIXELS_TEXT = /(\d+) pixels \(ratio ([\d.]+) of all image pixels\) are different/;

/**
 * Summary text and kind of a test failure. A page that never held still and
 * a screenshot timeout are named as such, with the first comparison of the
 * call log appended; a visual difference by its size mismatch and pixel
 * count; anything else by its first line.
 */
export function describeFailure(message: string): { text: string; reason: FailureReason } {
  const text = stripAnsi(message);
  const seconds = text.match(/timeout:? (\d+)ms/i)?.[1];
  const within = seconds ? ` within ${Number(seconds) / 1000} s` : '';
  const comparison = text.split('\n').map(comparisonText).find(Boolean);
  const first = comparison ? `; first comparison: ${comparison}` : '';
  if (text.includes('Failed to take two consecutive stable screenshots')) {
    return { reason: 'unstable', text: `unstable page: no two consecutive screenshots matched${within}${first}` };
  }
  const timeout = text.includes('toHaveScreenshot') ? text.match(/Timeout (\d+)ms exceeded/) : null;
  if (timeout) {
    return { reason: 'timeout', text: `screenshot timeout after ${Number(timeout[1]) / 1000} s${first}` };
  }
  const diff = comparisonText(text);
  if (diff) return { reason: 'diff', text: diff };
  return { reason: 'error', text: firstLine(text).replace(/^Error: /, '') };
}

/** Size mismatch and pixel count of a screenshot comparison, as "<size> <n> pixels differ (ratio r)". */
function comparisonText(text: string): string | undefined {
  const size = text.match(SIZE_TEXT);
  const pixels = text.match(PIXELS_TEXT);
  if (!size && !pixels) return undefined;
  return [size?.[0], pixels ? `${pixels[1]} pixels differ (ratio ${pixels[2]})` : undefined].filter(Boolean).join(' ');
}

function firstLine(text: string): string {
  return text.split('\n').map(l => l.trim()).filter(Boolean)[0] || text;
}

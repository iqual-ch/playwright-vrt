#!/usr/bin/env node

import { request } from 'playwright';
import type { VRTConfig } from './config.js';
import { resolvePaths } from './select.js';

/** Result of one plain HTTP request against one host. */
export interface HostProbe {
  /** HTTP status of the final response, 0 on network error / timeout. */
  status: number;
  /** URL after following redirects. */
  finalUrl: string;
  /** Error message when the request failed. */
  error?: string;
  /** Set when the response is a bot challenge page instead of the site. */
  challenge?: 'cloudflare';
  /** Wall time in ms. */
  ms: number;
}

/** Prefix of a baseline failure caused by the reference host; also in tests/capture.js. */
export const REFERENCE_UNAVAILABLE = 'reference unavailable: ';

export interface PlanEntry {
  /** URL as collected from the reference sitemap/crawler (test title). */
  url: string;
  /** Path + query that is navigated to on both hosts. */
  path: string;
  reference?: HostProbe;
  test?: HostProbe;
  /** Informational pre-flight findings; the URL is still tested. */
  notes?: string[];
  /** Set when the URL comes from `extraPaths` in the config. */
  extraPath?: boolean;
  /**
   * Reason the reference cannot be captured (bot challenge, missing extra
   * path); the URL is not captured and gets no baseline.
   */
  referenceBlocked?: string;
  /** Error of the failed baseline capture, per Playwright project (viewport). */
  baselineFailed?: Record<string, string>;
  /** Broken resources and JS errors of the reference capture, per Playwright project (viewport). */
  referenceCapture?: Record<string, CaptureRecord>;
}

/** Broken resources and JS errors of one capture, as tests/capture.js records them. */
export interface CaptureRecord {
  /** "<resourceType> <status> <pathname>", sorted, at most 100. */
  broken: string[];
  /** Distinct broken resources before the cut. */
  brokenTotal: number;
  /** First lines, digits as "#", sorted, at most 20. */
  jsErrors: string[];
  jsErrorsTotal: number;
}

export interface Plan {
  generatedAt: string;
  referenceUrl: string;
  testUrl: string;
  entries: PlanEntry[];
}

export interface ProbeOptions {
  headers?: Record<string, string>;
  timeout: number;
  concurrency: number;
  verbose?: boolean;
}

export function isLocalHost(url: string): boolean {
  const { hostname } = new URL(url);
  return hostname.endsWith('ddev.site') || hostname === 'localhost' || hostname.endsWith('.localhost');
}

export function pathOf(url: string): string {
  const u = new URL(url);
  return u.pathname + u.search;
}

/** One GET per path against a host, following redirects; records status and final URL. */
export async function probeHost(baseUrl: string, paths: string[], options: ProbeOptions): Promise<Map<string, HostProbe>> {
  const results = new Map<string, HostProbe>();
  if (paths.length === 0) {
    return results;
  }

  const ctx = await request.newContext({
    baseURL: baseUrl,
    ignoreHTTPSErrors: isLocalHost(baseUrl),
    extraHTTPHeaders: options.headers,
    timeout: options.timeout,
  });

  const queue = [...paths];
  const worker = async () => {
    while (queue.length > 0) {
      const path = queue.shift()!;
      const started = Date.now();
      try {
        const response = await ctx.get(path, { maxRedirects: 10, timeout: options.timeout });
        // Consume the body so the request completes on the server side.
        await response.body().catch(() => undefined);
        const probe: HostProbe = {
          status: response.status(),
          finalUrl: response.url(),
          ms: Date.now() - started,
        };
        if (response.headers()['cf-mitigated'] === 'challenge') {
          probe.challenge = 'cloudflare';
        }
        results.set(path, probe);
      } catch (error) {
        results.set(path, {
          status: 0,
          finalUrl: new URL(path, baseUrl).toString(),
          error: error instanceof Error ? firstLine(error.message) : String(error),
          ms: Date.now() - started,
        });
      }
      if (options.verbose) {
        const r = results.get(path)!;
        console.log(`   ${r.status || 'ERR'} ${path} (${r.ms} ms)${r.error ? ' ' + r.error : ''}`);
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.max(1, options.concurrency) }, worker));
  } finally {
    await ctx.dispose();
  }

  return results;
}

/**
 * Combine the probes of both hosts into the plan the Playwright spec reads.
 * Nothing is excluded: redirects are resolved and anomalies noted for the summary.
 */
export function buildPlan(
  urls: string[],
  config: VRTConfig,
  referenceProbes: Map<string, HostProbe> | undefined,
  testProbes: Map<string, HostProbe> | undefined,
  previous?: Plan,
): Plan {
  const referenceHost = new URL(config.referenceUrl).hostname;
  const testHost = new URL(config.testUrl).hostname;
  const previousByUrl = new Map((previous?.entries || []).map(e => [e.url, e]));
  // From the config, so a cached run with reused reference probes decides the same way.
  const extraUrls = new Set(resolvePaths(config.extraPaths || [], config.referenceUrl));

  const entries: PlanEntry[] = urls.map((url) => {
    const requestedPath = pathOf(url);
    const prev = previousByUrl.get(url);
    const reference = referenceProbes?.get(requestedPath) ?? prev?.reference;
    const test = testProbes?.get(requestedPath) ?? prev?.test;

    const entry: PlanEntry = {
      url,
      path: requestedPath,
      reference,
      test,
      baselineFailed: prev?.baselineFailed,
      referenceCapture: prev?.referenceCapture,
    };
    if (extraUrls.has(url)) entry.extraPath = true;
    const notes: string[] = [];

    // Follow an on-host redirect of the reference (e.g. "/" -> "/de") so both sides compare the same path.
    if (reference) {
      if (reference.status === 0) {
        notes.push(`reference unreachable: ${reference.error || 'no response'}`);
      } else {
        const finalRef = new URL(reference.finalUrl);
        if (finalRef.hostname !== referenceHost) {
          notes.push(`reference redirects off-host to ${finalRef.origin}`);
        } else if (reference.challenge) {
          entry.referenceBlocked = `${REFERENCE_UNAVAILABLE}Cloudflare challenge (HTTP ${reference.status})`;
          notes.push(entry.referenceBlocked);
        } else {
          if (entry.extraPath && MISSING_STATUSES.has(reference.status)) {
            // An extra path promises the page exists; its error page must not pass as a match.
            entry.referenceBlocked = `extra path not found on the reference host (HTTP ${reference.status})`;
            notes.push(entry.referenceBlocked);
          } else if (reference.status >= 400) {
            notes.push(`reference HTTP ${reference.status}`);
          }
          const finalPath = finalRef.pathname + finalRef.search;
          if (finalPath !== requestedPath) {
            entry.path = finalPath;
          }
        }
      }
    }

    // Test side: report only.
    if (test) {
      if (test.status === 0) {
        notes.push(`test unreachable: ${test.error || 'no response'}`);
      } else {
        const finalTest = new URL(test.finalUrl);
        if (finalTest.hostname !== testHost) {
          notes.push(`test redirects off-host to ${finalTest.origin}`);
        } else if (test.challenge) {
          notes.push(`test blocked by a Cloudflare challenge (HTTP ${test.status})`);
        } else if (test.status >= 400) {
          notes.push(`test HTTP ${test.status}`);
        } else if (reference && reference.status >= 200 && !reference.challenge && reference.status !== test.status) {
          notes.push(`status mismatch: reference ${reference.status}, test ${test.status}`);
        }
      }
    }

    if (notes.length > 0) {
      entry.notes = notes;
    }
    return entry;
  });

  return {
    generatedAt: new Date().toISOString(),
    referenceUrl: config.referenceUrl,
    testUrl: config.testUrl,
    entries,
  };
}

/** Statuses that mean the page does not exist; 403, 5xx and 429 can be access rules or transient. */
const MISSING_STATUSES = new Set([404, 410]);

function firstLine(text: string): string {
  return text.split('\n')[0].trim();
}

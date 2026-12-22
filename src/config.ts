#!/usr/bin/env node

import * as fs from 'fs';
import { createHash } from 'crypto';
import { isSelectionStrategy, SELECTION_STRATEGIES, type SelectionStrategy } from './select.js';

export const LANGUAGE_MODES = ['weighted', 'off'] as const;
export type LanguageMode = typeof LANGUAGE_MODES[number];

/** Sitemaps in one sitemapPath list. */
const MAX_SITEMAPS = 10;

/** A language code such as "de" or "fr-CH"; compared in lower case. */
const LANGUAGE_CODE = /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i;

export interface VRTConfig {
  referenceUrl: string;
  testUrl: string;
  /** Sitemap path on the reference host, or a list of such paths read in order and merged. */
  sitemapPath?: string | string[];
  maxUrls?: number;
  /** How maxUrls URLs are picked from the filtered sitemap. */
  selection?: SelectionStrategy;
  /** Paths always tested in addition to the sitemap (ignoring include/exclude); they count against maxUrls. */
  extraPaths?: string[];
  /** With sectionRotation on a site in several languages: "weighted" gives each language a share of maxUrls, "off" selects as 0.8. */
  languages?: LanguageMode;
  /** Language code of the main language; by default the language with the most sitemap URLs. */
  mainLanguage?: string;
  exclude?: string[];
  include?: string[];
  crawlOptions?: {
    maxDepth?: number;
    removeTrailingSlash?: boolean;
  };
  viewports?: Array<{
    name: string;
    width: number;
    height: number;
  }>;
  threshold?: {
    /** Absolute pixel budget. When both budgets are set, Playwright applies the stricter one. */
    maxDiffPixels?: number;
    /** Ratio of differing pixels (0..1). */
    maxDiffPixelRatio?: number;
    /** Per-pixel colour tolerance (0..1), Playwright default 0.2. */
    threshold?: number;
  };
  /** Sent to the reference and test hosts only, never to third parties. */
  extraHTTPHeaders?: Record<string, string>;
  /** Hosts to block ("host" or "*.domain"), merged with the defaults unless blockDefaultHosts is false. */
  blockHosts?: string[];
  blockDefaultHosts?: boolean;
  /** Selectors to mask (geometry kept), merged with the defaults unless maskDefaults is false. */
  mask?: string[];
  maskDefaults?: boolean;
  /** Selectors to hide (display: none), merged with the defaults unless hideDefaults is false. */
  hide?: string[];
  hideDefaults?: boolean;
  /** Browser locale and timezone for both sides. */
  locale?: string;
  timezoneId?: string;
  /** Playwright workers for the screenshot runs. */
  workers?: number;
  /** One request per URL on both hosts before the screenshots (warm-up, redirects, status log). */
  preflight?: boolean;
  settle?: {
    /** Scroll through the page once before the capture. */
    scroll?: boolean;
    /** Wait (bounded) until every <img> has loaded or failed. */
    waitForImages?: boolean;
  };
}

/** Typed as a record so that a key added to VRTConfig fails to compile until it is listed here. */
const CONFIG_KEYS: Record<keyof VRTConfig, true> = {
  referenceUrl: true,
  testUrl: true,
  sitemapPath: true,
  maxUrls: true,
  selection: true,
  extraPaths: true,
  languages: true,
  mainLanguage: true,
  exclude: true,
  include: true,
  crawlOptions: true,
  viewports: true,
  threshold: true,
  extraHTTPHeaders: true,
  blockHosts: true,
  blockDefaultHosts: true,
  mask: true,
  maskDefaults: true,
  hide: true,
  hideDefaults: true,
  locale: true,
  timezoneId: true,
  workers: true,
  preflight: true,
  settle: true,
};

/** Top-level config keys this version knows. */
export const KNOWN_CONFIG_KEYS: ReadonlySet<string> = new Set(Object.keys(CONFIG_KEYS));

/** Top-level keys this version does not know (typos, or keys of another version). */
export function unknownConfigKeys(config: object): string[] {
  return Object.keys(config).filter(key => !KNOWN_CONFIG_KEYS.has(key));
}

export interface CLIOptions {
  reference?: string;
  test?: string;
  config: string;
  output?: string;
  maxUrls?: number;
  project?: string;
  verbose?: boolean;
  identifier?: string;
  updateBaseline?: boolean;
  headed?: boolean;
  skipInstall?: boolean;
}

/** Third-party hosts that keep the network busy or render differently on every load. */
export const DEFAULT_BLOCK_HOSTS: string[] = [
  // Bot challenges
  'challenges.cloudflare.com',
  // Analytics / tag managers / session recording
  '*.google-analytics.com',
  '*.analytics.google.com',
  '*.googletagmanager.com',
  '*.doubleclick.net',
  '*.googlesyndication.com',
  '*.googleadservices.com',
  '*.hotjar.com',
  '*.hotjar.io',
  '*.clarity.ms',
  '*.mouseflow.com',
  '*.dynamicyield.com',
  '*.dynamicyield.eu',
  'connect.facebook.net',
  '*.facebook.com',
  '*.linkedin.com',
  'snap.licdn.com',
  // Consent management
  '*.cookiebot.com',
  '*.usercentrics.eu',
  '*.cookieyes.com',
  '*.onetrust.com',
  '*.cookielaw.org',
  // Chat widgets
  '*.superchat.com',
  '*.superchat.de',
  '*.superchat.at',
  '*.userlike.com',
  '*.intercom.io',
  '*.crisp.chat',
];

/** Elements with random or external content. Masked so the layout is still compared. */
export const DEFAULT_MASK: string[] = [
  // Captchas
  'iframe[src*="recaptcha"]',
  '.g-recaptcha',
  '.captcha',
  'fieldset.captcha',
  '.cf-turnstile',
  '#turnstile-wrapper',
  '.frc-captcha',
  'iframe[src*="hcaptcha"]',
  'iframe[src*="challenges.cloudflare.com"]',
  // Embedded maps and video players
  'iframe[src*="google.com/maps"]',
  'iframe[src*="maps.google"]',
  'iframe[src*="youtube.com"]',
  'iframe[src*="youtube-nocookie.com"]',
  'iframe[src*="vimeo.com"]',
  'video',
];

/** Elements removed from the page (display: none). Static selectors live in tests/vrt.css. */
export const DEFAULT_HIDE: string[] = [
  // reCAPTCHA badge, only rendered where the site key accepts the domain
  '.grecaptcha-badge',
  // eu_cookie_compliance
  '#sliding-popup',
  '.eu-cookie-compliance-banner',
  // cookieconsent2 blocks (ids vary per site, including the misspelled variant)
  '[id^="block-cookieconsent"]',
  '[id^="block-cookieconcent"]',
  // Cookiebot
  '#CybotCookiebotDialogBodyUnderlay',
  '#CookiebotWidget',
  // Usercentrics
  '#usercentrics-cmp-ui',
  // CookieYes
  '.cky-consent-container',
  '.cky-overlay',
  // Chat widgets
  '#superchat-widget',
  '[id^="superchat"]',
  '.userlike-umm',
];

export const DEFAULT_CONFIG: Partial<VRTConfig> = {
  sitemapPath: '/sitemap.xml',
  maxUrls: 25,
  selection: 'sectionRotation',
  languages: 'weighted',
  exclude: [],
  include: ['*'],
  crawlOptions: {
    maxDepth: 1,
    removeTrailingSlash: true,
  },
  viewports: [
    { name: 'desktop', width: 1920, height: 1080 },
  ],
  threshold: {
    maxDiffPixels: 500,
  },
  extraHTTPHeaders: {
    'X-Automated-By': 'iqual/playwright-vrt',
  },
  blockHosts: [],
  blockDefaultHosts: true,
  mask: [],
  maskDefaults: true,
  hide: [],
  hideDefaults: true,
  locale: 'de-CH',
  timezoneId: 'Europe/Zurich',
  workers: 3,
  preflight: true,
  settle: {
    scroll: true,
    waitForImages: true,
  },
};

/**
 * Merge defaults with the user's config. Lists are resolved here so the test
 * runner receives the final values and the config hash covers them.
 */
export function mergeConfig(config: Partial<VRTConfig>): VRTConfig {
  // A project that sets its own pixel budget replaces the default one instead of being capped by it.
  const hasOwnBudget = config.threshold?.maxDiffPixels !== undefined || config.threshold?.maxDiffPixelRatio !== undefined;
  const merged = {
    ...DEFAULT_CONFIG,
    ...config,
    crawlOptions: {
      ...DEFAULT_CONFIG.crawlOptions,
      ...config.crawlOptions,
    },
    viewports: config.viewports || DEFAULT_CONFIG.viewports,
    threshold: hasOwnBudget ? { ...config.threshold } : {
      ...DEFAULT_CONFIG.threshold,
      ...config.threshold,
    },
    extraHTTPHeaders: {
      ...DEFAULT_CONFIG.extraHTTPHeaders,
      ...config.extraHTTPHeaders,
    },
    settle: {
      ...DEFAULT_CONFIG.settle,
      ...config.settle,
    },
  } as VRTConfig;

  merged.blockHosts = uniq([
    ...(merged.blockDefaultHosts !== false ? DEFAULT_BLOCK_HOSTS : []),
    ...(config.blockHosts || []),
  ]);
  merged.mask = uniq([
    ...(merged.maskDefaults !== false ? DEFAULT_MASK : []),
    ...(config.mask || []),
  ]);
  merged.hide = uniq([
    ...(merged.hideDefaults !== false ? DEFAULT_HIDE : []),
    ...(config.hide || []),
  ]);

  return merged;
}

function uniq(values: string[]): string[] {
  return Array.from(new Set(values.filter(Boolean)));
}

export async function loadConfig(configPath: string): Promise<VRTConfig> {
  try {
    const raw = fs.readFileSync(configPath, 'utf-8');
    const config = JSON.parse(raw);
    return mergeConfig(config);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      throw new Error(`Config file not found: ${configPath}`);
    }
    throw error;
  }
}

/**
 * JSON with recursively sorted object keys, so equal configs hash equally.
 */
function stableStringify(value: any): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  if (value && typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/**
 * Compute SHA-256 hash of a config object (all nesting levels)
 */
export function computeConfigHash(config: any): string {
  return createHash('sha256').update(stableStringify(config)).digest('hex');
}

export function validateConfig(config: VRTConfig): void {
  // A warning, not an error: a project may commit a key for a newer CLI
  // version before that version is released.
  const unknown = unknownConfigKeys(config);
  if (unknown.length > 0) {
    console.warn(`⚠️ Unknown config key(s) ignored: ${unknown.join(', ')}`);
  }

  // Validate required URLs
  if (!config.testUrl) {
    throw new Error('testUrl is required');
  }
  if (!config.referenceUrl) {
    throw new Error('referenceUrl is required');
  }

  // Validate URL format
  try {
    new URL(config.referenceUrl);
    new URL(config.testUrl);
  } catch {
    throw new Error('Invalid URL format in referenceUrl or testUrl');
  }

  // Validate viewports
  if (!config.viewports || config.viewports.length === 0) {
    throw new Error('At least one viewport must be defined');
  }

  for (const vp of config.viewports) {
    if (!vp.name || vp.width <= 0 || vp.height <= 0) {
      throw new Error(`Invalid viewport configuration: ${JSON.stringify(vp)}`);
    }
  }

  // Validate threshold
  if (config.threshold) {
    const { maxDiffPixelRatio, maxDiffPixels, threshold } = config.threshold;
    if (maxDiffPixelRatio !== undefined && (maxDiffPixelRatio < 0 || maxDiffPixelRatio > 1)) {
      throw new Error('threshold.maxDiffPixelRatio must be between 0 and 1');
    }
    if (maxDiffPixels !== undefined && maxDiffPixels < 0) {
      throw new Error('threshold.maxDiffPixels must be >= 0');
    }
    if (threshold !== undefined && (threshold < 0 || threshold > 1)) {
      throw new Error('threshold.threshold must be between 0 and 1');
    }
  }

  // Fractions and negatives gave different counts per strategy. The CLI
  // ignores `--max-urls 0` or a missing value, so it keeps the config value.
  if (config.maxUrls !== undefined && (!Number.isInteger(config.maxUrls) || config.maxUrls < 1)) {
    throw new Error('maxUrls must be a positive integer');
  }

  if (config.selection !== undefined && !isSelectionStrategy(config.selection)) {
    throw new Error(`selection must be one of: ${SELECTION_STRATEGIES.join(', ')}`);
  }

  if (config.languages !== undefined && !(LANGUAGE_MODES as readonly unknown[]).includes(config.languages)) {
    throw new Error(`languages must be one of: ${LANGUAGE_MODES.join(', ')}`);
  }

  if (config.mainLanguage !== undefined && (typeof config.mainLanguage !== 'string' || !LANGUAGE_CODE.test(config.mainLanguage))) {
    throw new Error('mainLanguage must be a language code such as "de" or "fr-CH"');
  }

  // A string is taken as before, unchecked; null counts as unset, as before.
  const sitemapPath: unknown = config.sitemapPath;
  if (sitemapPath !== undefined && sitemapPath !== null && typeof sitemapPath !== 'string') {
    if (!Array.isArray(sitemapPath)) {
      throw new Error('sitemapPath must be a path such as "/sitemap.xml" or a list of such paths');
    }
    if (sitemapPath.length === 0) {
      throw new Error('sitemapPath must not be empty: list at least one sitemap, or remove "sitemapPath" to read /sitemap.xml');
    }
    validatePathList('sitemapPath', sitemapPath, config.referenceUrl);
    if (sitemapPath.length > MAX_SITEMAPS) {
      throw new Error(`sitemapPath lists more than ${MAX_SITEMAPS} sitemaps`);
    }
  }

  if (config.extraPaths !== undefined) {
    if (!Array.isArray(config.extraPaths)) {
      throw new Error('extraPaths must be a list of paths on the reference host starting with "/"');
    }
    validatePathList('extraPaths', config.extraPaths, config.referenceUrl);
  }

  if (config.workers !== undefined && (!Number.isInteger(config.workers) || config.workers < 1)) {
    throw new Error('workers must be a positive integer');
  }
}

/** Throws unless every entry of `paths` is a path on the reference host starting with "/". */
function validatePathList(key: string, paths: unknown[], referenceUrl: string): void {
  const referenceOrigin = new URL(referenceUrl).origin;
  const bad = paths.findIndex(p => {
    if (typeof p !== 'string' || !p.startsWith('/')) return true;
    try {
      return new URL(p, referenceUrl).origin !== referenceOrigin;
    } catch {
      return true;
    }
  });
  if (bad !== -1) {
    throw new Error(`${key}: ${JSON.stringify(paths[bad])} must be a path on the reference host starting with "/"`);
  }
}

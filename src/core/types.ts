export const MODULES = ['ip', 'cookies', 'fingerprint', 'browser', 'os', 'behaviour', 'device', 'geo'] as const;
export type ModuleId = (typeof MODULES)[number];

export const MODULE_NAMES: Record<ModuleId, string> = {
  ip: 'IP Address', cookies: 'Cookies / Visitor ID', fingerprint: 'Device Fingerprint',
  browser: 'Browser Information', os: 'Operating System', behaviour: 'User Behaviour',
  device: 'Device Type', geo: 'Geographic Location',
};

export type ObsStatus = 'ok' | 'unavailable' | 'denied' | 'error';
export type Change = 'baseline' | 'changed' | 'unchanged' | 'not-comparable';

export interface Reading {
  status: ObsStatus;
  /** Everything observed, stored for the record. */
  data: Record<string, unknown>;
  /** The subset that decides whether something changed (no timestamps or test markers). */
  key: Record<string, unknown>;
}

export interface Observation extends Reading {
  id?: number;
  cycleId: string;
  module: ModuleId;
  at: string;
  change: Change;
  previous: Record<string, unknown> | null;
}

export interface Cycle {
  id: string;
  url: string;
  startedAt: string;
  status: 'ok' | 'error';
  httpStatus: number | null;
  loadMs: number | null;
  cookiesBeforeLoad: number | null;
  error: string | null;
  gaHitsSent: number;
  gaHitsBlocked: number;
}

export interface NetworkEntry {
  url: string;
  method: string;
  status: number | null;
  type: string;
  note?: 'ga-test' | 'ga-blocked' | 'failed';
}

export interface Settings {
  url: string;
  cycleSeconds: number;
  maxCycles: number;
  measurementId: string;
  ipEndpoint: string;
  clickSelectors: string[];
  allowGeo: boolean;
  zapUrl: string;
  modules: Record<ModuleId, { enabled: boolean; intervalSeconds: number }>;
}

export const defaultSettings = (): Settings => ({
  url: '',
  cycleSeconds: 120,
  maxCycles: 20,
  measurementId: '',
  ipEndpoint: 'https://api.ipify.org?format=json',
  clickSelectors: [],
  allowGeo: false,
  zapUrl: 'http://127.0.0.1:8080',
  modules: Object.fromEntries(
    MODULES.map((m) => [m, { enabled: m !== 'geo', intervalSeconds: 0 }]),
  ) as Settings['modules'],
});

export interface CookieInfo { name: string; value: string; domain: string }

export type Decision = { action: 'allow' } | { action: 'block' } | { action: 'rewrite'; url: string };

export interface SessionOptions {
  marker: string;
  origin: string;
  allowGeo: boolean;
  policy: (url: string) => Decision;
}

/** One isolated browser profile. Implemented by Electron (app) and Playwright (tests). */
export interface TestSession {
  load(url: string): Promise<{ status: number | null; finalUrl: string; ms: number }>;
  evaluate<T>(script: string): Promise<T>;
  cookies(): Promise<CookieInfo[]>;
  fetchText(url: string): Promise<string>;
  requests(): NetworkEntry[];
  close(): Promise<void>;
}

export interface BrowserDriver {
  create(options: SessionOptions): Promise<TestSession>;
}

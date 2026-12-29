import { randomBytes } from 'node:crypto';
import { resolveTxt } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { Decision, Settings } from './types';
import { MODULES } from './types';

export function parseTarget(raw: string): URL {
  let url: URL;
  try { url = new URL(raw); } catch { throw new Error('Enter a full URL such as https://example.com'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Only http and https URLs can be tested');
  if (url.username || url.password) throw new Error('Do not put credentials in the URL');
  return url;
}

/** Loopback and private-network hosts are your own lab, so they need no ownership token. */
export function isLocalHost(hostname: string): boolean {
  const h = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (h === 'localhost' || h === '::1') return true;
  if (isIP(h) !== 4) return false;
  const [a, b] = h.split('.').map(Number) as [number, number];
  return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31);
}

export const newToken = () => 'rsl-verify-' + randomBytes(16).toString('hex');
export const verifyPath = '/.well-known/rsl-verify.txt';

export const metaTag = (token: string) => `<meta name="rsl-verify" content="${token}">`;

/** True if the page's <head> carries the tag. Comments and scripts are ignored. */
export function hasMetaTag(html: string, token: string): boolean {
  const clean = html.replace(/<!--[\s\S]*?-->|<script\b[\s\S]*?<\/script>/gi, '');
  const head = clean.split(/<\/head>|<body\b/i)[0]!;
  return (head.match(/<meta\b[^>]*>/gi) ?? []).some(
    (tag) => /\sname\s*=\s*["']rsl-verify["']/i.test(tag) && tag.match(/\scontent\s*=\s*["']([^"']*)["']/i)?.[1] === token);
}

/** Any one proof is enough: token file, meta tag on the homepage, or a DNS TXT record. */
export async function checkOwnership(
  origin: string, token: string, get: typeof fetch = fetch,
  txt: (host: string) => Promise<string[][]> = resolveTxt,
): Promise<boolean> {
  const read = async (url: string) => {
    try {
      const res = await get(url, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10_000) });
      return res.ok ? await res.text() : '';
    } catch {
      return '';
    }
  };
  if ((await read(origin + verifyPath)).trim() === token) return true;
  if (hasMetaTag(await read(origin + '/'), token)) return true;
  try {
    return (await txt(new URL(origin).hostname)).some((parts) => parts.join('').trim() === token);
  } catch {
    return false;
  }
}

/**
 * Analytics guard: a GA4 hit leaves the app only if it targets the testing
 * property, and then it is flagged as debug + internal traffic. All others are blocked.
 */
export function analyticsPolicy(rawUrl: string, testingId: string): Decision {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return { action: 'allow' }; }
  const googleHost = /(^|\.)(google-analytics\.com|analytics\.google\.com)$/.test(url.hostname);
  const isHit = /\/g\/collect$/.test(url.pathname) || (googleHost && /collect$/.test(url.pathname));
  if (!isHit) return { action: 'allow' };
  if (!testingId || url.searchParams.get('tid') !== testingId) return { action: 'block' };
  if (url.searchParams.get('_dbg') === '1' && url.searchParams.get('ep.traffic_type') === 'internal') return { action: 'allow' };
  url.searchParams.set('_dbg', '1');
  url.searchParams.set('ep.debug_mode', '1');
  url.searchParams.set('ep.traffic_type', 'internal');
  return { action: 'rewrite', url: url.toString() };
}

export const MIN_CYCLE_SECONDS = 60;
export const MIN_MODULE_SECONDS = 10;
export const MAX_CYCLES = 200;

export function validateSettings(s: Settings, minCycle = MIN_CYCLE_SECONDS, minModule = MIN_MODULE_SECONDS): void {
  parseTarget(s.url);
  if (!(s.cycleSeconds >= minCycle)) throw new Error(`The session timer must be at least ${minCycle} seconds`);
  if (!Number.isInteger(s.maxCycles) || s.maxCycles < 1 || s.maxCycles > MAX_CYCLES) throw new Error(`Cycles per run must be 1 to ${MAX_CYCLES}`);
  if (s.measurementId && !/^G-[A-Z0-9]{4,20}$/.test(s.measurementId)) throw new Error('GA4 measurement ID looks like G-XXXXXXXXXX');
  for (const m of MODULES) {
    const t = s.modules[m].intervalSeconds;
    if (t !== 0 && !(t >= minModule)) throw new Error(`${m} timer must be 0 (once per session) or at least ${minModule} seconds`);
  }
  if (s.modules.ip.enabled) parseTarget(s.ipEndpoint);
}

import type { Cycle } from './types';
import { isLocalHost, parseTarget } from './policy';

export interface ZapAlert { risk: string; name: string; url: string; solution: string }

/** Passive check through a ZAP instance on this machine. No spider or active attack is started. */
export async function zapPassive(zapUrl: string, apiKey: string, target: string, get: typeof fetch = fetch): Promise<ZapAlert[]> {
  const base = parseTarget(zapUrl);
  if (!isLocalHost(base.hostname)) throw new Error('ZAP must run on this machine or your private network');
  const call = async (path: string, params: Record<string, string>) => {
    const url = new URL(path, base);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const res = await get(url, { headers: { 'X-ZAP-API-Key': apiKey }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`ZAP answered ${res.status}. Check the address and API key.`);
    return res.json() as Promise<Record<string, unknown>>;
  };
  await call('/JSON/core/action/accessUrl/', { url: target, followRedirects: 'false' });
  for (let i = 0; i < 30; i++) {
    const left = Number((await call('/JSON/pscan/view/recordsToScan/', {})).recordsToScan);
    if (left === 0) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const res = await call('/JSON/core/view/alerts/', { baseurl: new URL(target).origin, start: '0', count: '200' });
  return ((res.alerts ?? []) as Record<string, string>[]).map((a) => ({
    risk: a.risk ?? '', name: a.alert ?? a.name ?? '', url: a.url ?? '', solution: a.solution ?? '',
  }));
}

/** Finds each session's marker (sent in the User-Agent) in your web server's access log. */
export function matchLog(log: string, cycles: Cycle[]): { cycleId: string; lines: number }[] {
  const lines = log.split('\n');
  return cycles.map((c) => ({ cycleId: c.id, lines: lines.filter((l) => l.includes(`RSL-Test/${c.id}`)).length }));
}

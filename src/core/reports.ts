import type { Cycle, Observation } from './types';
import { MODULE_NAMES } from './types';

export interface Stability { module: string; attribute: string; samples: number; distinct: number }

export function stability(observations: Observation[], module = 'fingerprint'): Stability[] {
  const seen = new Map<string, string[]>();
  for (const o of observations) {
    if (o.module !== module || o.status !== 'ok') continue;
    for (const [k, v] of Object.entries(o.key)) seen.set(k, [...(seen.get(k) ?? []), JSON.stringify(v)]);
  }
  return [...seen].map(([attribute, v]) => ({ module, attribute, samples: v.length, distinct: new Set(v).size }));
}

export const toJson = (cycles: Cycle[], observations: Observation[]) =>
  JSON.stringify({ generatedAt: new Date().toISOString(), cycles, observations, fingerprintStability: stability(observations) }, null, 2);

/** Page-controlled text ends up in cells, so neutralise spreadsheet formulas. */
const cell = (v: unknown) => {
  let s = typeof v === 'string' ? v : JSON.stringify(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};

export function toCsv(observations: Observation[]): string {
  const head = ['at', 'cycleId', 'module', 'status', 'change', 'before', 'after', 'data'];
  const rows = observations.map((o) => [o.at, o.cycleId, o.module, o.status, o.change, o.previous ?? '', o.key, o.data].map(cell).join(','));
  return [head.join(','), ...rows].join('\r\n') + '\r\n';
}

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);

export function toHtml(cycles: Cycle[], observations: Observation[]): string {
  const table = (head: string[], rows: unknown[][]) =>
    `<table><tr>${head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</table>`;
  return `<!doctype html><meta charset="utf-8"><title>Real Security Lab report</title>
<style>body{font:11px sans-serif;margin:24px;color:#111}table{border-collapse:collapse;width:100%;margin-bottom:16px}td,th{border:1px solid #bbb;padding:4px;text-align:left;vertical-align:top;word-break:break-all}</style>
<h1>Real Security Lab report</h1><p>Generated ${esc(new Date().toISOString())}. Sessions are automated tests. Values are as observed; cookie values are hashed.</p>
<h2>Sessions</h2>${table(['Started', 'Session', 'URL', 'Result', 'HTTP', 'Load ms', 'Cookies before load', 'GA sent', 'GA blocked'],
    cycles.map((c) => [c.startedAt, c.id, c.url, c.error ?? c.status, c.httpStatus, c.loadMs, c.cookiesBeforeLoad, c.gaHitsSent, c.gaHitsBlocked]))}
<h2>Fingerprint stability</h2>${table(['Attribute', 'Samples', 'Distinct values'], stability(observations).map((s) => [s.attribute, s.samples, s.distinct]))}
<h2>Observations</h2>${table(['Time', 'Module', 'Status', 'Change', 'Before', 'After / detail'],
    observations.map((o) => [o.at, MODULE_NAMES[o.module], o.status, o.change, o.previous ? JSON.stringify(o.previous) : '', JSON.stringify(o.status === 'ok' ? o.key : o.data)]))}`;
}

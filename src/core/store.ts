import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import type { Cycle, ModuleId, Observation, Reading, Settings } from './types';
import { defaultSettings } from './types';

export class Store {
  private db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cycles (id TEXT PRIMARY KEY, startedAt TEXT, json TEXT);
      CREATE TABLE IF NOT EXISTS observations (id INTEGER PRIMARY KEY, cycleId TEXT, module TEXT, at TEXT, status TEXT, json TEXT);
      CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);`);
  }

  close() { this.db.close(); }

  private get(k: string): string | undefined {
    return (this.db.prepare('SELECT v FROM kv WHERE k = ?').get(k) as { v: string } | undefined)?.v;
  }
  private set(k: string, v: string) {
    this.db.prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(k, v);
  }

  settings(): Settings {
    const saved = JSON.parse(this.get('settings') ?? '{}');
    const base = defaultSettings();
    return { ...base, ...saved, modules: { ...base.modules, ...saved.modules } };
  }
  saveSettings(s: Settings) { this.set('settings', JSON.stringify(s)); }

  token(origin: string): string | undefined { return this.get('token:' + origin); }
  saveToken(origin: string, t: string) { this.set('token:' + origin, t); }

  saveCycle(c: Cycle) {
    this.db.prepare('INSERT OR REPLACE INTO cycles VALUES (?, ?, ?)').run(c.id, c.startedAt, JSON.stringify(c));
  }

  cycles(limit = 1000): Cycle[] {
    return (this.db.prepare('SELECT json FROM cycles ORDER BY startedAt DESC, rowid DESC LIMIT ?').all(limit) as { json: string }[])
      .map((r) => JSON.parse(r.json));
  }

  /** Compares with the last successful reading of this module for the same site. */
  record(origin: string, cycleId: string, module: ModuleId, r: Reading): Observation {
    const last = this.get(`last:${origin}:${module}`);
    const previous = last ? (JSON.parse(last) as Record<string, unknown>) : null;
    // JSON round trip so the comparison sees exactly what would be stored.
    const key = JSON.parse(JSON.stringify(r.key));
    const change = r.status !== 'ok' ? 'not-comparable' : !previous ? 'baseline'
      : isDeepStrictEqual(previous, key) ? 'unchanged' : 'changed';
    const o: Observation = { ...r, key, cycleId, module, at: new Date().toISOString(), change, previous };
    const res = this.db.prepare('INSERT INTO observations (cycleId, module, at, status, json) VALUES (?, ?, ?, ?, ?)')
      .run(cycleId, module, o.at, o.status, JSON.stringify(o));
    if (r.status === 'ok') this.set(`last:${origin}:${module}`, JSON.stringify(key));
    return { ...o, id: Number(res.lastInsertRowid) };
  }

  observations(limit = 5000): Observation[] {
    return (this.db.prepare('SELECT id, json FROM observations ORDER BY id DESC LIMIT ?').all(limit) as { id: number; json: string }[])
      .map((r) => ({ ...JSON.parse(r.json), id: r.id }));
  }

  clear() {
    this.db.exec(`DELETE FROM cycles; DELETE FROM observations; DELETE FROM kv WHERE k LIKE 'last:%';`);
  }
}

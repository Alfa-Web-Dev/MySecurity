import { randomUUID } from 'node:crypto';
import { analyticsPolicy, checkOwnership, isLocalHost, metaTag, newToken, parseTarget, validateSettings, verifyPath } from './policy';
import { observe } from './monitors';
import type { Store } from './store';
import type { BrowserDriver, Cycle, ModuleId, NetworkEntry, Observation, Settings, TestSession } from './types';
import { MODULES } from './types';
import { stability, toCsv, toHtml, toJson } from './reports';
import { matchLog, zapPassive } from './integrations';

export interface State {
  running: boolean;
  busy: boolean;
  message: string;
  cyclesThisRun: number;
  nextCycleAt: number | null;
  next: Partial<Record<ModuleId, number>>;
  settings: Settings;
  latest: Partial<Record<ModuleId, Observation>>;
  observations: Observation[];
  cycles: Cycle[];
  network: NetworkEntry[];
  stability: ReturnType<typeof stability>;
}

const MAX_FAILURES = 3;

export class Controller {
  private session: TestSession | null = null;
  private cycle: Cycle | null = null;
  private timers = new Set<NodeJS.Timeout>();
  private queue: Promise<unknown> = Promise.resolve();
  private running = false;
  private busy = false;
  private message = 'Idle';
  private cyclesThisRun = 0;
  private failures = 0;
  private generation = 0;
  private nextCycleAt: number | null = null;
  private next: Partial<Record<ModuleId, number>> = {};
  private network: NetworkEntry[] = [];
  onChange: () => void = () => {};

  constructor(
    private store: Store,
    private driver: BrowserDriver,
    private limits: { minCycle?: number; minModule?: number } = {},
  ) {}

  state(): State {
    const observations = this.store.observations(300);
    const latest: State['latest'] = {};
    for (const o of observations) latest[o.module] ??= o;
    return {
      running: this.running, busy: this.busy, message: this.message, cyclesThisRun: this.cyclesThisRun,
      nextCycleAt: this.nextCycleAt, next: { ...this.next }, settings: this.store.settings(), latest,
      observations, cycles: this.store.cycles(100), network: (this.session?.requests() ?? this.network).slice(-200),
      stability: stability(observations),
    };
  }

  saveSettings(s: Settings) {
    if (this.running) throw new Error('Stop monitoring before changing settings');
    validateSettings(s, this.limits.minCycle, this.limits.minModule);
    this.store.saveSettings(s);
    this.onChange();
  }

  /** What the user must publish to prove the site is theirs. */
  ownership(rawUrl: string): { local: boolean; fileUrl: string; token: string; meta: string } {
    const url = parseTarget(rawUrl);
    let token = this.store.token(url.origin);
    if (!token) this.store.saveToken(url.origin, (token = newToken()));
    return { local: isLocalHost(url.hostname), fileUrl: url.origin + verifyPath, token, meta: metaTag(token) };
  }

  private async authorize(rawUrl: string) {
    const o = this.ownership(rawUrl);
    if (!o.local && !(await checkOwnership(new URL(rawUrl).origin, o.token))) {
      throw new Error('Ownership not verified. Open the Verify tab and choose "Show verification token" for three ways to prove it.');
    }
  }

  private run<T>(job: () => Promise<T>): Promise<T> {
    const p = this.queue.then(job, job);
    this.queue = p.catch(() => {});
    return p;
  }

  async start(): Promise<void> {
    if (this.running) return;
    const settings = this.store.settings();
    validateSettings(settings, this.limits.minCycle, this.limits.minModule);
    await this.authorize(settings.url);
    if (this.running) return;
    this.running = true;
    this.cyclesThisRun = 0;
    this.failures = 0;
    const gen = ++this.generation;
    await this.run(() => this.newSession(settings, gen));
    if (!this.alive(gen)) return;
    for (const m of MODULES) {
      const { enabled, intervalSeconds } = settings.modules[m];
      if (enabled && intervalSeconds) this.scheduleModule(m, intervalSeconds, settings, gen);
    }
  }

  private alive(gen: number) { return this.running && gen === this.generation; }

  private after(ms: number, fn: () => void) {
    const t = setTimeout(() => { this.timers.delete(t); fn(); }, ms);
    this.timers.add(t);
  }

  private scheduleModule(m: ModuleId, seconds: number, settings: Settings, gen: number) {
    this.next[m] = Date.now() + seconds * 1000;
    this.after(seconds * 1000, () => {
      void this.run(async () => {
        if (!this.alive(gen) || !this.session || !this.cycle) return;
        await this.measure(m, settings, this.session, this.cycle);
      }).catch((e) => { this.message = `${m}: ${e.message}`; }).finally(() => {
        if (this.alive(gen)) this.scheduleModule(m, seconds, settings, gen);
        this.onChange();
      });
    });
  }

  private async measure(m: ModuleId, settings: Settings, session: TestSession, cycle: Cycle) {
    const reading = await observe(m, session, settings);
    this.store.record(new URL(cycle.url).origin, cycle.id, m, reading);
    this.countAnalytics(session, cycle);
    this.onChange();
  }

  private countAnalytics(session: TestSession, cycle: Cycle) {
    const r = session.requests();
    // A hit counts as sent only if the server answered with success.
    cycle.gaHitsSent = r.filter((e) => e.note === 'ga-test' && e.status !== null && e.status < 400).length;
    cycle.gaHitsBlocked = r.filter((e) => e.note === 'ga-blocked').length;
    this.store.saveCycle(cycle);
  }

  private async closeSession() {
    const s = this.session;
    this.session = null;
    if (!s) return;
    this.network = s.requests();
    if (this.cycle) this.countAnalytics(s, this.cycle);
    await s.close().catch(() => {});
  }

  private async newSession(settings: Settings, gen: number) {
    if (!this.alive(gen)) return;
    this.busy = true;
    this.nextCycleAt = null;
    this.message = 'Creating a fresh browser profile';
    this.onChange();
    await this.closeSession();
    const id = randomUUID().slice(0, 13);
    const origin = new URL(settings.url).origin;
    const cycle: Cycle = {
      id, url: settings.url, startedAt: new Date().toISOString(), status: 'ok', httpStatus: null, loadMs: null,
      cookiesBeforeLoad: null, error: null, gaHitsSent: 0, gaHitsBlocked: 0,
    };
    this.cycle = cycle;
    this.cyclesThisRun++;
    try {
      this.session = await this.driver.create({
        marker: `RSL-Test/${id}`, origin, allowGeo: settings.allowGeo && settings.modules.geo.enabled,
        policy: (u) => analyticsPolicy(u, settings.measurementId),
      });
      cycle.cookiesBeforeLoad = (await this.session.cookies()).length;
      this.message = 'Loading ' + settings.url;
      this.onChange();
      const nav = await this.session.load(settings.url);
      cycle.httpStatus = nav.status;
      cycle.loadMs = nav.ms;
      if (new URL(nav.finalUrl).origin !== origin) throw new Error(`Redirected off the authorised site to ${new URL(nav.finalUrl).origin}`);
      if (nav.status !== null && nav.status >= 400) throw new Error(`The site answered HTTP ${nav.status}`);
      for (const m of MODULES) {
        if (!this.alive(gen)) break;
        if (settings.modules[m].enabled) await this.measure(m, settings, this.session, cycle);
      }
      this.countAnalytics(this.session, cycle);
      this.failures = 0;
      this.message = 'Session recorded';
    } catch (e) {
      cycle.status = 'error';
      cycle.error = e instanceof Error ? e.message.split('\n')[0]! : String(e);
      this.store.saveCycle(cycle);
      await this.closeSession();
      this.failures++;
      this.message = 'Session failed: ' + cycle.error;
    } finally {
      this.busy = false;
    }
    if (this.alive(gen)) {
      if (this.failures >= MAX_FAILURES) await this.finish(`Stopped after ${MAX_FAILURES} failures in a row. Last: ${cycle.error}`);
      else if (this.cyclesThisRun >= settings.maxCycles) await this.finish(`Run complete: ${this.cyclesThisRun} sessions`);
      else {
        this.nextCycleAt = Date.now() + settings.cycleSeconds * 1000;
        this.after(settings.cycleSeconds * 1000, () => void this.run(() => this.newSession(settings, gen))
          .catch((e) => this.finish('Stopped: ' + e.message)));
      }
    }
    this.onChange();
  }

  private async finish(message: string) {
    this.running = false;
    this.timers.forEach(clearTimeout);
    this.timers.clear();
    this.next = {};
    this.nextCycleAt = null;
    await this.closeSession();
    this.message = message;
    this.onChange();
  }

  async stop() {
    this.running = false;
    this.generation++;
    await this.run(() => this.finish('Stopped'));
  }

  clearHistory() {
    if (this.running) throw new Error('Stop monitoring first');
    this.store.clear();
    this.network = [];
    this.onChange();
  }

  report(format: 'json' | 'csv' | 'html'): string {
    const cycles = this.store.cycles(), obs = this.store.observations(5000);
    return format === 'json' ? toJson(cycles, obs) : format === 'csv' ? toCsv(obs) : toHtml(cycles, obs);
  }

  matchLog(text: string) { return matchLog(text, this.store.cycles()); }

  async zap(apiKey: string) {
    const { url, zapUrl } = this.store.settings();
    await this.authorize(url);
    return zapPassive(zapUrl, apiKey, url);
  }
}

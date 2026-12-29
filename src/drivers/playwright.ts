// Headless driver: exercises the same core as the desktop app, in real Chromium.
import { chromium, type Browser } from 'playwright';
import type { BrowserDriver, NetworkEntry, SessionOptions, TestSession } from '../core/types';

export class PlaywrightDriver implements BrowserDriver {
  private browser: Browser | null = null;

  async create(o: SessionOptions): Promise<TestSession> {
    this.browser ??= await chromium.launch();
    const probe = await this.browser.newPage();
    const baseUA = await probe.evaluate(() => navigator.userAgent);
    await probe.close();
    const context = await this.browser.newContext({
      userAgent: `${baseUA} ${o.marker}`,
      serviceWorkers: 'block',
      permissions: o.allowGeo ? ['geolocation'] : [],
    });
    const log: NetworkEntry[] = [];
    await context.route('**/*', async (route) => {
      const req = route.request();
      const d = o.policy(req.url());
      if (d.action === 'block') {
        log.push({ url: req.url(), method: req.method(), status: null, type: req.resourceType(), note: 'ga-blocked' });
        return route.abort('blockedbyclient');
      }
      if (req.isNavigationRequest() && !req.frame().parentFrame() && new URL(req.url()).origin !== o.origin) {
        return route.abort('blockedbyclient');
      }
      const entry: NetworkEntry = { url: req.url(), method: req.method(), status: null, type: req.resourceType() };
      if (d.action === 'rewrite') { entry.url = d.url; entry.note = 'ga-test'; }
      log.push(entry);
      try {
        const response = await route.fetch({ url: entry.url, maxRedirects: 0 });
        entry.status = response.status();
        await route.fulfill({ response });
      } catch {
        entry.note = 'failed';
        await route.abort().catch(() => {});
      }
    });
    const page = await context.newPage();
    return {
      async load(url) {
        const start = Date.now();
        const res = await page.goto(url, { waitUntil: 'load', timeout: 30_000 });
        await page.waitForTimeout(500);
        return { status: res?.status() ?? null, finalUrl: page.url(), ms: Date.now() - start - 500 };
      },
      evaluate: <T>(script: string) => page.evaluate(script) as Promise<T>,
      cookies: async () => (await context.cookies()).map((c) => ({ name: c.name, value: c.value, domain: c.domain })),
      fetchText: async (url) => (await context.request.get(url, { timeout: 15_000 })).text(),
      requests: () => [...log],
      close: () => context.close(),
    };
  }

  async dispose() { await this.browser?.close(); this.browser = null; }
}

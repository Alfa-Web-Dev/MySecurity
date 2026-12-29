import { randomUUID } from 'node:crypto';
import { WebContentsView, session as sessions, type BrowserWindow, type Rectangle } from 'electron';
import type { BrowserDriver, NetworkEntry, SessionOptions, TestSession } from '../core/types';

/** The built-in browser: each session is a new in-memory partition (no "persist:" prefix). */
export class ElectronDriver implements BrowserDriver {
  private view: WebContentsView | null = null;
  private bounds: Rectangle = { x: 0, y: 0, width: 1024, height: 640 };
  private visible = true;

  constructor(private window: () => BrowserWindow | null) {}

  /** An empty rectangle hides the view but keeps its size, so switching tabs does not alter the viewport. */
  setBounds(b: Rectangle) {
    this.visible = b.width > 0 && b.height > 0;
    if (this.visible) this.bounds = b;
    this.view?.setVisible(this.visible);
    this.view?.setBounds(this.bounds);
  }

  async create(o: SessionOptions): Promise<TestSession> {
    const win = this.window();
    if (!win) throw new Error('The application window is closed');
    const ses = sessions.fromPartition(`rsl-${randomUUID()}`);
    const log: NetworkEntry[] = [];
    const byId = new Map<number, NetworkEntry>();

    ses.setUserAgent(`${ses.getUserAgent()} ${o.marker}`);
    const allowed = (permission: string, url: string) =>
      permission === 'geolocation' && o.allowGeo && url.startsWith(o.origin);
    ses.setPermissionRequestHandler((_wc, permission, done, details) => done(allowed(permission, details.requestingUrl)));
    ses.setPermissionCheckHandler((_wc, permission, origin) => allowed(permission, origin));
    ses.on('will-download', (e) => e.preventDefault());

    ses.webRequest.onBeforeRequest((d, done) => {
      const decision = o.policy(d.url);
      const entry: NetworkEntry = { url: d.url, method: d.method, status: null, type: d.resourceType };
      if (decision.action === 'block') entry.note = 'ga-blocked';
      // The redirected request comes back here already flagged, so remember it by id.
      if (decision.action === 'rewrite' || byId.get(d.id)?.note === 'ga-test' ||
          (decision.action === 'allow' && d.url.includes('/collect') && d.url.includes('ep.traffic_type=internal'))) entry.note = 'ga-test';
      const existing = byId.get(d.id);
      if (existing) Object.assign(existing, entry);
      else { log.push(entry); byId.set(d.id, entry); }
      if (decision.action === 'block') done({ cancel: true });
      else if (decision.action === 'rewrite') done({ redirectURL: decision.url });
      else done({});
    });
    ses.webRequest.onCompleted((d) => { const e = byId.get(d.id); if (e) e.status = d.statusCode; });
    ses.webRequest.onErrorOccurred((d) => { const e = byId.get(d.id); if (e && !e.note) e.note = 'failed'; });

    const view = new WebContentsView({
      webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    const wc = view.webContents;
    const offSite = (url: string) => { try { return new URL(url).origin !== o.origin; } catch { return true; } };
    wc.on('will-navigate', (e) => { if (offSite(e.url)) e.preventDefault(); });
    wc.on('will-redirect', (e) => { if (e.isMainFrame && offSite(e.url)) e.preventDefault(); });
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.contentView.addChildView(view);
    view.setBounds(this.bounds);
    view.setVisible(this.visible);
    this.view = view;

    let status: number | null = null;
    wc.on('did-navigate', (_e, _url, code) => { status = code > 0 ? code : null; });

    const withTimeout = <T>(p: Promise<T>, ms: number, what: string) => {
      let t: NodeJS.Timeout;
      return Promise.race([p, new Promise<never>((_, no) => { t = setTimeout(() => no(new Error(what + ' timed out')), ms); })])
        .finally(() => clearTimeout(t));
    };

    return {
      load: async (url) => {
        const start = Date.now();
        await withTimeout(wc.loadURL(url), 30_000, 'Page load');
        const ms = Date.now() - start;
        await new Promise((r) => setTimeout(r, 500));
        return { status, finalUrl: wc.getURL(), ms };
      },
      evaluate: <T>(script: string) => withTimeout(wc.executeJavaScript(script, true) as Promise<T>, 20_000, 'Page script'),
      cookies: async () => (await ses.cookies.get({})).map((c) => ({ name: c.name, value: c.value, domain: c.domain ?? '' })),
      fetchText: async (url) => (await ses.fetch(url, { signal: AbortSignal.timeout(15_000) })).text(),
      requests: () => [...log],
      close: async () => {
        if (this.view === view) this.view = null;
        if (!win.isDestroyed()) win.contentView.removeChildView(view);
        if (!wc.isDestroyed()) wc.close();
        await ses.clearStorageData();
        await ses.clearCache();
      },
    };
  }
}

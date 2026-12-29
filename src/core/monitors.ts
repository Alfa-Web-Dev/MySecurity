import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
import * as os from 'node:os';
import type { ModuleId, Reading, Settings, TestSession } from './types';

const hash = (v: string) => createHash('sha256').update(v).digest('hex').slice(0, 16);
export const stripMarker = (ua: string) => ua.replace(/\s*RSL-Test\/[\w-]+/g, '');

const ok = (data: Record<string, unknown>, key: Record<string, unknown> = data): Reading => ({ status: 'ok', data, key });
const fail = (status: 'unavailable' | 'denied' | 'error', reason: string): Reading => ({ status, data: { reason }, key: {} });

type Monitor = (s: TestSession, settings: Settings) => Promise<Reading>;

const FINGERPRINT = `(() => {
  const c = document.createElement('canvas'); c.width = 240; c.height = 60;
  const x = c.getContext('2d');
  let canvas = null;
  if (x) { x.font = '16px Arial'; x.fillStyle = '#f60'; x.fillRect(10, 10, 100, 30); x.fillStyle = '#069'; x.fillText('Real Security Lab \\u2713', 4, 40); canvas = c.toDataURL(); }
  const gl = document.createElement('canvas').getContext('webgl');
  const dbg = gl && gl.getExtension('WEBGL_debug_renderer_info');
  return {
    canvas,
    webglVendor: dbg ? gl.getParameter(dbg.UNMASKED_VENDOR_WEBGL) : null,
    webglRenderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : null,
    screen: screen.width + 'x' + screen.height, colorDepth: screen.colorDepth, pixelRatio: devicePixelRatio,
    cores: navigator.hardwareConcurrency ?? null, memoryGB: navigator.deviceMemory ?? null,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    touchPoints: navigator.maxTouchPoints,
  };
})()`;

export const monitors: Record<ModuleId, Monitor> = {
  async ip(s, settings) {
    const text = (await s.fetchText(settings.ipEndpoint)).trim();
    let ip = text;
    try { ip = String(JSON.parse(text).ip ?? text); } catch { /* plain-text endpoint */ }
    if (!isIP(ip)) return fail('error', 'The IP endpoint did not return an IP address');
    return ok({ ip, source: settings.ipEndpoint }, { ip });
  },

  async cookies(s) {
    const jar = await s.cookies();
    const storage = await s.evaluate<[string, string][]>(`Object.entries(localStorage)`);
    const cookies = jar.map((c) => ({ name: c.name, domain: c.domain, valueHash: hash(c.value) }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const local = storage.map(([k, v]) => ({ key: k, valueHash: hash(v) })).sort((a, b) => a.key.localeCompare(b.key));
    const ga = jar.find((c) => c.name === '_ga')?.value;
    const gaClientId = ga ? ga.split('.').slice(-2).join('.') : null;
    return ok(
      { cookies, localStorage: local, gaClientId },
      { cookies: cookies.map((c) => `${c.name}:${c.valueHash}`), localStorage: local.map((l) => `${l.key}:${l.valueHash}`), gaClientId },
    );
  },

  async fingerprint(s) {
    const f = await s.evaluate<Record<string, unknown>>(FINGERPRINT);
    const data = { ...f, canvas: typeof f.canvas === 'string' ? hash(f.canvas) : null };
    return ok(data);
  },

  async browser(s) {
    const b = await s.evaluate<Record<string, unknown>>(`({
      userAgent: navigator.userAgent, languages: navigator.languages.join(','), cookiesEnabled: navigator.cookieEnabled,
      brands: (navigator.userAgentData?.brands ?? []).map(b => b.brand + ' ' + b.version).sort().join(', '),
      viewport: innerWidth + 'x' + innerHeight, webdriver: navigator.webdriver === true,
    })`);
    // Window size is recorded but not compared: resizing the app is not a browser change.
    const { viewport, ...identity } = b;
    return ok(b, { ...identity, userAgent: stripMarker(String(b.userAgent)) });
  },

  async os(s) {
    const platform = await s.evaluate<string>(`navigator.userAgentData?.platform || navigator.platform`);
    return ok({ platform: os.platform(), release: os.release(), arch: os.arch(), browserReports: platform });
  },

  async behaviour(s, settings) {
    const r = await s.evaluate<{ scrollDepth: number; clicks: { selector: string; result: string }[] }>(`(async (selectors) => {
      window.scrollTo(0, document.documentElement.scrollHeight);
      await new Promise(r => setTimeout(r, 300));
      const scrollDepth = Math.min(100, Math.round((scrollY + innerHeight) / document.documentElement.scrollHeight * 100));
      const clicks = selectors.map(selector => {
        try {
          const el = document.querySelector(selector);
          if (!el) return { selector, result: 'not found' };
          el.click(); return { selector, result: 'clicked' };
        } catch { return { selector, result: 'invalid selector' }; }
      });
      return { scrollDepth, clicks };
    })(${JSON.stringify(settings.clickSelectors.filter((c) => c.trim()))})`);
    return ok({ ...r, scripted: true });
  },

  async device(s) {
    const d = await s.evaluate<{ ua: string; touch: number; width: number }>(
      `({ ua: navigator.userAgent, touch: navigator.maxTouchPoints, width: screen.width })`);
    const type = /iPad|Tablet/i.test(d.ua) || (/Android/i.test(d.ua) && !/Mobile/i.test(d.ua)) ? 'tablet'
      : /Mobi|iPhone|Android/i.test(d.ua) ? 'mobile' : 'desktop';
    return ok({ type, touchPoints: d.touch, screenWidth: d.width, method: 'user agent classification' }, { type });
  },

  async geo(s, settings) {
    if (!settings.allowGeo) return fail('denied', 'Location permission is switched off in the app');
    const r = await s.evaluate<{ error?: number; message?: string; lat?: number; lon?: number; accuracy?: number }>(
      `new Promise(done => {
        const t = setTimeout(() => done({ error: 3, message: 'timed out' }), 12000);
        navigator.geolocation.getCurrentPosition(
          p => { clearTimeout(t); done({ lat: p.coords.latitude, lon: p.coords.longitude, accuracy: p.coords.accuracy }); },
          e => { clearTimeout(t); done({ error: e.code, message: e.message }); },
          { timeout: 10000 });
      })`);
    if (r.error) return fail(r.error === 1 ? 'denied' : 'unavailable', r.message || 'No location provider');
    const lat = Math.round(r.lat! * 100) / 100, lon = Math.round(r.lon! * 100) / 100;
    return ok({ lat, lon, accuracyMeters: Math.round(r.accuracy!) }, { lat, lon });
  },
};

export async function observe(id: ModuleId, s: TestSession, settings: Settings): Promise<Reading> {
  try {
    return await monitors[id](s, settings);
  } catch (e) {
    return fail('error', (e instanceof Error ? e.message : String(e)).split('\n')[0]!);
  }
}

// Real Chromium, real HTTP server, real SQLite.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { Controller } from '../src/core/controller';
import { Store } from '../src/core/store';
import { PlaywrightDriver } from '../src/drivers/playwright';
import { defaultSettings, type Settings } from '../src/core/types';

let server: Server, base = '';
const agents: string[] = [];
const cookiesReceived: string[] = [];
const driver = new PlaywrightDriver();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  server = createServer((req, res) => {
    if (req.url === '/ip') return void res.end('{"ip":"203.0.113.7"}');
    if (req.url === '/away') { res.writeHead(302, { location: 'http://127.0.0.2:1/' }); return void res.end(); }
    if (req.url === '/') { agents.push(req.headers['user-agent']!); cookiesReceived.push(req.headers.cookie ?? ''); }
    res.setHeader('content-type', 'text/html');
    res.setHeader('set-cookie', `vid=${randomUUID()}; Path=/`);
    res.end(`<!doctype html><title>Lab target</title><h1>Target</h1><button id="cta">Buy</button>
      <script>localStorage.setItem('visitor', crypto.randomUUID());
      fetch('https://region1.google-analytics.com/g/collect?v=2&tid=G-PROD99999', {method:'POST'}).catch(()=>{});</script>`);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
after(async () => { await driver.dispose(); server.close(); });

function setup(patch: Partial<Settings> = {}) {
  const store = new Store(':memory:');
  const controller = new Controller(store, driver, { minCycle: 1, minModule: 1 });
  const s = { ...defaultSettings(), url: base, ipEndpoint: base + 'ip', clickSelectors: ['#cta', '#missing'], ...patch };
  return { store, controller, s };
}

test('timed sessions are isolated, and only real changes are reported', async () => {
  const { store, controller, s } = setup({ cycleSeconds: 2, maxCycles: 2 });
  s.modules.geo.enabled = true;
  controller.saveSettings(s);
  await controller.start();
  for (let i = 0; i < 60 && controller.state().running; i++) await sleep(250);

  const cycles = store.cycles();
  assert.equal(cycles.length, 2);
  for (const c of cycles) {
    assert.equal(c.status, 'ok', c.error ?? '');
    assert.equal(c.cookiesBeforeLoad, 0);
    assert.equal(c.gaHitsBlocked, 1, 'production GA hit must be blocked');
    assert.equal(c.gaHitsSent, 0);
  }
  assert.deepEqual(cookiesReceived.slice(-2), ['', ''], 'no cookie carried into a new session');
  assert.ok(cycles.every((c) => agents.some((a) => a.includes(`RSL-Test/${c.id}`))));

  const second = Object.fromEntries(store.observations().filter((o) => o.cycleId === cycles[0]!.id).map((o) => [o.module, o]));
  assert.equal(second.cookies!.change, 'changed');
  for (const m of ['ip', 'fingerprint', 'browser', 'os', 'device', 'behaviour']) assert.equal(second[m]!.change, 'unchanged', `${m}: ${JSON.stringify([second[m]!.previous, second[m]!.key])}`);
  assert.equal(second.geo!.status, 'denied');
  assert.deepEqual((second.behaviour!.data.clicks as { result: string }[]).map((c) => c.result), ['clicked', 'not found']);
});

test('a module timer runs on its own, and stop halts it', async () => {
  const { store, controller, s } = setup({ cycleSeconds: 60 });
  s.modules.browser.intervalSeconds = 1;
  controller.saveSettings(s);
  await controller.start();
  await sleep(2600);
  await controller.stop();
  const count = () => store.observations().filter((o) => o.module === 'browser').length;
  const n = count();
  assert.ok(n >= 3, `got ${n}`);
  assert.equal(store.observations().filter((o) => o.module === 'os').length, 1);
  await sleep(1500);
  assert.equal(count(), n);
});

test('off-site redirects and dead sites are recorded as failures with no observations', async () => {
  for (const url of [base + 'away', 'http://127.0.0.1:1/']) {
    const { store, controller, s } = setup({ url, maxCycles: 1 });
    controller.saveSettings(s);
    await controller.start();
    assert.equal(store.cycles()[0]!.status, 'error');
    assert.equal(store.observations().length, 0);
    assert.equal(controller.state().running, false);
  }
});

test('public sites without the token are refused', async () => {
  const { store, controller, s } = setup({ url: 'https://unverified.invalid/' });
  controller.saveSettings(s);
  await assert.rejects(controller.start(), /Ownership not verified/);
  assert.equal(store.cycles().length, 0);
});

test('UI drives the real engine', async (t) => {
  await build({ entryPoints: ['src/ui/App.tsx'], bundle: true, outfile: 'out/ui/app.js', define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'error' });
  const fs = await import('node:fs/promises');
  await mkdir('out/ui', { recursive: true });
  for (const f of ['index.html', 'styles.css']) await fs.copyFile('src/ui/' + f, 'out/ui/' + f);

  const { controller } = setup();
  const browser = await chromium.launch();
  t.after(async () => { await controller.stop(); await browser.close(); });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.exposeFunction('bridge', async (method: string, arg: any) => {
    if (method === 'state') return controller.state();
    if (method === 'save') return controller.saveSettings(arg);
    if (method === 'start') return controller.start();
    if (method === 'stop') return controller.stop();
    return null;
  });
  // A string, because tsx adds helpers to serialised functions that the page does not have.
  await page.addInitScript(`window.rsl = {
    call: (m, a) => window.bridge(m, a),
    onChange: (fn) => { const t = setInterval(fn, 300); return () => clearInterval(t); },
  };`);
  await page.goto('file://' + process.cwd() + '/out/ui/index.html');
  await page.getByLabel('Target URL').fill(base);
  await page.getByRole('button', { name: 'Start' }).click();
  await page.getByText('Session recorded').waitFor({ timeout: 20_000 });
  assert.equal(await page.locator('[data-module=cookies] .badge').innerText(), 'baseline');
  await page.getByRole('button', { name: 'History' }).click();
  await page.screenshot({ path: 'out/ui-history.png' });
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('button', { name: 'Start' }).waitFor();
  assert.deepEqual(errors, []);
});

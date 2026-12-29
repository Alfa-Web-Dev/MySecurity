import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyticsPolicy, checkOwnership, isLocalHost, parseTarget, validateSettings } from '../src/core/policy';
import { Store } from '../src/core/store';
import { toCsv, toHtml } from '../src/core/reports';
import { matchLog, zapPassive } from '../src/core/integrations';
import { defaultSettings, type Cycle } from '../src/core/types';

test('target and local host rules', () => {
  assert.throws(() => parseTarget('file:///etc/passwd'));
  assert.throws(() => parseTarget('https://u:p@example.com'));
  for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '192.168.0.4', '172.20.0.1', '[::1]']) assert.ok(isLocalHost(h), h);
  for (const h of ['example.com', '8.8.8.8', '172.32.0.1', '10.example.com', 'localhost.evil.com']) assert.ok(!isLocalHost(h), h);
});

test('ownership accepts file, homepage meta tag or DNS TXT, and nothing else', async () => {
  const site = (pages: Record<string, string>) => (async (u: string) =>
    new Response(pages[new URL(u).pathname] ?? '', { status: new URL(u).pathname in pages ? 200 : 404 })) as unknown as typeof fetch;
  const noDns = async () => [] as string[][];
  const check = (pages: Record<string, string>, dns = noDns) => checkOwnership('https://a.example', 'tok', site(pages), dns);
  assert.ok(await check({ '/.well-known/rsl-verify.txt': 'tok\n' }));
  assert.ok(await check({ '/': '<head><meta content="tok" name="rsl-verify"></head>' }));
  assert.ok(await check({}, async () => [['to', 'k']]));
  assert.ok(!(await check({ '/.well-known/rsl-verify.txt': 'other' })));
  assert.ok(!(await check({ '/': '<head></head><body><meta name="rsl-verify" content="tok"></body>' })), 'comment areas do not count');
  assert.ok(!(await check({ '/': '<head><!-- <meta name="rsl-verify" content="tok"> --></head>' })));
});

test('only the testing property receives GA hits', () => {
  const hit = (tid: string) => `https://region1.google-analytics.com/g/collect?v=2&tid=${tid}`;
  assert.equal(analyticsPolicy(hit('G-PROD1234'), 'G-TEST1234').action, 'block');
  assert.equal(analyticsPolicy(hit('G-TEST1234'), '').action, 'block');
  assert.equal(analyticsPolicy('https://tags.mysite.example/g/collect?tid=G-PROD1234', 'G-TEST1234').action, 'block');
  const d = analyticsPolicy(hit('G-TEST1234'), 'G-TEST1234');
  assert.ok(d.action === 'rewrite' && d.url.includes('_dbg=1') && d.url.includes('ep.traffic_type=internal'));
  assert.equal(analyticsPolicy(d.action === 'rewrite' ? d.url : '', 'G-TEST1234').action, 'allow');
  assert.equal(analyticsPolicy('https://example.com/collect-stamps', '').action, 'allow');
});

test('settings limits', () => {
  const s = { ...defaultSettings(), url: 'https://a.example' };
  validateSettings(s);
  assert.throws(() => validateSettings({ ...s, cycleSeconds: 5 }));
  assert.throws(() => validateSettings({ ...s, maxCycles: 100000 }));
  assert.throws(() => validateSettings({ ...s, measurementId: 'UA-1' }));
});

test('change detection never invents a change', () => {
  const store = new Store(':memory:');
  const read = (ip: string) => ({ status: 'ok' as const, data: { ip }, key: { ip } });
  const rec = (r: Parameters<Store['record']>[3]) => store.record('https://a.example', 'c', 'ip', r).change;
  assert.equal(rec(read('1.1.1.1')), 'baseline');
  assert.equal(rec(read('1.1.1.1')), 'unchanged');
  assert.equal(rec({ status: 'error', data: {}, key: {} }), 'not-comparable');
  assert.equal(rec(read('1.1.1.1')), 'unchanged');
  assert.equal(rec(read('2.2.2.2')), 'changed');
});

test('reports escape hostile page content', () => {
  const store = new Store(':memory:');
  store.record('o', 'c', 'browser', { status: 'ok', data: {}, key: {} });
  const o = store.observations()[0]!;
  assert.ok(toCsv([{ ...o, cycleId: '=HYPERLINK("x")' }]).includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(!toHtml([], [{ ...o, key: { x: '<script>1</script>' } }]).includes('<script>'));
});

test('log matching', () => {
  const cycles = [{ id: 'abc' }, { id: 'def' }] as Cycle[];
  assert.deepEqual(matchLog('GET / "UA RSL-Test/abc"\nGET /x "UA RSL-Test/abc"', cycles), [{ cycleId: 'abc', lines: 2 }, { cycleId: 'def', lines: 0 }]);
});

test('ZAP client calls passive endpoints only', async () => {
  const paths: string[] = [];
  const get = (async (u: URL) => {
    paths.push(u.pathname);
    return Response.json(u.pathname.includes('alerts') ? { alerts: [{ risk: 'Low', alert: 'Header missing', url: 'http://localhost/' }] } : { recordsToScan: '0' });
  }) as unknown as typeof fetch;
  const alerts = await zapPassive('http://127.0.0.1:8080', 'k', 'http://localhost/', get);
  assert.equal(alerts[0]!.name, 'Header missing');
  assert.ok(paths.every((p) => !/ascan|spider/.test(p)));
  await assert.rejects(zapPassive('http://zap.example.com', 'k', 'http://localhost/', get));
});

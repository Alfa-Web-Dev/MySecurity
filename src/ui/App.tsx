import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { State } from '../core/controller';
import { MODULES, MODULE_NAMES, type Settings } from '../core/types';
import type { ZapAlert } from '../core/integrations';

declare global {
  interface Window { rsl: { call<T = unknown>(method: string, ...args: unknown[]): Promise<T>; onChange(fn: () => void): () => void } }
}

const TABS = ['Browser', 'History', 'Network', 'Sessions', 'Verify'] as const;
const short = (v: unknown) => JSON.stringify(v ?? null);
const until = (at: number | null | undefined, now: number) => (at ? `${Math.max(0, Math.ceil((at - now) / 1000))}s` : '');

function App() {
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<Settings | null>(null);
  const [tab, setTab] = useState<(typeof TABS)[number]>('Browser');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [alerts, setAlerts] = useState<ZapAlert[] | null>(null);
  const [zapKey, setZapKey] = useState('');
  const [now, setNow] = useState(Date.now());
  const stage = useRef<HTMLDivElement>(null);

  const refresh = useCallback(async () => {
    const s = await window.rsl.call<State>('state');
    setState(s);
    setDraft((d) => d ?? s.settings);
  }, []);

  useEffect(() => {
    void refresh();
    const off = window.rsl.onChange(() => void refresh());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => { off(); clearInterval(t); };
  }, [refresh]);

  // The native browser view is positioned over the stage, and hidden on other tabs.
  useEffect(() => {
    const place = () => {
      const r = stage.current?.getBoundingClientRect();
      void window.rsl.call('bounds', tab === 'Browser' && r
        ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }
        : { x: 0, y: 0, width: 0, height: 0 });
    };
    place();
    const ro = new ResizeObserver(place);
    if (stage.current) ro.observe(stage.current);
    return () => ro.disconnect();
  }, [tab, state === null, error, note]);

  if (!state || !draft) return <p className="pad">Loading…</p>;
  const locked = state.running;
  const act = async (fn: () => Promise<unknown>) => {
    setError(''); setNote('');
    try { await fn(); } catch (e) { setError((e as Error).message.replace(/^Error invoking remote method 'rsl': (Error: )?/, '')); }
    await refresh();
  };
  const edit = (patch: Partial<Settings>) => setDraft({ ...draft, ...patch });
  const editModule = (m: (typeof MODULES)[number], patch: Partial<Settings['modules'][typeof m]>) =>
    edit({ modules: { ...draft.modules, [m]: { ...draft.modules[m], ...patch } } });

  return (
    <div className="app">
      <header>
        <h1>Real Security Lab</h1>
        <input aria-label="Target URL" placeholder="https://your-site.example" value={draft.url} disabled={locked} onChange={(e) => edit({ url: e.target.value })} />
        <label>Session every <input type="number" min={60} value={draft.cycleSeconds} disabled={locked} onChange={(e) => edit({ cycleSeconds: +e.target.value })} /> s</label>
        <label>Max <input type="number" min={1} max={200} value={draft.maxCycles} disabled={locked} onChange={(e) => edit({ maxCycles: +e.target.value })} /></label>
        {locked
          ? <button className="stop" onClick={() => act(() => window.rsl.call('stop'))}>Stop</button>
          : <button className="go" disabled={state.busy} onClick={() => act(async () => { await window.rsl.call('save', draft); await window.rsl.call('start'); })}>Start</button>}
      </header>
      <div className="status" role="status">
        <b className={locked ? 'live' : ''}>{locked ? 'MONITORING' : 'IDLE'}</b> {state.message}
        {state.nextCycleAt && <span> · next session in {until(state.nextCycleAt, now)}</span>}
        <span> · {state.cyclesThisRun} this run</span>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      {note && <div className="note">{note}</div>}
      <main>
        <aside>
          {MODULES.map((m) => {
            const o = state.latest[m];
            return (
              <section key={m} className="card" data-module={m}>
                <label className="title"><input type="checkbox" checked={draft.modules[m].enabled} disabled={locked} onChange={(e) => editModule(m, { enabled: e.target.checked })} />{MODULE_NAMES[m]}</label>
                <span className={`badge ${o?.change ?? ''}`}>{o ? (o.status === 'ok' ? o.change : o.status) : 'no data'}</span>
                <label className="timer">Timer <input type="number" min={0} value={draft.modules[m].intervalSeconds} disabled={locked} onChange={(e) => editModule(m, { intervalSeconds: +e.target.value })} /> s {until(state.next[m], now)}</label>
                {o && <code title={short(o.data)}>{short(o.status === 'ok' ? o.key : o.data)}</code>}
              </section>
            );
          })}
          <p className="hint">Timer 0 = observe once per session.</p>
        </aside>
        <div className="content">
          <nav>{TABS.map((t) => <button key={t} className={t === tab ? 'on' : ''} onClick={() => setTab(t)}>{t}</button>)}</nav>
          {tab === 'Browser' && <div className="stage" ref={stage}><p>The test page appears here while monitoring.</p></div>}
          {tab === 'History' && (
            <div className="scroll">
              <table><thead><tr><th>Time</th><th>Module</th><th>Result</th><th>Before</th><th>After</th></tr></thead>
                <tbody>{state.observations.map((o) => <tr key={o.id}><td>{new Date(o.at).toLocaleTimeString()}</td><td>{MODULE_NAMES[o.module]}</td><td><span className={`badge ${o.change}`}>{o.status === 'ok' ? o.change : o.status}</span></td><td><code>{o.previous ? short(o.previous) : ''}</code></td><td><code>{short(o.status === 'ok' ? o.key : o.data)}</code></td></tr>)}</tbody></table>
              <h3>Fingerprint stability</h3>
              <table><thead><tr><th>Attribute</th><th>Samples</th><th>Distinct values</th></tr></thead>
                <tbody>{state.stability.map((s) => <tr key={s.attribute}><td>{s.attribute}</td><td>{s.samples}</td><td>{s.distinct}</td></tr>)}</tbody></table>
            </div>
          )}
          {tab === 'Network' && (
            <div className="scroll"><table><thead><tr><th>Status</th><th>Method</th><th>Type</th><th>URL</th></tr></thead>
              <tbody>{state.network.map((n, i) => <tr key={i}><td>{n.note ?? n.status ?? '…'}</td><td>{n.method}</td><td>{n.type}</td><td><code>{n.url}</code></td></tr>)}</tbody></table></div>
          )}
          {tab === 'Sessions' && (
            <div className="scroll">
              <div className="row">
                {(['pdf', 'json', 'csv'] as const).map((f) => <button key={f} onClick={() => act(async () => { const p = await window.rsl.call<string | null>('export', f); if (p) setNote('Saved ' + p); })}>Export {f.toUpperCase()}</button>)}
                <button disabled={locked} onClick={() => { if (confirm('Delete all recorded sessions?')) void act(() => window.rsl.call('clear')); }}>Clear history</button>
              </div>
              <table><thead><tr><th>Started</th><th>Session</th><th>Result</th><th>Load</th><th>Cookies before load</th><th>GA sent / blocked</th></tr></thead>
                <tbody>{state.cycles.map((c) => <tr key={c.id}><td>{new Date(c.startedAt).toLocaleString()}</td><td><code>{c.id}</code></td><td>{c.error ?? `HTTP ${c.httpStatus}`}</td><td>{c.loadMs ?? '—'} ms</td><td>{c.cookiesBeforeLoad ?? '—'}</td><td>{c.gaHitsSent} / {c.gaHitsBlocked}</td></tr>)}</tbody></table>
            </div>
          )}
          {tab === 'Verify' && (
            <div className="scroll pad">
              <h3>1. Site ownership</h3>
              <p>Required for public sites. Local and private-network addresses are exempt.</p>
              <button onClick={() => act(async () => { const o = await window.rsl.call<{ local: boolean; fileUrl: string; token: string; meta: string }>('ownership', draft.url); setNote(o.local ? 'Local address: no token needed.' : `Use any ONE. (1) Add inside <head> of your homepage: ${o.meta}  (2) Add a DNS TXT record on your domain: ${o.token}  (3) Create ${o.fileUrl} containing: ${o.token}`); })}>Show verification token</button>
              <h3>2. Test settings</h3>
              <label>GA4 testing measurement ID <input placeholder="G-XXXXXXXXXX" value={draft.measurementId} disabled={locked} onChange={(e) => edit({ measurementId: e.target.value.trim() })} /></label>
              <p>Only hits for this ID are sent, flagged as debug and internal. All other GA hits are blocked. Confirm arrival in GA4 → Admin → DebugView.</p>
              <label>IP echo endpoint <input value={draft.ipEndpoint} disabled={locked} onChange={(e) => edit({ ipEndpoint: e.target.value })} /></label>
              <label>Click these CSS selectors (one per line)<textarea value={draft.clickSelectors.join('\n')} disabled={locked} onChange={(e) => edit({ clickSelectors: e.target.value.split('\n') })} /></label>
              <label><input type="checkbox" checked={draft.allowGeo} disabled={locked} onChange={(e) => edit({ allowGeo: e.target.checked })} /> Allow the test page to read this device's location</label>
              <button disabled={locked} onClick={() => act(async () => { await window.rsl.call('save', { ...draft, clickSelectors: draft.clickSelectors.filter((s) => s.trim()) }); setNote('Settings saved'); })}>Save settings</button>
              <h3>3. Web server log</h3>
              <button onClick={() => act(async () => { const r = await window.rsl.call<{ cycleId: string; lines: number }[] | null>('matchLog'); if (r) setNote(`${r.filter((x) => x.lines > 0).length} of ${r.length} sessions found in the log. ` + r.map((x) => `${x.cycleId}: ${x.lines}`).join(', ')); })}>Match an access log</button>
              <h3>4. OWASP ZAP passive check</h3>
              <label>ZAP address <input value={draft.zapUrl} disabled={locked} onChange={(e) => edit({ zapUrl: e.target.value })} /></label>
              <label>API key (not saved) <input type="password" value={zapKey} onChange={(e) => setZapKey(e.target.value)} /></label>
              <button onClick={() => act(async () => { if (!locked) await window.rsl.call('save', draft); setAlerts(await window.rsl.call<ZapAlert[]>('zap', zapKey)); })}>Run passive check</button>
              {alerts && <table><thead><tr><th>Risk</th><th>Finding ({alerts.length})</th><th>URL</th></tr></thead><tbody>{alerts.map((a, i) => <tr key={i}><td>{a.risk}</td><td title={a.solution}>{a.name}</td><td><code>{a.url}</code></td></tr>)}</tbody></table>}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);

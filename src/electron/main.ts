import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import * as path from 'node:path';
import { Controller } from '../core/controller';
import { Store } from '../core/store';
import { defaultSettings, type Settings } from '../core/types';
import { ElectronDriver } from './driver';

const smoke = process.argv.includes('--smoke');
let win: BrowserWindow | null = null;
const driver = new ElectronDriver(() => win);

async function exportReport(controller: Controller, format: 'json' | 'csv' | 'pdf') {
  const r = await dialog.showSaveDialog(win!, {
    defaultPath: `rsl-report.${format}`, filters: [{ name: format.toUpperCase(), extensions: [format] }],
  });
  if (r.canceled || !r.filePath) return null;
  if (format !== 'pdf') await writeFile(r.filePath, controller.report(format), 'utf8');
  else {
    const temp = path.join(app.getPath('temp'), `rsl-report-${Date.now()}.html`);
    const printer = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true } });
    try {
      // Via a file: data: URLs have a size limit that a long history would exceed.
      await writeFile(temp, controller.report('html'), 'utf8');
      await printer.loadFile(temp);
      await writeFile(r.filePath, await printer.webContents.printToPDF({ landscape: true, printBackground: true }));
    } finally {
      printer.destroy();
      await rm(temp, { force: true });
    }
  }
  return r.filePath;
}

function wire(controller: Controller) {
  const handlers: Record<string, (...args: any[]) => unknown> = {
    state: () => controller.state(),
    save: (s: Settings) => controller.saveSettings(s),
    ownership: (url: string) => controller.ownership(url),
    // Not awaited: the first session takes a while and the UI follows progress through state events.
    start: () => controller.start(),
    stop: () => controller.stop(),
    clear: () => controller.clearHistory(),
    export: (f: 'json' | 'csv' | 'pdf') => exportReport(controller, f),
    zap: (key: string) => controller.zap(key),
    matchLog: async () => {
      const r = await dialog.showOpenDialog(win!, { properties: ['openFile'] });
      if (r.canceled || !r.filePaths[0]) return null;
      if ((await stat(r.filePaths[0])).size > 50_000_000) throw new Error('Choose a log smaller than 50 MB');
      return controller.matchLog(await readFile(r.filePaths[0], 'utf8'));
    },
    bounds: (b: Electron.Rectangle) => driver.setBounds(b),
  };
  ipcMain.handle('rsl', (event, method: string, ...args: unknown[]) => {
    if (event.sender !== win?.webContents || !Object.hasOwn(handlers, method)) throw new Error('Not allowed');
    return handlers[method]!(...args);
  });
  controller.onChange = () => { if (win && !win.isDestroyed()) win.webContents.send('rsl:changed'); };
}

/** Used by CI: one real session against a local page, with the real Electron driver. */
async function smokeTest(controller: Controller) {
  const server = createServer((_q, r) => {
    r.setHeader('set-cookie', 'vid=' + Math.random().toString(36).slice(2));
    r.setHeader('content-type', 'text/html');
    r.end('<title>smoke</title><p>ok</p><script>localStorage.setItem("v", String(Math.random()))</script>');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  const s = defaultSettings();
  Object.assign(s, { url: base, maxCycles: 1, ipEndpoint: base + 'ip' });
  s.modules.ip.enabled = false;
  controller.saveSettings(s);
  await controller.start();
  const { cycles, observations } = controller.state();
  server.close();
  const passed = cycles[0]?.status === 'ok' && cycles[0].cookiesBeforeLoad === 0 &&
    observations.length === 6 && observations.every((o) => o.status === 'ok');
  console.log(JSON.stringify({ passed, cycle: cycles[0], observations: observations.map((o) => [o.module, o.status, o.data]) }));
  if (process.env.RSL_SMOKE_OUT) await writeFile(process.env.RSL_SMOKE_OUT, JSON.stringify({ passed, cycles, observations }, null, 2));
  app.exit(passed ? 0 : 1);
}

app.whenReady().then(async () => {
  const store = new Store(smoke ? ':memory:' : path.join(app.getPath('userData'), 'lab.sqlite'));
  const controller = new Controller(store, driver);
  win = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1100, minHeight: 700, backgroundColor: '#0b1017', show: !smoke,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  wire(controller);
  await win.loadFile(path.join(__dirname, 'index.html'));
  if (smoke) await smokeTest(controller).catch((e) => { console.error(e); app.exit(1); });
});

app.on('window-all-closed', () => app.quit());

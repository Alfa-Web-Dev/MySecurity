import { build } from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
const common = { bundle: true, sourcemap: true, logLevel: 'info' };
await build({ ...common, platform: 'node', external: ['electron'], outdir: 'dist', entryPoints: ['src/electron/main.ts', 'src/electron/preload.ts'] });
await build({ ...common, platform: 'browser', entryPoints: ['src/ui/App.tsx'], outfile: 'dist/app.js', minify: true, define: { 'process.env.NODE_ENV': '"production"' } });
for (const f of ['index.html', 'styles.css']) await copyFile('src/ui/' + f, 'dist/' + f);

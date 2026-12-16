import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { build } from 'esbuild';

const root = new URL('../', import.meta.url);
const result = await build({
  entryPoints: ['src/main.ts'],
  absWorkingDir: Bun.fileURLToPath(root),
  outfile: 'dist/exhibit.js',
  bundle: true,
  minify: true,
  legalComments: 'inline',
  platform: 'browser',
  target: 'es2022',
  format: 'iife',
  write: false,
});
const [html, css] = await Promise.all([
  readFile(new URL('index.html', root), 'utf8'),
  readFile(new URL('src/style.css', root), 'utf8'),
]);
const js = result.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
if (!html.includes('<!-- exhibit-css -->') || !html.includes('<!-- exhibit-js -->')) {
  throw new Error('展品 HTML 缺少构建插槽');
}
await mkdir(new URL('dist/', root), { recursive: true });
const exhibit = html
  .replace('<!-- exhibit-css -->', () => `<style>${css}</style>`)
  .replace('<!-- exhibit-js -->', () => `<script>${js}</script>`);
await writeFile(new URL('dist/index.html', root), exhibit);
console.log(`dist/index.html  ${(Buffer.byteLength(exhibit) / 1024).toFixed(0)} KiB · 内联资源`);

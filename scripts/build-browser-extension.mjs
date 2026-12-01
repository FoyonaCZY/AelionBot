// Builds the browser extension into browser-extension/dist, a folder Chrome can load unpacked. With --zip <file> it
// also packs that folder, inside a top-level AelionBot-Browser-Extension folder, which is what users download.
import { build } from 'esbuild';
import { zipSync } from 'fflate';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..'),
  source = join(root, 'browser-extension'),
  out = join(source, 'dist'),
  pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  entryPoints: { background: join(source, 'src/background.ts'), popup: join(source, 'src/popup.ts') },
  outdir: out,
  bundle: true,
  format: 'esm',
  target: 'chrome120',
  // Readable output: functions that run in pages are sent as their source, and store reviewers read the code.
  minify: false,
  legalComments: 'none',
  logLevel: 'warning',
});
// The extension carries the app's version: the two are released together.
const manifest = JSON.parse(readFileSync(join(source, 'manifest.json'), 'utf8'));
manifest.version = pkg.version.replace(/[-+].*$/, '');
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
for (const item of ['popup.html', 'popup.css', 'icons', '_locales'])
  cpSync(join(source, item), join(out, item), { recursive: true });

const zipAt = process.argv.indexOf('--zip');
if (zipAt >= 0) {
  const target = resolve(process.argv[zipAt + 1] || '');
  if (!process.argv[zipAt + 1]) throw Error('Usage: build-browser-extension.mjs --zip <file>');
  const files = {};
  const add = (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) add(path);
      else
        files[`AelionBot-Browser-Extension/${relative(out, path).split('\\').join('/')}`] = [
          new Uint8Array(readFileSync(path)),
          // A fixed time keeps the archive the same from build to build.
          { mtime: new Date('2026-01-01T00:00:00Z') },
        ];
    }
  };
  add(out);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, zipSync(files, { level: 9 }));
  console.log(`Browser extension ${manifest.version} packed into ${relative(root, target)}`);
} else console.log(`Browser extension ${manifest.version} built into ${relative(root, out)}`);

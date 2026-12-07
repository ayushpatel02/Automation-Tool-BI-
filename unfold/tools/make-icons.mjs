/**
 * tools/make-icons.mjs — rasterise the app icon from js/ui/logo.js.
 *
 * Run only when the mark changes:
 *   node tools/make-icons.mjs
 *
 * It writes icons/icon-192.png, icon-512.png, icon-512-maskable.png,
 * apple-touch-icon.png (180) and favicon.svg. Those files are committed, so
 * the app itself needs neither this script nor Playwright at runtime — and
 * never fetches an icon from anywhere.
 */

import { writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

import { logoSvg } from '../js/ui/logo.js';

/**
 * Resolve Playwright wherever it happens to live — a local node_modules, a
 * global install, or a path given in PLAYWRIGHT_PATH. This script is a
 * build-time convenience, so it should not demand a particular layout.
 */
async function loadChromium() {
  const require_ = createRequire(import.meta.url);
  const candidates = [
    process.env.PLAYWRIGHT_PATH,
    'playwright',
    'playwright-core',
    '/opt/node-tools/node_modules/playwright/index.js',
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      const mod = require_(candidate);
      if (mod && mod.chromium) return mod.chromium;
    } catch { /* try the next one */ }
  }
  throw new Error(
    'Playwright was not found. Install it (npm i -D playwright) or set PLAYWRIGHT_PATH '
    + 'to its index.js. The committed icons in icons/ mean you only need this when the mark changes.',
  );
}

const chromium = await loadChromium();

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '..');
const iconDir = resolve(root, 'icons');

const TARGETS = [
  { file: 'icon-192.png', size: 192, maskable: false },
  { file: 'icon-512.png', size: 512, maskable: false },
  { file: 'icon-512-maskable.png', size: 512, maskable: true },
  { file: 'apple-touch-icon.png', size: 180, maskable: false },
  { file: 'icon-32.png', size: 32, maskable: false },
];

await mkdir(iconDir, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });

for (const { file, size, maskable } of TARGETS) {
  const svg = logoSvg(size, { maskable });
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<!doctype html><html><body style="margin:0;width:${size}px;height:${size}px;background:transparent">${svg}</body></html>`,
    { waitUntil: 'load' },
  );
  const buffer = await page.screenshot({ omitBackground: true, type: 'png' });
  await writeFile(resolve(iconDir, file), buffer);
  process.stdout.write(`wrote icons/${file} (${size}×${size}, ${buffer.length} bytes)\n`);
}

await browser.close();

// The favicon stays vector: smaller than any PNG and sharp at every size.
await writeFile(resolve(iconDir, 'favicon.svg'), `${logoSvg(128)}\n`, 'utf8');
process.stdout.write('wrote icons/favicon.svg\n');

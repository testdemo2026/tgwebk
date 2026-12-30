import {cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import packageNotices from '../../scripts/package-notices.cjs';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const androidDir = path.resolve(scriptDir, '..');
const rootDir = path.resolve(androidDir, '..');
const targetDir = path.join(androidDir, 'app', 'src', 'main', 'assets', 'web');
const desktopWebDir = path.join(rootDir, 'desktop', 'web');
const distDir = path.join(rootDir, 'dist');

const shouldBuild = process.argv.includes('--build') || (!existsSync(path.join(desktopWebDir, 'index.html')) && !existsSync(path.join(distDir, 'index.html')));

if(shouldBuild) {
  console.log('[sync-web] Building desktop web bundle (includes Guangya & touch CSS)...');
  const build = spawnSync('npm', ['--prefix', 'desktop', 'run', 'build:web'], {
    cwd: rootDir,
    stdio: 'inherit',
    shell: process.platform === 'win32'
  });
  if(build.status !== 0) process.exit(build.status || 1);
}

const sourceDir = existsSync(path.join(desktopWebDir, 'index.html')) ? desktopWebDir : distDir;
console.log(`[sync-web] Copying from ${sourceDir} -> ${targetDir}`);

rmSync(targetDir, {recursive: true, force: true});
mkdirSync(targetDir, {recursive: true});

let copiedFiles = 0;
let skippedMaps = 0;

function copyTree(src, dst) {
  mkdirSync(dst, {recursive: true});
  for(const entry of readdirSync(src, {withFileTypes: true})) {
    if(entry.name.endsWith('.map') || entry.name.endsWith('.log') || entry.name === '__desktop_regression__') {
      skippedMaps++;
      continue;
    }
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if(entry.isDirectory()) copyTree(s, d);
    else if(entry.isFile()) {
      cpSync(s, d);
      copiedFiles++;
    }
  }
}

copyTree(sourceDir, targetDir);
packageNotices(targetDir);

// Patch Android-only CSP to allow our loopback 127.0.0.1 authenticated media proxy (HLS/Range/vault)
// while keeping all external origins blocked. Root index.html remains untouched.
const indexPath = path.join(targetDir, 'index.html');
let html = readFileSync(indexPath, 'utf8');
// Match both root CSP and desktop/vite.config.mjs rewritten media-src (which adds https://tweb-media.invalid)
const cspUpdated = html
  .replace(/img-src\s+'self'([^;]*);/, (m, rest) => rest.includes('http://127.0.0.1:*') ? m : `img-src 'self'${rest} http://127.0.0.1:*;`)
  .replace(/media-src\s+'self'([^;]*);/, (m, rest) => rest.includes('http://127.0.0.1:*') ? m : `media-src 'self'${rest} http://127.0.0.1:*;`);
if(cspUpdated === html) {
  throw new Error('[sync-web] Failed to inject loopback media proxy into CSP');
}
html = cspUpdated;

// Relax Android WebView feature gate so Chrome/WebView 98+ (such as MuMu 12's WebView 101)
// launches directly instead of blocking on CSS-only enhancements (subgrid/text-wrap/color-mix/:has).
// Truly old WebViews (<98 without module workers, structuredClone, lookbehind, or ES2020) still show the prompt.
const gateBefore = html;
html = html
  .replace(/function\(\)\s*\{\s*return cssSupports\('grid-template-columns', 'subgrid'\);\s*\}/, 'function() { return true; }')
  .replace(/function\(\)\s*\{\s*return cssSupports\('text-wrap', 'nowrap'\);\s*\}/, 'function() { return true; }')
  .replace(/function\(\)\s*\{\s*return cssSupports\('color', 'color-mix\(in srgb, red, blue\)'\);\s*\}/, 'function() { return true; }')
  .replace(/function\(\)\s*\{\s*return CSS\.supports\('selector\(:has\(a\)\)'\);\s*\}/, 'function() { return true; }');
if(html === gateBefore) {
  throw new Error('[sync-web] Failed to relax Android WebView CSS-only compatibility checks');
}

// Ensure mobile-web-app-capable and viewport-fit=cover remain present
if(!html.includes('viewport-fit=cover')) {
  html = html.replace('</head>', '<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover"></head>');
}
writeFileSync(indexPath, html, 'utf8');

const indexSize = statSync(indexPath).size;
console.log(`[sync-web] Done: ${copiedFiles} files copied, ${skippedMaps} map/log files skipped, index.html=${indexSize} bytes`);

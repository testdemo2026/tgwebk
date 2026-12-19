const {spawnSync} = require('node:child_process');
const {cpSync, mkdirSync, existsSync} = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'desktop/web');
function run(args) {
  // Use the npm CLI directly; no shell interpolation of workspace paths.
  const result = spawnSync(process.execPath, [process.env.npm_execpath, ...args], {cwd: root, stdio: 'inherit'});
  if(result.status !== 0) process.exit(result.status || 1);
}

if(!process.env.npm_execpath) throw new Error('Run this script with npm run build:web');
// npm exec resolves the checkout's own Vite. Keep all upstream build configuration intact.
run(['exec', '--', 'vite', 'build', '--config', path.join(root, 'desktop/vite.config.mjs'), '--outDir', output]);
// Upstream deliberately does not copy public/: its production server layers it under dist/.
// Merge it into the desktop payload without overwriting freshly built entry points.
if(!existsSync(path.join(output, 'index.html'))) throw new Error('Vite did not produce index.html');
mkdirSync(output, {recursive: true});
const publicDir = path.join(root, 'public');
cpSync(publicDir, output, {
  recursive: true, force: false, errorOnExist: false,
  // Skip the upstream site's hashed bundles. Vite just emitted the desktop versions.
  filter: source => !source.endsWith('.map') &&
    !(path.dirname(source) === publicDir && /-[\w-]{8}\.(js|css)$/.test(source))
});
const checked = spawnSync(process.execPath, [path.join(root, 'scripts/check-bundle-mangling.mjs'), output], {cwd: root, stdio: 'inherit'});
if(checked.status !== 0) process.exit(checked.status || 1);

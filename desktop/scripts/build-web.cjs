const {spawnSync} = require('node:child_process');
const {loadEnv} = require('vite');
const {copyDesktopAssets} = require('./public-assets.cjs');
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
copyDesktopAssets(path.join(root, 'public'), output, loadEnv('production', root, 'VITE_VERSION').VITE_VERSION);
const checked = spawnSync(process.execPath, [path.join(root, 'scripts/check-bundle-mangling.mjs'), output], {cwd: root, stdio: 'inherit'});
if(checked.status !== 0) process.exit(checked.status || 1);

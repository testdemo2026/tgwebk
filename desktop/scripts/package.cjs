const {spawnSync} = require('node:child_process');
const path = require('node:path');

// Resolve (and, on first use, download) the pinned runtime once. Reuse it for packaging.
const electronDist = path.dirname(require('electron'));
const result = spawnSync(process.execPath, [
  require.resolve('electron-builder/cli.js'),
  '--config.electronDist=' + electronDist,
  '--publish', 'never',
  '--win', '--dir'
], {cwd: path.resolve(__dirname, '..'), stdio: 'inherit'});
if(result.error) console.error(result.error);
if(result.status !== 0) process.exit(result.status ?? 1);
const folder = spawnSync('powershell.exe', [
  '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'build-folder.ps1'),
  ...(process.argv.includes('--zip') ? ['-Zip'] : [])
], {stdio: 'inherit'});
if(folder.error) console.error(folder.error);
process.exitCode = folder.status ?? 1;

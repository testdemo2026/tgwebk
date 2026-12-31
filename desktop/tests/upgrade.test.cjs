const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync, spawnSync} = require('node:child_process');
const {copyFileSync, mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync, unlinkSync} = require('node:fs');
const {join, resolve} = require('node:path');
const {tmpdir} = require('node:os');

function fixture(t) {
  // Hosted Windows runners can expose TEMP through an 8.3 alias. Use the
  // canonical directory identity that PowerShell and NTFS junctions return.
  const dir = realpathSync.native(mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'tgwebk-upgrade-')));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  return dir;
}

test('offline migration, fail-closed cleanup and junction relocation', {skip: process.platform !== 'win32'}, t => {
  const cwd = fixture(t);
  const result = spawnSync('pwsh', ['-NoProfile', '-File', join(__dirname, 'upgrade.ps1'), cwd],
    {cwd, encoding: 'utf8', windowsHide: true});
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.equal(result.stdout.match(/PASS /g)?.length, 14);
});

test('forced additions and private data deleted in a later outgoing commit are blocked', t => {
  const cwd = fixture(t);
  const git = (...args) => execFileSync('git', args, {cwd, encoding: 'utf8'}).trim();
  const check = (code, ...args) => spawnSync(process.execPath, ['-e', code, resolve(__dirname, '../scripts/private-files.cjs'), ...args],
    {cwd, windowsHide: true, encoding: 'utf8'});
  git('init', '--quiet');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 'fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  writeFileSync(join(cwd, '.gitignore'), 'desktop/release/\nandroid/release/\n.env.local\n');
  git('add', '.gitignore');
  git('commit', '-qm', 'clean');
  const base = git('rev-parse', 'HEAD');
  const guard = 'require(process.argv[1]).guard()';
  assert.equal(check(guard).status, 0);
  mkdirSync(join(cwd, 'desktop/scripts'), {recursive: true});
  const script = 'desktop/scripts/private-files.cjs';
  copyFileSync(resolve(__dirname, '../scripts/private-files.cjs'), join(cwd, script));
  execFileSync(process.execPath, [script, 'install'], {cwd});
  const bare = fixture(t);
  git('init', '--bare', '--quiet', bare);
  git('remote', 'add', 'origin', bare);
  git('push', '--quiet', 'origin', 'HEAD:refs/heads/main');
  const name = 'desktop/release/old/Login/demo';
  mkdirSync(join(cwd, name, '..'), {recursive: true});
  writeFileSync(join(cwd, name), 'synthetic');
  git('add', '-f', name);
  assert.notEqual(check(guard).status, 0);
  assert.notEqual(spawnSync('git', ['commit', '-qm', 'private'], {cwd}).status, 0);
  // Simulate receiving a bad commit made on a machine without the local hooks.
  git('commit', '--no-verify', '-qm', 'private');
  unlinkSync(join(cwd, name));
  git('commit', '-qam', 'removed');
  const outgoing = 'require(process.argv[1]).checkCommits(process.argv[2],process.argv[3])';
  assert.equal(check(outgoing, base, base).status, 0);
  assert.notEqual(check(outgoing, base, git('rev-parse', 'HEAD')).status, 0);
  assert.notEqual(spawnSync('git', ['push', '--quiet', 'origin', 'HEAD:refs/heads/main'], {cwd}).status, 0);
  assert.equal(git('--git-dir', bare, 'rev-parse', 'refs/heads/main'), base);
  writeFileSync(join(cwd, 'ordinary.txt'), 'ghp_' + 'x'.repeat(40));
  git('add', 'ordinary.txt');
  assert.notEqual(check(guard).status, 0);
});

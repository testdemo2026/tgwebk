import {execFileSync, spawnSync} from 'node:child_process';
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';

test('checks untracked files, staged code and increases over the base tree', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'tweb-diff-'));
  t.after(() => rmSync(cwd, {recursive: true, force: true}));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=false', ...args], {cwd});
  const script = resolve('scripts/oxlint/check-additions.mjs');
  const dir = join(cwd, 'src/components');
  mkdirSync(dir, {recursive: true});
  const legacy = 'import \'./legacy\';\n';
  const old = join(dir, 'old.ts');
  const file = join(dir, 'new.ts');
  writeFileSync(old, legacy);
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const check = (reason) => {
    const {status, stderr} = spawnSync(process.execPath, [script], {cwd, encoding: 'utf8'});
    assert.equal(status, reason ? 1 : 0, stderr);
    if(reason) assert.match(stderr, reason);
  };
  for(const [source, message] of [
    ['export * from \'./feature\';', /tsconfig alias/],
    ['import(\'../lib/feature\');', /tsconfig alias/],
    ['import type {User} from \'@/layer.d.ts\';', /@layer/],
    ['import \'@lib/appImManager\';', /hotReloadGuard/],
    ['export {default} from \'@/lib/appDialogsManager\';', /hotReloadGuard/],
    ['import(\'@components/solidJsTabs/tabs\');', /hotReloadGuard/],
    ['// oxlint-disable-next-line no-console', /-- reason/]
  ]) {
    writeFileSync(file, source);
    check(message);
  }
  writeFileSync(file, 'export type {Tab} from \'@components/solidJsTabs/tabs\';\nimport type {User} from \'@layer\';\n// oxlint-disable no-console -- local tracing\n');
  writeFileSync(old, legacy + '\n');
  check();
  writeFileSync(old, legacy.repeat(2));
  git('add', '.');
  check(/tsconfig alias/);
});

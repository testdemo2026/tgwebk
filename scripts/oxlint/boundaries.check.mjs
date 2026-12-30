import {spawnSync} from 'node:child_process';
import {readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const config = JSON.parse(readFileSync('.oxlintrc.json', 'utf8'));
const plugin = config.jsPlugins.find(({name}) => name === 'tweb');
const cli = resolve('node_modules/oxlint/bin/oxlint');

function lint(t, cwd, files) {
  const path = join(cwd, '.oxlint-' + randomUUID() + '.json');
  t.after(() => rmSync(path, {force: true}));
  writeFileSync(path, JSON.stringify({
    categories: config.categories,
    ignorePatterns: config.ignorePatterns,
    jsPlugins: [{...plugin, specifier: resolve(plugin.specifier)}],
    overrides: config.overrides.filter(({rules}) => rules['tweb/boundaries'])
    .map(({files, rules}) => ({files, rules: {'tweb/boundaries': rules['tweb/boundaries']}}))
  }));
  const result = spawnSync(process.execPath, [cli, '-c', path, '-f', 'json', ...files], {cwd, encoding: 'utf8'});
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  return {status: result.status, output, ...JSON.parse(result.stdout)};
}

test('source boundaries', (t) => {
  const {status, output, number_of_files: count} = lint(t, process.cwd(), ['src']);
  assert.equal(status, 0, output);
  assert.ok(count > 1000, output);
});

test('reports each violation with its replacement and permits the corresponding APIs', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'tweb-mutations-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const fixtures = {
    'components/example.tsx': [
      ['import {useState} from \'react\';', 'solid-js'],
      ['await import(\'react-dom/client\');', 'solid-js'],
      ['managers.apiManager.invokeApi(\'help.getConfig\');', 'domain method'],
      ['managers.apiManager[\'invokeApiSingleProcess\']({});', 'domain method'],
      ['navigator.mediaDevices.getUserMedia({video: true});', 'getStream'],
      ['const {invokeApi: call} = managers.apiManager;', 'domain method'],
      ['const {getUserMedia: direct} = navigator.mediaDevices;', 'getStream'],
      ['const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);', 'getStream'],
      ['invokeApiSingle(options);', 'domain method'],
      ['const {invokeApiArgs} = event;'],
      ['managers.appChatsManager.getChat(id);'],
      ['if(navigator.mediaDevices?.getUserMedia) getStream({video: true});']
    ],
    'components/popupSandbox/stories/sample.ts': [
      ['import popup from \'@components/popups/peer\';', 'open(ctx)'],
      ['import type {Options} from \'@components/popups/peer\';'],
      ['const open = async() => import(\'@components/popups/peer\');']
    ],
    'helpers/hotRegistry.ts': [
      ['import value from \'@helpers/value\';', 'hotModule'],
      ['import.meta.hot.accept();', 'hotModule'],
      ['setTimeout(fn);', 'hotEffect']
    ],
    'lib/calls/helpers/getStream.ts': [['navigator.mediaDevices.getUserMedia({audio: true});']],
    'lib/appManagers/feature.ts': [['this.apiManager.invokeApi(\'help.getConfig\');']],
    'tests/mock.ts': [['navigator.mediaDevices.getUserMedia();']]
  };
  for(const [file, lines] of Object.entries(fixtures)) {
    const path = join(dir, 'src', file);
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, lines.map(([line]) => line).join('\n') + '\n');
  }
  const {status, output, diagnostics} = lint(t, dir, ['src']);
  assert.equal(status, 1, output);
  for(const [file, lines] of Object.entries(fixtures)) {
    lines.forEach(([, replacement], i) => {
      const found = diagnostics.filter(({filename, labels}) => filename.replaceAll('\\', '/').endsWith(file) && labels[0].span.line === i + 1);
      assert.equal(found.length, replacement ? 1 : 0, file + ':' + (i + 1) + '\n' + output);
      if(replacement) assert.ok(found[0].message.includes(replacement), output);
    });
  }
});

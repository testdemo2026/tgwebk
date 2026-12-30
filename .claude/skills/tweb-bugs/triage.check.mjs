import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';

function run(mode, input, error, ...args) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL('triage.mjs', import.meta.url)), mode, ...args], {
    input: JSON.stringify(input), encoding: 'utf8'
  });
  assert.equal(result.status, error ? 1 : 0, result.stderr);
  if(error) assert.match(result.stderr, error);
  else return JSON.parse(result.stdout);
}

test('normalizes paginated issues and filters PRs and features', () => {
  run('github', [{}], /issue pages/);
  const issues = run('github', [[{pull_request: {}}, {labels: [{name: 'feature'}]}], [
    {number: 23, body: '## Device\nWeb\n## To reproduce\nReload', reactions: {'+1': 3, heart: 2}},
    {number: 24, body: '**To Reproduce**\r\nOpen\r\n**Desktop (please complete):**\r\nFirefox'}
  ]]);
  assert.deepEqual(issues.map((issue) => issue.id), ['github-23', 'github-24']);
  assert.equal(issues[1].device_info, 'Firefox');
  assert.equal(issues[1].steps_to_reproduce, 'Open');
  assert.equal(issues[0].votes.up, 5);
  assert.equal(issues[0].device_info, 'Web');
  assert.equal(issues[0].steps_to_reproduce, 'Reload');
});

test('sorts by weighted severity and checks score inputs', () => {
  const row = (n) => ({severity: n, repro_prob: n, breadth: n, community: n, age: n, regression: n, data_loss: n, clear_repro: n});
  for(const bad of [{}, row(0), row(11), row('5')]) run('score', [bad], /Supply severity/);
  const result = run('score', [...[1, 4, 6, 8, 10].map(row), {...row(1), severity: 8}]);
  assert.deepEqual(result.map(({score}) => score), [10, 8, 6, 4, 2.5, 1]);
  assert.deepEqual(result.map(({priority}) => priority), ['Critical', 'Critical', 'High', 'Medium', 'Low', 'Low']);
});

test('groups distinct bug numbers with a specific diagnosis', () => {
  run('duplicates', [{n: 1, rp: '', cat: 'other'}], /diagnosis/);
  const schema = run('schema', []);
  assert.ok(schema.categories.includes('video-playback'));
  for(const rp of ['Insufficient information', 'word '.repeat(16)]) {
    run('duplicates', [{n: 2, rp, cat: 'other'}], /5 to 15/);
  }
  for(const cat of ['Downloads', 'Video', 'Message input', 'Unknown']) {
    run('duplicates', [{n: 3, rp: 'File downloads fail to save', cat}], /category/);
  }
  run('duplicates', [{n: 7, ...schema.vague, cat: 'calls'}], /other for vague/);
  const data = ['Bad input loses the caret', 'bad input loses the caret ', 'the audio track is missing', 'report too vague to determine root cause', 'report too vague to determine root cause']
  .map((rp, n) => ({rp, n, cat: 'other'}));
  assert.deepEqual(run('duplicates', [data, data]), {'bad input loses the caret': data.slice(0, 2)});
});

test('uses graph evidence and leaves unmatched issues unassigned', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'triage-'));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const path = join(dir, 'graph.json');
  writeFileSync(path, JSON.stringify({nodes: [
    {community: 0, label: 'File Download', source_file: 'media.ts'},
    {community: 1, label: 'Files'},
    {community: 0, label: 'Download', source_file: 'media.ts'}
  ]}));
  run('communities', [{id: 1, keywords: ['one']}], /3 to 8 keywords/, path);
  const [a, b] = run('communities', [
    {id: 1, keywords: ['FILE', 'download', 'media']},
    {id: 2, keywords: ['reply', 'send', 'chat']}
  ], null, path, join(dir, 'labels.json'));
  assert.equal(a.graph_root.primary_community.id, 0);
  assert.deepEqual(a.graph_root.primary_community.key_files, ['media.ts']);
  assert.equal(a.graph_root.related_communities[0].id, 1);
  assert.equal(b.graph_root, null);
});

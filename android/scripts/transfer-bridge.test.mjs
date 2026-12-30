import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';

const source = readFileSync(new URL('../app/src/main/java/org/tweb/android/WebBridge.kt', import.meta.url), 'utf8');
const script = source.split('String = """')[1].split('""".trimIndent()')[0];

function bridge(fetch, error = false) {
  const calls = [];
  const window = {
    $JS_NAME: {
      invoke(id, method, json) {
        calls.push([method, JSON.parse(json)]);
        window.__twebResolve(id, !error, error ? '{"error":"Failed"}' : '{}');
      }
    }
  };
  runInNewContext(script, {window, document: {addEventListener() {}}, Blob, btoa, fetch});
  return {calls, send: bytes => window.guangya('test', {action: 'step'}, bytes)};
}

test('the binary bridge snapshots only the supplied byte range as a Blob', async() => {
  let body;
  const {send, calls} = bridge(async(_, request) => {
    body = request.body;
    return {ok: true, json: async() => ({id: 'chunk'})};
  });
  const bytes = Uint8Array.of(1, 2, 3, 4);
  const pending = send(bytes.subarray(1, 3));
  bytes.fill(0);
  await pending;
  assert.ok(body instanceof Blob);
  assert.deepEqual(new Uint8Array(await body.arrayBuffer()), Uint8Array.of(2, 3));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1]._bytesId, 'chunk');
});

test('a rejected native step is never submitted a second time', async() => {
  const {send, calls} = bridge(async() => ({ok: true, json: async() => ({id: 'chunk'})}), true);
  await assert.rejects(send(Uint8Array.of(1)), /Failed/);
  assert.equal(calls.length, 1);
});

test('yt-dlp transfer reads use the Android binary bridge without exposing paths', async() => {
  const window = {$JS_NAME: {invoke(id, method, json) {
    assert.equal(method, 'ytdlp');
    assert.deepEqual(JSON.parse(json), {op: 'transfer', id: 'task', command: {action: 'read', offset: 0, length: 2}});
    window.__twebResolve(id, true, JSON.stringify({ready: false, _bytesUrl: 'test-buffer'}));
  }}};
  const fetch = async url => {
    assert.equal(url, 'test-buffer');
    return {ok: true, arrayBuffer: async() => Uint8Array.of(3, 4).buffer};
  };
  runInNewContext(script, {window, document: {addEventListener() {}}, Blob, btoa, fetch});
  const result = await window.desktopYtDlp.transfer('task', {action: 'read', offset: 0, length: 2});
  assert.deepEqual([...result.bytes], [3, 4]);
  assert.equal(result.ready, false);
  assert.equal(result._bytesUrl, undefined);
});

test('a failed loopback request can still fall back before submission', async() => {
  const {send, calls} = bridge(async() => ({ok: false}));
  await send(Uint8Array.of(1, 2, 3));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1].bytes, 'AQID');
});

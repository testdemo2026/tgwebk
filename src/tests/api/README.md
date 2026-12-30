# MTProto API tests (Node.js harness)

This folder contains a Vitest harness that boots the worker-side MTProto stack
in Node so you can call `apiManager.invokeApi(...)` from a test.

The live Bot API fixture used to exercise Ephemeral Messages is documented in
[`../fixtures/ephemeralBot/README.md`](../fixtures/ephemeralBot/README.md).

There is no auth flow in Node — you log in once in the browser, export the
auth keys, and feed them to the harness as a JSON seed.

## Prerequisites

1. `VITE_API_ID` / `VITE_API_HASH` in `.env.local` at the repo root
   (Vitest reads `.env*` via Vite). Without these the harness throws.

2. A seed JSON file with auth keys for the account you want to drive.

## Producing a seed

Use a dedicated test account at `https://web.telegram.org/k/?test=1`. Verify the account and DC before exporting. The output grants access to the session. Keep it local and out of logs, screenshots and chat. In DevTools, run

```js
(async () => {
  if (new URLSearchParams(location.search).get('test') !== '1') throw Error('Expected test DC');
  const prefix = 't_';
  const get = (k) => { try { return JSON.parse(localStorage.getItem(prefix + k)); } catch { return localStorage.getItem(prefix + k); } };
  const acc = get('account1') || {};
  const dcId = acc.dcId;
  const authKeys = {};
  for (let i = 1; i <= 5; i++) {
    const key = acc[`dc${i}_auth_key`] || get(`dc${i}_auth_key`);
    const salt = acc[`dc${i}_server_salt`] || get(`dc${i}_server_salt`);
    if (key && salt) authKeys[i] = { key, salt };
  }
  const seed = {
    isTest: 1,
    userId: Number(acc.userId),
    dcId,
    authKeys,
    timeOffset: get('server_time_offset')
  };
  console.log(JSON.stringify(seed, null, 2));
})();
```

Save the output locally under `tmp/`, for example `tmp/test-dc.json`. Keep production and test seeds separate. The preview launcher uses `isTest` to choose the DC.

## Running

Run a single read-only test against the test DC from the repository root.

```bash
TG_API_PROD_DC=0 TG_API_TEST=1 TG_API_SEED=./tmp/test-dc.json pnpm exec vitest run src/tests/api/getDialogs.test.ts
```

Check each test's enable flag, `testDc` argument and RPCs before running it. Some tests hard-code `testDc: false`. Others use `TG_API_PROD_DC` or the seed. Enabling the entire folder can reach production or change account state. See the [authorization rules](../../../AGENTS.md) before any live writes.

## Writing your own test

```ts
import {createTestClient} from './harness';

const client = await createTestClient({ seed, testDc: true });
const result = await client.apiManager.invokeApi('users.getFullUser', {
  id: { _: 'inputUserSelf' }
});
```

`client.managers` is the same registry the SharedWorker hands to the UI —
use `appMessagesManager`, `appUsersManager`, etc. directly.

## Caveats

- `fake-indexeddb` is in-memory only; storage is reset every test run.
- File downloads, CacheStorage and BroadcastChannel are stubbed — anything
  that exercises media or cross-tab sync is out of scope.
- Crypto runs inline on the event loop, not in `worker_threads`. Heavy auth
  flows can block the main thread briefly.

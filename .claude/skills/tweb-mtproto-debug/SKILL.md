---
name: tweb-mtproto-debug
description: Debug message, unread and forum state using synthetic or authorized live MTProto tests.
---

## Setup

Read [the API harness guide](../../../src/tests/api/README.md) for credentials, seed format and DC selection. Start with synthetic state. Check each test’s RPCs and `testDc` argument before running it. Even tests with stubbed reads may initialize a live client.

Use a second seed only for dual-account cases. Check locally that the users differ and both seeds match the intended environment. Never print their IDs or keys. Follow [AGENTS.md](../../../AGENTS.md) for authorization and cleanup.

Use `src/tests/api/unreadRace.test.ts` as a reference for the race. It sets `testDc: false`. Stub read RPCs, assert local counters and settle all pending reads in finally. Remove temporary tracing. Only verify server effects with permission. Follow serverVerify.test.ts and serverVerifyBotforum.test.ts. Preload both self users, resolve B by username, trace receiver calls, re-fetch the server dialog independently and clean up in finally. Only the creator deletes the scratch chat. The other account clears its history without revoking.

Capture mention state before local mutation. Verify both local and server counters after reload. A service update can overtake the sent message, so locate the real mention in history. Use local mids including encoded thread references. Preserve newer local reads on stale snapshots, even when suppressing a redundant server read. Check parent and topic counters for both forums and bot forums. Use an account with existing bot topics and pass the forum peer to applyDialogs.

## Standard env vars

| Var | Meaning |
|---|---|
| `TG_API_TEST=1` | Enable single-account cases that use this flag. |
| `TG_API_E2E=1` | Enable any gated dual-account e2e test. |
| `TG_API_PROD_DC=1` | Select production only in tests that consult this flag. |
| `TG_API_SEED=./tmp/seed.json` | Path to account A seed. |
| `TG_API_SEED_B=./tmp/seed-b.json` | Path to account B seed (e2e only). |
| `TG_API_PRINT=1` | May print private dialog data. Leave off for live accounts. |
| `TG_API_DEBUG=1` | Harness step-timing logs in `harness.ts:createTestClient`. |

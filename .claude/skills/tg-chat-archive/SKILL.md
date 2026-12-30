---
name: tg-chat-archive
description: Archive or sync Telegram history. Consult the local index before answering questions about a chat and refresh stale data.
---

Keep READ_ONLY_METHODS in src/tests/api/chatArchive.test.ts strictly read-only. Preserve logout blocking. Show sent and blocked API counts on request. Keep private archives outside Git. Start from ~/.claude/tg-archive/INDEX.md and use --dir for a separate account or test.

## Running it

```bash
bash .claude/skills/tg-chat-archive/archive.sh <peer> [--dry] [--full] [--since YYYY-MM-DD|all] [--max N] [--dir PATH] [--master SEED] [--seed SEED]
```

`<peer>` takes whatever the user gives you:

| Form | Example | Meaning |
|---|---|---|
| Bot API channel id | `-1001234567890` | supergroup / channel |
| negative id | `-1234567890` | tweb URL hash (`web.telegram.org/k/#-1234567890`) or a basic group — both are tried |
| positive id | `777000` | private chat with a user or bot |
| username / link | `@name`, `t.me/name`, `https://t.me/c/1234567890/55` | public chat, or a private channel post link |
| `me` | `me` | Saved Messages |

A numeric id is looked up in the account's dialog list (main list + archive
folder); a chat you are not in can only be reached by its @username or link.
After the first run the access hash is cached in `meta.json`, so later runs
skip the lookup.

Workflow:

1. **Confirm the chat first**: `--dry` resolves it and prints title, type,
   ids and the server's message count, writing nothing. Show that to the user
   if there is any doubt that it is the right chat.
2. **Archive**: the same command without `--dry`. Progress is printed every
   1000 messages; the last line says whether history is `complete` or
   `older history pending below #N`.
3. **Big chats**: one run backfills at most `--max` older messages (default
   50 000; a page is 100 messages at ~3 pages/s, so 50 000 ≈ 3–5 minutes).
   Run again to continue — progress is checkpointed every 5 000 messages, so
   even a killed run resumes where it stopped. For a chat with hundreds of
   thousands of messages, tell the user the size (from `--dry`) before starting.
4. **A period only** ("с начала года", "за последний месяц"): `--since
   2026-01-01` keeps nothing older than that local midnight and stops the
   backfill there; `complete` then means "complete since that day" (INDEX.md
   shows `since 2026-01-01`). The boundary is remembered, so later plain runs
   keep it; a run with an earlier `--since` fetches the missing stretch, and
   `--since all` lifts it and backfills to the start of the chat.
5. **Updating**: rerun the plain command. It reads everything new since the
   last sync plus the newest 200 messages again. A message read again keeps
   its stored record — and its done mark — unless its edit timestamp
   (`editTs`, hidden edits included) moved; then the new content replaces the
   old one and the mark stays, reading as stale (`✔?`). Views, reactions and
   `pinned` are refreshed either way. A record stored empty (no text, media or
   service line) takes the fresh content too — the archiver learned to read
   that kind of message since — and its mark stays fresh.
6. **`--full`** rereads the whole history (down to `since`, if set): catches edits of old messages and
   marks messages deleted on the server with `"deleted": true` (kept, never
   dropped — it is an archive). Only a run that reaches the start of the chat
   marks deletions. Run it once after the archiver learns a new kind of
   message, so the old empty records of that kind fill in.

A run ends with `[tg-archive] done: …` (or `dry run — nothing written`); if
that line is missing the script exits 1 and prints the path of the full vitest
log.

## Private by default

Archived chats are private. Their names, ids, members and contents — and what
was done because of them — never go into anything tracked or published: commit
messages, code comments, tests, docs, PRs. Describe a change by the API behaviour
or by the public reference clients instead. Reports built from an archive stay in
gitignored `tmp/`.

## Answering a question about a chat

The user asks about content ("что было в группе X", "кто предлагал Y"),
usually by title, not by id:

1. Read `~/.claude/tg-archive/INDEX.md` and match the chat by title, id or
   @username.
2. Refresh it before answering: `bash .claude/skills/tg-chat-archive/archive.sh
   <its Bot API id from INDEX>` with no flags — the account session and the
   `since` boundary come from its `meta.json`. It takes ~10 s and only reads.
3. Search and read as below; cite message ids and dates in the answer.
4. A chat missing from INDEX is not archived — say so and offer to archive it
   (you need its id or link, and which account is in it).

## Marking messages done

When what a message asks for is dealt with — implemented, verified, answered —
mark it, so a later session does not check it again:

```bash
bash .claude/skills/tg-chat-archive/mark.sh <chat> <id>[,<id>…]… --note "what was done / where"
bash .claude/skills/tg-chat-archive/mark.sh <chat> --list      # what is marked; ✔? = edited since
bash .claude/skills/tg-chat-archive/mark.sh <chat> <id> --undo
```

`<chat>` is the folder key (`chat1234567890`), the Bot API or tweb id, the
@username or a piece of the title. It is offline — it edits `messages.jsonl` and
regenerates the transcript, nothing else — and a sync running at the same time
keeps the marks (it takes them from disk when it writes).

- Mark only what is fully dealt with. A message that asks for two things of
  which one is done stays unmarked; say in the answer which half is open.
- The note says what was done and where (commit, file, "verified live"), short.
- A mark remembers the message's edit timestamp. If the message is edited
  later the transcript shows `✔?` and `--list` says "edited since it was
  marked": read it again, it may ask for more now.
- Questions and discussion that were settled can be marked too, with the
  answer or the decision as the note.

When the user asks what is left to do from a chat, skip `✔` messages and
re-check `✔?` ones.

## Reading the archive

Search first. Read only the relevant monthly transcript windows or filter messages.jsonl by message ID, replyTo, author or date. Check the time zone in meta.json. A ✔? marks a message edited since completion and needs another look.

## Accounts and sessions

The archive reads with the tweb test account from `tmp/seed.json` (user
`1095618548`) by default — it can only see chats that account can see.

The script never uses a seed directly: on first use it mints a session of its
own, `tmp/preview-sessions/tg-archive-<userId>.json`, through the same
`previewAuth` login that `start-preview.sh` uses for previews, and reuses it
afterwards. A key shared with a live browser tab answers `AUTH_KEY_DUPLICATED`
and would log both out, which is why it gets its own.

- Mint failed with `AUTH_KEY_DUPLICATED`: the master seed is held by a live
  tab. Mint from another session of the same account:
  `--master seed-preview.json` or `--master preview-sessions/<idle-id>.json`.
- The chat is on account B: `--master seed-b.json` (mints
  `tg-archive-2016154282.json`).
- The chat is on any other account (e.g. the user's personal one): minting
  only works for the seed accounts (it reads the login code from their
  service chat and knows their cloud password). Ask the user for a seed of a
  session that **no open tab is using**, and pass it with `--seed <path>`. The
  DevTools export snippet is in `src/tests/api/README.md`. Store it under
  `tmp/` (gitignored), never in the repo or in the archive.

Each chat's `meta.json` records the session it was read with (`seed`), and
later runs reuse it on their own — only the first run of a chat needs
`--seed` / `--master`.

One archive folder belongs to one account: ids of private chats and basic
groups are per account, so a second account refuses to write into it (use
`--dir`).

## After archiving a new chat

- Tell the user the folder, the message count and whether it is complete.
- Keep the memory pointer current: the memory file `tg-chat-archive` says the
  archive exists and where. Do not copy chat contents into memory — memory
  holds the pointer, the archive holds the messages.

## Not covered

- Media files (photos, voice, documents) — only their description. Downloads are stubbed in the Node harness.
- Deletions and old edits are noticed only by `--full`.
- Comments under channel posts live in the linked discussion group — archive that group separately.
- Secret chats (end-to-end encrypted, device-bound) are not reachable at all.

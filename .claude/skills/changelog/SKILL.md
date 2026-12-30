---
name: changelog
description: Draft English, Russian and Chinese release notes before each Build or version bump or on request.
user-invocable: true
---

Update `### Unreleased` in `CHANGELOG.md`, `CHANGELOG_ru.md` and `CHANGELOG_zh.md` for readers of the app and channel. The short in-app message must make sense with only the headlines, leads and final post link.

- **Headlines** are `#### <emoji> <name>` headings: at most 6, the features
  most people will care about. The paragraph right under one is its **lead**:
  one sentence, at most 160 characters, only plain text, **bold** and links.
  "✈️ **Name.** Lead" is that headline's line in the app's message.
- **Everything else** — more text under a headline, headings without an emoji,
  lists, clips — is the post's only. Keep what is in sight short: a sentence
  or two under a headline, and a long list folded into groups of a few lines,
  each `<details><summary>Group</summary>` … `</details>` (blank lines inside
  around the list), closed until tapped.
- **The last line** is the link to the post, added once it is out. Only the
  app's message shows it.
- **Clips** are `<!-- video: <file> "<caption>" -->` lines, which GitHub does
  not show. The file goes in `tmp/changelog-clips/`. A clip not recorded yet is
  a placeholder in the draft.
- **Animated emoji** in the post: a line
  `<!-- animated emoji: 🎨 5431456208487716895, 👥 5372926953978341366 -->`
  anywhere in the section turns every such emoji of the post into that custom
  emoji (one of an emoji, like ❤ of ❤️‍🔥, is left alone); GitHub and the app's
  message keep the plain ones. Take the animated twin from the
  [Animated Emoji](https://t.me/addemoji/RestrictedEmoji) set, and choose a
  headline's emoji among those it has. A bot may put custom emoji only in a
  private chat or a group, when its owner has Premium: in a channel they arrive
  plain, and the draft script says how many were kept.
- **The Markdown is the rich message's**: `**bold**`, `*italic*`,
  `[text](link)`, lists, `---`. Never `__`: it is bold in the post and italic
  in the app.
- Headings are raised by two levels in the post (`####` becomes `##`), so a
  sub-heading under a headline is `#####`.

## Editorial checks

Write the whole section as one post. Merge related changes and remove reversions. Use names from the app in each language, natural Russian and «Вы». Explain visible actions and effects, including speed. Pick recognizable failures for fixes. Leave out code, metrics, issue links, opt-in features, test-only features and developer tools. Verify defaults in the diff. Include only publicly announced Telegram features. Link public announcements and never disclose private sources.

## Steps

1. **Find what is new.** The last commit that changed `CHANGELOG.md`
   (`git log -1 --format=%h -- CHANGELOG.md`) is where the section was last
   brought up to date. If that commit only fixed an older section, take the
   one before it. Read what came after:
   `git log --no-merges --reverse --format='%h %s%n%b' <that>..HEAD`.
2. **Sort the commits.** A commit is a candidate when people can see the change
   by default. Skip tests, tooling, previews, the import graph budget, docs,
   skills, everything behind a flag, and refactors that change nothing people
   see.
3. **Write the section.** Add `### Unreleased` at the very top if it is not
   there yet.
4. Run `pnpm exec vitest run src/tests/changelog.test.ts`. Preview each language locally with `node scripts/changelog-draft.mjs --dry-run --lang <en|ru|zh>`. Check headline order, translations and the short in-app message.
5. Include all three drafts in an authorized Web K Build commit. The generator skips Unreleased. Never edit `public/changelogs/` by hand.

## Releasing a version

- The user chooses the version. Only a change to `VITE_VERSION` triggers a new in-app notice. Check the diff since the last draft, including changes to translations.
- Use only dedicated demonstration accounts for clips. Keep private chats and account details out of every frame. Review transitions before including files from `tmp/changelog-clips/`.
- Without `--dry-run`, the draft command sends or edits real messages. Obtain confirmation first. A rerun edits the existing draft, `--new` sends another. Copy approved edits back to the source files. Only the user publishes. Before a version bump, end each section with a verified `[title](https://t.me/channel/123)` post link. `releaseChangelog` rejects a missing link.
- For an authorized release, `node build.js <version>` can deploy via `ssh.json`. If configured, leave that step to the user. The script changes version files and changelogs **before** tests run. If it fails, inspect the diff and undo only its version changes before retrying.
- If delivery changed, verify on a test account that upgrading shows one notice, reading clears the unread count and reloading does not resend it.

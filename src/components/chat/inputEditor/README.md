# Composer contracts

Mount attachPlainMessageEditor for fields carrying entities. Keep line breaks controlled by the field, available formatting by the mounted schema and paste by the link whitelist. Use editor-aware readers for counts and drafts. Keep plain strings on their own paste path. Keep document state in ProseMirror and replacements behind the controller. Preserve standalone use without ChatInput.

## Contracts that must survive changes

- The final empty paragraph is a technical placeholder. It is excluded from
  serialization. Enter inserts one newline; the configured send shortcut
  determines whether plain Enter or Shift+Enter edits the document.
- A newline is a hard break inside the paragraph, the second one too. A
  paragraph boundary is a line break to every app and to the text's plain form
  (lines load as paragraphs, paragraphs join with one `\n`), so splitting on an
  empty line would lose it. In a message both look the same: adjacent
  paragraphs sit as lines and an empty one is an empty line (`.RichMessage` in
  `instantView.module.scss`).
- Backspace after media enters its caption. An authored empty paragraph is
  removed; the technical final placeholder remains. Keyboard, `beforeinput`
  and the virtual keyboard must agree, including caret and Undo/Redo.
- Plain-compatible text uses Telegram text/entities. Rich-only blocks and
  marks use the native rich-message representation. Mode changes preserve
  authored quotes, offsets and history.
- A list is rich-only, as in the official clients: entities have no list, and
  what the field shows as one must not leave as `1. ` text. The typed marker
  still makes one in the collapsed field where a rich message goes out as it
  is; without Premium (`rich_message_posting` `premium`) the collapsed field
  runs on the plain schema, as a caption does, and only the expanded editor —
  or a rich draft already in the field — makes lists and the formatting only a
  rich message carries (`RichMessageInput`'s `canSendRich`). The other way
  round, Telegram text never becomes a list — a plain draft or a plain message
  being edited keeps its `1. ` lines as text, and so does every plain field. A
  rich list sent without formatting is written out with the same markers.
- Tables have an explicit title/wrapper and preserve rectangular selections.
  Block movement respects container schemas and list numbering.
- A quote folds in either mode, but only where the message can carry the fold:
  a plain quote, or a rich quote of paragraphs, which is sent as one
  `pageBlockBlockquote` with `collapsed`. A rich quote holding other blocks
  unfolds on the way to rich mode (`isCollapsibleQuote`). The field's height
  observer offers the fold on a long quote (`can-send-collapsed`); the quote's
  node view ignores those class changes, or ProseMirror would redraw the quote
  and drop the offer on every keystroke. The switch itself is a widget inside
  the quote (`chat-input-quote-toggle`), a real button over the corner icon.
- A control inside the document — details toggle, checklist box, button chip,
  fold switch — is a native `<button>` with `contentEditable=false` whose events
  ProseMirror does not handle (`stopEvent`). The caret stays in the text while
  such a button holds the focus, and an editable caret takes Enter for editing,
  so the editor presses a focused button on Enter itself
  (`onDocumentButtonKeyDown`); Space reaches it natively.
- Buttons are leaves: `richButton` (sent as `textButton`) keeps its label as
  inline JSON in `label`, `buttonRow` (sent as `pageBlockButtonRow`) keeps its
  buttons' attributes in `buttons`. A label is edited in the button's box,
  never in place, so the caret, the arrows and block commands never see its
  text. Only what desktop and WebA author — link, copy, profile, disabled — is
  editable; a bot's button loaded into the composer keeps the message
  read-only (`richMessageEditability.ts`).
- Media upload completion updates the existing node and maps selection;
  it must not add an unrelated history step or orphan an undoable upload.
  Local preview URLs remain owned while history/HMR can restore them.
- A selection in a rich message copies the blocks it takes (`richMessageCopy`,
  `sliceRichQuoteBlocks`) beside their flat text and entities, and the field
  pastes those blocks: a heading stays a heading, without the bold the
  browser's copy of a drawn heading carries in its `font-weight`. Any page can
  write them, so only texts a rich message carries go in (`mapRichQuoteTexts`
  with `normalizeRichQuoteFragment`: no pictures, no blocks of unknown kind);
  a field that cannot hold them all (a plain one) pastes the flat text.
- A mark that runs over several inline nodes becomes one wrapper round them
  (`wrapMarkRuns`), never neighbouring equal ones. The server merges those, and
  a custom emoji alone in the first of them is lost: an edited
  `[textBold(emoji), textBold(text)]` comes back as `textBold(text)`.
- Shared `inputRichMessageBlocks` normalizes server blocks for both editor
  loading and manager operations. `concatRichText` never mutates its inputs.
- Ordered-list rules and RichText content detection live in
  `lib/richTextProcessor`; worker validation must not depend on UI or Tiptap.
- Shared Instant View formatting and styles govern both composer and output.
  Plain quote width remains content-sized; rich block presentation is shared.
- Applying an unchanged server draft must not echo it back. Later remote
  revisions can replace that received state, but must preserve local edits.
  Deferred hydration and asynchronous actions validate their saved context.
  A draft update dropped because our own write was in flight leaves the server
  state unknown, so the drafts are read again once the window closes.
- A received rich draft the composer cannot represent is protected from being
  overwritten only while nothing has been typed over it. The first real user
  edit wins; a guard that outlives it discards what the user writes.

The opt-in `src/tests/api/richMessageLifecycle.test.ts` uses real MTProto.
It requires `TG_RICH_MESSAGE_LIVE=1`, `TG_API_SEED` and `TG_API_SEED_B`
(independent authorizations of the same account); production also requires
`TG_API_PROD_DC=1`. Normal unit runs skip these server tests.

Upgrade Tiptap dependencies, overrides and the audit together. Reassess gaps against a clean pinned checkout. A manifest match does not establish execution or behavioral coverage.

Check a clean checkout of the pinned revision and regenerate the detailed
inventory when investigating a particular upstream case:

```sh
node scripts/audit-tiptap-tests.mjs /path/to/tiptap --check scripts/tiptap-audit/tiptap-3.31.3.json
node scripts/audit-tiptap-tests.mjs /path/to/tiptap > /tmp/tiptap-inventory.json
pnpm test --run scripts/tiptap-audit/manifest.test.mjs
```

## Verification boundary

On 2026-09-18, two independent authenticated sessions verified rich-text
send/receive/edit, checklists, photo/audio/video uploads, caption editing,
successive remote draft revisions, reload and remote clearing. This found the
remote-draft echo/overwrite regression now covered by `chatInputDraftSync` and
`chatInputEditingLifecycle`. Full playback/seek and editing rich drafts from
older released clients were not covered by that check.

Keep reproducible commands and behavioral contracts here. Per-run logs,
temporary peer identifiers and chronological implementation/review journals
do not belong in the feature diff.

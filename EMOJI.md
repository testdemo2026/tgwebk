# Updating emoji

## Matching

Use the [emoji-test-regex-pattern](https://github.com/mathiasbynens/emoji-test-regex-pattern) JavaScript pattern for the target Unicode version. Update the source URL in [regex.ts](src/vendor/emoji/regex.ts). Keep its capturing group and double the backslashes in the string literal so the bundled pattern stays ASCII. Verify with `pnpm exec vitest run src/tests/emojiRegExp.test.ts`.

## Images and metadata

1. Use [emoji-data](https://github.com/iamcal/emoji-data) for both `img-apple-64` and `emoji_pretty.json`. Store the PNGs in `public/assets/img/emoji/` with `-fe0f` removed from filenames.
2. Update `src/scripts/in/emoji_pretty.json`. Run `node src/scripts/format_jsons.js` and review the generated `src/scripts/out/emoji.json`. The script also writes country data, so check the diff for unrelated changes.
3. Update `EmojiVersions` in [emoji.ts](src/config/emoji.ts) and the support checks in [emojiVersionsSupport.ts](src/environment/emojiVersionsSupport.ts).
4. Run `pnpm generate-emoji-skin-tones` and `pnpm exec vitest run src/tests/emojiSkinTone.test.ts`.

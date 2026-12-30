# Runtime boundaries

- Keep manager calls tied to the initiating session. Forward bound managers through openers. On exit bind a read-then-save to the original account. Save returned peers and process updates in managers. Never block chat opening or peer listeners on a fresh RPC. Read warm state or reconcile after rendering.
- Get app singletons, openers and viewers from hotReloadGuard at call time. Keep top-level subscriptions replaceable with hotListen or hotEffect. Guard custom element registration and construct the registered class. Keep worker dependencies free of import.meta.hot and the audio worklet independent of timers.
- Pin shared object URLs until cleanup if anything resolves them later, including playback, artwork and persistent backgrounds. Dispose tab-local ObjectURLScope instances. Never put tab URLs in worker storage.
- Attach Opus DRED to each new audio sender and receiver before its first frame. Honor server switches. Use shared call constraints where appropriate.
- Widget code runs only in the engine worker. Keep strict CSP and embed isolation. Confirm external links with their full URL. Preserve per-message storage isolation, wipe on deletion and respect server and local kill switches. No wallet context until integration. Keep the first visible layout and scroll anchor stable.
- Change lang.ts and langSign.ts through their sources. Never hand-edit langPack.strings or run format-lang to regenerate it. Change Settings tabs or the extractor instead of editing settingsSearch/generated.ts. Keep synonyms translatable and deep links focused on the control without activating it.

## UI changes

- Verify the full affected flow with keyboard, pointer and touch, focus return, nested overlays, zoom, themes and supported PiP moves. Use the owning document. Leave visible or interactive accessibility changes behind Modes.a11y at render time. Keep accessible names and roles in both modes. Preserve editor shortcuts. Exclude hidden controls from focus and assistive technology. Report browser, fixture, authenticated and screen-reader coverage separately.
- Compare LTR with ?rtl=1 and live direction changes. Use logical layout, mirror navigation, gestures and value controls. Keep media timelines, numbers, URLs and codes LTR. Isolate mixed text. Avoid mixing physical and logical equivalents. Check real RTL text on a static build. Highlight rendered text with highlightText, preserving entity and DOM identity.
- Match JS completion waits to CSS motion levels. At reduced motion retain feedback, fades and in-place resizing. Remove travel and decoration except selection checkboxes. Keep hidden controls inert. Avoid costly selectors. On hot paths separate measurements from writes, skip hidden work and measure layout cost with many rows.

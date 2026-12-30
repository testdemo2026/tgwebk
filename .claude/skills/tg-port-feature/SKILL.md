---
name: tg-port-feature
description: Port or compare a feature, UI or RPC flow from official Telegram iOS, Android or Desktop clients.
---

Use the requested official client. Default to Desktop and name that choice. Compare all three when requested. Ask first if platform differences materially change the design.

| Client | Sibling checkout | Search from |
|---|---|---|
| [Desktop](https://github.com/telegramdesktop/tdesktop) | `../tdesktop` | `Telegram/SourceFiles` |
| [Android](https://github.com/DrKLO/Telegram) | `../Telegram` | `TMessagesProj/src/main/java/org/telegram` |
| [iOS](https://github.com/TelegramMessenger/Telegram-iOS) | `../Telegram-iOS` | `submodules` |

Reuse existing checkouts. For a missing reference, clone only the needed client with `git clone --depth 1 --filter=blob:none <url> <sibling>` from the repository root. Leave reference updates to the user.

Search for the feature name, then the RPC and its flags. Narrow the search before opening large files.

Trace existing tweb coverage. Check unfamiliar signatures against @layer. Port the behavior, including edge cases, retries and user-visible decisions. Keep native tweb controls and respect src/AGENTS.md. For dialog state debugging use tweb-mtproto-debug.

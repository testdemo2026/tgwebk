---
description: Refactor a class-based PopupElement popup into a procedural showXxxPopup() function using the SolidJS PopupElement from @components/popups/indexTsx.
allowed-tools: Read, Write, Edit, Grep, Glob, Bash
---

Use $ARGUMENTS to identify the class under src/components/popups. Ask only if unclear. Read the whole class and all call sites. Preserve options, parameters, defaults, closing order and ownership in a procedural showXxxPopup function. Follow stickers.tsx and pickUser.tsx.

- Use PopupElement from indexTsx. Read context in a child below the provider. Keep Header, Body with Scrollable, and Footer as direct siblings. Use containerProps for the container and onMount for refs.
- Bind dynamic JSX to signals. Keep one reactive FooterButton. Use MyShow for cheap swaps and Show for remounts. Batch completion with the existing test delay. Keep non-rendered mutable state in the closure.
- Guard async continuations with middleware after each await. Return Promise<void> from footer actions so the shell owns rejection and close. Dispose listeners via subscribeOn, ListenerSetter or middleware cleanup. Pair capture listeners with removal. Drain deferred callbacks once after close. Never reopen a disposed popup.
- Batch-close through a shared symbol kind and PopupElement.getPopups. Migrate callers and remove the old class, registry and unused imports. Preserve a handle only where non-button dismissal needs it.
- Verify callers, types, lint, sandbox story and browser behavior. Disclose unverified visual parity.

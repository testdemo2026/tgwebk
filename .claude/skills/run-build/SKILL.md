---
name: run-build
description: List historical tweb builds or serve a chosen local snapshot by index, date or ref.
user-invocable: true
argument-hint: "[--page N] [<index>|<sha>] [--port P] [--all]"
allowed-tools: ["Bash", "Read"]
---

From the repository root, run `node .claude/skills/run-build/scripts/list-builds.cjs`. Show the table verbatim and wait for a choice unless the user already identified a build. Keep --size and --all stable when paging with --page. Map dates and versions to the listed index or SHA.

Run `node .claude/skills/run-build/scripts/serve-build.cjs --index N` or pass the chosen ref in the background. Carry --all through and pass --port if requested. Return the printed root URL. Stop just this snapshot process with SIGTERM for cleanup. Never switch the checkout, rebuild, stash or commit. Historical snapshots may fail against live services.

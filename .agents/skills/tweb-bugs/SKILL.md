---
name: tweb-bugs
description: Fetch, deduplicate and prioritize WebK reports from GitHub and bugs.telegram.org.
user-invocable: true
argument-hint: "[--refresh] [--top N] [--label LABEL] [--platform github|telegram|all] [--status open|fixed|all] [--detailed] [--no-graph] [--semantic-dupes]"
allowed-tools: ["Read", "Write", "Bash(*)", "Glob", "Grep", "WebFetch", "Agent"]
---

Read and follow `.claude/skills/tweb-bugs/SKILL.md` from the repository root. Keep this agent’s cache in .Codex/bugs-cache. Use the shared .claude scraper and scoring scripts.

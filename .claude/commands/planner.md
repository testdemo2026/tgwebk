---
description: Plan and create a repetitive task automation (prompt.md + tasks.json pair)
allowed-tools: Read, Write, Edit, Glob, Grep, Bash(mkdir:*), Bash(ls:*), AskUserQuestion
---

Use $ARGUMENTS for the project name or agree on one with the user. Establish the goal, scope, examples, ordering and dependencies first. In .ai/<name>/ create prompt.md with the repeatable task, completion criteria and verification. Create tasks.json for .claude/iterate.js with stable unique IDs, descriptions, dependencies and initial started/completed flags set to false. Preserve prior progress when refining. Review the pair with the user before running.

Use `{"tasks": [{"id": "a", "title": "...", "description": "...", "dependencies": [], "started": false, "completed": false}]}` as the file structure. Preview with `node .claude/iterate.js <name> --dry-run`. Leave changes uncommitted by default. Use `--single-commit` only for an explicit commit request under [AGENTS.md](../../AGENTS.md).

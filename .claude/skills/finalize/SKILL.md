---
name: finalize
description: "Finish the change this session made: review it through Codex (the codex-review skill), fix what the review confirms, run the tests the final review calls for, and commit it as one commit of only this change. Follow the repository’s AGENTS.md for automatic push and CI verification. Use when the user says \"финализируй\", \"финализируй в fast\", \"finalize\" or /finalize — the command is itself the explicit request to commit."
user-invocable: true
argument-hint: "[fast]"
---

# /finalize

Follow [AGENTS.md](../../../AGENTS.md) for authorization, review and tests. The request covers this session’s change only. If scope is unclear, clarify it first. If nothing remains to commit, say so and stop.

1. Review the full change using [codex-review](../codex-review/SKILL.md) when required. Pass the purpose with `--about` and use `--fast` only on request. Follow that skill’s duplicate check, exit codes, repeat reviews and stopping conditions. Check each finding against the code and fix confirmed problems.
2. Run affected tests and lint changed source files. Check types when relevant. Fix failures caused by the change. Report unrelated failures with baseline or flakiness evidence.
3. If a user decision or review limit blocks the commit, finish independent work, report the issue and wait for the decision and renewed commit authorization.
4. Make one scoped commit on main unless directed otherwise. Check the branch and staged changes first. Use `git commit --only -F <message> -- <paths>` for files wholly in scope. For shared files, prepare only this session’s hunks in a temporary index based on HEAD. Preserve other work and verify status afterwards. Follow AGENTS.md for pushing. Never force-push or amend unrelated commits.
5. Report the commit hash and title, review outcome, any unreviewed fixes, tests and skips.

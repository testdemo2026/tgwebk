---
description: Implement a feature or fix using multi-agent workflow with fresh context at each phase
allowed-tools: Read, Write, Edit, Glob, Grep, Bash, Task, AskUserQuestion, TodoWrite
---

Use $ARGUMENTS as the task. Ask if empty. Record the start time. Check .ai/ and whether its first token names an existing project with about.md before planning. For a follow-up strip that token and create the next unused letter after the latest task. Otherwise create a unique short lowercase project name with task a. Never overwrite an earlier task.

Use fresh agents for these stages. Keep task files in .ai/<project>/<letter>.

1. Gather context. Rewrite the project about.md as a coherent design without status. Include prior work for follow-ups. Write a self-contained context.md with the request, constraints, source references, patterns and delta. Later agents read the task folder. Retry incomplete context or plan files.
2. Plan against the source in plan.md. Include files, changes, edge cases, build and review checkboxes. Independently assess references, coverage, reuse and sizing. Split at about eight substantive steps per phase. Record Phases and Assessed.
3. Implement each unfinished phase in order. Change only that phase and its status checkbox. Verify the build without releasing or committing. Fix only introduced build errors. Mark successful verification.
4. Review the scoped diff, including new files, with the codex-review skill. Check correctness, races, lifetime, dead code, reuse and cost. Record evidence, required fixes and verdict in review<N>.md. Fix only confirmed issues, leave .ai files alone during fixes and rebuild. Stop on approval or after three rounds.
5. Report files, changes, unresolved issues, review results, elapsed time and the follow-up project name. Escalate persistent errors and stalled agents to the user.

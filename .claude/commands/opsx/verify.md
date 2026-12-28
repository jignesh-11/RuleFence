---
name: "OPSX: Verify"
description: Verify implementation matches change artifacts before archiving
category: Workflow
tags: [workflow, verify, experimental]
---

<!-- PDLC-POINTER: .claude/skills/openspec-verify-change/SKILL.md -->
**This command is a pointer.** Its steps live in one place — the `openspec-verify-change` skill — so a fix made there reaches
every way of starting this workflow, and the command can never drift from the skill.

**Do this now:** invoke the `openspec-verify-change` skill with the Skill tool, passing the user's input that came with this
command unchanged. If the Skill tool is unavailable, read `.claude/skills/openspec-verify-change/SKILL.md` in full and follow it exactly, as if its text
were this command.

Every step and gate in that skill applies in full. Nothing in it becomes optional because it was reached through
a pointer.

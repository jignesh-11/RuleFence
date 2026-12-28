# PDLC Agent Instructions

The OpenSpec artifacts and project rules are the source of truth for every AI coding client.

## Portable Workflow

1. Read `.pdlc/agent-policy.yaml` before starting PDLC work.
2. Use `openspec/config.yaml` and its selected schema to create and validate artifacts.
3. Follow the configured quality gates: scope review, Gherkin specifications, architecture review, ADR review, build, tests, and runtime validation.
4. Treat `openspec/specs/` as the living behaviour specification. Do not change application code to contradict it without an OpenSpec change.
5. Do not require Orbit. Orbit is enabled only when `openspec/orbit.yaml` exists.
6. Honour these design invariants for every change: **stack-neutral** (never hardcode one stack's languages or paths - detect from the repo's own manifests), **no cycle-performance regression**, **preserve everything the team owns** on upgrade, and **backward-compatible by default** (a newly-blocking behaviour rolls out opt-in, off by default, so an upgrade alone never turns a green cycle red). Every installer and script must work on Windows, macOS and Linux.
7. Scan user-supplied text for secrets before using it. A prompt becomes an artifact, a commit, and a task-backend write, so a pasted credential is a published credential. Run the `sensitive-input-guard` skill on the command argument, any pasted story or snippet, and answers to clarifying questions. **STOP** on a password, API key or token, private key, credential-bearing connection string, `.env` contents, card or bank detail, or government ID — create nothing, sync nothing, and never repeat the value back. Ask first on personal data of real people, and keep the raw value out of every artifact. Judge the value, not the topic: describing auth work is fine, pasting a real secret is not. Governed by `security.sensitive_input_scan` in `.pdlc/agent-policy.yaml`.

## Client Adapters

- Claude Code uses `.claude/` commands and skills.
- OpenCode uses `.opencode/` commands and skills.
- Cursor uses `.cursor/` commands and rules.
- Codex uses `.agents/skills/` with `$openspec-*` invocations. OpenSpec v1.5 also writes a compatible legacy `.codex/skills/` tree.
- Antigravity (`agy`) CLI uses `AGENTS.md`, `.agents/skills/`, `.agents/hooks.json` (via `node .pdlc/ensure-agy-hooks.cjs`), and `.agents/agents/*.md` (mounted via `define_subagent` / `invoke_subagent`). See `AGY-GUIDE.md` for skill invocations and headless `--client agy` usage.

The client changes command syntax only. It must not change the workflow, artifacts, acceptance criteria, validation gates, or project rules.

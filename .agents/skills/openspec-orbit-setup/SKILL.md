---
name: openspec-orbit-setup
description: Configure Orbit (Odoo PMS) integration for all 4 AI tools in two phases. Use when the user wants to enable, connect, or set up Orbit — Phase 1 scaffolds each tool's MCP config with placeholders (user pastes URL+token into one), Phase 2 propagates to the other tools, fetches the project + sprint/milestone, and writes orbit.yaml + task_source.
---

Configure Orbit integration in **two phases**, for **all four AI tools** (Claude Code, Cursor, OpenCode, Codex). Each tool reads its own MCP config file, so the token lives (as a literal) in each tool's config — every one of them git-ignored. The user's ENTIRE manual job is to paste the Orbit **access token** into **one** file (the config for the tool they use); the Orbit URL is fixed, so you generate everything else, **propagate** the token to every tool, and fetch the project + sprint/milestone from Orbit so the user only picks from a list.

- **Phase 1 (scaffold):** create each tool's MCP config with the fixed Orbit URL and a token **placeholder**, git-ignore them all, enable the server, and tell the user exactly where to paste. Then STOP.
- **Phase 2 (propagate + finalize):** after the user pastes the token into their tool's config and restarts (so the Orbit MCP is live), copy the real token into the other three tool configs, fetch projects → user selects, detect the project type and fetch sprints or milestones → user selects, then write `openspec/orbit.yaml` and set `task_source: orbit`.

## The four MCP configs (server key = `orbit` in every one)

| Tool | Config file (repo root unless noted) | Server entry shape |
|---|---|---|
| Claude Code | `.mcp.json` | `mcpServers.orbit` = `{ "type": "http", "url", "headers": { "Authorization": "Bearer <token>" } }` |
| Cursor | `.cursor/mcp.json` | `mcpServers.orbit` = `{ "url", "headers": { "Authorization": "Bearer <token>" } }` |
| OpenCode | `opencode.json` | `mcp.orbit` = `{ "type": "remote", "url", "enabled": true, "headers": { "Authorization": "Bearer <token>" } }` |
| Codex | `.codex/config.toml` | `[mcp_servers.orbit]` with `url`, `http_headers = { "Authorization" = "Bearer <token>" }`, `enabled = true` |

---

## Step 0 — Precondition & phase detection

1. **Precondition.** `openspec/config.yaml` must exist (PDLC installed). If it does not, tell the user to install the PDLC first and STOP.

2. **Detect which phase to run** by inspecting the four MCP configs above for an `orbit` server entry:
   - If **none** of the four has an `orbit` entry, OR every `orbit` entry still contains the token placeholder `<PASTE_ORBIT_TOKEN>` → run **Phase 1**.
   - If **at least one** has a **real token** (placeholder replaced) → run **Phase 2**. The URL is already the fixed `https://orbit.biztechcs.com/mcp`, so no URL fix-up is needed. Confirm the Orbit MCP server is actually reachable by making ONE lightweight call (e.g. `search_read` on `project.project`, limit 1). If that call fails or the `mcp__<server>__*` tools are not available, the user has not fully restarted yet — tell them: *"Fully quit your AI client and start a fresh session (in Claude Code: `/exit`, then run `claude` again — not a new terminal tab, not `--continue`/`--resume`), then run `/opsx:orbit-setup` again. You can check with `/mcp`: `orbit` should be listed and connected."* and STOP.

---

## Phase 1 — scaffold all four MCP configs with placeholders

Only run when Step 0 selected Phase 1.

1. **Ask whether to enable Orbit.** Use the **AskUserQuestion tool**: "Enable Orbit integration for this project?" → Yes / No. If **No**, make no changes and stop.

2. **Pick the MCP server name** — default `orbit`. (Whatever you choose MUST be reused verbatim as the server key in **every** config below and as `server:` in `orbit.yaml`.) You may just use the default without asking.

3. **Write / merge each tool's config** with the fixed Orbit URL and a token **placeholder** — do NOT ask the user for the token, and never put a real token in chat. In every file **merge** the `orbit` server without touching other servers, keys, or settings:
   - **Claude — `.mcp.json`** (repo root):
     ```json
     { "mcpServers": { "orbit": { "type": "http", "url": "https://orbit.biztechcs.com/mcp", "headers": { "Authorization": "Bearer <PASTE_ORBIT_TOKEN>" } } } }
     ```
   - **Cursor — `.cursor/mcp.json`**:
     ```json
     { "mcpServers": { "orbit": { "url": "https://orbit.biztechcs.com/mcp", "headers": { "Authorization": "Bearer <PASTE_ORBIT_TOKEN>" } } } }
     ```
   - **OpenCode — `opencode.json`** (repo root; add `"$schema": "https://opencode.ai/config.json"` only if creating the file; merge `mcp.orbit` without disturbing other keys):
     ```json
     { "mcp": { "orbit": { "type": "remote", "url": "https://orbit.biztechcs.com/mcp", "enabled": true, "headers": { "Authorization": "Bearer <PASTE_ORBIT_TOKEN>" } } } }
     ```
   - **Codex — `.codex/config.toml`** (repo root; append this table, or merge if `[mcp_servers.orbit]` already exists):
     ```toml
     [mcp_servers.orbit]
     url = "https://orbit.biztechcs.com/mcp"
     http_headers = { "Authorization" = "Bearer <PASTE_ORBIT_TOKEN>" }
     enabled = true
     ```

4. **Git-ignore every secret-bearing config.** Ensure **all four** are listed in `.gitignore` (append any that are missing): `.mcp.json`, `.cursor/mcp.json`, `opencode.json`, `.codex/config.toml`. **NEVER commit any of them or the token.**
   - ⚠️ If `opencode.json` or `.codex/config.toml` already existed with OTHER project settings the team commits, tell the user: adding these to `.gitignore` stops those settings from being tracked — they may want to move non-secret settings elsewhere.

5. **Enable the server where the tool needs it.** Add `orbit` to `enabledMcpjsonServers` in `.claude/settings.json` (merge into the array; create the file/array if needed) — this is for **Claude Code**. Cursor auto-loads `.cursor/mcp.json`, OpenCode reads `mcp` entries with `enabled: true`, and Codex reads `[mcp_servers]` — so no extra enablement step is needed for those three.

6. **Do NOT create `orbit.yaml` and do NOT change `task_source` yet** — those are written in Phase 2 from the fetched project. Leaving them out keeps Orbit inactive until setup is fully finished.

7. **Guide the user to fill in the two values (one file only), then STOP:**
   > ✅ MCP configs created for all four tools and git-ignored. Paste your Orbit **access token** into the file for the tool you use — you only need the **one** for your tool; I'll copy it to the others in the next step:
   >   • Claude Code → `.mcp.json`
   >   • Cursor → `.cursor/mcp.json`
   >   • OpenCode → `opencode.json`
   >   • Codex → `.codex/config.toml`
   >
   > The Orbit **URL is already set** for you (`https://orbit.biztechcs.com/mcp`) — you do not need to enter it. Just replace `<PASTE_ORBIT_TOKEN>` with your access token.
   >
   > Save the file, then **fully restart your AI client** — end the process (in Claude Code: `/exit` or Ctrl-D) and start a fresh session; do **not** just open a new terminal tab or use `--continue`/`--resume`, which keep the old process alive and will NOT load the new config. After it restarts, run `/opsx:orbit-setup` again — I'll propagate the values to the other tools, fetch your Orbit projects, and finish the setup. Your token stays only in these git-ignored files.

   Do not proceed to Phase 2 in the same run — the MCP server only connects after a full process restart (a new terminal tab or `--continue`/`--resume` does not count).

---

## Phase 2 — propagate to all tools, fetch from Orbit & finalize

Only run when Step 0 selected Phase 2 (at least one config has real values AND the Orbit MCP is reachable). Use the `mcp__<server>__*` tools, where `<server>` is the server key (e.g. `mcp__orbit__search_read`).

1. **Find the filled config.** Read the four configs; find the `orbit` entry with a **real** (non-placeholder) token. Extract the token. (The URL is already the fixed `https://orbit.biztechcs.com/mcp`.)

2. **Propagate to all four tools.** Write the fixed URL + real token into **every** tool config (using the exact shapes from Phase 1, merging without touching other entries), so all four tools are configured identically. Ensure all four remain in `.gitignore`. Never print the token.

3. **Confirm the MCP is reachable** (one lightweight call: `search_read` on `project.project`, limit 1). If it fails, tell the user to check the URL/token they pasted and restart, then STOP — do not write a half-configured `orbit.yaml`.

4. **Fetch the projects and let the user pick.**
   ```
   search_read on project.project
     domain: []
     fields: [id, name, is_scrum]
     order: name
     limit: 200
   ```
   Present with **AskUserQuestion** (show the name; note Scrum vs Service). Store `project_id`, `project_name`, `is_scrum`.

5. **Derive `link_type`:** `is_scrum == true` → `sprint` (`project.scrum.product.backlog`); otherwise → `milestone` (`project.task`).

6. **Fetch the container and let the user pick.**
   - **sprint:** `search_read on project.scrum.sprint  domain:[["project_id","=",<project_id>]]  fields:[id,name]  order: id desc  limit: 50` → store `sprint_name`.
   - **milestone:** `search_read on project.milestone  domain:[["project_id","=",<project_id>]]  fields:[id,name]  order: id desc  limit: 50` → store `milestone_name`.
   - If none exist, leave the name out (PDLC prompts at pick time). Do not hard-fail.

7. **Write `openspec/orbit.yaml`** (committed — NO secrets). Include only the container key matching `link_type`:
   ```yaml
   # OpenSpec Orbit Integration
   server: orbit                 # MUST match the server key in the .mcp.json / tool configs
   project_id: <project_id>
   project_name: <project_name>
   link_type: <sprint|milestone>
   sprint_name: "<...>"          # OR: milestone_name: "<...>" — only the one matching link_type; omit if none chosen

   # Bug lane (/opsx:bug). WRITE THIS BLOCK — the command hard-STOPS without it, so omitting
   # it leaves the bug lane unusable until someone hand-edits this file. Bugs are a separate
   # model (project.bug) and carry their own `status` selection, NOT the stage_id that stories
   # and tasks use. These are the values observed on this Orbit instance; tell the user to
   # confirm them against their own workflow, since they are project-configurable.
   bugs:
     pick_status: [new, query]     # statuses treated as OPEN and offered in the picker
     in_progress_status: pending   # set on each bug when picked
     done_status: pass             # set on each bug that ends RED->GREEN at archive
     max_batch: 6                  # warn + confirm above this many bugs in one change
   ```

7b. **VERIFY THE STAGE NAMES EXIST — do not assume them.** Read the instance's stages once:
   `search_read on project.task.type  domain: []  fields: [id, name]  limit: 100`
   Then check the names this project's `link_type` needs:
   - **milestone:** `To Do`, `In Progress`, `Testing`
   - **sprint:** `BA Approved`, `TL Review`, `TL Approved`, `Business Go`, `In Progress`, `Testing`

   **Stage names are per-instance and the sprint ones are NOT universal.** On a live instance checked 2026-09-08
   the whole `project.task.type` table was `Inbox, Today, This Week, This Month, Later, To Do, In Progress,
   Testing, Review, Done, In Demo, In Release, In Marketing, Complete` — with **none** of the four sprint names
   present; that instance runs the Scrum approval flow on the backlog's own `state` field instead. A sprint
   project configured there would hard-block at the first `/opsx:propose`.

   If every needed name resolves, write nothing extra. If ANY is missing, add a `stages:` block to
   `openspec/orbit.yaml` mapping each role to a name that DOES exist, and **tell the user plainly** which names
   were missing, what you mapped them to, and that they must confirm the mapping against their own workflow:
   ```yaml
   stages:
     pick: "BA Approved"          # sprint: stories offered by propose
     on_pick: "TL Review"         # sprint: set when one is selected
     approved: "TL Approved"      # sprint: set at PROPOSAL_APPROVED
     ready: "Business Go"         # sprint: set MANUALLY in Orbit; apply picks from here
     in_progress: "In Progress"   # milestone on_pick / sprint apply target
     todo: "To Do"                # milestone pick stage
     done: "Testing"              # both, at archive
   ```
   Never invent a stage in Orbit, and never silently substitute a near-match without saying so — a wrong mapping
   moves real work items to the wrong column.

8. **Activate Orbit.** In `openspec/config.yaml`, set `task_source: orbit` (add if absent; else set to `orbit`). Preserve every other key, value, and comment exactly.

9. **Verify & report.** Confirm: all four tool configs have the `orbit` server with real values, all four are git-ignored, `orbit.yaml` exists with a `server:` matching the config key, and `config.yaml` has `task_source: orbit`. Then tell the user:
   > ✅ Orbit configured for **<project_name>** (<link_type>: <container name>) across **all four tools** (Claude Code, Cursor, OpenCode, Codex). Fully restart your client (end the process and start fresh — not a new terminal tab or `--continue`/`--resume`), run `/mcp` to confirm `orbit` is **connected**, then run `/opsx:propose` — it lists your Orbit <stories|tasks> to pick from. Your token stays only in the git-ignored MCP configs.

---

**Guardrails**
- The user's only manual input is the **access token**, pasted into **one** tool's config in Phase 1. Never ask them to paste the token into chat; only guide where to put it. Phase 2 propagates it to the rest.
- The token literal lives ONLY in the four git-ignored MCP configs (`.mcp.json`, `.cursor/mcp.json`, `opencode.json`, `.codex/config.toml`) — never in a committed file, log, or message. Ensure every one is git-ignored.
- **Merge, never overwrite** — do not disturb other MCP servers or other keys in `opencode.json`, `.codex/config.toml`, or `.claude/settings.json`.
- The server key MUST be the same (`orbit`) in every tool config AND in `orbit.yaml`, or the connection silently fails.
- Only set `task_source: orbit` in Phase 2, after the project + container are chosen — never in Phase 1.
- `.codex/config.toml` is a project-scoped Codex config — the user may need to mark the project "trusted" in Codex for it to load.

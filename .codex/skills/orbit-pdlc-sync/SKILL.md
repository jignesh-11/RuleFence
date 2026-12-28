---
name: orbit-pdlc-sync
description: 'Sync PDLC lifecycle events to Orbit (Odoo PMS). Invoked by opsx:propose (PROPOSE_PICK, PROPOSAL_APPROVED), opsx:apply (APPLY_PICK, ARTIFACT_RESYNC), opsx:verify (ARTIFACT_RESYNC), and opsx:archive (ARCHIVE_COMPLETE) when Orbit is the active task backend (task_source: orbit).'
---

# Orbit PDLC Sync

Syncs PDLC lifecycle events to Orbit (Odoo PMS). Called at specific points in the lifecycle — never independently.

Orbit runs **two different work-item models** depending on the project type. Everything in this skill branches on `link_type` from `orbit.yaml`:

| `link_type` | Project type | Work-item model | Container | Spec/tasks destination |
|---|---|---|---|---|
| `sprint` | Product (Scrum) | `project.scrum.product.backlog` (a "story", REQ-…) | `sprint_id` → `project.scrum.sprint` | `specs` + `todo_tasks` fields (both HTML) |
| `milestone` | Service | `project.task` (a "task") | `milestone_id` → `project.milestone` | append to `description` |

---

## Pre-conditions (check FIRST, on every invocation)

Check whether `openspec/orbit.yaml` exists.
- **Does not exist** → skip ALL orbit steps silently. Orbit integration is optional. Return to the calling command.
- **Exists** → read it and proceed.

If any Orbit API call fails (network error, auth error, model not found), log a one-line warning, skip the remaining orbit steps for this invocation, and return to the calling command. **Never let an Orbit failure block the PDLC lifecycle** — with ONE exception:

**Task-selection operations are BLOCKING.** When Orbit is the configured task source, the picker operations **PROPOSE_PICK** and **APPLY_PICK** *are the source of the task itself* — there is no valid manual alternative, because all work items live in Orbit. If a picker cannot reach Orbit, or the configured sprint/milestone cannot be resolved, it MUST return a hard failure to the calling command so that command can STOP and tell the user to reconnect/fix config. The caller must NOT fall back to asking the user what to build. Only the lifecycle-sync operations (**PROPOSAL_APPROVED, ARTIFACT_RESYNC, ARCHIVE_COMPLETE**) are non-blocking — a sync hiccup there must never block work already under way.

---

## orbit.yaml schema

```yaml
server: orbit-prelive          # MCP server name — matches the key in .mcp.json
project_id: 416                # Numeric Odoo project ID
project_name: MyProject        # Human-readable label (for display only)
link_type: milestone           # "sprint" (Product/Scrum) or "milestone" (Service)

# ONE of the following, matching link_type. Optional but recommended.
# When set, PDLC uses this container directly and never prompts for a sprint/milestone.
# When set but NOT found in Orbit → HARD BLOCK (do not fall back to a picker).
milestone_name: "Mar 26 - CG Control"   # when link_type: milestone
# sprint_name: "PX W2P Sprint 59"        # when link_type: sprint (matches project.scrum.sprint name)
```

---

## MCP Server

Read `openspec/orbit.yaml` first to get the `server` value. All calls use that MCP server. Tool names follow the pattern `mcp__<server-name>__<action>`, e.g. `mcp__<server-name>__search_read`, `mcp__<server-name>__read`, `mcp__<server-name>__write`, `mcp__<server-name>__create`.

Example: if `server: orbit-prelive`, call `mcp__orbit-prelive__search_read`.

---

## Stage resolution (IMPORTANT)

Named statuses are `project.task.type` records, shared by both models via `stage_id`. **Resolve every stage by exact, case-insensitive NAME match, globally — do NOT filter by `project_ids`.** The Scrum stages (`BA Approved`, `TL Review`, `TL Approved`, `Business Go`) have empty `project_ids`, so a project-filtered lookup would miss them.

```
search_read on project.task.type
  domain: [["name", "=ilike", "<stage name>"]]
  fields: [id, name]
  limit: 1
```

### ⛔ The stage NAMES are per-instance. Resolve them from config, never from memory.

**Stage names differ between Orbit instances, and the sprint names in particular are NOT universal.** Verified on a
live instance (2026-09-08): its `project.task.type` table held exactly `Inbox`, `Today`, `This Week`, `This Month`,
`Later`, `To Do`, `In Progress`, `Testing`, `Review`, `Done`, `In Demo`, `In Release`, `In Marketing`, `Complete` —
and **none of `BA Approved`, `TL Review`, `TL Approved` or `Business Go` existed at all**. On that instance the Scrum
approval flow runs on the backlog's own `state` selection (`sent_approve` → `open`), and `stage_id` is only set once
the story is `open`. A sprint project there would hard-block at `PROPOSE_PICK` with the built-in names.

So: read the stage names from `openspec/orbit.yaml` when it declares them, and treat the names below only as
defaults for an instance that happens to use them.

```yaml
# Optional. Declare ONLY if your instance's stage names differ from the defaults, or if a name
# below does not exist in your Orbit — /opsx:propose hard-blocks when one cannot be resolved.
stages:
  # sprint (project.scrum.product.backlog)
  pick: "BA Approved"          # stories offered by propose
  on_pick: "TL Review"         # set when one is selected
  approved: "TL Approved"      # set at PROPOSAL_APPROVED
  ready: "Business Go"         # set MANUALLY in Orbit; apply picks from here
  # both models
  in_progress: "In Progress"   # milestone on_pick, and sprint APPLY_PICK target
  todo: "To Do"                # milestone pick stage
  done: "Testing"              # both, at ARCHIVE_COMPLETE
```

**When a stage name does not resolve, STOP — never guess a near-match and never silently skip the write.** Report
the missing name, list what the instance actually has, and point at the fix:

> ⛔ Orbit stage "BA Approved" does not exist in this instance. Available stages: To Do, In Progress, Testing,
> Review, Done, … Declare the correct names under `stages:` in openspec/orbit.yaml, then re-run.

A silent skip is the dangerous failure here: the work item would sit in its old stage while the PDLC reported
success, so the board would quietly stop reflecting reality.

Reference IDs are deliberately NOT listed. They differ per instance — one instance used `To Do`=6 while another
used `To Do`=3922 — so any id written here would be wrong somewhere. Always resolve by name at runtime.

**Sprint write gotcha (verified against live Orbit):** a `project.scrum.product.backlog` story only accepts a `stage_id` change when its `state` is `open` — writing `stage_id` while `state: draft` silently reverts it to empty. Real `BA Approved` stories that PDLC picks are already `open`, so this is normally a non-issue. Defensive rule: if a backlog `stage_id` write does not hold, re-issue it together with `state: "open"`. `project.task` (milestone) has no such constraint — a plain `stage_id` write always holds.

### Status flow by link_type

| PDLC event | **sprint** (story stage) | **milestone** (task stage) |
|---|---|---|
| `PROPOSE_PICK` — filter pick-list by | `BA Approved` | `To Do` |
| `PROPOSE_PICK` — on user selection → | `TL Review` | `In Progress` |
| `PROPOSAL_APPROVED` — artifacts approved → | `TL Approved` | *no stage change* |
| (`Business Go` — set manually in Orbit by BA Manager) | — | — |
| `APPLY_PICK` — filter pick-list by | `Business Go` (fresh), plus this repo's linked stories already `In Progress` (continuing) | *no re-pick — continue linked item* |
| `APPLY_PICK` — on user selection → | `In Progress` (no write when it is already there) | *no stage change* |
| `APPLY_PICK` — bug change (`orbit_item_kind: bug`) | *no re-pick, no stage change* | *no re-pick, no stage change* |
| `ARTIFACT_RESYNC` — a planning artifact changed after approval → | *no stage change; re-writes `specs` + `todo_tasks`* | *no stage change; refreshes the spec+tasks block in `description`* |
| `ARCHIVE_COMPLETE` → (also ticks tasks ☑) | `Testing` | `Testing` |

**Field-write summary:** the spec + tasks are written at `PROPOSAL_APPROVED` (with all boxes unticked ☐) and ticked ☑ at `ARCHIVE_COMPLETE`. **In addition, whenever a planning artifact is *changed* after approval** (a mid-apply condition/scope change, a fix during verify, or a spec/artifact edit at archive before `ARCHIVE_COMPLETE`), `ARTIFACT_RESYNC` re-writes the current spec + tasks so Orbit always mirrors the artifacts. Resync is **on-change only** — a normal apply/verify that edits no artifact writes nothing, and resync never moves a stage.

---

## Container resolution (sprint or milestone)

Run at the start of `PROPOSE_PICK`. Produces `container_field` + `container_id` used to filter the pick-list.

**If `link_type: milestone`:**
- `container_field` = `milestone_id`, work-item model = `project.task`.
- If `milestone_name` is set:
  ```
  search_read on project.milestone
    domain: [["project_id", "=", <project_id>], ["name", "=ilike", "<milestone_name>"]]
    fields: [id, name]
    limit: 1
  ```
  If no match → **HARD BLOCK**: report `Configured milestone "<milestone_name>" not found in project <project_id>` and stop.
- If `milestone_name` is NOT set: list milestones for the project and let the user pick with **AskUserQuestion** (prefer ones not past deadline). If none exist → hard block.
- Store `container_id` = milestone id.

**If `link_type: sprint`:**
- `container_field` = `sprint_id`, work-item model = `project.scrum.product.backlog`.
- If `sprint_name` is set:
  ```
  search_read on project.scrum.sprint
    domain: [["name", "=ilike", "%<sprint_name>%"]]
    fields: [id, name, project_id]
    limit: 5
  ```
  Prefer a match whose `project_id` = `<project_id>`. If no match → **HARD BLOCK**: report `Configured sprint "<sprint_name>" not found` and stop.
- If `sprint_name` is NOT set: list sprints (filter to the project / active) and let the user pick with **AskUserQuestion**. If none → hard block.
- Store `container_id` = sprint id.

---

## Operation: PROPOSE_PICK

**When:** First thing in `/opsx:propose`, before `openspec new change` runs.

**Purpose:** Resolve the configured sprint/milestone, let the user pick a ready story/task, move it to the first PDLC stage, and record the link.

### Steps

**A. Resolve the container** (see *Container resolution* above). Hard-block on failure.

**B. List ready work items** in that container, filtered by the pick-stage for this `link_type` (`BA Approved` for sprint, `To Do` for milestone):

*sprint:*
```
search_read on project.scrum.product.backlog
  domain: [["project_id","=",<project_id>], ["sprint_id","=",<container_id>], ["stage_id","=",<ba_approved_id>]]
  fields: [id, name, backlog_number, description, for_then, acceptance_testing, priority_id]
  limit: 100
```
*milestone:*
```
search_read on project.task
  domain: [["project_id","=",<project_id>], ["milestone_id","=",<container_id>], ["parent_id","=",false], ["stage_id","=",<to_do_id>]]
  fields: [id, name, description]        # add priority_id here too once it exists on project.task
```

> **Read the fields that hold the CONTRACT, not just the summary — and check they are not empty.**
>
> On `project.scrum.product.backlog` the Orbit form does NOT put the requirement in `description`. It saves
> the form's **Description** into **`for_then`** (labelled "For") and **Acceptance Criteria** into
> **`acceptance_testing`** ("Proof of acceptance"). `description` ("Wants") holds only a one-paragraph summary.
>
> Planning from `description` alone therefore produces confident, detailed, WRONG artifacts. Reported from a
> real run: the generated plan contradicted the BA's story in five places and was approved and synced to Orbit
> before a human noticed. Both fields were populated on that story the whole time.
>
> So: read `for_then` and `acceptance_testing` too, and treat the requirement as **whichever of them is
> populated**, falling back to `description` only when they are empty. If ALL THREE are empty, **STOP** — do
> not invent the requirement from the title:
>
> > ⛔ REQ-nnnnn has no requirement text: `for_then`, `acceptance_testing` and `description` are all empty.
> > Ask the BA to fill the story before planning it.
>
> A `project.task` (milestone) has no `for_then`/`acceptance_testing` — `description` is the contract there,
> and the same "refuse to plan from an empty story" rule applies.
  limit: 100
```

- If the list is **empty** → STOP and report there is nothing ready to pick in the configured sprint/milestone (do NOT ask the user to invent a task).
- Otherwise use **AskUserQuestion** to let the user pick one. Show `backlog_number`/name (+ short description). The picked item IS the change — do not ask "what do you want to build?".

Store: `selected_item_id`, `selected_item_name`, `work_item_model`.

**C. Derive the change name** from the item title → kebab-case (e.g. "HL - Commercial Theme Changes (RFQ Compatibility)" → `hl-commercial-theme-changes-rfq-compatibility`).

**C2. Derive the workflow schema from the item's priority** (see *Schema selection from priority* below). Map the picked item's `priority_id` name → schema and store `derived_schema`. The propose command uses it for `openspec new change --schema <derived_schema>` (an explicit user `--schema` still wins).

**D. Move the item to the on-pick stage** (`TL Review` for sprint, `In Progress` for milestone):
```
write on <work_item_model>
  ids: [<selected_item_id>]
  values: {stage_id: <on_pick_stage_id>}
```

**E. Write orbit-link.yaml** to `<changeRoot>` (after `openspec new change` creates it):
```yaml
orbit_link_type: <sprint|milestone>
orbit_work_item_model: <project.scrum.product.backlog | project.task>
orbit_item_id: <selected_item_id>
orbit_item_name: "<selected_item_name>"
orbit_project_id: <project_id>
orbit_container_field: <sprint_id | milestone_id>
orbit_container_id: <container_id>
orbit_priority: "<High|Med|Low|(none)>"   # from priority_id (display only)
orbit_derived_schema: <intent-driven|spec-driven|minimalist>   # schema chosen from priority
linked_at: "<YYYY-MM-DD>"
```

No PDLC sub-task/sub-record is created — the picked story/task IS the tracked item.

---

## Schema selection from priority

The Orbit work item carries a **priority** that selects the PDLC workflow schema automatically — higher priority gets a more rigorous schema. This runs inside `PROPOSE_PICK` (step **C2**) for BOTH `link_type`s and produces `derived_schema`, which the propose command passes to `openspec new change --schema`.

**Where the priority lives:**
- **sprint** (`project.scrum.product.backlog`): field `priority_id` — a many2one to `backlog.priority`; the read returns `[id, "<name>"]`. Match on the **name**, case-insensitive (the record id is not stable across instances).
- **milestone** (`project.task`): read `priority_id` if the field exists on `project.task`. It may **not exist yet** — in that case, or when empty, use the default. (Orbit will add this field to `project.task`; once present the same mapping applies with no skill change.)

**Mapping (match `priority_id` name, case-insensitive):**

| Priority name | Schema |
|---|---|
| `High` (contains "high") | `intent-driven` |
| `Med` (contains "medium" / "med") | `spec-driven` |
| `Low` (contains "low") | `minimalist` |
| empty / field absent / unrecognised | **`intent-driven`** (safe default — most rigorous) |

**Precedence** (highest wins): explicit user `--schema` → priority-derived schema → `openspec/config.yaml` active `schema:`.

Store the resolved values so the caller and `orbit-link.yaml` can record them: `orbit_priority` (the display name or `(none)`) and `orbit_derived_schema` (the mapped schema). If Orbit cannot be read for priority, fall back to the config active schema (do NOT hard-block — schema selection is non-blocking, unlike the pick itself).

---

## Operation: PROPOSAL_APPROVED

**When:** The change's planning artifacts are complete AND the user approves them at the end of `/opsx:propose`. If the user declines, do nothing. **This fires for EVERY schema** (intent-driven, spec-driven, minimalist, …): the spec + tasks payload is built from `specs/**/spec.md` and `tasks.md`, which all schemas produce — do NOT skip it just because a schema has no `proposal.md` (e.g. minimalist).

1. Read `<changeRoot>/orbit-link.yaml`. If absent, skip.
2. Build the spec + tasks payload from the change's artifacts (see *Content Guidelines*).
3. **sprint** (`project.scrum.product.backlog`):
   ```
   write on project.scrum.product.backlog
     ids: [<orbit_item_id>]
     values: {
       specs: "<HTML spec summary>",
       todo_tasks: "<HTML task checklist>",
       stage_id: <tl_approved_id>
     }
   ```
   (Writes both fields AND advances the story to `TL Approved` in one call.)
4. **milestone** (`project.task`): read current `description`, then append the spec + tasks HTML block. **No stage change.**
   ```
   write on project.task
     ids: [<orbit_item_id>]
     values: {description: "<existing_description><spec+tasks HTML>"}
   ```
> ⚠ **A read-back proves the value PERSISTED, not that anyone can SEE it.** Reported from a real run: the spec
> (19,256 chars) and task list (9,317 chars) were written, read back intact, and rendered on **none** of the
> Orbit form's three tabs — the fields are simply not on the form's layout. The user opened the story and found
> it empty. This is not self-diagnosable from the API: `ir.ui.view` is denied to the API account and to a normal
> user, and `?debug=1` bounces back to `debug=0`.
>
> So after a successful read-back, tell the user WHERE the content went and that visibility could not be
> confirmed — do not report a bare "synced to Orbit":
>
> > ✅ Spec + tasks written to <model> <id> (fields: `specs`, `todo_tasks`) and read back intact.
> > ⚠ Whether your Orbit form DISPLAYS those fields is a per-instance layout setting this tool cannot check.
> > If the story looks empty, ask your Orbit admin to add them to the form — the data is there.

5. **Verify the write landed — never report success without a read-back.** Re-read the record (`specs`+`todo_tasks`+`stage_id` for sprint; `description` for milestone) and confirm the new content is present. If it did not persist, retry the write **once**; if it still fails, print a **visible** warning (not a silent log): `⚠ Orbit PROPOSAL_APPROVED did not persist for <model> <id> — spec/tasks NOT synced. Re-run or sync manually.` Being non-blocking means the PDLC workflow continues — it does NOT mean the failure is hidden from the user.

---

## Operation: ARTIFACT_RESYNC

**When:** A planning artifact (`proposal.md`, `specs/**/spec.md`, `design.md`, `tasks.md`) is **changed after `PROPOSAL_APPROVED`** — e.g. the developer requests a condition/scope change during `/opsx:apply`, or a fix during `/opsx:verify` revises the plan, or a spec/artifact is edited at archive (the delta → main spec sync, or any artifact change) before `ARCHIVE_COMPLETE`. Fire it **once, after the edits are saved**, so Orbit mirrors the updated artifacts. Do NOT fire it when no artifact changed (a normal apply/verify that only edits code triggers nothing).

**Purpose:** keep the Orbit `specs`/`todo_tasks` (sprint) or the `description` spec+tasks block (milestone) truthful when the plan changes mid-flow. It is a **field update only — no stage change.**

1. Read `<changeRoot>/orbit-link.yaml`. If absent, skip.
2. Rebuild the spec + tasks payload from the **current** artifacts (see *Content Guidelines*), reflecting `tasks.md` **exactly as it stands now** — keep whatever checkbox state it currently has (`- [x]` → ☑, `- [ ]` → ☐). Do not force-tick or force-untick; mirror reality.
3. **sprint** (`project.scrum.product.backlog`): overwrite the two fields, **no stage change**:
   ```
   write on project.scrum.product.backlog
     ids: [<orbit_item_id>]
     values: { specs: "<updated HTML spec>", todo_tasks: "<updated HTML tasks>" }
   ```
4. **milestone** (`project.task`): read the current `description`, then **replace this change's previous PDLC spec+tasks block** with the updated one (do not append a duplicate; keep any surrounding history). **No stage change.**
5. **Verify the write landed** — read back (`specs`+`todo_tasks` for sprint; `description` for milestone) and confirm the update is present. On failure, retry once, then print a visible warning: `⚠ Orbit ARTIFACT_RESYNC did not persist for <model> <id> — updated spec/tasks NOT synced.` Non-blocking: the workflow continues.

Idempotent — running it again with no further edits writes the same content.

---

## Operation: APPLY_PICK

**When:** Before implementation starts in `/opsx:apply` — on the FIRST apply of a change, and again on every later
apply of the same change (verify sent work back, or an apply session ended before it finished). A later apply finds
the item already moved by the first one, so it must continue it, never block on it or re-pick another.

**bug change** (`orbit_item_kind: bug` in `orbit-link.yaml`, either link_type): No re-pick and no stage change. The
bugs were picked by `BUG_PICK` and stay at `bugs.in_progress_status` until `BUG_COMPLETE` at archive; the parent is
not moved. Read `orbit-link.yaml` and continue `/opsx:apply` with that change. Never include a bug change in the
sprint pick below.

**sprint:** `Business Go` is set **manually by the BA Manager** between propose and apply — a separate,
later session. So `/opsx:apply` does NOT reuse the propose selection; it re-picks from Orbit. PDLC never sets
`Business Go` itself.
1. **Gather local links:** read every active change's `<changeRoot>/orbit-link.yaml` where
   `orbit_link_type: sprint` and `orbit_item_kind` is absent or `story`, and collect their `orbit_item_id`s (the
   stories proposed in THIS repo that are not archived yet).
2. Resolve `Business Go` and `In Progress`; list this repo's linked stories in either stage:
   ```
   search_read on project.scrum.product.backlog
     domain: [["project_id","=",<project_id>], ["id","in",[<local link ids>]], ["stage_id","in",[<business_go_id>,<in_progress_id>]]]
     fields: [id, name, backlog_number, stage_id]
   ```
3. That is the **actionable set**: a story in `Business Go` is ready for its first apply; a story already in
   `In Progress` is **continuing** — an earlier apply of its change moved it there (verify sent work back, or the
   apply was interrupted).
4. **Hard-block — do NOT fall back to a manual/unrelated change name.** Stop and report if:
   - Orbit is unreachable → `⛔ Orbit unreachable — cannot list Business Go stories. Reconnect and retry.`
   - The actionable set is empty → `⛔ No story proposed in this repo is in Business Go (or already In Progress) — BA Manager approval pending. Nothing to apply.`
5. **AskUserQuestion** over the actionable set (even if only one), labelling each `(ready — Business Go)` or
   `(continuing — In Progress)`. When the user already named the change, put its story first. The picked story IS
   the change to apply.
6. **Continuing an apply.** A story picked from `In Progress` is already where apply puts it: **Do NOT write the stage**
   (no write, no read-back), and continue `/opsx:apply` with its matched local change. A story picked from
   `Business Go`: move it to `In Progress`, read it back, then continue.

**milestone:** No re-pick and no stage change. The task is already at `In Progress` from `PROPOSE_PICK` — on the
first apply and on every later one; read `orbit-link.yaml` and continue `/opsx:apply` with that change.
---

## Operation: ARCHIVE_COMPLETE

**When:** In `/opsx:archive`, BEFORE the `mv` that moves the changeRoot directory. **This is the ONLY place task checkboxes are ticked in Orbit** — apply does not touch the fields.

1. Read `<changeRoot>/orbit-link.yaml`. If not found, skip.
2. **Tick the completed tasks** — re-read `tasks.md` (now with completed `[x]` boxes) and rebuild the task list as HTML with the real checkbox state (`- [x]` → ☑, `- [ ]` → ☐), so Orbit matches reality (at `PROPOSAL_APPROVED` every box was ☐; now they MUST show ☑).
   - **sprint** (`project.scrum.product.backlog`): overwrite `todo_tasks` with the rebuilt (ticked) list.
   - **milestone** (`project.task`): read the current `description`, replace its previous "To-Do Tasks" block with the rebuilt (ticked) one, and append `PDLC complete ✓ — archived <YYYY-MM-DD>`.
3. Resolve the `Testing` stage by name and move the work item to `Testing` (same target for both types). For **sprint**, do this in the SAME write as step 2 to save a round-trip:
   ```
   write on <orbit_work_item_model>
     ids: [<orbit_item_id>]
     values: {stage_id: <testing_id>, todo_tasks: <ticked HTML>}   # sprint: fields + stage together
   ```
4. Read back to confirm: `todo_tasks` boxes show ☑ (sprint) / `description` updated (milestone), and `stage_id` = `Testing`.

---

## Operation: SUGGEST_CREATE

**When:** `/opsx:propose` and `/opsx:apply` call this once per out-of-scope item **the user has
explicitly confirmed**. Never call it for a suggestion the user has not seen and said yes to, and
never loop it over a list you generated yourself.

**Purpose:** capture work that is genuinely outside the current change as its own Orbit work item, so
it is tracked instead of being silently absorbed (scope creep) or silently dropped.

**Input from the caller:** `title` (one line), `body` (what and where — file/capability/endpoint, and
why it is out of scope), and the change's `<changeRoot>/orbit-link.yaml` for `orbit_link_type`,
`orbit_project_id` and `orbit_container_id`.

1. Read `<changeRoot>/orbit-link.yaml`. If it is absent there is no Orbit context — return
   `not created (no orbit-link.yaml)` and let the caller keep the local record.

2. **sprint** → create a story on `project.scrum.product.backlog`:
   ```
   create on project.scrum.product.backlog
     values: {
       name: "<title>",
       description: "<body>\n\nRaised by PDLC from change <change-name>.",
       project_id: <orbit_project_id>
     }
   ```
   **Set `project_id` and NOTHING else about placement — no `sprint_id`, no `stage_id`, no `state`.**
   The item lands in the PRODUCT BACKLOG, un-sprinted (`sprint_id: false`) and un-triaged
   (`state: draft`, `stage_id: false`). Verified against live Orbit: `project_id` alone is accepted.

   *Why not the current sprint.* Work noticed mid-change is unplanned. Putting it in the running
   sprint silently enlarges a commitment the team already made, and nobody decided to take it on. The
   product backlog is where unscheduled work belongs; the PO moves it into a sprint when they choose.

   *`project_id` is also what makes the create succeed.* Orbit scopes create by project membership:
   a create with no `project_id` is refused (`doesn't have 'create' access`) even for an account that
   can create inside its own projects. Always send it.

   **Do NOT set `stage_id` and do NOT set `state`.** A newly raised story must land un-triaged —
   `state: draft`, `stage_id: false` — exactly like one a human raises; that is how every untriaged
   story in Orbit looks. Putting it straight into `BA Approved` would inject unreviewed work into the
   propose pick-list, and `stage_id` does not hold while `state` is `draft` anyway (see the sprint
   write gotcha above).

3. **milestone** → create a task on `project.task`. This model has **six required fields beyond the
   title**; a create that omits any one of them is rejected:
   ```
   create on project.task
     values: {
       name: "<title>",
       description: "<body><br/><br/>Raised by PDLC from change <change-name>.",
       project_id: <orbit_project_id>,                  # REQUIRED
                                                        # NO milestone_id - see below
       type: "task",                                    # REQUIRED — "task" | "issue"
       state: "01_in_progress",                         # REQUIRED — the open state every task carries
                                                        # NO stage_id - see below
       task_planned_hours: 1,                           # REQUIRED and MUST BE > 0 (see below)
       start_date: "<today YYYY-MM-DD>",                # REQUIRED (date)
       date_deadline: "<today YYYY-MM-DD> 00:00:00"     # REQUIRED (datetime, SPACE not "T")
     }
   ```
   **Two traps, both verified by a real create — reading existing records will mislead you:**
   - **`date_deadline` must be `YYYY-MM-DD HH:MM:SS` with a space.** Orbit *returns* the ISO
     `2026-09-17T00:00:00` form on read, but *rejects* it on write:
     `time data '...T00:00:00' does not match format '%Y-%m-%d %H:%M:%S'`.
   - **`task_planned_hours` must be greater than zero.** A server-side rule rejects `0` with
     `Total Planned Hours Must Be Greater Then Zero.` — even though plenty of existing tasks hold
     `0.0`, because those predate the rule. Send `1` as the placeholder.

   `1` hour and a same-day deadline are placeholders, not estimates: Orbit demands the fields and
   PDLC has no basis on which to size the work. Say so when you report the created item, so a human
   re-plans it.

   **No `milestone_id` and no `stage_id`, for the same reason as the sprint path.** `To Do` inside the
   current milestone is exactly what `PROPOSE_PICK` filters on, so setting it would put unreviewed work
   straight into the next propose pick-list — the thing the sprint path deliberately avoids by not
   setting `BA Approved`. And a follow-up noticed mid-change is unplanned work; adding it to the
   milestone in flight enlarges a commitment nobody agreed to.

   **Consequence to state when you report it:** the item is raised but NOT yet pickable by PDLC. It
   sits in the project for a human to place into a milestone and move to `To Do`. That is the intended
   triage step, not a defect — say so, so nobody waits for it to appear in a pick-list.

4. **Read the record back** by the returned id and confirm `name` and the container field landed. A
   create that returns an id without a read-back is not proof — the same rule as every other write here.

5. Return `{id, display_number, model}` to the caller — `backlog_number` for a story, `id` for a task
   — so it can write the local record in `suggested-tasks.md`.

**⛔ An error from `create` does NOT mean nothing was created. Never retry blind.** Verified on live
Orbit: a create carrying `task_planned_hours: 0` returned
`Total Planned Hours Must Be Greater Then Zero.` **and created the record anyway** — the rule fires
after the row exists and does not roll it back. Retrying on that error produced a duplicate task.

So on ANY error from `create`:
1. **Search before you retry.** `search_read` the work-item model for `name` = `<title>` in the same
   `project_id` and container, ordered `create_date desc`, limit 5.
2. **If a match exists, the create SUCCEEDED** despite the error. Report that id, fix nothing, and do
   NOT create a second one. If a required field is wrong on it (e.g. `task_planned_hours: 0`), `write`
   the correction to that record rather than creating a replacement.
3. **Only if no match exists** is it a true failure.

**Failure is non-blocking.** After the search confirms nothing was created, print a visible warning —
`⚠ Orbit SUGGEST_CREATE failed for "<title>" — not created. It is recorded in suggested-tasks.md.` —
and return `not created`. The caller keeps the local record and the lifecycle continues.

**The read-back in step 4 — not the create's return value — is what decides success.**

---

<!-- ORBIT-BUG-OPS -->
## Bug work items — the `project.bug` model

Bugs are a **separate Odoo model**, not a typed story/task. Everything below is verified against live Orbit.

| Field | Type | Meaning |
|---|---|---|
| `bug_number` | char | display id, e.g. `BUG-11532` |
| `bug_title` | char | short title |
| `name` | text | "Bug Description" — the body |
| `description` | text | "Add Comments" |
| `status` | selection | **the bug's own state — see the warning below** |
| `priority` | selection | `0` \| `1` \| `2` |
| `type_id` | many2one → `project.bug.type` | Issue Type (read the `[id, name]` pair off the bug; the type model itself is not readable by the API account) |
| `task_id` | many2one → `project.task` | **parent for `link_type: milestone`** |
| `backlog_id` | many2one → `project.scrum.product.backlog` | **parent for `link_type: sprint`** |
| `project_id` / `sprint_id` / `milestone_id` | many2one | container refs |
| `user_id` | many2one → `res.users` | assignee |

> ⚠ **Bugs do NOT use `stage_id`.** Stories and tasks move through `project.task.type` stages resolved by name;
> a bug carries its own `status` **selection**. Observed values: `new`, `query`, `pending`, `client_waiting`,
> `pass`, `done`, `no_need`, `close`. **Never** apply the stage-resolution steps from the sections above to a bug —
> write `status` directly with one of the configured values.

> ⚠ **`bug_count` on `project.task` / `project.scrum.product.backlog` is COMPUTED, not stored.** You cannot filter
> or order by it (`search_read` fails with *"Cannot convert … to SQL because it is not stored"*). To find parents
> that have bugs, query `project.bug` and group by the parent field **client-side**.

A bug may carry BOTH `task_id` and `backlog_id`. Always resolve the parent by the configured `link_type`:
`milestone` → `task_id`, `sprint` → `backlog_id`. Bugs with neither are ignored by this lane (they are a rounding
error in practice — 2 of 1843 live).

### `bugs:` config block (in `openspec/orbit.yaml`)

The bug lane is **gated on the presence of this block** — absent means `/opsx:bug` STOPs and tells the user to add
it. Status names are project-configurable because they are Odoo selection values.

```yaml
bugs:
  pick_status: [new, query]        # statuses that count as OPEN and appear in the picker
  in_progress_status: pending      # set on each picked bug (omit to leave status unchanged at pick)
  done_status: pass                # set on each bug that ends GREEN at archive
  max_batch: 6                     # warn + confirm above this many bugs in one change
```

---

## Operation: BUG_PICK

**When:** First thing in `/opsx:bug`, before `openspec new change` runs. **Blocking** — like the other pickers, if
Orbit cannot be reached this must hard-fail so the command STOPs; never fall back to asking the user to type a bug.

**Purpose:** pick ONE parent story/task, then select which of ITS open bugs to fix together in a SINGLE change.

**A. Preconditions.** Read `openspec/orbit.yaml`. Require `task_source: orbit` (or the backward-compatible
"orbit.yaml exists" rule) AND a `bugs:` block — otherwise STOP with the message above. Resolve
`parent_field` = `task_id` (milestone) or `backlog_id` (sprint), and `parent_model` accordingly.

**B. Find parents that HAVE open bugs.** Because `bug_count` is unusable, query bugs and group client-side:

```
search_read on project.bug
  domain: [["project_id","=",<project_id>], ["status","in",<bugs.pick_status>],
           ["<parent_field>","!=",false]]
  fields: [id, bug_number, bug_title, name, status, priority, type_id, <parent_field>]
  limit: 400
```

Group the rows by `<parent_field>` (the `[id, name]` pair). Each group is one candidate parent, with its open-bug
count. If there are **no groups** → STOP: "No open bugs in project <id> for statuses <pick_status>." Do NOT invent
work.

**C. Pick the parent.** Use **AskUserQuestion**, listing each parent as `<name> — N open bug(s)`, most bugs first.
The picked parent IS the change.

**D. Pick the bugs within that parent.** Show every open bug of the chosen parent — `BUG-nnnnn · p<priority> ·
<status> · <bug_title>` — and let the user select which to include. Default to ALL of them; the user may take a
subset. If the selection exceeds `bugs.max_batch`, warn that a batch this size will not fit one working day
(a change over ~6 top-level tasks historically spans days) and ask for explicit confirmation before continuing.

**E. Derive the change name** from the PARENT, not from any single bug — kebab-case, prefixed `bugfix-`:
e.g. "QA Cycle 1: Individual and corporate KYC Periodic Forms flow" → `bugfix-qa-cycle-1-kyc-periodic-forms`.

**F. Move each selected bug to `bugs.in_progress_status`** (skip if that key is absent):
```
write on project.bug
  ids: [<all selected bug ids>]
  values: {status: "<in_progress_status>"}
```
Record each bug's ORIGINAL status first — de-scoping (below) restores it.

**G. Write `orbit-link.yaml`** to `<changeRoot>` in the **one-to-many** bug form (see the reference at the end).

---

## Operation: BUG_COMPLETE

**When:** In `/opsx:archive` for a change whose `orbit-link.yaml` has `orbit_item_kind: bug`, BEFORE the directory
is moved. Replaces `ARCHIVE_COMPLETE` for bug changes.

1. Read `orbit-link.yaml`. Require a green per-bug verdict — every bug row in `.bug-gate-result` must be
   `RED→GREEN`. If any row is not green, **STOP**: the change is not archivable.
2. **Per bug**, write `status: <bugs.done_status>` on `project.bug`. Do this per id (not one bulk write) so a
   partial failure is attributable.
3. **On the PARENT only**, write the spec + tasks exactly as `ARCHIVE_COMPLETE` does for that `link_type`
   (`todo_tasks`/`specs` for sprint, appended `description` for milestone), and append a per-bug summary line:
   `BUG-11532 — fixed, regression scenario added (RED→GREEN)`.
   The plan lives in ONE place; each bug record carries only its own status plus that line.
4. **Read back** both the bug statuses and the parent write. On failure retry once, then print a visible warning —
   never report success without a read-back.

### De-scoping a bug (partial completion)

A bug that cannot be reproduced, or that turns out to need a product decision, may be **explicitly dropped** so the
rest of the batch can ship. It is never silent:
1. The user must confirm the drop.
2. Restore that bug's ORIGINAL status from `orbit-link.yaml` (do not leave it in `in_progress_status`).
3. Remove it from `orbit-link.yaml` `bugs:` and record it under `descoped:` with the reason.
4. Note it in the change's tasks/spec so the archive record is truthful.
Without this, one unreproducible bug holds an otherwise-complete batch hostage.

---

## Content Guidelines — spec + tasks payload

Push the **FULL content of the spec and tasks artifacts, verbatim** — do NOT summarize, rephrase, condense, or drop any requirement, scenario, step, task, or acceptance criterion. The Orbit record must match `spec.md` and `tasks.md` exactly. Convert the Markdown faithfully to HTML — this is a format change only, never a content change.

**Markdown → HTML conversion rules (apply to both spec and tasks):**
- `##`/`###`/`####` headings → `<h4>`/`<h5>`/`<h6>` (keep the heading text verbatim).
- `- ` / `* ` bullets → `<li>` inside a `<ul>`.
- `- [ ]` task → `<li>☐ <text></li>`; `- [x]` → `<li>☑ <text></li>` (keep the task number and full text).
- `**bold**` → `<strong>`, `` `code` `` → `<code>`.
- Preserve Gherkin keywords (GIVEN/WHEN/THEN/AND), scenario titles, task numbers, and acceptance criteria exactly as written.

**Spec payload** (→ `specs` field for sprint; part of the appended `description` block for milestone): the entire content of every `specs/**/spec.md` for the change, converted per the rules above — every `### Requirement`, every `#### Scenario`, and every GIVEN/WHEN/THEN/AND line included.

**Tasks payload** (→ `todo_tasks` field for sprint; part of the appended `description` block for milestone): the entire content of `tasks.md`, converted per the rules above — every section heading, every numbered task line with its checkbox, and the Acceptance Criteria section.

For **milestone**, wrap both under a dated header when appending to `description`:
```html
<hr/><p><strong>PDLC — &lt;change-name&gt; (&lt;YYYY-MM-DD&gt;)</strong></p>
<h4>Specification</h4> …full spec HTML…  <h4>To-Do Tasks</h4> …full tasks HTML…
```

---

## Append Pattern (milestone `description` only)

Always **read → append → write**. Never overwrite an existing `description`. If it is null/empty, treat as empty string. Sprint `specs`/`todo_tasks` are dedicated fields and are written (replaced) directly.

---

## orbit-link.yaml Reference

Location: `<changeRoot>/orbit-link.yaml`

```yaml
orbit_link_type: sprint                              # or milestone
orbit_work_item_model: project.scrum.product.backlog # or project.task
orbit_item_id: 18474                                 # story/task ID in Orbit
orbit_item_name: "HL - Commercial Theme Changes"     # display name
orbit_project_id: 5266                               # project ID
orbit_container_field: sprint_id                     # or milestone_id
orbit_container_id: 1158                              # sprint/milestone ID
orbit_priority: "High"                               # priority_id name (display only)
orbit_derived_schema: intent-driven                  # schema mapped from priority
linked_at: "2026-08-10"
```

### Bug form (`/opsx:bug`) — ONE change, MANY bugs

A bug change links a PARENT plus a LIST of bugs. Every stage/status write, tick and read-back iterates `bugs:`.

```yaml
orbit_item_kind: bug                                 # absent/"story" = the normal story|task flow
orbit_link_type: milestone                           # or sprint
orbit_parent_model: project.task                     # or project.scrum.product.backlog
orbit_parent_field: task_id                          # or backlog_id
orbit_item_id: 100180155                             # the PARENT story/task id
orbit_item_name: "QA Cycle 1: Individual and corporate KYC Periodic Forms flow"
orbit_project_id: 416
orbit_container_field: milestone_id                  # or sprint_id
orbit_container_id: 100004943
orbit_derived_schema: bug-fix
linked_at: "2026-09-07"
bugs:                                                # the batch — order is the fix order
  - id: 11532
    number: "BUG-11532"
    title: "Branch Manager"
    priority: "1"
    original_status: "query"                         # restored verbatim if this bug is de-scoped
  - id: 11535
    number: "BUG-11535"
    title: "URL Acess"
    priority: "2"
    original_status: "new"
descoped: []                                         # [{number, reason, restored_status}] — see De-scoping
```

**`orbit_item_kind` is the switch.** `archive` routes to `BUG_COMPLETE` when it is `bug`, and to
`ARCHIVE_COMPLETE` otherwise. Never mix a bug batch and a story in one change.

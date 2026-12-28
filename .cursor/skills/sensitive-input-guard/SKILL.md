---
name: sensitive-input-guard
description: Scan user-supplied text for secrets and personal data BEFORE the PDLC uses it. Stops the workflow when a credential, key, payment detail, or government ID is pasted into a prompt, story, or command argument. Invoked by the entry-point commands (propose / new / ff / explore / capability-map).
---

# Sensitive Input Guard

**Purpose:** a PDLC prompt becomes permanent. Whatever the user pastes can end up in `proposal.md`, `design.md`,
`tasks.md`, a git commit, and — when a task backend is configured — written back to Orbit or a Google Sheet.
A secret pasted once is therefore a secret published to everyone with repo or backlog access.

This guard runs **before** any of that happens.

> One-line mental model: **scan the input, stop on a secret, never repeat the value back.**

---

## 1. When to run

Run this scan on **every piece of user-supplied text** the PDLC is about to consume, before it is used:

- the command argument (`/opsx:propose <text>`, `/opsx:new`, `/opsx:ff`, `/opsx:explore`, `/opsx:capability-map`)
- a pasted user story, requirement, brief, bug report, or acceptance criteria
- any file content, log, stack trace, config snippet, or screenshot text pasted inline into the conversation
- the answers a user gives during `grill-me` or any clarifying question

It is **not** this guard's job to scan the existing repository for committed secrets — that is
`openspec-code-review` Layer 1. This guard covers what the **user types or pastes**.

## 2. Classify — two tiers

Judge the **value**, not the topic. Text that *talks about* credentials is fine; text that *contains* one is not.

### Tier BLOCK — hard stop, no override

| Category | Examples of what to look for |
|---|---|
| Passwords / passphrases | a real password given as a value (`password = Wintr#2026!`), not the word "password" |
| API keys & tokens | API keys, bearer / access / refresh tokens, JWTs (`eyJ...`), OAuth client secrets, webhook signing secrets |
| Cloud credentials | AWS access key ids (`AKIA…`) + secret keys, Azure storage keys / SAS tokens, GCP service-account JSON |
| Private keys & certs | `-----BEGIN … PRIVATE KEY-----`, PKCS#12/PFX blobs, SSH private keys |
| Connection strings with credentials | `Password=…`, `pwd=…`, `mongodb+srv://user:pass@…`, `postgres://user:pass@…` |
| `.env` contents | a pasted environment file, or `KEY=value` lines carrying real secrets |
| Payment data | card PAN, CVV / CVC, expiry, bank account numbers, IBAN, SWIFT, IFSC + account pairs |
| Government / national IDs | Aadhaar, PAN card, SSN, passport number, driving licence, voter ID, any national ID number |

### Tier CONFIRM — stop and ask

| Category | Examples |
|---|---|
| Personal data of real people | a named individual with their email, phone, home address, or date of birth |
| Bulk personal data | a list, dump, or table of real customer / employee records |
| Sensitive personal records | health, biometric, salary or compensation tied to a named person |
| Real production data pasted as sample data | a copied production row, customer export, or support-ticket transcript |

### NOT sensitive — do not flag (avoid false positives)

- Describing work on auth: *"add password reset"*, *"rotate API keys quarterly"*, *"store the token in Key Vault"*.
- Obvious placeholders: `<token>`, `xxx`, `changeme`, `dummy`, `REDACTED`, `test@example.com`, `user/pass`.
- Public, non-secret identifiers: public URLs, ticket ids, branch names, module names, config **key** names
  (`ConnectionStrings:Default` is a key; the value with a real password is the secret).
- Local development values with no real credential (`Server=localhost;Trusted_Connection=True`).
- Test fixtures that are clearly fabricated and not tied to a real person.

**When genuinely uncertain, treat it as CONFIRM, not BLOCK** — ask the user rather than guessing wrong in either
direction. A false BLOCK wastes a run; a missed secret is published permanently.

## 3. Act

### On BLOCK

1. **STOP.** Do not create the change directory, do not write any artifact, do not run further steps.
2. **Never repeat the value.** Do not echo, quote, restate, paraphrase, partially mask, or summarise it — not in
   chat, not in an artifact, not in a commit message, not in a task-backend write. Naming the *category* and the
   *location* is enough.
3. **Do not sync anything** to Orbit / Google Sheet / any backend for this run.
4. Report exactly this shape:

   > ⛔ **Sensitive information detected in your input — stopped before anything was written.**
   > Category: `<category>` · Found in: `<where, e.g. "line 3 of the pasted story">`
   > Nothing was created, saved, or synced, and the value has not been repeated back.
   > **Re-run with the value removed** or replaced by a placeholder such as `<API_KEY>`.
   > If this is a live credential, **rotate it now** — it may persist in terminal scrollback and client logs.

5. Wait for a fresh, clean input. Do not offer to "continue anyway" — there is no override for this tier.

### On CONFIRM

1. **Pause** and tell the user what category was found and where — again without repeating the value.
2. Ask whether to proceed.
3. If they say yes, continue **but keep the value out of every artifact**: write a placeholder or a general
   description (`<customer email>`, "the reporting user") instead of the real data. The artifact must remain
   useful without carrying the personal data.
4. If they say no, stop and wait for revised input.

### On CLEAN

Continue the command silently. Do **not** announce that the scan passed — it should be invisible when nothing
is wrong.

## 4. If it is discovered late

If a secret is noticed **after** artifacts were already written:

1. Stop immediately.
2. Tell the user which files may contain it, by path.
3. **Do not silently scrub and continue**, and do not commit — the user decides how to handle it.
4. Advise rotating the credential; if it was already committed, say plainly that removing it from the working
   tree does not remove it from git history.

## 5. Portability

This guard is prose, deliberately. Only the agent can see the user's prompt — no script can — so the check runs
identically on every AI client and every operating system, with no runtime, no dependency, and no per-stack
configuration. It applies to any technology project.

Policy switch: `.pdlc/agent-policy.yaml` → `security.sensitive_input_scan`. It is `true` by default; setting it
to `false` disables the scan and should only be done for a repository that never receives external input.

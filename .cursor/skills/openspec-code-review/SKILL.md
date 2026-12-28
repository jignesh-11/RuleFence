---
name: openspec-code-review
description: Review written code for quality, security, architecture compliance, and
  performance. Reads project stack from openspec/config.yaml and applies universal +
  stack-inferred + project-specific rules. Run after apply, before /opsx:verify.
license: MIT
metadata:
  author: openspec
  version: "1.0"
---

<!-- REVIEW-COVERAGE-3.11 -->
**Review the WHOLE change in one pass, and record it (3.11).** Review every changed file, and every existing
endpoint, action or screen this change newly exposes to a role or path, BEFORE you report. Report ALL findings in
ONE list - never stop at the first few: a review that drips findings makes verify send work back round after
round. Record the coverage in `<changeRoot>/review-coverage.md`:

- `## Files reviewed` - a row per changed file, ticked `[x]` once you have reviewed its changed sections;
- `## Exposure review` - each existing endpoint, action or screen this change gives a new role or path access to,
  ticked (or "No new exposure.");
- `## Findings` - every finding in one list, each with an id, severity, `file:line`, and whether it is a `fix`
  (apply can do it) or a `decision` (needs the developer) - or "No findings.".

**HIGH findings — disposition + id (3.15).** For a change created on 3.15, a HIGH or critical finding must be either FIXED or deferred naming an accountable **person or an Orbit ticket id** (e.g. `deferred, ORBIT-123` or `deferred by Jane`) — a bare `decision`/`defer`, or "no fix applied", is not enough and `review-coverage-check.cjs` blocks it (an in-flight change created before 3.15 is grandfathered). Also emit each finding to the run log with a stable `finding_id` so its end-state disposition is counted once, not double-counted across rounds: `node .pdlc/pdlc-log.cjs <change> review.finding gate=<gate> severity=<sev> disposition=<fixed|deferred|open|rejected-false-positive> finding_id=<id>`.

`node .pdlc/review-coverage-check.cjs <change>` checks this at verify: a changed file left unreviewed, or a
missing findings list, fails the gate.


Review all code changed in the current branch across three layers:
- **Layer 1 — Universal**: applies regardless of stack or project
- **Layer 2 — Stack-inferred**: derived from the `context:` block in `openspec/config.yaml`
- **Layer 3 — Project-specific**: from the optional `code-review:` block in `openspec/config.yaml`

Produce a PASS / WARN / FAIL report. Write the result to `<changeRoot>/.code-review-result`.
Any CRITICAL finding blocks `/opsx:verify`.

---

**Store selection:** If the user names a store or the work lives in one, run
`openspec store list --json` to discover registered store ids and pass `--store <id>`
on commands that read or write specs and changes. Without a store, commands act on the
nearest local `openspec/` root.

---

## Step 1 — Identify the change

If a change name is provided, use it. Otherwise:
- Infer from conversation context
- Auto-select if only one active change exists
- If ambiguous, run `openspec list --json` and use **AskUserQuestion** to let the user select

Announce: "Running code review for change: `<name>`"

## Step 2 — Get changeRoot

```bash
openspec status --change "<name>" --json
```

Parse the JSON to get `changeRoot` (the change folder path).

## Step 3 — Load project context

Read `openspec/config.yaml`. Extract:
- `context:` → **STACK_CONTEXT** (tech stack, language, framework, naming conventions)
- `code-review:` → **PROJECT_RULES** (treat as absent if the block does not exist)

From **STACK_CONTEXT** identify:
- **Primary language** (C#, TypeScript, Python, Java, Go, Ruby, PHP, …)
- **Framework AND its version** (ASP.NET Core 10, Spring Boot 3, Django 5, …) — apply rules and APIs that are current best practice for THAT version, and flag patterns deprecated or removed in it
- **Data access** (EF Core, Dapper, SQLAlchemy, Hibernate, GORM, ActiveRecord, Eloquent, …)
- **Frontend** (Razor/MVC, React, Vue, Angular, Blazor, DevExtreme, …)

If `openspec/config.yaml` does not exist: run Layer 1 only and note "No config.yaml — Layers 2 and 3 skipped."

## Step 4 — Identify changed files

Review scope is **this change**, not "everything this branch has ever done". Resolve it in this order and
stop at the first step that yields a non-empty list of **reviewable production files** — i.e. apply the
exclusions below before deciding a step came back empty, so a step that turns up only PDLC artifacts,
lock files or generated code falls through to the next one instead of ending the review:

**4a. Uncommitted work** — the normal case when code review runs at the end of `/opsx:apply`:
```bash
git status --porcelain          # staged + unstaged + untracked
```
If anything is listed, those files ARE the change. Use them and skip 4b/4c.

**4b. Already committed** — find the commit that introduced this change's folder and diff from its parent:
```bash
CHANGE_COMMIT=$(git log --diff-filter=A --format=%H -1 -- "<changeRoot>")
git diff --name-only "$CHANGE_COMMIT^" HEAD
```

**4c. Last resort — the branch base:**
```bash
git diff --name-only $(git merge-base HEAD origin/master 2>/dev/null \
  || git merge-base HEAD origin/main 2>/dev/null) HEAD
```

Fallback if the base branch cannot be determined:
```bash
git diff --name-only HEAD~1 HEAD
```

### ⛔ A scope that is far too WIDE fails the review just as surely as one that is too narrow

4c is a last resort because a long-lived branch makes it meaningless. Measured on a real repo: the branch was
**1,262 commits ahead of `master`**, so the merge-base diff returned **2,443 files** for a change that touched
**3**. A reviewer handed that list either burns the budget reviewing unrelated history, or quietly narrows it on
its own — undocumented, unrepeatable, and impossible to audit afterwards.

So **sanity-check the resolved list before reviewing it**:

- Compare it against what the change actually claims to touch (`tasks.md`, and the Impact Scope table in
  `proposal.md` when one exists).
- If the list is wildly larger than that — as a rule of thumb, **more than ~50 production files, or more than
  10× the Impact Scope entries** — the base is wrong, not the change. Do **NOT** review the wide list and do
  **NOT** silently trim it. Report which resolution step produced it and how many files it returned, fall back
  to the narrower scope from 4a/4b, and say in the report which scope was actually reviewed.
- The report MUST always state the resolution step used and the file count, so a reader can tell a genuinely
  small change from a review that scoped itself down to almost nothing.

This is the mirror of the submodule rule below: **"nothing was examined" and "the wrong things were examined"
must both be visible in the report, and neither may be dressed up as a PASS.**

### ⛔ Submodules: never review a list of gitlinks and call it a PASS

In a repository whose code lives in **git submodules**, the command above returns the submodule POINTERS —
directory names, not files. Every per-file check then finds nothing, and the review writes `PASS` having read
**zero lines of code**, which `/opsx:verify` trusts as a gate. Reported from a superproject where the diff was
exactly two lines, both directories.

So before reviewing, classify the list:

```bash
# Which entries are submodules (gitlinks), not files?
git submodule status --recursive 2>/dev/null | awk '{print $2}'
```

- **Any changed entry that is a submodule → recurse into it** and review the code there:
  ```bash
  cd <submodule> && git diff --name-only <old-sha> <new-sha>
  ```
  (the two SHAs are the gitlink's before/after, from `git diff <base> HEAD -- <submodule>`.)
- **If you cannot resolve the submodule's own diff** — the working tree is not initialised, or the SHAs are
  unreachable — **STOP and write `FAIL`**, not `PASS`. Reason:
  `FAIL: the change touches submodule(s) <names> and their file-level diff could not be resolved, so no code was reviewed. Initialise the submodule(s) and re-run.`

**The rule: a review that read no files is never a PASS.** If, after classification and recursion, the reviewable
file list is EMPTY while the change is non-empty, write `FAIL` and say so plainly — "no violations found" and
"nothing was examined" must never produce the same verdict. A PASS asserts that code was read and judged.

**Exclude from review:**
- Lock files: `package-lock.json`, `yarn.lock`, `*.lock`, `Pipfile.lock`, `composer.lock`
- Auto-generated: `*.g.cs`, `*.designer.cs`, `*.generated.*`, `**/Migrations/**`, `**/migrations/**`
- Binary assets: `*.png`, `*.jpg`, `*.gif`, `*.svg`, `*.pdf`, `*.ico`, `*.woff*`, `*.ttf`, `*.eot`
- Build output: `bin/`, `obj/`, `dist/`, `build/`, `node_modules/`, `.next/`, `__pycache__/`
- PDLC artifacts: `openspec/changes/`, `openspec/config.yaml`, `openspec/specs/`
- Test files: `**/tests/**`, `**/test/**`, `**/__tests__/**`, `*.test.*`, `*.spec.*`,
  `*Tests.cs`, `*Test.cs`, `*_test.*`, `test_*.py`

Read each remaining production file in full before running checks.

---

## Step 5 — Layer 1: Universal gates

Apply to every changed production file regardless of stack.

### 5a. No hardcoded secrets
CRITICAL if any file contains:
- Connection strings with embedded passwords: `Password=`, `pwd=`, `password:`
- API key patterns: `sk-`, `apikey=`, `api_key=`, `APIKEY=`, `Bearer <literal-token>`
- Private key material: `-----BEGIN RSA PRIVATE KEY-----`, `-----BEGIN EC PRIVATE KEY-----`
- Credential literals: variable assignment whose name contains `password`, `secret`, `token`,
  or `key` and whose right-hand side is a non-empty string literal (not an env-var reference)

### 5b. Error handling does not leak internals
- **CRITICAL** if exception stack traces, internal file paths, SQL error messages, or DB schema
  names are rendered directly into HTTP responses or returned to the client
- **WARN** if `catch` blocks are empty or swallow exceptions with `// ignore`, `pass`, `_ = err`
  without logging

### 5c. No development markers in production code
CRITICAL on any match (consistent with the verify gate):
- Comment markers: `TODO`, `FIXME`, `HACK`, `XXX`
- Stub tokens: `mock`, `placeholder`, `dummy`, `fake` as standalone words in identifiers or values
- Language stubs: `throw new NotImplementedException()` · `throw new Error("not implemented")`
  · `raise NotImplementedError` · `pass  # TODO`

### 5d. Input validation at external boundaries
WARN if a new or changed controller / route handler / API endpoint accepts untrusted external
input (URL params, form fields, query strings, request body) with no visible validation —
no model annotations, schema validation, guard clauses, or FluentValidation at the entry point.

### 5e. File upload security
CRITICAL if a file upload endpoint is added or changed without ALL of:
- File type/extension validation using an allowlist (not a denylist)
- File size limit enforced server-side
- Storage outside the web root, or a randomised server-side filename (user-supplied filename
  must not be used directly as the storage path)

### 5f. PII and sensitive data in logs
CRITICAL if passwords, plaintext tokens, national IDs, financial account numbers, health data,
or full payment card numbers are written to log statements (`ILogger`, `console.log`, `print`,
`logging.info`, etc.).

### 5g. Path traversal
CRITICAL if a file path is constructed from user-supplied input without canonicalisation and
root-containment checks:
- C#: `Path.GetFullPath(userInput)` + assert result starts with the allowed base path
- Node.js: `path.resolve(base, userInput)` + assert result starts with `base`
- Python: `os.path.realpath(userInput)` + assert result starts with allowed base
- Other stacks: equivalent pattern

### 5h. Unbounded queries
WARN if a list endpoint, service method, or repository call returns rows from a potentially
large table with no `Take(n)` / `.limit()` / `LIMIT` / pagination applied.

### 5i. OWASP Top 10 — code-level scan

| # | Check | Severity |
|---|---|---|
| A01 – Broken Access Control | Every state-changing endpoint has an authorisation check | CRITICAL |
| A02 – Cryptographic Failures | Sensitive data not stored or logged in plaintext | CRITICAL |
| A03 – Injection | All queries parameterised; no user input concatenated into SQL or shell commands | CRITICAL |
| A05 – Security Misconfiguration | No debug endpoints, no wildcard CORS, no open redirects using user input | WARN |
| A07 – Auth & Session Failures | Session tokens not written to logs, URLs, or cookies without Secure/HttpOnly | WARN |
| A08 – Data Integrity | No `eval()`/`exec()`/unsafe deserialization on untrusted input | CRITICAL |
| A09 – Security Logging | Failed auth, access-denied events, and privilege escalations produce a log entry | WARN |
| A10 – SSRF | HTTP requests to user-supplied URLs validated against an allowlist | CRITICAL |

Mark **N/A** if the check does not apply to the file type.

### 5j. Explicit IDOR check
CRITICAL if a user-supplied ID (route param, query string, form field) flows into a DB query
without an ownership or tenant-scope filter — even if the endpoint is authenticated.

Example of a violation: `GetJob(int id)` that queries `WHERE Id = @id` without also
asserting `WHERE TenantId = currentUser.TenantId` (or equivalent ownership check).

### 5k. Broad exception swallowing
WARN if `catch (Exception)` / `except Exception` / `rescue StandardError` catches the base
exception type and handles it only with a generic log or redirect, without re-throwing or
wrapping in a more specific type. Top-level global error handlers are exempt if they carry a
comment explaining why catching the base type is intentional.

### 5l. Shared component impact
WARN if a changed file is a shared component (a layout, partial view, shared helper, service
used by multiple pages, or base controller) and the Impact Scope table in
`<changeRoot>/proposal.md` does not list all affected callers — or `proposal.md` does not
exist.

### 5m. Magic literals
WARN if numeric or string literals appear inline (hardcoded timeouts, limits, role names, route
strings, status messages) that should be constants, enums, or configuration values.
Exempt: `0`, `1`, `-1`, `""`, `"/"`, HTTP status codes used in assertions.

### 5n. Code matches stated intent
Read `<changeRoot>/tasks.md`. For each task marked `[x]` complete, check there is a
corresponding code change visible in the diff. Flag any task that appears to have no code
backing it (note only — task completion is owned by the verify gate, not this skill).

<!-- AI-SECURITY -->
### 5o. AI / LLM features (OWASP Top 10 for LLM Applications, 2025)
Only when the diff calls a language model (an SDK or client for OpenAI, Azure OpenAI, Anthropic, Gemini, Bedrock, Mistral, Cohere or Ollama; Semantic Kernel, Microsoft.Extensions.AI, LangChain or LlamaIndex; or a `/chat/completions` or `/messages` endpoint). Otherwise mark **N/A** in one line.
This is a review lens, not a scanner: read the code path from untrusted input to the model and from the model's
output to whatever acts on it.

| # | Check | Severity |
|---|---|---|
| LLM01 – Prompt injection | Untrusted text (user input, documents, web pages, tool results, DB records) is kept separate from instructions, and cannot by itself cause a privileged action | CRITICAL if model output drives a privileged action unchecked, else WARN |
| LLM02 – Sensitive information disclosure | No secrets, other users' or tenants' data, or unnecessary PII in prompts; prompts and responses not logged with PII | CRITICAL |
| LLM05 – Improper output handling | Output encoded before rendering; never concatenated into SQL, a shell, a file path, a URL or `eval`; structured output validated against a schema | CRITICAL |
| LLM06 – Excessive agency | Tools/functions exposed to the model run with the calling user's permissions only; destructive ones need human confirmation | CRITICAL |
| LLM07 – System prompt leakage | No credentials, keys or internal URLs in the system prompt; authorisation enforced in code, not by prompt wording | CRITICAL if credentials, else WARN |
| LLM08 – Vector and embedding weaknesses | Retrieval is filtered by the caller's tenant/permissions before results reach the prompt | CRITICAL |
| LLM10 – Unbounded consumption | Max tokens, timeouts and per-user rate limits or quotas on model calls | WARN |
| LLM03 – Supply chain | Model and SDK versions pinned; no model files or pickles loaded from untrusted sources | WARN |

---

## Step 6 — Layer 2: Stack-inferred gates

Read **STACK_CONTEXT** and apply only the sub-sections whose stack is present.
Skip any sub-section that does not match the detected stack.

### C# / ASP.NET Core

| Rule | Severity |
|---|---|
| Every POST/PUT/PATCH/DELETE action has `[Authorize]` or explicit `[AllowAnonymous]` with comment | CRITICAL |
| POST actions with model binding use a dedicated DTO or `[Bind("...")]` allow-list — not the EF entity directly | WARN |
| Dapper: SQL strings use `@param` placeholders only — no `$"...{var}"` or `string.Format` interpolation inside SQL | CRITICAL |
| EF Core read queries use `.AsNoTracking()` | WARN |
| No `DbContext` injected directly into controller constructors | WARN |
| `HttpClient` resolved via `IHttpClientFactory` or DI — not `new HttpClient()` | WARN |
| Form POST actions that modify state have `[ValidateAntiForgeryToken]` | WARN |
| No `.Result` or `.Wait()` called on a `Task`/`Task<T>` inside an `async` call chain | CRITICAL |
| No `async void` methods (only acceptable for event handlers — must carry a `// event handler` comment) | CRITICAL |
| `IDisposable` objects created in method scope disposed via `using` statement or `try/finally` | WARN |
| EF Core model changes (new entity, new property, navigation change) accompanied by a migration in `Migrations/` | CRITICAL |
| No usage of types or methods marked `[Obsolete]`, and no APIs removed in the current framework version | WARN |
| `DateTime.UtcNow` used in server-side code — not `DateTime.Now` | WARN |
| No scoped service injected into a singleton (captive dependency) | WARN |
| No EF Core `.Find()`, `.FirstOrDefault()`, or navigation property access called inside a loop that iterates a result set | WARN |
| Outbound `HttpClient` calls have a timeout (via named client policy, `DefaultRequestTimeout`, or `CancellationToken`) | WARN |

### TypeScript / JavaScript / Node.js

| Rule | Severity |
|---|---|
| No `innerHTML`, `document.write`, or `v-html` (Vue) set from unsanitised user input | CRITICAL |
| No `eval()`, `new Function(string)`, or `setTimeout(string, …)` | CRITICAL |
| All `fetch`/`axios`/`got`/`superagent` calls handle errors (`.catch()` or `try/catch`) | WARN |
| No `require()` or `import()` of a path derived from user input | CRITICAL |
| Outbound HTTP calls have a timeout (`AbortSignal.timeout`, `axios` `timeout` option, etc.) | WARN |
| No `async` functions that never `await` anything | WARN |

### Python

| Rule | Severity |
|---|---|
| No `eval()`, `exec()`, `pickle.loads()`, `yaml.load()` without `Loader=yaml.SafeLoader` on untrusted data | CRITICAL |
| SQLAlchemy / psycopg2: parameterised queries only — no f-string SQL | CRITICAL |
| Django/Flask: CSRF protection enabled on state-changing views (`@csrf_protect` or global middleware) | WARN |
| `requests` / `httpx` outbound calls have a `timeout=` argument | WARN |

### Java / Spring

| Rule | Severity |
|---|---|
| No `Statement.execute(sql + userInput)` — `PreparedStatement` only | CRITICAL |
| `@PreAuthorize` or Spring Security on every protected method/endpoint | CRITICAL |
| `@RequestMapping` on state-changing endpoints specifies HTTP method | WARN |
| `RestTemplate` / `WebClient` outbound calls have a timeout configured | WARN |

### Go

| Rule | Severity |
|---|---|
| `db.Query(query, args...)` only — no string concatenation in SQL | CRITICAL |
| `http.ServeFile` path cleaned with `filepath.Clean` and verified inside allowed root | CRITICAL |
| All error returns checked — `_ = err` | WARN |
| `http.Client` outbound calls have a `Timeout` set | WARN |

### Ruby / Rails

| Rule | Severity |
|---|---|
| `params.require(…).permit(…)` strong parameters on every controller action | CRITICAL |
| No `send(params[:method])` or dynamic dispatch on user input | CRITICAL |

### PHP / Laravel

| Rule | Severity |
|---|---|
| Eloquent or Query Builder only — no raw `$db->query($userInput)` | CRITICAL |
| Laravel policies or Gates on every protected route | CRITICAL |

---

## Step 7 — Layer 3: Project-specific gates

If **PROJECT_RULES** (`code-review:` block in `openspec/config.yaml`) is present, apply each group:

- **`code-review.architecture`** rules: **WARN** if a clear violation is visible in the changed files
- **`code-review.performance`** rules: **WARN** if a violation is visible in the changed files
- **`code-review.security`** rules: **CRITICAL** if violated

If `code-review.reference` points to a file path (e.g. `openspec/code-review-context.md`) **and that file exists**, read
it and apply any additional rules listed there, using the severity markers stated in the file. The reference is
**optional** and PDLC never creates the file: if the key is absent, or points to a file that does not exist, skip this
step silently — a missing reference file is expected, is not an error, and does not affect the review outcome.

If no `code-review:` block is present: print "Layer 3: No project-specific rules — skipped."

---

## Step 8 — Generate report

```
## Code Review Report — <change-id>
Reviewed <N> production files  |  <date>

### Layer 1: Universal
| Check | Result | Notes |
|---|---|---|
| No hardcoded secrets | ✅ PASS | |
| Error handling (no leaks) | ✅ PASS | |
| No dev markers | ✅ PASS | |
| Input validation | ⚠️ WARN | OrderController.cs — new param, no validation |
| File upload security | N/A | |
| PII in logs | ✅ PASS | |
| Path traversal | N/A | |
| Unbounded queries | ⚠️ WARN | StockService.GetAll — no Take(n) |
| OWASP A01 | ❌ CRITICAL | JobController.Delete — no [Authorize] |
| OWASP A02 | ✅ PASS | |
| OWASP A03 | ✅ PASS | |
| OWASP A05 | ✅ PASS | |
| OWASP A07 | ✅ PASS | |
| OWASP A08 | ✅ PASS | |
| OWASP A09 | ⚠️ WARN | AuthController.Login — no failed-auth log |
| OWASP A10 | N/A | |
| IDOR check | ✅ PASS | |
| Broad exception swallow | ✅ PASS | |
| Shared component impact | ✅ PASS | |
| Magic literals | ⚠️ WARN | ReportService.cs:44 — 30000 hardcoded |
| Code matches intent | ✅ PASS | |

### Layer 2: Stack-inferred (C# / ASP.NET Core)
| Check | Result | Notes |
|---|---|---|
| [Authorize] on state-changing | ❌ CRITICAL | JobController.Delete — missing |
| DTO / [Bind] allow-list | ⚠️ WARN | QuoteController.Edit — binds to EF entity |
| Dapper parameterisation | ✅ PASS | |
| AsNoTracking on reads | ⚠️ WARN | StockService.GetAll — missing |
| DbContext not in controller | ✅ PASS | |
| HttpClient via factory | ✅ PASS | |
| ValidateAntiForgeryToken | ✅ PASS | |
| No .Result/.Wait() | ✅ PASS | |
| No async void | ✅ PASS | |
| IDisposable disposal | ✅ PASS | |
| EF migration present | ✅ PASS | |
| No deprecated API | ✅ PASS | |
| DateTime.UtcNow | ✅ PASS | |
| DI lifetime | ✅ PASS | |
| No N+1 | ✅ PASS | |
| Outbound HTTP timeout | ✅ PASS | |

### Layer 3: Project-specific
| Check | Result | Notes |
|---|---|---|
| Thin controllers | ✅ PASS | |
| Grid grouping → client-side ops | ⚠️ WARN | StockGrid.cshtml — remoteOperations not set |

### Summary
| Severity | Count |
|---|---|
| ❌ CRITICAL | 1 |
| ⚠️ WARN | 6 |
| ✅ PASS | 28 |
| N/A | 3 |

**Overall: ❌ FAIL — 1 critical issue must be resolved before /opsx:verify.**

### Required actions (must fix before /opsx:verify)
1. ❌ `JobController.cs` — Add `[Authorize]` to the `Delete` action, or add `[AllowAnonymous]`
   with a comment explaining why it is public.

### Recommended (non-blocking — resolve before merge)
- `OrderController.cs` — Add input validation to the new parameter.
- `StockService.cs:GetAll` — Add `.Take(pageSize)` or pagination; add `.AsNoTracking()`.
- `QuoteController.cs` — Introduce `QuoteEditDto` or add `[Bind(...)]` allow-list.
- `AuthController.cs` — Log `logger.LogWarning(...)` on failed login attempt.
- `ReportService.cs:44` — Extract `30000` to a named constant or config value.
- `StockGrid.cshtml` — Set `remoteOperations: false` for the grouped grid (prevents E1046).
```

**Severity rules:**
- **CRITICAL (❌ FAIL)** — blocks `/opsx:verify`. Fix all critical issues and re-run
  `openspec-code-review` before verifying.
  - Hardcoded secrets · PII in logs · OWASP A01/A02/A03/A08/A10
  - File upload without validation · Path traversal · IDOR without ownership check
  - Broken access control or injection (Layer 2)
  - `.Result`/`.Wait()` deadlock · `async void` · missing EF migration (Layer 2)
  - `code-review.security` rule violation (Layer 3)
- **WARN (⚠️)** — verify may proceed; resolve or explicitly accept before merge
- **N/A** — check does not apply to the changed files

---

## Step 9 — Write report + result files

Write **two** files to `<changeRoot>` (both mandatory):

### 9a. `.code-review-report.md` — the full, durable report

Write the **entire** report generated in Step 8, verbatim: every layer table with its Notes
column, the Summary counts, the Overall verdict, and the full "Required actions" and
"Recommended" lists. This is the durable record — a teammate opening it in any later session
(or a different tool) must be able to see **every finding with its `file:line` and the recommended
fix**, without re-running the review. Never reduce it to a summary here; the summary lives in
`.code-review-result`. Prepend a one-line header: `# Code Review Report — <change-id> — <PASS|FAIL> — <date>`.

### 9b. `.code-review-result` — the terse gate file (read by `/opsx:verify`)

- **Zero CRITICAL issues:** write exactly one line: `PASS`
- **Any CRITICAL issues:** write: `FAIL: <semicolon-separated one-line summaries of each critical issue>`

Example `.code-review-result` FAIL content:
```
FAIL: JobController.Delete — no [Authorize]; StockService.UploadFile — no file type validation
```

**Both writes are mandatory.** `/opsx:verify` reads `.code-review-result` and hard-blocks if it is
absent or starts with `FAIL`. On a FAIL, direct the user to `.code-review-report.md` in the change
folder for the full findings and fixes.

---

## When to invoke

- **Standard path**: after `/opsx:apply` (all tasks done), before `/opsx:verify`
- **Early feedback**: mid-apply, after completing a task group
- **Standalone**: any time to review the current branch state

Make code review mandatory by adding to `config.yaml` tasks rules:
```yaml
tasks:
  - Run the openspec-code-review skill after all tasks are complete,
    before calling /opsx:verify.
```

# RuleFence — Home Laptop Handoff

Everything is already committed and pushed to `https://github.com/jignesh-11/RuleFence.git` (`main`), including the full **OpenSpec PDLC v3.16 (`agy`-enabled)** setup, hooks, fixes, icon (`public/rulefence-icon.png`), and all `bootstrap-rulefence-app` code & tests.

---

## 1. One-Command Setup on Your Home Laptop

**Windows (PowerShell):**
```powershell
git clone https://github.com/jignesh-11/RuleFence.git
cd RuleFence
powershell -ExecutionPolicy Bypass -File .\scripts\setup-local.ps1
```

**macOS / Linux / Git Bash:**
```bash
git clone https://github.com/jignesh-11/RuleFence.git
cd RuleFence
bash scripts/setup-local.sh
```

What the setup script handles automatically:
- Checks `node` (`>= 22.20`), `npm`, `git`
- Installs pinned **`@fission-ai/openspec@1.13.2`** (if missing/different)
- Installs **`@shopify/cli`** (if missing)
- Runs `npm install`, creates local `.env` from `.env.example`, runs `npm run setup` (Prisma generate + SQLite migrate)
- Sets `OPENSPEC_TELEMETRY=0`
- Verifies `openspec doctor`, `config-check.cjs`, `model-gate.cjs`, and **`npm test`** (8/8 suites, 57/57 tests)

Then sign into Shopify CLI with the account that owns **Hello World! (`128991705`)**:
```bash
shopify auth login
```

*(Optional — only if you want `agy` to attach to your open Chrome window: enable remote debugging at `chrome://inspect/#remote-debugging` and add `"--autoConnect"` to `chrome-devtools` args in `~/.gemini/config/mcp_config.json`.)*

---

## 2. Exact Current Status (as of 2026-12-28)

**Active change:** `bootstrap-rulefence-app` (schema: `intent-driven`, 16/16 tasks complete, **plan signed off** by Jignesh Dhandhukiya).

- **Build:** `npm run build` → PASS
- **Lint:** `npm run lint` → PASS (0 errors/warnings)
- **Tests:** `npm test` → PASS (8/8 files, 57/57 tests)
- **All PDLC code/review gates PASS:**
  - `skills-audit`: PASS
  - `code-review`: PASS (0 critical, 3 warn)
  - `adversarial-review`: PASS (0 critical, 0 major, 7 minor follow-ups)
  - `coverage`: PASS (53 done, 1 `live-proof`, 0 open)
  - `spec-code-sync`: PASS
  - `review-coverage`: PASS
  - `model-policy`: PASS (`agy: advisory`)
  - `rollback`: PASS (checked, not rehearsed)
  - `secrets`: PASS (built-in patterns)
- **Shopify Dev Dashboard:**
  - Linked to `RuleFence` (`client_id = "360c0e56937500d4b8073c8906a45e40"`, org `Hello World! / 128991705`)
  - `1200×1200` icon (`public/rulefence-icon.png`) already uploaded
  - Scopes: `read_validations,write_validations` (no extra Access Requests needed for v1; Protected Customer Data only needed later when adding customer-tag or country-scoped rules)
- **Already fixed:**
  - `pnpm-workspace.yaml` removed so Shopify CLI uses `npm`
  - `.pdlc/skills-gate.cjs` & `.agents/hooks/pdlc-pretool-hook.cjs` patched for real Antigravity transcript parsing (`unquoteAgyArg`, `transcript_full.jsonl` preference, per-session tool IDs)
  - `.gitignore` protects `.env`, `.env.*`, `node_modules`, `.shopify/*`, `.pdlc-backups/`

---

## 3. Only 2 Remaining Blockers Before `verify` → `archive`

1. **Task 6.2 — Real Shopify Function Wasm build (`live-proof`):**
   - Run `shopify app function schema` and `shopify app function build` inside `extensions/rulefence-validator/` (you may need a `codegen` block in `extensions/rulefence-validator/package.json` for `graphql-codegen`).
   - Confirm `dist/function.wasm` is `< 256 KiB`.
2. **3 `@browser` scenarios (`features.browser: true`):**
   - Run `shopify app dev` against a dev store and verify empty state, rule CRUD/toggle/delete, and `out_of_sync` Retry Sync banner (or temporarily disable `features.browser` in `openspec/config.yaml` if deferring live browser tests).

---

## 4. First Prompt to Paste Into `agy` at Home

Open `agy` inside `RuleFence/` and paste:

```text
Read HOME-HANDOFF.md and continue from where we stopped on bootstrap-rulefence-app.
All code/review/test gates (57/57) already pass. Help me:
1. Run `shopify app function schema` and `shopify app function build` in `extensions/rulefence-validator/` (adding the needed graphql-codegen config in its package.json if missing) and verify `dist/function.wasm` < 256 KiB.
2. Start `shopify app dev` to test the 3 `@browser` scenarios on a dev store.
After those pass, we'll re-run openspec-verify-change and archive bootstrap-rulefence-app in fresh sessions.
```

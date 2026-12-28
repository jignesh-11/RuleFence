/* Rule-based locator fallback + source-heal PROPOSALS — tiers 1–2 of the resolution ladder (see ADR-qa-engine.md).
 *
 * smartLocator(page, candidates, meta) tries locator candidates in PRIORITY order and returns the first that
 * resolves. If the PRIMARY (candidate #0) did not resolve but a later one did, it records a heal PROPOSAL to
 * reports/heal-proposals.jsonl — it NEVER edits a spec or changes a verdict. A human reviews proposals and updates
 * the primary locator ("Zero Silent Commits").
 *
 * INVARIANT: healing only re-finds an element that MOVED. It must never make a failing ASSERTION pass — assertion
 * failures are real bugs and stay failures. This helper only resolves *elements*, never evaluates *expectations*.
 *
 * candidates: [{ how: 'testid'|'role'|'text'|'label'|'placeholder'|'css', value, options? }]  (most-stable first)
 * meta:       { tcid, step }  — for the proposal record
 */
const fs = require('fs');
const path = require('path');
const { loadQaConfig } = require('./qa-config');

const PROPOSALS = path.join(__dirname, '..', 'reports', 'heal-proposals.jsonl');

function toLocator(page, c) {
  switch (c.how) {
    case 'testid': return page.getByTestId(c.value);
    case 'role': return page.getByRole(c.value, c.options);
    case 'text': return page.getByText(c.value, c.options);
    case 'label': return page.getByLabel(c.value, c.options);
    case 'placeholder': return page.getByPlaceholder(c.value, c.options);
    default: return page.locator(c.value);
  }
}

function proposeHeal(meta, candidates, usedIndex) {
  const rec = {
    ts: new Date().toISOString(),
    tcid: meta.tcid || null,
    step: meta.step || null,
    primary: candidates[0],
    used: candidates[usedIndex],
    usedIndex,
    note: 'primary locator did not resolve; a lower-priority candidate did. Update the spec primary locator (or add the missing data-testid). Human review required — Zero Silent Commits.',
  };
  try { fs.mkdirSync(path.dirname(PROPOSALS), { recursive: true }); fs.appendFileSync(PROPOSALS, JSON.stringify(rec) + '\n'); } catch { /* proposals are best-effort telemetry */ }
  console.warn(`[heal] proposal: ${meta.tcid || '?'} "${meta.step || ''}" — primary ${JSON.stringify(candidates[0])} missed, used ${JSON.stringify(candidates[usedIndex])}`);
}

async function smartLocator(page, candidates, meta = {}) {
  if (!Array.isArray(candidates) || candidates.length === 0) throw new Error('smartLocator: candidates required');
  const cfg = loadQaConfig();
  const locs = candidates.map((c) => toLocator(page, c));
  // If rule-based fallback is disabled, behave like a plain primary locator (no ladder, no proposals).
  if (!cfg.heal || cfg.heal.locator_fallback === false) return locs[0];

  // RETRY the whole ladder, don't sample it once. A single instant `count()` reads 0 for EVERY candidate on any
  // page whose rows arrive by XHR, so the ladder fell through to candidate #0 and the run then reported a
  // failure against a selector the app never had — while a perfectly good fallback existed in the same call.
  // Measured on a real grid: 0 at t=0ms, 0 at t=1.5s, 44 at t=3s.
  const timeoutMs = Number(process.env.QA_LOCATOR_TIMEOUT || (cfg.heal && cfg.heal.resolve_timeout_ms) || 8000);
  const deadline = Date.now() + timeoutMs;
  let used = -1;
  for (;;) {
    for (let i = 0; i < locs.length; i++) {
      // eslint-disable-next-line no-await-in-loop
      if ((await locs[i].count().catch(() => 0)) > 0) { used = i; break; }
    }
    if (used !== -1 || Date.now() >= deadline) break;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 250));
  }
  if (used === -1) {
    // Nothing resolved within the window. Return the PRIMARY so the caller fails naturally, but say what was
    // actually tried — otherwise the report blames one selector and hides that N alternatives were checked too.
    console.warn(`[heal] none of ${candidates.length} candidate(s) resolved within ${timeoutMs}ms for `
      + `${meta.tcid || '?'} "${meta.step || ''}": ${candidates.map((c) => `${c.how}=${c.value}`).join(' | ')}`);
    return locs[0];
  }
  if (used > 0 && cfg.heal.mode !== 'off') proposeHeal(meta, candidates, used);
  return locs[used];
}

/* Guard against the vacuous pass: an assertion over a collection that found NOTHING.
 *   const rows = await assertNonEmpty(page.locator('.row'), 'invoice rows');
 * Returns the count so the caller can use it. Without this, `expect(await loc.evaluateAll(...)).toEqual([])`
 * PASSES on a page that never loaded — flatMap over zero elements returns [], and [] equals []. That is a test
 * faking its own green, which is exactly what the enforced gates exist to prevent.
 */
async function assertNonEmpty(locator, label = 'elements', timeoutMs = Number(process.env.QA_LOCATOR_TIMEOUT || 8000)) {
  const deadline = Date.now() + timeoutMs;
  let n = 0;
  for (;;) {
    n = await locator.count().catch(() => 0);
    if (n > 0 || Date.now() >= deadline) break;
    // eslint-disable-next-line no-await-in-loop
    await new Promise((r) => setTimeout(r, 250));
  }
  if (n === 0) {
    throw new Error(`[qa] 0 ${label} found after ${timeoutMs}ms — refusing to assert over an empty set. `
      + 'A check that inspects nothing must FAIL, not pass vacuously.');
  }
  return n;
}

// Read this change's pending proposals (for the gate to surface). Matches by TC-IDs when provided.
function pendingHeals(tcids) {
  try {
    if (!fs.existsSync(PROPOSALS)) return [];
    const rows = fs.readFileSync(PROPOSALS, 'utf8').split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    if (!tcids || !tcids.length) return rows;
    const set = new Set(tcids);
    return rows.filter((r) => set.has(r.tcid));
  } catch { return []; }
}

module.exports = { smartLocator, assertNonEmpty, pendingHeals, PROPOSALS };

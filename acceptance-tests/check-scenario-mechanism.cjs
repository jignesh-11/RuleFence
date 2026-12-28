#!/usr/bin/env node
/*
 * Spec-accuracy gate for a NEW feature (runs per-change in scenario-gate; existing archived features untouched).
 * Guarantees two things so nothing ships untested or falsely-green — for ANY technology (black-box, tech-agnostic):
 *
 *   1. COVERAGE — every `### Requirement` in the change's spec has at least one `#### Scenario`. A requirement with
 *      no scenario is an untested behavior. (Positive/negative/boundary depth is the QA lane's job; this ensures
 *      no requirement is left with zero coverage at all.)
 *   2. MECHANISM — every scenario describing CLIENT-SIDE / UI behavior (click, double-click, toggle, drag, resize,
 *      paste, checkbox, dropdown, dialog/confirm, grid/list reload-render, pager, "is visible", scheduler…) is
 *      `@browser`. A UI scenario tested over HTTP false-greens while the UI is broken (data loaded on the wrong
 *      event, list not refreshed, dialog missing). Escape hatch: `@server-only` for a genuine back-end check.
 *
 *   node acceptance-tests/check-scenario-mechanism.cjs <change>   → exit 0 clean, exit 1 with the violations
 */
'use strict';

// Shared VERBATIM with extract.cjs, scenario-gate.cjs and bug-gate.cjs — see extract.cjs. This file is the
// FOURTH copy of the tag parser and was the one left behind: it used a fixed two-line lookback, so a scenario
// with three or more tag lines was judged to carry none of them.
const TAG_LINE = /^@\S+(?:[ \t]+@\S+)*$/;

const fs = require('fs');
const path = require('path');
const { globSync } = require('glob');

const repoRoot = path.resolve(__dirname, '..');
const change = process.argv[2];
if (!change) { console.error('[spec-accuracy] usage: node check-scenario-mechanism.cjs <change>'); process.exit(2); }

// Verbs/nouns meaning "this happens in the browser via client-side JS / a UI widget" — general, not grid-specific.
const UI_SIGNALS = [
  /\bdouble[- ]?clicks?\b/i, /\bdblclick/i, /\bclicks?\b/i, /\btaps?\b/i, /\btoggl(e|es|ing|ed)\b/i,
  /\bdrags?\b/i, /\bresiz(e|es|ing|ed)\b/i, /\bpaste[sd]?\b/i, /\bcop(y|ies|ied)\b/i, /\btypes?\b.*\binto\b/i,
  /\b(un)?check(s|es|ing|ed)?\b.*\b(box|checkbox|filter|toggle)\b/i, /\bselects?\b.*\b(row|item|option)/i,
  /\bdrop[- ]?down\b/i, /\bdialog\b/i, /\bmodal\b/i, /\bconfirm(ation|s|ed)?\b/i, /\bprompt\b/i, /\bpop[- ]?up\b/i,
  /\bcolumn chooser\b/i, /\bpager\b/i, /\bpaginat/i, /\b(grid|list|table)\b.*\b(reload|refresh|render|show|load|filter|sort|page|update)/i,
  /\b(reload|refresh|re-render|updates?)\b.*\b(grid|list|table|page|view)\b/i, /\bis (shown|visible|hidden|displayed)\b/i,
  /\brenders?\b/i, /\bhover/i, /\bexpand(s|ed|ing)?\b/i, /\bcollapse/i, /\bscheduler\b/i, /\bappointment\b/i,
  /\bcalendar\b/i, /\bbutton\b/i, /\bnavigat(e|es)\b/i, /\bscroll/i,
];

// Resolve the change in EITHER the active or the archived folder — the QA lane re-verifies post-archive.
// Globbing only the active path made an archived change look like it had no spec at all, and because the
// "nothing to check" branch exits 0, the spec-accuracy gate SILENTLY PASSED instead of checking anything.
const changeRel = fs.existsSync(path.join(repoRoot, 'openspec', 'changes', change))
  ? `openspec/changes/${change}`
  : `openspec/changes/archive/${change}`;
const specFiles = globSync(`${changeRel}/specs/**/spec.md`, { cwd: repoRoot, posix: true });
if (specFiles.length === 0) { console.error(`[spec-accuracy] no spec.md under ${changeRel}/specs/ — nothing to check`); process.exit(0); }

const uncovered = [];   // requirements with 0 scenarios
const mechViol = [];    // UI scenarios not @browser / @server-only
for (const rel of specFiles) {
  const lines = fs.readFileSync(path.join(repoRoot, rel), 'utf8').split(/\r?\n/);
  let req = null, reqScenarioCount = 0;
  // A requirement under "## REMOVED Requirements" is being DELETED, so it has no behaviour left to test.
  // Demanding a scenario for it made the schema's own REMOVED block unusable: expressing a rename as
  // REMOVED + ADDED (the only way to stop sync preserving the old requirement beside its replacement) would
  // always fail this gate. The inline "### REMOVED Requirement:" form was already handled; the section form
  // the template actually emits was not.
  let removedSection = false;
  const closeReq = () => {
    if (req && reqScenarioCount === 0 && !req.removed) uncovered.push({ file: rel, req: req.name });
  };
  for (let i = 0; i < lines.length; i++) {
    const sec = lines[i].match(/^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\b/i);
    if (sec) { removedSection = /^removed$/i.test(sec[1]); }
    const rm = lines[i].match(/^###\s+(?:ADDED|MODIFIED|(REMOVED)|RENAMED\s+)?Requirement:\s*(.+)/i);
    if (rm) {
      closeReq();
      req = { name: rm[2].trim(), removed: removedSection || Boolean(rm[1]) };
      reqScenarioCount = 0;
      continue;
    }
    // `\s+` and `/i`, matching scenario-gate.cjs and bug-gate.cjs exactly. This used to be `\s*` without `/i`,
    // and the difference was a SILENT FALSE GREEN: a requirement whose only scenario is written `####Scenario:`
    // (no space) was counted COVERED here, while extract.cjs emitted nothing and scenario-gate never counted it
    // as declared. With one well-formed scenario elsewhere in the file, declared == executed, the feature parses,
    // spec-accuracy prints OK and exits 0 — and that requirement ships entirely untested, with no warning on any
    // path. Requiring the space makes this parser agree with the two that decide what actually runs.
    const sm = lines[i].match(/^####\s+Scenario(?:\s+Outline)?:\s*(.+)/i);
    if (sm) {
      reqScenarioCount++;
      // Walk BACK over EVERY consecutive tag line. The old fixed two-line lookback
      // (`lines[i-1] + ' ' + lines[i-2]`) silently missed the third tag and beyond, so a scenario written as
      // `@browser` / `@auth` / `@bug-NNN` was judged to have no `@browser` tag at all. This gate then reported
      // a mechanism violation and exited non-zero, and scenario-gate.cjs turns that into a hard
      // "spec-accuracy failed" — rejecting the very multi-line tag block the extractor supports.
      let tagLine = '';
      for (let k = i - 1; k >= 0 && TAG_LINE.test((lines[k] || '').trim()); k--) {
        tagLine = lines[k].trim() + ' ' + tagLine;
      }
      const browser = /@browser/.test(tagLine), serverOnly = /@server-only/.test(tagLine);
      const steps = [];
      for (let j = i + 1; j < lines.length && !/^#{2,4}\s/.test(lines[j]); j++) steps.push(lines[j]);
      if (!browser && !serverOnly) {
        const hit = UI_SIGNALS.find((re) => re.test(steps.join(' ')));
        if (hit) mechViol.push({ file: rel, name: sm[1].trim(), signal: (steps.join(' ').match(hit) || [''])[0] });
      }
    }
  }
  closeReq();
}

let bad = false;
if (uncovered.length) {
  bad = true;
  console.error(`[spec-accuracy] ⛔ ${uncovered.length} requirement(s) have NO scenario — behavior would ship untested:`);
  uncovered.forEach((u) => console.error(`  • Requirement "${u.req}"  — ${u.file}`));
  console.error('  → add at least one #### Scenario per requirement (happy path minimum; QA lane adds negative/boundary).');
}
if (mechViol.length) {
  bad = true;
  console.error(`[spec-accuracy] ⛔ ${mechViol.length} UI scenario(s) are not @browser — an HTTP test false-greens while the UI could be broken:`);
  mechViol.forEach((v) => console.error(`  • "${v.name}"  (signal: "${v.signal}")  — ${v.file}`));
  console.error('  → add @browser + assert the rendered/widget state (not the endpoint), OR tag @server-only for a genuine back-end check.');
}
if (bad) { console.error('\nSee acceptance-tests/DEVEXTREME-BROWSER-TESTING.md for the widget-level assertion pattern.'); process.exit(1); }
console.error('[spec-accuracy] OK — every requirement has a scenario, and every UI scenario is @browser (or @server-only).');
process.exit(0);

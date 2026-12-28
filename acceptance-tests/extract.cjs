// Extractor: openspec spec.md (Markdown headings + fenced Gherkin) -> real .feature files.
// Structure comes from Markdown headings; steps come from fenced gherkin blocks.
// Tags: a line starting with "@" immediately before a "#### Scenario" is carried as cucumber tags.
// Sources: source-of-truth specs under openspec/specs, plus active change deltas under
// openspec/changes (archived changes under openspec/changes/archive are NEVER extracted).
// Output: acceptance-tests/.extracted/<relative-path>/spec.feature (generated; gitignored; wiped each run).
const fs = require('fs');
const path = require('path');
const { globSync } = require('glob');

// A tag LINE is one or more whitespace-separated tokens, EVERY one of which starts with "@".
// Shared VERBATIM by extract.cjs, scenario-gate.cjs, bug-gate.cjs and check-scenario-mechanism.cjs. All four
// must agree: one decides which tags the executed feature carries, the others decide what was declared, and any
// disagreement means a gate counts a tag the runner never sees (or the reverse).
// It deliberately does NOT use a character class. `[\w@ .:-]` matches an ordinary sentence ending in a full
// stop — "@browser scenarios run in a real browser." — which is then consumed as tags and silently re-tags the
// scenario that follows.
const TAG_LINE = /^@\S+(?:[ \t]+@\S+)*$/;

const repoRoot = path.resolve(__dirname, '..');
const outRoot = path.join(__dirname, '.extracted');

function sources() {
  const specs = globSync('openspec/specs/**/spec.md', { cwd: repoRoot, posix: true });
  const deltas = globSync('openspec/changes/*/specs/**/spec.md', { cwd: repoRoot, posix: true })
    .filter((p) => !p.includes('/archive/'));
  // A BULK run still never extracts archived changes — their behaviour lives on in the synced capability
  // specs, so re-extracting them would double every scenario. But a TARGETED re-run of ONE archived change is
  // legitimate and is the documented norm: the QA lane runs POST-ARCHIVE and re-verifies the scenario-test
  // cases it credits (QA-LANE-MANUAL.md §6). Excluding archive unconditionally made that impossible, so opt
  // exactly one change back in by name.
  const only = (process.env.ACCEPTANCE_EXTRACT_CHANGE || '').trim();
  const archived = only
    ? globSync(`openspec/changes/archive/${only}/specs/**/spec.md`, { cwd: repoRoot, posix: true })
    : [];
  return [...specs, ...deltas, ...archived];
}

// Steps are ALSO accepted as "- **GIVEN** ..." bullets, not only inside ```gherkin fences. Every schema
// template ships the bullet form, so requiring fences made the specs those templates produce extract with ZERO
// steps — the gate then correctly failed them as empty. Supporting both keeps existing specs runnable and lets
// any template work as written.
const BULLET_STEP = /^\s*[-*]\s*\*\*(GIVEN|WHEN|THEN|AND|BUT)\*\*\s*(.*)$/i;
const KEYWORD = { given: 'Given', when: 'When', then: 'Then', and: 'And', but: 'But' };

// "company-car-booking-delete" -> "Company Car Booking Delete", for specs that carry no "# " heading.
function titleFromCapability(mdRel) {
  const dir = path.basename(path.dirname(mdRel));
  return dir.split(/[-_]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

function extractOne(mdRel) {
  const md = fs.readFileSync(path.join(repoRoot, mdRel), 'utf8').split(/\r?\n/);
  const out = [];
  let pendingTags = null;
  let inFence = false;
  let sawFeature = false;
  let inScenario = false;   // bullets only become steps INSIDE a scenario
  // A spec may open with "## Purpose" and never carry an H1. Returning null there produced no .feature at all,
  // so the capability was silently untested. Fall back to the capability folder name.
  if (!md.some((l) => /^#\s+\S/.test(l))) {
    out.push(`Feature: ${titleFromCapability(mdRel)}`);
    out.push('');
    sawFeature = true;
  }
  for (let i = 0; i < md.length; i++) {
    const line = md[i];
    // EVERY branch that `continue`s must drop buffered tags, or accumulation leaks them ACROSS a boundary.
    // The reset at the bottom of this loop is unreachable from here, so a `@bug-` tag written above one
    // requirement could survive a `### Requirement:` heading and land on the next requirement's scenario —
    // a scenario that does not test that bug. In the bug lane that is not cosmetic: the red phase demands
    // every scenario of a bug FAIL, so one unrelated passing scenario reports `ALREADY PASSING` and blocks
    // the lane with a false diagnosis ("the bug is already fixed, or it was mis-reported").
    if (inFence) {
      if (/^\s*```/.test(line)) { inFence = false; continue; }
      const step = line.trim();
      if (step) out.push('      ' + step);
      continue;
    }
    if (/^```gherkin\s*$/.test(line)) { inFence = true; pendingTags = null; continue; }
    let m;
    if ((m = line.match(/^#\s+(.+?)\s*$/)) && !sawFeature) { out.push(`Feature: ${m[1]}`); out.push(''); sawFeature = true; inScenario = false; pendingTags = null; continue; }
    if ((m = line.match(/^##\s+Background\s*$/))) { out.push('  Background:'); inScenario = true; pendingTags = null; continue; }
    // Accepts the delta prefixes (`### ADDED Requirement:` etc.) that check-scenario-mechanism.cjs already
    // recognised. Without them a `### MODIFIED Requirement:` emitted no `Rule:` line, so the two parsers
    // disagreed about where a requirement starts — the same four-parser divergence the TAG_LINE work removed.
    if ((m = line.match(/^###\s+(?:(?:ADDED|MODIFIED|REMOVED|RENAMED)\s+)?Requirement:\s*(.+?)\s*$/i))) { out.push(''); out.push(`  Rule: ${m[1]}`); inScenario = false; pendingTags = null; continue; }
    // ACCUMULATE consecutive tag lines — do not overwrite. This used to be `pendingTags = line.trim()`, so a
    // multi-line tag block kept only the LAST line and silently discarded the rest. Two ways that bites:
    //   * `@browser` written above `@bug-NNN` vanished, and scenario-gate.cjs enforces "every @browser scenario
    //     ran in a real browser" — so the count it guards was understated, with nothing to say so;
    //   * a scenario tagged for two bugs was credited to only one, which made the bug gate's per-bug tally wrong.
    // Both are silent: the extractor emits a valid feature file either way. Cucumber accepts space-separated
    // tags on one line, so joining is the whole fix.
    // TAG_LINE is shared verbatim by all four parsers (extract, scenario-gate, bug-gate,
    // check-scenario-mechanism). It requires EVERY whitespace-separated token to start with "@", which is what
    // keeps prose out. The older character-class forms did not: `[\w@ .:-]` matches
    // "@browser scenarios run in a real browser." — a sentence — and would consume it as tags, silently
    // re-tagging the NEXT scenario. And the two forms disagreed with each other (`[\w@ -]` here vs `[\w@ .:-]`
    // in the gates), so a tag containing "." or ":" (e.g. @jira:CGC-123) was counted by a gate and dropped by
    // the extractor — failing a change with "browser testing incomplete: 0 of 1" on a run where every scenario
    // passed. One regex, one meaning, four files.
    if (TAG_LINE.test(line.trim())) {
      pendingTags = pendingTags ? `${pendingTags} ${line.trim()}` : line.trim();
      continue;
    }
    if ((m = line.match(/^####\s+Scenario(?:\s+Outline)?:\s*(.+?)\s*$/))) {
      const outline = /Scenario\s+Outline/.test(line);
      if (pendingTags) { out.push('    ' + pendingTags); pendingTags = null; }
      out.push(`    ${outline ? 'Scenario Outline' : 'Scenario'}: ${m[1]}`);
      inScenario = true;
      continue;
    }
    if (inScenario && (m = line.match(BULLET_STEP))) {
      // Strip HTML comments so a template's "<!-- starting context -->" placeholder never becomes step text.
      const text = m[2].replace(/<!--[\s\S]*?-->/g, '').trim();
      if (text) out.push(`      ${KEYWORD[m[1].toLowerCase()]} ${text}`);
      pendingTags = null;
      continue;
    }
    pendingTags = null; // any non-scenario line drops buffered tags
  }
  if (!sawFeature) return null;
  const outRel = mdRel.replace(/spec\.md$/, 'spec.feature');
  const dest = path.join(outRoot, outRel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, out.join('\n') + '\n', 'utf8');
  return outRel;
}

function main() {
  fs.rmSync(outRoot, { recursive: true, force: true });
  const files = sources();
  const written = files.map(extractOne).filter(Boolean);
  if (written.length === 0) {
    console.error('extract: no spec.md with a Feature (# heading) found under openspec/specs or active change deltas.');
  } else {
    console.error(`extract: wrote ${written.length} feature file(s):`);
    written.forEach((w) => console.error('  .extracted/' + w));
  }
}
main();

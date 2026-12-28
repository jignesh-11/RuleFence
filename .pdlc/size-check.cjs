#!/usr/bin/env node
'use strict';
/*
 * size-check.cjs (3.11) — WARN when a change is large enough that it should probably be split.
 *
 * WHY: a change with dozens of tasks or scenarios is slow to apply, slow to verify, and hard to review in one
 * pass; splitting it into smaller changes is almost always faster end to end (the 3.11 speed theme) and lands
 * reviewable pieces. This is a report-only heuristic (exit 0 always, never blocks): it counts the tasks in
 * tasks.md and the scenarios across the change's specs and, above ~20 tasks or ~40 scenarios, suggests splitting.
 *
 * USAGE:  node .pdlc/size-check.cjs <change>
 */
const fs = require('fs');
const path = require('path');

const TASKS_WARN = 20;
const SCENARIOS_WARN = 40;

// Pure: turn the counts into warning lines (empty when the change is within both thresholds).
function sizeWarnings({ tasks, scenarios }, limits = { tasks: TASKS_WARN, scenarios: SCENARIOS_WARN }) {
  const warnings = [];
  if (tasks > limits.tasks) {
    warnings.push(`large change: ${tasks} tasks (over ~${limits.tasks}) — consider splitting into smaller changes; each is faster to apply, verify and review, and lands independently.`);
  }
  if (scenarios > limits.scenarios) {
    warnings.push(`large change: ${scenarios} scenarios (over ~${limits.scenarios}) — consider splitting the behaviour across smaller changes so each verifies on its own.`);
  }
  return warnings;
}

function changeDir(repo, change) {
  const live = path.join(repo, 'openspec', 'changes', change);
  if (fs.existsSync(live)) return live;
  const arch = path.join(repo, 'openspec', 'changes', 'archive');
  if (fs.existsSync(arch)) {
    const exact = path.join(arch, change);
    if (fs.existsSync(exact)) return exact;
    const hit = fs.readdirSync(arch).filter((d) => d.endsWith(`-${change}`)).sort().pop();
    if (hit) return path.join(arch, hit);
  }
  return null;
}

function countTasks(dir) {
  let tasks = 0;
  try {
    for (const l of fs.readFileSync(path.join(dir, 'tasks.md'), 'utf8').split(/\r?\n/)) {
      if (/^\s*[-*]\s+\[[ xX]\]/.test(l)) tasks++;
    }
  } catch { /* no tasks.md yet */ }
  return tasks;
}

// Collect every specs/**/spec.md under the change, dependency-free (no glob — .pdlc scripts run at the repo root
// where only Node builtins are guaranteed).
function specFiles(dir) {
  const out = [];
  const specsRoot = path.join(dir, 'specs');
  const walk = (d) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile() && e.name === 'spec.md') out.push(p);
    }
  };
  walk(specsRoot);
  return out;
}

function countScenarios(_repo, dir) {
  let scenarios = 0;
  for (const p of specFiles(dir)) {
    for (const l of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
      if (/^####\s+Scenario(?:\s+Outline)?:/i.test(l)) scenarios++;
    }
  }
  return scenarios;
}

function main() {
  const repo = process.cwd();
  const change = process.argv[2];
  if (!change) { console.error('usage: node .pdlc/size-check.cjs <change>'); process.exit(2); }
  const dir = changeDir(repo, change);
  if (!dir) { console.error(`size-check: openspec/changes/${change} not found (live or archived)`); process.exit(2); }
  const counts = { tasks: countTasks(dir), scenarios: countScenarios(repo, dir) };
  const warnings = sizeWarnings(counts);
  if (!warnings.length) {
    console.log(`[size-check] ${change}: ${counts.tasks} tasks, ${counts.scenarios} scenarios — within the ~${TASKS_WARN} task / ~${SCENARIOS_WARN} scenario guide.`);
    process.exit(0);
  }
  console.log(`[size-check] ${change}: WARNINGS (report-only — nothing failed):`);
  for (const w of warnings) console.log(`  - ${w}`);
  process.exit(0);
}

if (require.main === module) main();
module.exports = { sizeWarnings, countTasks, countScenarios, changeDir, TASKS_WARN, SCENARIOS_WARN };

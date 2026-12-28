#!/usr/bin/env node
/**
 * run-log-collect.cjs - the cross-project report: where does the PDLC hurt, across every repo?
 *
 * Reads every run log (active and archived changes) in each repository given, plus that repository's git
 * history, and writes a ranked Markdown report of the problem indicators: the gates hardest to pass, gates
 * being skipped, required skills not run, phases that overflow their context, where people interrupt or get
 * stuck, scope drift after approval, and changes that passed every gate and still needed a fix afterwards.
 *
 * Aggregated by change, gate and phase only - never by person. It reads no git author, and the logs hold no
 * identity to read. Run centrally (a lead's machine, a CI job); nothing is sent anywhere.
 *
 * Linking commits to changes: a `Change: <change-id>` trailer (apply asks for it), else the change id in the
 * subject. A fix / revert / hotfix commit after a change was archived that touches that change's files is an
 * ESCAPE: a defect that got past every gate.
 *
 * Usage: node .pdlc/run-log-collect.cjs [--out report.md] [--since 90] <repo> [<repo> ...]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

let validate = null;
try { validate = require('./pdlc-log.cjs').validate; } catch { /* report without schema checks */ }

const pct = (n, d) => (d ? `${Math.round((100 * n) / d)}%` : '-');
const median = (xs) => { if (!xs.length) return 0; const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
const fmt = (n) => Number(n || 0).toLocaleString('en');

function git(repo, args) {
  try { return execFileSync('git', args, { cwd: repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }); } catch { return ''; }
}

function runsIn(repo) {
  const runs = [];
  const base = path.join(repo, 'openspec', 'changes');
  const dirs = [];
  if (fs.existsSync(base)) {
    for (const d of fs.readdirSync(base)) {
      if (d === 'archive') continue;
      dirs.push({ dir: path.join(base, d), id: d, archivedOn: null });
    }
    const arch = path.join(base, 'archive');
    if (fs.existsSync(arch)) {
      for (const d of fs.readdirSync(arch)) {
        const m = d.match(/^(\d{4}-\d{2}-\d{2})-(.+)$/);
        dirs.push({ dir: path.join(arch, d), id: m ? m[2] : d, archivedOn: m ? m[1] : null });
      }
    }
  }
  for (const r of dirs) {
    const f = path.join(r.dir, 'run-log.jsonl');
    if (!fs.existsSync(f)) continue;
    const raw = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
    const events = []; let invalid = 0;
    for (const l of raw) {
      let e; try { e = JSON.parse(l); } catch { invalid++; continue; }
      if (validate && validate(e).length) { invalid++; continue; }
      events.push(e);
    }
    let files = [];
    try {
      files = [...fs.readFileSync(path.join(r.dir, 'tasks.md'), 'utf8').matchAll(/`([^`\s]+\.[A-Za-z0-9]+)`/g)]
        .map((m) => m[1].replace(/\\/g, '/')).filter((p) => !p.startsWith('openspec/'));
    } catch { /* no tasks */ }
    const label = path.basename(path.resolve(repo));
    runs.push({ repo: label, repoPath: path.resolve(repo), key: `${path.resolve(repo)}|${r.archivedOn || 'active'}|${r.id}`, id: r.id, archivedOn: r.archivedOn, events, invalid, files: [...new Set(files)] });
  }
  return runs;
}

function gitFacts(repo, runs, sinceDays) {
  // %H sha, %ad date, %s subject, %b body (for the trailer). Deliberately no author fields.
  const out = git(repo, ['log', `--since=${sinceDays}.days`, '--date=short', '--name-only', '--format=@@@%H%x09%ad%x09%s%x09%b%x1e']);
  const commits = [];
  for (const block of out.split('@@@').filter(Boolean)) {
    const [head, ...rest] = block.split('\x1e');
    const [sha, date, subject, ...body] = head.split('\t');
    const files = rest.join('').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    commits.push({ sha, date, subject: subject || '', body: body.join('\t'), files });
  }
  const type = (s) => ((s.match(/^(feat|fix|refactor|test|docs|chore|revert|hotfix)\b/i) || [])[1] || (/^revert/i.test(s) ? 'revert' : 'other')).toLowerCase();
  for (const run of runs) {
    run.linked = commits.filter((c) => new RegExp(`^Change:\\s*${run.id}\\s*$`, 'mi').test(c.body) || c.subject.includes(run.id));
    const owned = new Set([...run.files, ...run.linked.flatMap((c) => c.files)]);
    run.escapes = !run.archivedOn ? [] : commits.filter((c) => ['fix', 'revert', 'hotfix'].includes(type(c.subject))
      && c.date > run.archivedOn && !run.linked.includes(c) && c.files.some((f) => owned.has(f)))
      .map((c) => ({ sha: c.sha.slice(0, 10), kind: type(c.subject), days: Math.round((Date.parse(c.date) - Date.parse(run.archivedOn)) / 864e5) }));
  }
}

function report(runs, opts) {
  const all = runs.flatMap((r) => r.events.map((e) => ({ ...e, _run: r })));
  const of = (ev) => all.filter((e) => e.event === ev);
  const L = [];
  // Two repos with the same folder name are still two repos.
  const labelOf = (p) => { const b = path.basename(p); return runs.some((r) => r.repo === b && r.repoPath !== p) ? `${path.basename(path.dirname(p))}/${b}` : b; };
  const repos = [...new Set(runs.map((r) => r.repoPath))].map(labelOf);
  const runName = (r) => (repos.length > 1 ? `${labelOf(r.repoPath)}:${r.id}` : r.id);
  const archived = runs.filter((r) => r.events.some((e) => e.event === 'run.end'));
  L.push('# PDLC run-log report', '',
    `${runs.length} run(s) in ${repos.length} repo(s) (${repos.join(', ')}), ${archived.length} archived. Generated ${new Date().toISOString().slice(0, 10)}.`,
    'Aggregated by change, gate and phase only - the logs carry no identity and none is reported.', '');

  // coverage + integrity
  const clients = {};
  for (const r of runs) for (const c of new Set(r.events.map((e) => e.client))) clients[c] = (clients[c] || 0) + 1;
  const gapped = runs.filter((r) => r.events.some((e) => e.event === 'log.gap'));
  const invalid = runs.reduce((n, r) => n + r.invalid, 0);
  L.push('## Coverage and trust', '',
    `- **Clients:** ${Object.entries(clients).map(([c, n]) => `${c} ${n} run(s)`).join(', ') || 'none'}. Model, context and friction data come from Claude Code transcripts only.`,
    `- **Log completeness:** ${pct(runs.length - gapped.length, runs.length)} of runs have no gaps${gapped.length ? ` (gaps in: ${gapped.map(runName).join(', ')})` : ''}.`,
    `- **Unreadable or invalid lines:** ${invalid}.`, '');

  // ranked problems
  const problems = [];
  const gateRuns = {};
  // A gate is RETRIED in a run when it ran again after failing. Gates that simply run once per phase (the
  // skills audit at propose, verify and archive) are not retries - counting those made every such gate
  // look like the hardest to pass.
  for (const e of [...of('gate.result')].sort((a, b) => String(a.ts).localeCompare(String(b.ts)))) {
    const k = e.d.gate; const g = gateRuns[k] || (gateRuns[k] = { runs: new Map(), fails: 0, total: 0 });
    g.total += 1; if (e.d.outcome !== 'pass') g.fails += 1;
    const st = g.runs.get(e._run.key) || { results: 0, failedBefore: false, retried: false };
    st.results += 1;
    if (st.failedBefore) st.retried = true;
    if (e.d.outcome !== 'pass') st.failedBefore = true;
    g.runs.set(e._run.key, st);
  }
  const gateRows = Object.entries(gateRuns).map(([gate, g]) => {
    const vals = [...g.runs.values()];
    const retried = vals.filter((v) => v.retried).length;
    const stuck = vals.filter((v) => v.failedBefore && !v.retried).length;   // failed and never re-run
    return { gate, runs: g.runs.size, retried, stuck, rate: g.runs.size ? retried / g.runs.size : 0, fails: g.fails, total: g.total, maxAttempt: Math.max(...vals.map((v) => v.results)) };
  }).sort((a, b) => b.rate - a.rate || b.fails - a.fails);
  if (gateRows[0] && gateRows[0].retried) problems.push(`**Hardest gate to pass:** \`${gateRows[0].gate}\` - failed and had to be re-run in ${pct(gateRows[0].retried, gateRows[0].runs)} of runs (up to ${gateRows[0].maxAttempt} runs).`);
  const skips = {};
  for (const e of of('gate.skipped')) { const k = `${e.d.gate} (${e.d.reason})`; skips[k] = (skips[k] || 0) + 1; }
  const topSkip = Object.entries(skips).filter(([k]) => !/not-applicable/.test(k)).sort((a, b) => b[1] - a[1])[0];
  if (topSkip) problems.push(`**Most-skipped gate:** ${topSkip[0]}, ${topSkip[1]} time(s).`);
  const viol = {};
  for (const e of of('lifecycle.violation')) { const k = `${e.d.kind}: ${e.d.step}`; viol[k] = (viol[k] || 0) + 1; }
  const topViol = Object.entries(viol).sort((a, b) => b[1] - a[1])[0];
  if (topViol) problems.push(`**Cycle not followed:** ${topViol[0]} (${topViol[1]} time(s)).`);
  const phase = {};
  for (const e of all) {
    if (!e.phase) continue;
    const p = phase[e.phase] || (phase[e.phase] = { ctx: [], compactions: 0, tokens: [], runs: new Set() });
    p.runs.add(e._run.key);
    if (e.event === 'context.sample') p.ctx.push(e.d.context_tokens || 0);
    if (e.event === 'compaction') p.compactions += 1;
    if (e.event === 'usage.rollup') p.tokens.push((e.d.input_tokens || 0) + (e.d.output_tokens || 0) + (e.d.cache_read_tokens || 0) + (e.d.cache_creation_tokens || 0));
  }
  const compPhase = Object.entries(phase).sort((a, b) => b[1].compactions - a[1].compactions)[0];
  if (compPhase && compPhase[1].compactions) problems.push(`**Phase that overflows its context:** \`${compPhase[0]}\` - ${compPhase[1].compactions} compaction(s).`);
  const errs = {};
  for (const e of of('tool.error')) { const k = `${e.d.category}${e.d.exe ? ` (${e.d.exe})` : ''}`; errs[k] = (errs[k] || 0) + 1; }
  const topErr = Object.entries(errs).sort((a, b) => b[1] - a[1])[0];
  if (topErr) problems.push(`**Most common tool failure:** ${topErr[0]}, ${topErr[1]} time(s).`);
  const human = of('user.interrupt').length + of('user.correction').length + of('permission.denied').length;
  if (human) problems.push(`**Human interventions:** ${human} across ${runs.length} run(s) (interrupts, corrections, denied permissions).`);
  const env = of('env.blocker');
  const envWait = env.reduce((n, e) => n + (e.d.wait_s || 0), 0);
  if (env.length) {
    const byCat = env.reduce((m, e) => { m[e.d.category] = (m[e.d.category] || 0) + 1; return m; }, {});
    const top = Object.entries(byCat).sort((a, b) => b[1] - a[1])[0];
    problems.push(`**Environment time lost:** ${env.length} blocker(s), ${Math.round(envWait / 60)} min waiting, mostly \`${top[0]}\`${env.some((e) => e.d.resolved === false) ? `; ${env.filter((e) => e.d.resolved === false).length} never resolved in-session` : ''}.`);
  }
  const beFailed = of('backend.call').filter((e) => !e.d.ok);
  if (beFailed.length) {
    const byT = beFailed.reduce((m, e) => { const k = `${e.d.target}:${e.d.op}`; m[k] = (m[k] || 0) + 1; return m; }, {});
    problems.push(`**Failing backend calls:** ${Object.entries(byT).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ×${v}`).join(', ')}.`);
  }
  const escapes = runs.filter((r) => (r.escapes || []).length);
  if (escapes.length) problems.push(`**Escapes:** ${escapes.length} of ${archived.length} archived change(s) needed a fix or revert afterwards (${escapes.map(runName).join(', ')}).`);
  const fb = of('feedback.submitted');
  const hurt = fb.filter((e) => e.d.friction === 'a-lot');
  if (hurt.length) {
    const byPhase = hurt.reduce((m, e) => { if (e.d.phase) m[e.d.phase] = (m[e.d.phase] || 0) + 1; return m; }, {});
    const worst = Object.entries(byPhase).sort((a, b) => b[1] - a[1])[0];
    problems.push(`**Developers reporting a lot of friction:** ${hurt.length} of ${fb.length} feedback answers${worst ? `, mostly in \`${worst[0]}\`` : ''}.`);
  }
  L.push('## Top problems', '', problems.length ? problems.map((p, i) => `${i + 1}. ${p}`).join('\n') : 'No problem indicators fired in this data.', '');

  // detail tables
  if (gateRows.length) {
    L.push('## Gates', '', '| Gate | Runs | Re-run after failing | Rate | Failed, never re-run | Failed results | Max runs in one change |', '|---|---|---|---|---|---|---|');
    for (const g of gateRows) L.push(`| ${g.gate} | ${g.runs} | ${g.retried} | ${pct(g.retried, g.runs)} | ${g.stuck} | ${g.fails}/${g.total} | ${g.maxAttempt} |`);
    if (Object.keys(skips).length) L.push('', `Skipped: ${Object.entries(skips).map(([k, v]) => `${k} ×${v}`).join(', ')}.`);
    L.push('');
  }
  if (Object.keys(phase).length) {
    L.push('## Phases', '', '| Phase | Runs | Median tokens / session | Peak context (max) | Compactions |', '|---|---|---|---|---|');
    for (const [p, v] of Object.entries(phase)) L.push(`| ${p} | ${v.runs.size} | ${fmt(median(v.tokens))} | ${fmt(Math.max(0, ...v.ctx))} | ${v.compactions} |`);
    L.push('');
  }
  const models = {};
  for (const e of of('subagent.start')) { const k = `${e.d.agent_type} | ${e.d.model || 'not recorded'}`; models[k] = (models[k] || 0) + 1; }
  if (Object.keys(models).length) {
    L.push('## Subagents and models', '', '| Subagent | Model | Runs |', '|---|---|---|');
    for (const [k, n] of Object.entries(models).sort((a, b) => b[1] - a[1])) L.push(`| ${k.split(' | ')[0]} | ${k.split(' | ')[1]} | ${n} |`);
    L.push('');
  }
  const missing = {};
  for (const e of of('skill.missing')) missing[e.d.skill] = (missing[e.d.skill] || 0) + 1;
  const apply = runs.map((r) => r.events.filter((e) => e.event === 'apply.iteration').length).filter(Boolean);
  const drift = of('tasks.changed').length + of('spec.scenarios.changed').length;
  L.push('## Process', '',
    `- **Required skills never run:** ${Object.entries(missing).map(([k, v]) => `${k} ×${v}`).join(', ') || 'none'}.`,
    `- **Apply iterations per change:** median ${median(apply)}, max ${Math.max(0, ...apply)}.`,
    `- **Scope changed after approval:** ${drift} time(s) (tasks ${of('tasks.changed').length}, scenarios ${of('spec.scenarios.changed').length}).`,
    `- **Planning artifacts rewritten outside planning:** ${of('artifact.written').filter((e) => !['propose', 'new'].includes(e.phase) && e.d.artifact !== 'tasks').length}.`,
    `- **Backend calls:** ${of('backend.call').length} (${of('backend.call').filter((e) => !e.d.ok).length} failed) · **Environment blockers:** ${of('env.blocker').length}, ${Math.round(of('env.blocker').reduce((n, e) => n + (e.d.wait_s || 0), 0) / 60)} min lost.`,
    `- **Questions asked:** ${of('question.asked').length} · **Retries:** ${of('retry').length} · **Files edited 3+ times in a phase:** ${of('rework.edit').length}.`,
    `- **Tool failures by category:** ${Object.entries(errs).map(([k, v]) => `${k} ×${v}`).join(', ') || 'none'}.`, '');
  if (escapes.length) {
    L.push('## Escapes', '', '| Change | Commit | Kind | Days after archive |', '|---|---|---|---|');
    for (const r of escapes) for (const x of r.escapes) L.push(`| ${r.id} | ${x.sha} | ${x.kind} | ${x.days} |`);
    L.push('');
  }
  if (fb.length) {
    const dist = fb.reduce((m, e) => { m[e.d.friction] = (m[e.d.friction] || 0) + 1; return m; }, {});
    L.push('## Developer feedback', '', `- ${Object.entries(dist).map(([k, v]) => `${k}: ${v}`).join(' · ')}`, ...fb.filter((e) => e.d.note).map((e) => `- "${e.d.note}"${e.d.phase ? ` (${e.d.phase})` : ''}`), '');
  }
  L.push(`_Window: git history of the last ${opts.since} days._`);
  return L.join('\n') + '\n';
}

function main() {
  const args = process.argv.slice(2);
  let out = null; let since = 90; const repos = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--out') out = args[++i];
    else if (args[i] === '--since') since = Number(args[++i]) || 90;
    else repos.push(args[i]);
  }
  if (!repos.length) { console.error('usage: node .pdlc/run-log-collect.cjs [--out report.md] [--since 90] <repo> [<repo> ...]'); process.exit(2); }
  const runs = [];
  for (const repo of repos) {
    if (!fs.existsSync(repo)) { console.error(`skipping ${repo}: not found`); continue; }
    const r = runsIn(repo);
    gitFacts(repo, r, since);
    runs.push(...r);
  }
  const md = report(runs, { since });
  if (out) { fs.writeFileSync(out, md, 'utf8'); console.log(`wrote ${out} (${runs.length} run(s))`); } else process.stdout.write(md);
}

module.exports = { runsIn, report };
if (require.main === module) main();

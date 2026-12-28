#!/usr/bin/env node
/**
 * config-check.cjs - is openspec/config.yaml valid, in one step (3.10).
 *
 * WHY: every phase starts by checking the config (OpenSpec silently ignores a broken one and runs with no schema,
 * rules or code-review gate). Each agent did it its own way: python (not installed on every machine), a hunt for a
 * YAML module - one upgrade spent 10 of its 13 minutes searching the whole disk for one. This finds a parser the
 * machine already has (the one bundled with the OpenSpec CLI, or a test lane's) and checks the file:
 *   - it parses as YAML;
 *   - every item of every `rules:` list and of the `code-review:` block is a plain string (an unquoted ': ' turns
 *     an item into a mapping, and OpenSpec then drops the rules while still exiting 0).
 *
 * Usage: node .pdlc/config-check.cjs [path]   Exit 0 = OK, 1 = problems (printed), 2 = no config / no YAML parser.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { createRequire } = require('module');

const REPO = process.cwd();

function findYaml() {
  // 1. Plain resolution, then the test lanes' own node_modules.
  const bases = [REPO, path.join(REPO, 'acceptance-tests'), path.join(REPO, 'qa-tests')];
  // 2. The OpenSpec CLI on PATH: it bundles `yaml`. Windows npm puts the shim beside node_modules; POSIX npm puts it
  //    in <prefix>/bin with the package in <prefix>/lib/node_modules.
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const pkg of [path.join(dir, 'node_modules', '@fission-ai', 'openspec'), path.join(dir, '..', 'lib', 'node_modules', '@fission-ai', 'openspec')]) {
      if (fs.existsSync(path.join(pkg, 'package.json'))) bases.push(pkg);
    }
    // 3. nvm / Volta / Homebrew / pnpm install the CLI as a SYMLINK (macOS, Linux): follow it to the real file and
    //    walk up to the package root.
    const exe = path.join(dir, 'openspec');
    try {
      if (fs.lstatSync(exe).isSymbolicLink()) {
        let d = path.dirname(fs.realpathSync(exe));
        for (let k = 0; k < 6 && d !== path.dirname(d); k++, d = path.dirname(d)) {
          try { if (JSON.parse(fs.readFileSync(path.join(d, 'package.json'), 'utf8')).name === '@fission-ai/openspec') { bases.push(d); break; } } catch { /* keep walking */ }
        }
      }
    } catch { /* not on this PATH entry */ }
  }
  for (const base of bases) {
    for (const mod of ['yaml', 'js-yaml']) {
      try {
        const req = createRequire(path.join(base, 'package.json'));
        const y = req(mod);
        return { parse: (t) => (y.parse ? y.parse(t) : y.load(t)), from: `${mod} (${path.relative(REPO, base) || '.'})`, dir: path.dirname(req.resolve(`${mod}/package.json`)) };
      } catch { /* next */ }
    }
  }
  return null;
}

function problems(doc) {
  const out = [];
  if (!doc || typeof doc !== 'object') return ['the file is empty or is not a YAML mapping'];
  const rules = doc.rules;
  if (rules && typeof rules === 'object') {
    for (const [artifact, list] of Object.entries(rules)) {
      if (!Array.isArray(list)) { out.push(`rules.${artifact} is not a list`); continue; }
      list.forEach((item, i) => { if (typeof item !== 'string') out.push(`rules.${artifact}[${i + 1}] is a ${Array.isArray(item) ? 'list' : typeof item}, not a string - an unquoted ': ' or '#'? Use the >- form or quote it`); });
    }
  }
  const walk = (v, at) => {
    if (Array.isArray(v)) v.forEach((x, i) => { if (typeof x !== 'string') out.push(`${at}[${i + 1}] is a ${typeof x}, not a string - quote it`); });
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) walk(x, `${at}.${k}`);
  };
  if (doc['code-review'] !== undefined) walk(doc['code-review'], 'code-review');
  return out;
}

function main() {
  const file = path.resolve(process.argv[2] || path.join(REPO, 'openspec', 'config.yaml'));
  if (!fs.existsSync(file)) { console.log(`config-check: ${path.relative(REPO, file)} does not exist`); return 2; }
  const y = findYaml();
  if (!y) { console.log('config-check: no YAML parser found on this machine (none bundled with the OpenSpec CLI on PATH) - parse the file another way; do not search the disk for one'); return 2; }
  let doc;
  try { doc = y.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    console.log(`config-check: FAIL - ${path.relative(REPO, file)} is not valid YAML: ${String(e.message).split('\n')[0]}`);
    return 1;
  }
  const p = problems(doc);
  if (p.length) { console.log(`config-check: FAIL - ${p.length} problem(s):`); p.forEach((x) => console.log(`  - ${x}`)); return 1; }
  console.log(`config-check: OK - parses (${y.from}); schema ${doc.schema || '(none)'}; every rule and code-review item is a string`);
  return 0;
}

if (require.main === module) process.exitCode = main();
module.exports = { problems, findYaml };

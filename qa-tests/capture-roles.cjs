#!/usr/bin/env node
/*
 * Capture several role sessions in one go — you sign in as each, in sequence.
 *   node qa-tests/capture-roles.cjs superadmin nonadmin norole
 * Used by the runner's interactive mode (QA_INTERACTIVE_ROLES) to log in fresh at run time instead of
 * relying on stored sessions. Password is never handled by the tool.
 */
'use strict';
const { loadQaConfig } = require('./support/qa-config');
const { captureRole } = require('./support/capture');

const roles = process.argv.slice(2).filter(Boolean);
if (roles.length === 0) { console.error('usage: node capture-roles.cjs <role> [<role> ...]'); process.exit(2); }

(async () => {
  const qa = loadQaConfig();
  for (const role of roles) await captureRole(qa, role);
  console.log(`[capture] all ${roles.length} role session(s) ready: ${roles.join(', ')}`);
})().catch((e) => { console.error('[capture] failed:', e.message); process.exit(1); });

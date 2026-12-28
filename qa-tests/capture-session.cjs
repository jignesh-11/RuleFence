#!/usr/bin/env node
/*
 * Capture a signed-in session for a named role (persisted for reuse).
 *   node qa-tests/capture-session.cjs <role>
 * <role> must be a key under qa.auth.sessions in openspec/config.yaml (e.g. superadmin, nonadmin, norole),
 * or "default". Password is never handled by the tool.
 */
'use strict';
const { loadQaConfig } = require('./support/qa-config');
const { captureRole } = require('./support/capture');

const role = process.argv[2] || 'default';
captureRole(loadQaConfig(), role).catch((e) => { console.error('[capture] failed:', e.message); process.exit(1); });

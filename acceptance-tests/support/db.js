/* Minimal SQL runner for acceptance-test fixtures — shells out to sqlcmd. Used only to set up deterministic
 * test state (vendor flags, PO status) that the public UI/API cannot reach cheaply. Local Development only.
 *
 * WHERE THE TARGET COMES FROM, and why it is no longer guessed:
 * this file used to default to one project's hardcoded server and database name. When the app
 * moved to a different database, the defaults did not — so fixtures seeded one database while the app read
 * another. Nothing failed: sqlcmd reported success, the app saw no data, and the scenario failed with
 * "expected 1 row, found 0", which sends the reader to look at selectors and assertions. A fixture writing
 * confidently to the wrong database is worse than one that cannot connect at all.
 *
 * Resolution order:
 *   1. ACCEPTANCE_DB_SERVER / ACCEPTANCE_DB_NAME  — explicit, wins.
 *   2. The app's own connection string from the environment (ConnectionStrings__<Name>, or
 *      ACCEPTANCE_DB_CONNECTION_STRING) — so the fixtures follow the app by construction.
 *   3. Nothing. THROW, naming both ways to fix it. Never a hardcoded database name.
 */
const { execFileSync } = require('child_process');

const SQLCMD = process.env.ACCEPTANCE_SQLCMD
  || 'C:\\Program Files\\Microsoft SQL Server\\Client SDK\\ODBC\\170\\Tools\\Binn\\sqlcmd.exe';

// Pick up whatever ConnectionStrings__* the app was started with, so one export configures both.
function connectionStringFromEnv() {
  if (process.env.ACCEPTANCE_DB_CONNECTION_STRING) return process.env.ACCEPTANCE_DB_CONNECTION_STRING;
  const key = Object.keys(process.env).find((k) => k.startsWith('ConnectionStrings__'));
  return key ? process.env[key] : '';
}

function part(cs, names) {
  for (const n of names) {
    const m = new RegExp('(?:^|;)\\s*' + n + '\\s*=\\s*([^;]+)', 'i').exec(cs || '');
    if (m) return m[1].trim();
  }
  return '';
}

// RESOLVED LAZILY, ON FIRST USE — never at require time.
//
// cucumber.cjs auto-requires `support/**/*.js`, so this file loads on EVERY run. Throwing here at
// module scope took the whole developer lane down on any machine without a database target, even for
// suites with no DB fixture at all — and because an upgrade refreshes support/, a project that had
// worked around it got broken again by the next upgrade. The guard belongs where a fixture actually
// needs the database, not where the file is loaded.
let resolved = null;

function resolveTarget() {
  if (resolved) return resolved;

  const cs = connectionStringFromEnv();
  const server = process.env.ACCEPTANCE_DB_SERVER || part(cs, ['Data Source', 'Server', 'Address']);
  const database = process.env.ACCEPTANCE_DB_NAME || part(cs, ['Initial Catalog', 'Database']);

  if (!server || !database) {
    throw new Error(
      '[acceptance/db] No database target. Fixtures will not guess one — a wrong guess seeds a database the app '
      + 'never reads and the failure surfaces as a broken assertion.\n'
      + 'Set either:\n'
      + '  ACCEPTANCE_DB_SERVER=<server>  ACCEPTANCE_DB_NAME=<database>\n'
      + 'or export the app\'s own connection string so both follow the same target, e.g.\n'
      + '  ConnectionStrings__<ContextName>="Data Source=...;Initial Catalog=...;Integrated Security=True"\n'
      + `(seen: server=${server || '<none>'} database=${database || '<none>'})`
    );
  }

  resolved = { server, database };
  return resolved;
}

function rawExec(sql) {
  const { server, database } = resolveTarget();
  return execFileSync(SQLCMD, ['-S', server, '-d', database, '-E', '-C', '-b', '-h', '-1', '-W', '-Q', sql], { encoding: 'utf8' });
}

// APPEND-ONLY (3.11): the acceptance harness may SEED and READ, but it must never DELETE data — not even data a
// scenario created. Deleting its own seed rows is how a scenario destroys real data when it is accidentally pointed
// at a shared/production database, and it makes runs order-dependent. So the fixture DB layer refuses DELETE /
// TRUNCATE / DROP outright; a scenario seeds idempotently (IF NOT EXISTS ... INSERT) and leaves what it creates —
// the throwaway test database keeps it. A scenario that genuinely tests deletion drives the application's OWN
// delete endpoint (product behaviour), not this fixture layer. Last-resort escape: ACCEPTANCE_ALLOW_DESTRUCTIVE_SQL.
const ALLOW_DESTRUCTIVE = /^(1|true|yes)$/i.test(process.env.ACCEPTANCE_ALLOW_DESTRUCTIVE_SQL || '');
// Pure, exported for tests: does this SQL contain a DELETE / TRUNCATE / DROP command? String literals and comments
// are neutralised first so seed DATA that merely contains the word "delete" cannot trip the check.
function isDestructiveSql(sql) {
  const text = String(sql == null ? '' : sql)
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''");
  return /\bDELETE\b/i.test(text)
    || /\bTRUNCATE\b/i.test(text)
    || /\bDROP\s+(TABLE|DATABASE|SCHEMA|VIEW|INDEX|PROC(?:EDURE)?|FUNCTION|TRIGGER)\b/i.test(text);
}
function refuseDestructive(sql) {
  if (ALLOW_DESTRUCTIVE || !isDestructiveSql(sql)) return;
  throw new Error(
    '[acceptance/db] REFUSING a destructive statement: the acceptance harness is APPEND-ONLY — it may seed and '
    + 'read, but never DELETE / TRUNCATE / DROP, not even data a scenario created. Make the seed idempotent '
    + '(e.g. IF NOT EXISTS (...) INSERT ...) and leave what you create; the test database keeps it. If a scenario '
    + 'genuinely must test deletion, drive the application\'s own delete endpoint, not this fixture DB layer. '
    + '(Last resort only: set ACCEPTANCE_ALLOW_DESTRUCTIVE_SQL=1.)'
  );
}

// C10 (3.11): REFUSE to run fixtures against a database that is not MARKED as a test database. Acceptance fixtures
// write and reset data; run against a shared or production database and they destroy real records (a team lost
// product configurations exactly this way). The mark is a DB-level extended property PDLC_TEST_DB on the throwaway
// test database - content the developer sets once, not a new setting, and never present on a production database.
const MARKER = 'PDLC_TEST_DB';
const MARKER_QUERY = `SELECT ISNULL(CAST(value AS varchar(20)), '') FROM sys.extended_properties WHERE class = 0 AND name = '${MARKER}'`;
const MARK_HOW = `EXEC sys.sp_addextendedproperty @name=N'${MARKER}', @value=N'yes';`;
const isTestDbMarker = (v) => /^(yes|true|1)$/i.test(String(v == null ? '' : v).trim());

// Pure decision + message, so the refusal is unit-testable without a database.
function confirmTestDb(markerValue, server, database) {
  if (isTestDbMarker(markerValue)) return;
  throw new Error(
    `[acceptance/db] REFUSING to run fixtures: database "${database}" on "${server}" is not marked as a test `
    + 'database. Acceptance fixtures write and RESET data - running them against a shared or production database '
    + 'can destroy real records.\nMark the throwaway TEST database once (run it against that database ONLY, never a '
    + `production one):\n  ${MARK_HOW}\nSet PDLC_TEST_DB to yes / true / 1.`
  );
}

let testDbOk = false;
function assertTestDb() {
  if (testDbOk) return;
  const { server, database } = resolveTarget();
  let value;
  try { value = rawExec('SET NOCOUNT ON; ' + MARKER_QUERY).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || ''; }
  catch (e) { throw new Error(`[acceptance/db] could not confirm "${database}" on "${server}" is a test database (the PDLC_TEST_DB check failed): ${e.message}`); }
  confirmTestDb(value, server, database);
  testDbOk = true;
}

function exec(sql) {
  refuseDestructive(sql);                        // append-only (3.11): the harness never deletes data
  assertTestDb();                                // C10: never touch an unmarked database
  return rawExec(sql);
}
// Scalar query → first cell as trimmed string.
function scalar(sql) {
  return exec('SET NOCOUNT ON; ' + sql).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0] || '';
}

// `target` stays a property so existing callers keep working (db.target.server), but reading it is
// what triggers resolution — so merely requiring this module still cannot throw.
module.exports = { exec, scalar, resolveTarget, confirmTestDb, isTestDbMarker, isDestructiveSql, MARKER };
Object.defineProperty(module.exports, 'target', { enumerable: true, get: resolveTarget });

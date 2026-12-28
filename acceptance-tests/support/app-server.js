/* App lifecycle for the acceptance suite — TECH-AGNOSTIC + MULTI-SERVICE.
 *
 * Services come from config `acceptance.services` (the scenario-test command passes them as JSON in
 * env ACCEPTANCE_SERVICES). Each service declares its own start command, so ANY stack works:
 *   [{ name:"api", cwd:"server", run:"npm run start",  health_url:"http://localhost:4000/health" },
 *    { name:"web", cwd:"client", run:"npm run dev", watch:"npm run dev", health_url:"http://localhost:3000" }]
 * If ACCEPTANCE_SERVICES is absent, it falls back to the .NET default (dotnet run on base_url).
 *
 * Modes (env ACCEPTANCE_MANAGE_APP):
 *   unset  → attach to whatever is already live at each health_url; else start it (no build assumptions).
 *   "1"/"rebuild" → the harness OWNS each service: stop what's on the port, then run (fresh build).
 *   "attach" → if a service is up, reuse it (no restart); else start it. Fast path for glue-only reruns.
 *   "watch"  → start each service with its `watch` command (hot reload); attach if already up.
 * manage modes keep services running for reuse (attach reruns skip startup); ACCEPTANCE_STOP_APP=1 stops them.
 */
const { spawn, spawnSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');

const repoRoot = path.resolve(__dirname, '..', '..');

// Settings come from openspec/config.yaml via the shared loader (env overrides > config > default). Relying on
// the caller to export ACCEPTANCE_APP_CSPROJ made the documented config key INERT: nothing in the harness read
// config.yaml, and the commands only pass BASE_URL / MANAGE_APP / HEADED — so `acceptance.app_csproj` was set,
// ignored, and the run died with "no app lifecycle configured".
const { loadAcceptanceConfig } = require('./acceptance-config');
const acceptanceCfg = loadAcceptanceConfig();

// .NET fallback ONLY: which project to run. There is deliberately NO default — a hardcoded project path is a
// project-specific assumption, and this runner ships to any stack. Set `acceptance.app_csproj` in
// openspec/config.yaml, or better, declare `acceptance.services` and skip the .NET path entirely.
// Missing values fail loudly in loadServices().
const csproj = acceptanceCfg.appCsproj || '';
let started = []; // child processes we launched (empty if we attached to existing ones)

/* SOURCE FINGERPRINT: "was the running app built from the code on disk?" (3.10).
 *
 * WHY: the attach modes reuse a live app to save a rebuild, and nothing checked that the live app was built
 * from the current source. A fix-loop re-run after editing app code then tested the OLD binary, and could
 * pass on code that no longer exists. The fingerprint is git-based so it works for any stack: HEAD plus the
 * content of every changed or untracked file, EXCLUDING the PDLC's own folders and the test runners (editing a
 * step definition does not need an app rebuild). The harness records it when it boots the app; a later attach
 * compares it and rebuilds on a mismatch. Returns null outside git, and then attach behaves as before. */
const FINGERPRINT_SKIP = new Set(['openspec', 'qa-tests', '.pdlc', '.pdlc-backups', '.claude', '.cursor',
  '.opencode', '.codex', '.agents', 'node_modules']);
const bootStampPath = path.join(__dirname, '..', 'reports', 'app-boot.json');

function sourceFingerprint() {
  const git = (args) => spawnSync('git', args, { cwd: repoRoot, maxBuffer: 64 * 1024 * 1024 });
  const status = git(['status', '--porcelain=v1', '-z', '-uall']);
  if (status.status !== 0 || !status.stdout) return null;
  const head = git(['rev-parse', 'HEAD']);
  const runnerTop = String(acceptanceCfg.runnerDir || 'acceptance-tests').split(/[\\/]/)[0];
  const entries = status.stdout.toString('utf8').split('\0');
  const paths = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e) continue;
    if (e[0] === 'R' || e[0] === 'C') i++; // with -z the rename/copy SOURCE is the next entry; skip it
    const p = e.slice(3);
    const top = p.split('/')[0];
    if (FINGERPRINT_SKIP.has(top) || top === runnerTop) continue;
    paths.push(p);
  }
  const hash = crypto.createHash('sha1');
  hash.update(head.status === 0 ? head.stdout : Buffer.from('no-head'));
  for (const p of paths.sort()) {
    hash.update(`\0${p}\0`);
    try { hash.update(fs.readFileSync(path.join(repoRoot, p))); } catch { hash.update('missing'); }
  }
  return hash.digest('hex');
}

function readBootStamp() {
  try { return JSON.parse(fs.readFileSync(bootStampPath, 'utf8')); } catch { return null; }
}

function writeBootStamp(fingerprint, mode) {
  try {
    fs.mkdirSync(path.dirname(bootStampPath), { recursive: true });
    fs.writeFileSync(bootStampPath, JSON.stringify({ fingerprint, mode: mode || 'start', at: new Date().toISOString() }, null, 2));
  } catch { /* best effort: without a stamp the next attach simply cannot skip anything */ }
}

function ping(url, timeoutMs = 3000) {
  return new Promise((resolve) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { timeout: timeoutMs, rejectUnauthorized: false }, (res) => { res.resume(); resolve(!!(res.statusCode && res.statusCode > 0)); });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

// `ping` above answers "is something listening?" — it resolves true for ANY status, 500 included. That is the
// right question for boot-waiting and the wrong one for "can this app serve a request". An app whose database
// is unreachable binds its port immediately and then 500s every page: liveness passes, the suite starts, and
// the run reports "N scenarios failed" when the truth is "the app cannot open its database". This probe asks
// the second question, so an environment fault is named as one instead of arriving as a wall of red steps.
function probe(url, timeoutMs = 15000) {
  return new Promise((resolve) => {
    const lib = url.startsWith('https') ? https : http;
    const req = lib.get(url, { timeout: timeoutMs, rejectUnauthorized: false }, (res) => {
      let body = '';
      res.on('data', (c) => { if (body.length < 2000) body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', (e) => resolve({ status: 0, body: String(e && e.message) }));
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: 'timed out' }); });
  });
}

// Throws with the status and the first meaningful line of the response when the app is up but unhealthy.
async function assertHealthy(baseUrl) {
  const path = (acceptanceCfg.auth && acceptanceCfg.auth.probe_path) || '/';
  const url = baseUrl.replace(/\/$/, '') + (path.startsWith('/') ? path : '/' + path);
  const { status, body } = await probe(url);
  if (status >= 500 || status === 0) {
    const first = String(body || '').split('\n').map((l) => l.trim()).find((l) => l.length > 0) || '(no body)';
    throw new Error(
      `the app is listening on ${baseUrl} but returned ${status || 'no response'} for ${path}. ` +
      `It is up, not healthy — fix this before reading the scenario results, which will all fail for this reason. ` +
      `First line of the response: ${first.slice(0, 300)}`
    );
  }
  console.error(`[app] health probe ${path} -> ${status}.`);
}

function portOf(url) { try { const u = new URL(url); return u.port || (u.protocol === 'https:' ? 443 : 80); } catch { return null; } }

function killPort(port) {
  if (!port) return;
  if (process.platform !== 'win32') {
    // `fuser` is Linux-only (psmisc) and is NOT present on macOS, where the old `fuser -k … || true` silently
    // did nothing — the port stayed held and every rebuild/restart then timed out waiting for the app. Try
    // `lsof` first (present on macOS and most Linux), fall back to `fuser`, and use `sh` rather than `bash`.
    const script = `pids=$(lsof -ti tcp:${port} 2>/dev/null || true); `
      + `if [ -z "$pids" ]; then pids=$(fuser ${port}/tcp 2>/dev/null || true); fi; `
      + `if [ -n "$pids" ]; then kill -9 $pids 2>/dev/null || true; fi; exit 0`;
    try { spawnSync('sh', ['-c', script]); } catch { /* best effort */ }
    return;
  }
  try {
    const out = spawnSync('cmd', ['/c', `netstat -ano | findstr :${port} | findstr LISTENING`], { encoding: 'utf8' }).stdout || '';
    const pids = new Set();
    out.split(/\r?\n/).forEach((line) => { const m = line.trim().match(/\s(\d+)\s*$/); if (m) pids.add(m[1]); });
    pids.forEach((pid) => { try { spawnSync('taskkill', ['/PID', pid, '/T', '/F']); } catch { /* ignore */ } });
  } catch { /* ignore */ }
}

/* Stop a stale process that holds the app's BUILD OUTPUT even though it no longer answers the health URL.
 *
 * killPort only knows about the port. A `dotnet run` wrapper spawns the real executable as a CHILD, and that
 * child can outlive the wrapper — no longer listening, but still locking bin/, which makes the next rebuild
 * fail with MSB3027. Only the .NET fallback can be handled generically: its executable is named after the
 * csproj. A config-declared `service` can be any stack, so there is no image name to infer — that case relies
 * on killPort plus the "own the port" assertion in startService. */
function killAppImage(svc) {
  if (svc.name !== 'app' || !csproj) return;          // .NET fallback only
  const exe = path.basename(csproj).replace(/\.csproj$/i, '');
  if (!exe) return;
  try {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/IM', `${exe}.exe`, '/T', '/F'], { stdio: 'ignore' });
    } else {
      spawnSync('sh', ['-c', `pkill -f '${exe}(\\.dll)?' 2>/dev/null || true`], { stdio: 'ignore' });
    }
  } catch { /* best effort — the port assertion below is the real guard */ }
}

// Resolve the service list: config-provided (any tech) or the .NET fallback.
function loadServices(baseUrl) {
  const raw = process.env.ACCEPTANCE_SERVICES;
  if (raw) {
    try { const svcs = JSON.parse(raw); if (Array.isArray(svcs) && svcs.length) return svcs; }
    catch { console.error('[app] ACCEPTANCE_SERVICES is not valid JSON — using the default service.'); }
  }
  // Same reason as app_csproj above: the config key must work on its own, without the caller exporting env.
  if (acceptanceCfg.services) return acceptanceCfg.services;
  // No services declared → fall back to a single .NET app. That fallback needs a project path; without one we
  // cannot guess (a repo may hold several .csproj — app, tests, backups) so fail with actionable guidance
  // instead of booting the wrong thing or silently doing nothing.
  if (!csproj) {
    throw new Error(
      '[app] no app lifecycle configured. Declare `acceptance.services` in openspec/config.yaml (any stack — '
      + 'each service gives its own run/health_url), or for a single .NET app set `acceptance.app_csproj`. '
      + 'Run /opsx:test-setup to configure this.',
    );
  }
  const url = new URL(baseUrl);
  const noRestore = process.env.ACCEPTANCE_NO_RESTORE === '0' ? '' : '--no-restore ';
  const urls = `${url.protocol}//${url.host}`;
  // --no-launch-profile so ASPNETCORE_ENVIRONMENT (below) wins over launchSettings.json — the acceptance
  // suite needs the app in Development (that is where the Development-only TestSupport seeding endpoints live).
  return [{
    name: 'app', cwd: '.',
    run: `dotnet run ${noRestore}--no-launch-profile -v quiet --project ${csproj} --urls ${urls}`,
    watch: `dotnet watch --non-interactive --project ${csproj} run ${noRestore}--no-launch-profile -v quiet --urls ${urls}`,
    health_url: baseUrl,
  }];
}

function spawnCmd(cmd, cwd, name = 'app') {
  // The app's output goes to a LOG FILE, not to our stdout/stderr.
  //
  // WHY: `manage_app` deliberately leaves the service RUNNING so later runs can attach. With
  // stdio:'inherit' that surviving child holds this process's stdout/stderr handles open forever, so any
  // caller that redirects or pipes our output (`node scenario-gate.cjs x > log`, CI, an agent capturing the
  // run) NEVER gets its command back — the gate had already written its PASS verdict and exited, but the
  // shell was still waiting on the app's inherited handles. Writing to a file and unref()ing the child lets
  // us exit cleanly while the app keeps running, and keeps the boot diagnostics (they were previously buried
  // in the gate's own output anyway).
  const logDir = path.join(__dirname, '..', 'reports');
  fs.mkdirSync(logDir, { recursive: true });
  const logPath = path.join(logDir, `app-${name}.log`);
  let out;
  try { out = fs.openSync(logPath, 'a'); } catch { out = 'ignore'; }
  console.error(`[app] ${name}: output -> ${path.relative(repoRoot, logPath)}`);

  const child = spawn(cmd, {
    cwd: path.resolve(repoRoot, cwd || '.'),
    stdio: ['ignore', out, out],
    shell: true, // run the raw command string on the platform shell — any tech's CLI
    env: {
      // Default the app to Development so acceptance runs against the same env as local dev (and so the
      // Development-only TestSupport seeding endpoints are available). Overridable via ACCEPTANCE_APP_ENV.
      ASPNETCORE_ENVIRONMENT: process.env.ASPNETCORE_ENVIRONMENT || process.env.ACCEPTANCE_APP_ENV || 'Development',
      ...process.env,
      DOTNET_WATCH_RESTART_ON_RUDE_EDIT: '1', DOTNET_WATCH_SUPPRESS_EMOJIS: '1',
    },
  });
  // Don't let a service we intend to leave running keep the event loop (or the caller's pipe) alive.
  child.unref();
  started.push(child);
  return child;
}

async function waitHealthy(url, bootTimeoutMs) {
  const deadline = Date.now() + bootTimeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    // Check the START COMMAND before the health URL. Pinging first meant a FAILED BUILD could still look
    // healthy: `dotnet run` exits non-zero on a compile/copy error, but if any other instance answers the URL
    // the ping wins the race and the suite runs against a binary that was never built. A dead start command
    // is decisive; a responding URL is not.
    const dead = started.find((c) => c.exitCode !== null && c.exitCode !== 0);
    if (dead) {
      throw new Error(`[app] the start command exited with code ${dead.exitCode} before ${url} came up — `
        + 'the build or launch FAILED. Not continuing: anything answering that URL now is a stale process, '
        + 'and testing it would report results for code that was never built. See acceptance-tests/reports/app-*.log.');
    }
    if (await ping(url)) { console.error(`[app] up at ${url}.`); return; }
    if (started.some((c) => c.exitCode !== null)) throw new Error(`[app] a service exited early before ${url} came up.`);
  }
  throw new Error(`[app] timed out after ${bootTimeoutMs}ms waiting for ${url}. DB reachable / port free / command correct?`);
}

async function startService(svc, { mode, bootTimeoutMs }) {
  const health = svc.health_url;
  const up = health ? await ping(health, 4000) : false;
  const attachIfUp = mode === 'attach' || mode === 'watch';
  if (up && (attachIfUp || !mode)) { console.error(`[app] ${svc.name}: up at ${health} — attaching (no restart).`); return; }
  const rebuilding = mode === '1' || mode === 'rebuild';
  if (rebuilding) {
    // ALWAYS clear before a rebuild — do NOT gate this on "is it currently serving?".
    // A previous run can leave a DETACHED child that no longer answers the health URL but still HOLDS THE
    // BUILD OUTPUT. The rebuild then dies with MSB3027 ("file is locked by ..."), while some other instance
    // keeps answering — so the suite silently runs against a binary that was never compiled.
    console.error(`[app] ${svc.name}: clearing port ${portOf(health)} and any stale app process ...`);
    killPort(portOf(health));
    killAppImage(svc);
    for (let i = 0; i < 10 && (await ping(health, 2000)); i++) await new Promise((r) => setTimeout(r, 1000));
    // The OS releases the build-output file lock a beat AFTER the process exits — wait so the rebuild's
    // copy to bin/ doesn't hit an MSB3027 lock. (Also: never run two manage_app rebuilds concurrently.)
    await new Promise((r) => setTimeout(r, 3000));
    // OWN THE PORT before starting. If something still answers, a later health check cannot prove it reached
    // OUR build — it may be the stale process that blocked the rebuild. Refuse rather than test the wrong code.
    if (health && (await ping(health, 2000))) {
      throw new Error(`[app] ${svc.name}: something is STILL serving ${health} after the stop step. `
        + 'Refusing to continue: a health check would pass against a stale binary and the suite would report '
        + 'results for code that was never built. Stop that process and re-run.');
    }
  } else if (up && mode) { // attach-ish modes that still want a restart
    console.error(`[app] ${svc.name}: stopping instance on port ${portOf(health)} to restart ...`);
    killPort(portOf(health));
    for (let i = 0; i < 10 && (await ping(health, 2000)); i++) await new Promise((r) => setTimeout(r, 1000));
    await new Promise((r) => setTimeout(r, 3000));
  }
  if (svc.build && mode === '1') { console.error(`[app] ${svc.name}: build (${svc.build})`); spawnSync(svc.build, { cwd: path.resolve(repoRoot, svc.cwd || '.'), stdio: 'inherit', shell: true }); }
  const cmd = (mode === 'watch' && svc.watch) ? svc.watch : svc.run;
  console.error(`[app] ${svc.name}: starting (${cmd})`);
  spawnCmd(cmd, svc.cwd, svc.name || 'app');
  if (health) await waitHealthy(health, bootTimeoutMs);
}

async function ensureAppUp(baseUrl, { bootTimeoutMs = 180000 } = {}) {
  let mode = process.env.ACCEPTANCE_MANAGE_APP ? String(process.env.ACCEPTANCE_MANAGE_APP).toLowerCase() : '';
  const services = loadServices(baseUrl);
  // NEVER TEST A STALE BINARY (3.10). In the attach modes, compare the source with the fingerprint recorded when
  // this harness booted the app; if the code changed since, rebuild instead of attaching. Watch mode reloads
  // on its own, and the rebuild modes always rebuild, so neither needs the check.
  const fingerprint = mode === 'watch' ? null : sourceFingerprint();
  if (mode === '' || mode === 'attach') {
    const boot = readBootStamp();
    if (boot && boot.fingerprint && fingerprint && boot.fingerprint !== fingerprint) {
      console.error('[app] the source changed since this harness booted the app: rebuilding, so the run never tests a stale binary.');
      mode = '1';
    } else if (boot && boot.fingerprint && boot.fingerprint === fingerprint) {
      console.error('[app] source unchanged since the app was booted: attaching is safe.');
    }
  }
  // Start services in order (API before web is the natural declaration order).
  for (const svc of services) await startService(svc, { mode, bootTimeoutMs });
  if (started.length) writeBootStamp(fingerprint, mode);
  // Up is not the same as healthy — see assertHealthy. Skippable for a suite that deliberately tests
  // error responses, but on by default, because the failure it catches is otherwise read as 6 broken tests.
  if (!process.env.ACCEPTANCE_SKIP_HEALTH_PROBE) await assertHealthy(baseUrl);
}

async function stopApp() {
  if (!started.length) return; // we attached; leave running
  if (process.env.ACCEPTANCE_MANAGE_APP && !process.env.ACCEPTANCE_STOP_APP) {
    console.error('[app] manage_app: leaving service(s) running for reuse (attach reruns skip startup). Set ACCEPTANCE_STOP_APP=1 to stop.');
    return;
  }
  console.error('[app] stopping service(s) we started ...');
  for (const c of started) {
    try { if (process.platform === 'win32') spawn('taskkill', ['/pid', String(c.pid), '/T', '/F']); else c.kill('SIGTERM'); } catch { /* ignore */ }
  }
  started = [];
}

// loadServices is exported for testability — it encodes the "which lifecycle am I using?" decision, so it is
// the piece worth asserting on directly (services vs .NET fallback vs unconfigured-error).
module.exports = { ensureAppUp, stopApp, loadServices, sourceFingerprint };

#!/usr/bin/env node
/**
 * resource-guard.cjs - leave nothing running, and go easy on small machines (3.10, S5). Any stack.
 *
 * WHY: developers reported the machine freezing (CPU/RAM full) since 3.8. Measured on one machine: the app a phase
 * booted was still running after the session ended, ten `dotnet` processes from two days before were still
 * resident, and commit memory sat at 87-97%. Each story added a few hundred MB that nothing gave back. Builds use
 * every core, so when that overlaps with leftovers and several sessions, the machine swaps and hangs.
 *
 *   node .pdlc/resource-guard.cjs mark  <change> --phase <phase>
 *       Records the time this phase started. Stops nothing.
 *   node .pdlc/resource-guard.cjs sweep <change> --phase <phase> [--archive] [--dry-run]
 *       Stops what THIS phase left running: processes that started after the phase's mark AND belong to this
 *       repository (their program, command line or working folder is inside it), with their child processes.
 *       Never touches anything that was already running at the mark, anything outside this repository (IDE,
 *       browsers, other projects), this session or its parents. Prints what it stopped, by name and id only.
 *       --archive: the threshold is the change's FIRST mark, so leftovers of earlier phases go too, and the
 *       stack's resident build servers are released (.NET: `dotnet build-server shutdown`; Gradle: --stop).
 *       Without a mark there is nothing to compare with: it reports and stops nothing.
 *   node .pdlc/resource-guard.cjs run -- <command ...>
 *       Every build and test the PDLC runs goes through this. Always: lower CPU priority for the command, its
 *       children and the build servers it talks to, so the developer's own work stays responsive (measured on a
 *       .NET web application build: worst-case foreground delay 1.5-1.8 s -> 0.27 s). Only when memory is actually tight at
 *       that moment (under 15% or 3 GB of RAM available): also fewer workers where the stack has a switch for it
 *       (dotnet -m:2, jest/vitest --maxWorkers=2, a Node heap cap). Exit code passes through.
 *   node .pdlc/resource-guard.cjs workers
 *       Prints the QA-lane browser worker count for this machine (by RAM, 2 when memory is tight).
 *
 * Nothing to configure. Exit 0 = done (or nothing to do), 2 = could not run. Never fails a phase.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync, spawn } = require('child_process');

const REPO = process.cwd();
const CHANGE_RE = /^[a-z0-9][a-z0-9._-]*$/i;
const WIN = process.platform === 'win32';
// Never a target, even inside the repo: shells, editors, the AI clients, git. Stopping a dev server is right;
// stopping the terminal or IDE that launched it is not.
const NEVER = /^(claude|code|cursor|devenv|rider64|rider|idea64|explorer|cmd|powershell|pwsh|bash|sh|zsh|fish|conhost|windowsterminal|wt|git|ssh|sshd|tmux|screen|opencode|codex)(\.exe)?$/i;

/* ---------- memory + CPU pressure, measured at the moment it matters (no setting) ---------- */
/** Pure, exported for tests: is the machine short of memory right now? */
function memoryTight(free = os.freemem(), total = os.totalmem()) {
  return free < 0.15 * total || free < 3 * 1024 ** 3;
}
// N1 (3.11) — CPU/RAM STABILITY. The freeze reports behind 3.8's resource work were not low RAM alone: several
// sessions building at once pegged every core, and a full-core build on an already-saturated machine hangs it even
// when memory is momentarily fine. So the "go easy" trigger is no longer RAM-only — it also fires when the CPU is
// already busy, and then the same lever (fewer build/test workers + the lower priority this run always sets) eases
// CPU contention too.
const CPU_BUSY = 0.85; // 85% of cores busy -> already saturated
/** Pure, exported for tests: is the CPU already saturated, given a 0..1 busy fraction? */
function cpuBusy(busyFraction, threshold = CPU_BUSY) { return Number(busyFraction) > threshold; }
/** Pure, exported for tests: should a build/test go easy because the machine is under memory OR CPU pressure? */
function systemUnderPressure(free = os.freemem(), total = os.totalmem(), busyFraction = 0) {
  return memoryTight(free, total) || cpuBusy(busyFraction);
}
// Impure, thin: the current CPU busy fraction (0..1). POSIX has a real load average; Windows reports 0 for it, so
// there we sample per-core idle over a short window (negligible beside a build). Never throws.
function machineCpuBusy() {
  try {
    const cores = (os.cpus() || []).length || 1;
    const la = os.loadavg()[0];
    if (la > 0) return la / cores;
    const snap = () => (os.cpus() || []).reduce((a, c) => { const t = c.times; a.idle += t.idle; a.total += t.idle + t.user + t.nice + t.sys + t.irq; return a; }, { idle: 0, total: 0 });
    const a = snap(); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150); const b = snap();
    const dt = b.total - a.total; const di = b.idle - a.idle;
    return dt > 0 ? 1 - di / dt : 0;
  } catch { return 0; }
}
const LIGHT_WORKERS = 2;

/* ---------- processes: id, parent, start time, program, command line, folder (kept in memory, never printed) ---------- */
function listProcesses() {
  if (WIN) {
    const ps = "Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{ p=$_.ProcessId; pp=$_.ParentProcessId; n=$_.Name; x=$_.ExecutablePath; c=$_.CommandLine; s=$(if ($_.CreationDate) { $_.CreationDate.ToUniversalTime().ToString('o') } else { '' }) } } | ConvertTo-Json -Compress";
    const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], { encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true });
    if (r.status !== 0) return null;
    let a; try { a = JSON.parse(r.stdout); } catch { return null; }
    return (Array.isArray(a) ? a : [a]).map((o) => ({ pid: o.p, ppid: o.pp, name: o.n || '', exe: o.x || '', cmd: o.c || '', cwd: '', start: Date.parse(o.s) || 0 }));
  }
  // PDLC_RG_FORCE_PS=1 takes the macOS `ps` path on Linux, so that path can be tested without a Mac.
  if (fs.existsSync('/proc/self/stat') && !process.env.PDLC_RG_FORCE_PS) {
    const btime = Number((fs.readFileSync('/proc/stat', 'utf8').match(/^btime (\d+)/m) || [])[1]) * 1000;
    const hz = Number(spawnSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).stdout) || 100;
    const out = [];
    for (const d of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(d)) continue;
      try {
        const st = fs.readFileSync(`/proc/${d}/stat`, 'utf8');
        const rest = st.slice(st.lastIndexOf(')') + 2).split(' ');
        const rd = (f) => { try { return f(); } catch { return ''; } };
        out.push({ pid: Number(d), ppid: Number(rest[1]), name: st.slice(st.indexOf('(') + 1, st.lastIndexOf(')')),
          exe: rd(() => fs.readlinkSync(`/proc/${d}/exe`)), cmd: rd(() => fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').replace(/\0/g, ' ')),
          cwd: rd(() => fs.readlinkSync(`/proc/${d}/cwd`)), start: btime + (Number(rest[19]) / hz) * 1000 });
      } catch { /* process ended */ }
    }
    return out;
  }
  const r = spawnSync('ps', ['-axww', '-o', 'pid=,ppid=,lstart=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.status !== 0) return null;
  return r.stdout.split('\n').filter(Boolean).map((l) => {
    const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\w+\s+\w+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/);
    if (!m) return null;
    const cmd = m[4]; const exe = cmd.split(/\s+/)[0];
    return { pid: Number(m[1]), ppid: Number(m[2]), name: path.basename(exe), exe, cmd, cwd: '', start: Date.parse(m[3]) || 0 };
  }).filter(Boolean);
}

function inRepo(p, root = REPO) {
  const norm = (s) => String(s || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const r = norm(root); const rl = WIN ? r.toLowerCase() : r;
  const hit = (s) => { const v = WIN ? norm(s).toLowerCase() : norm(s); return v === rl || v.startsWith(`${rl}/`); };
  if (hit(p.exe) || hit(p.cwd)) return true;
  // A command line naming a path inside the repo (node .../node_modules/next/... dev, a test host's dll ...).
  const cmd = WIN ? norm(p.cmd).toLowerCase() : norm(p.cmd);
  let i = cmd.indexOf(rl);
  while (i >= 0) {
    const next = cmd[i + rl.length];
    if (next === undefined || next === '/' || next === '"' || next === "'" || next === ' ') return true;
    i = cmd.indexOf(rl, i + 1);
  }
  return false;
}

function ancestors(list, pid) {
  const byPid = new Map(list.map((p) => [p.pid, p])); const out = new Set();
  let cur = byPid.get(pid);
  for (let guard = 0; cur && guard < 64; guard++) { out.add(cur.pid); cur = byPid.get(cur.ppid); }
  return out;
}

/** Pure selection, exported for tests: which processes a sweep stops. */
// "New since the mark" is decided by the process ids the mark saw when it has them: start times can be off by a
// second or more (ps reports whole seconds, and a container's boot clock drifts), and one run here judged a process
// started 1.2 s after the mark as older than it. A process id absent at the mark belongs to a process started after it.
function selectTargets(list, { since, selfPid, root, knownPids }) {
  const own = ancestors(list, selfPid);
  const isNew = (p) => (knownPids ? !knownPids.has(p.pid) : p.start > since);
  const picked = list.filter((p) => isNew(p) && !own.has(p.pid) && !NEVER.test(p.name) && inRepo(p, root));
  // Children of a target go with it (a dev server's workers, a `dotnet run` host's app), even when their program
  // lives outside the repo - but never this session or its parents.
  const kids = new Map(); for (const p of list) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(p); }
  const all = new Map(picked.map((p) => [p.pid, p]));
  const stack = [...picked];
  while (stack.length) { const p = stack.pop(); for (const k of kids.get(p.pid) || []) if (!all.has(k.pid) && !own.has(k.pid) && isNew(k)) { all.set(k.pid, k); stack.push(k); } }
  return [...all.values()];
}

function stop(targets) {
  const stopped = [];
  for (const p of targets) {
    try {
      if (WIN) { const r = spawnSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], { encoding: 'utf8', windowsHide: true }); if (r.status === 0 || /not found/i.test(r.stderr || '')) stopped.push(p); }
      else { process.kill(p.pid, 'SIGTERM'); stopped.push(p); }
    } catch { /* already gone */ }
  }
  if (!WIN) {
    const until = Date.now() + 3000;
    // A process that has exited but is not yet reaped by its parent (a zombie) holds no memory: count it as gone.
    const running = (pid) => {
      try { process.kill(pid, 0); } catch { return false; }
      try { const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return st[st.lastIndexOf(')') + 2] !== 'Z'; } catch { return true; }
    };
    while (Date.now() < until && stopped.some((p) => running(p.pid))) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
    for (const p of stopped) { try { process.kill(p.pid, 'SIGKILL'); } catch { /* gone */ } }
  }
  return stopped;
}

/* ---------- build servers (archive) ---------- */
function releaseBuildServers() {
  const done = [];
  // The repo root and its direct sub-folders only: a full recursive walk of a repo with node_modules is slow.
  const has = (re) => {
    try {
      const top = fs.readdirSync(REPO, { withFileTypes: true });
      if (top.some((e) => e.isFile() && re.test(e.name))) return true;
      return top.filter((e) => e.isDirectory() && !/^(\.|node_modules$)/.test(e.name))
        .some((d) => { try { return fs.readdirSync(path.join(REPO, d.name)).some((f) => re.test(f)); } catch { return false; } });
    } catch { return false; }
  };
  if (has(/\.(sln|slnx|csproj|fsproj|vbproj)$/i)) {
    const r = spawnSync('dotnet', ['build-server', 'shutdown'], { encoding: 'utf8', windowsHide: true, timeout: 60000 });
    done.push(`dotnet build-server shutdown: ${r.status === 0 ? 'ok' : 'not available'}`);
  }
  if (fs.existsSync(path.join(REPO, WIN ? 'gradlew.bat' : 'gradlew'))) {
    const r = spawnSync(path.join(REPO, WIN ? 'gradlew.bat' : 'gradlew'), ['--stop'], { encoding: 'utf8', windowsHide: true, timeout: 60000, shell: WIN });
    done.push(`gradle --stop: ${r.status === 0 ? 'ok' : 'not available'}`);
  }
  return done;
}

/* ---------- low-resource run ---------- */
/** Pure, exported for tests: the command and environment a low-resource run uses. */
function lightCommand(cmd, env, workers) {
  let c = cmd;
  if (/\bdotnet\s+(build|test|publish|pack|msbuild)\b/i.test(c) && !/(\s|^)(-m|-maxcpucount|\/m|\/maxcpucount)(:|\s|$)/i.test(c)) c = c.replace(/\bdotnet\s+(build|test|publish|pack|msbuild)\b/i, (m) => `${m} -m:${workers}`);
  if (/\b(jest|vitest)\b/.test(c) && !/--maxWorkers/.test(c)) c = c.replace(/\b(jest|vitest)\b(\s+run)?/, (m) => `${m} --maxWorkers=${workers}`);
  const e = { ...env };
  if (!/--max-old-space-size/.test(e.NODE_OPTIONS || '')) e.NODE_OPTIONS = `${e.NODE_OPTIONS ? `${e.NODE_OPTIONS} ` : ''}--max-old-space-size=2048`;
  return { cmd: c, env: e };
}

// Long-lived build servers that a build talks to over a pipe instead of running as its child.
const BUILD_SERVERS = /^(VBCSCompiler|MSBuild|MSBuildTaskHost)(\.exe)?$/i;
const BUILD_SERVER_CMD = /VBCSCompiler\.dll|MSBuild\.dll.*\/nodemode|GradleDaemon|KotlinCompileDaemon/i;
/** Process ids of running build servers. A light listing (tasklist / ps), polled during a low-resource run. */
function buildServerPids() {
  if (WIN) {
    const r = spawnSync('tasklist', ['/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true });
    const pids = [];
    for (const line of String(r.stdout || '').split(/\r?\n/)) {
      const m = line.match(/^"([^"]+)","(\d+)"/);
      if (m && BUILD_SERVERS.test(m[1])) pids.push(Number(m[2]));
    }
    // tasklist only. A PowerShell scan for dotnet.exe-hosted servers here cost CPU every poll and made the build
    // itself 40% slower (measured); MSBuild worker nodes are started by the build, so they inherit its priority anyway.
    return pids;
  }
  let lines;
  if (fs.existsSync('/proc/self/cmdline')) {        // Linux: /proc (slim images have no `ps`)
    lines = fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map((d) => {
      try { return `${d} ${fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').replace(/\0/g, ' ').trim()}`; } catch { return ''; }
    });
  } else {
    lines = String(spawnSync('ps', ['-axww', '-o', 'pid=,command='], { encoding: 'utf8' }).stdout || '').split('\n');
  }
  return lines.map((l) => l.trim().match(/^(\d+)\s+(.*)$/)).filter(Boolean)
    .filter((m) => BUILD_SERVER_CMD.test(m[2]) || BUILD_SERVERS.test(path.basename(m[2].split(/\s+/)[0]))).map((m) => Number(m[1]));
}

/** Pure, exported for tests: argv back to one shell command line for the platform shell. An argument with spaces or
 *  shell characters is quoted the platform's way - Windows cmd.exe: "..." with inner quotes doubled; POSIX sh: '...'
 *  with inner single quotes closed and reopened. A lone operator (&&, ||, |, ;, >, <, 2>&1) stays an operator. */
function commandLine(args, win = WIN) {
  // One argument is a whole command line someone quoted on purpose (`run -- "dotnet build && dotnet test"`): pass it on.
  if (args.length === 1) return String(args[0]);
  return args.map((a) => {
    const s = String(a);
    if (s === '') return win ? '""' : "''";
    if (/^(&&|\|\||\||;|>|>>|<|2>&1)$/.test(s)) return s;
    if (!/[\s"&|<>^;()$`'*?]/.test(s)) return s;
    return win ? `"${s.replace(/"/g, '""')}"` : `'${s.replace(/'/g, "'\\''")}'`;
  }).join(' ');
}

/** Pure, exported for tests: QA-lane browser workers for a machine with this much RAM. */
function qaWorkers(totalBytes, lowMemory) {
  if (lowMemory) return 2;
  const gb = totalBytes / 1024 ** 3;
  return gb <= 16.5 ? 2 : gb <= 24.5 ? 3 : gb <= 32.5 ? 4 : 6;
}

/* ---------- marks ---------- */
const marksFile = (changeRoot) => path.join(changeRoot, '.pdlc-resource-marks.json');
function readMarks(changeRoot) { try { return JSON.parse(fs.readFileSync(marksFile(changeRoot), 'utf8')); } catch { return { phases: {} }; } }

function changeRootOf(change) {
  const a = path.join(REPO, 'openspec', 'changes', change);
  if (fs.existsSync(a)) return a;
  const arch = path.join(REPO, 'openspec', 'changes', 'archive');
  const d = fs.existsSync(arch) ? fs.readdirSync(arch).find((x) => x === change || x.endsWith(`-${change}`)) : null;
  return d ? path.join(arch, d) : null;
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'workers') { console.log(qaWorkers(os.totalmem(), memoryTight())); return 0; }
  if (cmd === 'run') {
    // Everything after `--` (or after `run` if a shell dropped the `--`), re-quoted so a path with spaces stays one
    // argument when the command is handed to the platform shell.
    const i = process.argv.indexOf('--');
    const command = commandLine(i >= 0 ? process.argv.slice(i + 1) : process.argv.slice(process.argv.indexOf('run') + 1));
    if (!command) { console.error('usage: node .pdlc/resource-guard.cjs run -- <command ...>'); return 2; }
    const busy = machineCpuBusy();
    const tight = systemUnderPressure(os.freemem(), os.totalmem(), busy);
    const { cmd: c, env } = tight ? lightCommand(command, process.env, LIGHT_WORKERS) : { cmd: command, env: process.env };
    try { os.setPriority(0, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch { /* not permitted: run as is */ }
    if (tight) console.error(`[resource-guard] machine under pressure (${Math.round(os.freemem() / 1024 ** 3)} GB free, CPU ${Math.round(busy * 100)}% busy): fewer workers this run${c !== command ? ` (${c})` : ''}`);
    const child = spawn(c, { stdio: 'inherit', shell: true, env, windowsHide: true });
    // Build SERVERS are started outside the command's process tree, so they do not inherit the lower priority -
    // measured on a .NET build: the launcher ran BelowNormal while the C# compiler server (VBCSCompiler), which
    // does most of the work, stayed Normal and the machine was no more responsive. Lower them too while the run
    // lasts. By name only, and only these: Roslyn's compiler server, MSBuild worker nodes, the Gradle/Kotlin daemons.
    const lowered = new Set();
    const lowerServers = () => {
      for (const pid of buildServerPids()) {
        if (lowered.has(pid)) continue;
        try { os.setPriority(pid, os.constants.priority.PRIORITY_BELOW_NORMAL); lowered.add(pid); } catch { lowered.add(pid); }
      }
    };
    // The compiler server starts in the first seconds of a build: look often at first, then rarely, so the
    // watching itself costs next to nothing (polling every 1.5 s with a heavier scan made the build 40% slower).
    let timer = null; let n = 0;
    const schedule = () => { timer = setTimeout(() => { lowerServers(); n++; schedule(); }, n < 6 ? 1000 * 2 ** Math.min(n, 3) : 15000); };
    schedule();
    child.on('exit', (code) => { clearTimeout(timer); process.exit(code === null ? 1 : code); });
    return undefined;
  }
  const change = rest[0];
  const phase = rest[rest.indexOf('--phase') + 1];
  if (!['mark', 'sweep'].includes(cmd) || !change || !CHANGE_RE.test(change) || rest.indexOf('--phase') < 0 || !/^[a-z-]+$/.test(phase || '')) {
    console.error('usage: node .pdlc/resource-guard.cjs <mark|sweep> <change> --phase <phase> [--archive] [--dry-run]  |  run -- <command>  |  workers');
    return 2;
  }
  const changeRoot = changeRootOf(change);
  if (!changeRoot) { console.error(`[resource-guard] openspec/changes/${change} not found`); return 2; }
  const marks = readMarks(changeRoot);
  if (cmd === 'mark') {
    // The ids of every process running now (ids only - nothing else about them is stored).
    const now = listProcesses();
    marks.phases[phase] = { at: new Date().toISOString(), ...(now ? { pids: now.map((p) => p.pid) } : {}) };
    if (!marks.first) { marks.first = marks.phases[phase].at; marks.first_pids = marks.phases[phase].pids; }
    fs.writeFileSync(marksFile(changeRoot), JSON.stringify(marks, null, 2) + '\n');
    console.log(`[resource-guard] ${phase}: marked; anything this repository starts from now on is stopped at the end of the phase`);
    return 0;
  }
  const archive = rest.includes('--archive');
  const since = archive ? Date.parse(marks.first || '') : Date.parse((marks.phases[phase] || {}).at || '');
  const notes = [];
  if (!since) {
    console.log(`[resource-guard] ${phase}: no mark for this ${archive ? 'change' : 'phase'}, so nothing is known to be ours - nothing stopped`);
  } else {
    const list = listProcesses();
    if (!list) { console.log('[resource-guard] could not list processes on this system - nothing stopped'); }
    else {
      const ids = archive ? marks.first_pids : (marks.phases[phase] || {}).pids;
      const targets = selectTargets(list, { since, selfPid: process.pid, root: REPO, knownPids: Array.isArray(ids) ? new Set(ids) : null });
      const dry = rest.includes('--dry-run');
      const stopped = dry ? targets : stop(targets);
      const label = (p) => `${p.name || path.basename(p.exe || '') || 'process'} ${p.pid}`;
      console.log(`[resource-guard] ${phase}: ${dry ? 'would stop' : 'stopped'} ${stopped.length} process(es) this repository started${stopped.length ? `: ${stopped.map(label).join(', ')}` : ''}`);
    }
  }
  if (archive && !rest.includes('--dry-run')) notes.push(...releaseBuildServers());
  // The marks (every process id running at each mark) have no use after the change is archived; do not archive them.
  if (archive && !rest.includes('--dry-run')) { try { fs.rmSync(marksFile(changeRoot), { force: true }); } catch { /* keep going */ } }
  for (const n of notes) console.log(`[resource-guard] ${n}`);
  return 0;
}

if (require.main === module) { const code = main(); if (code !== undefined) process.exitCode = code; }
module.exports = { selectTargets, inRepo, lightCommand, qaWorkers, memoryTight, cpuBusy, systemUnderPressure, commandLine };

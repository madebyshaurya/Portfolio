#!/usr/bin/env node
// Runs `next dev` (or `next build`) with guard rails, so a runaway can't take
// the Mac down again. On 2026-11-24 a dev server that picked the home folder as
// its root respawned PostCSS workers until ~2,000 node processes froze the
// machine. next.config.ts pins the root now; this is the second line of defence.
//
//   npm run dev                   next dev, guarded (any extra args pass through)
//   npm run build:local           next build, guarded
//
// What it does:
// - runs Next at low priority (nice 10, and on macOS the "utility" QoS clamp,
//   so the UI and your other apps always win the CPU)
// - caps Node's heap at 4 GB
// - watches the whole process tree once a second and stops all of it past
//   40 processes, 6 GB of memory, or (dev only) 6 cores busy for a minute
// - stops it at once on the log lines that came before the crash
// - refuses to start a second dev server on this same folder
//
// Tune with GUARD_MAX_PROCS, GUARD_MAX_RSS_MB, GUARD_MAX_CPU (percent, 100 =
// one core), GUARD_MAX_CPU_SECS; GUARD_VERBOSE=1 prints the tree's size every
// 10 seconds.

import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [mode = "dev", ...rest] = process.argv.slice(2);
const isDev = mode === "dev";
const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== "" ? Number(v) : d);
const LIMIT = {
  procs: num(process.env.GUARD_MAX_PROCS, 40),
  rssMB: num(process.env.GUARD_MAX_RSS_MB, 6144),
  cpu: num(process.env.GUARD_MAX_CPU, 600),
  cpuSecs: num(process.env.GUARD_MAX_CPU_SECS, 60),
};
const verbose = process.env.GUARD_VERBOSE === "1";
// what the log said right before the 2026-11-24 freeze
const FATAL = [/inferred your workspace root/i, /can't resolve '(tailwindcss|@tailwindcss\/postcss)'/i, /heap out of memory/i];

const say = (msg) => process.stderr.write(`\x1b[2m[guard]\x1b[0m ${msg}\n`);

const next = path.join(root, "node_modules", ".bin", "next");
if (!fs.existsSync(next)) {
  say("node_modules is missing. Run `npm install` first (with no dev server running).");
  process.exit(1);
}

/** every process on the machine: pid, parent, process group, memory (KB), cpu (%), command */
function table() {
  const out = execFileSync("ps", ["-axww", "-o", "pid=,ppid=,pgid=,rss=,pcpu=,command="], { encoding: "utf8" });
  return out
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+([\d.]+)\s+(.*)$/);
      return m && { pid: +m[1], ppid: +m[2], pgid: +m[3], rss: +m[4], cpu: +m[5], cmd: m[6] };
    })
    .filter(Boolean);
}

if (isDev) {
  const mine = table().filter(
    (p) => p.pid !== process.pid && p.cmd.includes(root) && /next(\/dist\/bin\/next)? dev|guard\.mjs dev/.test(p.cmd),
  );
  if (mine.length) {
    say(`a dev server for this folder is already running (pid ${mine.map((p) => p.pid).join(", ")}). Stop it first.`);
    process.exit(1);
  }
}

// low priority for the whole tree; children inherit both
const lowPriority = process.platform === "darwin" && process.env.GUARD_QOS !== "off";
const cmd = "nice";
const args = lowPriority
  ? ["-n", "10", "taskpolicy", "-c", "utility", next, mode, ...rest]
  : ["-n", "10", next, mode, ...rest];

const env = { ...process.env, NEXT_TELEMETRY_DISABLED: "1" };
if (!/max-old-space-size/.test(env.NODE_OPTIONS ?? "")) {
  env.NODE_OPTIONS = `${env.NODE_OPTIONS ?? ""} --max-old-space-size=4096`.trim();
}

// its own process group, so the whole tree can be stopped at once
const child = spawn(cmd, args, { cwd: root, env, detached: true, stdio: ["inherit", "pipe", "pipe"] });
say(
  `next ${mode} at low priority; stops past ${LIMIT.procs} processes or ${(LIMIT.rssMB / 1024).toFixed(0)} GB` +
    (isDev ? `, or ${LIMIT.cpu / 100} cores busy for ${LIMIT.cpuSecs}s` : "") +
    ". Ctrl-C to quit.",
);

let stopping = false;
let exitCode = 0;

/** the server and everything under it, plus anything still in its process group */
function tree() {
  const all = table();
  const kids = new Map();
  for (const p of all) (kids.get(p.ppid) ?? kids.set(p.ppid, []).get(p.ppid)).push(p);
  const seen = new Map();
  const stack = all.filter((p) => p.pid === child.pid || p.pgid === child.pid);
  while (stack.length) {
    const p = stack.pop();
    if (seen.has(p.pid)) continue;
    seen.set(p.pid, p);
    stack.push(...(kids.get(p.pid) ?? []));
  }
  return [...seen.values()];
}

function stop(reason, code = 1) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  if (reason) say(`\x1b[31mstopping next ${mode}: ${reason}\x1b[0m`);
  const signal = (sig) => {
    try { process.kill(-child.pid, sig); } catch {}
    for (const p of tree()) try { process.kill(p.pid, sig); } catch {}
  };
  signal("SIGTERM");
  setTimeout(() => {
    signal("SIGKILL");
    process.exit(code);
  }, 2500).unref();
}

function watchStream(stream, out) {
  let buf = "";
  stream.on("data", (chunk) => {
    out.write(chunk);
    buf = (buf + chunk.toString()).slice(-4000);
    const hit = FATAL.find((re) => re.test(buf));
    if (hit) {
      buf = "";
      stop(`the log matched ${hit} (this came right before the Nov 24 freeze)`);
    }
  });
}
watchStream(child.stdout, process.stdout);
watchStream(child.stderr, process.stderr);

let hotSince = 0;
let ticks = 0;
let peak = { procs: 0, rssMB: 0 };
const timer = setInterval(() => {
  if (stopping) return;
  let procs;
  try {
    procs = tree();
  } catch {
    return;
  }
  const n = procs.length;
  const rssMB = procs.reduce((s, p) => s + p.rss, 0) / 1024;
  const cpu = procs.reduce((s, p) => s + p.cpu, 0);
  peak = { procs: Math.max(peak.procs, n), rssMB: Math.max(peak.rssMB, rssMB) };
  if (verbose && ++ticks % 10 === 0) say(`${n} processes, ${rssMB.toFixed(0)} MB, ${cpu.toFixed(0)}% cpu`);

  if (n > LIMIT.procs) return stop(`${n} processes (limit ${LIMIT.procs}). Something is respawning workers.`);
  if (rssMB > LIMIT.rssMB) return stop(`${(rssMB / 1024).toFixed(1)} GB of memory (limit ${(LIMIT.rssMB / 1024).toFixed(0)} GB)`);
  if (isDev) {
    if (cpu > LIMIT.cpu) {
      hotSince ||= Date.now();
      if (Date.now() - hotSince > LIMIT.cpuSecs * 1000) {
        return stop(`${(cpu / 100).toFixed(1)} cores busy for over ${LIMIT.cpuSecs}s`);
      }
    } else hotSince = 0;
  }
}, 1000);

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => stop(null, 0));

child.on("exit", (code, signal) => {
  clearInterval(timer);
  if (verbose) say(`peak: ${peak.procs} processes, ${peak.rssMB.toFixed(0)} MB`);
  // sweep anything the server left behind in its group
  try { process.kill(-child.pid, "SIGKILL"); } catch {}
  process.exit(stopping ? exitCode : (code ?? (signal ? 1 : 0)));
});

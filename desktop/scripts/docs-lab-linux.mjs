#!/usr/bin/env node
// Guide screenshots on Linux (Build 4.0): starts the built app (`npm run build` first) under Xvfb in an isolated
// NEW_MUSE_TEST=1 lab — its own data, home and save folders, the fake Muse gateway, no network to Meta — and runs
// scripts/docs-capture.js INSIDE the main process through the main-process inspector, exactly as the Windows lab
// does. One fresh lab per language, so the sample team of an English picture never shows in a Vietnamese one.
//
//   node scripts/docs-lab-linux.mjs --out <png dir> [--work <lab root>] [--locales en,vi] [--phases N,L] [--only id,id]
//
// Writes <id>.<locale>.png, capture-log.jsonl, run.log and lab.json (provenance) into --out; then
// `python3 scripts/docs-shots.py --src <png dir> --captured-log <png dir>/capture-log.jsonl …` gates and ships them.
// Needs xvfb-run. Exit code 1 when a phase logged an error or a run did not finish.
import { spawn, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const OUT = path.resolve(arg("out", ""));
if (!arg("out", "")) { console.error("--out <png dir> is required"); process.exit(2); }
const WORK = path.resolve(arg("work", path.join(os.tmpdir(), "new-muse-docs-lab")));
const LOCALES = arg("locales", "en,vi").split(",").filter(Boolean);
const PHASES = arg("phases", "N,L").split(",").filter(Boolean);
const ONLY = arg("only", "").split(",").filter(Boolean);
const PORT = Number(arg("port", "9347"));
const LIMIT_MS = Number(arg("limit-minutes", "20")) * 60_000;
const ELECTRON = path.join(ROOT, "node_modules/electron/dist/electron");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const f of [ELECTRON, path.join(ROOT, "dist/main/main.cjs"), path.join(ROOT, "dist/renderer/index.html")]) {
  if (!fs.existsSync(f)) { console.error(`missing ${path.relative(ROOT, f)} — run npm ci and npm run build first`); process.exit(2); }
}
fs.mkdirSync(OUT, { recursive: true });
const SRC = fs.readFileSync(path.join(ROOT, "scripts/docs-capture.js"), "utf8");

/** One command to the main-process inspector; resolves with the value or throws with the exception text. */
function inspector(wsUrl) {
  const ws = new WebSocket(wsUrl);
  let id = 0;
  const waiting = new Map();
  ws.addEventListener("message", (ev) => {
    const m = JSON.parse(String(ev.data));
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.error) w.reject(new Error(m.error.message));
    else if (m.result?.exceptionDetails) w.reject(new Error(m.result.exceptionDetails.exception?.description || m.result.exceptionDetails.text));
    else w.resolve(m.result?.result?.value);
  });
  const opened = new Promise((res, rej) => { ws.addEventListener("open", res, { once: true }); ws.addEventListener("error", () => rej(new Error("inspector socket failed")), { once: true }); });
  const evaluate = async (expression) => {
    await opened;
    return new Promise((resolve, reject) => {
      const n = ++id;
      waiting.set(n, { resolve, reject });
      ws.send(JSON.stringify({ id: n, method: "Runtime.evaluate", params: { expression, awaitPromise: true, returnByValue: true } }));
    });
  };
  return { evaluate, close: () => ws.close() };
}

async function wsUrl() {
  const end = Date.now() + 90_000;
  while (Date.now() < end) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
      if (list[0]?.webSocketDebuggerUrl) return list[0].webSocketDebuggerUrl;
    } catch { /* not listening yet */ }
    await sleep(500);
  }
  throw new Error("the main-process inspector did not come up");
}

function alive(pgid) {
  try { process.kill(-pgid, 0); return true; } catch { return false; }
}

async function runLocale(loc) {
  const lab = path.join(WORK, loc);
  fs.rmSync(lab, { recursive: true, force: true });
  for (const d of ["data", "home", "save"]) fs.mkdirSync(path.join(lab, d), { recursive: true });
  const env = { ...process.env, NEW_MUSE_TEST: "1", NEW_MUSE_DATA: path.join(lab, "data"), NEW_MUSE_TEST_SAVE_DIR: path.join(lab, "save"), NEW_MUSE_TEST_PICK_DIR: path.join(lab, "save"), NEW_MUSE_TEST_HOME: path.join(lab, "home"), ELECTRON_DISABLE_SECURITY_WARNINGS: "1" };
  delete env.NODE_OPTIONS;
  if (env.NIX_LD_LIBRARY_PATH) env.LD_LIBRARY_PATH = `${env.NIX_LD_LIBRARY_PATH}:${env.LD_LIBRARY_PATH ?? ""}`;
  const log = fs.openSync(path.join(lab, "app.log"), "a");
  const app = spawn("xvfb-run", ["-a", "-s", "-screen 0 1440x900x24", ELECTRON, "--no-sandbox", `--inspect=127.0.0.1:${PORT}`, "."], { cwd: ROOT, env, stdio: ["ignore", log, log], detached: true });
  const cfg = { shotsDir: OUT, lab, phases: PHASES.map((p) => `${p}:${loc}`), ...(ONLY.length ? { only: ONLY } : {}) };
  let info = null;
  let outcome = { state: "not started" };
  try {
    const ins = inspector(await wsUrl());
    const ready = `(async () => { const { BrowserWindow } = process.mainModule.require('electron');
      const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().startsWith('app://bundle/index.html') && !x.webContents.isLoading());
      return w ? await w.webContents.executeJavaScript('!!(window.muse && document.querySelector("#root")?.children.length)', true) : false; })()`;
    const end = Date.now() + 90_000;
    while (!(await ins.evaluate(ready).catch(() => false))) {
      if (Date.now() > end) throw new Error("the app window did not load");
      await sleep(500);
    }
    info = JSON.parse(await ins.evaluate(`JSON.stringify({ app: process.mainModule.require('electron').app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform, arch: process.arch })`));
    await ins.evaluate(`(() => { const m = { exports: {} }; new Function('require', 'module', 'exports', ${JSON.stringify(SRC)})(process.mainModule.require, m, m.exports);
      globalThis.__docs = { state: 'running' };
      m.exports.run(${JSON.stringify(cfg)}).then((n) => { globalThis.__docs = { state: 'done', shots: n }; }, (e) => { globalThis.__docs = { state: 'error', error: String((e && e.stack) || e) }; });
      return 'started'; })()`);
    const limit = Date.now() + LIMIT_MS;
    for (;;) {
      outcome = JSON.parse(await ins.evaluate(`JSON.stringify(globalThis.__docs)`));
      if (outcome.state !== "running") break;
      if (Date.now() > limit) { outcome = { state: "error", error: `no result after ${LIMIT_MS / 60000} minutes` }; break; }
      await sleep(2000);
    }
    await ins.evaluate(`(() => { setTimeout(() => process.mainModule.require('electron').app.exit(0), 300); return 1; })()`).catch(() => {});
    ins.close();
  } catch (e) {
    outcome = { state: "error", error: String((e && e.stack) || e) };
  }
  // The app first (it closes its store), then whatever is left of its screen.
  for (const sig of ["SIGTERM", "SIGKILL"]) {
    const end = Date.now() + 10_000;
    while (alive(app.pid) && Date.now() < end) await sleep(250);
    if (!alive(app.pid)) break;
    try { process.kill(-app.pid, sig); } catch { /* gone */ }
  }
  fs.closeSync(log);
  return { locale: loc, phases: cfg.phases, info, outcome };
}

const startedAt = new Date().toISOString();
const before = fs.existsSync(path.join(OUT, "run.log")) ? fs.readFileSync(path.join(OUT, "run.log"), "utf8").length : 0;
const runs = [];
for (const loc of LOCALES) {
  console.log(`[${loc}] phases ${PHASES.join(",")} …`);
  const r = await runLocale(loc);
  runs.push(r);
  console.log(`[${loc}] ${r.outcome.state}${r.outcome.error ? " — " + r.outcome.error : ` (${r.outcome.shots} shots)`}`);
}
const runLog = fs.existsSync(path.join(OUT, "run.log")) ? fs.readFileSync(path.join(OUT, "run.log"), "utf8").slice(before) : "";
const errors = runLog.split("\n").filter((l) => / ERROR in /.test(l));
let revision = "unknown";
try { revision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: ROOT, encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
let osName = `${os.type()} ${os.release()}`;
try { osName = /PRETTY_NAME="?([^"\n]+)/.exec(fs.readFileSync("/etc/os-release", "utf8"))?.[1] ?? osName; } catch { /* keep uname */ }
const lab = {
  lab: "linux-xvfb", profile: "synthetic", startedAt, finishedAt: new Date().toISOString(), revision, os: osName, kernel: os.release(), display: "Xvfb 1440x900x24",
  capture: "desktop/scripts/docs-capture.js through the main-process inspector; 1440x900 CSS px at 2x",
  gateway: "fake Muse gateway of test mode (NEW_MUSE_TEST=1); no Muse account, no network to Meta",
  runs: runs.map((r) => ({ locale: r.locale, phases: r.phases, ...r.info, result: r.outcome.state, shots: r.outcome.shots ?? 0, error: r.outcome.error ?? null })), errors,
};
fs.writeFileSync(path.join(OUT, "lab.json"), JSON.stringify(lab, null, 1) + "\n");
for (const l of errors) console.log(l);
const failed = errors.length > 0 || runs.some((r) => r.outcome.state !== "done");
console.log(failed ? "FAILED — see run.log and lab.json in " + OUT : "done — " + OUT);
process.exit(failed ? 1 : 0);

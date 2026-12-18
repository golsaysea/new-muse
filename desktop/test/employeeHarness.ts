import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach } from "vitest";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import type { FakeMuseFs } from "../src/main/adapter/fakeMuseFs";
import type { HttpChannel } from "../src/main/adapter/muse/httpChannel";
import { CommandError } from "../src/main/commandError";
import { openDatabase } from "../src/main/db";
import { BlobStore } from "../src/main/employee/blobs";
import { MuseFiles } from "../src/main/employee/museFiles";
import { EmployeeService, type EmployeeHost, type EmployeeServiceOptions } from "../src/main/employee/service";
import { EmployeeStore } from "../src/main/employee/store";
import { TaskService } from "../src/main/employee/tasks";
import type { JobRow } from "../src/main/repo";
import type { Asset, JobState } from "../src/shared/types";
import { Repo } from "../src/main/repo";
import { HOME_FILES } from "../src/shared/employee";
import type { Account } from "../src/shared/types";
import { sqlite } from "./helpers";

// Build 4.0 — what the employee service tests share: a real store and blob folder in a temp directory, the fake Muse
// file service per account, a clock the test moves, and a host that records what the service asks of the app.

export const T0 = Date.UTC(2026, 11, 4, 9, 0, 0);
export const MIN = 60_000;

export interface EmployeeHarness {
  dir: string;
  repo: Repo;
  store: EmployeeStore;
  blobs: BlobStore;
  svc: EmployeeService;
  accounts: Account[];
  now: number;
  channels: Map<string, HttpChannel>;
  /** Accounts the service holds right now (AC-SWP-07). */
  held: Set<string>;
  /** Every hold that was taken, in order. */
  holds: string[];
  /** Accounts that refuse a hold (they are running something). */
  holdRefused: Set<string>;
  events: { type: string; payload: any }[];
  notices: { title: string; body: string; route: string }[];
  /** Wraps an account's channel when it is first used (a channel that lies, a hook between two calls…). */
  wrap: ((id: string, ch: FakeHttpChannel) => HttpChannel) | null;
  /** Called when the service takes a hold (to look at the state in the middle of a change of account). */
  onHold: ((id: string) => void) | null;
  /** A second service on the same store (as after a restart). */
  restart(opts?: EmployeeServiceOptions): EmployeeService;
  /** The task service on the same store, over the fake jobs below. */
  tasks: TaskService;
  /** “Hỏi đáp” jobs the task service asked for, by id (the test plays the coordinator and Muse). */
  jobs: Map<string, JobRow>;
  /** Every job asked for, in order. */
  created: { id: string; prompt: string; accountId: string; conversationId: string | null }[];
  /** Every stop of a job, in order. */
  stops: { id: string; stopRemote: boolean }[];
  /** Files of a job's answer. */
  jobAssets: Map<string, Asset[]>;
  /** The next createChatJob throws this (once). */
  createFails: CommandError | null;
}

/** The harness of the running test; filled before each test. */
export const h = {} as EmployeeHarness;

export const account = (id: string, alias: string, extra: Partial<Account> = {}): Account =>
  ({ id, alias, avatar: 0, state: "ready", stateUntil: null, stateNote: null, proxyId: "p1", capabilities: {}, todayCount: 0, todayDate: "", quota: null, lastActiveAt: null, failTimes: [], currentJobId: null, currentSite: null, mediaWhenStaffed: false, execMode: "auto", maxConcurrent: 10, uiMaxConcurrent: 2, createdAt: T0, ...extra }) as unknown as Account;
export const acc = (id: string): Account => h.accounts.find((a) => a.id === id)!;
export const fsOf = (id: string): FakeMuseFs => FakeHttpChannel.fsOf(id);

function channel(id: string): HttpChannel {
  let ch = h.channels.get(id);
  if (!ch) {
    const fake = new FakeHttpChannel(id, {});
    h.channels.set(id, (ch = h.wrap ? h.wrap(id, fake) : fake));
  }
  return ch;
}

function host(): EmployeeHost {
  return {
    now: () => h.now,
    accounts: () => h.accounts,
    account: (id) => h.accounts.find((a) => a.id === id) ?? null,
    files: (id, o) => new MuseFiles(channel(id), { retryDelaysMs: [0, 0], wake: o?.wake }),
    channelOpen: (id) => h.channels.get(id)?.isOpen() ?? false,
    hold: (id) => {
      if (h.held.has(id) || h.holdRefused.has(id)) return null;
      h.held.add(id);
      h.holds.push(id);
      h.onHold?.(id);
      return { release: () => void h.held.delete(id), signal: new AbortController().signal };
    },
    emit: (type, payload) => void h.events.push({ type, payload }),
    notify: (n) => void h.notices.push(n),
    log: () => undefined,
  };
}

let jobNo = 0;
function taskHost(): ConstructorParameters<typeof TaskService>[2] {
  return {
    now: () => h.now,
    account: (id) => h.accounts.find((a) => a.id === id) ?? null,
    job: (id) => h.jobs.get(id) ?? null,
    assets: (id) => h.jobAssets.get(id) ?? [],
    createChatJob: (i) => {
      if (h.createFails) {
        const e = h.createFails;
        h.createFails = null;
        throw e;
      }
      const id = `job-${++jobNo}`;
      h.jobs.set(id, { id, kind: "chat", state: "queued", prompt: i.prompt, accountPref: i.accountId, accountId: null, conversationId: i.conversationId, submitIntentAt: null, acceptedAt: null, errorClass: null, errorMessage: null, resultText: null, resultTextTruncated: false, clientRequestId: i.clientRequestId } as unknown as JobRow);
      h.created.push({ id, prompt: i.prompt, accountId: i.accountId, conversationId: i.conversationId });
      return id;
    },
    cancelJob: (id, o) => {
      const j = h.jobs.get(id);
      if (!j) throw new CommandError("Không còn lượt này", "not_found");
      if (j.state === "submitting" || j.state === "downloading") throw new CommandError("Không huỷ được lượt ở trạng thái này", "state");
      h.stops.push({ id, stopRemote: o.stopRemote });
      h.jobs.set(id, { ...j, state: "cancelled" });
      h.tasks.onJob(h.jobs.get(id)!);
    },
    emit: (type, payload) => void h.events.push({ type, payload }),
    log: () => undefined,
  };
}

/** Plays the coordinator: a job of the task service changes, the service hears of it and has looked at its queues. */
export async function jobSet(id: string, state: JobState, patch: Partial<JobRow> = {}): Promise<JobRow> {
  const j = { ...h.jobs.get(id)!, state, ...patch } as JobRow;
  h.jobs.set(id, j);
  h.tasks.onJob(j);
  await flush();
  return j;
}
/** The whole happy path of one job: taken by the account, sent, answered. */
export async function jobAnswer(id: string, text: string, o: { conversationId?: string; files?: number } = {}): Promise<void> {
  const accountId = h.jobs.get(id)!.accountPref;
  await jobSet(id, "preparing", { accountId });
  await jobSet(id, "submitting", { submitIntentAt: h.now });
  await jobSet(id, "submitted", { acceptedAt: h.now });
  await jobSet(id, "generating");
  if (o.files) h.jobAssets.set(id, Array.from({ length: o.files }, (_, i) => ({ id: `${id}-f${i}`, jobId: id, kind: "file", mime: "text/markdown", bytes: 10 + i, filename: `tep-${i + 1}.md`, path: `/x/${id}-${i}.md`, trashedAt: null }) as unknown as Asset));
  await jobSet(id, "completed", { resultText: text, conversationId: o.conversationId ?? h.jobs.get(id)!.conversationId ?? `mc_${id}`, completedAt: h.now });
}
/** Lets the service's deferred look at its queues run. */
export async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++) await Promise.resolve();
}

export function useEmployeeHarness(opts: EmployeeServiceOptions = {}): void {
  const services: EmployeeService[] = [];
  beforeEach(() => {
    h.dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-svc-"));
    const { db } = openDatabase(sqlite, path.join(h.dir, "data", "muse.sqlite"), path.join(h.dir, "backups"));
    h.repo = new Repo(db);
    h.store = new EmployeeStore(h.repo);
    h.blobs = new BlobStore(path.join(h.dir, "employees"));
    FakeHttpChannel.museFs.clear();
    h.channels = new Map();
    h.held = new Set();
    h.holds = [];
    h.holdRefused = new Set();
    h.events = [];
    h.notices = [];
    h.wrap = null;
    h.onHold = null;
    h.now = T0;
    h.accounts = [account("acc-a", "Thử A"), account("acc-b", "Thử B"), account("acc-c", "Thử C")];
    h.jobs = new Map();
    h.created = [];
    h.stops = [];
    h.jobAssets = new Map();
    h.createFails = null;
    h.restart = (o = opts) => {
      h.tasks?.stop();
      const s = new EmployeeService(h.store, h.blobs, host(), o);
      services.push(s);
      h.tasks = new TaskService(h.store, s, taskHost());
      return (h.svc = s);
    };
    h.restart();
  });
  afterEach(async () => {
    h.tasks.stop();
    for (const s of services.splice(0)) {
      s.stop();
      await s.idle().catch(() => undefined);
    }
    h.repo.db.close();
    fs.rmSync(h.dir, { recursive: true, force: true });
  });
}

export const utf8 = (s: string) => new Uint8Array(Buffer.from(s, "utf8"));
export const ALL_BYTES = new Uint8Array(256).map((_, i) => i);

/** AC-PRF-01's account: 8 home files, 5 memory files, 2 custom skills — with every awkward kind of content. */
export function seedProfile(id: string, tag = "A"): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  for (const f of HOME_FILES) files.set(f, utf8(`# ${f} của ${tag}\nTôi là Biên kịch — viết kịch bản ngắn. 🎬\n`));
  files.set("MEMORY.md", new Uint8Array(0)); // an empty file
  files.set("memory/2026-12-01.md", utf8(`ghi nhớ ${tag} 1\r\ndòng hai\r\n`)); // CRLF
  files.set("memory/2026-12-02.md", utf8("✍️🎬 chỉ có emoji và chữ Việt: ờ ở ỡ ợ"));
  files.set("memory/2026-12-03.md", utf8(`ghi nhớ ${tag} 3`));
  files.set("memory/2026-12-04.md", utf8(`ghi nhớ ${tag} 4`));
  files.set("memory/bank/tất cả byte.bin", ALL_BYTES);
  files.set("workspace/custom-skills/viet-kich-ban/SKILL.md", utf8("---\nname: Viết kịch bản\ndescription: Dàn ý ba hồi\n---\n# Nội dung"));
  files.set("workspace/custom-skills/tom-tat/SKILL.md", utf8("# Tóm tắt"));
  const f = fsOf(id);
  for (const [p, b] of files) f.seed(p, b);
  return files;
}

export const fails = async (p: Promise<unknown> | (() => unknown)): Promise<CommandError> => {
  try {
    await (typeof p === "function" ? p() : p);
  } catch (e) {
    if (e instanceof CommandError) return e;
    throw e;
  }
  throw new Error("expected a CommandError");
};
/** Calls that changed something on the account. */
export const changes = (id: string) => fsOf(id).calls.filter((c) => c.route === "write" || c.route === "delete").map((c) => `${c.route} ${c.path}`);
export const localHashes = (employeeId: string) => new Map(h.store.listFiles(employeeId).map((f) => [f.path, f.sha256]));
export const reasons = (employeeId: string) => h.store.listSnapshots(employeeId).map((s) => s.reason);

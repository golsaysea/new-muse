import path from "node:path";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import type { HttpChannel } from "../src/main/adapter/muse/httpChannel";
import { BlobStore } from "../src/main/employee/blobs";
import { MuseFiles } from "../src/main/employee/museFiles";
import { EmployeeService, type EmployeeServiceOptions } from "../src/main/employee/service";
import { EmployeeStore } from "../src/main/employee/store";
import { TaskService } from "../src/main/employee/tasks";
import { staffHooks, taskHost, type Staff } from "../src/main/employee/wire";
import { makeHarness, type Harness } from "./helpers";

// Build 4.0 — the employee and task services wired to the real coordinator the way main.ts wires them (fake Muse
// underneath): file calls open the account's channel through the execution manager, a change of account takes the
// coordinator's own hold, removing an account reaches the service, a task's turn is a real “Hỏi đáp” job, and the
// coordinator asks the employee service which accounts are kept out of automatic work.

export interface StaffHarness extends Harness {
  staff: EmployeeService;
  tasks: TaskService;
  staffStore: EmployeeStore;
  blobs: BlobStore;
  /** Wraps an account's channel for the file calls of the service (to look at the app in the middle of one). */
  wrapFiles: ((accountId: string, ch: FakeHttpChannel) => HttpChannel) | null;
}

export function makeStaffHarness(opts: Parameters<typeof makeHarness>[0] = {}, svcOpts: EmployeeServiceOptions = {}): StaffHarness {
  FakeHttpChannel.museFs.clear();
  let staff!: EmployeeService;
  let both: Staff | null = null;
  const h = makeHarness({ gw: () => ({ completeMs: 10, ackDelayMs: 1 }), ...opts, hooks: staffHooks(() => both) }) as StaffHarness;
  const channel = (id: string): FakeHttpChannel => {
    if (!h.channels.has(id)) h.channels.set(id, new FakeHttpChannel(id, h.gwCfg(id)));
    return h.channels.get(id)!;
  };
  h.wrapFiles = null;
  h.staffStore = new EmployeeStore(h.repo);
  h.blobs = new BlobStore(path.join(h.dir, "employees"));
  staff = h.staff = new EmployeeService(
    h.staffStore,
    h.blobs,
    {
      now: () => h.clock.t,
      accounts: () => h.coord.accounts(),
      account: (id) => h.coord.accounts().find((a) => a.id === id) ?? null,
      files: (id, o) =>
        new MuseFiles(h.wrapFiles ? h.wrapFiles(id, channel(id)) : channel(id), {
          connect: async (signal) => void (await h.coord.exec.ensureConnected(id, signal)),
          wake: o?.wake,
          retryDelaysMs: [0, 0],
        }),
      channelOpen: (id) => h.channels.get(id)?.isOpen() ?? false,
      useChannel: (id) => h.coord.exec.hold(id),
      hold: (id) => h.coord.holdForEmployee(id),
      emit: (type, payload) => {
        h.events.push({ type, payload });
        for (const l of h.listeners) l(type, payload);
      },
      notify: (n) => void h.notices.push(n),
      log: (level, scope, msg, data) => void h.logs.push(`${level} ${scope} ${msg} ${JSON.stringify(data ?? {})}`),
    },
    svcOpts,
  );
  const emit = (type: string, payload: unknown) => {
    h.events.push({ type, payload });
    for (const l of h.listeners) l(type, payload);
  };
  h.tasks = new TaskService(h.staffStore, staff, taskHost(h.coord, h.repo, { now: () => h.clock.t, emit, log: (level, scope, msg, data) => void h.logs.push(`${level} ${scope} ${msg} ${JSON.stringify(data ?? {})}`) }));
  both = { employees: staff, tasks: h.tasks };
  const close = h.close;
  h.close = () => {
    h.tasks.stop();
    staff.stop();
    close();
  };
  return h;
}

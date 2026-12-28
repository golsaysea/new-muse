import type { Coordinator, CoordinatorDeps } from "../coordinator";
import type { Repo } from "../repo";
import type { GroupService } from "./groups";
import type { EmployeeService } from "./service";
import type { TaskHost, TaskService } from "./tasks";

// Build 4.0 P5 — how employees and their tasks are joined to the coordinator. main.ts and the tests on the real
// coordinator both use these two functions, so what is tested is the wiring the app runs.

export interface Staff {
  employees: EmployeeService;
  tasks: TaskService;
  groups?: GroupService;
}

export type StaffHooks = Required<Pick<CoordinatorDeps, "accountRemoved" | "staffOf" | "jobChanged" | "accountChanged">>;

/**
 * What the coordinator is told and what it asks. `staff` is read when a hook is called: the services are made after
 * the coordinator they need.
 */
export function staffHooks(staff: () => Staff | null): StaffHooks {
  return {
    accountRemoved: (id, alias) => {
      const s = staff();
      if (!s) return;
      s.employees.accountRemoved(id, alias);
      s.tasks.onAccount();
    },
    // AC-ROT-01/02 — an account that works for an employee, and whether that employee has unfinished work.
    staffOf: (id) => staff()?.employees.staffOf(id) ?? null,
    // The coordinator reports a job in the middle of its own step. The task service may answer by stopping a job, so
    // it hears of the change only once that step has returned.
    jobChanged: (job) => {
      if (job.kind !== "chat") return;
      queueMicrotask(() => staff()?.tasks.onJob(job));
    },
    accountChanged: () => staff()?.tasks.onAccount(),
  };
}

/** The task service's view of the app: a turn is one “Hỏi đáp” job that only the employee's account may run. */
export function taskHost(coord: Coordinator, repo: Repo, base: Pick<TaskHost, "now" | "emit" | "log" | "notify" | "evaluateAutoApprove">): TaskHost {
  return {
    ...base,
    account: (id) => coord.account(id),
    job: (id) => repo.getJob(id),
    assets: (jobId) => repo.assetsForJob(jobId),
    createChatJob: (i) =>
      coord.createChatJob({
        prompt: i.prompt,
        referenceIds: i.referenceIds ? [...i.referenceIds] : [],
        accountPref: i.accountId,
        bind: true,
        conversationId: i.conversationId,
        clientRequestId: i.clientRequestId,
      }),
    cancelJob: (id, o) => void coord.cancelJob(id, o),
  };
}

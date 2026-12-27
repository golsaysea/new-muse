import type { EmployeeView } from "@shared/employee/types";
import { t } from "@shared/i18n";
import type { Account } from "@shared/types";
import { ApiError, call } from "./api";
import { clearPendingBind, getState, pushToast, setPendingBind, subscribe } from "./store";

// v1.0.13 — Global, lease-safe Muse Account -> Employee auto-bind manager.
// Lives at module scope so navigating to `/accounts/:id/takeover?login=1` or switching screens NEVER loses
// pending auto-binds, and waits for `logins[accountId]` to finish + retries transient `busy` lease releases.

const MAX_BUSY_RETRIES = 6;
const LEASE_SETTLE_MS = 650;
const RETRY_DELAY_MS = 1500;

const inFlight = new Set<string>();
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const attempts = new Map<string, number>();

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function clearTimers(accountId: string): void {
  const timer = retryTimers.get(accountId);
  if (timer) {
    clearTimeout(timer);
    retryTimers.delete(accountId);
  }
  attempts.delete(accountId);
}

function isBusyError(err: unknown): boolean {
  if (err instanceof ApiError && err.code === "busy") return true;
  const msg = errText(err).toLowerCase();
  return msg.includes("busy") || msg.includes("正忙");
}

function scheduleSwap(accountId: string, delayMs: number): void {
  if (inFlight.has(accountId) || retryTimers.has(accountId)) return;
  const timer = setTimeout(() => {
    retryTimers.delete(accountId);
    void runSwapAttempt(accountId);
  }, delayMs);
  retryTimers.set(accountId, timer);
}

async function runSwapAttempt(accountId: string): Promise<void> {
  const st = getState();
  const entry = st.pendingBinds[accountId];
  if (!entry) {
    clearTimers(accountId);
    return;
  }
  const acc = st.snap?.accounts.find((a) => a.id === accountId);
  const emp = st.snap?.employees?.find((e) => e.id === entry.employeeId);
  if (!acc || !emp) {
    clearTimers(accountId);
    clearPendingBind(accountId);
    return;
  }
  if (emp.accountId === accountId) {
    clearTimers(accountId);
    clearPendingBind(accountId);
    return;
  }
  // Never attempt swap until login progress has cleared AND account is ready (coordinator lease released).
  if (st.logins[accountId] || acc.state !== "ready") return;

  if (inFlight.has(accountId)) return;
  inFlight.add(accountId);
  try {
    await call(
      "employee.swap",
      { id: entry.employeeId, toAccountId: accountId, mode: "merge" },
      { quiet: true },
    );
    clearTimers(accountId);
    clearPendingBind(accountId);
    pushToast(
      {
        tone: "ok",
        title: t("Đã đăng nhập và tự động gắn tài khoản {alias} cho {name}", {
          alias: acc.alias || entry.alias,
          name: emp.name || entry.employeeName,
        }),
      },
      4500,
    );
  } catch (err) {
    const n = (attempts.get(accountId) ?? 0) + 1;
    if (isBusyError(err) && n < MAX_BUSY_RETRIES) {
      attempts.set(accountId, n);
      scheduleSwap(accountId, RETRY_DELAY_MS);
    } else {
      clearTimers(accountId);
      clearPendingBind(accountId);
      pushToast({ tone: "danger", title: errText(err) }, 5000);
    }
  } finally {
    inFlight.delete(accountId);
  }
}

function checkAllPendingBinds(): void {
  const st = getState();
  const entries = Object.values(st.pendingBinds);
  if (entries.length === 0) return;
  const accounts = st.snap?.accounts ?? [];
  const employees = st.snap?.employees ?? [];
  for (const entry of entries) {
    const acc = accounts.find((a) => a.id === entry.accountId);
    const emp = employees.find((e) => e.id === entry.employeeId);
    if (!acc || !emp || emp.accountId === entry.accountId) {
      clearTimers(entry.accountId);
      clearPendingBind(entry.accountId);
      continue;
    }
    if (acc.state === "ready" && !st.logins[entry.accountId]) {
      scheduleSwap(entry.accountId, LEASE_SETTLE_MS);
    }
  }
}

// Single global subscription active for the lifetime of the app window.
subscribe(() => {
  checkAllPendingBinds();
});

export function queueAccountAutoBind(entry: {
  accountId: string;
  alias: string;
  employeeId: string;
  employeeName: string;
}): void {
  clearTimers(entry.accountId);
  setPendingBind({ ...entry, createdAt: Date.now() });
  checkAllPendingBinds();
}

export function cancelAccountAutoBind(accountId: string): void {
  clearTimers(accountId);
  clearPendingBind(accountId);
}

/**
 * Unified 1-click binding entrypoint used from Mind-Map right-click menu, Node Inspector, Master Library, and Accounts.
 * - `ready` account: swaps/binds immediately (with 1 automatic busy retry).
 * - `new` / `needs_login` account: queues global auto-bind AND opens the Muse login window.
 */
export async function bindOrLoginMuseAccountForEmployee(
  emp: Pick<EmployeeView, "id" | "name">,
  acc: Pick<Account, "id" | "alias" | "state">,
): Promise<"bound" | "queued_login" | "failed"> {
  if (acc.state === "ready") {
    try {
      await call("employee.swap", { id: emp.id, toAccountId: acc.id, mode: "merge" }, { quiet: true });
      pushToast(
        {
          tone: "ok",
          title: t("Đã gắn tài khoản {alias} cho {name}", { alias: acc.alias, name: emp.name }),
        },
        3500,
      );
      return "bound";
    } catch (err) {
      if (isBusyError(err)) {
        queueAccountAutoBind({ accountId: acc.id, alias: acc.alias, employeeId: emp.id, employeeName: emp.name });
        pushToast(
          {
            tone: "info",
            title: t("Tài khoản {alias} vừa giải phóng phiên — đang tự động gắn cho {name}", {
              alias: acc.alias,
              name: emp.name,
            }),
          },
          3500,
        );
        return "queued_login";
      }
      pushToast({ tone: "danger", title: errText(err) }, 4500);
      return "failed";
    }
  }

  if (acc.state === "new" || acc.state === "needs_login") {
    try {
      queueAccountAutoBind({ accountId: acc.id, alias: acc.alias, employeeId: emp.id, employeeName: emp.name });
      await call("account.openLogin", { id: acc.id, site: "muse" }, { quiet: true });
      pushToast(
        {
          tone: "info",
          title: t("Đã mở cửa sổ đăng nhập Muse “{alias}” — đăng nhập xong sẽ tự gắn cho {name}", {
            alias: acc.alias,
            name: emp.name,
          }),
        },
        4500,
      );
      return "queued_login";
    } catch (err) {
      cancelAccountAutoBind(acc.id);
      pushToast({ tone: "danger", title: errText(err) }, 4500);
      return "failed";
    }
  }

  pushToast({ tone: "attention", title: t("Tài khoản đích chưa sẵn sàng") }, 3500);
  return "failed";
}

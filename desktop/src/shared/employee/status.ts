// Build 4.0 spec §1.2 — what an employee is doing, derived from the records (never stored a second time). Pure.

export type EmployeeStatus = "idle" | "working" | "syncing" | "swapping" | "needs_account";
export const EMPLOYEE_STATUSES: readonly EmployeeStatus[] = ["idle", "working", "syncing", "swapping", "needs_account"];
export const EMPLOYEE_STATUS_LABEL: Record<EmployeeStatus, string> = {
  idle: "Rảnh",
  working: "Đang làm",
  syncing: "Đang sao lưu",
  swapping: "Đang đổi tài khoản",
  needs_account: "Cần tài khoản",
};

export interface StatusInput {
  /** The account the employee is attached to. */
  accountId: string | null;
  /** A change of account is running. */
  swapping: boolean;
  /** A backup is running. */
  syncing: boolean;
  /** A turn of at least one of its tasks is running (several may be — AC-TSK-02). */
  working: boolean;
}

/** The one word shown for an employee: what holds it now, else that it has no account, else that it is free. */
export function employeeStatus(i: StatusInput): EmployeeStatus {
  if (i.swapping) return "swapping";
  if (i.syncing) return "syncing";
  if (i.working) return "working";
  if (!i.accountId) return "needs_account";
  return "idle";
}

/** AC-SWP-06/07 — why something that needs the employee to itself cannot start now, or null when it can. */
export function busyReason(i: Pick<StatusInput, "swapping" | "syncing" | "working">): string | null {
  if (i.swapping) return "Nhân viên đang đổi tài khoản";
  if (i.syncing) return "Nhân viên đang sao lưu";
  if (i.working) return "Nhân viên đang làm việc — chờ các việc đang chạy xong hoặc huỷ chúng trước";
  return null;
}

import { navigate, useRoute } from "../lib/router";
import { EmployeeDetail } from "./EmployeeDetail";
import { EmployeeHome } from "./EmployeeHome";
import { TaskDrawer } from "./TaskDrawer";

// Build 4.0 S1–S6 — /employees (the team), /employees/tasks (every task), /employees/:id (one employee). A task opens
// as a panel over whichever of those it was opened from, and has its own address so a reload or a notification lands
// on it.

export function Employees() {
  const r = useRoute();
  if (r.name !== "employees") return null;
  const parent = r.id
    ? `/employees/${r.id}`
    : r.tab === "tasks"
      ? "/employees/tasks"
      : r.tab === "portal"
        ? "/employees/portal"
        : r.tab === "team"
          ? "/employees/team"
          : "/employees";
  return (
    <>
      {r.id ? (
        <EmployeeDetail key={r.id} id={r.id} />
      ) : (
        <EmployeeHome tab={r.tab === "tasks" ? "tasks" : r.tab === "portal" ? "portal" : r.tab === "team" ? "team" : "groups"} />
      )}
      <TaskDrawer code={r.taskCode ?? null} onClose={() => navigate(parent)} />
    </>
  );
}

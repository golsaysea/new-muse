import { memo } from "react";
import type { Task } from "@shared/employee/types";
import { formatElapsed } from "@shared/format";
import { t } from "@shared/i18n";
import { Pill } from "../components/ui";
import { formatAgo, giverLabel, TASK_TONE, taskLabel } from "../lib/employees";
import { useNow } from "../lib/hooks";
import { cx } from "../lib/ui";

// Build 4.0 S2 “Việc gần đây” and S5 — one task in a list. Memoised, and only a running row keeps a clock (AC-UI-07).

export const TASK_ROW_H = 60;

export const TaskRow = memo(function TaskRow({ task, now, narrow, top, showEmployee = true, onOpen }: { task: Task; /** A coarse clock shared by the list (for “2 phút trước”). */ now: number; narrow: boolean; /** Set in a virtual list. */ top?: number; showEmployee?: boolean; onOpen: (code: string) => void }) {
  const running = task.state === "running";
  const tick = useNow(1000, running);
  // A task keeps the time of its first start; a later turn (a follow-up, a re-run) began when the task last changed.
  const since = task.turnCount > 1 ? task.updatedAt : (task.startedAt ?? task.updatedAt);
  const when = running ? formatElapsed(tick - since) : formatAgo(task.updatedAt, now);
  const giver = giverLabel(task);
  const label = taskLabel(task.state);
  const sub = [showEmployee ? task.employeeName : null, narrow ? giver : null, narrow ? when : null].filter(Boolean).join(" · ");
  return (
    <div role="listitem" className="px-1" style={top === undefined ? { height: TASK_ROW_H } : { position: "absolute", top, left: 0, right: 0, height: TASK_ROW_H }}>
      <button
        type="button"
        onClick={() => onOpen(task.code)}
        aria-label={t("{code} · {title} · {label}", { code: task.code, title: task.title, label })}
        className={cx(
          "grid h-14 w-full items-center gap-3 rounded-[12px] px-3 text-left text-sm transition-colors hover:bg-ink/4 focus-visible:bg-ink/4 focus-visible:ring-2 focus-visible:ring-accent",
          narrow ? "grid-cols-[72px_minmax(0,1fr)_auto]" : "grid-cols-[72px_minmax(0,1fr)_150px_150px_88px]",
        )}
      >
        <span className="font-mono text-ink-2">{task.code}</span>
        <span className="min-w-0">
          <span className="block truncate font-medium text-ink">{task.title}</span>
          {sub && <span className="block truncate text-xs text-ink-2">{sub}</span>}
        </span>
        <span>
          <Pill tone={TASK_TONE[task.state]}>{label}</Pill>
        </span>
        {!narrow && <span className="truncate text-ink-2">{giver}</span>}
        {!narrow && <span className={cx("text-right text-xs text-ink-2", running && "tabular-nums")}>{when}</span>}
      </button>
    </div>
  );
});

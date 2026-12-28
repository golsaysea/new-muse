export const DEFAULT_TOOL_IDLE_MINUTES = 10;
export const MIN_TOOL_IDLE_MINUTES = 2;
export const MAX_TOOL_IDLE_MINUTES = 120;

export interface AccountWindowStats {
  museOpen: number;
  toolOpen: number;
  totalOpen: number;
  idleMinutes: number;
  hibernatedCount: number;
}

export function clampIdleHibernateMinutes(raw: unknown): number {
  const n = Math.round(Number(raw));
  if (!Number.isFinite(n)) return DEFAULT_TOOL_IDLE_MINUTES;
  if (n <= 0) return 0; // 0 disables auto-hibernation (manual button still works)
  return Math.max(MIN_TOOL_IDLE_MINUTES, Math.min(MAX_TOOL_IDLE_MINUTES, n));
}

export interface ToolWindowActivity {
  visible: boolean;
  focused: boolean;
  lastUse: number;
}

/**
 * Determines whether an external/tool persistent browser window can be safely hibernated
 * to reclaim RAM while preserving all cookies and login state in its `persist:tool-*` partition.
 */
export function shouldHibernateToolWindow(
  activity: ToolWindowActivity,
  now: number,
  idleMinutes: number,
  forceManual = false,
): boolean {
  if (activity.focused) return false;
  if (forceManual) return !activity.visible || !activity.focused;
  if (idleMinutes <= 0) return false;
  if (activity.visible) return false;
  return now - activity.lastUse >= idleMinutes * 60_000;
}

// Build 6.12 (v1.0.17) — Pure 2-hub navigation structure & multi-platform workbench unification helpers.
// Zero React/Electron/Node imports so renderer and Vitest share the exact same mapping and filtering rules.

import type { ExternalJob, ExternalJobFile, ExternalPlatform } from "./externalAccounts";

export type HubId = "workspace" | "workbench" | "tools" | "settings" | "guide";

export interface HubNavItem {
  id: HubId;
  route: string;
  label: string;
  shortcut: string;
}

export interface SubTabItem {
  id: string;
  route: string;
  label: string;
  shortcut: string;
}

/**
 * Top-level sidebar hubs (4 clean items):
 * 1. Automation Workbench (Create & Ask + Queue + Batch + Library)
 * 2. Mind-Map Studio (Mind Map + Account Config)
 * 3. Settings
 * 4. Guide
 */
export const SIDEBAR_HUBS: readonly HubNavItem[] = [
  { id: "workbench", route: "/studio", label: "Bàn làm việc tự động", shortcut: "1" },
  { id: "workspace", route: "/employees", label: "Không gian đội ngũ", shortcut: "8" },
  { id: "tools", route: "/tools", label: "Trợ lý đời sống", shortcut: "9" },
  { id: "settings", route: "/settings/general", label: "Cài đặt", shortcut: "6" },
  { id: "guide", route: "/guide", label: "Hướng dẫn", shortcut: "7" },
];

export const WORKSPACE_TABS: readonly SubTabItem[] = [
  { id: "mindmap", route: "/employees", label: "Sơ đồ tư duy", shortcut: "8" },
  { id: "accounts", route: "/accounts", label: "Cấu hình tài khoản", shortcut: "5" },
];

export const WORKBENCH_TABS: readonly SubTabItem[] = [
  { id: "studio", route: "/studio", label: "Tạo & Hỏi đáp", shortcut: "1" },
  { id: "queue", route: "/queue", label: "Hàng chờ", shortcut: "2" },
  { id: "batch", route: "/batch", label: "Hàng loạt", shortcut: "3" },
  { id: "library", route: "/library", label: "Thư viện", shortcut: "4" },
];

function firstSegment(path: string): string {
  const clean = path.split("?")[0] ?? "";
  return clean.split("/").filter(Boolean)[0] ?? "";
}

/** Maps any internal app route to its top-level sidebar hub (100% compatible with all existing URLs). */
export function hubForPath(path: string): HubId {
  const seg = firstSegment(path);
  if (seg === "employees" || seg === "accounts") return "workspace";
  if (seg === "tools") return "tools";
  if (seg === "settings") return "settings";
  if (seg === "guide") return "guide";
  return "workbench";
}

/** Maps any internal route to its active secondary top-bar tab id, or null for Settings/Guide. */
export function activeSubTabForPath(path: string): string | null {
  const seg = firstSegment(path);
  if (seg === "employees") return "mindmap";
  if (seg === "accounts") return "accounts";
  if (seg === "queue") return "queue";
  if (seg === "batch") return "batch";
  if (seg === "library") return "library";
  if (seg === "studio" || seg === "") return "studio";
  return null;
}

export function subTabsForHub(hub: HubId): readonly SubTabItem[] {
  if (hub === "workspace") return WORKSPACE_TABS;
  if (hub === "workbench") return WORKBENCH_TABS;
  return [];
}

/** Number of in-flight multi-platform external jobs (queued, API running, or waiting on browser). */
export function countActiveExternalJobs(jobs: readonly ExternalJob[]): number {
  let n = 0;
  for (const j of jobs) {
    if (j.state === "queued" || j.state === "running" || j.state === "waiting_browser") n++;
  }
  return n;
}

/** Checks whether an ExternalJob matches one of Queue.tsx's filter pills + search text. */
export function matchesExternalQueueFilter(job: ExternalJob, filterKey: string, search: string): boolean {
  const q = search.trim().toLowerCase();
  if (q) {
    const hay = `${job.prompt} ${job.outputText} ${job.accountAlias} ${job.batchName ?? ""}`.toLowerCase();
    if (!hay.includes(q)) return false;
  }
  switch (filterKey) {
    case "all":
      return true;
    case "chat":
      return job.kind === "chat";
    case "running":
      return job.state === "running" || job.state === "waiting_browser";
    case "waiting":
      return job.state === "queued";
    case "review":
      return job.state === "waiting_browser";
    case "failed":
      return job.state === "failed";
    case "completed":
      return job.state === "completed";
    case "cancelled":
      return job.state === "cancelled";
    default:
      return true;
  }
}

export interface ExternalMediaGalleryItem {
  id: string;
  jobId: string;
  platform: ExternalPlatform;
  accountAlias: string;
  prompt: string;
  createdAt: number;
  file: ExternalJobFile;
}

/** Flattens completed image/video outputs from multi-platform external jobs for unified Library browsing. */
export function collectExternalMediaItems(
  jobs: readonly ExternalJob[],
  opts: { kind: "all" | "image" | "video" | "chat"; search?: string; accountAlias?: string },
): ExternalMediaGalleryItem[] {
  if (opts.kind === "chat") return [];
  const q = (opts.search ?? "").trim().toLowerCase();
  const acc = (opts.accountAlias ?? "").trim();
  const out: ExternalMediaGalleryItem[] = [];
  for (const j of jobs) {
    if (acc && j.accountAlias !== acc) continue;
    if (q) {
      const hay = `${j.prompt} ${j.accountAlias} ${j.batchName ?? ""}`.toLowerCase();
      if (!hay.includes(q)) continue;
    }
    for (let i = 0; i < j.files.length; i++) {
      const f = j.files[i]!;
      if (f.kind !== "image" && f.kind !== "video") continue;
      if (opts.kind !== "all" && f.kind !== opts.kind) continue;
      out.push({
        id: `${j.id}:${i}:${f.path}`,
        jobId: j.id,
        platform: j.platform,
        accountAlias: j.accountAlias || j.platform,
        prompt: j.prompt,
        createdAt: j.completedAt ?? j.createdAt,
        file: f,
      });
    }
  }
  return out.sort((a, b) => b.createdAt - a.createdAt);
}

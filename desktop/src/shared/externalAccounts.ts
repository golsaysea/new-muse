import type { WorkflowToolProvider } from "./workflow/types";

// Build 6.8 (v1.0.12) — Multi-Platform External Account Pool & Dual-Mode Job Runner (ChatGPT, Flow/Google, Arena AI, Hedra, Social/Web).
// Pure TypeScript: zero Node/Electron/DOM imports so main, renderer, and tests share one source of truth.

export type ExternalPlatform = "chatgpt" | "google_flow" | "arena_ai" | "hedra" | "canva" | "social";
export type ExternalTransport = "browser" | "api" | "cdp";
export type ExternalAccountState = "new" | "ready" | "paused";
export type ExternalJobKind = "image" | "video" | "chat";
export type ExternalJobState = "queued" | "running" | "waiting_browser" | "completed" | "failed" | "cancelled";
export type ExternalAspectRatio = "9:16" | "16:9" | "1:1" | "4:5";

export const EXTERNAL_PLATFORMS: readonly ExternalPlatform[] = [
  "chatgpt",
  "google_flow",
  "arena_ai",
  "hedra",
  "canva",
  "social",
];

export const VALID_EXTERNAL_PLATFORMS: ReadonlySet<ExternalPlatform> = new Set(EXTERNAL_PLATFORMS);
export const VALID_EXTERNAL_TRANSPORTS: ReadonlySet<ExternalTransport> = new Set(["browser", "api", "cdp"]);
export const VALID_EXTERNAL_STATES: ReadonlySet<ExternalAccountState> = new Set(["new", "ready", "paused"]);

export interface ExternalPlatformMeta {
  id: ExternalPlatform;
  label: string;
  shortLabel: string;
  defaultWebUrl: string;
  defaultApiBaseUrl: string;
  defaultModel: string;
  defaultTransport: ExternalTransport;
  supportsApi: boolean;
  defaultJobKind: ExternalJobKind;
}

export const EXTERNAL_PLATFORM_META: Record<ExternalPlatform, ExternalPlatformMeta> = {
  chatgpt: {
    id: "chatgpt",
    label: "Tài khoản ChatGPT",
    shortLabel: "ChatGPT",
    defaultWebUrl: "https://chatgpt.com",
    defaultApiBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-image-1",
    defaultTransport: "browser",
    supportsApi: true,
    defaultJobKind: "image",
  },
  google_flow: {
    id: "google_flow",
    label: "Tài khoản Flow / Google",
    shortLabel: "Flow / Google",
    defaultWebUrl: "https://labs.google/fx/tools/flow",
    defaultApiBaseUrl: "",
    defaultModel: "veo-3",
    defaultTransport: "browser",
    supportsApi: true,
    defaultJobKind: "video",
  },
  arena_ai: {
    id: "arena_ai",
    label: "Tài khoản Arena AI",
    shortLabel: "Arena AI",
    defaultWebUrl: "https://arena.ai",
    defaultApiBaseUrl: "https://api.arena.ai/v1",
    defaultModel: "gpt-image-1",
    defaultTransport: "browser",
    supportsApi: true,
    defaultJobKind: "image",
  },
  hedra: {
    id: "hedra",
    label: "Tài khoản Hedra",
    shortLabel: "Hedra",
    defaultWebUrl: "https://www.hedra.com/app",
    defaultApiBaseUrl: "",
    defaultModel: "hedra-character",
    defaultTransport: "browser",
    supportsApi: false,
    defaultJobKind: "video",
  },
  canva: {
    id: "canva",
    label: "Tài khoản Canva",
    shortLabel: "Canva",
    defaultWebUrl: "https://www.canva.com",
    defaultApiBaseUrl: "",
    defaultModel: "canva-studio",
    defaultTransport: "browser",
    supportsApi: false,
    defaultJobKind: "video",
  },
  social: {
    id: "social",
    label: "Mạng xã hội / Web khác",
    shortLabel: "Web / MXH",
    defaultWebUrl: "https://business.facebook.com/latest/composer",
    defaultApiBaseUrl: "",
    defaultModel: "browser-session",
    defaultTransport: "browser",
    supportsApi: false,
    defaultJobKind: "chat",
  },
};

export interface ExternalAccount {
  id: string;
  platform: ExternalPlatform;
  alias: string;
  avatar: number;
  transport: ExternalTransport;
  webUrl: string;
  apiBaseUrl: string;
  model: string;
  proxyId: string | null;
  cdpPort: number;
  /** Shared persistent Electron partition slot (`persist:tool-<sessionSlot>`) reused across Accounts, Mind Map, Studio & Batch. */
  sessionSlot: string;
  watchDir: string;
  note: string;
  state: ExternalAccountState;
  todayCount: number;
  lastUsedAt: number | null;
  /** Read-only indicator populated from OS Vault; raw API keys never leave main process. */
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export interface ExternalJobFile {
  path: string;
  name: string;
  kind: "image" | "video" | "audio" | "file";
  previewUrl: string | null;
}

export interface ExternalJob {
  id: string;
  batchName: string | null;
  platform: ExternalPlatform;
  accountPref: string;
  accountId: string | null;
  accountAlias: string | null;
  kind: ExternalJobKind;
  prompt: string;
  aspectRatio: ExternalAspectRatio;
  state: ExternalJobState;
  outputText: string;
  files: ExternalJobFile[];
  error: string | null;
  createdAt: number;
  updatedAt: number;
  completedAt: number | null;
  rev: number;
}

/** Encodes a platform pool or specific external account into Composer/Batch `accountPref`. */
export function formatExternalAccountPref(platform: ExternalPlatform, accountId?: string | null): string {
  return `ext:${platform}:${accountId && accountId.trim() ? accountId.trim() : "auto"}`;
}

/** Decodes Composer/Batch `accountPref`; returns null for standard Muse preferences (`"auto"` or Muse account ids). */
export function parseExternalAccountPref(pref: string): { platform: ExternalPlatform; accountId: string | null } | null {
  if (!pref || !pref.startsWith("ext:")) return null;
  const parts = pref.split(":");
  const platform = parts[1] as ExternalPlatform;
  if (!VALID_EXTERNAL_PLATFORMS.has(platform)) return null;
  const target = parts.slice(2).join(":").trim();
  return { platform, accountId: target && target !== "auto" ? target : null };
}

/** Maps an ExternalAccount platform + transport to the corresponding Mind-Map WorkflowToolProvider. */
export function platformToToolProvider(platform: ExternalPlatform, transport: ExternalTransport): WorkflowToolProvider {
  if (platform === "chatgpt") return transport === "api" ? "openai_compat" : "chatgpt_web";
  if (platform === "google_flow") return transport === "api" ? "colab_bridge" : "google_flow";
  if (platform === "arena_ai") return "arena_ai";
  if (platform === "hedra") return "hedra";
  if (platform === "canva") return "canva";
  return "web_browser";
}

/** Picks the best account from a platform pool: explicit id -> ready API with secret -> least-recently-used ready -> any non-paused. */
export function pickPoolAccount(
  accounts: readonly ExternalAccount[],
  platform: ExternalPlatform,
  accountPref: string,
): ExternalAccount | null {
  const same = accounts.filter((a) => a.platform === platform);
  if (same.length === 0) return null;
  if (accountPref && accountPref !== "auto") {
    const exact = same.find((a) => a.id === accountPref);
    if (exact && exact.state !== "paused") return exact;
  }
  const active = same.filter((a) => a.state !== "paused");
  if (active.length === 0) return null;
  const readyApi = active
    .filter((a) => a.state === "ready" && a.transport === "api" && (a.hasSecret || a.platform === "google_flow"))
    .sort((a, b) => (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0) || a.todayCount - b.todayCount);
  if (readyApi.length > 0) return readyApi[0]!;
  const ready = active
    .filter((a) => a.state === "ready")
    .sort((a, b) => (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0) || a.todayCount - b.todayCount);
  if (ready.length > 0) return ready[0]!;
  return active.sort((a, b) => (a.lastUsedAt ?? 0) - (b.lastUsedAt ?? 0))[0]!;
}

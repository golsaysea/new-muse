// Build 6.13 (v1.0.18) — Firefox Multi-Account Manager local bridge (127.0.0.1:19774) & Pro Creation specs.
// Pure TypeScript: zero Node/Electron/DOM imports so main, renderer, and Vitest share one source of truth.

export type FirefoxPlatform = "flow" | "nanobanana" | "gpt" | "colab" | "muses" | "vids";
export type FlowFootageMode = "帧" | "素材";
export type ProAspectRatio = "9:16" | "16:9" | "1:1" | "4:5";
export type ProDuration = "5秒" | "8秒";
export type ProResolution = "720p" | "360p";

export interface FirefoxPlatformMeta {
  id: FirefoxPlatform;
  label: string;
  shortLabel: string;
  kind: "video" | "image" | "chat";
  models: readonly string[];
  defaultModel: string;
  maxRefs: number;
  supportsFootage: boolean;
  supportsDuration: boolean;
  aspects: readonly ProAspectRatio[];
}

export const FIREFOX_PLATFORMS: readonly FirefoxPlatform[] = [
  "flow",
  "nanobanana",
  "colab",
  "gpt",
  "muses",
  "vids",
];

export const FIREFOX_PLATFORM_META: Record<FirefoxPlatform, FirefoxPlatformMeta> = {
  flow: {
    id: "flow",
    label: "Google Flow · Video",
    shortLabel: "Flow 视频",
    kind: "video",
    models: ["Omni 1.2 Flash", "Veo 3.1 - Lite"],
    defaultModel: "Omni 1.2 Flash",
    maxRefs: 4,
    supportsFootage: true,
    supportsDuration: true,
    aspects: ["9:16", "16:9"],
  },
  nanobanana: {
    id: "nanobanana",
    label: "Google Flow · Nano Banana",
    shortLabel: "Flow 生图",
    kind: "image",
    models: ["Nano Banana Pro"],
    defaultModel: "Nano Banana Pro",
    maxRefs: 4,
    supportsFootage: false,
    supportsDuration: false,
    aspects: ["9:16", "16:9", "1:1", "4:5"],
  },
  colab: {
    id: "colab",
    label: "Google Colab · MiniMax H3",
    shortLabel: "Colab H3",
    kind: "video",
    models: ["H3 Multi", "H3 MV"],
    defaultModel: "H3 Multi",
    maxRefs: 9,
    supportsFootage: false,
    supportsDuration: false,
    aspects: ["9:16", "16:9"],
  },
  gpt: {
    id: "gpt",
    label: "ChatGPT",
    shortLabel: "ChatGPT",
    kind: "image",
    models: ["gpt-image-1", "GPT-4o"],
    defaultModel: "gpt-image-1",
    maxRefs: 4,
    supportsFootage: false,
    supportsDuration: false,
    aspects: ["9:16", "16:9", "1:1", "4:5"],
  },
  muses: {
    id: "muses",
    label: "Muse (Firefox Container)",
    shortLabel: "Muse 容器",
    kind: "video",
    models: ["Muse Video", "Muse Image"],
    defaultModel: "Muse Video",
    maxRefs: 4,
    supportsFootage: false,
    supportsDuration: false,
    aspects: ["9:16", "16:9", "1:1"],
  },
  vids: {
    id: "vids",
    label: "Google Vids",
    shortLabel: "Vids",
    kind: "video",
    models: ["Vids Default"],
    defaultModel: "Vids Default",
    maxRefs: 4,
    supportsFootage: false,
    supportsDuration: false,
    aspects: ["16:9", "9:16"],
  },
};

export const DEFAULT_FIREFOX_BRIDGE_URL = "http://127.0.0.1:19774";
export const COMPANION_FIREFOX_VERSION = "1.15.0";
export const COMPANION_FIREFOX_VARIANT = "y";
export const COMPANION_FIREFOX_TAG = `${COMPANION_FIREFOX_VERSION}-${COMPANION_FIREFOX_VARIANT}`;
export const COMPANION_FIREFOX_ZIP_NAME = `New-muse-Firefox-Companion-${COMPANION_FIREFOX_TAG}.zip`;
export const COMPANION_FIREFOX_XPI_NAME = `New-muse-Firefox-Companion-${COMPANION_FIREFOX_TAG}.xpi`;
export const COMPANION_FIREFOX_RELEASE_PAGE = "https://github.com/golsaysea/new-muse/releases/latest";
export const COMPANION_FIREFOX_ZIP_URL = `https://github.com/golsaysea/new-muse/releases/latest/download/${COMPANION_FIREFOX_ZIP_NAME}`;
export const COMPANION_FIREFOX_XPI_URL = `https://github.com/golsaysea/new-muse/releases/latest/download/${COMPANION_FIREFOX_XPI_NAME}`;
export const COMPANION_HELP_PAGE_URL = "https://golsaysea.github.io/new-muse/help.html";
export const COMPANION_PROMO_PAGE_URL = "https://golsaysea.github.io/new-muse/";

export interface FirefoxBridgeConfig {
  enabled: boolean;
  url: string;
  hasToken: boolean;
}

export interface FirefoxBridgeStatus {
  enabled: boolean;
  connected: boolean;
  url: string;
  hasToken: boolean;
  version: string | null;
  variant?: string | null;
  defaultLanguage?: string | null;
  interopReady?: boolean;
  activeTasks: number;
  summary: string;
  error: string | null;
}

export interface FirefoxInteropPermissionPolicy {
  defaultLanguage: "en" | "zh";
  allowListAccounts: boolean;
  allowImportAccounts: boolean;
  allowCookieSync: boolean;
  allowDispatchTasks: boolean;
  autoClearClipboardAfterCookieOp: boolean;
  protectedContainers: string[];
  autoApproveEnabled: boolean;
  hardDangerLocked: true;
  domainMode: "whitelist_only" | "blacklist_only" | "mixed";
  domainWhitelist: string[];
  domainBlacklist: string[];
}

export interface FirefoxTaskSummary {
  id: string;
  platform: string;
  batchName: string;
  prompt: string;
  status: string;
  account: string;
  createdAt: number;
  error: string | null;
  outputUrl: string | null;
}

export interface ProCreationParams {
  model: string;
  aspect: ProAspectRatio;
  footage: FlowFootageMode;
  duration: ProDuration;
  resolution: ProResolution;
  copies: number;
}

export const DEFAULT_PRO_PARAMS: ProCreationParams = {
  model: "Omni 1.2 Flash",
  aspect: "9:16",
  footage: "帧",
  duration: "8秒",
  resolution: "720p",
  copies: 1,
};

/**
 * Strictly validates that the Firefox local engine bridge URL targets loopback ONLY (127.0.0.1 / localhost).
 * Never sends local reference images or Bearer tokens to external hosts.
 */
export function normalizeLoopbackBridgeUrl(raw: string | null | undefined): string {
  const trimmed = (raw ?? "").trim();
  const candidate = trimmed || DEFAULT_FIREFOX_BRIDGE_URL;
  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    throw new Error("Địa chỉ cổng Firefox không hợp lệ");
  }
  const host = u.hostname.toLowerCase();
  const isLoopback = host === "127.0.0.1" || host === "localhost" || host === "::1";
  if (!isLoopback || (u.protocol !== "http:" && u.protocol !== "https:")) {
    throw new Error("Cổng cầu nối Firefox chỉ cho phép địa chỉ nội bộ 127.0.0.1 / localhost");
  }
  return `${u.protocol}//${u.host}`;
}

export interface FirefoxSubmitSegmentInput {
  prompt: string;
  images?: string[];
  model?: string;
  aspect?: ProAspectRatio;
  footage?: FlowFootageMode;
  duration?: ProDuration;
  resolution?: ProResolution;
  copies?: number;
}

/**
 * Builds the exact `/api/v1/batches` payload expected by Firefox Multi-Account Manager (`v1.14.0`).
 * Maps Flow first/last frame (`帧`) vs multi-reference (`素材`), Colab `multi`/`mv`, NanoBanana, GPT, and Vids.
 */
export function buildFirefoxBatchPayload(input: {
  platform: FirefoxPlatform;
  batchName: string;
  params: Partial<ProCreationParams>;
  segments: readonly FirefoxSubmitSegmentInput[];
}): Record<string, unknown> {
  const meta = FIREFOX_PLATFORM_META[input.platform];
  const model = (input.params.model ?? "").trim() || meta.defaultModel;
  const aspect: ProAspectRatio = input.params.aspect ?? meta.aspects[0] ?? "9:16";
  const footage: FlowFootageMode = input.params.footage === "素材" ? "素材" : "帧";
  const duration: ProDuration = input.params.duration === "5秒" ? "5秒" : "8秒";
  const resolution: ProResolution = input.params.resolution === "360p" ? "360p" : "720p";
  const copies = Math.max(1, Math.min(4, Number(input.params.copies) || 1));

  const segments = input.segments.map((seg, idx) => {
    const imgs = (seg.images ?? []).filter(Boolean).slice(0, meta.maxRefs);
    const segObj: Record<string, unknown> = {
      name: `${input.batchName || meta.shortLabel}_${idx + 1}`,
      prompt: seg.prompt.trim(),
    };
    if (input.platform === "flow") {
      const segFootage = seg.footage ?? footage;
      segObj.model = seg.model ?? model;
      segObj.aspect = seg.aspect === "16:9" ? "16:9" : aspect === "16:9" ? "16:9" : "9:16";
      segObj.footage = segFootage;
      segObj.duration = seg.duration ?? duration;
      segObj.resolution = seg.resolution ?? resolution;
      segObj.copies = Math.max(1, Math.min(4, Number(seg.copies) || copies));
      if (segFootage === "帧" && imgs.length > 0) {
        segObj.firstFrame = imgs[0];
        if (imgs[1]) segObj.lastFrame = imgs[1];
      } else if (imgs.length > 0) {
        segObj.images = imgs;
      }
    } else if (input.platform === "colab") {
      segObj.mode = /mv/i.test(seg.model ?? model) ? "mv" : "multi";
      segObj.aspect = seg.aspect === "16:9" ? "16:9" : "9:16";
      if (imgs.length > 0) segObj.images = imgs;
    } else {
      segObj.aspect = seg.aspect ?? aspect;
      segObj.copies = Math.max(1, Math.min(4, Number(seg.copies) || copies));
      if (imgs.length > 0) segObj.images = imgs;
    }
    return segObj;
  });

  return {
    platform: input.platform,
    batchName: input.batchName.trim() || `New-muse_${meta.shortLabel}`,
    model,
    aspect,
    ...(input.platform === "flow" ? { footage, duration, resolution, copies } : { copies }),
    ...(input.platform === "colab" ? { mode: /mv/i.test(model) ? "mv" : "multi" } : {}),
    segments,
  };
}

export interface MuseFirefoxProposal {
  platform: FirefoxPlatform;
  model: string;
  aspect: ProAspectRatio;
  footage: FlowFootageMode;
  prompt: string;
}

/**
 * Extracts explicit `[[FIREFOX_TASK: ...]]` proposals from a free Muse AI employee's reply
 * so users can 1-click dispatch Muse-authored storyboards directly into Firefox Multi-Account Manager.
 */
export function extractFirefoxProposalsFromReply(replyText: string): MuseFirefoxProposal[] {
  if (!replyText) return [];
  const out: MuseFirefoxProposal[] = [];
  const re = /\[\[FIREFOX_TASK\s*:\s*([^\]]+)\]\]/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(replyText)) !== null && out.length < 12) {
    const body = m[1] ?? "";
    const parts = body.split("|");
    const header = parts[0] ?? "";
    const promptPart = parts.slice(1).join("|").replace(/^\s*prompt\s*=\s*/i, "").trim();
    const rawPlat = /platform\s*=\s*([a-z0-9_]+)/i.exec(header)?.[1]?.toLowerCase() ?? "flow";
    const platform: FirefoxPlatform = (FIREFOX_PLATFORMS as readonly string[]).includes(rawPlat)
      ? (rawPlat as FirefoxPlatform)
      : "flow";
    const meta = FIREFOX_PLATFORM_META[platform];
    const model =
      /model\s*=\s*(.+?)(?=\s+(?:platform|aspect|footage|duration|resolution|copies)\s*=|,|\||$)/i.exec(header)?.[1]?.trim() ||
      meta.defaultModel;
    const rawAspect = /aspect\s*=\s*(9:16|16:9|1:1|4:5)/i.exec(header)?.[1] as ProAspectRatio | undefined;
    const rawFootage = /footage\s*=\s*(帧|素材)/i.exec(header)?.[1] as FlowFootageMode | undefined;
    const prompt = promptPart || body.trim();
    if (!prompt) continue;
    out.push({
      platform,
      model,
      aspect: rawAspect ?? meta.aspects[0] ?? "9:16",
      footage: rawFootage ?? "帧",
      prompt: prompt.slice(0, 4000),
    });
  }
  return out;
}

/**
 * Formats an external/pro creation prompt with clean parameter annotations when running via browser-assisted mode.
 */
export function formatProPromptPrefix(platformLabel: string, params: Partial<ProCreationParams>, refCount: number): string {
  const tags: string[] = [];
  if (params.model) tags.push(params.model);
  if (params.footage) tags.push(params.footage === "帧" ? "首尾帧" : "多图素材");
  if (params.aspect) tags.push(params.aspect);
  if (params.duration) tags.push(params.duration);
  if (params.resolution) tags.push(params.resolution);
  if (refCount > 0) tags.push(`${refCount} ref`);
  return tags.length > 0 ? `[${platformLabel} · ${tags.join(" / ")}]` : `[${platformLabel}]`;
}

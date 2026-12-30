// Build 6.16 (v1.0.22) — Local Unpacked Chrome Extension Registry & Scope Matching.
// Pure TypeScript: zero Node/Electron/DOM imports so main, renderer, and unit tests share identical rules.

export type ExtensionScope = "all" | "muse" | "canva" | "external";

export const VALID_EXTENSION_SCOPES: ReadonlySet<ExtensionScope> = new Set(["all", "muse", "canva", "external"]);

export interface BrowserExtensionRecord {
  id: string;
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
  dirPath: string;
  enabled: boolean;
  scope: ExtensionScope;
  popupPath: string | null;
  optionsPath: string | null;
  hostPermissions: string[];
  addedAt: number;
}

export interface BrowserExtensionView extends BrowserExtensionRecord {
  existsOnDisk: boolean;
  loadedSessions: number;
  lastError: string | null;
}

export interface ExtensionSessionTarget {
  kind: "muse" | "external";
  slotId?: string;
  platform?: string;
  url?: string;
}

export interface ParsedExtensionManifest {
  name: string;
  version: string;
  description: string;
  manifestVersion: number;
  popupPath: string | null;
  optionsPath: string | null;
  hostPermissions: string[];
  suggestedScope: ExtensionScope;
}

/** Rejects path traversal, absolute paths, and non-relative URLs inside manifest HTML entry points. */
export function sanitizeManifestRelativePath(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim().replace(/^\/+/, "").replace(/\\/g, "/");
  if (!trimmed || trimmed.length > 260) return null;
  if (/^[a-zA-Z]:/.test(trimmed) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return null;
  const parts = trimmed.split("/");
  if (parts.some((p) => !p || p === "." || p === "..")) return null;
  return trimmed;
}

/** Parses and validates a Chrome MV2 / MV3 `manifest.json` string. */
export function validateExtensionManifest(rawJson: string): ParsedExtensionManifest {
  let obj: unknown;
  try {
    obj = JSON.parse(String(rawJson || "").replace(/^\uFEFF/, ""));
  } catch (e) {
    throw new Error(`Invalid manifest.json: ${(e as Error).message}`);
  }
  if (!obj || typeof obj !== "object") {
    throw new Error("manifest.json must be a JSON object");
  }
  const m = obj as Record<string, unknown>;
  const mv = Number(m.manifest_version);
  if (mv !== 2 && mv !== 3) {
    throw new Error("Unsupported manifest_version (expected Chrome MV2 or MV3)");
  }
  const name = String(m.name ?? "").trim().slice(0, 120);
  if (!name) throw new Error("manifest.json is missing a valid name");
  const version = String(m.version ?? "1.0.0").trim().slice(0, 40) || "1.0.0";
  const description = String(m.description ?? "").trim().slice(0, 300);

  const actionObj = (m.action ?? m.browser_action ?? m.page_action) as Record<string, unknown> | undefined;
  const popupPath = sanitizeManifestRelativePath(actionObj?.default_popup);

  const optionsUi = m.options_ui as Record<string, unknown> | undefined;
  const optionsPath = sanitizeManifestRelativePath(m.options_page ?? optionsUi?.page);

  const hosts = new Set<string>();
  const addHosts = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (typeof item === "string" && item.trim()) {
        const s = item.trim();
        if (s.includes("://") || s === "<all_urls>") hosts.add(s.slice(0, 160));
      }
    }
  };
  addHosts(m.host_permissions);
  addHosts(m.permissions);
  if (Array.isArray(m.content_scripts)) {
    for (const cs of m.content_scripts) {
      if (cs && typeof cs === "object") addHosts((cs as Record<string, unknown>).matches);
    }
  }
  const hostPermissions = [...hosts].slice(0, 40);

  // Auto-suggest scope so Canva-only plugins default straight to Canva windows without cluttering Muse sessions
  const joined = hostPermissions.join(" ").toLowerCase();
  const touchesCanva = joined.includes("canva.com") || joined.includes("canva.cn");
  const touchesMuse = joined.includes("muse.ai") || joined.includes("metaaivm.com");
  const suggestedScope: ExtensionScope =
    touchesCanva && !touchesMuse ? "canva" : touchesMuse && !touchesCanva ? "muse" : "all";

  return {
    name,
    version,
    description,
    manifestVersion: mv,
    popupPath,
    optionsPath,
    hostPermissions,
    suggestedScope,
  };
}

/** Checks whether an enabled extension should be loaded into a given Electron browser session. */
export function extensionAppliesToTarget(
  ext: Pick<BrowserExtensionRecord, "enabled" | "scope">,
  target: ExtensionSessionTarget,
): boolean {
  if (!ext.enabled) return false;
  if (ext.scope === "all") return true;
  if (ext.scope === "muse") return target.kind === "muse";
  if (ext.scope === "external") return target.kind === "external";
  if (ext.scope === "canva") {
    if (target.kind !== "external") return false;
    if (target.platform === "canva") return true;
    if (target.url && /(?:^|\/\/|\.)canva\.(?:com|cn)(?:\/|$)/i.test(target.url)) return true;
    if (target.slotId && /canva/i.test(target.slotId)) return true;
    return false;
  }
  return false;
}

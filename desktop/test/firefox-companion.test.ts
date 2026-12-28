import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
// @ts-expect-error — companion Node.js ESM build script lives outside desktop TS project
import { auditRuntimeEntries, collectRuntimeEntries, EXT_ROOT } from "../../companion/firefox-extension/scripts/build-companion.mjs";

const require = createRequire(import.meta.url);
const permissions = require(path.join(EXT_ROOT, "src", "permission-manager.js")) as {
  defaultPolicy: () => Record<string, unknown>;
  sanitizePolicy: (raw: unknown) => Record<string, unknown>;
  evaluateApprovalRequest: (policy: unknown, req: Record<string, unknown>) => { decision: string; reason: string };
  checkInteropAccess: (policy: unknown, capability: string, containerId?: string) => { allowed: boolean; reason: string };
};
const cookieInterop = require(path.join(EXT_ROOT, "src", "cookie-interop.js")) as {
  parseCookieInput: (raw: string) => Array<Record<string, unknown>>;
  buildBrowserCookiePayload: (ck: Record<string, unknown>, storeId: string, nowSec?: number) => { ok: boolean; host?: string; details?: Record<string, unknown>; reason?: string };
  hostMatchesAny: (host: string, allow: string[]) => boolean;
};

describe("Companion Firefox -Y extension: Permission Manager & Cookie Interop", () => {
  it("keeps auto-approve and local Cookie sync OFF by default and hard-locks dangerous actions", () => {
    const def = permissions.defaultPolicy();
    expect(def.variant).toBe("y");
    expect(def.defaultLanguage).toBe("en");
    expect(def.autoApproveEnabled).toBe(false);
    expect(def.allowCookieSync).toBe(false);
    expect(def.hardDangerLocked).toBe(true);

    // Even if auto-approve is turned ON, hard danger actions stay manual
    const enabled = permissions.sanitizePolicy({ autoApproveEnabled: true, hardDangerLocked: false });
    expect(enabled.hardDangerLocked).toBe(true);
    expect(permissions.evaluateApprovalRequest(enabled, { action: "Pay $99 checkout", url: "https://muse.ai" }).decision).toBe("manual");
    expect(permissions.evaluateApprovalRequest(enabled, { action: "Delete account permanently", url: "https://muse.ai" }).decision).toBe("manual");
    expect(permissions.evaluateApprovalRequest(enabled, { action: "Read page", url: "https://evil-site.example" }).decision).toBe("block");
    expect(permissions.evaluateApprovalRequest(enabled, { action: "Read page", url: "https://muse.ai/chat" }).decision).toBe("approve");
  });

  it("blocks local Cookie sync until opted in and protects write-locked containers", () => {
    const def = permissions.defaultPolicy();
    expect(permissions.checkInteropAccess(def, "cookie_sync", "firefox-container-1").allowed).toBe(false);
    expect(permissions.checkInteropAccess(def, "list_accounts").allowed).toBe(true);

    const withLock = permissions.sanitizePolicy({
      allowCookieSync: true,
      protectedContainers: ["firefox-container-9"],
    });
    expect(permissions.checkInteropAccess(withLock, "cookie_sync", "firefox-container-1").allowed).toBe(true);
    expect(permissions.checkInteropAccess(withLock, "cookie_sync", "firefox-container-9").allowed).toBe(false);
    expect(permissions.checkInteropAccess(withLock, "import_accounts", "firefox-container-9").allowed).toBe(false);
  });

  it("parses JSON & Netscape cookies and builds valid container payloads", () => {
    const list = cookieInterop.parseCookieInput(
      JSON.stringify([{ name: "session", value: "tok", domain: ".muse.ai", path: "/", secure: true, sameSite: "None" }]),
    );
    expect(list).toHaveLength(1);
    const built = cookieInterop.buildBrowserCookiePayload(list[0]!, "firefox-container-3", 1000);
    expect(built.ok).toBe(true);
    expect(built.details?.storeId).toBe("firefox-container-3");
    expect(built.details?.url).toBe("https://muse.ai/");
    expect(cookieInterop.hostMatchesAny("app.muse.ai", ["muse.ai"])).toBe(true);
    expect(cookieInterop.hostMatchesAny("evil-muse.ai", ["muse.ai"])).toBe(false);
  });

  it("passes full companion runtime manifest, zero-hardcoded-path, and zero-third-party-feed audit", () => {
    const entries = collectRuntimeEntries(EXT_ROOT);
    const manifest = auditRuntimeEntries(entries);
    expect(manifest.version).toBe("1.15.0");
    expect(manifest.name).toContain("-Y");
    expect(entries.has("src/permission-manager.js")).toBe(true);
    expect(entries.has("src/cookie-interop.js")).toBe(true);
  });
});

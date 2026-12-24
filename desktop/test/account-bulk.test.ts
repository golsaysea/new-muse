import { afterEach, describe, expect, it } from "vitest";
import {
  clampSafeBatchSize,
  clampSafeCooldownSec,
  isValidLoginEmail,
  isValidWebmailUrl,
  normalizeWebmailUrl,
  parseBulkAccountLines,
  SAFE_LOGIN_BATCH_MAX,
  SAFE_LOGIN_COOLDOWN_MAX_S,
  SAFE_LOGIN_COOLDOWN_MIN_S,
} from "../src/shared/accountBulk";
import { makeHarness, type Harness } from "./helpers";

describe("Bulk Account Import & Safe-Batch Login Queue", () => {
  let h: Harness | null = null;
  afterEach(() => {
    h?.close();
    h = null;
  });

  it("parses custom-domain emails, alias pairs, deduplicates aliases, and strips any accidental password columns", () => {
    const raw = [
      "# comment line",
      "video01@mydomain.com",
      "002 Script, script02@mydomain.com",
      "studio03@mydomain.com | 003 Studio",
      "leak04@mydomain.com:my_secret_pass_never_saved",
      "005 Extra, extra05@mydomain.com, ignored_password_col",
      "video01@mydomain.com", // duplicate base alias -> deduplicated to video01 2
    ].join("\n");

    const res = parseBulkAccountLines(raw, ["003 Studio"]);
    expect(res.items).toEqual([
      { alias: "video01", email: "video01@mydomain.com" },
      { alias: "002 Script", email: "script02@mydomain.com" },
      { alias: "003 Studio 2", email: "studio03@mydomain.com" },
      { alias: "leak04", email: "leak04@mydomain.com" },
      { alias: "005 Extra", email: "extra05@mydomain.com" },
      { alias: "video01 2", email: "video01@mydomain.com" },
    ]);
    expect(res.strippedExtraColumns).toBe(2);
    expect(JSON.stringify(res)).not.toContain("my_secret_pass_never_saved");
    expect(JSON.stringify(res)).not.toContain("ignored_password_col");
    expect(isValidLoginEmail("a@domain.com")).toBe(true);
    expect(isValidLoginEmail("not-an-email")).toBe(false);
    expect(clampSafeBatchSize(99)).toBe(SAFE_LOGIN_BATCH_MAX);
    expect(clampSafeBatchSize(0)).toBe(1);
    expect(clampSafeCooldownSec(1)).toBe(SAFE_LOGIN_COOLDOWN_MIN_S);
    expect(clampSafeCooldownSec(999)).toBe(SAFE_LOGIN_COOLDOWN_MAX_S);
  });

  it("stores non-secret login email hints in repo meta without changing schema version and assigns distinct healthy proxies", () => {
    h = makeHarness({ museOnly: true });
    h.coord.importProxies("10.0.1.1:8080\n10.0.1.2:8080");
    for (const p of h.repo.listProxies()) h.repo.updateProxy(p.id, { health: "healthy" });

    const a1 = h.coord.addAccount({ alias: "team01", avatar: 0 });
    const a2 = h.coord.addAccount({ alias: "team02", avatar: 1 });
    expect(a1.proxyId).toBeTruthy();
    expect(a2.proxyId).toBeTruthy();
    expect(a1.proxyId).not.toBe(a2.proxyId);

    h.coord.setLoginEmailHint(a1.id, "TEAM01@MyDomain.com");
    h.coord.setLoginEmailHint(a2.id, "team02@mydomain.com");
    expect(h.coord.loginEmailHints()).toEqual({
      [a1.id]: "team01@mydomain.com",
      [a2.id]: "team02@mydomain.com",
    });
    h.coord.setLoginEmailHint(a1.id, null);
    expect(h.coord.loginEmailHints()).toEqual({ [a2.id]: "team02@mydomain.com" });
  });

  it("parses HTTPS-only webmail bookmarks cleanly, rejects unsafe URLs, and persists/cleans them via bulkImportAccounts", () => {
    const raw = [
      "alice01@example.com | https://webmail.example.com/?email=alice01%40example.com",
      "M002, bob02@example.com | https://webmail.example.com/?email=bob02%40example.com | leaked_pass_123",
      "unsafe03@mydomain.com | http://insecure.example.com/inbox",
      "xss04@mydomain.com | javascript:alert(1)",
      "cred05@mydomain.com | https://user:secret@mail.example.com/",
    ].join("\n");

    const parsed = parseBulkAccountLines(raw);
    expect(parsed.items).toEqual([
      {
        alias: "alice01",
        email: "alice01@example.com",
        webmailUrl: "https://webmail.example.com/?email=alice01%40example.com",
      },
      {
        alias: "M002",
        email: "bob02@example.com",
        webmailUrl: "https://webmail.example.com/?email=bob02%40example.com",
      },
      { alias: "unsafe03", email: "unsafe03@mydomain.com" },
      { alias: "xss04", email: "xss04@mydomain.com" },
      { alias: "cred05", email: "cred05@mydomain.com" },
    ]);
    expect(parsed.strippedExtraColumns).toBe(4);
    expect(JSON.stringify(parsed)).not.toContain("leaked_pass_123");
    expect(JSON.stringify(parsed)).not.toContain("javascript:");
    expect(isValidWebmailUrl("https://mail.example.com/?email=a%40b.com")).toBe(true);
    expect(normalizeWebmailUrl("http://mail.example.com")).toBeNull();
    expect(normalizeWebmailUrl("javascript:alert(1)")).toBeNull();
    expect(normalizeWebmailUrl("https://u:p@mail.example.com")).toBeNull();

    h = makeHarness({ museOnly: true });
    h.coord.importProxies("10.0.2.1:8080\n10.0.2.2:8080");
    for (const p of h.repo.listProxies()) h.repo.updateProxy(p.id, { health: "healthy" });

    const imported = h.coord.bulkImportAccounts({
      text: [
        "M001, a1@example.com | https://webmail.example.com/?email=a1%40example.com",
        "M002, a2@example.com | https://webmail.example.com/?email=a2%40example.com",
      ].join("\n"),
      assignDistinctProxies: true,
    });
    expect(imported.created).toHaveLength(2);
    expect(imported.created[0]!.webmailUrl).toBe("https://webmail.example.com/?email=a1%40example.com");
    expect(imported.created[0]!.proxyId).toBeTruthy();
    expect(imported.created[1]!.proxyId).not.toBe(imported.created[0]!.proxyId);
    expect(h.coord.loginWebmailUrls()).toEqual({
      [imported.created[0]!.id]: "https://webmail.example.com/?email=a1%40example.com",
      [imported.created[1]!.id]: "https://webmail.example.com/?email=a2%40example.com",
    });

    h.repo.deleteAccount(imported.created[0]!.id);
    expect(h.coord.loginEmailHints()[imported.created[0]!.id]).toBeUndefined();
    expect(h.coord.loginWebmailUrls()[imported.created[0]!.id]).toBeUndefined();
  });
});

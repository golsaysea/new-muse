import { describe, expect, it } from "vitest";
import {
  normalizeCookieForElectron,
  openEncryptedAccountBackup,
  parseCookieText,
  resolveCookieDomainFilters,
  sealEncryptedAccountBackup,
} from "../src/shared/cookieSync";

describe("Single-domain Cookie parser & normalizer", () => {
  it("parses JSON arrays, wrapper objects, and Netscape cookies.txt", () => {
    const jsonArr = JSON.stringify([
      { name: "sid", value: "abc123", domain: ".muse.ai", path: "/", secure: true, httpOnly: true, sameSite: "None" },
    ]);
    expect(parseCookieText(jsonArr)).toHaveLength(1);

    const wrapped = JSON.stringify({
      cookies: [{ name: "tok", value: "xyz", domain: "chatgpt.com", path: "/", secure: true }],
    });
    expect(parseCookieText(wrapped)).toHaveLength(1);

    const netscape = [
      "# Netscape HTTP Cookie File",
      "#HttpOnly_.muse.ai\tTRUE\t/\tTRUE\t2147483647\tsession_id\tval_999",
      "labs.google\tFALSE\t/\tTRUE\t0\tpref\t1",
    ].join("\n");
    const parsed = parseCookieText(netscape);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.httpOnly).toBe(true);
    expect(parsed[0]?.name).toBe("session_id");
    expect(parsed[1]?.hostOnly).toBe(true);
  });

  it("enforces domain filters, __Host- prefix rules, and rejects invalid/expired cookies", () => {
    const allow = resolveCookieDomainFilters("muse");
    const ok = normalizeCookieForElectron(
      { name: "__Host-auth", value: "v1", domain: ".muse.ai", path: "/sub", secure: false, sameSite: "lax" },
      allow,
      1000,
    );
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.cookie.secure).toBe(true);
      expect(ok.cookie.path).toBe("/");
      expect(ok.cookie.domain).toBeUndefined(); // __Host- must be host-only
    }

    const wrongDomain = normalizeCookieForElectron(
      { name: "sid", value: "v", domain: ".evil.com", path: "/" },
      allow,
      1000,
    );
    expect(wrongDomain).toEqual({ ok: false, reason: "domain_filtered" });

    const expired = normalizeCookieForElectron(
      { name: "sid", value: "v", domain: ".muse.ai", path: "/", expirationDate: 500 },
      allow,
      1000,
    );
    expect(expired).toEqual({ ok: false, reason: "expired" });

    const badHost = normalizeCookieForElectron({ name: "sid", value: "v", domain: "bad..host", path: "/" }, [], 1000);
    expect(badHost).toEqual({ ok: false, reason: "invalid" });
  });
});

describe("Firefox-compatible PBKDF2-SHA256 + AES-256-GCM encrypted account backup v1", () => {
  it("round-trips encrypted backup envelope and rejects wrong passwords or tampered ciphertext", async () => {
    const body = {
      v: 1 as const,
      at: 1766950000000,
      groups: ["Muse", "Flow"],
      accounts: [
        {
          name: "English Creator 01",
          group: "Muse",
          email: "creator01@example.com",
          platforms: ["muse", "flow"],
          cookies: [{ name: "sid", value: "tok_secret", domain: ".muse.ai", path: "/", secure: true }],
        },
      ],
    };
    const sealed = await sealEncryptedAccountBackup(body, "StrongPass#2026");
    expect(sealed.type).toBe("account-backup");
    expect(sealed.v).toBe(1);
    expect(sealed.kdf).toBe("PBKDF2-SHA256");
    expect(sealed.iter).toBe(310_000);

    const raw = JSON.stringify(sealed);
    expect(raw).not.toContain("tok_secret");
    expect(raw).not.toContain("creator01@example.com");

    const opened = await openEncryptedAccountBackup(raw, "StrongPass#2026");
    expect(opened.accounts).toHaveLength(1);
    expect(opened.accounts[0]?.cookies?.[0]?.value).toBe("tok_secret");

    await expect(openEncryptedAccountBackup(raw, "WrongPass#2026")).rejects.toThrow();

    const flippedFirst = sealed.data.startsWith("A") ? "B" : "A";
    const tampered = JSON.stringify({ ...sealed, data: flippedFirst + sealed.data.slice(1) });
    await expect(openEncryptedAccountBackup(tampered, "StrongPass#2026")).rejects.toThrow();
  });
});

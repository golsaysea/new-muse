import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkPublishedRelease, type FetchLike } from "./releaseCheck";

// Build 4.0 AC-REL-03 — `/releases/latest.json` may only point at a file that is really there, with the size and
// SHA-256 it states (audit TECH-D-04: the manifest's own shape was tested, the file behind it was not).
// Live: RELEASE_MANIFEST_URL=https://golsaysea.github.io/new-muse/releases/latest.json npx vitest run test/release-published.test.ts

const SITE = "https://site.example";
const FILE = Buffer.alloc(1_000_001, 7); // just over the 1 MB the app accepts as an installer
const SHA = createHash("sha256").update(FILE).digest("hex").toUpperCase();

function manifest(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { product: "New-muse", version: "2.1.0-beta.1", date: "2026-12-06", url: `${SITE}/files/setup.exe`, sha256: SHA, bytes: FILE.length, notes: [{ en: "New.", vi: "Mới." }], page: `${SITE}/download`, ...over };
}

/** A website that serves one manifest and, at /files/setup.exe, what `file` says (null = 404). */
function site(m: Record<string, unknown>, file: Buffer | null, manifestStatus = 200): { fetch: FetchLike; asked: string[] } {
  const asked: string[] = [];
  const fetchImpl: FetchLike = async (url) => {
    asked.push(url);
    if (url === `${SITE}/releases/latest.json`) return new Response(JSON.stringify(m), { status: manifestStatus });
    if (url === `${SITE}/files/setup.exe` && file) return new Response(new Uint8Array(file), { status: 200 });
    return new Response("not found", { status: 404 });
  };
  return { fetch: fetchImpl, asked };
}

const check = (s: { fetch: FetchLike }) => checkPublishedRelease(`${SITE}/releases/latest.json`, s.fetch);

describe("AC-REL-03 the release the website announces is really there to download", () => {
  it("passes when the installer is there with the size and SHA-256 the manifest states", async () => {
    expect(await check(site(manifest(), FILE))).toEqual({ ok: true, version: "2.1.0-beta.1", offered: true, url: `${SITE}/files/setup.exe`, bytes: 1_000_001, sha256: SHA });
  });

  it("fails when the installer is not there (404)", async () => {
    expect(await check(site(manifest(), null))).toMatchObject({ ok: false, reason: "installer_status" });
  });

  it("fails when the file is one byte shorter or one byte longer than stated", async () => {
    expect(await check(site(manifest(), FILE.subarray(0, 1_000_000)))).toMatchObject({ ok: false, reason: "installer_bytes" });
    expect(await check(site(manifest(), Buffer.concat([FILE, Buffer.from([7])])))).toMatchObject({ ok: false, reason: "installer_bytes" });
  });

  it("fails when the file has the stated size but other content", async () => {
    const other = Buffer.from(FILE);
    other[500_000] = 8;
    expect(await check(site(manifest(), other))).toMatchObject({ ok: false, reason: "installer_sha256" });
  });

  it("a release that is announced without a download (url null) passes and asks for no file", async () => {
    const s = site(manifest({ url: null, sha256: null, bytes: null }), null);
    expect(await check(s)).toEqual({ ok: true, version: "2.1.0-beta.1", offered: false });
    expect(s.asked).toEqual([`${SITE}/releases/latest.json`]);
  });

  it("fails on a manifest the app itself would refuse — an installer on another site — without downloading it", async () => {
    const s = site(manifest({ url: "https://elsewhere.example/setup.exe" }), FILE);
    expect(await check(s)).toMatchObject({ ok: false, reason: "manifest_url" });
    expect(s.asked).toEqual([`${SITE}/releases/latest.json`]);
  });

  it("fails when the manifest itself cannot be read", async () => {
    expect(await check(site(manifest(), FILE, 500))).toMatchObject({ ok: false, reason: "manifest_status" });
  });
});

const LIVE = process.env.RELEASE_MANIFEST_URL;

describe.skipIf(!LIVE)("AC-REL-03 the live website (RELEASE_MANIFEST_URL)", () => {
  it("announces a release whose installer downloads with the stated size and SHA-256", async () => {
    const r = await checkPublishedRelease(LIVE as string);
    console.log(JSON.stringify(r));
    expect(r).toMatchObject({ ok: true });
  }, 900_000);
});

// Build 4.0 AC-REL-03 (audit TECH-D-04) — is the release the website announces really there to download?
// Reads `/releases/latest.json` the way the app does (same `parseManifest` rules), then downloads the installer it
// names and compares its size and SHA-256 with the manifest. Used by release-published.test.ts: with a fake fetch as a
// unit test, and against the live website when RELEASE_MANIFEST_URL is set (the weekly audit and before a release).
import { createHash } from "node:crypto";
import { parseManifest, UPDATE_LIMITS } from "../src/shared/updates";

export type PublishedCheck =
  | { ok: true; version: string; offered: false }
  | { ok: true; version: string; offered: true; url: string; bytes: number; sha256: string }
  | { ok: false; reason: string; detail: string };

export type FetchLike = (url: string, init?: { redirect?: "follow" }) => Promise<Response>;

const fail = (reason: string, detail: string): PublishedCheck => ({ ok: false, reason, detail });

export async function checkPublishedRelease(manifestUrl: string, fetchImpl: FetchLike = fetch): Promise<PublishedCheck> {
  let res: Response;
  try {
    res = await fetchImpl(manifestUrl, { redirect: "follow" });
  } catch (e) {
    return fail("manifest_unreachable", String(e));
  }
  if (res.status !== 200) return fail("manifest_status", `HTTP ${res.status} for ${manifestUrl}`);
  const text = await res.text();
  if (Buffer.byteLength(text) > UPDATE_LIMITS.manifestMaxBytes) return fail("manifest_size", `${Buffer.byteLength(text)} bytes`);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return fail("manifest_json", "the manifest is not JSON");
  }
  // `from` is the address the manifest was finally read from, as in the app: the installer must be on that origin.
  const parsed = parseManifest(raw, res.url || manifestUrl);
  if (!parsed.ok) return fail(`manifest_${parsed.reason}`, "the app would refuse this manifest");
  const m = parsed.manifest;
  if (m.url === null || m.sha256 === null || m.bytes === null) return { ok: true, version: m.version, offered: false };

  let file: Response;
  try {
    file = await fetchImpl(m.url, { redirect: "follow" });
  } catch (e) {
    return fail("installer_unreachable", `${m.url}: ${String(e)}`);
  }
  if (file.status !== 200) return fail("installer_status", `HTTP ${file.status} for ${m.url}`);
  if (file.url && new URL(file.url).protocol !== "https:") return fail("installer_redirect", `redirected to ${file.url}`);
  if (!file.body) return fail("installer_body", `${m.url} answered without a body`);
  const hash = createHash("sha256");
  const reader = file.body.getReader();
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > m.bytes) {
      await reader.cancel();
      return fail("installer_bytes", `the file is longer than the ${m.bytes} bytes the manifest states`);
    }
    hash.update(value);
  }
  if (n !== m.bytes) return fail("installer_bytes", `the file has ${n} bytes, the manifest states ${m.bytes}`);
  const got = hash.digest("hex").toUpperCase();
  if (got !== m.sha256) return fail("installer_sha256", `the file's SHA-256 is ${got}, the manifest states ${m.sha256}`);
  return { ok: true, version: m.version, offered: true, url: m.url, bytes: n, sha256: got };
}

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { changelogMarkdown } from "@content/changelog";
import { RELEASES, SITE_URL } from "@content/site";
import pkg from "../package.json";

const parts = (v: string): [number, number, number, number] => {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-beta\.(\d+))?$/.exec(v);
  if (!m) throw new Error(`not x.y.z[-beta.n]: ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] ?? 0)];
};

/** The app may be at the newest release note, or one step ahead of it while that release is being prepared. */
function isNewestOrNext(newest: string, app: string): boolean {
  const [a, b, c, n] = parts(newest);
  const [x, y, z, m] = parts(app);
  if (x === a && y === b && z === c) return m === n || m === n + 1;
  const nextLine = (x === a && y === b && z === c + 1) || (x === a && y === b + 1 && z === 0) || (x === a + 1 && y === 0 && z === 0);
  return nextLine && (m === 0 || m === 1);
}

// Build 3.3 AC-OSS-01 — the public changelog is generated from the same release list as the website.
describe("CHANGELOG.md", () => {
  // A Windows checkout may turn LF into CRLF (core.autocrlf); the content, not the line ends, must match.
  const file = fs.readFileSync(path.resolve(__dirname, "../../CHANGELOG.md"), "utf8").replace(/\r\n/g, "\n");

  it("matches content/site.ts RELEASES (regenerate with `bun scripts/changelog.ts`)", () => {
    expect(file).toBe(changelogMarkdown(RELEASES, SITE_URL));
  });

  it("lists every release once, newest first, and the app's version is the newest or the next one", () => {
    const versions = [...file.matchAll(/^## (\S+) — \d{4}-\d{2}-\d{2}$/gm)].map((m) => m[1]);
    expect(versions).toEqual(RELEASES.map((r) => r.version));
    expect(new Set(versions).size).toBe(versions.length);
    expect(isNewestOrNext(versions[0] as string, pkg.version)).toBe(true);
  });

  it("“the next one” is one beta further on the same line, or the first beta of the next patch, minor or major line", () => {
    const newest = "2.0.0-beta.35";
    for (const next of ["2.0.0-beta.35", "2.0.0-beta.36", "2.0.1-beta.1", "2.1.0-beta.1", "3.0.0-beta.1"]) expect(isNewestOrNext(newest, next), next).toBe(true);
    for (const not of ["2.0.0-beta.34", "2.0.0-beta.37", "2.1.0-beta.2", "2.2.0-beta.1", "2.1.1-beta.1", "4.0.0-beta.1", "1.9.0-beta.1"]) expect(isNewestOrNext(newest, not), not).toBe(false);
  });
});

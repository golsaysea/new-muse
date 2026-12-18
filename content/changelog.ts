import type { Release } from "./types";

// Build 3.3 AC-OSS-01 — CHANGELOG.md at the repository root is generated from RELEASES (content/site.ts) by
// `bun scripts/changelog.ts`; desktop/test/changelog.test.ts fails when the file and the release list drift apart.
// Dependency-free so the website, the scripts and the desktop tests share it.

const mb = (bytes: number) => `${(bytes / 1_000_000).toFixed(1)} MB`;

export function changelogMarkdown(releases: readonly Release[], siteUrl: string): string {
  const out: string[] = [
    "# Changelog",
    "",
    "All notable changes to New-muse, newest first. Downloads and notes:",
    `[${siteUrl.replace(/^https:\/\//, "")}/#download](${siteUrl}/#download).`,
    "",
    "<!-- Generated from content/site.ts (RELEASES) by `bun scripts/changelog.ts`. Edit the release notes there, not here. -->",
  ];
  for (const r of releases) {
    out.push("", `## ${r.version} — ${r.date}`, "");
    for (const n of r.notes) out.push(`- ${n.en}`);
    if (r.url && r.sha256 && r.bytes) {
      const file = r.url.split("/").pop() ?? "installer";
      out.push("", `Installer \`${file}\` · ${mb(r.bytes)} · SHA-256 \`${r.sha256}\``);
    }
    if (r.linux) {
      const file = r.linux.url.split("/").pop() ?? "archive";
      out.push("", `Linux x64 archive (experimental) \`${file}\` · ${mb(r.linux.bytes)} · SHA-256 \`${r.linux.sha256}\``);
    }
  }
  out.push("");
  return out.join("\n");
}

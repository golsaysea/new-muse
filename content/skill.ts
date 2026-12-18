import skillMd from "../agent-kit/new-muse/SKILL.md?raw";
import setupMd from "../agent-kit/new-muse/references/setup.md?raw";
import toolsMd from "../agent-kit/new-muse/references/tools.md?raw";
import employeesMd from "../agent-kit/new-muse/references/employees.md?raw";
import workflowsMd from "../agent-kit/new-muse/references/workflows.md?raw";
import troubleshootingMd from "../agent-kit/new-muse/references/troubleshooting.md?raw";
import { FACTS } from "./facts";
import { SKILL_FILES, zipStore } from "./zip";

/**
 * The New-muse Agent Skill (R3-SKILL). One source for the website download,
 * the app's "Download skill" / "Install for Claude Code" buttons and the MCP
 * resource `new-muse://guide`, so the three never drift apart.
 */
export type SkillFile = (typeof SKILL_FILES)[number];

/**
 * A Windows checkout can hand these files over with CRLF line ends (git's autocrlf). The skill is the same bytes
 * wherever the app or the website is built, so line ends are settled here, once, for every reader.
 */
const lf = (text: string): string => text.replace(/\r\n/g, "\n");

export const SKILL_SOURCES: Record<SkillFile, string> = {
  "new-muse/SKILL.md": lf(skillMd),
  "new-muse/references/setup.md": lf(setupMd),
  "new-muse/references/tools.md": lf(toolsMd),
  "new-muse/references/employees.md": lf(employeesMd),
  "new-muse/references/workflows.md": lf(workflowsMd),
  "new-muse/references/troubleshooting.md": lf(troubleshootingMd),
};

/** File name of the downloadable skill (R3-SKILL.5). */
export const SKILL_ZIP_NAME = `new-muse-skill-${FACTS.appVersion}.zip`;

/** The skill as a stored ZIP whose entries are byte-identical to the sources (AC-SKILL-04). */
export function skillZip(): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  return zipStore(SKILL_FILES.map((name) => ({ name, data: enc.encode(SKILL_SOURCES[name]) })));
}

/** SKILL.md without its YAML front matter: the text agents read (R3-SKILL.8). */
export function skillBody(): string {
  const src = SKILL_SOURCES["new-muse/SKILL.md"];
  const m = /^---\n[\s\S]*?\n---\n+/.exec(src);
  return m ? src.slice(m[0].length) : src;
}

/** MCP resource that carries the skill body (AC-MCP-02). */
export const GUIDE_RESOURCE = {
  uri: "new-muse://guide",
  name: "new-muse-guide",
  title: "New-muse guide for agents",
  description: "How to use the New-muse tools well: check status first, unique request_id, waiting, retries and usage limits.",
  mimeType: "text/markdown",
} as const;

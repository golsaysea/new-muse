import { comparePaths, SKILLS_DIR } from "./scope";

// Build 4.0 AC-PRF-13 — an employee's own skills are the folders under `workspace/custom-skills/` that hold a
// `SKILL.md`; the name and description come from that file's front matter. Pure.

export const SKILL_FILE = "SKILL.md";
export const SKILL_NAME_MAX = 80;
export const SKILL_DESCRIPTION_MAX = 300;

export interface SkillInfo {
  /** Folder name under the skills folder — the stable key. */
  dir: string;
  name: string;
  description: string;
  /** The `SKILL.md` this was read from. */
  path: string;
  /** Files in the folder, `SKILL.md` included. */
  files: number;
}

const cut = (s: string, max: number) => {
  const cps = [...s];
  return cps.length > max ? `${cps.slice(0, max - 1).join("")}…` : s;
};

function unquote(v: string): string {
  const s = v.trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) return s.slice(1, -1).trim();
  return s;
}

/**
 * `name:` and `description:` from the front matter (the block between the first two `---` lines). A value may be
 * quoted, or a YAML block (`>`, `|`) whose indented lines are joined with spaces. Missing → null.
 */
export function readSkillFrontMatter(text: string): { name: string | null; description: string | null } {
  const out: { name: string | null; description: string | null } = { name: null, description: null };
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return out;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return out;
  const fm = lines.slice(1, end);
  for (let i = 0; i < fm.length; i++) {
    const m = /^(name|description)\s*:\s*(.*)$/.exec(fm[i]!);
    if (!m) continue;
    const key = m[1] as "name" | "description";
    let value = m[2]!.trim();
    if (value === "" || /^[>|][+-]?$/.test(value)) {
      const parts: string[] = [];
      while (i + 1 < fm.length && (/^\s+\S/.test(fm[i + 1]!) || fm[i + 1]!.trim() === "")) {
        i++;
        if (fm[i]!.trim()) parts.push(fm[i]!.trim());
      }
      value = parts.join(" ");
    } else value = unquote(value);
    if (value && out[key] === null) out[key] = value;
  }
  return out;
}

/**
 * The skills of a profile. `textOf` returns a file's text (or null when it cannot be read as text); it is asked only
 * for `SKILL.md` files. A folder without `SKILL.md` is not a skill; a nested `SKILL.md` belongs to its top folder.
 */
export function listSkills(paths: readonly string[], textOf: (path: string) => string | null): SkillInfo[] {
  const prefix = `${SKILLS_DIR}/`;
  const counts = new Map<string, number>();
  for (const p of paths) {
    if (!p.startsWith(prefix)) continue;
    const rest = p.slice(prefix.length);
    const slash = rest.indexOf("/");
    if (slash <= 0) continue; // a loose file in the skills folder is not a skill
    const dir = rest.slice(0, slash);
    counts.set(dir, (counts.get(dir) ?? 0) + 1);
  }
  const have = new Set(paths);
  const out: SkillInfo[] = [];
  for (const dir of [...counts.keys()].sort(comparePaths)) {
    const path = `${prefix}${dir}/${SKILL_FILE}`;
    if (!have.has(path)) continue;
    const fm = readSkillFrontMatter(textOf(path) ?? "");
    out.push({
      dir,
      name: cut(fm.name ?? dir, SKILL_NAME_MAX),
      description: cut(fm.description ?? "", SKILL_DESCRIPTION_MAX),
      path,
      files: counts.get(dir)!,
    });
  }
  return out;
}

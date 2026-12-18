import { createHash } from "node:crypto";
import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { crc32, makeZip, readZip, ZipError, type ZipLimits } from "../src/main/zip";
import {
  accountTakesTurn,
  applyCounts,
  applySteps,
  archiveEntryName,
  archiveFileName,
  ARCHIVE_MANIFEST,
  autoTitle,
  buildManifest,
  busyReason,
  canTaskTransition,
  CARRY_MAX,
  carryOverPrompt,
  checkArchive,
  checkProfileOp,
  checkRelPath,
  compareProfilePaths,
  diffFiles,
  employeeStatus,
  expectedAfterApply,
  hasNothingToLoad,
  HOME_FILES,
  inMediaRotation,
  inProfile,
  isDeletable,
  isRestorable,
  listSkills,
  loadTouched,
  makeHandle,
  manifestJson,
  mergeSync,
  parentDirs,
  parseTaskCode,
  pickLooseAccount,
  planApply,
  planSync,
  undoScope,
  profileGroup,
  PROFILE_FILE_MAX,
  PROFILE_FILES_MAX,
  PROFILE_OPS,
  PROFILE_TOTAL_MAX,
  PROFILE_WRITE_CHUNK,
  readSkillFrontMatter,
  resolveEmployeeRef,
  sameFiles,
  slugify,
  snapshotsToPrune,
  swapTrigger,
  freeTaskSlots,
  taskActions,
  taskParallelLimit,
  taskCode,
  taskEventText,
  TASK_PROMPT_MAX,
  unreferencedBlobs,
  validateDescription,
  validateEmployeeName,
  validateHandle,
  validateTaskInput,
  writePieces,
  type FileRef,
  type LocalEntry,
  type RemoteEntry,
} from "../src/shared/employee";
import type { Account, Quota } from "../src/shared/types";

// Build 4.0 P1 — the pure rules of “Nhân viên Muse”. Every case uses the values of its AC in docs/build-4.0/spec.md.

const sha = (s: string | Uint8Array) => createHash("sha256").update(s).digest("hex");
const ref = (path: string, content = path): FileRef => ({ path, sha256: sha(content), size: Buffer.byteLength(content) });
const NOW = Date.UTC(2026, 11, 4, 8, 0, 0);
const DAY = 24 * 60 * 60 * 1000;

describe("AC-EMP-01 name and handle", () => {
  it("“Biên kịch” gets the handle bien-kich; “biên KỊCH” is refused as taken; a taken handle gets -2, -3", () => {
    expect(validateEmployeeName("Biên kịch", [])).toEqual({ ok: true, value: "Biên kịch" });
    expect(makeHandle("Biên kịch", [])).toBe("bien-kich");
    expect(validateEmployeeName("biên KỊCH", ["Biên kịch"])).toEqual({ ok: false, reason: "Tên đã có" });
    expect(makeHandle("Biên kịch", ["bien-kich"])).toBe("bien-kich-2");
    expect(makeHandle("Biên kịch", ["bien-kich", "bien-kich-2"])).toBe("bien-kich-3");
  });

  it("compares names whatever the accent encoding and spacing, and lets an employee keep its own name", () => {
    expect(validateEmployeeName("Biên kịch".normalize("NFD"), ["Biên kịch"]).ok).toBe(false);
    expect(validateEmployeeName("  Biên   kịch ", ["Biên kịch"]).ok).toBe(false);
    expect(validateEmployeeName("BIÊN KỊCH", ["Biên kịch"], "Biên kịch")).toEqual({ ok: true, value: "BIÊN KỊCH" });
  });

  it("accepts 1–60 characters only", () => {
    expect(validateEmployeeName("", []).ok).toBe(false);
    expect(validateEmployeeName("   ", []).ok).toBe(false);
    expect(validateEmployeeName("x".repeat(60), []).ok).toBe(true);
    expect(validateEmployeeName("x".repeat(61), [])).toEqual({ ok: false, reason: "Tên tối đa 60 ký tự" });
    expect(validateEmployeeName("😀".repeat(60), []).ok).toBe(true); // characters, not UTF-16 units
    expect(validateEmployeeName("a\u0001b", []).ok).toBe(false);
    expect(validateEmployeeName("a\nb", [])).toEqual({ ok: true, value: "a b" }); // line breaks and runs of spaces become one space
    expect(validateEmployeeName(12, []).ok).toBe(false);
  });

  it("builds handles of 2–40 lower-case ASCII characters", () => {
    expect(slugify("Đỗ Đạt — Thiết kế #2")).toBe("do-dat-thiet-ke-2");
    expect(makeHandle("😀😀", [])).toBe("nhan-vien");
    expect(makeHandle("A", [])).toBe("nhan-vien");
    const long = makeHandle("x".repeat(60), []);
    expect(long).toBe("x".repeat(40));
    const second = makeHandle("x".repeat(60), [long]);
    expect(second).toBe(`${"x".repeat(38)}-2`);
    expect(second.length).toBe(40);
    expect(makeHandle("ab-", [])).toBe("ab");
  });

  it("validates a typed handle", () => {
    expect(validateHandle("bien-kich", [])).toEqual({ ok: true, value: "bien-kich" });
    for (const bad of ["a", "Bien", "biên", "-ab", "ab-", "a_b", "a b", "x".repeat(41), "", 5]) expect(validateHandle(bad, []).ok, String(bad)).toBe(false);
    expect(validateHandle("bien-kich", ["bien-kich"])).toEqual({ ok: false, reason: "Tên gọi đã có" });
    expect(validateHandle("bien-kich", ["bien-kich"], "bien-kich").ok).toBe(true);
  });

  it("finds an employee by id, then handle, then name", () => {
    const all = [
      { id: "em_1", handle: "bien-kich", name: "Biên kịch" },
      { id: "em_2", handle: "thiet-ke", name: "bien-kich" }, // a name equal to another's handle
    ];
    expect(resolveEmployeeRef("em_2", all)?.id).toBe("em_2");
    expect(resolveEmployeeRef("bien-kich", all)?.id).toBe("em_1"); // the handle wins over the name
    expect(resolveEmployeeRef("BIÊN kịch", all)?.id).toBe("em_1");
    expect(resolveEmployeeRef("Bien-Kich", all)?.id).toBe("em_1");
    expect(resolveEmployeeRef("em_9", all)).toBeNull();
    expect(resolveEmployeeRef("", all)).toBeNull();
    expect(resolveEmployeeRef(null, all)).toBeNull();
  });

  it("limits the description to 280 characters", () => {
    expect(validateDescription(undefined)).toEqual({ ok: true, value: "" });
    expect(validateDescription("x".repeat(280)).ok).toBe(true);
    expect(validateDescription("x".repeat(281)).ok).toBe(false);
  });
});

describe("AC-PRF-05 profile scope", () => {
  const OUTSIDE = ["workspace/user/a.txt", "../x", "/etc/passwd", "memory/../../x", "config/workspace-state.json"];

  it("never lets a path outside the profile be listed, read, written or deleted", () => {
    for (const p of OUTSIDE) {
      expect(inProfile(p), p).toBe(false);
      for (const op of PROFILE_OPS) expect(checkProfileOp(op, p).ok, `${op} ${p}`).toBe(false);
    }
  });

  it("refuses malformed paths before anything else", () => {
    for (const p of ["", "/IDENTITY.md", "memory\\a.md", "memory//a.md", "memory/./a.md", "memory/a.md/..", "memory/a\u0000.md", "memory/", `memory/${"a".repeat(510)}`, 7, null]) {
      expect(checkRelPath(p).ok, String(p)).toBe(false);
    }
    expect(checkRelPath(`memory/${"a".repeat(505)}`).ok).toBe(true); // 512 characters
  });

  it("puts each path in exactly one group, case-sensitively", () => {
    for (const f of HOME_FILES) expect(profileGroup(f)).toBe("home");
    expect(HOME_FILES).toHaveLength(8);
    expect(profileGroup("memory/2026-12-04.md")).toBe("memory");
    expect(profileGroup("memory/a/b/c.md")).toBe("memory");
    expect(profileGroup("workspace/custom-skills/x/SKILL.md")).toBe("skills");
    expect(profileGroup("config/skills.yaml")).toBe("config");
    expect(profileGroup("config/home.yaml")).toBe("config");
    for (const p of ["identity.md", "Memory/a.md", "memory", "workspace/custom-skills", "workspace/skills/x/SKILL.md", "config/other.yaml", "NOTES.md", "memoryx/a.md"]) expect(profileGroup(p), p).toBeNull();
  });

  it("allows each operation only where the profile needs it", () => {
    const ok = (op: (typeof PROFILE_OPS)[number], p: string) => expect(checkProfileOp(op, p).ok, `${op} ${p}`).toBe(true);
    const no = (op: (typeof PROFILE_OPS)[number], p: string) => expect(checkProfileOp(op, p).ok, `${op} ${p}`).toBe(false);
    ok("list", ".");
    ok("list", "memory");
    ok("list", "memory/a");
    ok("list", "workspace/custom-skills");
    ok("list", "config");
    no("list", "workspace");
    no("list", "workspace/user");
    ok("read", "IDENTITY.md");
    ok("read", "config/skills.yaml");
    no("read", "config/secrets.yaml");
    ok("write", "SOUL.md");
    ok("write", "memory/a.md");
    ok("write", "workspace/custom-skills/x/SKILL.md");
    no("write", "config/skills.yaml"); // settings are backed up, never written
    no("write", "NOTES.md");
    ok("delete", "memory/a.md");
    ok("delete", "workspace/custom-skills/x/ref/a.md");
    no("delete", "IDENTITY.md"); // home files are never deleted
    no("delete", "config/home.yaml");
    ok("mkdir", "memory");
    ok("mkdir", "workspace");
    ok("mkdir", "workspace/custom-skills");
    ok("mkdir", "workspace/custom-skills/x");
    no("mkdir", "workspace/user");
    no("mkdir", "config");
    ok("stat", "memory/a.md");
    ok("stat", "memory");
    ok("stat", "workspace");
    no("stat", "workspace/user");
    no("stat", "config/workspace-state.json");
    // There is no operation that removes a folder: Muse's delete on a folder takes everything under it.
    expect((PROFILE_OPS as readonly string[]).includes("rmdir")).toBe(false);
    expect(checkProfileOp("rmdir" as (typeof PROFILE_OPS)[number], "memory/old").ok).toBe(false);
    no("delete", "memory");
    no("delete", "workspace/custom-skills");
    expect(checkProfileOp("delete", "IDENTITY.md")).toEqual({ ok: false, reason: "Tệp nhà không bao giờ bị xoá" });
    expect(isRestorable("config/skills.yaml")).toBe(false);
    expect(isRestorable("MEMORY.md")).toBe(true);
    expect(isDeletable("MEMORY.md")).toBe(false);
    expect(isDeletable("memory/a.md")).toBe(true);
  });
});

describe("AC-PRF-03 / AC-PRF-04 what a sync reads", () => {
  const home: RemoteEntry[] = HOME_FILES.map((p) => ({ path: p, size: 100, mtime: 1000 }));
  const mem = (n: string, mtime = 1000, size = 50): RemoteEntry => ({ path: `memory/${n}`, size, mtime });
  const local = (r: RemoteEntry): LocalEntry => ({ ...r, sha256: sha(r.path) });

  it("reads the eight home files and only the memory file that changed", () => {
    const before = [...home, mem("2026-12-03.md"), mem("2026-12-04.md"), { path: "workspace/custom-skills/x/SKILL.md", size: 10, mtime: 5 }];
    const after = before.map((r) => (r.path === "memory/2026-12-04.md" ? { ...r, mtime: 2000, size: 60 } : r));
    const plan = planSync(after, before.map(local));
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.read.map((r) => r.path)).toEqual([...HOME_FILES, "memory/2026-12-04.md"]);
    expect(plan.read).toHaveLength(HOME_FILES.length + 1);
    expect(plan.keep.map((k) => k.path)).toEqual(["memory/2026-12-03.md", "workspace/custom-skills/x/SKILL.md"]);
    expect(plan.removed).toEqual([]);
  });

  it("re-reads a file whose size changed even when the time did not, and one Muse gives no time for", () => {
    const before = [mem("a.md"), mem("b.md")].map(local);
    const plan = planSync([mem("a.md", 1000, 51), { path: "memory/b.md", size: 50, mtime: null }], before);
    expect(plan.ok && plan.read.map((r) => r.path)).toEqual(["memory/a.md", "memory/b.md"]);
  });

  it("reports a file deleted on Muse as removed", () => {
    const plan = planSync([...home], [...home, mem("gone.md")].map(local));
    expect(plan.ok && plan.removed).toEqual(["memory/gone.md"]);
  });

  it("ignores everything outside the profile and skips a file above 4 MiB", () => {
    const plan = planSync([...home, { path: "workspace/user/a.txt", size: 5, mtime: 1 }, { path: "config/workspace-state.json", size: 5, mtime: 1 }, mem("big.bin", 1, PROFILE_FILE_MAX + 1), mem("edge.bin", 1, PROFILE_FILE_MAX)], []);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.read.map((r) => r.path)).toEqual([...HOME_FILES, "memory/edge.bin"]);
    expect(plan.skipped).toEqual([{ path: "memory/big.bin", size: PROFILE_FILE_MAX + 1, reason: "too_large" }]);
  });

  it("stops before reading when the profile exceeds 2 000 files or 64 MiB", () => {
    const many = Array.from({ length: PROFILE_FILES_MAX + 1 }, (_, i) => mem(`f${i}.md`));
    expect(planSync(many, []).ok).toBe(false);
    expect(planSync(many.slice(0, PROFILE_FILES_MAX), []).ok).toBe(true);
    const heavy = Array.from({ length: 17 }, (_, i) => mem(`h${i}.bin`, 1, PROFILE_FILE_MAX)); // 68 MiB
    expect(17 * PROFILE_FILE_MAX).toBeGreaterThan(PROFILE_TOTAL_MAX);
    expect(planSync(heavy, []).ok).toBe(false);
    expect(planSync(heavy.slice(0, 16), []).ok).toBe(true); // exactly 64 MiB
  });

  it("merges what was kept with what was read, and compares file sets by bytes", () => {
    const a = [ref("SOUL.md", "one"), ref("memory/a.md")].map((f) => ({ ...f, mtime: 1 }));
    const merged = mergeSync(a, [{ ...ref("SOUL.md", "two"), mtime: 2 }, { ...ref("IDENTITY.md"), mtime: 2 }]);
    expect(merged.map((f) => f.path)).toEqual(["IDENTITY.md", "SOUL.md", "memory/a.md"]);
    expect(merged.find((f) => f.path === "SOUL.md")!.sha256).toBe(sha("two"));
    expect(sameFiles(a, [...a].reverse())).toBe(true);
    expect(sameFiles(a, merged)).toBe(false);
    expect(diffFiles(a, merged)).toEqual({ added: ["IDENTITY.md"], changed: ["SOUL.md"], removed: [] });
    expect(["memory/b.md", "config/home.yaml", "TOOLS.md", "workspace/custom-skills/a/SKILL.md", "IDENTITY.md"].sort(compareProfilePaths)).toEqual(["IDENTITY.md", "TOOLS.md", "memory/b.md", "workspace/custom-skills/a/SKILL.md", "config/home.yaml"]);
  });
});

describe("AC-PRF-08 which snapshots are kept", () => {
  const dayOf = (t: number) => String(Math.floor(t / DAY));
  const snap = (id: string, createdAt: number, pinned = false) => ({ id, createdAt, pinned });

  it("keeps the 30 newest", () => {
    const snaps = Array.from({ length: 40 }, (_, i) => snap(`s${i}`, NOW - i * 60_000));
    expect(snapshotsToPrune(snaps, NOW, dayOf).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `s${30 + i}`).sort());
  });

  it("keeps one per day for 30 days beyond the 30 newest", () => {
    // Three a day for 20 days: the 30 newest cover ten days; each of the ten days before keeps its newest.
    const snaps = [];
    for (let d = 0; d < 20; d++) for (let k = 0; k < 3; k++) snaps.push(snap(`d${d}k${k}`, NOW - d * DAY - k * 3_600_000 - 1000));
    const pruned = new Set(snapshotsToPrune(snaps, NOW, dayOf));
    expect(pruned.size).toBe(20);
    for (let d = 10; d < 20; d++) {
      expect(pruned.has(`d${d}k0`)).toBe(false);
      expect(pruned.has(`d${d}k1`)).toBe(true);
      expect(pruned.has(`d${d}k2`)).toBe(true);
    }
  });

  it("drops what is older than 30 days and outside the 30 newest — unless a change of account points at it", () => {
    const recent = Array.from({ length: 30 }, (_, i) => snap(`r${i}`, NOW - i * 60_000));
    const old = [snap("old", NOW - 31 * DAY), snap("old-pinned", NOW - 200 * DAY, true)];
    expect(snapshotsToPrune([...recent, ...old], NOW, dayOf)).toEqual(["old"]);
  });

  it("finds the stored blobs nothing points at any more", () => {
    expect(unreferencedBlobs(["a", "b", "c"], ["b", "b", "d"])).toEqual(["a", "c"]);
  });
});

describe("AC-PRF-13 skills of an employee", () => {
  const files: Record<string, string> = {
    "workspace/custom-skills/viet-kich-ban/SKILL.md": "---\nname: Viết kịch bản\ndescription: \"Dựng dàn ý ba hồi cho video ngắn\"\n---\n# Nội dung",
    "workspace/custom-skills/viet-kich-ban/refs/mau.md": "x",
    "workspace/custom-skills/khong-ten/SKILL.md": "# Không có phần đầu",
    "workspace/custom-skills/ghi-chu/readme.md": "không phải skill",
    "workspace/custom-skills/loose.md": "x",
    "memory/a.md": "x",
  };
  const skills = listSkills(Object.keys(files), (p) => files[p] ?? null);

  it("lists the folders that hold SKILL.md, named from its front matter, else from the folder", () => {
    expect(skills).toEqual([
      { dir: "khong-ten", name: "khong-ten", description: "", path: "workspace/custom-skills/khong-ten/SKILL.md", files: 1 },
      { dir: "viet-kich-ban", name: "Viết kịch bản", description: "Dựng dàn ý ba hồi cho video ngắn", path: "workspace/custom-skills/viet-kich-ban/SKILL.md", files: 2 },
    ]);
  });

  it("reads quoted, block and CRLF front matter and ignores a file without it", () => {
    expect(readSkillFrontMatter("---\r\nname: 'A'\r\ndescription: >\r\n  dòng một\r\n  dòng hai\r\nother: x\r\n---\r\n")).toEqual({ name: "A", description: "dòng một dòng hai" });
    expect(readSkillFrontMatter("\uFEFF---\nname: B\n---")).toEqual({ name: "B", description: null });
    expect(readSkillFrontMatter("name: C")).toEqual({ name: null, description: null });
    expect(readSkillFrontMatter("---\nname: D\n")).toEqual({ name: null, description: null }); // never closed
  });
});

describe("AC-SWP-01 / AC-SWP-02 / AC-PRF-12 loading a profile onto an account", () => {
  const source = [...HOME_FILES.map((p) => ref(p, `nv:${p}`)), ref("memory/2026-12-04.md"), ref("memory/du-an/a.md"), ref("workspace/custom-skills/y/SKILL.md"), ref("config/skills.yaml")];
  const dest = [
    ref("SOUL.md", "khác"),
    ref("IDENTITY.md", "nv:IDENTITY.md"), // already identical
    ref("memory/cu.md"),
    ref("workspace/custom-skills/x/SKILL.md"),
    ref("config/home.yaml"),
  ];
  const destDirs = ["memory", "workspace", "workspace/custom-skills", "workspace/custom-skills/x"];

  it("Nạp thêm: overwrites what differs, keeps the account's own memory and skills", () => {
    const p = planApply({ source, dest, destDirs, mode: "merge" });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.writes.map((f) => f.path)).toContain("SOUL.md");
    expect(p.writes.find((f) => f.path === "SOUL.md")!.sha256).toBe(sha("nv:SOUL.md"));
    expect(p.same.map((f) => f.path)).toEqual(["IDENTITY.md"]);
    expect(p.deletes).toEqual([]);
    expect(p.kept).toEqual(["memory/cu.md", "workspace/custom-skills/x/SKILL.md"]);
    expect(applyCounts(p)).toEqual({ written: 10, deleted: 0, matched: 1, kept: 2 });
    // Every restorable file of the employee is on the account afterwards, with the employee's bytes.
    const after = new Map(expectedAfterApply({ source, dest, destDirs, mode: "merge" }).map((f) => [f.path, f.sha256]));
    for (const f of source.filter((s) => isRestorable(s.path))) expect(after.get(f.path)).toBe(f.sha256);
    expect(after.has("memory/cu.md")).toBe(true);
    expect(after.has("workspace/custom-skills/x/SKILL.md")).toBe(true);
  });

  it("Làm sạch rồi nạp: deletes the account's extra memory and skills and nothing else", () => {
    const p = planApply({ source, dest, destDirs, mode: "clean" });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.deletes).toEqual(["memory/cu.md", "workspace/custom-skills/x/SKILL.md"]);
    expect(p.kept).toEqual([]);
    const after = expectedAfterApply({ source, dest, destDirs, mode: "clean" });
    expect(after.map((f) => `${f.path}:${f.sha256}`)).toEqual(source.filter((f) => isRestorable(f.path)).sort((a, b) => compareProfilePaths(a.path, b.path)).map((f) => `${f.path}:${f.sha256}`));
  });

  it("AC-SWP-04 what “Hoàn tác” may put back is what the load could have changed — nothing it found identical or left alone", () => {
    // Nạp thêm: every file of the employee that differed or was new; the account's own memory and skill are not the load's.
    expect([...loadTouched(source, dest, "merge")].sort()).toEqual(
      source.filter((f) => isRestorable(f.path) && f.path !== "IDENTITY.md").map((f) => f.path).sort(),
    );
    // Làm sạch rồi nạp: the same, and the extra memory and skill files it deleted.
    expect([...loadTouched(source, dest, "clean")].sort()).toEqual(
      [...source.filter((f) => isRestorable(f.path) && f.path !== "IDENTITY.md").map((f) => f.path), "memory/cu.md", "workspace/custom-skills/x/SKILL.md"].sort(),
    );
    for (const mode of ["merge", "clean"] as const) {
      const t = loadTouched(source, dest, mode);
      expect(t.has("IDENTITY.md"), mode).toBe(false); // identical before the load: never written
      expect(t.has("config/home.yaml"), mode).toBe(false); // settings are backed up, never loaded
      expect(t.has("config/skills.yaml"), mode).toBe(false);
    }
    // A load that never had a source (it stopped before step ①) changed nothing.
    expect(loadTouched([], dest, "clean").size).toBe(2);
    expect(loadTouched([], dest, "merge").size).toBe(0);
  });

  it("AC-SWP-04 “Hoàn tác” puts back only what is still as the load left it; what was changed afterwards stays", () => {
    // After a “Làm sạch rồi nạp” that wrote and deleted everything: the employee's bytes everywhere, the two extras gone.
    const loaded = source.filter((f) => isRestorable(f.path));
    const scope = (current: typeof source, errorPath: string | null = null) => undoScope(source, dest, current, "clean", errorPath);
    const all = scope(loaded);
    expect([...all.restore].sort()).toEqual([...loadTouched(source, dest, "clean")].sort());
    expect(all.changed).toEqual([]);

    // Someone rewrote a memory file the load had added, and wrote a new file where the load had deleted one.
    const edited = [...loaded.filter((f) => f.path !== "memory/2026-12-04.md"), ref("memory/2026-12-04.md", "sửa sau"), ref("memory/cu.md", "viết lại sau")];
    const some = scope(edited);
    expect(some.changed).toEqual(["memory/2026-12-04.md", "memory/cu.md"]);
    expect(some.restore.has("memory/2026-12-04.md")).toBe(false);
    expect(some.restore.has("memory/cu.md")).toBe(false);
    expect(some.restore.has("SOUL.md")).toBe(true); // still the loaded bytes: the account's own are put back
    expect(some.restore.has("workspace/custom-skills/x/SKILL.md")).toBe(true); // still deleted: restored
    // The file the load itself said it could not get right is put back whatever it holds now.
    const named = scope(edited, "memory/2026-12-04.md");
    expect(named.restore.has("memory/2026-12-04.md")).toBe(true);
    expect(named.changed).toEqual(["memory/cu.md"]);

    // A load that stopped before it wrote anything: the account still equals its backup and there is nothing to do.
    expect(undoScope(source, dest, dest, "clean", null)).toEqual({ restore: new Set(), changed: [] });
    // A path the load never got to, where someone has put a file of their own meanwhile, is theirs.
    expect(undoScope(source, dest, [...dest, ref("memory/du-an/a.md", "người dùng tự tạo")], "merge", null)).toEqual({ restore: new Set(), changed: ["memory/du-an/a.md"] });
  });

  it("never plans a step outside the profile, on settings, or that deletes a home file", () => {
    for (const mode of ["merge", "clean"] as const) {
      const p = planApply({ source, dest: [...dest, ref("HEARTBEAT.md", "của đích"), ref("workspace/user/tai-lieu.pdf")], destDirs, mode });
      expect(p.ok).toBe(true);
      if (!p.ok) continue;
      for (const f of p.writes) expect(checkProfileOp("write", f.path).ok, f.path).toBe(true);
      for (const d of p.deletes) expect(checkProfileOp("delete", d).ok, d).toBe(true);
      for (const d of p.mkdirs) expect(checkProfileOp("mkdir", d).ok, d).toBe(true);
      for (const st of applySteps(p)) {
        if (st.kind === "write") expect(checkProfileOp("write", st.file.path).ok, st.file.path).toBe(true);
        else if (st.kind === "delete") expect(checkProfileOp("delete", st.path).ok, st.path).toBe(true);
        else expect(checkProfileOp("mkdir", st.dir).ok, st.dir).toBe(true);
      }
      const touched = [...p.writes.map((f) => f.path), ...p.deletes];
      expect(touched.some((x) => x.startsWith("config/") || x.startsWith("workspace/user/"))).toBe(false);
      expect(p.deletes.some((d) => profileGroup(d) === "home")).toBe(false);
    }
    // A home file the profile lacks stays on the account even in clean mode (it is overwritten only when the profile has it).
    const lacking = source.filter((f) => f.path !== "HEARTBEAT.md");
    const p = planApply({ source: lacking, dest: [ref("HEARTBEAT.md", "của đích")], destDirs: [], mode: "clean" });
    expect(p.ok && p.kept).toEqual(["HEARTBEAT.md"]);
    expect(p.ok && p.deletes).toEqual([]);
  });

  it("AC-SWP-05: creates new folders one level at a time, parents first", () => {
    const p = planApply({ source: [ref("memory/a/b/c.md"), ref("workspace/custom-skills/y/refs/r.md")], dest: [], destDirs: ["memory"], mode: "merge" });
    expect(p.ok && p.mkdirs).toEqual(["workspace", "memory/a", "workspace/custom-skills", "memory/a/b", "workspace/custom-skills/y", "workspace/custom-skills/y/refs"]);
    expect(parentDirs("memory/a/b/c.md")).toEqual(["memory", "memory/a", "memory/a/b"]);
  });

  it("a clean load deletes files only: folders left empty stay, whatever their depth", () => {
    const p = planApply({
      source: [ref("memory/giu/a.md")],
      dest: [ref("memory/cu/sau/x.md"), ref("memory/giu/b.md"), ref("workspace/custom-skills/x/SKILL.md")],
      destDirs: ["memory", "memory/cu", "memory/cu/sau", "memory/giu", "memory/trong", "workspace", "workspace/custom-skills", "workspace/custom-skills/x"],
      mode: "clean",
    });
    expect(p.ok && p.deletes).toEqual(["memory/cu/sau/x.md", "memory/giu/b.md", "workspace/custom-skills/x/SKILL.md"]);
    expect(p.ok && p.mkdirs).toEqual([]);
    if (!p.ok) return;
    expect("rmdirs" in p).toBe(false);
    expect(applySteps(p).every((st) => st.kind === "write" || st.kind === "delete")).toBe(true);
    for (const st of applySteps(p)) if (st.kind === "delete") expect(isDeletable(st.path), st.path).toBe(true);
  });

  it("AC-SWP-05: steps run parents first — a new folder appears with the first file written into it, else with a placeholder that is removed at the end; extras are deleted last", () => {
    const p = planApply({
      source: [ref("SOUL.md"), ref("memory/a/b/c.md"), ref("memory/a/top.md"), ref("workspace/custom-skills/y/refs/r.md")],
      dest: [ref("memory/cu.md")],
      destDirs: ["memory"],
      mode: "clean",
    });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    const line = (st: ReturnType<typeof applySteps>[number]) => (st.kind === "write" ? `write ${st.file.path}${st.makeParent ? " +parent" : ""}` : st.kind === "delete" ? `delete ${st.path}` : `${st.kind} ${st.dir}`);
    expect(applySteps(p).map(line)).toEqual([
      "mkdir workspace",
      "write memory/a/top.md +parent",
      "mkdir workspace/custom-skills",
      "write memory/a/b/c.md +parent",
      "mkdir workspace/custom-skills/y",
      "write workspace/custom-skills/y/refs/r.md +parent",
      "write SOUL.md",
      "unkeep workspace/custom-skills/y",
      "unkeep workspace/custom-skills",
      "unkeep workspace",
      "delete memory/cu.md",
    ]);
    // Every folder a step relies on exists when the step runs: at most one level is ever missing.
    const have = new Set(["memory"]);
    for (const st of applySteps(p)) {
      const need = st.kind === "write" ? parentDirs(st.file.path) : st.kind === "mkdir" ? parentDirs(`${st.dir}/x`) : [];
      const missing = need.filter((d) => !have.has(d));
      expect(missing.length, line(st)).toBeLessThanOrEqual(st.kind === "write" && !st.makeParent ? 0 : 1);
      for (const d of missing) have.add(d);
    }
  });

  it("a file standing where a new folder must be is deleted first in a clean load, and stops a merge", () => {
    const input = { source: [ref("memory/du-an/a.md")], dest: [ref("memory/du-an")], destDirs: ["memory"] };
    const clean = planApply({ ...input, mode: "clean" });
    expect(clean.ok).toBe(true);
    if (!clean.ok) return;
    expect(applySteps(clean).map((st) => st.kind)).toEqual(["delete", "write"]);
    expect(planApply({ ...input, mode: "merge" })).toMatchObject({ ok: false, reason: "Trên tài khoản đích có tệp trùng tên với thư mục cần tạo", path: "memory/du-an" });
    // The other way round: a folder where a file must be written is never removed, so the plan stops.
    expect(planApply({ source: [ref("memory/x")], dest: [], destDirs: ["memory", "memory/x"], mode: "clean" })).toMatchObject({ ok: false, reason: "Trên tài khoản đích có thư mục trùng tên với tệp cần ghi", path: "memory/x" });
    expect(planApply({ source: [ref("memory/x"), ref("memory/x/y.md")], dest: [], destDirs: ["memory"], mode: "merge" })).toMatchObject({ ok: false, reason: "Hồ sơ có tệp trùng tên với thư mục", path: "memory/x" });
  });

  it("refuses a source path outside the profile and a file the account could not have backed up", () => {
    expect(planApply({ source: [ref("workspace/user/a.txt")], dest: [], destDirs: [], mode: "merge" })).toMatchObject({ ok: false, path: "workspace/user/a.txt" });
    expect(planApply({ source: [ref("memory/big.bin")], dest: [], destDirs: [], protect: ["memory/big.bin"], mode: "clean" })).toMatchObject({ ok: false, path: "memory/big.bin" });
    const ok = planApply({ source: [ref("memory/a.md")], dest: [], destDirs: ["memory"], protect: ["memory/big.bin"], mode: "clean" });
    expect(ok.ok && ok.deletes).toEqual([]); // a protected file is never deleted either
    expect(ok.ok && ok.kept).toEqual(["memory/big.bin"]);
    expect(hasNothingToLoad([ref("config/skills.yaml")])).toBe(true);
    expect(hasNothingToLoad([ref("SOUL.md")])).toBe(false);
  });

  it("AC-SWP-05: files above 256 KiB go up in pieces, the first overwriting and the rest appending", () => {
    expect(PROFILE_WRITE_CHUNK).toBe(256 * 1024);
    expect(writePieces(0)).toEqual([{ offset: 0, length: 0, append: false }]);
    expect(writePieces(256 * 1024)).toEqual([{ offset: 0, length: 262144, append: false }]);
    expect(writePieces(600 * 1024)).toEqual([
      { offset: 0, length: 262144, append: false },
      { offset: 262144, length: 262144, append: true },
      { offset: 524288, length: 90112, append: true },
    ]);
    const pieces = writePieces(PROFILE_FILE_MAX);
    expect(pieces).toHaveLength(16);
    expect(pieces.reduce((s, p) => s + p.length, 0)).toBe(PROFILE_FILE_MAX);
    expect(() => writePieces(-1)).toThrow();
  });
});

describe("AC-SWP-09 / AC-SWP-10 / AC-TSK-05 accounts", () => {
  const exhausted: Quota = { usedPercent: 100, additional: null, readAt: NOW - 1000, resetAt: NOW + DAY };
  const fine: Quota = { usedPercent: 20, additional: null, readAt: NOW - 1000, resetAt: NOW + DAY };
  const acc = (id: string, state: Account["state"], patch: Partial<Pick<Account, "alias" | "quota" | "lastActiveAt">> = {}) => ({ id, alias: patch.alias ?? id, state, quota: patch.quota ?? null, lastActiveAt: patch.lastActiveAt ?? null });

  it("only a lost sign-in or an exhausted quota suggests a change of account", () => {
    expect(swapTrigger(acc("a", "needs_login"), NOW)).toBe("needs_login");
    expect(swapTrigger(acc("a", "limit_reached"), NOW)).toBe("limit_reached");
    expect(swapTrigger(acc("a", "ready", { quota: exhausted }), NOW)).toBe("limit_reached");
    for (const s of ["checkpoint", "paused", "cooling_down", "proxy_error", "takeover", "logging_in", "new", "ready", "busy"] as const) expect(swapTrigger(acc("a", s, { quota: fine }), NOW), s).toBeNull();
    expect(swapTrigger(acc("a", "checkpoint", { quota: exhausted }), NOW)).toBeNull(); // a security check always wins
  });

  it("picks the loose account that is ready, unattached and not out of quota — idle longest, then by name", () => {
    const accounts = [
      acc("a1", "ready", { alias: "Mây", lastActiveAt: NOW - 1000 }),
      acc("a2", "ready", { alias: "Gió", lastActiveAt: NOW - 9000 }),
      acc("a3", "ready", { alias: "Nắng", lastActiveAt: NOW - 99_000 }), // attached
      acc("a4", "busy", { alias: "Mưa", lastActiveAt: NOW - 99_000 }), // not ready
      acc("a5", "ready", { alias: "Sương", lastActiveAt: NOW - 99_000, quota: exhausted }),
      acc("a6", "needs_login", { alias: "Trăng" }),
    ];
    const attached = new Set(["a3"]);
    expect(pickLooseAccount(accounts, attached, NOW)?.id).toBe("a2");
    expect(pickLooseAccount([...accounts, acc("a7", "ready", { alias: "Zeta" }), acc("a8", "ready", { alias: "An" })], attached, NOW)?.id).toBe("a8"); // never used first, then name
    expect(pickLooseAccount(accounts.filter((a) => a.id !== "a1" && a.id !== "a2"), attached, NOW)).toBeNull();
    expect(pickLooseAccount([], new Set(), NOW)).toBeNull();
  });

  it("says whether the employee's account can be handed a turn now", () => {
    expect(accountTakesTurn(acc("a", "ready"), NOW)).toBe(true);
    expect(accountTakesTurn(acc("a", "busy", { quota: fine }), NOW)).toBe(true);
    for (const s of ["needs_login", "limit_reached", "proxy_error", "paused", "checkpoint", "cooling_down", "takeover"] as const) expect(accountTakesTurn(acc("a", s), NOW), s).toBe(false);
    expect(accountTakesTurn(acc("a", "ready", { quota: exhausted }), NOW)).toBe(false);
    expect(accountTakesTurn(null, NOW)).toBe(false);
  });
});

describe("AC-ROT-01 / AC-ROT-02 automatic image/video work", () => {
  it("a loose account is always in the rotation; a staffed one only when ticked and its employee is free", () => {
    expect(inMediaRotation({ staffed: false, mediaWhenStaffed: false, employeeBusy: false })).toBe(true);
    expect(inMediaRotation({ staffed: false, mediaWhenStaffed: false, employeeBusy: true })).toBe(true);
    expect(inMediaRotation({ staffed: true, mediaWhenStaffed: false, employeeBusy: false })).toBe(false);
    expect(inMediaRotation({ staffed: true, mediaWhenStaffed: true, employeeBusy: false })).toBe(true);
    expect(inMediaRotation({ staffed: true, mediaWhenStaffed: true, employeeBusy: true })).toBe(false);
  });
});

describe("AC-TSK-01 task code and title", () => {
  it("numbers tasks V-0001, V-0002… and reads a code back", () => {
    expect(taskCode(1)).toBe("V-0001");
    expect(taskCode(2)).toBe("V-0002");
    expect(taskCode(12345)).toBe("V-12345");
    expect(() => taskCode(0)).toThrow();
    expect(parseTaskCode("V-0001")).toBe(1);
    expect(parseTaskCode(" v-12 ")).toBe(12);
    for (const bad of ["V-0", "V-", "12", "V-1e3", "V--1", "X-1", "V-12345678901", null, 5]) expect(parseTaskCode(bad), String(bad)).toBeNull();
  });

  it("takes 1–32 000 characters; without a title uses the first line, at most 80 characters", () => {
    expect(validateTaskInput({ prompt: "   " }).ok).toBe(false);
    expect(validateTaskInput({ prompt: "x".repeat(TASK_PROMPT_MAX) }).ok).toBe(true);
    expect(validateTaskInput({ prompt: "x".repeat(TASK_PROMPT_MAX + 1) }).ok).toBe(false);
    const r = validateTaskInput({ prompt: "\n  Viết kịch bản 30 giây   về cà phê  \nChi tiết: …" });
    expect(r).toEqual({ ok: true, value: { prompt: "Viết kịch bản 30 giây   về cà phê  \nChi tiết: …", title: "Viết kịch bản 30 giây về cà phê" } });
    const long = autoTitle("y".repeat(200));
    expect([...long]).toHaveLength(80);
    expect(long.endsWith("…")).toBe(true);
    expect(validateTaskInput({ prompt: "a", title: "  Tiêu đề\nriêng " })).toEqual({ ok: true, value: { prompt: "a", title: "Tiêu đề riêng" } });
    expect(validateTaskInput({ prompt: "a", title: "t".repeat(120) }).ok).toBe(true);
    expect(validateTaskInput({ prompt: "a", title: "t".repeat(121) })).toEqual({ ok: false, reason: "Tiêu đề tối đa 120 ký tự" });
    expect(validateTaskInput({ prompt: "a", title: 3 }).ok).toBe(false);
  });

  it("moves between states only as the spec allows", () => {
    expect(canTaskTransition("queued", "running")).toBe(true);
    expect(canTaskTransition("running", "waiting_account")).toBe(true);
    expect(canTaskTransition("waiting_account", "queued")).toBe(true);
    expect(canTaskTransition("done", "queued")).toBe(true); // a follow-up
    expect(canTaskTransition("failed", "queued")).toBe(true); // "Chạy lại"
    expect(canTaskTransition("failed", "running")).toBe(false); // never straight back to running
    expect(canTaskTransition("done", "cancelled")).toBe(false);
    expect(canTaskTransition("waiting_account", "running")).toBe(false);
    expect(taskActions("done")).toEqual(["reply"]);
    expect(taskActions("running")).toEqual(["cancel"]);
    expect(taskActions("failed")).toEqual(["rerun"]);
  });
});

describe("AC-TSK-02 how many tasks an employee works on at once", () => {
  it("is what its account runs at once, 1–20, and 10 when the account says nothing", () => {
    expect([1, 5, 10, 20].map((n) => taskParallelLimit(n))).toEqual([1, 5, 10, 20]);
    expect(taskParallelLimit(25)).toBe(20);
    expect(taskParallelLimit(0)).toBe(1);
    expect(taskParallelLimit(-3)).toBe(1);
    expect(taskParallelLimit(7.9)).toBe(7);
    expect([undefined, null, Number.NaN].map((n) => taskParallelLimit(n))).toEqual([10, 10, 10]);
  });

  it("leaves as many places as are not running, never fewer than none", () => {
    expect(freeTaskSlots(10, 0)).toBe(10);
    expect(freeTaskSlots(10, 4)).toBe(6);
    expect(freeTaskSlots(10, 10)).toBe(0);
    expect(freeTaskSlots(4, 9)).toBe(0); // the number was lowered while nine were running
    expect(freeTaskSlots(1, 0)).toBe(1);
    expect(freeTaskSlots(20, 5)).toBe(15);
    expect(freeTaskSlots(undefined, 3)).toBe(7);
  });
});

describe("AC-TSK-08 a follow-up after a change of account", () => {
  it("carries the first request and the latest answer, at most 6 000 characters", () => {
    const r = carryOverPrompt({ request: "Viết kịch bản 30 giây", answer: "Đây là kịch bản…", message: "Rút còn 15 giây" });
    expect(r.carried).toBe(true);
    expect(r.prompt).toContain("Viết kịch bản 30 giây");
    expect(r.prompt).toContain("Đây là kịch bản…");
    expect(r.prompt.endsWith("Rút còn 15 giây")).toBe(true);
    const big = carryOverPrompt({ request: "r".repeat(9000), answer: "a".repeat(50_000), message: "tiếp" });
    expect(big.summaryChars).toBe(CARRY_MAX);
    expect((big.prompt.match(/r/g) ?? []).length).toBeLessThanOrEqual(2000 + 20);
    expect([...big.prompt].length).toBeLessThanOrEqual(TASK_PROMPT_MAX);
  });

  it("drops the summary rather than exceed the 32 000-character limit", () => {
    const tight = carryOverPrompt({ request: "r".repeat(3000), answer: "a".repeat(3000), message: "m".repeat(TASK_PROMPT_MAX - 300) });
    expect(tight).toEqual({ prompt: "m".repeat(TASK_PROMPT_MAX - 300), carried: false, summaryChars: 0 });
    const some = carryOverPrompt({ request: "r".repeat(3000), answer: "a".repeat(3000), message: "m".repeat(TASK_PROMPT_MAX - 2000) });
    expect(some.carried).toBe(true);
    expect([...some.prompt].length).toBeLessThanOrEqual(TASK_PROMPT_MAX);
    expect(carryOverPrompt({ request: "x", answer: null, message: "tiếp" }).prompt).not.toContain("Latest answer");
  });
});

describe("AC-TSK-04 lines of a task's log", () => {
  it("names who asked, and hides account names from readers without the staff permission", () => {
    expect(taskEventText("assigned", {}, "vi")).toBe("Giao việc · Trong app");
    expect(taskEventText("assigned", { by: "Claude" }, "en")).toBe("Assigned · Claude");
    expect(taskEventText("started", { account: "Mây" }, "vi")).toBe("Đã bắt đầu trên tài khoản Mây");
    expect(taskEventText("started", { account: "Mây" }, "vi", { showAccounts: false })).toBe("Đã bắt đầu");
    expect(taskEventText("account_changed", { from: "Mây", to: "Gió" }, "vi")).toBe("Đổi tài khoản: Mây → Gió");
    expect(taskEventText("account_changed", { from: "Mây", to: "Gió" }, "en", { showAccounts: false })).toBe("Account changed");
    expect(taskEventText("failed", { reason: "Đã gửi nhưng chưa lấy được kết quả" }, "en")).toBe("Failed: Sent, but the result could not be retrieved");
    expect(taskEventText("synced", { changed: 3 }, "en")).toBe("Backed up (3 files changed)");
    expect(taskEventText("synced", { changed: 1 }, "en")).toBe("Backed up (1 file changed)");
    expect(taskEventText("new_conversation", {}, "vi")).toBe("Tiếp tục ở hội thoại mới vì đã đổi tài khoản");
  });
});

describe("employee status (spec §1.2)", () => {
  it("shows what holds the employee, else that it needs an account, else that it is free", () => {
    const base = { accountId: "a", swapping: false, syncing: false, working: false };
    expect(employeeStatus(base)).toBe("idle");
    expect(employeeStatus({ ...base, accountId: null })).toBe("needs_account");
    expect(employeeStatus({ ...base, working: true })).toBe("working");
    expect(employeeStatus({ ...base, working: true, syncing: true })).toBe("syncing");
    expect(employeeStatus({ ...base, working: true, syncing: true, swapping: true, accountId: null })).toBe("swapping");
    expect(busyReason(base)).toBeNull();
    expect(busyReason({ ...base, working: true })).toMatch(/đang làm/);
  });
});

// ---------------------------------------------------------------------------------------------------------- ZIP

const LIMITS: ZipLimits = { maxEntries: 100, maxFileBytes: 1024 * 1024, maxTotalBytes: 4 * 1024 * 1024 };

/** A ZIP built by hand so tests can set the method, flags and declared sizes the reader must distrust. */
function rawZip(entries: { name: string; data: Uint8Array; method?: 0 | 8; flags?: number; declaredSize?: number; crc?: number; rawName?: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = e.rawName ?? Buffer.from(e.name, "utf8");
    const method = e.method ?? 0;
    const body = method === 8 ? deflateRawSync(e.data) : Buffer.from(e.data);
    const crc = e.crc ?? crc32(e.data);
    const size = e.declaredSize ?? e.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(e.flags ?? 0x0800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    parts.push(local, name, body);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(20, 4);
    c.writeUInt16LE(20, 6);
    c.writeUInt16LE(e.flags ?? 0x0800, 8);
    c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc, 16);
    c.writeUInt32LE(body.length, 20);
    c.writeUInt32LE(size, 24);
    c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += 30 + name.length + body.length;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(cdSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

describe("ZIP reader (AC-PRF-10)", () => {
  const text = Buffer.from("xin chào 😀\r\n".repeat(200));

  it("reads back what the writer wrote, and deflated entries from other tools", () => {
    const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i));
    const z = makeZip([{ name: "a.txt", data: text }, { name: "thư mục/tệp.bin", data: all }, { name: "empty", data: new Uint8Array() }]);
    const back = readZip(z, LIMITS);
    expect(back.map((e) => e.name)).toEqual(["a.txt", "thư mục/tệp.bin", "empty"]);
    expect(back[0].data.equals(text)).toBe(true);
    expect(back[1].data.equals(all)).toBe(true);
    expect(back[2].data.length).toBe(0);
    const d = readZip(rawZip([{ name: "files/", data: new Uint8Array() }, { name: "files/a.txt", data: text, method: 8 }]), LIMITS);
    expect(d[0]).toMatchObject({ name: "files/", dir: true });
    expect(d[1].data.equals(text)).toBe(true);
  });

  it("refuses names that could leave the folder", () => {
    for (const name of ["../x", "files/../../x", "/etc/passwd", "C:/x", "a\\b", "files//a", "./a"]) {
      expect(() => readZip(rawZip([{ name, data: text }]), LIMITS), name).toThrow(ZipError);
    }
    expect(() => readZip(rawZip([{ name: "x", data: text, rawName: Buffer.from([0x66, 0xff, 0xfe]) }]), LIMITS)).toThrow(ZipError);
    expect(() => readZip(rawZip([{ name: "a", data: text }, { name: "a", data: text }]), LIMITS)).toThrow(ZipError);
  });

  it("refuses a file that unpacks larger than it declares or than the limits", () => {
    const bomb = Buffer.alloc(900_000); // deflates to about 1 KiB
    expect(() => readZip(rawZip([{ name: "b", data: bomb, method: 8, declaredSize: 10 }]), LIMITS)).toThrow(ZipError);
    expect(() => readZip(rawZip([{ name: "b", data: Buffer.alloc(LIMITS.maxFileBytes + 1), method: 8 }]), LIMITS)).toThrow(/quá lớn/);
    const five = Array.from({ length: 5 }, (_, i) => ({ name: `f${i}`, data: Buffer.alloc(900_000), method: 8 as const }));
    expect(() => readZip(rawZip(five), LIMITS)).toThrow(/quá lớn khi giải nén/);
    expect(readZip(rawZip(five.slice(0, 4)), LIMITS)).toHaveLength(4);
    expect(() => readZip(rawZip(Array.from({ length: 101 }, (_, i) => ({ name: `n${i}`, data: new Uint8Array() }))), LIMITS)).toThrow(/quá nhiều mục/);
  });

  it("refuses encrypted, unsupported, corrupted and truncated archives", () => {
    expect(() => readZip(rawZip([{ name: "a", data: text, flags: 0x0801 }]), LIMITS)).toThrow(/mật khẩu/);
    expect(() => readZip(rawZip([{ name: "a", data: text, crc: 1 }]), LIMITS)).toThrow(ZipError);
    expect(() => readZip(rawZip([{ name: "a", data: text, method: 8, crc: 1 }]), LIMITS)).toThrow(ZipError);
    const good = rawZip([{ name: "a", data: text }]);
    const lzma = Buffer.from(good);
    lzma.writeUInt16LE(14, good.length - 22 - (46 + 1) + 10); // method field of the only central record
    expect(() => readZip(lzma, LIMITS)).toThrow(/kiểu nén/);
    expect(() => readZip(good.subarray(0, good.length - 5), LIMITS)).toThrow(ZipError);
    expect(() => readZip(Buffer.from("không phải zip"), LIMITS)).toThrow(ZipError);
    const z64 = Buffer.from(good);
    z64.writeUInt16LE(0xffff, good.length - 22 + 8);
    z64.writeUInt16LE(0xffff, good.length - 22 + 10);
    expect(() => readZip(z64, LIMITS)).toThrow(/ZIP64/);
  });
});

describe("AC-PRF-09 / AC-PRF-10 the employee package", () => {
  const content: Record<string, string> = {
    "IDENTITY.md": "# Biên kịch\nTên: Mai 🎬\r\n",
    "SOUL.md": "",
    "memory/2026-12-04.md": "Hôm nay viết ba kịch bản.",
    "workspace/custom-skills/viet-kich-ban/SKILL.md": "---\nname: Viết kịch bản\n---\n",
    "config/skills.yaml": "skills: []\n",
  };
  const files = Object.entries(content).map(([p, c]) => ref(p, c));
  const at = new Date(2026, 11, 4, 9, 5).getTime();
  const manifest = buildManifest({ name: "Biên kịch", handle: "bien-kich", description: "Viết kịch bản video ngắn" }, files, at);
  const pack = (m: unknown, extra: { name: string; data: Uint8Array }[] = [], omit: string[] = []) =>
    makeZip([
      { name: ARCHIVE_MANIFEST, data: Buffer.from(typeof m === "string" ? m : JSON.stringify(m)) },
      ...Object.entries(content).filter(([p]) => !omit.includes(p)).map(([p, c]) => ({ name: archiveEntryName(p), data: Buffer.from(c) })),
      ...extra,
    ]);
  const check = (zip: Buffer) => {
    const entries = readZip(zip, { maxEntries: 5000, maxFileBytes: PROFILE_FILE_MAX, maxTotalBytes: PROFILE_TOTAL_MAX + 4 * 1024 * 1024 });
    const m = entries.find((e) => e.name === ARCHIVE_MANIFEST);
    return { entries, result: checkArchive(entries.map((e) => ({ name: e.name, size: e.data.length })), m ? m.data.toString("utf8") : null) };
  };

  it("is named <handle>-<yyyymmdd-hhmm>.zip and says only what an employee is — no account, key or proxy", () => {
    expect(archiveFileName("bien-kich", at)).toBe("bien-kich-20261204-0905.zip");
    expect(Object.keys(manifest).sort()).toEqual(["app", "description", "exportedAt", "files", "format", "handle", "name"]);
    expect(manifest.format).toBe(1);
    expect(manifest.files.map((f) => Object.keys(f).sort())).toEqual(manifest.files.map(() => ["path", "sha256", "size"]));
    expect(manifestJson(manifest)).not.toMatch(/account|alias|cookie|proxy|token|password|secret/i);
    // Only profile files are listed, even if the caller passes more.
    expect(buildManifest({ name: "A", handle: null, description: "" }, [ref("workspace/user/a.txt"), ref("SOUL.md")], at).files.map((f) => f.path)).toEqual(["SOUL.md"]);
  });

  it("unpacks to files whose hashes match the list", () => {
    const { entries, result } = check(pack(manifestJson(manifest)));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.manifest.name).toBe("Biên kịch");
    expect(result.files.map((f) => f.path)).toEqual(["IDENTITY.md", "SOUL.md", "memory/2026-12-04.md", "workspace/custom-skills/viet-kich-ban/SKILL.md", "config/skills.yaml"]);
    for (const f of result.files) {
      const e = entries.find((x) => x.name === f.entry)!;
      expect(sha(e.data), f.path).toBe(f.sha256);
      expect(e.data.toString("utf8")).toBe(content[f.path]);
    }
  });

  it("refuses a package without employee.json, of another format, or that is not JSON", () => {
    expect(checkArchive([{ name: "files/SOUL.md", size: 0 }], null)).toEqual({ ok: false, reason: "Gói không có employee.json" });
    expect(check(pack({ ...manifest, format: 2 })).result.ok).toBe(false);
    expect(check(pack("{")).result.ok).toBe(false);
    expect(check(pack({ ...manifest, name: "" })).result.ok).toBe(false);
    expect(check(pack({ ...manifest, files: "x" })).result.ok).toBe(false);
  });

  it("refuses files outside the profile, undeclared entries, missing files and wrong sizes", () => {
    const outside = { ...manifest, files: [...manifest.files, ref("workspace/user/a.txt", "x")] };
    expect(check(pack(outside, [{ name: "files/workspace/user/a.txt", data: Buffer.from("x") }])).result).toMatchObject({ ok: false, reason: "Gói có tệp ngoài hồ sơ nhân viên: workspace/user/a.txt" });
    expect(check(pack(manifest, [{ name: "files/memory/extra.md", data: Buffer.from("x") }])).result.ok).toBe(false);
    expect(check(pack(manifest, [{ name: "readme.txt", data: Buffer.from("x") }])).result.ok).toBe(false);
    expect(check(pack(manifest, [], ["SOUL.md"])).result).toMatchObject({ ok: false, reason: "Gói thiếu tệp: SOUL.md" });
    const wrongSize = { ...manifest, files: manifest.files.map((f) => (f.path === "SOUL.md" ? { ...f, size: 3 } : f)) };
    expect(check(pack(wrongSize)).result.ok).toBe(false);
    const escape = { ...manifest, files: [...manifest.files, { path: "memory/../../x", sha256: sha("x"), size: 1 }] };
    expect(check(pack(escape)).result.ok).toBe(false);
    // An entry named with `..` never reaches the package check: the ZIP reader refuses it.
    expect(() => readZip(rawZip([{ name: "employee.json", data: Buffer.from("{}") }, { name: "files/../x", data: Buffer.from("x") }]), LIMITS)).toThrow(ZipError);
  });

  it("refuses bad hashes in the list, duplicates and anything above the limits", () => {
    const withFile = (f: unknown) => ({ ...manifest, files: [...manifest.files, f] });
    expect(check(pack(withFile({ path: "memory/x.md", sha256: "abc", size: 1 }))).result.ok).toBe(false);
    expect(check(pack(withFile({ path: "memory/x.md", sha256: sha("x"), size: -1 }))).result.ok).toBe(false);
    expect(check(pack(withFile({ path: "memory/x.md", sha256: sha("x"), size: PROFILE_FILE_MAX + 1 }))).result.ok).toBe(false);
    expect(check(pack(withFile(manifest.files[0]))).result.ok).toBe(false);
    const tooMany = { ...manifest, files: Array.from({ length: PROFILE_FILES_MAX + 1 }, (_, i) => ({ path: `memory/f${i}.md`, sha256: sha("x"), size: 1 })) };
    expect(checkArchive([], JSON.stringify(tooMany)).ok).toBe(false);
    const tooHeavy = { ...manifest, files: Array.from({ length: 17 }, (_, i) => ({ path: `memory/h${i}.bin`, sha256: sha("x"), size: PROFILE_FILE_MAX })) };
    expect(checkArchive([], JSON.stringify(tooHeavy)).ok).toBe(false);
  });

  it("accepts folder entries added by an ordinary ZIP tool", () => {
    const { result } = check(pack(manifestJson(manifest), [{ name: "files/", data: new Uint8Array() }, { name: "files/memory/", data: new Uint8Array() }]));
    expect(result.ok).toBe(true);
  });
});

describe("S2a — a card shows a Markdown file as plain lines", () => {
  it("drops the marks and keeps the words", async () => {
    const { plainPreview } = await import("../src/shared/employee/text");
    const md = ["---", "name: Biên kịch", "---", "# Biên kịch", "", "", "Tôi viết **kịch bản ngắn** cho _video_ 30 giây, xem [mẫu](https://example.com/a_b).", "", "- Giọng: `gần gũi`", "* [x] Ngôn ngữ: tiếng Việt", "> ghi chú", "```ts", "const a = 1;", "```", "---", "snake_case_name và 2 * 3 * 4 giữ nguyên", ""].join("\r\n");
    expect(plainPreview("\uFEFF" + md)).toBe(["Biên kịch", "", "Tôi viết kịch bản ngắn cho video 30 giây, xem mẫu.", "", "• Giọng: gần gũi", "• Ngôn ngữ: tiếng Việt", "ghi chú", "const a = 1;", "snake_case_name và 2 * 3 * 4 giữ nguyên"].join("\n"));
    expect(plainPreview("")).toBe("");
    expect(plainPreview("chữ thường")).toBe("chữ thường");
  });
});

describe("AC-TSK-06 a turn of a task in the queue", () => {
  it("is recognised by its request id, which leads back to the task's code", async () => {
    const { isTaskTurnRequest, taskCodeOfTurnRequest, taskTurnRequestId } = await import("../src/shared/employee/tasks");
    const id = taskTurnRequestId(7, 2, "abc-123");
    expect(id).toBe("staff-turn:7-2-abc-123");
    expect(isTaskTurnRequest(id)).toBe(true);
    expect(taskCodeOfTurnRequest(id)).toBe("V-0007");
    expect(taskCodeOfTurnRequest(taskTurnRequestId(12345, 1, "x"))).toBe("V-12345");
    // Ids of the window and of the API never look like one; a damaged id names no task.
    for (const other of [null, undefined, "", "api:k1:abc", "9f2c-uuid", "staff-turn:", "staff-turn:0-1-x", "staff-turn:x-1-y", "staff-turn:7"]) expect(taskCodeOfTurnRequest(other)).toBeNull();
    expect(isTaskTurnRequest("api:k1:staff-turn:7-1-x")).toBe(false);
  });

  it("is never offered a re-send, another account or a copy — only what does not send it again", async () => {
    const { allowedActions } = await import("../src/shared/jobMachine");
    const turn = { taskTurn: true };
    expect(allowedActions("queued", turn)).toEqual(["cancel", "prioritize"]);
    expect(allowedActions("failed", { ...turn, errorClass: "UNKNOWN" })).toEqual([]);
    expect(allowedActions("cancelled", turn)).toEqual([]);
    expect(allowedActions("completed", turn)).toEqual([]);
    expect(allowedActions("needs_review", { ...turn, remoteRef: "ref" })).toEqual(["importFromHistory", "dismiss"]);
    expect(allowedActions("needs_review", turn)).toEqual(["dismiss"]);
    expect(allowedActions("generating", turn)).toEqual(["stopWaiting"]);
    expect(allowedActions("retry_wait", turn)).toEqual(["retryNow", "cancel"]);
    // An ordinary job keeps every action it had.
    expect(allowedActions("queued")).toEqual(["cancel", "changeAccount", "prioritize"]);
    expect(allowedActions("failed", { errorClass: "UNKNOWN" })).toEqual(["retry", "editResend"]);
    expect(allowedActions("needs_review", { remoteRef: "ref" })).toEqual(["importFromHistory", "resend", "dismiss"]);
    expect(allowedActions("completed")).toEqual(["recreate"]);
    expect(allowedActions("cancelled")).toEqual(["resend"]);
  });
});

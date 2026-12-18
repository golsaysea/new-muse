import { beforeEach, describe, expect, it } from "vitest";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import { FAKE_READ_NOTE, FakeMuseFs } from "../src/main/adapter/fakeMuseFs";
import type { HttpChannel } from "../src/main/adapter/muse/httpChannel";
import { sha256Hex } from "../src/main/employee/blobs";
import { MuseFiles, MuseFilesError } from "../src/main/employee/museFiles";
import { applySteps, HOME_FILES, planApply, PROFILE_WRITE_CHUNK, type FileRef } from "../src/shared/employee";
import { KEEP_NAME, PFS_B64_MAX, profileRawPath, runProfileFs } from "../src/shared/gateway/profileFs";

// Build 4.0 P3 — the file calls of one Muse account: the bridge that runs in the channel page
// (shared/gateway/profileFs.ts), the main-process class on top of it (main/employee/museFiles.ts) and the fake Muse
// file service they are tested against (main/adapter/fakeMuseFs.ts), which behaves as the lab measured Muse.

const ACC = "acc-pfs";
let fs: FakeMuseFs;
let ch: FakeHttpChannel;
let mf: MuseFiles;
const live = () => new AbortController().signal;
const bytesOf = (s: string) => new Uint8Array(Buffer.from(s, "utf8"));
const ref = (path: string, data: Uint8Array | string): FileRef => {
  const b = typeof data === "string" ? bytesOf(data) : data;
  return { path, sha256: sha256Hex(b), size: b.length };
};
/** Deterministic bytes that are not valid UTF-8 and differ from block to block. */
const noise = (n: number) => {
  const out = new Uint8Array(n);
  let x = 0x9e3779b9;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
};
const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    if (e instanceof MuseFilesError) return e;
    throw e;
  }
  throw new Error("expected a MuseFilesError");
};

beforeEach(() => {
  FakeHttpChannel.museFs.clear();
  fs = FakeHttpChannel.fsOf(ACC);
  ch = new FakeHttpChannel(ACC, {});
  mf = new MuseFiles(ch, { retryDelaysMs: [0, 0] });
});

const OUTSIDE = ["workspace/user/a.txt", "../x", "/etc/passwd", "memory/../../x", "config/workspace-state.json"];

describe("AC-PRF-05 — nothing outside the profile reaches Muse", () => {
  it("the bridge in the channel page refuses every operation on the five paths of the AC before any request", async () => {
    for (const path of OUTSIDE) {
      for (const op of ["list", "stat", "write", "delete", "mkdir", "unkeep"]) {
        const r = await runProfileFs(fs.json, op, { path, b64: "", append: false });
        expect(r, `${op} ${path}`).toMatchObject({ ok: false, code: "refused", status: null });
      }
      expect(profileRawPath(path), path).toBeNull();
    }
    expect(fs.calls).toEqual([]);
  });

  it("the bridge refuses an unknown operation, a folder as a file, a settings write and a home-file delete", async () => {
    expect(await runProfileFs(fs.json, "rename", { path: "memory/a.md" })).toMatchObject({ code: "refused" });
    expect(await runProfileFs(fs.json, "read", { path: "SOUL.md" })).toMatchObject({ code: "refused" }); // contents never travel through `pfs`
    expect(await runProfileFs(fs.json, "write", { path: "config/skills.yaml", b64: "" })).toMatchObject({ code: "refused" });
    expect(await runProfileFs(fs.json, "write", { path: "memory", b64: "" })).toMatchObject({ code: "refused" });
    expect(await runProfileFs(fs.json, "delete", { path: "SOUL.md" })).toMatchObject({ code: "refused" });
    expect(await runProfileFs(fs.json, "delete", { path: "memory" })).toMatchObject({ code: "refused" });
    expect(await runProfileFs(fs.json, "mkdir", { path: "workspace/user" })).toMatchObject({ code: "refused" });
    expect(await runProfileFs(fs.json, "list", { path: "workspace" })).toMatchObject({ code: "refused" });
    expect(fs.calls).toEqual([]);
  });

  it("the bridge refuses write data that is not base64 or is larger than one 256 KiB piece", async () => {
    expect(await runProfileFs(fs.json, "write", { path: "memory/a.md", b64: "not base64!" })).toMatchObject({ code: "refused" });
    expect(await runProfileFs(fs.json, "write", { path: "memory/a.md", b64: "abc" })).toMatchObject({ code: "refused" });
    expect(await runProfileFs(fs.json, "write", { path: "memory/a.md", b64: "A".repeat(PFS_B64_MAX + 4) })).toMatchObject({ code: "refused" });
    expect(await runProfileFs(fs.json, "write", { path: "memory/a.md" })).toMatchObject({ code: "refused" });
    expect(fs.calls).toEqual([]);
  });

  it("the main process refuses the same paths without opening the channel", async () => {
    for (const path of OUTSIDE) {
      expect((await code(mf.read(path, live()))).code, path).toBe("refused");
      expect((await code(mf.write(path, bytesOf("x"), live()))).code, path).toBe("refused");
      expect((await code(mf.remove(path, live()))).code, path).toBe("refused");
      expect((await code(mf.list(path, live()))).code, path).toBe("refused");
      expect((await code(mf.mkdir(path, live()))).code, path).toBe("refused");
    }
    expect((await code(mf.write("config/home.yaml", bytesOf("x"), live()))).code).toBe("refused");
    expect((await code(mf.remove("IDENTITY.md", live()))).code).toBe("refused");
    expect(fs.calls).toEqual([]);
    expect(ch.cfg.connects ?? 0).toBe(0);
  });

  it("the channel's byte read refuses a path outside the profile too", async () => {
    await ch.connect();
    for (const path of OUTSIDE) await expect(ch.profileRead(path, 1000, live())).rejects.toThrow();
    expect(fs.called("raw")).toEqual([]);
  });
});

describe("AC-PRF-02 — contents come through the exact-byte route only", () => {
  it("a home file is read byte for byte although the old read route inserts a note", async () => {
    const soul = "# SOUL\r\nTôi là Biên kịch — viết kịch bản ngắn. 🎬\r\n";
    fs.seed("SOUL.md", soul);
    // The fake behaves as measured: the read route would hand back something else.
    expect(((await fs.json("POST", "/fs/read", { path: "SOUL.md" }, 1)).data as { content: string }).content).toBe(FAKE_READ_NOTE + soul);
    fs.calls.length = 0;

    const got = await mf.read("SOUL.md", live());
    expect(sha256Hex(got)).toBe(sha256Hex(bytesOf(soul)));
    expect(fs.called("read")).toEqual([]);
    expect(fs.called("raw")).toEqual(["SOUL.md"]);
  });

  it("every kind of content survives: Vietnamese, emoji, CRLF, an empty file, all 256 byte values, odd names", async () => {
    const all = new Uint8Array(256).map((_, i) => i);
    const samples: [string, Uint8Array][] = [
      ["IDENTITY.md", bytesOf("Tên: Biên kịch\nGiọng: ấm, chậm rãi\n")],
      ["MEMORY.md", new Uint8Array(0)],
      ["memory/2026-12-04.md", bytesOf("dòng 1\r\ndòng 2\r\n🎬✍️\r\n")],
      ["memory/bank/tất cả byte.bin", all],
      ["workspace/custom-skills/viết kịch bản/SKILL.md", bytesOf("---\nname: Viết kịch bản\n---\n")],
      ["memory/a&b+c#d?e.md", bytesOf("ký tự lạ trong tên")],
      ["config/skills.yaml", bytesOf("skills: []\n")],
    ];
    for (const [p, b] of samples) fs.seed(p, b);
    for (const [p, b] of samples) {
      const got = await mf.read(p, live());
      expect(got.length, p).toBe(b.length);
      expect(sha256Hex(got), p).toBe(sha256Hex(b));
    }
    expect(fs.called("read")).toEqual([]);
  });

  it("a missing file is reported as not found, without retries", async () => {
    const e = await code(mf.read("memory/none.md", live()));
    expect(e).toMatchObject({ code: "not_found", path: "memory/none.md", status: 404 });
    expect(fs.called("raw")).toEqual(["memory/none.md"]);
  });

  it("a read that gets no answer is asked again; three silences give a clear error", async () => {
    fs.seed("memory/a.md", "alpha");
    fs.faults.push({ route: "raw", path: "memory/a.md", status: null, times: 2 });
    expect(Buffer.from(await mf.read("memory/a.md", live())).toString()).toBe("alpha");
    expect(fs.called("raw")).toHaveLength(3);

    fs.faults.push({ route: "raw", path: "memory/a.md", status: null, times: 3 });
    expect((await code(mf.read("memory/a.md", live()))).code).toBe("channel");
  });

  it("readEach hands over every file and stops at the first failure", async () => {
    for (let i = 0; i < 6; i++) fs.seed(`memory/f${i}.md`, `file ${i}`);
    const seen = new Map<string, string>();
    const paths = [0, 1, 2, 3, 4, 5].map((i) => `memory/f${i}.md`);
    await mf.readEach(paths, live(), (p, b) => void seen.set(p, Buffer.from(b).toString()));
    expect([...seen.keys()].sort()).toEqual(paths);
    expect(seen.get("memory/f3.md")).toBe("file 3");

    fs.calls.length = 0;
    fs.drop("memory/f1.md");
    const e = await code(mf.readEach(paths, live(), () => undefined));
    expect(e).toMatchObject({ code: "not_found", path: "memory/f1.md" });
    expect(fs.called("raw").length).toBeLessThan(paths.length); // the rest was not read
  });
});

describe("AC-PRF-01 (listing half) — what an account holds of a profile", () => {
  it("lists the eight home files, memory and skills at any depth and the two settings files, and nothing else", async () => {
    for (const f of HOME_FILES) fs.seed(f, `# ${f}\n`);
    fs.seed("memory/2026-12-01.md", "a").seed("memory/2026-12-02.md", "b").seed("memory/bank/world.md", "c").seed("memory/bank/deep/er/x.md", "d").seed("memory/trống.md", "");
    fs.seed("workspace/custom-skills/viet-kich-ban/SKILL.md", "s1").seed("workspace/custom-skills/dung-phim/SKILL.md", "s2").seed("workspace/custom-skills/dung-phim/scripts/cut.py", "print(1)");
    fs.seed("config/skills.yaml", "x").seed("config/home.yaml", "y");
    // Not part of a profile:
    fs.seed("config/workspace-state.json", "{}").seed("config/secrets.yaml", "k: v").seed("workspace/user/riêng.txt", "mine").seed("workspace/skills/builtin/SKILL.md", "b").seed("README.md", "r").seed("sessions/s1.json", "{}");
    fs.mkdirp("memory/empty-folder");

    const t = await mf.tree(live());
    expect(t.files.map((f) => f.path).sort()).toEqual(
      [
        ...HOME_FILES,
        "config/home.yaml",
        "config/skills.yaml",
        "memory/2026-12-01.md",
        "memory/2026-12-02.md",
        "memory/bank/deep/er/x.md",
        "memory/bank/world.md",
        "memory/trống.md",
        "workspace/custom-skills/dung-phim/SKILL.md",
        "workspace/custom-skills/dung-phim/scripts/cut.py",
        "workspace/custom-skills/viet-kich-ban/SKILL.md",
      ].sort(),
    );
    expect(t.files.find((f) => f.path === "memory/trống.md")).toMatchObject({ size: 0 });
    expect(t.files.every((f) => typeof f.mtime === "number" && f.mtime > 0)).toBe(true);
    expect(t.dirs).toEqual(expect.arrayContaining(["memory", "memory/bank", "memory/bank/deep", "memory/bank/deep/er", "memory/empty-folder", "workspace", "workspace/custom-skills", "workspace/custom-skills/dung-phim/scripts"]));
    expect(t.dirs).not.toContain("workspace/user");
    expect(t.skipped).toEqual([]);
    // The user's own workspace is never listed, and nothing is read or changed by a listing.
    expect(fs.called("list")).not.toContain("workspace");
    expect(fs.called("list")).not.toContain("workspace/user");
    expect(fs.calls.every((c) => c.route === "list")).toBe(true);
  });

  it("an account with no profile folders yet lists as empty", async () => {
    const t = await mf.tree(live());
    expect(t).toEqual({ files: [], dirs: [], keeps: [], skipped: [] });
    expect(fs.called("list")).toEqual(["."]);
  });

  it("a name the app cannot address is reported as skipped, never read; the app's own placeholder is reported apart", async () => {
    fs.seed("memory/ok.md", "x").seed("memory/a\\b.md", "y").seed(`memory/new/${KEEP_NAME}`, "new-muse\n");
    const t = await mf.tree(live());
    expect(t.files.map((f) => f.path)).toEqual(["memory/ok.md"]);
    expect(t.skipped).toEqual([{ path: "memory/a\\b.md", size: 1, reason: "bad_name" }]);
    expect(t.keeps).toEqual(["memory/new"]);
  });
});

describe("AC-SWP-05 — writing: pieces of at most 256 KiB, folders one level at a time, proof by reading back", () => {
  it("a small file is one overwrite and one read-back", async () => {
    fs.seed("SOUL.md", "cũ");
    fs.calls.length = 0;
    await mf.write("SOUL.md", bytesOf("mới — 🎬\r\n"), live());
    expect(fs.text("SOUL.md")).toBe("mới — 🎬\r\n");
    expect(fs.calls.map((c) => c.route)).toEqual(["write", "raw"]);
    expect(fs.calls[0].body).toMatchObject({ overwrite: true, append: false, create_parent: false });
  });

  it("an empty file is written as one empty overwrite and reads back empty", async () => {
    fs.seed("MEMORY.md", "something");
    await mf.write("MEMORY.md", new Uint8Array(0), live());
    expect(fs.get("MEMORY.md")).toHaveLength(0);
  });

  it("a 700 KiB file goes up as 256 + 256 + 188 KiB: first piece replaces, the rest are added, bytes identical", async () => {
    const data = noise(700 * 1024);
    fs.mkdirp("memory").seed("memory/big.bin", "old contents that must disappear");
    fs.calls.length = 0;
    await mf.write("memory/big.bin", data, live());

    const writes = fs.calls.filter((c) => c.route === "write");
    expect(writes.map((w) => Buffer.from(String(w.body!.data_base64), "base64").length)).toEqual([262144, 262144, 192512]);
    expect(writes.map((w) => [w.body!.overwrite, w.body!.append])).toEqual([[true, false], [false, true], [false, true]]);
    expect(fs.maxWrite).toBe(PROFILE_WRITE_CHUNK);
    expect(fs.get("memory/big.bin")).toHaveLength(data.length);
    expect(sha256Hex(fs.get("memory/big.bin")!)).toBe(sha256Hex(data));
    expect(fs.called("raw")).toEqual(["memory/big.bin"]);
  });

  it("exactly 256 KiB is one piece; one byte more is two", async () => {
    fs.mkdirp("memory");
    await mf.write("memory/a.bin", noise(PROFILE_WRITE_CHUNK), live());
    await mf.write("memory/b.bin", noise(PROFILE_WRITE_CHUNK + 1), live());
    expect(fs.called("write")).toEqual(["memory/a.bin", "memory/b.bin", "memory/b.bin"]);
  });

  it("a file above 4 MiB is refused before anything is sent", async () => {
    const e = await code(mf.write("memory/huge.bin", new Uint8Array(4 * 1024 * 1024 + 1), live()));
    expect(e.code).toBe("limit");
    expect(fs.calls).toEqual([]);
  });

  it("a piece whose answer is lost after Muse applied it does not end up twice in the file", async () => {
    const data = noise(600 * 1024);
    fs.mkdirp("memory");
    // The second piece is added on Muse, then the socket closes before the answer arrives.
    fs.faults.push({ route: "write", path: "memory/big.bin", lost: true, applied: true, skip: 1 });
    await mf.write("memory/big.bin", data, live());
    expect(fs.get("memory/big.bin")).toHaveLength(data.length);
    expect(sha256Hex(fs.get("memory/big.bin")!)).toBe(sha256Hex(data));
    // Started again from the first piece: 2 pieces sent, then all 3.
    expect(fs.called("write")).toHaveLength(5);
    expect(ch.cfg.connects).toBe(2);
  });

  it("a write that timed out but did take effect is accepted on the strength of the read-back alone", async () => {
    fs.mkdirp("memory");
    fs.faults.push({ route: "write", path: "memory/a.md", status: null, applied: true });
    await mf.write("memory/a.md", bytesOf("đã ghi"), live());
    expect(fs.text("memory/a.md")).toBe("đã ghi");
    expect(fs.called("write")).toHaveLength(1);
  });

  it("a write that timed out and did not take effect is sent again", async () => {
    fs.mkdirp("memory");
    fs.faults.push({ route: "write", path: "memory/a.md", status: null });
    await mf.write("memory/a.md", bytesOf("lần hai"), live());
    expect(fs.text("memory/a.md")).toBe("lần hai");
    expect(fs.called("write")).toHaveLength(2);
  });

  it("a gateway error three times in a row fails with the status, and the old file is still there", async () => {
    fs.seed("memory/a.md", "bản cũ");
    fs.faults.push({ route: "write", path: "memory/a.md", status: 502, times: 3 });
    const e = await code(mf.write("memory/a.md", bytesOf("bản mới"), live()));
    expect(e).toMatchObject({ code: "muse", status: 502, path: "memory/a.md" });
    expect(fs.text("memory/a.md")).toBe("bản cũ");
  });

  it("a refusal from Muse is not retried", async () => {
    fs.mkdirp("memory");
    fs.faults.push({ route: "write", path: "memory/a.md", status: 403, times: 9 });
    const e = await code(mf.write("memory/a.md", bytesOf("x"), live()));
    expect(e).toMatchObject({ code: "muse", status: 403 });
    expect(fs.called("write")).toHaveLength(1);
  });

  it("what Muse holds after the write is not what was written → mismatch, never success", async () => {
    // A channel that says "written" and keeps the old bytes.
    fs.seed("SOUL.md", "bản cũ");
    const liar = new Proxy(ch, {
      get(target, prop, recv) {
        if (prop === "profileFs") return async (op: string, args: Record<string, unknown>) => (op === "write" ? { ok: true, status: 200, code: "ok", message: null } : target.profileFs(op as never, args));
        const v = Reflect.get(target, prop, recv);
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as unknown as HttpChannel;
    const e = await code(new MuseFiles(liar, { retryDelaysMs: [0, 0] }).write("SOUL.md", bytesOf("bản mới"), live()));
    expect(e).toMatchObject({ code: "mismatch", path: "SOUL.md" });
    expect(fs.text("SOUL.md")).toBe("bản cũ");
  });

  it("a write into a missing folder without permission to create it says so and creates nothing", async () => {
    const e = await code(mf.write("memory/new/a.md", bytesOf("x"), live()));
    expect(e).toMatchObject({ code: "conflict", path: "memory/new/a.md" });
    expect(fs.folders()).toEqual([]);
  });

  it("makeParent creates exactly one level; two missing levels are refused by the page before Muse is asked to write", async () => {
    fs.mkdirp("memory");
    await mf.write("memory/new/a.md", bytesOf("x"), live(), { makeParent: true });
    expect(fs.isDir("memory/new")).toBe(true);
    expect(fs.text("memory/new/a.md")).toBe("x");

    fs.calls.length = 0;
    const e = await code(mf.write("memory/p/q/a.md", bytesOf("x"), live(), { makeParent: true }));
    expect(e.code).toBe("conflict");
    expect(fs.called("write")).toEqual([]); // the 502 of two missing levels is never provoked
    expect(fs.isDir("memory/p")).toBe(false);
  });

  it("mkdir makes one folder with the app's placeholder, says when it was already there, and never two levels", async () => {
    fs.mkdirp("memory");
    expect(await mf.mkdir("memory/bank", live())).toBe(true);
    expect(fs.isDir("memory/bank")).toBe(true);
    expect(fs.text(`memory/bank/${KEEP_NAME}`)).toBe("new-muse\n");
    expect(await mf.mkdir("memory/bank", live())).toBe(false);
    expect((await code(mf.mkdir("memory/x/y", live()))).code).toBe("conflict");
    expect(fs.isDir("memory/x")).toBe(false);

    fs.seed("memory/note", "a file");
    expect((await code(mf.mkdir("memory/note", live()))).code).toBe("conflict");
  });

  it("unkeep removes only the app's placeholder; a different file under that name stays", async () => {
    fs.mkdirp("memory");
    await mf.mkdir("memory/bank", live());
    expect(await mf.unkeep("memory/bank", live())).toBe(true);
    expect(fs.paths()).toEqual([]);
    expect(fs.isDir("memory/bank")).toBe(true);
    expect(await mf.unkeep("memory/bank", live())).toBe(true); // nothing to remove is fine

    fs.seed(`memory/other/${KEEP_NAME}`, "the user's own file with that name");
    expect(await mf.unkeep("memory/other", live())).toBe(false);
    expect(fs.paths()).toEqual([`memory/other/${KEEP_NAME}`]);
    expect(await mf.sweep(["memory/bank", "memory/other"], live())).toEqual(["memory/other"]);
  });
});

describe("deleting — files only, never a folder", () => {
  it("removes a memory file, says when it was already gone", async () => {
    fs.seed("memory/a.md", "x").seed("memory/b.md", "y");
    expect(await mf.remove("memory/a.md", live())).toBe(true);
    expect(await mf.remove("memory/a.md", live())).toBe(false);
    expect(fs.paths()).toEqual(["memory/b.md"]);
  });

  it("a folder is never sent to Muse's delete, even when it is asked for by a deletable path", async () => {
    fs.seed("memory/bank/world.md", "x").seed("workspace/custom-skills/s/SKILL.md", "y");
    expect((await code(mf.remove("memory/bank", live()))).code).toBe("conflict");
    expect((await code(mf.remove("workspace/custom-skills/s", live()))).code).toBe("conflict");
    expect(fs.called("delete")).toEqual([]);
    expect(fs.dirDeletes).toEqual([]);
    expect(fs.paths()).toEqual(["memory/bank/world.md", "workspace/custom-skills/s/SKILL.md"]);
  });
});

describe("AC-SWP-01/02/05 — carrying out a plan against the account", () => {
  const profile = () => {
    const files: [string, Uint8Array][] = [
      ["IDENTITY.md", bytesOf("Tên: Biên kịch\n")],
      ["SOUL.md", bytesOf("Giọng của nhân viên\n")],
      ["memory/2026-12-04.md", bytesOf("hôm nay\n")],
      ["memory/bank/deep/er/x.md", bytesOf("sâu ba tầng\n")],
      ["memory/big.bin", noise(300 * 1024)],
      ["workspace/custom-skills/viet-kich-ban/SKILL.md", bytesOf("---\nname: Viết kịch bản\n---\n")],
      ["workspace/custom-skills/viet-kich-ban/refs/mau.md", bytesOf("mẫu\n")],
    ];
    return { refs: files.map(([p, b]) => ref(p, b)), bytes: new Map(files) };
  };
  const seedDest = () => {
    fs.seed("SOUL.md", "Giọng của tài khoản đích\n").seed("USER.md", "Chủ tài khoản đích\n").seed("memory/cu.md", "ghi nhớ cũ\n").seed("workspace/custom-skills/x/SKILL.md", "skill x\n");
    fs.seed("workspace/user/riêng.txt", "của người dùng\n").seed("config/home.yaml", "home: 1\n").seed("config/workspace-state.json", "{}");
  };
  const destState = async () => {
    const t = await mf.tree(live());
    const dest: FileRef[] = [];
    for (const f of t.files) dest.push(ref(f.path, await mf.read(f.path, live())));
    return { dest, destDirs: t.dirs };
  };

  it("Nạp thêm: the employee's files are on the account byte for byte, what the account had is still there", async () => {
    seedDest();
    const p = profile();
    const plan = planApply({ source: p.refs, ...(await destState()), mode: "merge" });
    if (!plan.ok) throw new Error(plan.reason);
    fs.calls.length = 0;
    const seen: string[] = [];
    const res = await mf.apply(applySteps(plan), (f) => p.bytes.get(f.path)!, live(), (_d, _t, s) => s && seen.push(s.kind));

    for (const f of p.refs) expect(sha256Hex(fs.get(f.path)!), f.path).toBe(f.sha256);
    expect(fs.text("memory/cu.md")).toBe("ghi nhớ cũ\n");
    expect(fs.text("workspace/custom-skills/x/SKILL.md")).toBe("skill x\n");
    expect(fs.text("USER.md")).toBe("Chủ tài khoản đích\n");
    expect(fs.text("workspace/user/riêng.txt")).toBe("của người dùng\n");
    expect(fs.text("config/home.yaml")).toBe("home: 1\n");
    expect(res).toEqual({ written: 7, deleted: 0, leftKeeps: [] });
    expect(fs.called("delete").filter((d) => !d.endsWith(KEEP_NAME))).toEqual([]);
    expect(fs.dirDeletes).toEqual([]);
    expect(fs.paths().some((x) => x.endsWith(KEEP_NAME))).toBe(false); // placeholders are gone again
    expect(fs.maxWrite).toBeLessThanOrEqual(PROFILE_WRITE_CHUNK);
    // No request ever touched a path outside the profile.
    const touched = fs.calls.map((c) => c.path);
    expect(touched.some((x) => x.startsWith("workspace/user") || x.startsWith("config/"))).toBe(false);
    // Folders appeared one level at a time: no write was answered 502 (two missing levels).
    expect(fs.isDir("memory/bank/deep/er")).toBe(true);
    expect(seen).toContain("mkdir");
  });

  it("Làm sạch rồi nạp: extra memory and skill files are deleted, home files and everything outside the profile stay", async () => {
    seedDest();
    const p = profile();
    const plan = planApply({ source: p.refs, ...(await destState()), mode: "clean" });
    if (!plan.ok) throw new Error(plan.reason);
    const res = await mf.apply(applySteps(plan), (f) => p.bytes.get(f.path)!, live());

    expect(res).toMatchObject({ written: 7, deleted: 2 });
    expect(fs.get("memory/cu.md")).toBeUndefined();
    expect(fs.get("workspace/custom-skills/x/SKILL.md")).toBeUndefined();
    expect(fs.text("USER.md")).toBe("Chủ tài khoản đích\n"); // a home file the profile lacks is never deleted
    expect(fs.text("workspace/user/riêng.txt")).toBe("của người dùng\n");
    expect(fs.text("config/home.yaml")).toBe("home: 1\n");
    expect(fs.text("config/workspace-state.json")).toBe("{}");
    expect(fs.dirDeletes).toEqual([]);
    const restorable = fs.paths().filter((x) => !x.startsWith("workspace/user") && !x.startsWith("config/"));
    expect(restorable.sort()).toEqual([...p.refs.map((f) => f.path), "USER.md"].sort());
  });

  it("a run that stops halfway names the file and has deleted nothing yet", async () => {
    seedDest();
    const p = profile();
    const plan = planApply({ source: p.refs, ...(await destState()), mode: "clean" });
    if (!plan.ok) throw new Error(plan.reason);
    fs.faults.push({ route: "write", path: "memory/big.bin", status: 500, times: 9 });
    const e = await code(mf.apply(applySteps(plan), (f) => p.bytes.get(f.path)!, live()));
    expect(e).toMatchObject({ code: "muse", path: "memory/big.bin", status: 500 });
    expect(fs.text("memory/cu.md")).toBe("ghi nhớ cũ\n"); // extras are deleted last
    expect(fs.text("workspace/custom-skills/x/SKILL.md")).toBe("skill x\n");
  });

  it("a damaged local copy is never loaded onto an account", async () => {
    fs.seed("SOUL.md", "đích");
    const good = ref("SOUL.md", "bản đúng");
    const e = await code(mf.apply([{ kind: "write", file: good, makeParent: false }], () => bytesOf("bản hỏng"), live()));
    expect(e).toMatchObject({ code: "mismatch", path: "SOUL.md" });
    expect(fs.text("SOUL.md")).toBe("đích");
    expect(fs.called("write")).toEqual([]);
  });
});

describe("the channel underneath", () => {
  it("connects on first use and once only", async () => {
    fs.seed("memory/a.md", "x").seed("memory/b.md", "y");
    await mf.read("memory/a.md", live());
    await mf.read("memory/b.md", live());
    await mf.list("memory", live());
    expect(ch.cfg.connects).toBe(1);
  });

  it("a socket that Muse closed is reopened and the call repeated", async () => {
    fs.seed("memory/a.md", "x");
    await mf.list("memory", live());
    fs.faults.push({ route: "list", path: "memory", lost: true });
    expect((await mf.list("memory", live()))!.map((e) => e.name)).toEqual(["a.md"]);
    expect(ch.cfg.connects).toBe(2);

    ch.cfg.serverDrop = true; // dropped without the app noticing
    expect(Buffer.from(await mf.read("memory/a.md", live())).toString()).toBe("x");
    expect(ch.cfg.connects).toBe(3);
  });

  it("an account that must sign in again says so, and is not retried", async () => {
    ch.cfg.script = [{ phase: "connect", error: "needs_login" }];
    const e = await code(mf.list(".", live()));
    expect(e).toMatchObject({ code: "channel", reason: "needs_login" });
    expect(ch.cfg.connects).toBe(1);
    expect(fs.calls).toEqual([]);
  });

  it("a cancelled run stops before the next request", async () => {
    fs.seed("memory/a.md", "x");
    const ac = new AbortController();
    ac.abort();
    expect((await code(mf.read("memory/a.md", ac.signal))).code).toBe("cancelled");
    expect((await code(mf.write("memory/a.md", bytesOf("y"), ac.signal))).code).toBe("cancelled");
    expect((await code(mf.tree(ac.signal))).code).toBe("cancelled");
    expect(fs.calls).toEqual([]);
    expect(fs.text("memory/a.md")).toBe("x");
  });
});

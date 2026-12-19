import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeHttpChannel } from "../src/main/adapter/fakeGateway";
import { CommandError } from "../src/main/commandError";
import { GroupService } from "../src/main/employee/groups";
import { StaffIpc } from "../src/main/employee/ipc";
import {
  buildGroupParticipants,
  computeGroupMindMapLayout,
  parseControlDirectives,
  pickNextSpeaker,
  stripControlDirectives,
  teamMemoryPath,
  type EmployeeView,
  type Group,
  type GroupMessage,
  type GroupParticipant,
  type GroupSession,
} from "../src/shared/employee";
import { COMMANDS } from "../src/shared/ipc";
import { seedAccounts } from "./helpers";
import { makeStaffHarness, type StaffHarness } from "./staffHarness";

describe("shared group orchestration helpers", () => {
  const emp = (id: string, name: string, handle: string, accountId: string | null = "acc_1") => ({
    id,
    name,
    handle,
    avatar: 1,
    description: "",
    accountId,
  });

  const grp1: Group = {
    id: "grp_1",
    name: "Kịch bản",
    description: "Viết kịch bản",
    leaderId: "e1",
    memberIds: ["e1", "e2"],
    sharedNotes: "",
    createdAt: 1,
    updatedAt: 1,
    rev: 1,
  };
  const grp2: Group = {
    id: "grp_2",
    name: "Thiết kế",
    description: "Dựng hình",
    leaderId: "e3",
    memberIds: ["e3", "e4"],
    sharedNotes: "",
    createdAt: 1,
    updatedAt: 1,
    rev: 1,
  };
  const allEmployees = [
    emp("e1", "Linh", "linh"),
    emp("e2", "An", "an"),
    emp("e3", "Vy", "vy"),
    emp("e4", "Minh", "minh"),
  ];

  it("builds unique participants for single-group and cross-group leader vs all modes", () => {
    const single = buildGroupParticipants([grp1, grp2], allEmployees, {
      scope: "group",
      groupIds: ["grp_1"],
      primaryGroupId: "grp_1",
      crossMode: "leaders",
    });
    expect(single.map((p) => [p.handle, p.isLeader])).toEqual([
      ["linh", true],
      ["an", false],
    ]);

    const crossLeaders = buildGroupParticipants([grp1, grp2], allEmployees, {
      scope: "cross",
      groupIds: ["grp_1", "grp_2"],
      primaryGroupId: "grp_1",
      crossMode: "leaders",
    });
    expect(crossLeaders.map((p) => p.handle)).toEqual(["linh", "vy"]);

    const crossAll = buildGroupParticipants([grp1, grp2], allEmployees, {
      scope: "cross",
      groupIds: ["grp_1", "grp_2"],
      primaryGroupId: "grp_1",
      crossMode: "all",
    });
    expect(crossAll.map((p) => p.handle)).toEqual(["linh", "an", "vy", "minh"]);
  });

  it("parses and strips leader control directives and routes turns cleanly", () => {
    const participants: GroupParticipant[] = buildGroupParticipants([grp1], allEmployees, {
      scope: "group",
      groupIds: ["grp_1"],
      primaryGroupId: "grp_1",
      crossMode: "leaders",
    });
    const parsed = parseControlDirectives("Tôi giao phần hook cho @an.\n【点名下一位：@an】", participants);
    expect(parsed.explicitNextId).toBe("e2");
    expect(parsed.doneRequested).toBe(false);
    expect(stripControlDirectives("Nội dung chính\n\n【点名下一位：@an】\n【总结完成】")).toBe("Nội dung chính");

    const sessionBase: Pick<GroupSession, "mode" | "round" | "maxRounds" | "primaryGroupId"> = {
      mode: "study",
      round: 0,
      maxRounds: 6,
      primaryGroupId: "grp_1",
    };
    const msgUser: Pick<GroupMessage, "senderType" | "senderId" | "content"> = {
      senderType: "user",
      senderId: null,
      content: "Cả nhóm học viết kịch bản 15s",
    };
    const d1 = pickNextSpeaker({ session: sessionBase, participants, messages: [msgUser] });
    expect(d1).toMatchObject({ action: "ask", participant: { handle: "linh" }, reason: "leader_open" });

    const msgLeader: Pick<GroupMessage, "senderType" | "senderId" | "content"> = {
      senderType: "leader",
      senderId: "e1",
      content: "Mời bạn chia sẻ.\n【点名下一位：@an】",
    };
    const d2 = pickNextSpeaker({ session: { ...sessionBase, round: 1 }, participants, messages: [msgUser, msgLeader] });
    expect(d2).toMatchObject({ action: "ask", participant: { handle: "an" }, reason: "mentioned" });

    const msgMember: Pick<GroupMessage, "senderType" | "senderId" | "content"> = {
      senderType: "member",
      senderId: "e2",
      content: "Em đề xuất mở đầu bằng câu hỏi trực diện.",
    };
    const d3 = pickNextSpeaker({ session: { ...sessionBase, round: 2 }, participants, messages: [msgUser, msgLeader, msgMember] });
    expect(d3).toMatchObject({ action: "ask", participant: { handle: "linh" }, reason: "leader_summary" });

    const msgLeaderDone: Pick<GroupMessage, "senderType" | "senderId" | "content"> = {
      senderType: "leader",
      senderId: "e1",
      content: "# Quy chuẩn 15s\n- Mở bài 3s\n【总结完成】",
    };
    const d4 = pickNextSpeaker({ session: { ...sessionBase, round: 3 }, participants, messages: [msgUser, msgLeader, msgMember, msgLeaderDone] });
    expect(d4).toEqual({ action: "finish", summary: "# Quy chuẩn 15s\n- Mở bài 3s" });
  });

  it("produces safe relative team memory paths", () => {
    const p = teamMemoryPath("grp_Ab1234xyz", "Nhóm Kịch Bản 01");
    expect(p.startsWith("memory/team-")).toBe(true);
    expect(p.endsWith(".md")).toBe(true);
  });

  it("recognizes @all and multi-handle mentions cleanly", () => {
    const participants: GroupParticipant[] = buildGroupParticipants([grp1, grp2], allEmployees, {
      scope: "cross",
      groupIds: ["grp_1", "grp_2"],
      primaryGroupId: "grp_1",
      crossMode: "all",
    });
    expect(parseControlDirectives("@all 各位看下这条", participants).mentionAll).toBe(true);
    expect(parseControlDirectives("@所有人 补充下风格", participants).mentionAll).toBe(true);
    const multi = parseControlDirectives("@an @vy 你们看下这个方案", participants);
    expect(multi.mentionAll).toBe(false);
    expect(multi.mentionedIds).toEqual(["e2", "e3"]);
  });

  it("computes non-overlapping Mind-Map layout for groups, collapsed branches, and unassigned employees", () => {
    const viewEmp = (id: string, name: string, handle: string): EmployeeView => ({
      id,
      name,
      handle,
      avatar: 1,
      description: "",
      accountId: "acc_1",
      accountAlias: "A1",
      accountTrouble: null,
      swapMode: "merge",
      autoSwap: false,
      skipped: [],
      syncedAt: null,
      syncError: null,
      syncErrorAt: null,
      createdAt: 1,
      updatedAt: 1,
      rev: 1,
      status: "idle",
      fileCount: 0,
      totalBytes: 0,
      currentTask: null,
      openTasks: 0,
      runningTasks: 0,
      progress: null,
      suggestion: null,
    });
    const mapEmps = [viewEmp("e1", "Linh", "linh"), viewEmp("e2", "An", "an"), viewEmp("e3", "Vy", "vy"), viewEmp("e5", "Hà", "ha")];
    const layout = computeGroupMindMapLayout([grp1, grp2], mapEmps, new Set(["grp_2"]));
    expect(layout.branches.map((b) => [b.key, b.collapsed, b.leaves.length])).toEqual([
      ["grp_1", false, 3], // Linh + An + add_member
      ["grp_2", true, 0], // collapsed
      ["__unassigned__", false, 1], // Hà
    ]);
    for (let i = 1; i < layout.branches.length; i++) {
      const prev = layout.branches[i - 1]!;
      const cur = layout.branches[i]!;
      expect(cur.y).toBeGreaterThanOrEqual(prev.y + prev.h);
    }
    const g1Leaves = layout.branches[0]!.leaves;
    for (let i = 1; i < g1Leaves.length; i++) {
      expect(g1Leaves[i]!.y).toBeGreaterThanOrEqual(g1Leaves[i - 1]!.y + g1Leaves[i - 1]!.h);
    }
    expect(layout.width).toBeGreaterThan(layout.root.x + layout.root.w);
    expect(layout.height).toBeGreaterThan(0);
  });
});

describe("GroupService & StaffIpc end-to-end orchestration", () => {
  let h: StaffHarness;
  let groups: GroupService;
  let ipc: StaffIpc;
  let accA: string;
  let accB: string;
  let accC: string;

  beforeEach(async () => {
    h = makeStaffHarness();
    [accA, accB, accC] = await seedAccounts(h, ["Linh Acc", "An Acc", "Vy Acc"]);
    const emit = (type: string, payload: unknown) => {
      h.events.push({ type, payload });
      for (const l of h.listeners) l(type, payload);
    };
    groups = new GroupService(h.staffStore, h.staff, h.tasks, {
      now: () => h.clock.t,
      emit,
      notify: (n) => void h.notices.push(n),
      log: (level, scope, msg, data) => void h.logs.push(`${level} ${scope} ${msg} ${JSON.stringify(data ?? {})}`),
    });
    ipc = new StaffIpc(
      { employees: h.staff, tasks: h.tasks, groups },
      { openFileDialog: async () => null, saveFileDialog: async () => null },
    );
  });

  afterEach(async () => {
    await h.staff.idle().catch(() => undefined);
    h.close();
  });

  async function until(cond: () => boolean, ms = 5000): Promise<void> {
    const end = Date.now() + ms;
    while (!cond()) {
      if (Date.now() > end) throw new Error("timeout waiting for group session condition");
      h.coord.runScheduler();
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  async function mkEmp(name: string, handle: string, accountId: string) {
    FakeHttpChannel.fsOf(accountId).seed("SOUL.md", `# ${name}\n`).seed("IDENTITY.md", `Tôi là ${name}\n`);
    return h.staff.createFromAccount({ name, handle, accountId });
  }

  it("runs a leader-led study session to completion and syncs takeaways to every member profile", async () => {
    const linh = await mkEmp("Linh", "linh", accA);
    const an = await mkEmp("An", "an", accB);

    let studyLinhTurn = 0;
    h.gwCfg(accA).reply = () =>
      studyLinhTurn++ === 0
        ? { text: "Cả nhóm tập trung học kỹ thuật hook 3s.\n【点名下一位：@an】" }
        : { text: "# Quy chuẩn Hook 3s\n1. Mở câu hỏi ngắn\n2. Nêu lợi ích ngay\n【总结完成】" };
    h.gwCfg(accB).reply = () => ({ text: "Em bổ sung ví dụ mở bằng con số cụ thể trong 2 giây đầu." });

    const grp = groups.createGroup({
      name: "Nhóm Kịch bản",
      description: "Chuyên viết nội dung",
      leaderId: linh.id,
      memberIds: [linh.id, an.id],
    });
    expect(() => groups.createGroup({ name: "  nhóm   kịch bản  ", memberIds: [linh.id] })).toThrow(CommandError);

    const created = groups.createSession({
      scope: "group",
      mode: "study",
      groupIds: [grp.id],
      primaryGroupId: grp.id,
      goal: "Học cách viết hook video 15s",
      maxRounds: 6,
      startNow: true,
    });
    expect(created.session.state).toBe("running");

    await until(() => groups.sessionDetail(created.session.id).session.state === "done");

    const detail = groups.sessionDetail(created.session.id);
    expect(detail.session.state).toBe("done");
    expect(detail.session.round).toBe(3);
    expect(detail.session.summary).toBe("# Quy chuẩn Hook 3s\n1. Mở câu hỏi ngắn\n2. Nêu lợi ích ngay");
    expect(detail.messages.map((m) => [m.senderType, m.senderHandle])).toEqual([
      ["user", null],
      ["leader", "linh"],
      ["member", "an"],
      ["leader", "linh"],
    ]);
    expect(h.notices.some((n) => n.route === "/employees/groups")).toBe(true);

    const sync = await groups.syncLearning(grp.id, detail.session.summary!);
    expect(sync.written).toBe(2);
    expect(sync.failed).toEqual([]);
    const refreshedGrp = groups.listGroups().find((g) => g.id === grp.id)!;
    expect(refreshedGrp.sharedNotes).toBe("# Quy chuẩn Hook 3s\n1. Mở câu hỏi ngắn\n2. Nêu lợi ích ngay");
    expect(FakeHttpChannel.fsOf(accA).text(sync.path)).toContain("# Nhóm Kịch bản");
    expect(FakeHttpChannel.fsOf(accB).text(sync.path)).toContain("Mở câu hỏi ngắn");
    expect(h.staff.readFile(an.id, sync.path).bytes.byteLength).toBeGreaterThan(0);
  });

  it("supports cross-group leader meetings, follow-up messaging, IPC routing, and deletion cleanup", async () => {
    const linh = await mkEmp("Linh", "linh", accA);
    const an = await mkEmp("An", "an", accB);
    const vy = await mkEmp("Vy", "vy", accC);

    let linhTurn = 0;
    h.gwCfg(accA).reply = () =>
      linhTurn++ === 0
        ? { text: "Đã chốt kịch bản 5 cảnh Giáng sinh.\n【点名下一位：@vy】" }
        : { text: "Hai nhóm đã thống nhất lịch bàn giao.\n【总结完成】" };
    h.gwCfg(accC).reply = () => ({ text: "Nhóm Thiết kế xác nhận nhận đủ thông số.\n【点名下一位：@linh】" });

    const g1 = (await ipc.run("group.create", COMMANDS["group.create"].parse({ name: "Kịch bản", leaderId: linh.id, memberIds: [linh.id, an.id] }) as never)) as Group;
    const g2 = (await ipc.run("group.create", COMMANDS["group.create"].parse({ name: "Thiết kế", leaderId: vy.id, memberIds: [vy.id] }) as never)) as Group;

    const detail = (await ipc.run(
      "group.sessionCreate",
      COMMANDS["group.sessionCreate"].parse({
        title: "Chốt chiến dịch Noel",
        scope: "cross",
        mode: "task",
        crossMode: "leaders",
        groupIds: [g1.id, g2.id],
        primaryGroupId: g1.id,
        goal: "Kịch bản bàn giao sang Thiết kế",
        maxRounds: 6,
      }) as never,
    )) as ReturnType<GroupService["sessionDetail"]>;
    expect(detail.participants.map((p) => p.handle)).toEqual(["linh", "vy"]);

    await until(() => groups.sessionDetail(detail.session.id).session.state === "done");

    const finished = groups.sessionDetail(detail.session.id);
    expect(finished.session.state).toBe("done");
    expect(finished.messages.map((m) => m.senderHandle)).toEqual([null, "linh", "vy", "linh"]);

    // Follow-up recorded as note-only, then pausing/removing cleanly, then deleting Linh resets leaderId to null cleanly.
    const g1Session = groups.createSession({
      scope: "group",
      mode: "chat",
      groupIds: [g1.id],
      primaryGroupId: g1.id,
      goal: "Trao đổi nhanh",
      maxRounds: 4,
      startNow: false,
    });
    const noted = (await ipc.run(
      "group.sessionPost",
      COMMANDS["group.sessionPost"].parse({ id: g1Session.session.id, content: "Ghi chú thêm", action: "note" }),
    )) as ReturnType<GroupService["sessionDetail"]>;
    expect(noted.session.state).toBe("idle");
    expect(noted.messages).toHaveLength(2);
    await ipc.run("group.sessionRemove", COMMANDS["group.sessionRemove"].parse({ id: g1Session.session.id }));
    expect(groups.listSessions(g1.id).some((s) => s.id === g1Session.session.id)).toBe(false);

    // Deleting an employee cleans group membership and clears leaderId cleanly.
    h.staff.remove(linh.id, linh.name);
    const updatedG1 = groups.listGroups().find((g) => g.id === g1.id)!;
    expect(updatedG1.memberIds).toEqual([an.id]);
    expect(updatedG1.leaderId).toBeNull();
  });

  it("lets user open a group chat, drop shared notes, broadcast @all so everyone captures context, route @mentions, and sync chat to memory", async () => {
    const linh = await mkEmp("Linh", "linh", accA);
    const an = await mkEmp("An", "an", accB);
    const vy = await mkEmp("Vy", "vy", accC);

    const promptsSeen: { handle: string; prompt: string }[] = [];
    h.gwCfg(accA).reply = (p) => {
      promptsSeen.push({ handle: "linh", prompt: p });
      return { text: "Linh đã nắm yêu cầu và mở hướng kịch bản." };
    };
    h.gwCfg(accB).reply = (p) => {
      promptsSeen.push({ handle: "an", prompt: p });
      return { text: "An đề xuất 3 hook ngắn phù hợp tông ấm." };
    };
    h.gwCfg(accC).reply = (p) => {
      promptsSeen.push({ handle: "vy", prompt: p });
      return { text: "Vy chốt bảng màu đỏ thông và hộp quà." };
    };

    const gChat = groups.createGroup({
      name: "Phòng Sáng tạo",
      leaderId: linh.id,
      memberIds: [linh.id, an.id, vy.id],
    });

    // Open blank group chat room (`startNow: false`, empty goal) -> starts cleanly in idle state.
    const room = (await ipc.run(
      "group.sessionCreate",
      COMMANDS["group.sessionCreate"].parse({
        title: "Nhóm chat Noel",
        scope: "group",
        mode: "chat",
        groupIds: [gChat.id],
        primaryGroupId: gChat.id,
        goal: "",
        startNow: false,
      }) as never,
    )) as ReturnType<GroupService["sessionDetail"]>;
    expect(room.session.state).toBe("idle");
    expect(room.messages).toHaveLength(0);

    // Drop shared reference note without spending any AI turn.
    const afterNote = (await ipc.run(
      "group.sessionPost",
      COMMANDS["group.sessionPost"].parse({
        id: room.session.id,
        content: "Tài liệu chung: Tông màu ấm Giáng sinh, giữ logo ở góc phải.",
        action: "note",
      }) as never,
    )) as ReturnType<GroupService["sessionDetail"]>;
    expect(afterNote.session.state).toBe("idle");
    expect(promptsSeen).toHaveLength(0);

    // Broadcast with `action: "all"`: ALL 3 members capture the note + user prompt and reply once each, then wait cleanly.
    await ipc.run(
      "group.sessionPost",
      COMMANDS["group.sessionPost"].parse({
        id: room.session.id,
        content: "Mọi người cùng nắm tài liệu trên và góp ý mỗi người 1 câu.",
        action: "all",
      }) as never,
    );
    await until(() => {
      const d = groups.sessionDetail(room.session.id);
      return d.session.state === "idle" && d.messages.length >= 5;
    });

    const afterBroadcast = groups.sessionDetail(room.session.id);
    expect(afterBroadcast.session.state).toBe("idle");
    expect(afterBroadcast.session.round).toBe(3);
    expect(afterBroadcast.messages.slice(-3).map((m) => m.senderHandle)).toEqual(["linh", "an", "vy"]);
    for (const seen of promptsSeen) {
      expect(seen.prompt).toContain("Tài liệu chung: Tông màu ấm Giáng sinh");
    }

    // Targeted multi-mention inside group chat: only `@vy @an` reply in order, without bothering `@linh`.
    await ipc.run(
      "group.sessionPost",
      COMMANDS["group.sessionPost"].parse({
        id: room.session.id,
        content: "@vy @an chốt nhanh kích thước banner.",
        action: "leader",
      }) as never,
    );
    await until(() => {
      const d = groups.sessionDetail(room.session.id);
      return d.session.state === "idle" && d.messages.length >= 8;
    });

    const afterTargeted = groups.sessionDetail(room.session.id);
    expect(afterTargeted.session.round).toBe(5);
    expect(afterTargeted.messages.slice(-2).map((m) => m.senderHandle)).toEqual(["vy", "an"]);

    // One-click sync of the group chat takeaways into every member's permanent Muse memory profile.
    const synced = (await ipc.run(
      "group.syncSessionMemory",
      COMMANDS["group.syncSessionMemory"].parse({ sessionId: room.session.id }) as never,
    )) as ReturnType<GroupService["syncSessionMemory"]> extends Promise<infer T> ? T : never;
    expect(synced.written).toBe(3);
    expect(FakeHttpChannel.fsOf(accA).text(synced.path)).toContain("Tông màu ấm Giáng sinh");
    expect(FakeHttpChannel.fsOf(accB).text(synced.path)).toContain("Tông màu ấm Giáng sinh");
    expect(FakeHttpChannel.fsOf(accC).text(synced.path)).toContain("Tông màu ấm Giáng sinh");
  });
});

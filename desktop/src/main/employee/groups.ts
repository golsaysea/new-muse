import {
  buildGroupParticipants,
  buildGroupTurnPrompt,
  clampGroupRounds,
  GROUP_ROUNDS_MAX,
  GROUP_SESSION_TITLE_MAX,
  nameKey,
  parseControlDirectives,
  pickNextSpeaker,
  sessionMemoryDigest,
  TASK_ENDED,
  taskCode,
  teamLearningDocument,
  teamMemoryPath,
  validateGroupDescription,
  validateGroupName,
  validateGroupNotes,
  validateSessionGoal,
  type CrossMode,
  type Group,
  type GroupLearningSyncResult,
  type GroupMode,
  type GroupParticipant,
  type GroupPostAction,
  type GroupScope,
  type GroupSession,
  type GroupSessionDetail,
  type Task,
} from "../../shared/employee";
import { CommandError } from "../commandError";
import type { EmployeeService } from "./service";
import type { EmployeeStore } from "./store";
import type { TaskService } from "./tasks";

// Build 5.0 — Orchestrates employee groups, intra/cross-group communication, Leader-driven learning & task breakdowns.

export interface GroupHost {
  now(): number;
  emit(type: string, payload: unknown): void;
  notify?(n: { kind: "info"; title: string; body: string; route: string }): void;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
}

export class GroupService {
  private readonly handlingTasks = new Set<number>();
  private readonly autonomousSessions = new Set<string>();
  private readonly pendingSessionRefs = new Map<string, string[]>();
  private readonly sessionListeners = new Set<(session: GroupSession) => void>();

  constructor(
    private readonly store: EmployeeStore,
    private readonly employees: EmployeeService,
    private readonly tasks: TaskService,
    private readonly host: GroupHost,
  ) {
    employees.onRemoved((empId) => this.onEmployeeRemoved(empId));
    tasks.onTaskChanged((t) => this.onTaskChanged(t));
  }

  onSessionChanged(fn: (session: GroupSession) => void): () => void {
    this.sessionListeners.add(fn);
    return () => this.sessionListeners.delete(fn);
  }

  private emitSession(s: GroupSession): void {
    this.host.emit("group.session", s);
    for (const fn of [...this.sessionListeners]) {
      try {
        fn(s);
      } catch {
        /* isolate listener error */
      }
    }
  }

  private now(): number {
    return this.host.now();
  }

  private mustGroup(id: string): Group {
    const g = this.store.getGroup(id);
    if (!g) throw new CommandError("Không tìm thấy nhóm này", "not_found");
    return g;
  }

  private mustSession(id: string): GroupSession {
    const s = this.store.getGroupSession(id);
    if (!s) throw new CommandError("Không tìm thấy cuộc trao đổi của nhóm", "not_found");
    return s;
  }

  private validateMembers(leaderId: string | null | undefined, memberIds: readonly string[] | undefined): { leaderId: string | null; memberIds: string[] } {
    const valid = (empId: string) => {
      if (!this.store.getEmployee(empId)) throw new CommandError("Không còn nhân viên này", "not_found");
    };
    const nextLeader = leaderId ?? null;
    if (nextLeader) valid(nextLeader);
    const list = [...new Set([...(nextLeader ? [nextLeader] : []), ...(memberIds ?? [])])];
    for (const id of list) valid(id);
    return { leaderId: nextLeader, memberIds: list };
  }

  listGroups(): Group[] {
    return this.store.listGroups();
  }

  listSessions(groupId?: string): GroupSession[] {
    return this.store.listGroupSessions(groupId);
  }

  createGroup(input: {
    name: unknown;
    description?: unknown;
    leaderId?: string | null;
    memberIds?: readonly string[];
    sharedNotes?: unknown;
  }): Group {
    const vn = validateGroupName(input.name);
    if (!vn.ok) throw new CommandError(vn.reason, "validation");
    if (this.store.groupByName(vn.value)) throw new CommandError("Tên nhóm đã có", "duplicate");
    const vd = validateGroupDescription(input.description);
    if (!vd.ok) throw new CommandError(vd.reason, "validation");
    const vs = validateGroupNotes(input.sharedNotes);
    if (!vs.ok) throw new CommandError(vs.reason, "validation");
    const { leaderId, memberIds } = this.validateMembers(input.leaderId, input.memberIds);
    const g = this.store.insertGroup({ name: vn.value, description: vd.value, leaderId, memberIds, sharedNotes: vs.value }, this.now());
    this.host.emit("group", g);
    return g;
  }

  updateGroup(
    id: string,
    patch: { name?: unknown; description?: unknown; leaderId?: string | null; memberIds?: readonly string[]; sharedNotes?: unknown },
  ): Group {
    const cur = this.mustGroup(id);
    const nextPatch: Parameters<EmployeeStore["updateGroup"]>[1] = {};
    if (patch.name !== undefined) {
      const vn = validateGroupName(patch.name);
      if (!vn.ok) throw new CommandError(vn.reason, "validation");
      const dup = this.store.groupByName(vn.value);
      if (dup && dup.id !== cur.id && nameKey(dup.name) === nameKey(vn.value)) throw new CommandError("Tên nhóm đã có", "duplicate");
      nextPatch.name = vn.value;
    }
    if (patch.description !== undefined) {
      const vd = validateGroupDescription(patch.description);
      if (!vd.ok) throw new CommandError(vd.reason, "validation");
      nextPatch.description = vd.value;
    }
    if (patch.sharedNotes !== undefined) {
      const vs = validateGroupNotes(patch.sharedNotes);
      if (!vs.ok) throw new CommandError(vs.reason, "validation");
      nextPatch.sharedNotes = vs.value;
    }
    if (patch.leaderId !== undefined || patch.memberIds !== undefined) {
      const nextLeader = patch.leaderId !== undefined ? patch.leaderId : cur.leaderId;
      const nextMembers = patch.memberIds !== undefined ? patch.memberIds : cur.memberIds;
      const checked = this.validateMembers(nextLeader, nextMembers);
      nextPatch.leaderId = checked.leaderId;
      nextPatch.memberIds = checked.memberIds;
    }
    const updated = this.store.updateGroup(id, nextPatch, this.now())!;
    this.host.emit("group", updated);
    return updated;
  }

  removeGroup(id: string): void {
    this.mustGroup(id);
    for (const s of this.store.listGroupSessions(id)) {
      if (s.state === "running" && s.groupIds.every((gid) => gid === id)) {
        this.pauseSession(s.id, { cancelActive: false });
      }
    }
    this.store.deleteGroup(id);
    this.host.emit("group.deleted", { id });
  }

  async syncLearning(id: string, notesOverride?: unknown): Promise<GroupLearningSyncResult> {
    let g = this.mustGroup(id);
    if (notesOverride !== undefined) {
      const vs = validateGroupNotes(notesOverride);
      if (!vs.ok) throw new CommandError(vs.reason, "validation");
      g = this.store.updateGroup(id, { sharedNotes: vs.value }, this.now())!;
      this.host.emit("group", g);
    }
    const members = [...new Set([...(g.leaderId ? [g.leaderId] : []), ...g.memberIds])].filter((eid) => !!this.store.getEmployee(eid));
    if (members.length === 0) throw new CommandError("Nhóm chưa có thành viên nào để đồng bộ", "empty");
    const memPath = teamMemoryPath(g.id, g.name);
    const bytes = Buffer.from(teamLearningDocument(g, g.sharedNotes), "utf8");
    let written = 0;
    const failed: GroupLearningSyncResult["failed"] = [];

    for (const empId of members) {
      const emp = this.store.getEmployee(empId);
      if (!emp) continue;
      try {
        await this.employees.writeFile(empId, memPath, bytes);
        written++;
      } catch (err) {
        failed.push({ employeeId: empId, name: emp.name, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { path: memPath, written, failed };
  }

  async syncSessionMemory(sessionId: string, targetGroupId?: string): Promise<GroupLearningSyncResult> {
    const s = this.mustSession(sessionId);
    const messages = this.store.listGroupMessages(sessionId);
    const digest = sessionMemoryDigest(s, messages);
    const targetIds = targetGroupId
      ? [this.mustGroup(targetGroupId).id]
      : s.groupIds.filter((gid) => !!this.store.getGroup(gid));
    if (targetIds.length === 0) throw new CommandError("Chọn ít nhất một nhóm hợp lệ", "not_found");

    let firstPath = "";
    let totalWritten = 0;
    const allFailed: GroupLearningSyncResult["failed"] = [];
    for (const gid of targetIds) {
      const g = this.store.getGroup(gid);
      if (!g || g.memberIds.length === 0) continue;
      const mergedNotes = g.sharedNotes.trim() && !s.summary
        ? `${g.sharedNotes.trim()}\n\n${digest}`.slice(0, 32_000)
        : digest;
      const res = await this.syncLearning(gid, mergedNotes);
      if (!firstPath) firstPath = res.path;
      totalWritten += res.written;
      allFailed.push(...res.failed);
    }
    if (!firstPath) throw new CommandError("Nhóm chưa có thành viên nào để đồng bộ", "empty");
    return { path: firstPath, written: totalWritten, failed: allFailed };
  }

  private participantsFor(s: Pick<GroupSession, "scope" | "groupIds" | "primaryGroupId" | "crossMode">): GroupParticipant[] {
    return buildGroupParticipants(this.store.listGroups(), this.employees.list(), s);
  }

  sessionDetail(id: string): GroupSessionDetail {
    const session = this.mustSession(id);
    return {
      session,
      messages: this.store.listGroupMessages(id),
      participants: this.participantsFor(session),
    };
  }

  createSession(input: {
    title?: unknown;
    scope: GroupScope;
    mode: GroupMode;
    crossMode?: CrossMode;
    groupIds: readonly string[];
    primaryGroupId?: string | null;
    goal: unknown;
    maxRounds?: unknown;
    startNow?: boolean;
    initialAction?: "leader" | "all";
    referenceIds?: readonly string[];
  }): GroupSessionDetail {
    const validGroupIds = [...new Set(input.groupIds.filter((gid) => !!this.store.getGroup(gid)))];
    if (validGroupIds.length === 0) throw new CommandError("Chọn ít nhất một nhóm hợp lệ", "validation");
    const primaryGroupId = input.primaryGroupId && validGroupIds.includes(input.primaryGroupId) ? input.primaryGroupId : validGroupIds[0]!;
    const crossMode: CrossMode = input.crossMode === "all" ? "all" : "leaders";
    const allowEmptyGoal = input.mode === "chat" && input.startNow === false;
    const vg = validateSessionGoal(input.goal, !allowEmptyGoal);
    if (!vg.ok) throw new CommandError(vg.reason, "validation");
    const participants = this.participantsFor({ scope: input.scope, groupIds: validGroupIds, primaryGroupId, crossMode });
    if (participants.length === 0) throw new CommandError("Các nhóm đã chọn chưa có thành viên nào", "empty");

    const rawTitle = typeof input.title === "string" ? input.title.normalize("NFC").replace(/\s+/g, " ").trim() : "";
    const autoTitle = vg.value ? vg.value.replace(/\s+/g, " ").slice(0, 60) : this.store.getGroup(primaryGroupId)?.name ?? "Thảo luận nhóm";
    const title = (rawTitle || autoTitle || "Thảo luận nhóm").slice(0, GROUP_SESSION_TITLE_MAX);
    const maxRounds = clampGroupRounds(input.maxRounds);
    const now = this.now();

    const session = this.store.insertGroupSession(
      {
        title,
        scope: input.scope,
        mode: input.mode,
        crossMode,
        groupIds: input.scope === "group" ? [primaryGroupId] : validGroupIds,
        primaryGroupId,
        goal: vg.value,
        maxRounds,
        state: "idle",
      },
      now,
    );
    this.emitSession( session);
    if (vg.value) {
      const msg = this.store.appendGroupMessage(
        {
          sessionId: session.id,
          senderType: "user",
          senderId: null,
          senderName: "Bạn",
          senderHandle: null,
          senderRole: input.initialAction === "all" ? "user:all" : "user:leader",
          groupId: null,
          groupName: null,
          content: vg.value,
        },
        now,
      );
      this.host.emit("group.message", msg);
    }

    if (input.referenceIds && input.referenceIds.length > 0) {
      this.pendingSessionRefs.set(session.id, [...input.referenceIds]);
    }
    if (input.startNow !== false && vg.value) this.startSession(session.id);
    return this.sessionDetail(session.id);
  }

  startSession(id: string, opts: { maxRounds?: number; targetEmployeeId?: string | null } = {}): GroupSessionDetail {
    let s = this.mustSession(id);
    if (s.state === "running" && s.activeTaskSeq !== null) return this.sessionDetail(id);
    const participants = this.participantsFor(s);
    if (participants.length === 0) throw new CommandError("Các nhóm đã chọn chưa có thành viên nào", "empty");

    let maxRounds = opts.maxRounds !== undefined ? clampGroupRounds(opts.maxRounds) : s.maxRounds;
    if (s.mode !== "chat") {
      if (s.round >= maxRounds) maxRounds = Math.min(GROUP_ROUNDS_MAX, s.round + 4);
      if (s.round >= maxRounds) throw new CommandError("Cuộc trao đổi đã đạt giới hạn tối đa lượt chạy", "limit");
    }

    s = this.store.updateGroupSession(id, { state: "running", maxRounds, error: null }, this.now())!;
    this.emitSession( s);
    this.advance(id, opts.targetEmployeeId ?? null);
    return this.sessionDetail(id);
  }

  pauseSession(id: string, opts: { cancelActive?: boolean } = {}): GroupSessionDetail {
    const s = this.mustSession(id);
    const activeSeq = s.activeTaskSeq;
    const next = this.store.updateGroupSession(id, { state: "paused", activeTaskSeq: null, activeEmployeeId: null }, this.now())!;
    this.emitSession( next);
    if (opts.cancelActive && activeSeq !== null) {
      try {
        this.tasks.cancel(taskCode(activeSeq));
      } catch {
        /* task already ended or gone */
      }
    }
    return this.sessionDetail(id);
  }

  postMessage(
    id: string,
    content: unknown,
    opts: { action?: GroupPostAction; targetEmployeeId?: string | null; relayRounds?: number; autonomous?: boolean; referenceIds?: readonly string[] } = {},
  ): GroupSessionDetail {
    const s = this.mustSession(id);
    const action: GroupPostAction = opts.action ?? "leader";
    if (action !== "note" && s.state === "running" && s.activeTaskSeq !== null) {
      throw new CommandError("Nhóm đang chờ thành viên trả lời — tạm dừng trước khi gửi tiếp", "busy");
    }
    const vg = validateSessionGoal(content, true);
    if (!vg.ok) throw new CommandError(vg.reason, "validation");
    if (typeof opts.autonomous === "boolean") {
      if (opts.autonomous) this.autonomousSessions.add(id);
      else this.autonomousSessions.delete(id);
    }
    const relayRounds = Math.max(2, Math.min(8, Math.round(opts.relayRounds ?? 4)));
    const senderRole =
      action === "note"
        ? "user:note"
        : action === "relay"
          ? `user:relay:${relayRounds}`
          : action === "all"
            ? "user:all"
            : action === "employee" && opts.targetEmployeeId
              ? `user:employee:${opts.targetEmployeeId}`
              : "user:leader";
    const msg = this.store.appendGroupMessage(
      {
        sessionId: id,
        senderType: "user",
        senderId: null,
        senderName: "Bạn",
        senderHandle: null,
        senderRole,
        groupId: null,
        groupName: null,
        content: vg.value,
      },
      this.now(),
    );
    this.host.emit("group.message", msg);
    if (opts.referenceIds && opts.referenceIds.length > 0) {
      this.pendingSessionRefs.set(id, [...opts.referenceIds]);
    }
    if (action === "note") return this.sessionDetail(id);
    const participants = this.participantsFor(s);
    const userDir = parseControlDirectives(vg.value, participants);
    const forced =
      action === "employee" && !userDir.mentionAll && userDir.mentionedIds.length === 0
        ? (opts.targetEmployeeId ?? null)
        : null;
    return this.startSession(id, {
      targetEmployeeId: forced,
      ...(action === "relay" ? { maxRounds: Math.max(s.maxRounds, relayRounds) } : {}),
    });
  }

  /**
   * Group-wide quick approve: finds done tasks of members in `groupId` whose latest turn returned interactive Muse
   * choice prompts (e.g. confirm / allow / proceed) and sends the approval reply cleanly in one click.
   */
  approvePendingForGroup(groupId: string, replyText?: string): { approvedTasks: string[] } {
    const g = this.mustGroup(groupId);
    const memberIds = [...new Set([g.leaderId, ...g.memberIds].filter((x): x is string => !!x))];
    const approvedTasks: string[] = [];
    for (const empId of memberIds) {
      const emp = this.store.getEmployee(empId);
      if (!emp || !emp.accountId) continue;
      const recent = this.tasks.list({ employee: empId, states: ["done"], limit: 5 });
      for (const t of recent) {
        try {
          const d = this.tasks.detail(t.code);
          const last = d.turns[d.turns.length - 1];
          const firstOpt = last?.answer?.choices?.[0]?.options?.[0];
          if (!firstOpt) continue;
          const msg = (replyText || "").trim() || firstOpt;
          this.tasks.reply(t.code, msg);
          approvedTasks.push(t.code);
          break;
        } catch {
          /* task may already be running or invalid */
        }
      }
    }
    return { approvedTasks };
  }

  deleteSession(id: string): void {
    const s = this.mustSession(id);
    if (s.state === "running" && s.activeTaskSeq !== null) {
      try {
        this.tasks.cancel(taskCode(s.activeTaskSeq));
      } catch {
        /* best effort */
      }
    }
    this.store.deleteGroupSession(id);
    this.host.emit("group.session.deleted", { id });
  }

  recover(): void {
    for (const s of this.store.listGroupSessions()) {
      if (s.state !== "running") continue;
      if (s.activeTaskSeq !== null) {
        const t = this.store.getTask(s.activeTaskSeq);
        if (!t) {
          const paused = this.store.updateGroupSession(s.id, { state: "paused", activeTaskSeq: null, activeEmployeeId: null, error: "Không còn lượt chạy đang chờ" }, this.now())!;
          this.emitSession( paused);
          continue;
        }
        if (TASK_ENDED.has(t.state)) {
          this.onTaskChanged(t);
        }
      } else {
        this.advance(s.id, null);
      }
    }
  }

  private advance(sessionId: string, forcedEmployeeId: string | null): void {
    const s = this.store.getGroupSession(sessionId);
    if (!s || s.state !== "running" || s.activeTaskSeq !== null) return;
    const participants = this.participantsFor(s);
    if (participants.length === 0) {
      const paused = this.store.updateGroupSession(sessionId, { state: "paused", error: "Các nhóm đã chọn chưa có thành viên nào" }, this.now())!;
      this.emitSession( paused);
      return;
    }
    const messages = this.store.listGroupMessages(sessionId);
    let decision = forcedEmployeeId
      ? (() => {
          const target = participants.find((p) => p.employeeId === forcedEmployeeId);
          return target ? ({ action: "ask", participant: target, reason: "mentioned" } as const) : null;
        })()
      : pickNextSpeaker({ session: s, participants, messages });

    if (!decision) {
      const paused = this.store.updateGroupSession(sessionId, { state: "paused", error: "Không chọn được thành viên tiếp theo" }, this.now())!;
      this.emitSession( paused);
      return;
    }

    if (decision.action === "wait_user") {
      const waiting = this.store.updateGroupSession(
        sessionId,
        {
          state: "idle",
          ...(decision.summary ? { summary: decision.summary } : {}),
          activeTaskSeq: null,
          activeEmployeeId: null,
          error: null,
        },
        this.now(),
      )!;
      this.emitSession( waiting);
      return;
    }

    if (decision.action === "finish") {
      const done = this.store.updateGroupSession(
        sessionId,
        { state: "done", summary: decision.summary || null, activeTaskSeq: null, activeEmployeeId: null, error: null },
        this.now(),
      )!;
      this.emitSession( done);
      this.host.notify?.({ kind: "info", title: `${done.title} đã hoàn tất`, body: "Trưởng nhóm đã tổng hợp xong kết quả trao đổi", route: "/employees/groups" });
      return;
    }

    const participant = decision.participant;
    const prompt = buildGroupTurnPrompt({
      session: s,
      participant,
      reason: decision.reason,
      groups: this.store.listGroups(),
      participants,
      messages,
    });

    try {
      const now = this.now();
      const nextRound = s.round + 1;
      const refs = this.pendingSessionRefs.get(sessionId);
      if (refs) this.pendingSessionRefs.delete(sessionId);
      const task = this.tasks.assign({
        employee: participant.employeeId,
        prompt,
        title: `[${s.title}] ${participant.name}`,
        autonomous: this.autonomousSessions.has(sessionId),
        referenceIds: refs,
        idempotencyKey: `grp:${s.id}:r${nextRound}:${now}`,
      });
      const updated = this.store.updateGroupSession(
        sessionId,
        { round: nextRound, activeTaskSeq: task.seq, activeEmployeeId: participant.employeeId, error: null },
        now,
      )!;
      this.emitSession( updated);
      if (TASK_ENDED.has(task.state)) queueMicrotask(() => this.onTaskChanged(task));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const failed = this.store.updateGroupSession(
        sessionId,
        { state: "paused", activeTaskSeq: null, activeEmployeeId: null, error: msg },
        this.now(),
      )!;
      this.emitSession( failed);
    }
  }

  private onTaskChanged(task: Task): void {
    if (!TASK_ENDED.has(task.state) || this.handlingTasks.has(task.seq)) return;
    const sessions = this.store.sessionsByActiveTask(task.seq);
    if (!sessions.length) return;
    this.handlingTasks.add(task.seq);
    try {
      for (const s of sessions) {
        if (s.state !== "running" || s.activeTaskSeq !== task.seq) continue;
        const participants = this.participantsFor(s);
        const p = participants.find((x) => x.employeeId === task.employeeId);
        const emp = this.store.getEmployee(task.employeeId);
        const now = this.now();

        if (task.state === "done") {
          const ans = this.tasks.answerOf(task.seq);
          const bodyParts: string[] = [];
          if (ans.text?.trim()) bodyParts.push(ans.text.trim());
          if (ans.files.length) bodyParts.push(`[Tệp đính kèm: ${ans.files.join(", ")}]`);
          const content = bodyParts.join("\n\n") || "(Đã hoàn thành nhưng không có nội dung văn bản)";
          const msg = this.store.appendGroupMessage(
            {
              sessionId: s.id,
              senderType: p?.isLeader ? "leader" : "member",
              senderId: task.employeeId,
              senderName: p?.name ?? emp?.name ?? task.employeeName,
              senderHandle: p?.handle ?? emp?.handle ?? task.employeeHandle,
              senderRole: p?.isLeader ? "leader" : "member",
              groupId: p?.groupId ?? null,
              groupName: p?.groupName ?? null,
              content,
              taskSeq: task.seq,
              taskCode: task.code,
            },
            now,
          );
          const cleared = this.store.updateGroupSession(s.id, { activeTaskSeq: null, activeEmployeeId: null, error: null }, now)!;
          this.host.emit("group.message", msg);
          this.emitSession( cleared);
          this.advance(s.id, null);
        } else {
          const reason = task.error || "Lượt chạy không hoàn thành";
          const sys = this.store.appendGroupMessage(
            {
              sessionId: s.id,
              senderType: "system",
              senderId: null,
              senderName: "Hệ thống",
              senderHandle: null,
              senderRole: "system",
              groupId: p?.groupId ?? null,
              groupName: p?.groupName ?? null,
              content: `${p?.name ?? task.employeeName} (${task.code}) chưa trả lời được: ${reason}`,
              taskSeq: task.seq,
              taskCode: task.code,
            },
            now,
          );
          const paused = this.store.updateGroupSession(
            s.id,
            { state: "paused", activeTaskSeq: null, activeEmployeeId: null, error: reason },
            now,
          )!;
          this.host.emit("group.message", sys);
          this.emitSession( paused);
        }
      }
    } finally {
      this.handlingTasks.delete(task.seq);
    }
  }

  private onEmployeeRemoved(empId: string): void {
    // Store deleteEmployee already removed membership & leader_id; touch remaining groups so UI updates cleanly.
    for (const g of this.store.listGroups()) this.host.emit("group", g);
    for (const s of this.store.listGroupSessions()) {
      if (s.activeEmployeeId === empId && s.state === "running") {
        const paused = this.store.updateGroupSession(
          s.id,
          { state: "paused", activeTaskSeq: null, activeEmployeeId: null, error: "Nhân viên đang trả lời đã bị xoá" },
          this.now(),
        )!;
        this.emitSession( paused);
      }
    }
  }
}

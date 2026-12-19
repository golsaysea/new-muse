import { checkProfileOp, MEMORY_DIR } from "./scope";
import { nameKey } from "./identity";
import type { EmployeeView } from "./types";

// Build 5.0 — Employee Groups (teams, team leaders, intra/cross-group discussions, organized learning & tasks).
// Pure TypeScript: shared across main, renderer and plain Node tests.

export const GROUP_ID_PREFIX = "grp_";
export const GROUP_SESSION_ID_PREFIX = "gs_";
export const GROUP_NAME_MAX = 80;
export const GROUP_DESC_MAX = 1_000;
export const GROUP_NOTES_MAX = 32_000;
export const GROUP_SESSION_TITLE_MAX = 160;
export const GROUP_GOAL_MAX = 8_000;
export const GROUP_MSG_MAX = 32_000;
export const GROUP_ROUNDS_MIN = 1;
export const GROUP_ROUNDS_MAX = 24;
export const GROUP_ROUNDS_DEFAULT = 8;

export type GroupScope = "group" | "cross";
export type GroupMode = "study" | "task" | "chat";
export type CrossMode = "leaders" | "all";
export type GroupSessionState = "idle" | "running" | "paused" | "done" | "failed";
export type GroupSenderType = "user" | "leader" | "member" | "system";

export interface Group {
  id: string;
  name: string;
  description: string;
  leaderId: string | null;
  memberIds: string[];
  sharedNotes: string;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export interface GroupSession {
  id: string;
  title: string;
  scope: GroupScope;
  mode: GroupMode;
  crossMode: CrossMode;
  groupIds: string[];
  primaryGroupId: string | null;
  goal: string;
  state: GroupSessionState;
  round: number;
  maxRounds: number;
  summary: string | null;
  activeTaskSeq: number | null;
  activeEmployeeId: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
  rev: number;
}

export interface GroupMessage {
  id: number;
  sessionId: string;
  seq: number;
  senderType: GroupSenderType;
  senderId: string | null;
  senderName: string;
  senderHandle: string | null;
  senderRole: string;
  groupId: string | null;
  groupName: string | null;
  content: string;
  taskSeq: number | null;
  taskCode: string | null;
  createdAt: number;
}

export interface GroupParticipant {
  employeeId: string;
  name: string;
  handle: string;
  avatar: number;
  description: string;
  groupId: string;
  groupName: string;
  isLeader: boolean;
  hasAccount: boolean;
}

export interface GroupSessionDetail {
  session: GroupSession;
  messages: GroupMessage[];
  participants: GroupParticipant[];
}

export interface GroupLearningSyncResult {
  path: string;
  written: number;
  failed: { employeeId: string; name: string; error: string }[];
}

// eslint-disable-next-line no-control-regex
const CTRL_SINGLE = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex
const CTRL_MULTI = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;

export type TextCheck = { ok: true; value: string } | { ok: false; reason: string };

export function validateGroupName(raw: unknown): TextCheck {
  const s = typeof raw === "string" ? raw.normalize("NFC").replace(/\s+/g, " ").trim() : "";
  if (!s) return { ok: false, reason: "Nhập tên nhóm" };
  if (CTRL_SINGLE.test(s)) return { ok: false, reason: "Tên nhóm không được có ký tự điều khiển" };
  if ([...s].length > GROUP_NAME_MAX) return { ok: false, reason: "Tên nhóm tối đa 60 ký tự" };
  return { ok: true, value: s };
}

export function validateGroupDescription(raw: unknown): TextCheck {
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, reason: "Mô tả nhóm không hợp lệ" };
  const s = raw.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  if (CTRL_MULTI.test(s)) return { ok: false, reason: "Mô tả nhóm không hợp lệ" };
  if ([...s].length > GROUP_DESC_MAX) return { ok: false, reason: "Mô tả nhóm tối đa 400 ký tự" };
  return { ok: true, value: s };
}

export function validateGroupNotes(raw: unknown): TextCheck {
  if (raw === undefined || raw === null) return { ok: true, value: "" };
  if (typeof raw !== "string") return { ok: false, reason: "Nội dung học tập của nhóm không hợp lệ" };
  const s = raw.normalize("NFC").replace(/\r\n?/g, "\n").trim();
  if (CTRL_MULTI.test(s)) return { ok: false, reason: "Nội dung học tập của nhóm không hợp lệ" };
  if ([...s].length > GROUP_NOTES_MAX) return { ok: false, reason: "Nội dung học tập tối đa 8000 ký tự" };
  return { ok: true, value: s };
}

export function validateSessionGoal(raw: unknown, required = true): TextCheck {
  const s = typeof raw === "string" ? raw.normalize("NFC").replace(/\r\n?/g, "\n").trim() : "";
  if (required && !s) return { ok: false, reason: "Nhập nội dung trao đổi hoặc mục tiêu cho nhóm" };
  if (CTRL_MULTI.test(s)) return { ok: false, reason: "Nội dung không được chứa ký tự điều khiển" };
  if ([...s].length > GROUP_GOAL_MAX) return { ok: false, reason: "Nội dung tối đa 4000 ký tự" };
  return { ok: true, value: s };
}

export function clampGroupRounds(v: unknown): number {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : GROUP_ROUNDS_DEFAULT;
  return Math.min(GROUP_ROUNDS_MAX, Math.max(GROUP_ROUNDS_MIN, n));
}

export function teamMemoryPath(groupId: string, groupName: string): string {
  const slug = nameKey(groupName)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  const shortId = groupId
    .replace(/^grp_/, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 6) || "team";
  const candidate = `${MEMORY_DIR}/team-${slug ? `${slug}-${shortId}` : shortId}.md`;
  return checkProfileOp("write", candidate).ok ? candidate : `${MEMORY_DIR}/team-${shortId}.md`;
}

export function teamLearningDocument(group: Pick<Group, "name" | "description">, notes: string): string {
  const lines = [`# ${group.name}`];
  if (group.description) lines.push("", `> ${group.description}`);
  lines.push("", notes.trim() || "(Chưa có ghi chú học tập)");
  return `${lines.join("\n")}\n`;
}

type EmployeeLike = Pick<EmployeeView, "id" | "name" | "handle" | "avatar" | "description" | "accountId">;

export function buildGroupParticipants(
  groups: readonly Group[],
  employees: readonly EmployeeLike[],
  spec: { scope: GroupScope; groupIds: readonly string[]; primaryGroupId: string | null; crossMode: CrossMode },
): GroupParticipant[] {
  const byEmp = new Map(employees.map((e) => [e.id, e]));
  const byGrp = new Map(groups.map((g) => [g.id, g]));
  const orderedGroupIds = [...new Set([spec.primaryGroupId, ...spec.groupIds].filter((x): x is string => !!x && byGrp.has(x)))];
  const out: GroupParticipant[] = [];
  const seenEmp = new Set<string>();

  for (const gid of orderedGroupIds) {
    const g = byGrp.get(gid)!;
    const candidateIds: string[] = [];
    if (spec.scope === "cross" && spec.crossMode === "leaders") {
      if (g.leaderId) candidateIds.push(g.leaderId);
      else if (g.memberIds.length > 0) candidateIds.push(g.memberIds[0]!);
    } else {
      if (g.leaderId) candidateIds.push(g.leaderId);
      for (const mid of g.memberIds) if (!candidateIds.includes(mid)) candidateIds.push(mid);
    }
    for (const empId of candidateIds) {
      if (seenEmp.has(empId)) continue;
      const emp = byEmp.get(empId);
      if (!emp) continue;
      seenEmp.add(empId);
      out.push({
        employeeId: emp.id,
        name: emp.name,
        handle: emp.handle,
        avatar: emp.avatar,
        description: emp.description,
        groupId: g.id,
        groupName: g.name,
        isLeader: g.leaderId === emp.id,
        hasAccount: !!emp.accountId,
      });
    }
    if (spec.scope === "group") break;
  }
  return out;
}

export interface ParsedDirectives {
  doneRequested: boolean;
  explicitNextId: string | null;
  mentionedIds: string[];
}

const DONE_RE = /(?:【\s*(?:总结完成|汇总完成|TỔNG KẾT XONG|FINAL SUMMARY)\s*】|\[\s*(?:FINAL SUMMARY|DONE)\s*\])/i;
const NEXT_RE = /(?:【\s*(?:点名下一位|下一位|TIẾP THEO|NEXT)\s*[:：]\s*@?([a-z0-9-]+)\s*】|\[\s*NEXT\s*[:：]\s*@?([a-z0-9-]+)\s*\])/i;

export function parseControlDirectives(text: string, participants: readonly GroupParticipant[]): ParsedDirectives {
  const byHandle = new Map(participants.map((p) => [p.handle.toLowerCase(), p.employeeId]));
  const doneRequested = DONE_RE.test(text);
  const nextM = NEXT_RE.exec(text);
  const explicitHandle = (nextM?.[1] ?? nextM?.[2] ?? "").toLowerCase();
  const explicitNextId = explicitHandle ? (byHandle.get(explicitHandle) ?? null) : null;
  const mentionedIds: string[] = [];
  for (const m of text.matchAll(/@([a-z0-9][a-z0-9-]*)/gi)) {
    const id = byHandle.get(m[1].toLowerCase());
    if (id && !mentionedIds.includes(id)) mentionedIds.push(id);
  }
  return { doneRequested, explicitNextId, mentionedIds };
}

export function stripControlDirectives(text: string): string {
  return text
    .replace(new RegExp(DONE_RE.source, "gi"), "")
    .replace(new RegExp(NEXT_RE.source, "gi"), "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export type SpeakerReason = "leader_open" | "mentioned" | "round_robin" | "leader_summary";

export type NextTurnDecision =
  | { action: "ask"; participant: GroupParticipant; reason: SpeakerReason }
  | { action: "finish"; summary: string };

export function pickNextSpeaker(opts: {
  session: Pick<GroupSession, "mode" | "round" | "maxRounds" | "primaryGroupId">;
  participants: readonly GroupParticipant[];
  messages: readonly Pick<GroupMessage, "senderType" | "senderId" | "content">[];
}): NextTurnDecision | null {
  const { session, participants, messages } = opts;
  if (!participants.length) return null;

  const primaryLeader =
    participants.find((p) => p.groupId === session.primaryGroupId && p.isLeader) ??
    participants.find((p) => p.isLeader) ??
    participants[0]!;

  // Messages since the latest user intervention define the current wave of responses.
  let waveStart = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.senderType === "user") {
      waveStart = i + 1;
      break;
    }
  }
  const aiMsgs = messages.filter((m) => m.senderType === "leader" || m.senderType === "member");
  const lastAi = aiMsgs[aiMsgs.length - 1] ?? null;
  const lastMsg = messages[messages.length - 1] ?? null;
  const waveAiMsgs = messages.slice(waveStart).filter((m) => m.senderType === "leader" || m.senderType === "member");
  const spokenInWave = new Set(waveAiMsgs.map((m) => m.senderId).filter((x): x is string => !!x));

  if (lastAi && lastMsg?.senderType !== "user") {
    const dir = parseControlDirectives(lastAi.content, participants);
    if (dir.doneRequested && (lastAi.senderId === primaryLeader.employeeId || participants.length === 1)) {
      return { action: "finish", summary: stripControlDirectives(lastAi.content) };
    }
  }

  if (session.round >= session.maxRounds) {
    const summarySrc =
      [...aiMsgs].reverse().find((m) => m.senderId === primaryLeader.employeeId)?.content ??
      lastAi?.content ??
      "";
    return { action: "finish", summary: stripControlDirectives(summarySrc) };
  }

  // First round in a fresh session/wave opens with the Leader (unless the user explicitly addressed someone).
  if (session.round === 0 && lastMsg?.senderType !== "user") {
    return { action: "ask", participant: primaryLeader, reason: "leader_open" };
  }

  const upcomingRound = session.round + 1;
  const lastSenderId = lastMsg?.senderType === "leader" || lastMsg?.senderType === "member" ? lastMsg.senderId : null;

  // On the last allowed round of structured study/task modes, return to the Leader for synthesis.
  if (upcomingRound === session.maxRounds && session.mode !== "chat" && participants.length > 1 && lastSenderId !== primaryLeader.employeeId) {
    return { action: "ask", participant: primaryLeader, reason: "leader_summary" };
  }

  // Inspect explicit @mentions on the latest message (user or AI).
  if (lastMsg) {
    const dir = parseControlDirectives(lastMsg.content, participants);
    const candidates = [dir.explicitNextId, ...dir.mentionedIds].filter((id): id is string => !!id && id !== lastSenderId);
    const preferred = candidates.find((id) => !spokenInWave.has(id)) ?? candidates[0];
    if (preferred) {
      const target = participants.find((p) => p.employeeId === preferred);
      if (target) return { action: "ask", participant: target, reason: "mentioned" };
    }
  }

  if (lastMsg?.senderType === "user") {
    return { action: "ask", participant: primaryLeader, reason: session.round === 0 ? "leader_open" : "mentioned" };
  }

  // Otherwise rotate to a participant who hasn't spoken in this wave yet.
  const silent = participants.find((p) => !spokenInWave.has(p.employeeId) && p.employeeId !== lastSenderId);
  if (silent) return { action: "ask", participant: silent, reason: "round_robin" };

  // Everyone has spoken in this wave: return to the Leader to summarize in study/task mode, or continue round-robin in chat.
  if (session.mode !== "chat" && lastSenderId !== primaryLeader.employeeId) {
    return { action: "ask", participant: primaryLeader, reason: "leader_summary" };
  }

  const curIdx = participants.findIndex((p) => p.employeeId === lastSenderId);
  const next = participants[(curIdx + 1) % participants.length]!;
  return { action: "ask", participant: next, reason: "round_robin" };
}

export function buildGroupTurnPrompt(opts: {
  session: GroupSession;
  participant: GroupParticipant;
  reason: SpeakerReason;
  groups: readonly Group[];
  participants: readonly GroupParticipant[];
  messages: readonly GroupMessage[];
}): string {
  const { session, participant, reason, groups, participants, messages } = opts;
  const relevantGroups = groups.filter((g) => session.groupIds.includes(g.id));
  const myGroup = relevantGroups.find((g) => g.id === participant.groupId);
  const roster = participants
    .map((p) => `- ${p.name} (@${p.handle}) · ${p.groupName}${p.isLeader ? " [组长]" : ""}${p.description ? ` — ${p.description}` : ""}`)
    .join("\n");

  const notesBlock = relevantGroups
    .filter((g) => g.sharedNotes.trim())
    .map((g) => `【${g.name} 共享共识】\n${g.sharedNotes.trim().slice(0, 1500)}`)
    .join("\n\n");

  const recent = messages
    .filter((m) => m.senderType !== "system")
    .slice(-10)
    .map((m) => {
      const who =
        m.senderType === "user"
          ? "主管(用户)"
          : `${m.senderName}${m.senderHandle ? ` (@${m.senderHandle})` : ""}${m.groupName ? ` [${m.groupName}${m.senderType === "leader" ? "·组长" : ""}]` : ""}`;
      return `${who}:\n${m.content}`;
    })
    .join("\n\n---\n\n");

  const modeLabel = session.mode === "study" ? "小组学习" : session.mode === "task" ? "协同任务" : "跨组/自由讨论";
  let instruction = "";
  if (reason === "leader_open") {
    instruction =
      session.mode === "study"
        ? "你是本场组织学习的组长。请先制定清晰的学习要点/思考问题，结合小组目标给出初始引导，并在末尾用 `【点名下一位：@成员handle】` 指定第一位发言交流的成员。"
        : session.mode === "task"
          ? "你是本任务的组长。请拆解总目标为具体分工，明确指出哪位成员负责什么，并在末尾用 `【点名下一位：@成员handle】` 指定下一位执行或汇报的成员。"
          : "请作为组长主持本轮讨论，给出你的观点，并可通过 `【点名下一位：@成员handle】` 邀请下一位成员沟通。";
  } else if (reason === "leader_summary") {
    instruction =
      session.mode === "study"
        ? "各位成员已分享交流完毕。请作为组长总结提炼出一份清晰、可直接落地的《小组学习共识 / 操作规范（Markdown）》，并在末尾附上 `【总结完成】`。"
        : "各位成员已提交各自部分的结果/意见。请作为组长进行汇总验收，整理出最终完整交付成果或下一步决策，并在末尾附上 `【总结完成】`。";
  } else {
    instruction =
      session.mode === "study"
        ? "请结合组长的安排和其他成员的观点，发表你的学习理解、实操建议或疑问。如需指定某位同事或交回组长总结，请在末尾写 `【点名下一位：@handle】`。"
        : "请根据你的职责与小组/跨组需要，直接输出你负责部分的执行结果、方案或对接回复。如需下一位同事或组长接手，请在末尾写 `【点名下一位：@handle】`。";
  }

  return [
    `[协作频道: ${session.title} · 模式: ${modeLabel} · 第 ${session.round + 1}/${session.maxRounds} 轮]`,
    `你的身份: ${participant.name} (@${participant.handle}) · 所属小组: ${participant.groupName}${participant.isLeader ? " · 角色: 组长" : " · 角色: 组员"}`,
    myGroup?.description ? `本组职责: ${myGroup.description}` : "",
    session.goal ? `核心目标/议题:\n${session.goal}` : "",
    `参与成员:\n${roster}`,
    notesBlock ? `已有知识共识:\n${notesBlock}` : "",
    recent ? `最近沟通记录:\n${recent}` : "",
    `本轮要求:\n${instruction}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

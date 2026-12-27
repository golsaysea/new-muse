import { acceptsWork } from "../accountMachine";
import { quotaBlock } from "../quota";
import type { Account } from "../types";

// Build 4.0 — how an employee relates to Muse accounts: which account trouble may trigger a change of account
// (AC-SWP-09), which loose account is picked (AC-SWP-10), whether an account can take a task turn now (AC-TSK-05) and
// whether a staffed account still takes automatic image/video work (AC-ROT-01/02). Pure.

export type SwapTrigger = "needs_login" | "limit_reached";

type AccountLike = Pick<Account, "id" | "alias" | "state" | "quota" | "lastActiveAt">;

/**
 * AC-SWP-09 — only two kinds of trouble suggest (or, when switched on, start) a change of account: the account must
 * sign in again, or it has run out of quota. A security check, a pause after repeated failures, a proxy error or a
 * cool-down never do: moving an employee off an account Muse is looking at would be working around Muse.
 */
export function swapTrigger(a: Pick<Account, "state" | "quota">, now: number): SwapTrigger | null {
  if (a.state === "needs_login") return "needs_login";
  if (a.state === "limit_reached") return "limit_reached";
  if ((a.state === "ready" || a.state === "busy") && quotaBlock(a.quota, now)) return "limit_reached";
  return null;
}

/** A loose account an employee can move to: ready (not merely "working"), attached to nobody, quota not used up. */
export function isLooseCandidate(a: AccountLike, attached: ReadonlySet<string>, now: number): boolean {
  return a.state === "ready" && !attached.has(a.id) && quotaBlock(a.quota, now) === null;
}

/**
 * AC-SWP-10 — the loose account picked automatically: among the candidates the one idle longest (never used first),
 * then by name, then by id so the choice never depends on list order. Null when there is none.
 */
export function pickLooseAccount<T extends AccountLike>(accounts: readonly T[], attached: ReadonlySet<string>, now: number): T | null {
  const c = accounts.filter((a) => isLooseCandidate(a, attached, now));
  c.sort((a, b) => {
    const la = a.lastActiveAt ?? -Infinity;
    const lb = b.lastActiveAt ?? -Infinity;
    if (la !== lb) return la - lb;
    const n = a.alias.localeCompare(b.alias, "vi");
    return n !== 0 ? n : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  return c[0] ?? null;
}

/** AC-TSK-05 — the employee's account can be handed a turn now. Anything else parks the task, it is not a failure. */
export function accountTakesTurn(a: Pick<Account, "state" | "quota"> | null | undefined, now: number): boolean {
  return !!a && acceptsWork(a.state) && quotaBlock(a.quota, now) === null;
}

export interface RotationInput {
  /** The account belongs to an employee. */
  staffed: boolean;
  /** “Vẫn dùng để tạo ảnh/video” on the account (off by default). */
  mediaWhenStaffed: boolean;
  /** That employee has a task waiting or running. */
  employeeBusy: boolean;
}

/**
 * AC-ROT-01/02 — may automatic image/video work be assigned to this account? A loose account always; a staffed one
 * only when its owner ticked the box, and then not while its employee has a task queued or running. A job that names
 * the account, and the employee's own turns, do not come through here.
 */
export function inMediaRotation(i: RotationInput): boolean {
  if (!i.staffed) return true;
  return i.mediaWhenStaffed && !i.employeeBusy;
}

/** AC-ROT-04 — the note a waiting automatic job shows when every account is kept for employees. */
export const NO_MEDIA_ACCOUNT_NOTE = "Không còn tài khoản nào dành cho tạo ảnh/video";
/** The same for an automatic “Hỏi đáp” turn: it is never handed to an employee's account (it would answer as the employee). */
export const NO_LOOSE_CHAT_NOTE = "Không còn tài khoản rời nào cho Hỏi đáp tự động — hãy chọn đích danh một tài khoản";

/**
 * What automatic work an account takes (spec R4): `all` = a loose account; `media` = an employee's account whose
 * owner ticked “Vẫn dùng để tạo ảnh/video”, while the employee has nothing queued or running; `none` = an employee's
 * account otherwise. A job that names the account, a continuation bound to it and the employee's own turns never
 * come through here.
 */
export type AutoWork = "all" | "media" | "none";
export function autoWorkOf(i: RotationInput): AutoWork {
  if (!i.staffed) return "all";
  return inMediaRotation(i) ? "media" : "none";
}
/** May a job that chose “Tự động” be handed to an account with this setting? (absent = a build without employees) */
export function takesAutoJob(autoWork: AutoWork | undefined, kind: "image" | "video" | "chat"): boolean {
  if (autoWork === undefined || autoWork === "all") return true;
  return autoWork === "media" && kind !== "chat";
}
/**
 * AC-ROT-04 — why an automatic job waits when it is the employees that keep every account from it: a note, never an
 * error. Null when at least one account could take such work (it then simply waits its turn) or there is no account.
 */
export function rotationWaitNote(kind: "image" | "video" | "chat", accounts: readonly { autoWork?: AutoWork }[]): string | null {
  if (!accounts.length || accounts.some((a) => takesAutoJob(a.autoWork, kind))) return null;
  return kind === "chat" ? NO_LOOSE_CHAT_NOTE : NO_MEDIA_ACCOUNT_NOTE;
}
export const ROTATION_NOTES: ReadonlySet<string> = new Set([NO_MEDIA_ACCOUNT_NOTE, NO_LOOSE_CHAT_NOTE]);

/**
 * AC-TSK-05 — why the employee's account cannot be handed a turn now (Vietnamese source text), or null when it can.
 * The task then waits for an account; it has not failed.
 */
export function turnBlockReason(a: Pick<Account, "state" | "quota"> | null | undefined, now: number): string | null {
  if (!a) return "Nhân viên chưa có tài khoản";
  if (accountTakesTurn(a, now)) return null;
  switch (a.state) {
    case "needs_login":
    case "new":
    case "logging_in":
      return "Tài khoản cần đăng nhập lại";
    case "limit_reached":
    case "ready":
    case "busy":
      return "Tài khoản đã hết lượt";
    case "proxy_error":
      return "Proxy của tài khoản đang lỗi";
    case "paused":
      return "Tài khoản đang tạm dừng";
    case "checkpoint":
      return "Muse yêu cầu kiểm tra bảo mật trên tài khoản";
    case "cooling_down":
      return "Tài khoản đang nghỉ sau nhiều lần lỗi";
    case "takeover":
      return "Tài khoản đang được điều khiển bằng tay";
    default:
      return "Tài khoản chưa sẵn sàng";
  }
}

// ------------------------------------------------------------------ Full Muse Pool Classification for Manual Binding (v1.0.13)

export type MuseBindCategory = "ready" | "needs_login" | "bound_other" | "unavailable";

export interface ClassifiedMuseAccount<T extends AccountLike = Account> {
  account: T;
  category: MuseBindCategory;
  /** True when weekly quota is exhausted with no extra tokens (still manually bindable if ready, just flagged). */
  quotaExhausted: boolean;
  /** Employee name currently bound to this account, when category === "bound_other". */
  ownerName: string | null;
  /** Short Vietnamese reason key when category === "unavailable". */
  reason: string | null;
}

export interface ClassifiedMusePool<T extends AccountLike = Account> {
  /** Ready & unbound — bindable with 1 click right now (quota-available sorted first, NEVER truncated). */
  ready: ClassifiedMuseAccount<T>[];
  /** `new` or `needs_login` & unbound — 1 click opens login and auto-binds when ready. */
  needsLogin: ClassifiedMuseAccount<T>[];
  /** Already attached to another employee (shown for full visibility across the account pool). */
  boundOther: ClassifiedMuseAccount<T>[];
  /** Temporarily busy / paused / proxy_error / checkpoint / limit_reached / logging_in / takeover. */
  unavailable: ClassifiedMuseAccount<T>[];
  /** Combined ordered list (ready -> needsLogin -> boundOther -> unavailable). */
  all: ClassifiedMuseAccount<T>[];
}

/**
 * Classifies EVERY Muse account in the user's pool for manual binding to an employee (`forEmployeeId`),
 * never silently dropping accounts past #4 or hiding accounts that need sign-in / are bound elsewhere.
 */
export function classifyMuseAccountsForBind<T extends AccountLike>(
  accounts: readonly T[],
  employees: readonly { id: string; name: string; accountId: string | null }[],
  now: number,
  forEmployeeId?: string | null,
): ClassifiedMusePool<T> {
  const ownerByAcc = new Map<string, { id: string; name: string }>();
  for (const e of employees) {
    if (e.accountId) ownerByAcc.set(e.accountId, { id: e.id, name: e.name });
  }

  const ready: ClassifiedMuseAccount<T>[] = [];
  const needsLogin: ClassifiedMuseAccount<T>[] = [];
  const boundOther: ClassifiedMuseAccount<T>[] = [];
  const unavailable: ClassifiedMuseAccount<T>[] = [];

  for (const acc of accounts) {
    const owner = ownerByAcc.get(acc.id) ?? null;
    if (owner && forEmployeeId && owner.id === forEmployeeId) {
      continue;
    }
    const quotaExhausted = quotaBlock(acc.quota, now) !== null;
    if (owner) {
      boundOther.push({ account: acc, category: "bound_other", quotaExhausted, ownerName: owner.name, reason: null });
      continue;
    }
    if (acc.state === "ready") {
      ready.push({ account: acc, category: "ready", quotaExhausted, ownerName: null, reason: null });
    } else if (acc.state === "new" || acc.state === "needs_login") {
      needsLogin.push({ account: acc, category: "needs_login", quotaExhausted, ownerName: null, reason: null });
    } else {
      unavailable.push({
        account: acc,
        category: "unavailable",
        quotaExhausted,
        ownerName: null,
        reason: turnBlockReason(acc, now),
      });
    }
  }

  const byAlias = (a: ClassifiedMuseAccount<T>, b: ClassifiedMuseAccount<T>) =>
    a.account.alias.localeCompare(b.account.alias, "zh-CN") || a.account.id.localeCompare(b.account.id);

  ready.sort((a, b) => Number(a.quotaExhausted) - Number(b.quotaExhausted) || byAlias(a, b));
  needsLogin.sort(byAlias);
  boundOther.sort(byAlias);
  unavailable.sort(byAlias);

  return {
    ready,
    needsLogin,
    boundOther,
    unavailable,
    all: [...ready, ...needsLogin, ...boundOther, ...unavailable],
  };
}

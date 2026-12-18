import type { ApiScope } from "../types";

// Build 4.0 AC-API-02 — what an API key or a connected app may do: read ⊂ generate ⊂ staff. Pure.

export const API_SCOPES: readonly ApiScope[] = ["read", "generate", "staff"];
const RANK: Record<ApiScope, number> = { read: 0, generate: 1, staff: 2 };

/** As Settings shows a key's permission (Vietnamese source text, translated when shown). */
export const API_SCOPE_LABEL: Record<ApiScope, string> = { read: "Chỉ xem tình trạng", generate: "Tạo và huỷ", staff: "Quản lý nhân viên" };

export function isApiScope(v: unknown): v is ApiScope {
  return typeof v === "string" && (API_SCOPES as readonly string[]).includes(v);
}

/** A stored permission this build does not know grants the least. */
export function parseApiScope(v: unknown): ApiScope {
  return isApiScope(v) ? v : "read";
}

export function scopeAllows(have: ApiScope, need: ApiScope): boolean {
  return RANK[have] >= RANK[need];
}

/** The permission a list of granted scope words amounts to (an OAuth grant, a stored app): the widest one in it. */
export function widestScope(scopes: readonly string[]): ApiScope {
  return scopes.includes("staff") ? "staff" : scopes.includes("generate") ? "generate" : "read";
}

/** Why a caller may not do something that needs `need` (Vietnamese source text). */
export function scopeRefusal(need: ApiScope): string {
  return need === "staff"
    ? "Khoá này không có quyền quản lý nhân viên — tạo khoá “Quản lý nhân viên”, hoặc kết nối lại ứng dụng và cho phép quyền đó"
    : "Khoá này chỉ có quyền xem — tạo khoá “Tạo và huỷ” để gửi lượt";
}

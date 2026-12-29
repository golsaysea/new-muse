import {
  CheckCircle2,
  KeyRound,
  MessageSquare,
  MonitorPlay,
  RefreshCw,
  Send,
  ShieldCheck,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { EXTERNAL_PLATFORM_META, type ExternalAccount } from "@shared/externalAccounts";
import { getLocale } from "@shared/i18n";
import type { Account, Job, Page } from "@shared/types";
import { Avatar } from "./Avatar";
import { Dialog } from "./Overlay";
import { Button, Pill, Spinner } from "./ui";
import { SpeakReplyButton } from "./VoiceControls";
import { call } from "../lib/api";
import { onEntity, pushToast, useUi } from "../lib/store";

export type QuickAvatarTarget =
  | { kind: "muse"; account: Account }
  | { kind: "external"; account: ExternalAccount };

type MenuState = {
  x: number;
  y: number;
  target: QuickAvatarTarget;
} | null;

type Listener = () => void;
let activeMenu: MenuState = null;
let activeChatTarget: QuickAvatarTarget | null = null;
const listeners = new Set<Listener>();

function emitOverlayChange(): void {
  for (const fn of listeners) fn();
}

export function openAvatarContextMenu(e: ReactMouseEvent, target: QuickAvatarTarget): void {
  e.preventDefault();
  e.stopPropagation();
  const maxX = Math.max(12, window.innerWidth - 240);
  const maxY = Math.max(12, window.innerHeight - 220);
  activeMenu = {
    x: Math.min(Math.max(12, e.clientX), maxX),
    y: Math.min(Math.max(12, e.clientY), maxY),
    target,
  };
  emitOverlayChange();
}

export function openQuickDirectChat(target: QuickAvatarTarget): void {
  activeMenu = null;
  activeChatTarget = target;
  emitOverlayChange();
}

export function closeAvatarContextMenu(): void {
  if (!activeMenu) return;
  activeMenu = null;
  emitOverlayChange();
}

export function closeQuickDirectChat(): void {
  if (!activeChatTarget) return;
  activeChatTarget = null;
  emitOverlayChange();
}

function useOverlayState() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((t) => t + 1);
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  }, []);
  return { menu: activeMenu, chatTarget: activeChatTarget };
}

/**
 * Global in-place overlays mounted once in App.tsx:
 * 1. Right-click context menu on ANY AI avatar (Automation Workbench / Sidebar) -> Direct chat OR in-place control window.
 * 2. In-place floating direct chat dialog right on the current screen (never navigates away).
 * 3. Floating bottom-right Takeover / Login bar whenever a Muse browser control window is active, so the user NEVER gets yanked to Accounts.
 */
export function GlobalQuickOverlays() {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const { menu, chatTarget } = useOverlayState();
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const externalAccounts = useUi((s) => s.snap?.externalAccounts ?? []);

  useEffect(() => {
    if (!menu) return;
    const onDown = () => closeAvatarContextMenu();
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") closeAvatarContextMenu();
    };
    window.addEventListener("click", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("click", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  const activeControlAccounts = useMemo(
    () => accounts.filter((a) => a.state === "takeover" || a.state === "logging_in"),
    [accounts],
  );

  const openControlInPlace = async (target: QuickAvatarTarget, relogin = false) => {
    closeAvatarContextMenu();
    try {
      if (target.kind === "muse") {
        if (relogin) {
          await call("account.openLogin", { id: target.account.id, site: "muse" }, { quiet: true });
          pushToast(
            {
              tone: "info",
              title: L(
                `已原地弹出「${target.account.alias}」登录窗（留在当前页，不跳转）`,
                `Opened "${target.account.alias}" login window in place`,
              ),
            },
            3500,
          );
        } else {
          await call("account.takeoverStart", { id: target.account.id, mode: "now", site: "muse" }, { quiet: true });
          pushToast(
            {
              tone: "ok",
              title: L(
                `已原地弹出「${target.account.alias}」控制窗（右下角可随时收回）`,
                `Opened "${target.account.alias}" control window in place`,
              ),
            },
            3500,
          );
        }
      } else {
        await call("extAcc.openBrowser", { id: target.account.id }, { quiet: true });
        pushToast(
          {
            tone: "ok",
            title: L(
              `已原地弹出「${target.account.alias}」独立浏览窗`,
              `Opened "${target.account.alias}" browser window in place`,
            ),
          },
          3000,
        );
      }
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 4500);
    }
  };

  const checkSessionInPlace = async (account: Account) => {
    closeAvatarContextMenu();
    try {
      const updated = await call<Account>("account.checkSession", { id: account.id }, { quiet: true });
      pushToast(
        {
          tone: updated.state === "ready" ? "ok" : "attention",
          title: L(
            `${updated.alias}：${updated.state === "ready" ? "会话就绪" : updated.state}`,
            `${updated.alias}: ${updated.state}`,
          ),
        },
        3000,
      );
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 4000);
    }
  };

  // Resolve freshest account snapshot for active quick chat modal
  const liveChatTarget = useMemo<QuickAvatarTarget | null>(() => {
    if (!chatTarget) return null;
    if (chatTarget.kind === "muse") {
      const fresh = accounts.find((a) => a.id === chatTarget.account.id) ?? chatTarget.account;
      return { kind: "muse", account: fresh };
    }
    const fresh = externalAccounts.find((a) => a.id === chatTarget.account.id) ?? chatTarget.account;
    return { kind: "external", account: fresh };
  }, [chatTarget, accounts, externalAccounts]);

  return (
    <>
      {/* 1. Right-Click AI Avatar Context Menu */}
      {menu && (
        <div
          role="menu"
          onClick={(e) => e.stopPropagation()}
          style={{ left: menu.x, top: menu.y }}
          className="glass-strong fixed z-[75] w-56 rounded-xl border border-line p-1.5 shadow-2xl"
        >
          <div className="flex items-center gap-2 border-b border-line px-2.5 py-1.5">
            {menu.target.kind === "muse" ? (
              <Avatar account={menu.target.account} size={22} showStatus={false} />
            ) : (
              <span className="flex size-5 items-center justify-center rounded-full bg-cyan-500/15 text-[10px] font-bold text-cyan-700 dark:text-cyan-300">
                AI
              </span>
            )}
            <span className="truncate text-xs font-semibold text-ink">{menu.target.account.alias}</span>
          </div>
          <button
            type="button"
            role="menuitem"
            onClick={() => openQuickDirectChat(menu.target)}
            className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink hover:bg-accent-soft/60"
          >
            <MessageSquare className="size-3.5 text-accent-ink" />
            <span>{L("当前页浮窗直接对话", "Quick Chat Here")}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => void openControlInPlace(menu.target, false)}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-ink hover:bg-ink/6"
          >
            <MonitorPlay className="size-3.5 text-ok-ink" />
            <span>{L("原地弹出控制窗（不跳页）", "Open Control Window Here")}</span>
          </button>
          {menu.target.kind === "muse" && (() => {
            const museAcc = menu.target.account;
            return (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void openControlInPlace(menu.target, true)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-ink-2 hover:bg-ink/6 hover:text-ink"
                >
                  <KeyRound className="size-3.5" />
                  <span>{L("原地重新登录", "Re-login Window Here")}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void checkSessionInPlace(museAcc)}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-xs text-ink-2 hover:bg-ink/6 hover:text-ink"
                >
                  <ShieldCheck className="size-3.5" />
                  <span>{L("检查会话状态", "Check Session")}</span>
                </button>
              </>
            );
          })()}
        </div>
      )}

      {/* 2. Floating Bottom-Right In-Place Takeover / Login Control Bar */}
      {activeControlAccounts.length > 0 && (
        <div className="fixed bottom-4 right-5 z-[60] flex max-w-md flex-col gap-2">
          {activeControlAccounts.map((acc) => {
            const isLogin = acc.state === "logging_in";
            return (
              <div
                key={acc.id}
                className="glass-strong flex items-center gap-2.5 rounded-2xl border border-accent/40 px-3.5 py-2 shadow-xl"
              >
                <Avatar account={acc} size={26} showStatus={false} />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-xs font-semibold text-ink">{acc.alias}</div>
                  <div className="text-[11px] text-ink-2">
                    {isLogin
                      ? L("登录窗已弹出 · 完成后点核验", "Login window open · click Verify when done")
                      : L("控制窗已原地打开（不跳页）", "Control window open in place")}
                  </div>
                </div>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={() =>
                    void call(isLogin ? "account.openLogin" : "account.takeoverStart", {
                      id: acc.id,
                      ...(isLogin ? { site: "muse" } : { mode: "now", site: "muse" }),
                    }).catch(() => undefined)
                  }
                >
                  {L("置顶", "Focus")}
                </Button>
                {isLogin ? (
                  <Button
                    size="sm"
                    variant="primary"
                    className="h-7 px-2.5 text-xs"
                    icon={<CheckCircle2 className="size-3.5" />}
                    onClick={() => void call("account.loginCheckNow", { id: acc.id }).catch(() => undefined)}
                  >
                    {L("我已登录", "Verify")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    variant="primary"
                    className="h-7 px-2.5 text-xs"
                    icon={<X className="size-3.5" />}
                    onClick={() => void call("account.takeoverEnd", { id: acc.id }).catch(() => undefined)}
                  >
                    {L("收回", "Done")}
                  </Button>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 3. In-Place Floating Quick Direct Chat Dialog */}
      {liveChatTarget && (
        <QuickDirectChatModal
          target={liveChatTarget}
          onClose={closeQuickDirectChat}
          onOpenControl={() => void openControlInPlace(liveChatTarget, false)}
          L={L}
        />
      )}
    </>
  );
}

interface ChatTurn {
  id: string;
  prompt: string;
  reply: string;
  state: string;
  error: string | null;
}

function QuickDirectChatModal({
  target,
  onClose,
  onOpenControl,
  L,
}: {
  target: QuickAvatarTarget;
  onClose: () => void;
  onOpenControl: () => void;
  L: (zh: string, en: string) => string;
}) {
  const [prompt, setPrompt] = useState("");
  const [sending, setSending] = useState(false);
  const [trackedIds, setTrackedIds] = useState<string[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [museJobs, setMuseJobs] = useState<Job[]>([]);
  const extJobs = useUi((s) => s.snap?.externalJobs ?? []);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (target.kind !== "muse") {
      setMuseJobs([]);
      return;
    }
    let alive = true;
    const accId = target.account.id;
    void call<Page<Job>>("job.query", { kind: "chat", accountId: accId, limit: 15, order: "desc" }, { quiet: true })
      .then((page) => {
        if (!alive) return;
        setMuseJobs(page?.items ?? []);
      })
      .catch(() => undefined);
    const unsub = onEntity((type, payload) => {
      if (type !== "job") return;
      const job = payload as Job;
      if (job.kind !== "chat") return;
      if (job.accountId !== accId && job.accountPref !== accId) return;
      setMuseJobs((prev) => {
        const idx = prev.findIndex((x) => x.id === job.id);
        if (idx >= 0) {
          const next = prev.slice();
          next[idx] = job;
          return next;
        }
        return [job, ...prev].slice(0, 30);
      });
    });
    return () => {
      alive = false;
      unsub();
    };
  }, [target.kind, target.account.id]);

  const turns = useMemo<ChatTurn[]>(() => {
    const out: ChatTurn[] = [];
    if (target.kind === "muse") {
      const relevant = museJobs
        .filter(
          (j) =>
            j.kind === "chat" &&
            (trackedIds.includes(j.id) ||
              ((j.accountId === target.account.id || j.accountPref === target.account.id) &&
                Date.now() - j.createdAt < 3_600_000)),
        )
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-12);
      for (const j of relevant) {
        out.push({
          id: j.id,
          prompt: j.prompt,
          reply: j.resultText || "",
          state: j.state,
          error: j.errorMessage ?? null,
        });
      }
    } else {
      const relevant = extJobs
        .filter((j) => j.kind === "chat" && (trackedIds.includes(j.id) || j.accountId === target.account.id))
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-12);
      for (const j of relevant) {
        out.push({
          id: j.id,
          prompt: j.prompt,
          reply: j.outputText || "",
          state: j.state,
          error: j.error ?? null,
        });
      }
    }
    return out;
  }, [target, museJobs, extJobs, trackedIds]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [turns.length, turns[turns.length - 1]?.reply]);

  const sendMessage = async () => {
    const text = prompt.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      if (target.kind === "muse") {
        const created = await call<{ job: Job }>(
          "chat.create",
          {
            prompt: text,
            referenceIds: [],
            accountPref: target.account.id,
            clientRequestId: `qchat_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
            ...(conversationId ? { conversationId } : {}),
          },
          { quiet: true },
        );
        const first = created?.job;
        if (first) {
          setTrackedIds((prev) => [...prev, first.id]);
          setMuseJobs((prev) => (prev.some((x) => x.id === first.id) ? prev : [first, ...prev]));
          if (first.conversationId) setConversationId(first.conversationId);
        }
      } else {
        const created = await call<{ id: string }>(
          "extJob.create",
          {
            platform: target.account.platform,
            accountPref: target.account.id,
            kind: "chat",
            prompt: text,
          },
          { quiet: true },
        );
        if (created?.id) setTrackedIds((prev) => [...prev, created.id]);
      }
      setPrompt("");
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 4500);
    } finally {
      setSending(false);
    }
  };

  const subtitle =
    target.kind === "muse"
      ? L("Muse 独立会话 · 留在当前页直接对话", "Muse direct session · stays on current screen")
      : `${EXTERNAL_PLATFORM_META[target.account.platform].shortLabel} · ${target.account.transport.toUpperCase()}`;

  return (
    <Dialog
      open
      onClose={onClose}
      title={L(`与「${target.account.alias}」直接对话`, `Direct Chat with "${target.account.alias}"`)}
      width={620}
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface/65 px-3 py-2 text-xs">
          <div className="flex items-center gap-2">
            {target.kind === "muse" ? <Avatar account={target.account} size={24} showStatus={false} /> : <Pill tone="accent">AI</Pill>}
            <span className="text-ink-2">{subtitle}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Button size="sm" variant="ghost" icon={<MonitorPlay className="size-3.5" />} onClick={onOpenControl}>
              {L("原地弹出控制窗", "Open Control Window")}
            </Button>
            {conversationId && (
              <Button size="sm" variant="ghost" icon={<RefreshCw className="size-3.5" />} onClick={() => setConversationId(null)}>
                {L("新开话题", "New Topic")}
              </Button>
            )}
          </div>
        </div>

        <div ref={listRef} className="scroll-area flex max-h-80 min-h-[200px] flex-col gap-2.5 rounded-xl border border-line bg-ink/3 p-3">
          {turns.length === 0 ? (
            <p className="my-auto text-center text-xs text-ink-2">
              {L("直接输入内容发给该 AI，回复会实时显示在这里，不会离开你当前的工作界面。", "Type a message below — replies stream right here without leaving your current screen.")}
            </p>
          ) : (
            turns.map((turn) => (
              <div key={turn.id} className="flex flex-col gap-1.5">
                <div className="ml-auto max-w-[85%] rounded-2xl bg-ink px-3.5 py-2 text-xs text-on-ink">
                  {turn.prompt}
                </div>
                <div className="mr-auto max-w-[92%] rounded-2xl border border-line bg-surface px-3.5 py-2.5 text-xs text-ink">
                  {turn.reply ? (
                    <>
                      <div className="whitespace-pre-wrap leading-relaxed">{turn.reply}</div>
                      <div className="mt-1.5 flex items-center gap-2">
                        <SpeakReplyButton id={turn.id} text={turn.reply} compact />
                      </div>
                    </>
                  ) : turn.error ? (
                    <span className="text-danger-ink">{turn.error}</span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5 text-ink-2">
                      <Spinner />
                      {L("AI 正在思考回复…", "AI is replying…")}
                    </span>
                  )}
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex items-end gap-2">
          <textarea
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                void sendMessage();
              }
            }}
            placeholder={L("输入指令或提问（Enter 发送，Shift+Enter 换行）…", "Ask or instruct this AI (Enter to send, Shift+Enter for newline)…")}
            className="min-w-0 flex-1 rounded-xl border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-accent focus:outline-none"
          />
          <Button variant="primary" icon={<Send className="size-4" />} loading={sending} disabled={!prompt.trim()} onClick={() => void sendMessage()}>
            {L("发送", "Send")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

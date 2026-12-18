import { ArrowLeft, ArrowRightLeft, Download, FileArchive, History, Pencil, Plus, RefreshCw, Send, Sparkles, Trash2, Unlink } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { APPLY_MODE_LABEL, SKIP_REASON_LABEL, type ApplyMode } from "@shared/employee/plan";
import { comparePaths, PROFILE_GROUP_LABEL, PROFILE_GROUPS, type ProfileGroup } from "@shared/employee/scope";
import { SWAP_REASON_LABEL, SWAP_STATE_LABEL, SWAP_STEPS, type EmployeeView, type SnapshotInfo, type Swap, type SwapState } from "@shared/employee/types";
import { plainPreview } from "@shared/employee/text";
import type { EmployeeDetail as Detail, ExportSaved, FileView, ProfileCard } from "@shared/employee/views";
import type { StatusTone } from "@shared/accountMachine";
import { formatBytes, formatDateTime, formatNumber } from "@shared/format";
import { t, tc } from "@shared/i18n";
import { Band, Disclosure, EmployeeAvatar, LiveNote, ProgressBar, useMeasure } from "../components/EmployeeBits";
import { Confirm, useOverlays } from "../components/Overlay";
import { Button, Empty, Pill, Segmented, Spinner, Switch } from "../components/ui";
import { HelpButton } from "../components/HelpButton";
import { act, call } from "../lib/api";
import { EMPLOYEE_TONE, employeeStatusLabel, formatAgo, formatSpan, useEmployee, useEmployeeDetail, useTaskList } from "../lib/employees";
import { useHotkey, useNow } from "../lib/hooks";
import { navigate } from "../lib/router";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";
import { AssignTaskDialog, EditEmployeeDialog, RemoveEmployeeDialog, swapCounts, SwapDialog } from "./EmployeeDialogs";
import { showTasksOf } from "./EmployeeHome";
import { FileDrawer } from "./FileDrawer";
import { TASK_ROW_H, TaskRow } from "./TaskRow";

// Build 4.0 S2 — everything about one employee on one page (AC-UI-02): who it is and what holds it now, its three
// cards, its skills, its last ten tasks, every change of account, every file and every backup. The header is live
// from the snapshot; the lists are re-read when the stored copy changes (lib/employees.ts).

const SWAP_TONE: Record<SwapState, StatusTone> = { running: "accent", done: "ok", failed: "danger", undone: "neutral" };
/** The files Muse itself names in capitals, as a person reads them. */
const CARD_TITLE: Record<string, string> = { "IDENTITY.md": "Identity", "SOUL.md": "Soul", "MEMORY.md": "Memory" };
/** A long list opens this many rows at a time. */
const PAGE = 200;

export function EmployeeDetail({ id }: { id: string }) {
  const e = useEmployee(id);
  const { detail, loading, error, missing, reload } = useEmployeeDetail(id);
  const now = useNow(30_000);
  const overlays = useOverlays();
  const [ref, width] = useMeasure<HTMLDivElement>();
  const [assigning, setAssigning] = useState(false);
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [swap, setSwap] = useState<{ preselect?: string | null; resume?: Swap | null } | null>(null);
  const [file, setFile] = useState<{ path: string; edit: boolean } | null>(null);
  const [busy, setBusy] = useState<"sync" | "export" | "detach" | "restore" | null>(null);
  const [detaching, setDetaching] = useState(false);
  const [restoring, setRestoring] = useState<SnapshotInfo | null>(null);

  // S3 — “N” gives this employee a task, unless something is open or the person is typing.
  useHotkey(
    (ev) => {
      if (ev.key.toLowerCase() !== "n" || ev.ctrlKey || ev.metaKey || ev.altKey || overlays.modal || overlays.side || !e) return;
      const el = ev.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      ev.preventDefault();
      setAssigning(true);
    },
    [overlays.modal, overlays.side, !!e],
  );

  if (missing || (!e && !loading))
    return (
      <div className="flex h-full flex-col px-8 pt-6">
        <BackLink />
        <div className="min-h-0 flex-1">
          <Empty
            title={t("Không tìm thấy nhân viên này")}
            body={t("Có thể nhân viên đã bị xoá.")}
            action={
              <Button variant="primary" onClick={() => navigate("/employees")}>
                {t("Về danh sách nhân viên")}
              </Button>
            }
          />
        </div>
      </div>
    );
  if (!e)
    return (
      <div className="flex h-full items-center justify-center gap-2 text-ink-2">
        <Spinner /> {t("Đang tải")}
      </div>
    );

  const hasAccount = e.accountId !== null;
  const held = e.status === "syncing" || e.status === "swapping";
  const wide = width === 0 || width >= 860;

  const syncNow = async () => {
    if (busy) return;
    setBusy("sync");
    const r = await act<{ changed: number }>("employee.sync", { id });
    setBusy(null);
    if (r) pushToast({ tone: "ok", title: r.changed > 0 ? t("Đã sao lưu · {n} tệp đổi", { n: formatNumber(r.changed) }) : t("Đã sao lưu · không có gì thay đổi") }, 3500);
  };
  const exportZip = async (snapshotId: string | null) => {
    if (busy) return;
    setBusy("export");
    const r = await act<ExportSaved>("employee.exportZip", { id, snapshotId });
    setBusy(null);
    if (!r?.saved) return;
    pushToast(
      {
        tone: "ok",
        title: t("Đã lưu {file}", { file: r.fileName }),
        body: r.ageMs === null ? t("{n} tệp", { n: formatNumber(r.files) }) : t("{n} tệp · bản sao lưu cách đây {span} (không đọc lại được tài khoản)", { n: formatNumber(r.files), span: formatSpan(r.ageMs) }),
      },
      6000,
    );
  };
  const detach = async () => {
    if (busy) return;
    setBusy("detach");
    const ok = (await act("employee.detach", { id })) !== undefined;
    setBusy(null);
    setDetaching(false);
    if (ok) pushToast({ tone: "ok", title: t("Đã gỡ tài khoản khỏi {name}", { name: e.name }) }, 3500);
  };
  const restore = async () => {
    if (!restoring || busy) return;
    setBusy("restore");
    const ok = (await act("employee.restore", { id, snapshotId: restoring.id })) !== undefined;
    setBusy(null);
    setRestoring(null);
    if (ok) pushToast({ tone: "ok", title: t("Đã khôi phục bản sao lưu") }, 3500);
  };

  const openSha = file ? (detail?.files.find((f) => f.path === file.path)?.sha256 ?? null) : null;
  return (
    <div ref={ref} className="scroll-area h-full px-8 pb-10 pt-6">
      <div className="mx-auto flex max-w-[1120px] flex-col gap-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1.5">
            <BackLink />
            <HelpButton className="text-ink-2 hover:text-ink" />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="primary" icon={<Send className="size-4" />} onClick={() => setAssigning(true)} title={t("Phím tắt: N")}>
              {t("Giao việc")}
            </Button>
            <Button icon={<RefreshCw className="size-4" />} loading={busy === "sync"} disabled={!hasAccount || held} onClick={() => void syncNow()} title={hasAccount ? undefined : t("Nhân viên chưa có tài khoản để sao lưu")}>
              {t("Sao lưu ngay")}
            </Button>
            <Button icon={<FileArchive className="size-4" />} loading={busy === "export"} disabled={held} onClick={() => void exportZip(null)}>
              {t("Xuất ZIP")}
            </Button>
            <Button variant="ghost" icon={<Pencil className="size-4" />} onClick={() => setEditing(true)}>
              {t("Sửa")}
            </Button>
          </div>
        </div>

        <Header employee={e} now={now} onSwap={() => setSwap({})} />
        <Notices employee={e} busy={busy === "sync"} onSwap={(preselect) => setSwap({ preselect })} onSync={() => void syncNow()} />

        {error && !detail ? (
          <Band
            tone="danger"
            actions={
              <Button size="sm" onClick={reload}>
                {t("Thử lại")}
              </Button>
            }
          >
            {t("Không đọc được hồ sơ: {error}", { error })}
          </Band>
        ) : !detail ? (
          <p className="flex items-center justify-center gap-2 py-10 text-ink-2">
            <Spinner /> {t("Đang tải hồ sơ")}
          </p>
        ) : (
          <>
            {error && (
              <Band
                tone="attention"
                actions={
                  <Button size="sm" onClick={reload}>
                    {t("Thử lại")}
                  </Button>
                }
              >
                {t("Không tải lại được hồ sơ: {error}. Bên dưới là dữ liệu đã tải lần trước.", { error })}
              </Band>
            )}
            <div className={cx("grid gap-4", wide ? "grid-cols-3" : "grid-cols-1")}>
              {detail.cards.map((c) => (
                <Card key={c.path} card={c} onOpen={(edit) => setFile({ path: c.path, edit })} />
              ))}
            </div>
            <Skills detail={detail} onOpen={(path) => setFile({ path, edit: false })} />
            <RecentTasks employee={e} now={now} narrow={!wide} onAssign={() => setAssigning(true)} />
            <SwapHistory swaps={detail.swaps} onResume={(s) => setSwap({ resume: s })} />
            <Disclosure title={t("Tất cả tệp")} count={formatNumber(detail.files.length)}>
              <Files files={detail.files} employee={e} onOpen={(path) => setFile({ path, edit: false })} />
            </Disclosure>
            <Disclosure title={t("Bản sao lưu")} count={formatNumber(detail.snapshots.length)}>
              <Snapshots snapshots={detail.snapshots} now={now} disabled={held || busy !== null} onExport={(s) => void exportZip(s.id)} onRestore={setRestoring} />
            </Disclosure>
            <Disclosure title={tc("section", "Thiết lập")}>
              <Settings employee={e} onDetach={() => setDetaching(true)} onRemove={() => setRemoving(true)} />
            </Disclosure>
          </>
        )}
      </div>

      <AssignTaskDialog open={assigning} employeeId={id} onClose={() => setAssigning(false)} />
      {editing && <EditEmployeeDialog employee={e} onClose={() => setEditing(false)} />}
      {removing && <RemoveEmployeeDialog employee={e} onClose={() => setRemoving(false)} onRemoved={() => navigate("/employees")} />}
      {swap && <SwapDialog employee={e} preselect={swap.preselect} resume={swap.resume} onClose={() => setSwap(null)} />}
      <FileDrawer employeeId={id} path={file?.path ?? null} sha={openSha} hasAccount={hasAccount} edit={file?.edit} onClose={() => setFile(null)} />
      <Confirm
        open={detaching}
        title={t("Gỡ tài khoản khỏi {name}?", { name: e.name })}
        body={t("App sao lưu lần cuối nếu còn nối được. Tài khoản {alias} thành tài khoản rời, tệp trên Muse không bị đụng. Hồ sơ ở máy còn nguyên; {name} cần một tài khoản khác để làm việc tiếp.", { alias: e.accountAlias ?? "", name: e.name })}
        confirmLabel={t("Gỡ tài khoản")}
        danger
        safeFocus
        busy={busy === "detach"}
        onCancel={() => setDetaching(false)}
        onConfirm={() => void detach()}
      />
      <Confirm
        open={restoring !== null}
        title={t("Khôi phục bản sao lưu {when}?", { when: restoring ? formatDateTime(restoring.createdAt) : "" })}
        body={
          hasAccount
            ? t("App sao lưu hiện trạng trước, rồi làm cho hồ sơ trên Muse đúng bằng bản này: ghi các tệp khác đi và xoá tệp thừa trong bộ nhớ và skill riêng. Tệp thiết lập không bị đụng.")
            : t("App chụp lại hiện trạng trước, rồi đưa hồ sơ ở máy về đúng bản này. Hồ sơ được nạp lên Muse khi bạn gắn tài khoản.")
        }
        confirmLabel={t("Khôi phục")}
        danger
        safeFocus
        busy={busy === "restore"}
        onCancel={() => setRestoring(null)}
        onConfirm={() => void restore()}
      />
    </div>
  );
}

function BackLink() {
  return (
    <button type="button" onClick={() => navigate("/employees")} className="flex items-center gap-1.5 rounded-md text-sm font-medium text-ink-2 hover:text-ink focus-visible:ring-2 focus-visible:ring-accent">
      <ArrowLeft className="size-4" aria-hidden />
      {t("Nhân viên")}
    </button>
  );
}

// ---------------------------------------------------------------- who it is, what holds it now

function Header({ employee: e, now, onSwap }: { employee: EmployeeView; now: number; onSwap: () => void }) {
  const status = employeeStatusLabel(e.status);
  return (
    <section className="glass-card flex flex-wrap items-start gap-x-8 gap-y-4 rounded-lg p-5" aria-label={e.name}>
      <div className="flex min-w-[260px] flex-1 items-start gap-4">
        <EmployeeAvatar avatar={e.avatar} size={64} />
        <div className="min-w-0 flex-1">
          <h1 className="break-words text-xl font-semibold text-ink" data-selectable>
            {e.name}
          </h1>
          <p className="font-mono text-sm text-ink-2" data-selectable>
            @{e.handle}
          </p>
          {e.description && (
            <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-2" data-selectable>
              {e.description}
            </p>
          )}
        </div>
      </div>
      <dl className="flex min-w-[260px] flex-col gap-2 text-sm">
        <div className="flex items-center gap-2">
          <Pill tone={EMPLOYEE_TONE[e.status]}>{status}</Pill>
          <LiveNote>{status}</LiveNote>
          {e.openTasks > 0 && <span className="text-ink-2">{t("{n} việc đang mở · {r} đang chạy", { n: formatNumber(e.openTasks), r: formatNumber(e.runningTasks) })}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <dt className="text-ink-2">{t("Tài khoản")}</dt>
          <dd className={cx("font-medium", e.accountAlias ? "text-ink" : "text-attention-ink")}>{e.accountAlias ?? t("Chưa gắn")}</dd>
          <Button size="sm" icon={<ArrowRightLeft className="size-4" />} disabled={e.status === "swapping" || e.status === "syncing"} onClick={onSwap}>
            {e.accountId ? t("Đổi tài khoản") : t("Gắn tài khoản")}
          </Button>
        </div>
        <div className="flex flex-wrap items-center gap-x-3">
          <dt className="text-ink-2">{t("Sao lưu")}</dt>
          <dd className="text-ink">
            {e.syncedAt ? formatAgo(e.syncedAt, now) : t("chưa có")} · {t("{n} tệp", { n: formatNumber(e.fileCount) })} · {formatBytes(e.totalBytes)}
          </dd>
        </div>
      </dl>
    </section>
  );
}

/** What needs a look right now, most pressing first, each with the one thing to do about it. */
function Notices({ employee: e, busy, onSwap, onSync }: { employee: EmployeeView; busy: boolean; onSwap: (preselect?: string | null) => void; onSync: () => void }) {
  const p = e.progress;
  const out: React.ReactNode[] = [];
  if (p)
    out.push(
      <Band key="progress" tone="accent" icon={<Spinner />}>
        <span className="mb-2 block">
          {p.kind === "swap"
            ? t("Đang đổi tài khoản · bước {step}/{of} — {what}", { step: p.step ?? 1, of: SWAP_STEPS.length, what: t(SWAP_STEPS[Math.max(0, Math.min(SWAP_STEPS.length, p.step ?? 1) - 1)]) })
            : p.total > 0
              ? t("Đang sao lưu · {done}/{total} tệp", { done: formatNumber(p.done), total: formatNumber(p.total) })
              : t("Đang sao lưu · đang xem tài khoản có gì")}
        </span>
        <ProgressBar done={p.done} total={p.total} label={p.kind === "swap" ? t("Tiến độ đổi tài khoản") : t("Tiến độ sao lưu")} />
      </Band>,
    );
  if (!e.accountId && e.status !== "swapping")
    out.push(
      <Band
        key="needs"
        tone="attention"
        actions={
          <Button size="sm" variant="primary" onClick={() => onSwap(e.suggestion?.accountId)}>
            {t("Gắn tài khoản")}
          </Button>
        }
      >
        {e.openTasks > 0 ? t("{name} chưa có tài khoản — {n} việc đang chờ.", { name: e.name, n: formatNumber(e.openTasks) }) : t("{name} chưa có tài khoản. Hồ sơ ở máy còn nguyên; gắn một tài khoản rời để làm việc.", { name: e.name })}
      </Band>,
    );
  else if (e.accountTrouble && e.status !== "swapping")
    out.push(
      <Band
        key="trouble"
        tone="attention"
        actions={
          e.suggestion ? (
            <Button size="sm" variant="primary" icon={<ArrowRightLeft className="size-4" />} onClick={() => onSwap(e.suggestion?.accountId)}>
              {t("Đổi sang {alias}", { alias: e.suggestion.alias })}
            </Button>
          ) : (
            <Button size="sm" onClick={() => navigate("/accounts")}>
              {t("Mở trang Tài khoản")}
            </Button>
          )
        }
      >
        <span className="font-medium">{e.accountTrouble === "needs_login" ? t("Tài khoản {alias} cần đăng nhập lại.", { alias: e.accountAlias ?? "" }) : t("Tài khoản {alias} đã hết lượt.", { alias: e.accountAlias ?? "" })}</span>{" "}
        {e.suggestion ? t("Có thể chuyển {name} sang một tài khoản rời để làm tiếp.", { name: e.name }) : t("Không có tài khoản rời nào dùng được ngay — thêm hoặc đăng nhập một tài khoản khác.")}
      </Band>,
    );
  if (e.syncError)
    out.push(
      <Band
        key="sync"
        tone="danger"
        actions={
          <Button size="sm" loading={busy} disabled={!e.accountId || e.status === "syncing" || e.status === "swapping"} onClick={onSync}>
            {t("Thử lại")}
          </Button>
        }
      >
        <span className="font-medium">{t("Lần sao lưu gần nhất chưa xong")}</span> — {t(e.syncError)}
      </Band>,
    );
  if (e.skipped.length > 0) out.push(<Band key="skipped" tone="neutral">{t("{n} tệp trên Muse không được sao lưu (quá lớn hoặc tên lạ) — xem trong “Tất cả tệp”.", { n: formatNumber(e.skipped.length) })}</Band>);
  return out.length ? <div className="flex flex-col gap-3">{out}</div> : null;
}

// ---------------------------------------------------------------- S2a — Identity, Soul, Memory

function Card({ card, onOpen }: { card: ProfileCard; onOpen: (edit: boolean) => void }) {
  const title = CARD_TITLE[card.path] ?? card.path;
  return (
    <section className="glass-card flex min-h-[188px] min-w-0 flex-col rounded-lg p-5" aria-label={title}>
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-md font-semibold text-ink">{title}</h2>
        <span className="font-mono text-xs text-ink-2">{card.path}</span>
      </div>
      {card.exists ? (
        <>
          {card.text.trim() ? (
            <p className="mt-2 line-clamp-6 min-h-0 flex-1 whitespace-pre-wrap break-words text-sm leading-relaxed text-ink-2" data-selectable>
              {plainPreview(card.text)}
            </p>
          ) : (
            <p className="mt-2 flex-1 text-sm text-ink-2">{t("Tệp trống")}</p>
          )}
          <div className="mt-3 flex gap-2">
            <Button size="sm" onClick={() => onOpen(false)} aria-label={t("Mở {file}", { file: title })}>
              {t("Mở")}
            </Button>
            <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => onOpen(true)} aria-label={t("Sửa {file}", { file: title })}>
              {t("Sửa")}
            </Button>
          </div>
        </>
      ) : (
        <>
          <p className="mt-2 flex-1 text-sm text-ink-2">{t("Chưa có tệp này")}</p>
          <div className="mt-3">
            <Button size="sm" icon={<Plus className="size-4" />} onClick={() => onOpen(true)} aria-label={t("Tạo {file}", { file: title })}>
              {t("Tạo")}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

function Block({ title, count, aside, children }: { title: string; count?: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="glass-card rounded-lg p-5">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-md font-semibold text-ink">
          {title}
          {/* A real space keeps the heading's name readable ("Skill 2", not "Skill2"). */}
          {count !== undefined && " "}
          {count !== undefined && <span className="ml-1 font-mono text-sm font-normal text-ink-2">{count}</span>}
        </h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

function Skills({ detail, onOpen }: { detail: Detail; onOpen: (path: string) => void }) {
  return (
    <Block title={t("Skill")} count={formatNumber(detail.skills.length)}>
      {detail.skills.length === 0 ? (
        <p className="text-sm text-ink-2">{t("Chưa có skill riêng. Skill mà nhân viên tự viết trên Muse sẽ hiện ở đây sau lần sao lưu kế tiếp.")}</p>
      ) : (
        <ul className="flex flex-col gap-1" aria-label={t("Skill")}>
          {detail.skills.map((s) => (
            <li key={s.dir}>
              <button type="button" onClick={() => onOpen(s.path)} className="flex w-full items-start gap-3 rounded-[12px] px-3 py-2 text-left hover:bg-ink/4 focus-visible:ring-2 focus-visible:ring-accent" aria-label={t("Mở skill {name}", { name: s.name })}>
                <Sparkles className="mt-0.5 size-4 shrink-0 text-ink-2" aria-hidden />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-ink">{s.name}</span>
                  {s.description && <span className="line-clamp-2 block text-sm text-ink-2">{s.description}</span>}
                </span>
                <span className="shrink-0 font-mono text-xs text-ink-2">{t("{n} tệp", { n: formatNumber(s.files) })}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------- the last ten tasks

function RecentTasks({ employee: e, now, narrow, onAssign }: { employee: EmployeeView; now: number; narrow: boolean; onAssign: () => void }) {
  const list = useTaskList({ employee: e.id }, { key: e.id, limit: 10 });
  const items = list.items.slice(0, 10);
  return (
    <Block
      title={t("Việc gần đây")}
      aside={
        items.length > 0 ? (
          <Button size="sm" variant="ghost" onClick={() => showTasksOf(e.id)}>
            {t("Xem tất cả")}
          </Button>
        ) : undefined
      }
    >
      {list.error ? (
        <Band
          tone="danger"
          actions={
            <Button size="sm" onClick={list.reload}>
              {t("Thử lại")}
            </Button>
          }
        >
          {t("Không đọc được danh sách việc: {error}", { error: list.error })}
        </Band>
      ) : items.length === 0 ? (
        list.loading ? (
          <p className="flex items-center gap-2 text-sm text-ink-2">
            <Spinner /> {t("Đang tải")}
          </p>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-ink-2">{t("Chưa giao việc nào cho {name}.", { name: e.name })}</p>
            <Button size="sm" icon={<Send className="size-4" />} onClick={onAssign}>
              {t("Giao việc")}
            </Button>
          </div>
        )
      ) : (
        <div role="list" aria-label={t("Việc gần đây")} className="-mx-1" style={{ minHeight: items.length * TASK_ROW_H }}>
          {items.map((task) => (
            <TaskRow key={task.seq} task={task} now={now} narrow={narrow} showEmployee={false} onOpen={(c) => navigate(`/employees/${e.id}/tasks/${c}`)} />
          ))}
        </div>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------- every change of account

function SwapHistory({ swaps, onResume }: { swaps: Swap[]; onResume: (s: Swap) => void }) {
  const [limit, setLimit] = useState(10);
  return (
    <Block title={t("Lịch sử đổi tài khoản")} count={formatNumber(swaps.length)}>
      {swaps.length === 0 ? (
        <p className="text-sm text-ink-2">{t("Chưa đổi tài khoản lần nào.")}</p>
      ) : (
        <>
          <ul className="flex flex-col divide-y divide-line" aria-label={t("Lịch sử đổi tài khoản")}>
            {swaps.slice(0, limit).map((s) => (
              <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2.5 text-sm">
                <span className="w-[132px] shrink-0 font-mono text-xs text-ink-2">{formatDateTime(s.startedAt)}</span>
                <span className="min-w-0 flex-1 basis-[240px]">
                  <span className="block truncate font-medium text-ink">
                    {s.fromAlias ?? t("Chưa gắn")} <span aria-hidden>→</span>
                    <span className="sr-only">{t("sang")}</span> {s.toAlias}
                  </span>
                  <span className="block truncate text-ink-2">
                    {t(APPLY_MODE_LABEL[s.mode])} · {t(SWAP_REASON_LABEL[s.reason])}
                    {s.state === "done" || s.state === "undone" ? ` · ${swapCounts(s)}` : ""}
                    {s.sourceAgeMs !== null ? ` · ${t("từ bản sao lưu cách đó {span}", { span: formatSpan(s.sourceAgeMs) })}` : ""}
                  </span>
                  {s.state === "failed" && s.error && (
                    <span className="block break-words text-danger-ink">
                      {t(s.error)}
                      {s.errorPath ? ` (${s.errorPath})` : ""}
                    </span>
                  )}
                </span>
                <Pill tone={SWAP_TONE[s.state]}>{t(SWAP_STATE_LABEL[s.state])}</Pill>
                {s.state === "failed" && (
                  <Button size="sm" icon={<History className="size-4" />} onClick={() => onResume(s)} aria-label={t("Xử lý lần đổi sang {alias}", { alias: s.toAlias })}>
                    {t("Thử lại / Hoàn tác")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {swaps.length > limit && (
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => setLimit((n) => n + 20)}>
              {t("Hiện thêm {n}", { n: formatNumber(Math.min(20, swaps.length - limit)) })}
            </Button>
          )}
        </>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------- S2b — every file

function Files({ files, employee: e, onOpen }: { files: FileView[]; employee: EmployeeView; onOpen: (path: string) => void }) {
  const groups = useMemo(() => {
    const by = new Map<ProfileGroup, FileView[]>();
    for (const f of files) by.set(f.group, [...(by.get(f.group) ?? []), f]);
    for (const list of by.values()) list.sort((a, b) => comparePaths(a.path, b.path));
    return PROFILE_GROUPS.map((g) => ({ group: g, list: by.get(g) ?? [] })).filter((g) => g.list.length > 0);
  }, [files]);
  if (files.length === 0 && e.skipped.length === 0) return <p className="text-sm text-ink-2">{e.accountId ? t("Hồ sơ chưa có tệp nào — bấm “Sao lưu ngay” để đọc từ tài khoản.") : t("Hồ sơ chưa có tệp nào. Tạo tệp từ ba thẻ ở trên, hoặc gắn một tài khoản để nhận tệp của nó.")}</p>;
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => (
        <FileGroup key={g.group} title={t(PROFILE_GROUP_LABEL[g.group])} note={g.group === "config" ? t("chỉ sao lưu — app không sửa và không nạp lại") : undefined} files={g.list} onOpen={onOpen} />
      ))}
      {e.skipped.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-semibold text-ink-2">{t("Không sao lưu được")}</h3>
          <ul className="flex flex-col">
            {e.skipped.map((s) => (
              <li key={s.path} className="flex items-center gap-3 px-3 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate font-mono text-ink-2" title={s.path}>
                  {s.path}
                </span>
                <Pill tone="attention">{t(SKIP_REASON_LABEL[s.reason])}</Pill>
                <span className="w-[72px] shrink-0 text-right font-mono text-xs text-ink-2">{formatBytes(s.size)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function FileGroup({ title, note, files, onOpen }: { title: string; note?: string; files: FileView[]; onOpen: (path: string) => void }) {
  const [limit, setLimit] = useState(PAGE);
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold text-ink-2">
        {title} <span className="font-mono font-normal">{formatNumber(files.length)}</span>
        {note && <span className="font-normal"> · {note}</span>}
      </h3>
      <ul className="flex flex-col" aria-label={title}>
        {files.slice(0, limit).map((f) => (
          <li key={f.path}>
            <button type="button" onClick={() => onOpen(f.path)} className="flex w-full items-center gap-3 rounded-[10px] px-3 py-1.5 text-left text-sm hover:bg-ink/4 focus-visible:ring-2 focus-visible:ring-accent">
              <span className="min-w-0 flex-1 truncate font-mono text-ink" title={f.path}>
                {f.path}
              </span>
              <span className="w-[72px] shrink-0 text-right font-mono text-xs text-ink-2">{formatBytes(f.size)}</span>
            </button>
          </li>
        ))}
      </ul>
      {files.length > limit && (
        <Button size="sm" variant="ghost" className="mt-1" onClick={() => setLimit((n) => n + PAGE)}>
          {t("Hiện thêm {n}", { n: formatNumber(Math.min(PAGE, files.length - limit)) })}
        </Button>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- S2d — backups

function Snapshots({ snapshots, now, disabled, onExport, onRestore }: { snapshots: SnapshotInfo[]; now: number; disabled: boolean; onExport: (s: SnapshotInfo) => void; onRestore: (s: SnapshotInfo) => void }) {
  const [limit, setLimit] = useState(30);
  if (snapshots.length === 0) return <p className="text-sm text-ink-2">{t("Chưa có bản sao lưu")}</p>;
  return (
    <>
      <p className="mb-2 text-sm text-ink-2">{t("App giữ 30 bản mới nhất và mỗi ngày một bản trong 30 ngày. Khôi phục một bản thì hiện trạng được chụp lại trước.")}</p>
      <ul className="flex flex-col divide-y divide-line" aria-label={t("Bản sao lưu")}>
        {snapshots.slice(0, limit).map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-sm">
            <span className="w-[132px] shrink-0 font-mono text-xs text-ink-2" title={formatAgo(s.createdAt, now)}>
              {formatDateTime(s.createdAt)}
            </span>
            <span className="min-w-0 flex-1 basis-[200px]">
              <span className="block truncate text-ink">{t(s.reason)}</span>
              <span className="block truncate text-ink-2">
                {t("{n} tệp", { n: formatNumber(s.fileCount) })} · {formatBytes(s.totalBytes)}
                {s.accountAlias ? ` · ${s.accountAlias}` : ""}
              </span>
            </span>
            <Button size="sm" variant="ghost" icon={<Download className="size-4" />} disabled={disabled} onClick={() => onExport(s)} aria-label={t("Tải ZIP bản {when}", { when: formatDateTime(s.createdAt) })}>
              {t("Tải ZIP")}
            </Button>
            <Button size="sm" disabled={disabled} onClick={() => onRestore(s)} aria-label={t("Khôi phục bản {when}", { when: formatDateTime(s.createdAt) })}>
              {t("Khôi phục")}
            </Button>
          </li>
        ))}
      </ul>
      {snapshots.length > limit && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setLimit((n) => n + 30)}>
          {t("Hiện thêm {n}", { n: formatNumber(Math.min(30, snapshots.length - limit)) })}
        </Button>
      )}
    </>
  );
}

// ---------------------------------------------------------------- settings

function Settings({ employee: e, onDetach, onRemove }: { employee: EmployeeView; onDetach: () => void; onRemove: () => void }) {
  const [saving, setSaving] = useState(false);
  // The switch answers at once and falls back to what main says if the change is refused.
  const [auto, setAuto] = useState(e.autoSwap);
  useEffect(() => setAuto(e.autoSwap), [e.autoSwap]);
  const update = async (patch: { autoSwap?: boolean; swapMode?: ApplyMode }) => {
    setSaving(true);
    const ok = (await act("employee.update", { id: e.id, ...patch })) !== undefined;
    setSaving(false);
    if (!ok && patch.autoSwap !== undefined) setAuto(e.autoSwap);
  };
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-[320px]">
          <p className="text-sm font-medium text-ink">{t("Tự thay tài khoản")}</p>
          <p className="text-sm leading-relaxed text-ink-2">{t("Khi tài khoản phải đăng nhập lại hoặc hết lượt, app tự chọn một tài khoản rời (sẵn sàng, chưa gắn ai, còn lượt) và nạp hồ sơ sang. Tài khoản bị kiểm tra bảo mật hay bị khoá thì không bao giờ tự thay.")}</p>
        </div>
        <Switch
          label={t("Tự thay tài khoản")}
          checked={auto}
          disabled={saving}
          onChange={(v) => {
            setAuto(v);
            void update({ autoSwap: v });
          }}
        />
      </div>
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="min-w-0 flex-1 basis-[320px]">
          <p className="text-sm font-medium text-ink">{t("Cách nạp khi đổi tài khoản")}</p>
          <p className="text-sm leading-relaxed text-ink-2">
            {e.swapMode === "clean" ? t("Làm sạch rồi nạp: xoá tệp bộ nhớ và skill riêng sẵn có trên tài khoản đích trước khi nạp. App luôn sao lưu tài khoản đích trước.") : t("Nạp thêm: ghi hồ sơ lên tài khoản đích, giữ lại tệp sẵn có không trùng tên.")}
          </p>
        </div>
        <Segmented<ApplyMode>
          label={t("Cách nạp khi đổi tài khoản")}
          size="sm"
          value={e.swapMode}
          onChange={(v) => void update({ swapMode: v })}
          options={[
            { value: "merge", label: t(APPLY_MODE_LABEL.merge), disabled: saving },
            { value: "clean", label: t(APPLY_MODE_LABEL.clean), disabled: saving },
          ]}
        />
      </div>
      <div className="flex flex-wrap gap-2 border-t border-line pt-4">
        {e.accountId && (
          <Button icon={<Unlink className="size-4" />} disabled={e.status === "swapping" || e.status === "syncing"} onClick={onDetach}>
            {t("Gỡ tài khoản")}
          </Button>
        )}
        <Button variant="danger" icon={<Trash2 className="size-4" />} onClick={onRemove}>
          {t("Xoá nhân viên")}
        </Button>
      </div>
    </div>
  );
}

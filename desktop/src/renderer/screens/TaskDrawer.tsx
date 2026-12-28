import { publicMuseText } from "@shared/museChoices";
import { Ban, Copy, ExternalLink, Eye, FileText, FolderOpen, RotateCcw, Send, Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { canOpenFile, canPreviewText } from "@shared/chat";
import { mergeDictatedText } from "@shared/voice";
import { SpeakReplyButton, VoiceInputButton } from "../components/VoiceControls";
import { parseTaskCode, SENT_NO_RESULT, TASK_PROMPT_MAX, taskActions, taskEventText, validateTaskInput } from "@shared/employee/tasks";
import type { TaskDetail, TaskFileView, TaskTurnView } from "@shared/employee/views";
import { formatBytes, formatElapsed, formatNumber, formatUntil } from "@shared/format";
import { getLocale, t } from "@shared/i18n";
import { Band, LiveNote, TextArea } from "../components/EmployeeBits";
import { Confirm, Drawer } from "../components/Overlay";
import { Button, Pill, Spinner } from "../components/ui";
import { act, call } from "../lib/api";
import { charCount, giverLabel, TASK_TONE, taskLabel, useEmployee, useTaskDetail } from "../lib/employees";
import { useNow, useWindowWidth } from "../lib/hooks";
import { navigate } from "../lib/router";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";
import { AnswerBody, copyText, TextPreview } from "./ChatResult";

// Build 4.0 S4 — one task: its code, what was asked, what Muse answered (shown as safe Markdown), the files that came
// back, the log, and what may be done to it in its state (AC-UI-03, AC-TSK-04).

/** Long requests and answers are folded to this many characters until asked for. */
const FOLD = 1_200;

export function TaskDrawer({ code, onClose }: { code: string | null; onClose: () => void }) {
  const valid = code !== null && parseTaskCode(code) !== null;
  const { detail, loading, error, missing, reload } = useTaskDetail(valid ? code : null);
  const width = Math.min(600, useWindowWidth() - 24);
  const task = detail?.task ?? null;
  const [confirm, setConfirm] = useState<"cancel" | "remove" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  useEffect(() => {
    setConfirm(null);
    setBusy(null);
  }, [code]);

  const run = async (name: "task.cancel" | "task.rerun" | "task.remove", done: string) => {
    if (!task || busy) return;
    setBusy(name);
    const ok = (await act(name, { code: task.code })) !== undefined;
    setBusy(null);
    setConfirm(null);
    if (!ok) return;
    pushToast({ tone: "ok", title: done }, 3000);
    if (name === "task.remove") onClose();
  };

  const actions = task ? taskActions(task.state) : [];
  const ended = !!task && task.endedAt !== null && !actions.includes("cancel");
  return (
    <Drawer
      open={code !== null}
      onClose={onClose}
      width={width}
      floating
      label={task ? t("Việc {code}", { code: task.code }) : t("Chi tiết việc")}
      title={
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{task?.code ?? code}</span>
          {task && <Pill tone={TASK_TONE[task.state]}>{taskLabel(task.state)}</Pill>}
          {task && <LiveNote>{taskLabel(task.state)}</LiveNote>}
        </span>
      }
      footer={
        task ? (
          <>
            {actions.includes("rerun") && (
              <Button variant="primary" icon={<RotateCcw className="size-4" />} loading={busy === "task.rerun"} onClick={() => void run("task.rerun", t("Đã xếp {code} chạy lại", { code: task.code }))}>
                {t("Chạy lại")}
              </Button>
            )}
            {actions.includes("cancel") && (
              <Button icon={<Ban className="size-4" />} onClick={() => setConfirm("cancel")}>
                {t("Huỷ việc")}
              </Button>
            )}
            <Button variant="ghost" icon={<Copy className="size-4" />} onClick={() => copyText(task.code, t("Đã chép mã {code}", { code: task.code }))}>
              {t("Chép mã")}
            </Button>
            {ended && (
              <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirm("remove")}>
                {t("Xoá việc")}
              </Button>
            )}
          </>
        ) : undefined
      }
    >
      {!valid || missing ? (
        <p className="py-10 text-center text-ink-2">{t("Không tìm thấy việc này — có thể nó đã bị xoá.")}</p>
      ) : error && !detail ? (
        <Band
          tone="danger"
          actions={
            <Button size="sm" onClick={reload}>
              {t("Thử lại")}
            </Button>
          }
        >
          {error}
        </Band>
      ) : !detail || !task ? (
        <p className="flex items-center justify-center gap-2 py-10 text-ink-2">{loading && <Spinner />} {t("Đang tải")}</p>
      ) : (
        <div className="flex flex-col gap-5 pb-2">
          {error && (
            <Band
              tone="attention"
              actions={
                <Button size="sm" onClick={reload}>
                  {t("Thử lại")}
                </Button>
              }
            >
              {t("Không tải lại được việc này: {error}. Bên dưới là dữ liệu đã tải lần trước.", { error })}
            </Band>
          )}
          <header className="flex flex-col gap-1">
            <h2 className="break-words text-lg font-semibold text-ink" data-selectable>
              {task.title}
            </h2>
            <p className="text-sm text-ink-2">
              <button type="button" className="font-medium text-accent-ink hover:underline" onClick={() => navigate(`/employees/${task.employeeId}`)}>
                {task.employeeName}
              </button>
              {" · "}
              {t("Người giao: {who}", { who: giverLabel(task) })}
              {" · "}
              {formatUntil(task.createdAt, Date.now())}
            </p>
          </header>
          {task.autonomous && <Band tone="neutral">{t("Tự quyết: {count}/6 lượt", { count: task.autoReplyCount ?? 0 })}</Band>}
          <StateNote detail={detail} />
          <Section title={t("Yêu cầu")}>
            <Folded text={task.prompt} />
          </Section>
          {detail.turns.map((turn) => (
            <Turn key={turn.no} turn={turn} rerun={rerunTurns(detail.events).has(turn.no)} />
          ))}
          {actions.includes("reply") && <ReplyBox code={task.code} options={detail.turns.at(-1)?.answer?.choices?.flatMap(c => c.options) ?? []} />}
          <Section title={t("Dòng việc")}>
            <ol className="flex flex-col gap-1.5" aria-label={t("Dòng việc")}>
              {detail.events.map((ev) => (
                <li key={ev.id} className="flex gap-3 text-sm">
                  <span className="w-[104px] shrink-0 font-mono text-xs leading-5 text-ink-2">{formatUntil(ev.at, Date.now())}</span>
                  <span className={cx("min-w-0 flex-1 break-words", ev.kind === "failed" ? "text-danger-ink" : "text-ink")} data-selectable>
                    {taskEventText(ev.kind, ev.data, getLocale())}
                  </span>
                </li>
              ))}
            </ol>
          </Section>
        </div>
      )}
      <Confirm
        open={confirm === "cancel"}
        title={t("Huỷ việc {code}?", { code: task?.code ?? "" })}
        body={task?.state === "running" ? t("App ngừng chờ câu trả lời và báo Muse dừng lượt này. Phần Muse đã làm tới đâu thì không lấy lại được.") : t("Việc chưa bắt đầu nên không có gì gửi tới Muse.")}
        confirmLabel={t("Huỷ việc")}
        cancelLabel={t("Không")}
        danger
        safeFocus
        busy={busy === "task.cancel"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void run("task.cancel", t("Đã huỷ {code}", { code: task?.code ?? "" }))}
      />
      <Confirm
        open={confirm === "remove"}
        title={t("Xoá việc {code}?", { code: task?.code ?? "" })}
        body={t("Việc và dòng việc của nó bị xoá khỏi danh sách. Câu trả lời và tệp Muse trả về vẫn còn trong Hàng chờ và Thư viện.")}
        confirmLabel={t("Xoá việc")}
        cancelLabel={t("Không")}
        danger
        safeFocus
        busy={busy === "task.remove"}
        onCancel={() => setConfirm(null)}
        onConfirm={() => void run("task.remove", t("Đã xoá {code}", { code: task?.code ?? "" }))}
      />
    </Drawer>
  );
}

function Section({ title, children, aside }: { title: string; children: React.ReactNode; aside?: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-ink-2">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

/** Text as it was written (never read as Markdown: it is what a person or an agent typed). */
function Folded({ text }: { text: string }) {
  const [full, setFull] = useState(false);
  const long = text.length > FOLD;
  return (
    <div className="rounded-[12px] bg-ink/4 px-4 py-3">
      <p className="whitespace-pre-wrap break-words text-base leading-6 text-ink" data-selectable>
        {long && !full ? `${text.slice(0, FOLD)}…` : text}
      </p>
      {long && (
        <button type="button" className="mt-2 text-sm font-semibold text-accent-ink hover:underline" aria-expanded={full} onClick={() => setFull((f) => !f)}>
          {full ? t("Thu gọn") : t("Xem đầy đủ")}
        </button>
      )}
    </div>
  );
}

/** What the state means right now and the one thing to do about it. */
function StateNote({ detail }: { detail: NonNullable<ReturnType<typeof useTaskDetail>["detail"]> }) {
  const { task, turns } = detail;
  const running = task.state === "running";
  const tick = useNow(1000, running);
  const employee = useEmployee(task.employeeId);
  const last = turns[turns.length - 1];
  if (running) {
    const since = last?.startedAt ?? task.updatedAt;
    return (
      <Band tone="accent" icon={<Spinner />}>
        {t("Đang chờ Muse trả lời")} · <span className="font-mono">{formatElapsed(tick - since)}</span>
      </Band>
    );
  }
  if (task.state === "queued") return <Band tone="neutral">{task.note ? t(task.note) : t("Đang chờ tới lượt — nhân viên làm xong việc trước thì việc này bắt đầu.")}</Band>;
  if (task.state === "waiting_account")
    return (
      <Band
        tone="attention"
        actions={
          employee ? (
            <Button size="sm" onClick={() => navigate(`/employees/${employee.id}`)}>
              {t("Mở trang nhân viên")}
            </Button>
          ) : undefined
        }
      >
        {task.note ? t(task.note) : t("Đang chờ nhân viên có tài khoản dùng được.")}
      </Band>
    );
  if (task.state === "failed") {
    const lost = task.error === SENT_NO_RESULT;
    return (
      <Band
        tone="danger"
        actions={
          lost && task.jobId ? (
            <Button size="sm" onClick={() => navigate(`/queue/${task.jobId}`)}>
              {t("Mở trong Hàng chờ")}
            </Button>
          ) : undefined
        }
      >
        <span className="font-medium">{task.error ? t(task.error) : t("Việc bị lỗi")}</span>
        <span className="block text-ink-2">{lost ? t("Tin đã tới Muse nhưng app chưa lấy được câu trả lời. Mở lượt này trong Hàng chờ để lấy kết quả; “Chạy lại” sẽ gửi tin thêm một lần nữa.") : t("“Chạy lại” gửi lại đúng tin cuối. App không tự gửi lại.")}</span>
      </Band>
    );
  }
  if (task.state === "cancelled") return <Band tone="neutral">{task.error ? t(task.error) : t("Việc đã bị huỷ. “Chạy lại” gửi lại tin cuối.")}</Band>;
  return null;
}

/** Every turn after the first was asked for by a follow-up or by “Chạy lại”, in the order of the log: which were re-runs. */
function rerunTurns(events: TaskDetail["events"]): Set<number> {
  const out = new Set<number>();
  let no = 1;
  for (const ev of events) {
    if (ev.kind !== "replied" && ev.kind !== "rerun") continue;
    no++;
    if (ev.kind === "rerun") out.add(no);
  }
  return out;
}

function Turn({ turn, rerun }: { turn: TaskTurnView; rerun: boolean }) {
  const [full, setFull] = useState(false);
  const answer = turn.answer;
  const long = !!answer && answer.text.length > FOLD;
  return (
    <>
      {turn.no > 1 && (
        <Section title={turn.origin === "autonomous" ? t("Tự quyết · lượt {no}", { no: turn.no }) : rerun ? t("Chạy lại · lượt {no}", { no: turn.no }) : t("Nhắn tiếp · lượt {no}", { no: turn.no })} aside={turn.carried ? <Pill tone="neutral">{t("Hội thoại mới")}</Pill> : undefined}>
          <Folded text={turn.message} />
        </Section>
      )}
      {(answer || turn.files.length > 0 || turn.state === "failed") && (
        <Section
          title={turn.no > 1 ? t("Kết quả · lượt {no}", { no: turn.no }) : t("Kết quả")}
          aside={
            answer ? (
              <div className="flex items-center gap-1">
                <SpeakReplyButton compact id={`task-turn-${turn.no}-${turn.startedAt ?? 0}`} text={answer.text} />
                <Button size="sm" variant="ghost" icon={<Copy className="size-4" />} onClick={() => copyText(answer.text, t("Đã chép câu trả lời"))}>
                  {t("Chép")}
                </Button>
              </div>
            ) : undefined
          }
        >
          {answer && (
            <div className="rounded-[12px] bg-surface/70 px-4 py-3 ring-1 ring-line">
              <AnswerBody text={answer.choices?.length ? publicMuseText(answer.text) : answer.text} clamp={long && !full} />
              {long && (
                <button type="button" className="mt-2 text-sm font-semibold text-accent-ink hover:underline" aria-expanded={full} onClick={() => setFull((f) => !f)}>
                  {full ? t("Thu gọn") : t("Xem đầy đủ")}
                </button>
              )}
              {answer.truncated && <p className="mt-2 text-sm text-ink-2">{t("Câu trả lời dài hơn giới hạn hiển thị — bản đầy đủ nằm trong tệp đính kèm.")}</p>}
            </div>
          )}
          {!answer && turn.state === "failed" && turn.error && <p className="text-sm text-danger-ink">{t(turn.error)}</p>}
          <TaskFiles files={turn.files} />
        </Section>
      )}
    </>
  );
}

function TaskFiles({ files }: { files: TaskFileView[] }) {
  const [preview, setPreview] = useState<TaskFileView | null>(null);
  if (!files.length) return null;
  return (
    <>
      <ul className="flex flex-col gap-1.5" aria-label={t("Tệp Muse trả về")}>
        {files.map((f) => {
          const openable = canOpenFile(f.name);
          return (
            <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[12px] bg-surface/70 px-3 py-2 ring-1 ring-line">
              <FileText className="size-5 shrink-0 text-ink-2" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-ink" title={f.name} data-selectable>
                  {f.name}
                </span>
                <span className="block font-mono text-xs text-ink-2">{formatBytes(f.bytes)}</span>
              </span>
              {canPreviewText(f.name, f.bytes) && (
                <Button size="sm" variant="ghost" icon={<Eye className="size-4" />} onClick={() => setPreview(f)} aria-label={t("Xem {name}", { name: f.name })}>
                  {t("Xem")}
                </Button>
              )}
              {openable && (
                <Button size="sm" variant="ghost" icon={<ExternalLink className="size-4" />} onClick={() => void act("library.open", { assetId: f.id })} aria-label={t("Mở {name}", { name: f.name })}>
                  {t("Mở")}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                icon={<FolderOpen className="size-4" />}
                onClick={() => void act("library.reveal", { assetId: f.id })}
                aria-label={t("Mở thư mục chứa {name}", { name: f.name })}
                title={openable ? t("Hiện trong thư mục") : t("Loại tệp này có thể chạy chương trình nên app chỉ mở thư mục chứa nó")}
              >
                {t("Mở thư mục")}
              </Button>
            </li>
          );
        })}
      </ul>
      {preview && <TextPreview assetId={preview.id} title={preview.name} onClose={() => setPreview(null)} />}
    </>
  );
}

/** AC-TSK-08 — a further message for a finished task. */
function ReplyBox({ code, options }: { code: string; options: string[] }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const check = validateTaskInput({ prompt: text });
  const chars = charCount(text.trim());
  const send = async () => {
    if (busy) return;
    if (!check.ok) {
      setError(t(check.reason));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await call("task.reply", { code, message: text }, { quiet: true });
      setText("");
      pushToast({ tone: "ok", title: t("Đã nhắn tiếp cho {code}", { code }) }, 3000);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Section title={t("Nhắn tiếp")}>
      {!!options.length && <div className="flex flex-wrap gap-2">{options.map((option, i) => <Button key={i} size="sm" variant="secondary" disabled={busy} onClick={() => setText(option)}>{option}</Button>)}</div>}
      <TextArea
        ref={taRef}
        rows={3}
        value={text}
        invalid={!!error}
        onChange={(e) => {
          setText(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder={t("Nhắn thêm để nhân viên làm tiếp việc này…")}
        aria-label={t("Nội dung nhắn tiếp")}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className={cx("text-xs", error ? "text-danger-ink" : "text-ink-2")} role={error ? "alert" : undefined}>
          {error ?? t("{count}/{max} ký tự · Ctrl+Enter để gửi", { count: formatNumber(chars), max: formatNumber(TASK_PROMPT_MAX) })}
        </span>
        <div className="flex items-center gap-2">
          <VoiceInputButton
            compact
            targetRef={taRef}
            disabled={busy}
            onText={(spoken) => {
              setText((cur) => mergeDictatedText(cur, spoken));
              setError(null);
            }}
          />
          <Button size="sm" variant="primary" icon={<Send className="size-4" />} loading={busy} disabled={!text.trim()} onClick={() => void send()}>
            {t("Gửi")}
          </Button>
        </div>
      </div>
    </Section>
  );
}

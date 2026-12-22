import {
  AlertTriangle,
  Check,
  Film,
  History,
  Paperclip,
  Play,
  RotateCcw,
  ShieldCheck,
  Square,
  X,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { StatusTone } from "@shared/accountMachine";
import { formatNumber } from "@shared/format";
import { t } from "@shared/i18n";
import type {
  WorkflowApproval,
  WorkflowAuditEntry,
  WorkflowGraph,
  WorkflowRun,
  WorkflowRunDetail,
  WorkflowRunState,
  WorkflowStepState,
} from "@shared/workflow";
import { Band, Select, TextArea } from "./EmployeeBits";
import { Button, Empty, Field, Pill, Spinner } from "./ui";
import { call } from "../lib/api";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const RUN_TONE: Record<WorkflowRunState, StatusTone> = {
  running: "accent",
  waiting_approval: "attention",
  paused: "attention",
  done: "ok",
  failed: "danger",
  cancelled: "neutral",
};

const RUN_LABEL: Record<WorkflowRunState, string> = {
  running: "Đang chạy",
  waiting_approval: "Chờ duyệt",
  paused: "Tạm dừng",
  done: "Đã xong",
  failed: "Lỗi",
  cancelled: "Đã huỷ",
};

const STEP_TONE: Record<WorkflowStepState, StatusTone> = {
  queued: "neutral",
  running: "accent",
  waiting_review: "attention",
  done: "ok",
  failed: "danger",
  cancelled: "neutral",
};

export function WorkflowRunPanel({
  graph,
  runs,
  approvals,
  audit,
  selectedRunId,
  detail,
  defaultEntryNodeId,
  onSelectRun,
  onStarted,
  onReload,
}: {
  graph: WorkflowGraph;
  runs: WorkflowRun[];
  approvals: WorkflowApproval[];
  audit: WorkflowAuditEntry[];
  selectedRunId: string | null;
  detail: WorkflowRunDetail | null;
  defaultEntryNodeId?: string | null;
  onSelectRun: (runId: string) => void;
  onStarted: (detail: WorkflowRunDetail) => void;
  onReload: () => void;
}) {
  const runnableNodes = useMemo(
    () => graph.nodes.filter((n) => n.kind === "input" || n.kind === "group" || n.kind === "employee" || n.kind === "tool"),
    [graph.nodes],
  );
  const [entryId, setEntryId] = useState("");
  const [brief, setBrief] = useState("");
  const [starting, setStarting] = useState(false);
  const [showAudit, setShowAudit] = useState(false);

  useEffect(() => {
    if (defaultEntryNodeId && runnableNodes.some((n) => n.id === defaultEntryNodeId)) {
      setEntryId(defaultEntryNodeId);
    } else if (!entryId || !runnableNodes.some((n) => n.id === entryId)) {
      const firstIn = runnableNodes.find((n) => n.kind === "input") ?? runnableNodes[0];
      setEntryId(firstIn?.id ?? "");
    }
  }, [defaultEntryNodeId, runnableNodes, entryId]);

  const startRunNow = async () => {
    if (starting || !brief.trim()) return;
    setStarting(true);
    try {
      const created = await call<WorkflowRunDetail>(
        "workflow.runStart",
        { graphId: graph.id, entryNodeId: entryId || null, inputText: brief.trim() },
        { quiet: true },
      );
      setBrief("");
      onStarted(created);
      pushToast({ tone: "ok", title: t("Đã khởi chạy luồng việc") }, 2500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setStarting(false);
    }
  };

  const cancelRunNow = async (runId: string) => {
    try {
      await call("workflow.runCancel", { runId }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã dừng lượt chạy") }, 2500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const retryStepNow = async (stepId: string) => {
    try {
      await call("workflow.stepRetry", { stepId }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã xếp bước chạy lại") }, 2500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    }
  };

  return (
    <div className="scroll-area flex min-h-0 flex-1 flex-col gap-3.5 p-3.5">
      {/* Start New Run Box */}
      <section className="rounded-xl border border-line bg-surface/85 p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-ink">{t("Khởi chạy luồng trên sơ đồ")}</span>
          {graph.paused && <Pill tone="attention">{t("Luồng đang tạm dừng")}</Pill>}
        </div>
        <div className="flex flex-col gap-2">
          <Select aria-label={t("Nút bắt đầu")} value={entryId} onChange={(e) => setEntryId(e.target.value)} className="h-8 text-xs">
            {runnableNodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
              </option>
            ))}
          </Select>
          <TextArea
            rows={2}
            value={brief}
            placeholder={t("Nhập yêu cầu ban đầu (ví dụ: Tạo kịch bản + ảnh + video ngắn chủ đề...)…")}
            onChange={(e) => setBrief(e.target.value)}
            className="text-xs"
          />
          <div className="flex items-center justify-between gap-2">
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              icon={<History className="size-3.5" />}
              onClick={() => setShowAudit((v) => !v)}
            >
              {t("Nhật ký kiểm toán ({n})", { n: formatNumber(audit.length) })}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<Play className="size-3.5" />}
              loading={starting}
              disabled={!brief.trim() || runnableNodes.length === 0}
              onClick={() => void startRunNow()}
            >
              {t("Chạy luồng")}
            </Button>
          </div>
        </div>
      </section>

      {/* Pending Approvals / QA Review & Rework Cards */}
      {approvals.length > 0 && (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-attention-ink">
            <ShieldCheck className="size-4" />
            <span>{t("Đang chờ bạn duyệt / chọn nhánh sửa ({n})", { n: formatNumber(approvals.length) })}</span>
          </div>
          {approvals.map((ap) => (
            <ApprovalReviewCard key={ap.id} graph={graph} approval={ap} onDone={onReload} />
          ))}
        </section>
      )}

      {/* Optional Audit Log */}
      {showAudit && (
        <section className="rounded-xl border border-line bg-surface/80 p-3">
          <div className="mb-2 text-xs font-semibold text-ink">{t("Nhật ký vận hành & bảo vệ vòng lặp")}</div>
          {audit.length === 0 ? (
            <p className="text-xs text-ink-3">{t("Chưa có sự kiện nào.")}</p>
          ) : (
            <div className="flex max-h-40 flex-col gap-1 overflow-y-auto text-[11px]">
              {audit.slice(0, 30).map((item) => (
                <div key={item.id} className="flex items-start gap-2 border-b border-line/50 pb-1">
                  <span className="shrink-0 font-mono text-[10px] text-ink-3">{new Date(item.at).toLocaleTimeString()}</span>
                  <span className="shrink-0 rounded bg-ink/8 px-1 font-mono text-[10px] text-ink-2">{item.kind}</span>
                  <span className="min-w-0 flex-1 break-words text-ink">{item.summary}</span>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Run History & Step Timeline */}
      <section className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-ink">{t("Lịch sử lượt chạy ({n})", { n: formatNumber(runs.length) })}</span>
          {runs.length > 0 && (
            <div className="flex items-center gap-1.5">
              <Select
                aria-label={t("Chọn lượt chạy")}
                value={selectedRunId ?? ""}
                onChange={(e) => onSelectRun(e.target.value)}
                className="h-7 w-auto max-w-[180px] text-xs"
              >
                {runs.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </Select>
              {detail && (detail.run.state === "running" || detail.run.state === "waiting_approval") && (
                <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" icon={<Square className="size-3" />} onClick={() => void cancelRunNow(detail.run.id)}>
                  {t("Dừng")}
                </Button>
              )}
            </div>
          )}
        </div>

        {!detail ? (
          <Empty
            icon={<Film className="size-5" />}
            title={t("Chưa có lượt chạy nào")}
            body={t("Nhập yêu cầu ở ô trên và bấm “Chạy luồng” để chạy trực tiếp trên sơ đồ và theo dõi từng bước.")}
          />
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-surface/70 px-3 py-2 text-xs">
              <div className="flex items-center gap-2">
                <Pill tone={RUN_TONE[detail.run.state]}>{t(RUN_LABEL[detail.run.state])}</Pill>
                <span className="font-mono text-[11px] text-ink-2">
                  {t("{n} bước", { n: formatNumber(detail.run.stepCount) })}
                </span>
              </div>
              {detail.run.lastError && <span className="truncate text-[11px] text-danger-ink">{detail.run.lastError}</span>}
            </div>

            {detail.steps.map((step, idx) => (
              <div key={step.id} className="rounded-xl border border-line bg-surface/90 p-2.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span className="font-mono text-[10px] text-ink-3">#{idx + 1}</span>
                    <span className="truncate font-semibold text-ink">{step.nodeTitle}</span>
                    {step.externalRef && <span className="rounded bg-ink/8 px-1 font-mono text-[10px] text-ink-2">{step.externalRef}</span>}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <Pill tone={STEP_TONE[step.state]} className="h-5 px-2 text-[10px]">
                      {step.state === "running" && <Spinner />} {step.state}
                    </Pill>
                    {step.state === "failed" && (
                      <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px]" icon={<RotateCcw className="size-3" />} onClick={() => void retryStepNow(step.id)}>
                        {t("Chạy lại")}
                      </Button>
                    )}
                  </div>
                </div>

                {step.error && (
                  <div className="mt-1.5 rounded bg-danger-soft/70 px-2 py-1 text-[11px] text-danger-ink">{step.error}</div>
                )}

                {step.outputText && (
                  <pre className="mt-1.5 max-h-28 overflow-auto whitespace-pre-wrap break-words rounded bg-ink/4 p-2 font-sans text-[11px] leading-relaxed text-ink">
                    {step.outputText}
                  </pre>
                )}

                {step.files.length > 0 && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    {step.files.map((f) => (
                      <MediaPreviewItem key={f.path} file={f} />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function ApprovalReviewCard({
  graph,
  approval,
  onDone,
}: {
  graph: WorkflowGraph;
  approval: WorkflowApproval;
  onDone: () => void;
}) {
  const [editedText, setEditedText] = useState(approval.payloadText);
  const [reviewerNote, setReviewerNote] = useState("");
  const [busy, setBusy] = useState(false);

  const outgoingBranches = useMemo(
    () => graph.edges.filter((e) => e.fromNodeId === approval.fromNodeId && e.enabled && e.kind !== "asset"),
    [graph.edges, approval.fromNodeId],
  );

  const approveWithEdge = async (edgeId: string | null) => {
    if (busy) return;
    setBusy(true);
    try {
      await call(
        "workflow.approvalApprove",
        { approvalId: approval.id, edgeId, editedText, reviewerNote },
        { quiet: true },
      );
      pushToast({ tone: "ok", title: t("Đã xác nhận và đẩy luồng đi tiếp") }, 2500);
      onDone();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const rejectNow = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await call("workflow.approvalReject", { approvalId: approval.id, reviewerNote }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã từ chối bước này") }, 2500);
      onDone();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const attachFile = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await call("workflow.approvalAttachFile", { approvalId: approval.id }, { quiet: true });
      if (updated) {
        pushToast({ tone: "ok", title: t("Đã đính kèm tệp vào bước duyệt") }, 2500);
        onDone();
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    } finally {
      setBusy(false);
    }
  };

  const reasonBadge =
    approval.reason === "loop_limit"
      ? t("Chạm giới hạn vòng lặp — cần xác nhận")
      : approval.reason === "paused"
        ? t("Sơ đồ đang tạm dừng")
        : approval.reason === "review_gate"
          ? t("Cổng xem thành phẩm & chọn nhánh sửa")
          : approval.reason === "manual_tool"
            ? t("Bước công cụ thủ công / chờ đính kèm tệp")
            : t("Chờ duyệt chuyển tiếp");

  return (
    <div className="rounded-xl border-2 border-attention/50 bg-attention-soft/25 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <div className="font-semibold text-ink">
          {approval.fromNodeTitle}
          {approval.toNodeTitle && approval.edgeId ? ` → ${approval.toNodeTitle}` : ""}
        </div>
        <span className="inline-flex items-center gap-1 rounded-full bg-attention/15 px-2 py-0.5 text-[10px] font-medium text-attention-ink">
          {approval.reason === "loop_limit" && <AlertTriangle className="size-3" />}
          {reasonBadge}
        </span>
      </div>

      {/* Built-in Image & MP4 Video Preview Player for QA Review */}
      {approval.files.length > 0 && (
        <div className="mt-2.5 flex flex-col gap-2">
          {approval.files.map((f) => (
            <MediaPreviewItem key={f.path} file={f} large />
          ))}
        </div>
      )}

      <div className="mt-2.5 flex flex-col gap-2">
        <Field label={t("Nội dung chuyển sang bước tiếp theo (có thể chỉnh trước khi cho đi)")}>
          <TextArea rows={3} value={editedText} onChange={(e) => setEditedText(e.target.value)} className="text-xs" />
        </Field>
        <Field label={t("Góp ý duyệt / yêu cầu sửa lỗi (tuỳ chọn)")}>
          <TextArea
            rows={2}
            value={reviewerNote}
            placeholder={t("Ví dụ: Cảnh 2 nhân vật bị lệch mặt, cần vẽ lại ảnh cảnh 2 rồi chạy lại hoạt hình…")}
            onChange={(e) => setReviewerNote(e.target.value)}
            className="text-xs"
          />
        </Field>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="ghost" icon={<Paperclip className="size-3.5" />} disabled={busy} onClick={() => void attachFile()}>
          {t("Đính kèm ảnh / MP4")}
        </Button>

        {approval.edgeId ? (
          <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={busy} onClick={() => void approveWithEdge(approval.edgeId)}>
            {t("Cho đi tiếp → {name}", { name: approval.toNodeTitle })}
          </Button>
        ) : approval.reason === "review_gate" && outgoingBranches.length > 0 ? (
          <>
            {outgoingBranches.map((edge) => {
              const target = graph.nodes.find((n) => n.id === edge.toNodeId);
              const isRework = edge.kind === "feedback";
              return (
                <Button
                  key={edge.id}
                  size="sm"
                  variant={isRework ? "ghost" : "primary"}
                  className={cx(isRework && "border border-amber-500/50 bg-amber-500/12 text-amber-800 hover:bg-amber-500/20 dark:text-amber-200")}
                  icon={isRework ? <RotateCcw className="size-3.5" /> : <Check className="size-3.5" />}
                  loading={busy}
                  onClick={() => void approveWithEdge(edge.id)}
                >
                  {edge.label || target?.title || edge.toNodeId}
                </Button>
              );
            })}
          </>
        ) : (
          <Button size="sm" variant="primary" icon={<Check className="size-3.5" />} loading={busy} onClick={() => void approveWithEdge(null)}>
            {t("Xác nhận hoàn tất & đi tiếp")}
          </Button>
        )}

        <Button size="sm" variant="ghost" icon={<X className="size-3.5" />} disabled={busy} onClick={() => void rejectNow()}>
          {t("Từ chối")}
        </Button>
      </div>
    </div>
  );
}

function MediaPreviewItem({ file, large = false }: { file: WorkflowApproval["files"][number]; large?: boolean }) {
  if (file.kind === "video" && file.previewUrl) {
    return (
      <div className="overflow-hidden rounded-lg border border-line bg-black">
        <video src={file.previewUrl} controls className={cx("w-full object-contain", large ? "max-h-64" : "max-h-36")} />
        <div className="truncate bg-surface/90 px-2 py-1 font-mono text-[10px] text-ink-2">{file.name}</div>
      </div>
    );
  }
  if (file.kind === "image" && file.previewUrl) {
    return (
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <img src={file.previewUrl} alt={file.name} className={cx("object-contain", large ? "max-h-56 w-full" : "h-20 w-20 object-cover")} />
        <div className="truncate px-1.5 py-0.5 font-mono text-[10px] text-ink-2">{file.name}</div>
      </div>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded border border-line bg-surface px-2 py-0.5 font-mono text-[10px] text-ink-2">
      <Paperclip className="size-3" />
      {file.name}
    </span>
  );
}

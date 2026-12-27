import { Check, Download, FileUp, FolderOpen, Image as ImageIcon, Layers, MessageSquare, MessagesSquare, Send, Sparkles, Upload } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CHAT_ATTACH_MAX } from "@shared/chat";
import type { Group } from "@shared/employee/groups";
import type { EmployeeView, Task } from "@shared/employee/types";
import { formatNumber } from "@shared/format";
import { t } from "@shared/i18n";
import { collectMindMapPackageForMuse, type WorkflowGraph } from "@shared/workflow";
import { Band, Select, TextArea } from "./EmployeeBits";
import { Dialog } from "./Overlay";
import { Button, Field, Pill, Segmented } from "./ui";
import { call } from "../lib/api";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- 1. Send Mind-Map Branch / Full Map (Text + Images) to Muse

export function SendMindMapToMuseDialog({
  open,
  graph,
  initialMode,
  nodeId,
  employees,
  groups,
  onDispatchedEmployee,
  onDispatchedGroupSession,
  onClose,
}: {
  open: boolean;
  graph: WorkflowGraph | null;
  initialMode: "node" | "branch" | "full";
  nodeId: string | null;
  employees: EmployeeView[];
  groups: Group[];
  onDispatchedEmployee: (employeeId: string, taskCode: string) => void;
  onDispatchedGroupSession: (sessionId: string, groupId: string) => void;
  onClose: () => void;
}) {
  const [scope, setScope] = useState<"node" | "branch" | "full">(initialMode);
  const [targetKind, setTargetKind] = useState<"employee" | "group">("employee");
  const [employeeId, setEmployeeId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [instruction, setInstruction] = useState("");
  const [selectedRefIds, setSelectedRefIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  const pkg = useMemo(() => {
    if (!graph) return null;
    return collectMindMapPackageForMuse(graph, { mode: scope, nodeId });
  }, [graph, scope, nodeId]);

  useEffect(() => {
    if (!open) return;
    setScope(initialMode);
  }, [open, initialMode, nodeId]);

  useEffect(() => {
    if (!open || !pkg) return;
    const readyEmp = employees.find((e) => !!e.accountId) ?? employees[0];
    if (pkg.suggestedTarget?.kind === "group" && groups.some((g) => g.id === pkg.suggestedTarget!.id)) {
      setTargetKind("group");
      setGroupId(pkg.suggestedTarget.id);
      setEmployeeId(readyEmp?.id ?? "");
    } else if (pkg.suggestedTarget?.kind === "employee" && employees.some((e) => e.id === pkg.suggestedTarget!.id)) {
      setTargetKind("employee");
      setEmployeeId(pkg.suggestedTarget.id);
      setGroupId(groups[0]?.id ?? "");
    } else if (readyEmp) {
      setTargetKind("employee");
      setEmployeeId(readyEmp.id);
      setGroupId(groups[0]?.id ?? "");
    } else if (groups[0]) {
      setTargetKind("group");
      setGroupId(groups[0].id);
      setEmployeeId("");
    }
    setSelectedRefIds(pkg.attachments.slice(0, CHAT_ATTACH_MAX).map((a) => a.refId));
    setInstruction(
      pkg.attachments.length > 0
        ? t("Dưới đây là sơ đồ tư duy và các ảnh tham khảo tôi đã tổng hợp. Hãy phân tích kỹ hình ảnh lẫn ý tưởng, rồi đề xuất phương án triển khai hoặc bắt tay thực hiện giúp tôi:")
        : t("Dưới đây là cấu trúc sơ đồ tư duy và ý tưởng tôi đã tổng hợp. Hãy phân tích, bổ sung chi tiết và giúp tôi triển khai thành hành động cụ thể:"),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, scope, nodeId]);

  const toggleRef = (refId: string) => {
    setSelectedRefIds((prev) => {
      if (prev.includes(refId)) return prev.filter((x) => x !== refId);
      if (prev.length >= CHAT_ATTACH_MAX) {
        pushToast(
          { tone: "attention", title: t("Mỗi lượt gửi Muse đính kèm tối đa {max} ảnh", { max: CHAT_ATTACH_MAX }) },
          2600,
        );
        return prev;
      }
      return [...prev, refId];
    });
  };

  const fullPrompt = useMemo(() => {
    if (!pkg) return instruction.trim();
    const parts = [instruction.trim(), pkg.promptText.trim()].filter(Boolean);
    return parts.join("\n\n");
  }, [instruction, pkg]);

  const selectedEmp = employees.find((e) => e.id === employeeId) ?? null;
  const selectedGroup = groups.find((g) => g.id === groupId) ?? null;
  const canSend =
    Boolean(fullPrompt.trim()) &&
    ((targetKind === "employee" && !!selectedEmp) || (targetKind === "group" && !!selectedGroup));

  const submit = async () => {
    if (!pkg || !canSend || busy) return;
    setBusy(true);
    try {
      if (targetKind === "employee" && selectedEmp) {
        const created = await call<Task>(
          "task.assign",
          {
            employee: selectedEmp.id,
            title: pkg.title,
            prompt: fullPrompt,
            referenceIds: selectedRefIds,
            clientRequestId: `mm_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
          },
          { quiet: true },
        );
        pushToast(
          {
            tone: "ok",
            title: t("Đã nhập {nodes} nút và {imgs} ảnh vào Muse cho {name}", {
              nodes: formatNumber(pkg.nodeCount),
              imgs: formatNumber(selectedRefIds.length),
              name: selectedEmp.name,
            }),
          },
          4000,
        );
        onDispatchedEmployee(selectedEmp.id, created.code);
        onClose();
      } else if (targetKind === "group" && selectedGroup) {
        const detail = await call<{ session: { id: string } }>(
          "group.sessionCreate",
          {
            title: pkg.title,
            scope: "group",
            mode: "task",
            groupIds: [selectedGroup.id],
            primaryGroupId: selectedGroup.id,
            goal: fullPrompt,
            maxRounds: 6,
            startNow: true,
            referenceIds: selectedRefIds,
          },
          { quiet: true },
        );
        pushToast(
          {
            tone: "ok",
            title: t("Đã nhập {nodes} nút và {imgs} ảnh vào nhóm {name}", {
              nodes: formatNumber(pkg.nodeCount),
              imgs: formatNumber(selectedRefIds.length),
              name: selectedGroup.name,
            }),
          },
          4000,
        );
        onDispatchedGroupSession(detail.session.id, selectedGroup.id);
        onClose();
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 5000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open && !!graph}
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={t("Nhập dữ liệu sơ đồ (Chữ & Ảnh) vào Muse")}
      width={620}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Huỷ")}
          </Button>
          <Button
            variant="primary"
            icon={<Send className="size-4" />}
            loading={busy}
            disabled={!canSend}
            onClick={() => void submit()}
          >
            {selectedRefIds.length > 0
              ? t("Gửi {imgs} ảnh & sơ đồ cho Muse ngay", { imgs: formatNumber(selectedRefIds.length) })
              : t("Gửi sơ đồ cho Muse ngay")}
          </Button>
        </>
      }
    >
      {pkg && (
        <div className="flex flex-col gap-3.5">
          {/* Scope Selector */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented<"node" | "branch" | "full">
              label={t("Phạm vi dữ liệu gửi đi")}
              size="sm"
              value={scope}
              onChange={setScope}
              options={[
                ...(nodeId ? [{ value: "node" as const, label: t("Chỉ thẻ này") }] : []),
                ...(nodeId ? [{ value: "branch" as const, label: t("Cả nhánh liên kết") }] : []),
                { value: "full", label: t("Toàn bộ sơ đồ") },
              ]}
            />
            <div className="flex items-center gap-1.5 text-xs text-ink-2">
              <Pill tone="neutral" className="h-5 px-2 text-[11px]">
                {t("{n} nút", { n: formatNumber(pkg.nodeCount) })}
              </Pill>
              <Pill tone={selectedRefIds.length > 0 ? "ok" : "neutral"} className="h-5 px-2 text-[11px]">
                {t("{n}/{max} ảnh", { n: formatNumber(selectedRefIds.length), max: CHAT_ATTACH_MAX })}
              </Pill>
            </div>
          </div>

          {/* Target Employee or Group */}
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <Field label={t("Gửi tới AI xử lý")}>
              <Segmented<"employee" | "group">
                label={t("Loại đích nhận")}
                size="sm"
                value={targetKind}
                onChange={setTargetKind}
                options={[
                  { value: "employee", label: t("Nhân viên Muse"), icon: <MessageSquare className="size-3.5" />, disabled: employees.length === 0 },
                  { value: "group", label: t("Nhóm AI"), icon: <MessagesSquare className="size-3.5" />, disabled: groups.length === 0 },
                ]}
              />
            </Field>
            {targetKind === "employee" ? (
              <Field label={t("Chọn nhân viên Muse")}>
                <Select value={employeeId} onChange={(e) => setEmployeeId(e.target.value)}>
                  {employees.map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} (@{e.handle}){!e.accountId ? ` · ${t("Chưa gắn tài khoản")}` : ""}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label={t("Chọn nhóm AI điều phối")}>
                <Select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  {groups.map((g) => (
                    <option key={g.id} value={g.id}>
                      {g.name} ({g.memberIds.length})
                    </option>
                  ))}
                </Select>
              </Field>
            )}
          </div>

          {targetKind === "employee" && selectedEmp && !selectedEmp.accountId && (
            <Band tone="attention">
              {t("Nhân viên {name} chưa gắn tài khoản Muse — việc vẫn được xếp hàng và chạy ngay khi bạn gắn tài khoản.", { name: selectedEmp.name })}
            </Band>
          )}

          {/* Visual Image Pack Picker */}
          {pkg.attachments.length > 0 && (
            <div className="flex flex-col gap-1.5 rounded-xl border border-line bg-ink/3 p-2.5">
              <div className="flex items-center justify-between text-xs">
                <span className="inline-flex items-center gap-1.5 font-semibold text-ink">
                  <ImageIcon className="size-3.5 text-emerald-600" />
                  <span>{t("Ảnh & ảnh chụp màn hình đi kèm ({sel}/{total})", { sel: selectedRefIds.length, total: pkg.attachments.length })}</span>
                </span>
                <span className="text-[11px] text-ink-3">{t("Bấm ảnh để bật / bỏ chọn")}</span>
              </div>
              <div className="grid max-h-40 grid-cols-4 gap-2 overflow-y-auto pt-1 sm:grid-cols-5">
                {pkg.attachments.map((att) => {
                  const checked = selectedRefIds.includes(att.refId);
                  return (
                    <button
                      key={att.refId}
                      type="button"
                      onClick={() => toggleRef(att.refId)}
                      title={`${att.name} (${att.fromNodeTitle})`}
                      className={cx(
                        "group relative overflow-hidden rounded-lg border-2 transition-all",
                        checked ? "border-accent ring-2 ring-accent/30" : "border-line opacity-55 hover:opacity-90",
                      )}
                    >
                      <img src={`muse-media://ref/${att.refId}`} alt={att.name} className="h-16 w-full object-cover" />
                      <span
                        className={cx(
                          "absolute right-1 top-1 flex size-4 items-center justify-center rounded-full text-white shadow",
                          checked ? "bg-accent" : "bg-black/45",
                        )}
                      >
                        {checked && <Check className="size-2.5" />}
                      </span>
                      <span className="block truncate bg-surface/90 px-1 py-0.5 text-[9px] text-ink-2">{att.fromNodeTitle}</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* User Instruction */}
          <Field label={t("Yêu cầu gửi kèm cho Muse")} htmlFor="mm-send-inst">
            <TextArea id="mm-send-inst" rows={2} value={instruction} onChange={(e) => setInstruction(e.target.value)} />
          </Field>

          {/* Preview of Packaged Outline */}
          <div className="flex flex-col gap-1">
            <span className="text-xs font-medium text-ink-2">{t("Nội dung cây sơ đồ sẽ gửi đi")}</span>
            <pre className="scroll-area max-h-36 overflow-y-auto whitespace-pre-wrap rounded-lg border border-line bg-surface/80 p-2.5 font-sans text-[11px] leading-relaxed text-ink">
              {pkg.promptText || t("(Sơ đồ đang trống)")}
            </pre>
          </div>
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------- 2. Import / Export External Free Mind Maps

export function ImportMindMapDialog({
  open,
  graphId,
  onImported,
  onClose,
}: {
  open: boolean;
  graphId: string;
  onImported: (result: { format: string; title: string; nodeCount: number; imageCount: number }) => void;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"file" | "text">("file");
  const [rawText, setRawText] = useState("");
  const [busy, setBusy] = useState(false);

  const importFromFile = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await call<{ format: string; title: string; nodeCount: number; edgeCount: number; imageCount: number } | null>(
        "workflow.importMindMap",
        { graphId, mode: "file" },
        { quiet: true },
      );
      if (!res) return;
      onImported(res);
      onClose();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 5000);
    } finally {
      setBusy(false);
    }
  };

  const importFromText = async () => {
    if (!rawText.trim() || busy) return;
    setBusy(true);
    try {
      const res = await call<{ format: string; title: string; nodeCount: number; edgeCount: number; imageCount: number }>(
        "workflow.importMindMap",
        { graphId, mode: "text", text: rawText },
        { quiet: true },
      );
      setRawText("");
      onImported(res);
      onClose();
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 5000);
    } finally {
      setBusy(false);
    }
  };

  const exportAs = async (format: "md" | "opml" | "json") => {
    setBusy(true);
    try {
      const res = await call<{ saved: boolean; path: string | null }>(
        "workflow.exportMindMap",
        { graphId, format },
        { quiet: true },
      );
      if (res?.saved) {
        pushToast({ tone: "ok", title: t("Đã xuất sơ đồ tư duy ra tệp {path}", { path: res.path ?? "" }) }, 3500);
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={t("Nhập / Xuất sơ đồ tư duy hoàn chỉnh")}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Đóng")}
          </Button>
          {tab === "text" && (
            <Button variant="primary" icon={<Sparkles className="size-4" />} loading={busy} disabled={!rawText.trim()} onClick={() => void importFromText()}>
              {t("Chuyển thành sơ đồ lên bảng")}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <Segmented<"file" | "text">
          label={t("Cách nhập sơ đồ")}
          size="sm"
          value={tab}
          onChange={setTab}
          options={[
            { value: "file", label: t("Nhập tệp (.xmind / .mm / .opml / .md / .json)"), icon: <FileUp className="size-3.5" /> },
            { value: "text", label: t("Dán dàn ý Markdown / OPML"), icon: <Layers className="size-3.5" /> },
          ]}
        />

        {tab === "file" ? (
          <div className="flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-line bg-ink/3 px-5 py-6 text-center">
            <Upload className="size-7 text-accent-ink" />
            <div className="space-y-1">
              <div className="text-sm font-semibold text-ink">{t("Đổ nguyên bản sơ đồ từ các phần mềm miễn phí vào đây")}</div>
              <p className="text-xs leading-relaxed text-ink-2">
                {t("Hỗ trợ XMind (.xmind, lấy luôn ảnh đính kèm bên trong), FreeMind / Freeplane (.mm), Mubu / GitMind (.opml), Markdown (.md) và bản sao lưu JSON của New-muse.")}
              </p>
            </div>
            <Button variant="primary" icon={<FolderOpen className="size-4" />} loading={busy} onClick={() => void importFromFile()}>
              {t("Chọn tệp sơ đồ trên máy…")}
            </Button>
          </div>
        ) : (
          <Field
            label={t("Dán dàn ý phân cấp (Markdown # / - hoặc mã XML OPML)")}
            htmlFor="mm-paste-outline"
            hint={t("Mẹo: Ngoài ra bạn có thể bấm Ctrl+V trực tiếp trên bảng để dán ảnh chụp màn hình, bảng Google Sheets hoặc link Pinterest.")}
          >
            <TextArea
              id="mm-paste-outline"
              rows={8}
              value={rawText}
              placeholder={t("# Chủ đề video tuần này\n- Nhánh 1: Móc nối nỗi đau\n  - Lo âu đêm khuya\n  - Áp lực gia đình\n- Nhánh 2: Hình ảnh tham khảo Pinterest")}
              onChange={(e) => setRawText(e.target.value)}
            />
          </Field>
        )}

        {/* Export bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <span className="text-xs font-medium text-ink-2">{t("Xuất sơ đồ hiện tại:")}</span>
          <div className="flex flex-wrap gap-1.5">
            <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} disabled={busy} onClick={() => void exportAs("md")}>
              Markdown (.md)
            </Button>
            <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} disabled={busy} onClick={() => void exportAs("opml")}>
              OPML (.opml)
            </Button>
            <Button size="sm" variant="ghost" icon={<Download className="size-3.5" />} disabled={busy} onClick={() => void exportAs("json")}>
              JSON (.json)
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}

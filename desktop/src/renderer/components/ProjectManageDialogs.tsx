import { Download, FileArchive, FileCode2, FileJson, FolderPlus, Upload } from "lucide-react";
import { useEffect, useState } from "react";
import { getLocale } from "@shared/i18n";
import { call } from "../lib/api";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";
import { Dialog } from "./Overlay";
import { Button, Field, TextInput } from "./ui";

// =================================================================================================
// 1. Rename Project Dialog (updates project name & description via workflow.updateGraph)
// =================================================================================================

export function RenameProjectDialog({
  open,
  onClose,
  initialName,
  initialDescription,
  onSave,
}: {
  open: boolean;
  onClose: () => void;
  initialName: string;
  initialDescription: string;
  onSave: (name: string, description: string) => Promise<void>;
}) {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [name, setName] = useState(initialName);
  const [desc, setDesc] = useState(initialDescription);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setName(initialName);
    setDesc(initialDescription);
  }, [open, initialName, initialDescription]);

  const submit = async () => {
    const clean = name.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      await onSave(clean, desc.trim());
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={L("重命名当前项目", "Rename Project")}
      width={500}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {L("取消", "Cancel")}
          </Button>
          <Button variant="primary" disabled={!name.trim() || busy} onClick={() => void submit()}>
            {busy ? L("保存中...", "Saving...") : L("保存名称", "Save Name")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label={L("项目名称", "Project Name")} htmlFor="wf-rename-proj-name">
          <TextInput
            id="wf-rename-proj-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void submit();
            }}
            placeholder={L("例如：欧美基督教短视频总项目", "e.g. Short-Form Video Production")}
            autoFocus
          />
        </Field>
        <Field label={L("项目说明（可选）", "Description (optional)")} htmlFor="wf-rename-proj-desc">
          <TextInput
            id="wf-rename-proj-desc"
            value={desc}
            onChange={(e) => setDesc(e.target.value)}
            placeholder={L("简述该项目用途或团队分工", "Short summary of this project")}
          />
        </Field>
      </div>
    </Dialog>
  );
}

// =================================================================================================
// 2. Export Current Project Dialog (.nmpack.zip / .md / .json / .opml)
// =================================================================================================

export function ExportProjectDialog({
  open,
  onClose,
  graphId,
  projectName,
}: {
  open: boolean;
  onClose: () => void;
  graphId: string;
  projectName: string;
}) {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [busy, setBusy] = useState<string | null>(null);

  const runExport = async (kind: "pack" | "md" | "json" | "opml") => {
    if (busy) return;
    setBusy(kind);
    try {
      if (kind === "pack") {
        const res = await call<{ saved: boolean; path?: string | null; nodeCount?: number; imageCount?: number }>(
          "workflow.exportPack",
          { graphId, packName: projectName },
          { quiet: true },
        );
        if (res?.saved) {
          pushToast(
            {
              tone: "ok",
              title: L(
                `已导出完整项目包（${res.nodeCount ?? 0} 个节点 · ${res.imageCount ?? 0} 张图）`,
                `Exported full project pack (${res.nodeCount ?? 0} nodes, ${res.imageCount ?? 0} images)`,
              ),
              body: res.path ?? undefined,
            },
            5000,
          );
          onClose();
        }
      } else {
        const res = await call<{ saved: boolean; path?: string | null }>(
          "workflow.exportMindMap",
          { graphId, format: kind },
          { quiet: true },
        );
        if (res?.saved) {
          pushToast(
            {
              tone: "ok",
              title: L(`已导出项目 .${kind} 文件`, `Exported project as .${kind}`),
              body: res.path ?? undefined,
            },
            4500,
          );
          onClose();
        }
      }
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 5000);
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={L(`导出项目：${projectName}`, `Export Project: ${projectName}`)}
      width={540}
      footer={
        <Button variant="ghost" onClick={onClose}>
          {L("关闭", "Close")}
        </Button>
      }
    >
      <div className="flex flex-col gap-2.5">
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void runExport("pack")}
          className={cx(
            "flex items-start gap-3 rounded-xl border border-accent/40 bg-accent-soft/45 p-3.5 text-left transition-colors hover:bg-accent-soft",
          )}
        >
          <FileArchive className="mt-0.5 size-5 shrink-0 text-accent-ink" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-ink">
              {L("完整项目包 (.nmpack.zip) — 推荐", "Complete Project Bundle (.nmpack.zip) — Recommended")}
            </div>
            <div className="mt-0.5 text-xs text-ink-2">
              {L(
                "打包全部便签、思路节点、Google 文档、表格、PureRef 画板及所有本地图片，换电脑或发给同事一键完整恢复。",
                "Includes all notes, docs, sheets, PureRef boards, edges, and embedded local images for lossless sharing or backup.",
              )}
            </div>
          </div>
          <Download className="mt-1 size-4 shrink-0 text-accent-ink" />
        </button>

        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void runExport("md")}
          className="flex items-start gap-3 rounded-xl border border-line bg-surface/80 p-3.5 text-left transition-colors hover:border-line-strong hover:bg-surface"
        >
          <FileCode2 className="mt-0.5 size-5 shrink-0 text-sky-600 dark:text-sky-400" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-ink">
              {L("多级大纲文档 (.md) — 可直接粘进 Google Docs", "Hierarchical Outline (.md) — Paste into Google Docs")}
            </div>
            <div className="mt-0.5 text-xs text-ink-2">
              {L(
                "按一级 / 二级 / 三级层级导出全部思维导图文字、便签、文档与 Markdown 表格。",
                "Exports your full multi-level outline, sticky notes, docs, and Markdown tables.",
              )}
            </div>
          </div>
          <Download className="mt-1 size-4 shrink-0 text-ink-3" />
        </button>

        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void runExport("json")}
          className="flex items-start gap-3 rounded-xl border border-line bg-surface/80 p-3.5 text-left transition-colors hover:border-line-strong hover:bg-surface"
        >
          <FileJson className="mt-0.5 size-5 shrink-0 text-amber-600 dark:text-amber-400" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-ink">
              {L("轻量项目配置 (.json)", "Lightweight Project JSON (.json)")}
            </div>
            <div className="mt-0.5 text-xs text-ink-2">
              {L("仅保存导图树结构与文字内容，体积极小、便于版本存档或再次导入。", "Compact text-only structure backup ready to re-import anytime.")}
            </div>
          </div>
          <Download className="mt-1 size-4 shrink-0 text-ink-3" />
        </button>
      </div>
    </Dialog>
  );
}

// =================================================================================================
// 3. Import Project Dialog (Import .nmpack.zip or Mind-Map file as New Project or into Current)
// =================================================================================================

export function ImportProjectDialog({
  open,
  onClose,
  graphId,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  graphId: string;
  onImported: (createdGraphId?: string | null) => Promise<void>;
}) {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [asNewProject, setAsNewProject] = useState(true);
  const [busy, setBusy] = useState(false);

  const importPack = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await call<{
        canceled?: boolean;
        name?: string;
        nodeCount?: number;
        imageCount?: number;
        createdGraphId?: string | null;
      }>("workflow.importPack", { graphId, mode: "pack", asNewProject }, { quiet: true });
      if (!res || res.canceled) return;
      await onImported(res.createdGraphId ?? null);
      pushToast(
        {
          tone: "ok",
          title: L(
            `已导入「${res.name ?? "项目包"}」（${res.nodeCount ?? 0} 个节点 · ${res.imageCount ?? 0} 张图）`,
            `Imported "${res.name ?? "Pack"}" (${res.nodeCount ?? 0} nodes, ${res.imageCount ?? 0} images)`,
          ),
        },
        4500,
      );
      onClose();
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 5000);
    } finally {
      setBusy(false);
    }
  };

  const importMindMapFile = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await call<{
        title?: string;
        nodeCount?: number;
        createdGraphId?: string | null;
      } | null>("workflow.importMindMap", { graphId, mode: "file", asNewProject }, { quiet: true });
      if (!res) return;
      await onImported(res.createdGraphId ?? null);
      pushToast(
        {
          tone: "ok",
          title: L(
            `已导入导图「${res.title ?? "新项目"}」（${res.nodeCount ?? 0} 个节点）`,
            `Imported "${res.title ?? "Mind Map"}" (${res.nodeCount ?? 0} nodes)`,
          ),
        },
        4500,
      );
      onClose();
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 5000);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={L("导入项目 / 思维导图", "Import Project / Mind Map")}
      width={540}
      footer={
        <Button variant="ghost" onClick={onClose}>
          {L("关闭", "Close")}
        </Button>
      }
    >
      <div className="flex flex-col gap-3">
        <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-line bg-surface/80 px-3 py-2.5 text-xs text-ink">
          <input
            type="checkbox"
            checked={asNewProject}
            onChange={(e) => setAsNewProject(e.target.checked)}
            className="size-4 accent-accent"
          />
          <FolderPlus className="size-4 shrink-0 text-accent-ink" />
          <span>
            {L(
              "导入为一个全新独立项目（推荐，不会覆盖或打乱当前画布）",
              "Import as a brand-new standalone project (recommended, keeps current canvas clean)",
            )}
          </span>
        </label>

        <button
          type="button"
          disabled={busy}
          onClick={() => void importPack()}
          className="flex items-start gap-3 rounded-xl border border-accent/40 bg-accent-soft/40 p-3.5 text-left transition-colors hover:bg-accent-soft"
        >
          <FileArchive className="mt-0.5 size-5 shrink-0 text-accent-ink" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-ink">
              {L("导入完整项目包 (.nmpack.zip)", "Import Project Pack (.nmpack.zip)")}
            </div>
            <div className="mt-0.5 text-xs text-ink-2">
              {L("完整还原项目里的所有便签、Google 文档、表格、PureRef 图片画板及本地图片。", "Restores notes, docs, sheets, PureRef boards, and local images.")}
            </div>
          </div>
          <Upload className="mt-1 size-4 shrink-0 text-accent-ink" />
        </button>

        <button
          type="button"
          disabled={busy}
          onClick={() => void importMindMapFile()}
          className="flex items-start gap-3 rounded-xl border border-line bg-surface/80 p-3.5 text-left transition-colors hover:border-line-strong hover:bg-surface"
        >
          <FileCode2 className="mt-0.5 size-5 shrink-0 text-sky-600 dark:text-sky-400" />
          <div className="min-w-0 flex-1">
            <div className="text-sm font-semibold text-ink">
              {L("导入导图文件 (.json / .md / .xmind / .opml / .mm)", "Import Mind Map (.json / .md / .xmind / .opml / .mm)")}
            </div>
            <div className="mt-0.5 text-xs text-ink-2">
              {L("自动还原为一级 / 二级 / 三级思维导图树形节点。", "Automatically lays out imported topics as a multi-level mind-map tree.")}
            </div>
          </div>
          <Upload className="mt-1 size-4 shrink-0 text-ink-3" />
        </button>
      </div>
    </Dialog>
  );
}

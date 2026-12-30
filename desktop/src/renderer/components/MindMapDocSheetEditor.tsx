import {
  Check,
  CheckSquare,
  ClipboardCopy,
  ClipboardPaste,
  Columns,
  Download,
  ExternalLink,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  GitBranch,
  Heading1,
  Heading2,
  Heading3,
  List,
  Minus,
  Pencil,
  Plus,
  Send,
  Sparkles,
  StickyNote,
  Table2,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { getLocale } from "@shared/i18n";
import { mergeDictatedText } from "@shared/voice";
import {
  defaultDocData,
  defaultTableData,
  parseDelimitedTable,
  parseSpokenTextToOutline,
  sanitizeDocData,
  sanitizeTableData,
  tableToTsv,
  type WorkflowDocData,
  type WorkflowIdeaColor,
  type WorkflowNode,
  type WorkflowTableData,
} from "@shared/workflow";
import { call } from "../lib/api";
import { pushToast } from "../lib/store";
import { cx } from "../lib/ui";
import { Dialog } from "./Overlay";
import { VoiceInputButton } from "./VoiceControls";
import { Button, TextInput } from "./ui";

const COL_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
function colLabel(idx: number): string {
  if (idx < 26) return COL_LETTERS[idx]!;
  return `${COL_LETTERS[Math.floor(idx / 26) - 1] ?? "A"}${COL_LETTERS[idx % 26]!}`;
}

const STICKY_COLORS: { id: WorkflowIdeaColor; zh: string; en: string; swatch: string }[] = [
  { id: "amber", zh: "暖黄便签", en: "Amber", swatch: "bg-amber-400" },
  { id: "sky", zh: "晴空蓝", en: "Sky", swatch: "bg-sky-400" },
  { id: "emerald", zh: "薄荷绿", en: "Emerald", swatch: "bg-emerald-400" },
  { id: "rose", zh: "樱花粉", en: "Rose", swatch: "bg-rose-400" },
  { id: "violet", zh: "薰衣草", en: "Violet", swatch: "bg-violet-400" },
  { id: "slate", zh: "简约灰", en: "Slate", swatch: "bg-slate-400" },
];

// =================================================================================================
// 1. Voice Idea / Sticky Note / Multi-Level Branch Dictation Modal
// =================================================================================================

export function VoiceIdeaModal({
  open,
  onClose,
  selectedNode,
  onCreateSticky,
  onAppendToSelected,
  onCreateOutlineTree,
  onCreateDoc,
}: {
  open: boolean;
  onClose: () => void;
  selectedNode: WorkflowNode | null;
  onCreateSticky: (title: string, note: string, color: WorkflowIdeaColor) => Promise<void>;
  onAppendToSelected: (node: WorkflowNode, spokenText: string) => Promise<void>;
  onCreateOutlineTree: (text: string, color: WorkflowIdeaColor, stickyMode: boolean) => Promise<void>;
  onCreateDoc: (title: string, body: string) => Promise<void>;
}) {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [text, setText] = useState("");
  const [mode, setMode] = useState<"outline" | "sticky" | "append" | "doc">("outline");
  const [color, setColor] = useState<WorkflowIdeaColor>("amber");
  const [stickyStyle, setStickyStyle] = useState(true);
  const [busy, setBusy] = useState(false);
  const textRef = useRef<HTMLTextAreaElement | null>(null);

  const canAppend = Boolean(selectedNode && (selectedNode.kind === "idea" || selectedNode.kind === "doc"));

  useEffect(() => {
    if (!open) return;
    setText("");
    setMode(canAppend ? "sticky" : "outline");
  }, [open, canAppend]);

  const previewPlan = useMemo(
    () => (text.trim() ? parseSpokenTextToOutline(text, L("语音灵感主题", "Voice Idea")) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [text, isZh],
  );

  const submit = async () => {
    const clean = text.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      if (mode === "append" && selectedNode) {
        await onAppendToSelected(selectedNode, clean);
      } else if (mode === "sticky") {
        const lines = clean.split(/\r?\n/).filter((l) => l.trim());
        const first = (lines[0] ?? clean).trim();
        const title = first.slice(0, 48) || L("语音便签", "Voice Note");
        const note = lines.length > 1 ? lines.slice(1).join("\n") : first.length > 48 ? first : "";
        await onCreateSticky(title, note, color);
      } else if (mode === "doc") {
        const first = clean.split(/\r?\n/)[0]?.trim() || L("语音记录文档", "Voice Document");
        await onCreateDoc(first.slice(0, 56), `# ${first.slice(0, 56)}\n\n${clean}`);
      } else {
        await onCreateOutlineTree(clean, color, stickyStyle);
      }
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={L("语音记灵感 · 便签 & 一级/二级思维导图", "Voice Notes · Sticky & Multi-Level Mind Map")}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {L("取消", "Cancel")}
          </Button>
          <Button variant="primary" disabled={!text.trim() || busy} onClick={() => void submit()}>
            {busy
              ? L("正在生成...", "Creating...")
              : mode === "append"
                ? L("追加到当前节点", "Append to Selected")
                : mode === "sticky"
                  ? L("贴成彩色便签", "Pin as Sticky Note")
                  : mode === "doc"
                    ? L("生成 Google 风格文档", "Create Document")
                    : L("生成一级/二级导图分支", "Generate Hierarchy Tree")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        {/* Mode pills */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setMode("outline")}
            className={cx(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
              mode === "outline"
                ? "border-accent bg-accent-soft text-accent-ink"
                : "border-line bg-surface/70 text-ink-2 hover:text-ink",
            )}
          >
            <GitBranch className="size-3.5" />
            {L("自动拆成一级/二级分支", "Auto L1/L2 Tree")}
          </button>
          <button
            type="button"
            onClick={() => setMode("sticky")}
            className={cx(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
              mode === "sticky"
                ? "border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-200"
                : "border-line bg-surface/70 text-ink-2 hover:text-ink",
            )}
          >
            <StickyNote className="size-3.5" />
            {L("生成单张彩色便签", "Single Sticky Note")}
          </button>
          <button
            type="button"
            onClick={() => setMode("doc")}
            className={cx(
              "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
              mode === "doc"
                ? "border-sky-500 bg-sky-500/15 text-sky-800 dark:text-sky-200"
                : "border-line bg-surface/70 text-ink-2 hover:text-ink",
            )}
          >
            <FileText className="size-3.5" />
            {L("生成 Google 文档笔记", "Google-Style Doc")}
          </button>
          {canAppend && selectedNode && (
            <button
              type="button"
              onClick={() => setMode("append")}
              className={cx(
                "inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors",
                mode === "append"
                  ? "border-violet-500 bg-violet-500/15 text-violet-800 dark:text-violet-200"
                  : "border-line bg-surface/70 text-ink-2 hover:text-ink",
              )}
            >
              <Plus className="size-3.5" />
              {L(`追加到「${selectedNode.title.slice(0, 12)}」`, `Append to "${selectedNode.title.slice(0, 12)}"`)}
            </button>
          )}
        </div>

        {/* Voice toolbar + dictation textarea */}
        <div className="rounded-xl border border-line bg-surface/75 p-3">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <VoiceInputButton
                targetRef={textRef}
                onText={(spoken) => setText((prev) => mergeDictatedText(prev, spoken))}
              />
              <span className="text-[11px] text-ink-3">
                {L(
                  "点左侧麦克风开口说即可（每次先弹窗确认，用完自动断麦）；也可直接打字或粘贴大纲。",
                  "Click the mic to dictate (always asks before opening mic); or type/paste notes directly.",
                )}
              </span>
            </div>
          </div>
          <textarea
            ref={textRef}
            rows={6}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={L(
              "例如直接口述：\n圣诞信仰短视频企划\n开场钩子：晨光风景，温暖提问，3秒留人\n正文故事：真实见证，经文金句\n结尾互动：引导评论 Amen，加入团契",
              "Speak or type ideas, e.g.:\nShort Video Plan\nOpening Hook: sunrise scene, warm question\nStory Body: testimony, scripture\nClosing CTA: comment Amen, join community",
            )}
            className="w-full resize-y rounded-lg border border-line bg-canvas/80 p-3 text-sm leading-relaxed text-ink placeholder:text-ink-3 focus:border-accent focus:outline-none"
          />
        </div>

        {/* Color picker for sticky / outline */}
        {(mode === "sticky" || mode === "outline") && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-ink-2">{L("便签颜色：", "Color:")}</span>
              {STICKY_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  title={isZh ? c.zh : c.en}
                  onClick={() => setColor(c.id)}
                  className={cx(
                    "size-5 rounded-full transition-transform",
                    c.swatch,
                    color === c.id ? "scale-110 ring-2 ring-ink ring-offset-2 ring-offset-surface" : "opacity-75 hover:opacity-100",
                  )}
                />
              ))}
            </div>
            {mode === "outline" && (
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink-2">
                <input
                  type="checkbox"
                  checked={stickyStyle}
                  onChange={(e) => setStickyStyle(e.target.checked)}
                  className="size-3.5 accent-accent"
                />
                {L("节点使用便签纸样式", "Use sticky-note card look")}
              </label>
            )}
          </div>
        )}

        {/* Live hierarchy preview for outline mode */}
        {mode === "outline" && previewPlan && (
          <div className="rounded-xl border border-line bg-canvas/60 px-3 py-2.5 text-xs">
            <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-ink">
              <Sparkles className="size-3.5 text-accent-ink" />
              {L(
                `实时拆解预览：1 个主题 + ${previewPlan.branches.length} 个一级分支 + ${previewPlan.branches.reduce((n, b) => n + b.subItems.length, 0)} 个二级要点`,
                `Preview: 1 Topic + ${previewPlan.branches.length} L1 Branches + ${previewPlan.branches.reduce((n, b) => n + b.subItems.length, 0)} L2 Sub-items`,
              )}
            </div>
            <div className="space-y-1 text-ink-2">
              <div className="font-semibold text-ink">★ {previewPlan.rootTitle}</div>
              {previewPlan.branches.map((b, i) => (
                <div key={i} className="pl-3">
                  <div>
                    <span className="mr-1 rounded bg-accent-soft px-1 py-0.5 text-[10px] font-semibold text-accent-ink">
                      {L("一级", "L1")}
                    </span>
                    <span className="font-medium text-ink">{b.title}</span>
                    {b.note && <span className="ml-1.5 text-ink-3">— {b.note.slice(0, 40)}</span>}
                  </div>
                  {b.subItems.map((sub, j) => (
                    <div key={j} className="mt-0.5 pl-4 text-[11px] text-ink-2">
                      <span className="mr-1 rounded bg-sky-500/15 px-1 py-0.5 text-[9px] font-semibold text-sky-700 dark:text-sky-300">
                        {L("二级", "L2")}
                      </span>
                      {sub.title}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

// =================================================================================================
// 2. Google Docs-Style Full Document Modal Editor (`node.kind === "doc"`)
// =================================================================================================

function SimpleDocPreview({ body }: { body: string }) {
  const lines = body.split("\n");
  return (
    <div className="space-y-2 text-sm leading-relaxed text-ink" data-selectable>
      {lines.map((raw, idx) => {
        const line = raw.trimEnd();
        if (!line.trim()) return <div key={idx} className="h-2" />;
        if (/^---+$/.test(line.trim())) return <hr key={idx} className="border-line" />;
        if (line.startsWith("### ")) return <h3 key={idx} className="pt-2 text-base font-semibold text-ink">{line.slice(4)}</h3>;
        if (line.startsWith("## ")) return <h2 key={idx} className="pt-2.5 text-lg font-bold text-ink">{line.slice(3)}</h2>;
        if (line.startsWith("# ")) return <h1 key={idx} className="border-b border-line pb-1.5 text-xl font-bold text-ink">{line.slice(2)}</h1>;
        const chk = /^\s*[-*]\s+\[([ xX])\]\s+(.+)$/.exec(line);
        if (chk) {
          const done = chk[1]!.toLowerCase() === "x";
          return (
            <div key={idx} className="flex items-start gap-2 pl-1">
              <span className={cx("mt-0.5 text-sm", done ? "text-ok-ink" : "text-ink-3")}>{done ? "☑" : "☐"}</span>
              <span className={done ? "line-through opacity-70" : ""}>{chk[2]}</span>
            </div>
          );
        }
        const li = /^\s*[-*•]\s+(.+)$/.exec(line);
        if (li) {
          return (
            <div key={idx} className="flex items-start gap-2 pl-2">
              <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" />
              <span>{li[1]}</span>
            </div>
          );
        }
        return <p key={idx} className="whitespace-pre-wrap">{line}</p>;
      })}
    </div>
  );
}

export function MindMapDocModal({
  node,
  graphId,
  onClose,
  onSave,
  onOpenGoogleUrl,
  onSendToMuse,
}: {
  node: WorkflowNode | null;
  graphId: string;
  onClose: () => void;
  onSave: (nodeId: string, title: string, docData: WorkflowDocData) => Promise<void>;
  onOpenGoogleUrl: (url: string, title: string) => void;
  onSendToMuse?: (nodeId: string) => void;
}) {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [googleUrl, setGoogleUrl] = useState("");
  const [viewMode, setViewMode] = useState<"edit" | "split" | "preview">("split");
  const [saving, setSaving] = useState(false);
  const [savedFlag, setSavedFlag] = useState(false);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!node) return;
    setTitle(node.title);
    const data = sanitizeDocData(node.config.docData ?? defaultDocData(isZh));
    setBody(data.body);
    setGoogleUrl(data.googleUrl ?? node.config.sourceUrl ?? "");
    setSavedFlag(false);
  }, [node, isZh]);

  if (!node) return null;

  const insertSnippet = (prefix: string) => {
    const el = editorRef.current;
    if (!el) {
      setBody((prev) => (prev ? `${prev}\n${prefix}` : prefix));
      return;
    }
    const start = el.selectionStart ?? body.length;
    const end = el.selectionEnd ?? body.length;
    const before = body.slice(0, start);
    const selected = body.slice(start, end);
    const after = body.slice(end);
    const needsNewline = before.length > 0 && !before.endsWith("\n") && !prefix.startsWith("**");
    const inserted = prefix === "**" ? `**${selected || L("重点文字", "Bold")}**` : `${needsNewline ? "\n" : ""}${prefix}${selected}`;
    const next = `${before}${inserted}${after}`;
    setBody(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = before.length + inserted.length;
      el.setSelectionRange(pos, pos);
    });
  };

  const handleSave = async (closeAfter = false) => {
    setSaving(true);
    try {
      const clean = sanitizeDocData({ body, googleUrl });
      await onSave(node.id, title.trim() || L("未命名文档", "Untitled Doc"), clean);
      setSavedFlag(true);
      setTimeout(() => setSavedFlag(false), 1800);
      if (closeAfter) onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleExport = async (format: "doc" | "html" | "md") => {
    await handleSave(false);
    try {
      const res = await call<{ saved: boolean; path: string | null }>(
        "workflow.exportDoc",
        { graphId, nodeId: node.id, format },
        { quiet: true },
      );
      if (res?.saved) {
        pushToast(
          {
            tone: "ok",
            title: L(`已导出 .${format} 文档`, `Exported .${format} document`),
            body: res.path ?? undefined,
          },
          4500,
        );
      }
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 4500);
    }
  };

  return (
    <Dialog
      open={Boolean(node)}
      onClose={onClose}
      title={L("Google 文档风格编辑器", "Google Docs-Style Document Editor")}
      width={960}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => void handleExport("doc")}>
              {L("导出 .doc (Google Docs/Word)", "Export .doc")}
            </Button>
            <Button size="sm" icon={<FileCode2 className="size-3.5" />} onClick={() => void handleExport("md")}>
              {L("导出 .md", "Export .md")}
            </Button>
            {onSendToMuse && (
              <Button
                size="sm"
                icon={<Send className="size-3.5" />}
                onClick={() => {
                  void handleSave(false).then(() => {
                    onClose();
                    onSendToMuse(node.id);
                  });
                }}
              >
                {L("发给 AI 员工", "Send to AI")}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            {savedFlag && (
              <span className="inline-flex items-center gap-1 text-xs font-medium text-ok-ink">
                <Check className="size-3.5" /> {L("已保存", "Saved")}
              </span>
            )}
            <Button variant="ghost" onClick={onClose}>
              {L("关闭", "Close")}
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => void handleSave(true)}>
              {saving ? L("保存中...", "Saving...") : L("保存并关闭", "Save & Close")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {/* Title + Google Docs Cloud Link bar */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex items-center gap-2 rounded-xl border border-blue-500/35 bg-blue-500/8 px-3 py-1.5">
            <FileText className="size-4 shrink-0 text-blue-600 dark:text-blue-400" />
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={L("文档标题", "Document title")}
              className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-ink focus:outline-none"
            />
          </div>
          <div className="flex items-center gap-1.5 rounded-xl border border-line bg-surface/75 px-2.5 py-1">
            <input
              type="url"
              value={googleUrl}
              onChange={(e) => setGoogleUrl(e.target.value)}
              placeholder={L("可选：粘贴真实 Google Docs 链接 (https://docs.google.com/...)", "Optional Google Docs URL")}
              className="min-w-0 flex-1 bg-transparent text-xs text-ink placeholder:text-ink-3 focus:outline-none"
            />
            <button
              type="button"
              onClick={() =>
                onOpenGoogleUrl(
                  googleUrl.trim() || "https://docs.google.com/document/create",
                  title || L("Google 文档", "Google Docs"),
                )
              }
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-blue-700"
              title={L("在内置浏览器打开已绑定的 Google 文档或新建空白 Google 文档", "Open or create in built-in browser")}
            >
              <ExternalLink className="size-3" />
              {googleUrl.trim() ? L("打开云端", "Open Cloud") : L("新建 Google 文档", "New Google Doc")}
            </button>
          </div>
        </div>

        {/* Formatting + Voice toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-surface/80 px-2.5 py-1.5">
          <div className="flex flex-wrap items-center gap-1">
            <button type="button" onClick={() => insertSnippet("# ")} className="rounded-md px-2 py-1 text-xs font-semibold text-ink-2 hover:bg-ink/8 hover:text-ink" title={L("一级标题", "Heading 1")}>
              <Heading1 className="size-3.5" />
            </button>
            <button type="button" onClick={() => insertSnippet("## ")} className="rounded-md px-2 py-1 text-xs font-semibold text-ink-2 hover:bg-ink/8 hover:text-ink" title={L("二级标题", "Heading 2")}>
              <Heading2 className="size-3.5" />
            </button>
            <button type="button" onClick={() => insertSnippet("### ")} className="rounded-md px-2 py-1 text-xs font-semibold text-ink-2 hover:bg-ink/8 hover:text-ink" title={L("三级标题", "Heading 3")}>
              <Heading3 className="size-3.5" />
            </button>
            <button type="button" onClick={() => insertSnippet("**")} className="rounded-md px-2 py-1 text-xs font-bold text-ink-2 hover:bg-ink/8 hover:text-ink" title={L("加粗", "Bold")}>
              B
            </button>
            <button type="button" onClick={() => insertSnippet("- ")} className="rounded-md px-2 py-1 text-ink-2 hover:bg-ink/8 hover:text-ink" title={L("要点列表", "Bullet list")}>
              <List className="size-3.5" />
            </button>
            <button type="button" onClick={() => insertSnippet("- [ ] ")} className="rounded-md px-2 py-1 text-ink-2 hover:bg-ink/8 hover:text-ink" title={L("待办勾选框", "Checklist")}>
              <CheckSquare className="size-3.5" />
            </button>
            <button type="button" onClick={() => insertSnippet("---\n")} className="rounded-md px-2 py-1 text-ink-2 hover:bg-ink/8 hover:text-ink" title={L("分割线", "Divider")}>
              <Minus className="size-3.5" />
            </button>
            <span className="mx-1 h-4 w-px bg-line" />
            <VoiceInputButton
              compact
              targetRef={editorRef}
              onText={(spoken) => setBody((prev) => mergeDictatedText(prev, spoken))}
            />
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-line bg-canvas/70 p-0.5 text-[11px]">
            {(["edit", "split", "preview"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setViewMode(m)}
                className={cx(
                  "inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-medium",
                  viewMode === m ? "bg-surface text-ink shadow-xs" : "text-ink-2 hover:text-ink",
                )}
              >
                {m === "edit" ? <Pencil className="size-3" /> : m === "split" ? <Columns className="size-3" /> : <Eye className="size-3" />}
                {m === "edit" ? L("编辑", "Edit") : m === "split" ? L("双栏", "Split") : L("预览", "Preview")}
              </button>
            ))}
          </div>
        </div>

        {/* Paper Editor / Preview area */}
        <div className={cx("grid min-h-[380px] max-h-[56vh] gap-3", viewMode === "split" ? "grid-cols-1 md:grid-cols-2" : "grid-cols-1")}>
          {viewMode !== "preview" && (
            <textarea
              ref={editorRef}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder={L("像 Google 文档一样记录你的思路、文案、复盘或待办...", "Write ideas, scripts, outlines or checklists...")}
              className="scroll-area h-full min-h-[360px] w-full resize-none rounded-xl border border-line bg-surface p-4 font-sans text-sm leading-7 text-ink shadow-inner focus:border-accent focus:outline-none"
            />
          )}
          {viewMode !== "edit" && (
            <div className="scroll-area h-full min-h-[360px] rounded-xl border border-line bg-surface p-5 shadow-inner">
              <SimpleDocPreview body={body} />
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

// =================================================================================================
// 3. Google Sheets-Style Full Spreadsheet Modal Editor (`node.kind === "table"`)
// =================================================================================================

export function MindMapSheetModal({
  node,
  graphId,
  onClose,
  onSave,
  onOpenGoogleUrl,
  onSendToMuse,
}: {
  node: WorkflowNode | null;
  graphId: string;
  onClose: () => void;
  onSave: (nodeId: string, title: string, tableData: WorkflowTableData, sourceUrl: string) => Promise<void>;
  onOpenGoogleUrl: (url: string, title: string) => void;
  onSendToMuse?: (nodeId: string) => void;
}) {
  const isZh = getLocale() === "zh";
  const L = (zh: string, en: string) => (isZh ? zh : en);
  const [title, setTitle] = useState("");
  const [table, setTable] = useState<WorkflowTableData>(() => defaultTableData(isZh));
  const [googleUrl, setGoogleUrl] = useState("");
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteRaw, setPasteRaw] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!node) return;
    setTitle(node.title);
    setTable(sanitizeTableData(node.config.tableData ?? defaultTableData(isZh)));
    setGoogleUrl(node.config.sourceUrl ?? "");
    setPasteOpen(false);
    setPasteRaw("");
  }, [node, isZh]);

  if (!node) return null;

  const setHeader = (ci: number, v: string) => {
    const cols = [...table.columns];
    cols[ci] = v;
    setTable({ ...table, columns: cols });
  };

  const setCell = (ri: number, ci: number, v: string) => {
    const rows = table.rows.map((r, i) => (i === ri ? r.map((c, j) => (j === ci ? v : c)) : r));
    setTable({ ...table, rows });
  };

  const addRow = () => setTable({ ...table, rows: [...table.rows, table.columns.map(() => "")] });
  const removeRow = (ri: number) => setTable({ ...table, rows: table.rows.filter((_, i) => i !== ri) });
  const addCol = () =>
    setTable({
      columns: [...table.columns, `${L("列", "Col")} ${table.columns.length + 1}`],
      rows: table.rows.map((r) => [...r, ""]),
    });
  const removeCol = (ci: number) => {
    if (table.columns.length <= 1) return;
    setTable({
      columns: table.columns.filter((_, i) => i !== ci),
      rows: table.rows.map((r) => r.filter((_, j) => j !== ci)),
    });
  };

  const handleSave = async (closeAfter = false) => {
    setSaving(true);
    try {
      await onSave(node.id, title.trim() || L("未命名表格", "Untitled Sheet"), sanitizeTableData(table), googleUrl.trim());
      if (closeAfter) onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleCopyTsv = async () => {
    try {
      await navigator.clipboard.writeText(tableToTsv(table));
      pushToast(
        {
          tone: "ok",
          title: L("已复制为 Google Sheets / Excel 格式，去表格里 Ctrl+V 即可直接分列粘贴", "Copied TSV for Google Sheets / Excel"),
        },
        3500,
      );
    } catch {
      pushToast({ tone: "danger", title: L("复制失败", "Copy failed") }, 3000);
    }
  };

  const handleExportCsv = async () => {
    await handleSave(false);
    try {
      const res = await call<{ saved: boolean; path: string | null }>(
        "workflow.exportTableCsv",
        { graphId, nodeId: node.id },
        { quiet: true },
      );
      if (res?.saved) {
        pushToast({ tone: "ok", title: L("已导出 .csv 表格", "Exported .csv"), body: res.path ?? undefined }, 4000);
      }
    } catch (e) {
      pushToast({ tone: "danger", title: e instanceof Error ? e.message : String(e) }, 4000);
    }
  };

  return (
    <Dialog
      open={Boolean(node)}
      onClose={onClose}
      title={L("Google Sheets 风格表格编辑器", "Google Sheets-Style Spreadsheet Editor")}
      width={980}
      footer={
        <div className="flex w-full flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" icon={<ClipboardCopy className="size-3.5" />} onClick={() => void handleCopyTsv()}>
              {L("复制给 Google Sheets", "Copy for Sheets (TSV)")}
            </Button>
            <Button size="sm" icon={<Download className="size-3.5" />} onClick={() => void handleExportCsv()}>
              {L("导出 .csv", "Export .csv")}
            </Button>
            {onSendToMuse && (
              <Button
                size="sm"
                icon={<Send className="size-3.5" />}
                onClick={() => {
                  void handleSave(false).then(() => {
                    onClose();
                    onSendToMuse(node.id);
                  });
                }}
              >
                {L("发给 AI 员工", "Send to AI")}
              </Button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <Button variant="ghost" onClick={onClose}>
              {L("关闭", "Close")}
            </Button>
            <Button variant="primary" disabled={saving} onClick={() => void handleSave(true)}>
              {saving ? L("保存中...", "Saving...") : L("保存并关闭", "Save & Close")}
            </Button>
          </div>
        </div>
      }
    >
      <div className="flex flex-col gap-3">
        {/* Title + Google Sheets URL */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <div className="flex items-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/8 px-3 py-1.5">
            <FileSpreadsheet className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={L("表格标题", "Spreadsheet title")}
              className="min-w-0 flex-1 bg-transparent text-sm font-semibold text-ink focus:outline-none"
            />
            <span className="text-[11px] text-ink-3">
              {table.rows.length} {L("行", "rows")} / {table.columns.length} {L("列", "cols")}
            </span>
          </div>
          <div className="flex items-center gap-1.5 rounded-xl border border-line bg-surface/75 px-2.5 py-1">
            <input
              type="url"
              value={googleUrl}
              onChange={(e) => setGoogleUrl(e.target.value)}
              placeholder={L("可选：粘贴真实 Google Sheets 链接 (https://docs.google.com/spreadsheets/...)", "Optional Google Sheets URL")}
              className="min-w-0 flex-1 bg-transparent text-xs text-ink placeholder:text-ink-3 focus:outline-none"
            />
            <button
              type="button"
              onClick={() =>
                onOpenGoogleUrl(
                  googleUrl.trim() || "https://docs.google.com/spreadsheets/create",
                  title || "Google Sheets",
                )
              }
              className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-700"
            >
              <ExternalLink className="size-3" />
              {googleUrl.trim() ? L("打开云端", "Open Cloud") : L("新建 Google Sheets", "New Sheet")}
            </button>
          </div>
        </div>

        {/* Sheet Toolbar */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="sm" icon={<Plus className="size-3.5" />} onClick={addRow}>
            {L("加一行", "Add Row")}
          </Button>
          <Button size="sm" icon={<Table2 className="size-3.5" />} onClick={addCol}>
            {L("加一列", "Add Col")}
          </Button>
          <Button size="sm" icon={<ClipboardPaste className="size-3.5" />} onClick={() => setPasteOpen((v) => !v)}>
            {L("从 Google Sheets / Excel 批量粘贴", "Paste from Sheets / Excel")}
          </Button>
        </div>

        {pasteOpen && (
          <div className="rounded-xl border border-emerald-500/35 bg-emerald-500/6 p-2.5">
            <textarea
              rows={4}
              value={pasteRaw}
              onChange={(e) => setPasteRaw(e.target.value)}
              placeholder={L("在 Google Sheets 或 Excel 里复制区域后直接粘贴到这里...", "Paste copied rows/columns from Google Sheets or Excel here...")}
              className="w-full rounded-lg border border-line bg-surface p-2 text-xs text-ink focus:border-accent focus:outline-none"
            />
            <div className="mt-2 flex justify-end gap-2">
              <Button size="sm" variant="ghost" onClick={() => setPasteOpen(false)}>
                {L("取消", "Cancel")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!pasteRaw.trim()}
                onClick={() => {
                  setTable(parseDelimitedTable(pasteRaw));
                  setPasteRaw("");
                  setPasteOpen(false);
                }}
              >
                {L("替换表格内容", "Import & Replace")}
              </Button>
            </div>
          </div>
        )}

        {/* Google Sheets Grid */}
        <div className="scroll-area max-h-[52vh] rounded-xl border border-line bg-surface">
          <table className="w-full border-collapse text-xs">
            <thead className="sticky top-0 z-10 bg-canvas-deep">
              <tr>
                <th className="w-10 border-b border-r border-line px-2 py-1 text-center font-mono text-[10px] text-ink-3">#</th>
                {table.columns.map((_c, ci) => (
                  <th key={`let-${ci}`} className="min-w-[140px] border-b border-r border-line px-2 py-1 text-center font-mono text-[10px] text-ink-3">
                    <div className="flex items-center justify-between">
                      <span className="flex-1 text-center">{colLabel(ci)}</span>
                      {table.columns.length > 1 && (
                        <button
                          type="button"
                          onClick={() => removeCol(ci)}
                          title={L("删除此列", "Delete column")}
                          className="rounded p-0.5 text-ink-3 hover:bg-danger-soft hover:text-danger-ink"
                        >
                          <X className="size-3" />
                        </button>
                      )}
                    </div>
                  </th>
                ))}
                <th className="w-8 border-b border-line" />
              </tr>
              <tr className="bg-emerald-500/8">
                <td className="border-b border-r border-line px-2 py-1 text-center font-mono text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                  {L("表头", "H")}
                </td>
                {table.columns.map((col, ci) => (
                  <td key={`hdr-${ci}`} className="border-b border-r border-line p-0">
                    <input
                      type="text"
                      value={col}
                      onChange={(e) => setHeader(ci, e.target.value)}
                      className="w-full bg-transparent px-2.5 py-1.5 font-semibold text-ink focus:bg-surface focus:outline-none focus:ring-1 focus:ring-inset focus:ring-emerald-500"
                    />
                  </td>
                ))}
                <td className="border-b border-line" />
              </tr>
            </thead>
            <tbody>
              {table.rows.map((row, ri) => (
                <tr key={`r-${ri}`} className="hover:bg-ink/3">
                  <td className="border-b border-r border-line bg-canvas/50 px-2 py-1 text-center font-mono text-[10px] text-ink-3">
                    {ri + 1}
                  </td>
                  {table.columns.map((_c, ci) => (
                    <td key={`c-${ri}-${ci}`} className="border-b border-r border-line p-0">
                      <TextInput
                        value={row[ci] ?? ""}
                        onChange={(e) => setCell(ri, ci, e.target.value)}
                        className="h-8 w-full rounded-none border-0 bg-transparent px-2.5 text-xs shadow-none focus:bg-surface focus:ring-1 focus:ring-inset focus:ring-accent"
                      />
                    </td>
                  ))}
                  <td className="border-b border-line px-1 text-center">
                    <button
                      type="button"
                      onClick={() => removeRow(ri)}
                      title={L("删除此行", "Delete row")}
                      className="rounded p-1 text-ink-3 hover:bg-danger-soft hover:text-danger-ink"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Dialog>
  );
}

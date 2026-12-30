import {
  Boxes,
  CheckCheck,
  Copy,
  Crown,
  Download,
  ExternalLink,
  FolderOpen,
  GitBranch,
  Globe,
  Image as ImageIcon,
  KeyRound,
  LayoutGrid,
  Lightbulb,
  Maximize2,
  MessageSquare,
  MessagesSquare,
  MonitorPlay,
  Package,
  Play,
  Plus,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings2,
  Table2,
  Trash2,
  Unlink,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { classifyMuseAccountsForBind } from "@shared/employee/accounts";
import { mergeDictatedText } from "@shared/voice";
import { markReplySeenForAutoSpeak, speakReplyIfAuto } from "../lib/voice";
import { AutoSpeakToggle, SpeakReplyButton, VoiceInputButton } from "./VoiceControls";
import { FirefoxReplyDispatchBar } from "../screens/SettingsApproverFirefox";
import type { Group } from "@shared/employee/groups";
import type { EmployeeView, Task } from "@shared/employee/types";
import { getLocale, t } from "@shared/i18n";
import {
  BROWSER_FIRST_PROVIDERS,
  buildMountedBrowserContextPrompt,
  COLAB_BRIDGE_SNIPPET,
  DEFAULT_TOOL_BASE_URL,
  DEFAULT_TOOL_MODEL,
  DEFAULT_TOOL_WEB_URL,
  defaultBoardData,
  defaultTableData,
  extractBrowserActionsFromReply,
  getMountedBrowserTools,
  parseDelimitedTable,
  sanitizeBoardData,
  sanitizeTableData,
  WORKFLOW_MAX_LOOPS_MAX,
  WORKFLOW_MAX_LOOPS_MIN,
  type WorkflowTableData,
  type BrowserBridgeAction,
  type BrowserBridgeExecuteResult,
  type BrowserEnvironmentInfo,
  type BrowserSessionSnapshot,
  type BrowserWatchFileResult,
  type OpenToolBrowserResult,
  type WorkflowAssetKind,
  type WorkflowBrowserMode,
  type WorkflowEdge,
  type WorkflowEdgeKind,
  type WorkflowGraph,
  type WorkflowIdeaColor,
  type WorkflowIdeaStage,
  type WorkflowInputSource,
  type WorkflowNode,
  type WorkflowNodeAttachment,
  type WorkflowOutputTarget,
  type WorkflowToolMode,
  type WorkflowToolProvider,
  type WorkflowTriggerMode,
} from "@shared/workflow";
import { Band, EmployeeAvatar, Select, TextArea } from "./EmployeeBits";
import { Dialog } from "./Overlay";
import { Button, Empty, Field, Pill, Segmented, Spinner, Stepper, TextInput } from "./ui";
import { call } from "../lib/api";
import { bindOrLoginMuseAccountForEmployee, cancelAccountAutoBind, queueAccountAutoBind } from "../lib/autoBind";
import { TASK_TONE, taskLabel, useTaskDetail, useTaskList } from "../lib/employees";
import { navigate } from "../lib/router";
import { pushToast, useUi } from "../lib/store";
import { accountStatus, cx } from "../lib/ui";
import { AnswerBody } from "../screens/ChatResult";
import type { Account } from "@shared/types";
import { EXTERNAL_PLATFORM_META, platformToToolProvider, type ExternalAccount } from "@shared/externalAccounts";

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------- Node & Edge Property Inspector

export function WorkflowInspectorPane({
  graph,
  node,
  edge,
  groups,
  employees,
  onSaveNode,
  onDeleteNode,
  onSaveEdge,
  onDeleteEdge,
  onCreateGroupForNode,
  onOpenGroupChat,
  onOpenEmployeeChat,
  onSyncAsset,
  onSpawnIdeaChild,
  onSendIdeaToDirectChat,
  onSendIdeaToGroupChat,
  onLoginNewAccountForEmployee,
  onControlAccount,
  onReloginAccount,
  onForceDetachEmployee,
  onMountExistingExternalAccount,
  onOpenToolBrowser,
  onSendMindMapToMuse,
  onOpenBoard,
  onExportPack,
}: {
  graph: WorkflowGraph;
  node: WorkflowNode | null;
  edge: WorkflowEdge | null;
  groups: Group[];
  employees: EmployeeView[];
  onSaveNode: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteNode: (id: string) => void;
  onSaveEdge: (id: string, patch: Record<string, unknown>) => Promise<void>;
  onDeleteEdge: (id: string) => void;
  onCreateGroupForNode: (nodeId: string) => void;
  onOpenGroupChat: (groupId: string) => void;
  onOpenEmployeeChat: (employeeId: string) => void;
  onSyncAsset?: (nodeId: string) => Promise<void>;
  onSpawnIdeaChild?: (nodeId: string) => void;
  onSendIdeaToDirectChat?: (nodeId: string) => void;
  onSendIdeaToGroupChat?: (nodeId: string) => void;
  onLoginNewAccountForEmployee?: (emp: EmployeeView) => void;
  onControlAccount?: (accountId: string) => void;
  onReloginAccount?: (accountId: string) => void;
  onForceDetachEmployee?: (emp: EmployeeView) => void;
  onMountExistingExternalAccount?: (empNode: WorkflowNode, extAcc: ExternalAccount) => void;
  onOpenToolBrowser?: (node: WorkflowNode) => void;
  onSendMindMapToMuse?: (mode: "node" | "branch" | "full", nodeId?: string | null) => void;
  onOpenBoard?: (nodeId: string) => void;
  onExportPack?: (nodeIds: string[]) => void;
}) {
  if (edge) {
    return (
      <EdgeInspector
        key={edge.id}
        graph={graph}
        edge={edge}
        onSave={(patch) => onSaveEdge(edge.id, patch)}
        onDelete={() => onDeleteEdge(edge.id)}
      />
    );
  }
  if (node) {
    return (
      <NodeInspector
        key={node.id}
        graph={graph}
        node={node}
        groups={groups}
        employees={employees}
        onSave={(patch) => onSaveNode(node.id, patch)}
        onDelete={() => onDeleteNode(node.id)}
        onCreateGroupForNode={() => onCreateGroupForNode(node.id)}
        onOpenGroupChat={onOpenGroupChat}
        onOpenEmployeeChat={onOpenEmployeeChat}
        onSyncAsset={onSyncAsset ? () => onSyncAsset(node.id) : undefined}
        onSpawnIdeaChild={onSpawnIdeaChild ? () => onSpawnIdeaChild(node.id) : undefined}
        onSendIdeaToDirectChat={onSendIdeaToDirectChat ? () => onSendIdeaToDirectChat(node.id) : undefined}
        onSendIdeaToGroupChat={onSendIdeaToGroupChat ? () => onSendIdeaToGroupChat(node.id) : undefined}
        onLoginNewAccountForEmployee={onLoginNewAccountForEmployee}
        onControlAccount={onControlAccount}
        onReloginAccount={onReloginAccount}
        onForceDetachEmployee={onForceDetachEmployee}
        onMountExistingExternalAccount={onMountExistingExternalAccount}
        onOpenToolBrowser={onOpenToolBrowser}
        onSendMindMapToMuse={onSendMindMapToMuse}
        onOpenBoard={onOpenBoard}
        onExportPack={onExportPack}
      />
    );
  }
  return (
    <Empty
      icon={<Settings2 className="size-6" />}
      title={t("Chọn một nút hoặc dây nối trên sơ đồ")}
      body={t("Nhấp vào bất kỳ nút nhân viên, nhóm, cổng đầu vào/ra, kho Skill hoặc dây nối nào để chỉnh cấu hình chi tiết.")}
    />
  );
}

function NodeInspector({
  graph,
  node,
  groups,
  employees,
  onSave,
  onDelete,
  onCreateGroupForNode,
  onOpenGroupChat,
  onOpenEmployeeChat,
  onSyncAsset,
  onSpawnIdeaChild,
  onSendIdeaToDirectChat,
  onSendIdeaToGroupChat,
  onLoginNewAccountForEmployee,
  onControlAccount,
  onReloginAccount,
  onForceDetachEmployee,
  onMountExistingExternalAccount,
  onOpenToolBrowser,
  onSendMindMapToMuse,
  onOpenBoard,
  onExportPack,
}: {
  graph: WorkflowGraph;
  node: WorkflowNode;
  groups: Group[];
  employees: EmployeeView[];
  onSave: (patch: Record<string, unknown>) => Promise<void>;
  onDelete: () => void;
  onCreateGroupForNode: () => void;
  onOpenGroupChat: (groupId: string) => void;
  onOpenEmployeeChat: (employeeId: string) => void;
  onSyncAsset?: () => Promise<void>;
  onSpawnIdeaChild?: () => void;
  onSendIdeaToDirectChat?: () => void;
  onSendIdeaToGroupChat?: () => void;
  onLoginNewAccountForEmployee?: (emp: EmployeeView) => void;
  onControlAccount?: (accountId: string) => void;
  onReloginAccount?: (accountId: string) => void;
  onForceDetachEmployee?: (emp: EmployeeView) => void;
  onMountExistingExternalAccount?: (empNode: WorkflowNode, extAcc: ExternalAccount) => void;
  onOpenToolBrowser?: (node: WorkflowNode) => void;
  onSendMindMapToMuse?: (mode: "node" | "branch" | "full", nodeId?: string | null) => void;
  onOpenBoard?: (nodeId: string) => void;
  onExportPack?: (nodeIds: string[]) => void;
}) {
  const [title, setTitle] = useState(node.title);
  const [refId, setRefId] = useState(node.refId ?? "");
  const [note, setNote] = useState(node.config.note ?? "");
  const [ideaColor, setIdeaColor] = useState<WorkflowIdeaColor>(node.config.ideaColor ?? "amber");
  const [ideaStage, setIdeaStage] = useState<WorkflowIdeaStage>(node.config.ideaStage ?? "spark");
  const [sourceUrl, setSourceUrl] = useState(node.config.sourceUrl ?? "");
  const [attachments, setAttachments] = useState<WorkflowNodeAttachment[]>(node.config.attachments ?? []);
  const [tableData, setTableData] = useState<WorkflowTableData>(() =>
    sanitizeTableData(node.config.tableData ?? defaultTableData(getLocale() === "zh")),
  );
  const [tablePasteRaw, setTablePasteRaw] = useState("");
  const [pickingImages, setPickingImages] = useState(false);
  const [sourceType, setSourceType] = useState<WorkflowInputSource>(node.config.sourceType ?? "manual");
  const [endpoint, setEndpoint] = useState(node.config.endpoint ?? "");
  const [scheduleCron, setScheduleCron] = useState(node.config.scheduleCron ?? "");
  const [portalServiceType, setPortalServiceType] = useState<"renew" | "copy" | "design" | "other">(node.config.portalServiceType ?? "copy");
  const [defaultBrief, setDefaultBrief] = useState(node.config.defaultBrief ?? "");
  const [targetType, setTargetType] = useState<WorkflowOutputTarget>(node.config.targetType ?? "review_gate");
  const [localPath, setLocalPath] = useState(node.config.localPath ?? "");
  const [webhookUrl, setWebhookUrl] = useState(node.config.webhookUrl ?? "");
  const [returnToNodeId, setReturnToNodeId] = useState(node.config.returnToNodeId ?? "");
  const [assetKind, setAssetKind] = useState<WorkflowAssetKind>(node.config.assetKind ?? "skill");
  const [slug, setSlug] = useState(node.config.slug ?? "");
  const [content, setContent] = useState(node.config.content ?? "");
  const [tone, setTone] = useState<NonNullable<WorkflowNode["config"]["tone"]>>(node.config.tone ?? "crimson");
  const [provider, setProvider] = useState<WorkflowToolProvider>(node.config.provider ?? "arena_ai");
  const [toolMode, setToolMode] = useState<WorkflowToolMode>(node.config.toolMode ?? "image");
  const [baseUrl, setBaseUrl] = useState(node.config.baseUrl ?? DEFAULT_TOOL_BASE_URL[node.config.provider ?? "arena_ai"]);
  const [model, setModel] = useState(node.config.model ?? DEFAULT_TOOL_MODEL[node.config.provider ?? "arena_ai"]);
  const [aspectRatio, setAspectRatio] = useState<NonNullable<WorkflowNode["config"]["aspectRatio"]>>(node.config.aspectRatio ?? "9:16");
  const [outputDir, setOutputDir] = useState(node.config.outputDir ?? "");
  const [promptPrefix, setPromptPrefix] = useState(node.config.promptPrefix ?? "");
  const [browserMode, setBrowserMode] = useState<WorkflowBrowserMode>(
    node.config.browserMode ?? (BROWSER_FIRST_PROVIDERS.has(node.config.provider ?? "arena_ai") ? "builtin_session" : "api"),
  );
  const [browserId, setBrowserId] = useState(node.config.browserId ?? "");
  const [browserExePath, setBrowserExePath] = useState(node.config.browserExePath ?? "");
  const [cdpPort, setCdpPort] = useState<number>(node.config.cdpPort ?? 9222);
  const [toolWebUrl, setToolWebUrl] = useState(
    node.config.toolWebUrl ?? DEFAULT_TOOL_WEB_URL[node.config.provider ?? "arena_ai"],
  );
  const proxies = useUi((s) => s.snap?.proxies ?? []);
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const pendingBinds = useUi((s) => s.pendingBinds);
  const externalAccounts = useUi((s) => s.snap?.externalAccounts ?? []);
  const [selectedBindAccId, setSelectedBindAccId] = useState("");
  const [selectedMountExtId, setSelectedMountExtId] = useState("");
  const [bindingAcc, setBindingAcc] = useState(false);
  const [externalAccountId, setExternalAccountId] = useState(node.config.externalAccountId ?? "");
  const [accountLabel, setAccountLabel] = useState(node.config.accountLabel ?? "");
  const [capabilityNote, setCapabilityNote] = useState(node.config.capabilityNote ?? "");
  const [sessionSlot, setSessionSlot] = useState(node.config.sessionSlot ?? "");
  const [proxyId, setProxyId] = useState(node.config.proxyId ?? "");
  const [watchDir, setWatchDir] = useState(node.config.watchDir ?? "");
  const [liveSnapshot, setLiveSnapshot] = useState<BrowserSessionSnapshot | null>(null);
  const [inspectingBrowser, setInspectingBrowser] = useState(false);
  const [browserEnv, setBrowserEnv] = useState<BrowserEnvironmentInfo | null>(null);
  const [scanningBrowsers, setScanningBrowsers] = useState(false);
  const [openingBrowser, setOpeningBrowser] = useState(false);
  const [secretInput, setSecretInput] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [busy, setBusy] = useState(false);

  const scanLocalBrowsers = async () => {
    setScanningBrowsers(true);
    try {
      const env = await call<BrowserEnvironmentInfo>(
        "workflow.browserDetect",
        { extraPorts: cdpPort ? [cdpPort] : [] },
        { quiet: true },
      );
      setBrowserEnv(env);
      if (!browserId && !browserExePath && env.installed.length > 0) {
        setBrowserId(env.installed[0]!.id);
      }
      if (env.runningCdp.length > 0 && !env.runningCdp.some((c) => c.port === cdpPort)) {
        setCdpPort(env.runningCdp[0]!.port);
      }
      pushToast(
        {
          tone: "ok",
          title: t("Tìm thấy {n} trình duyệt cài sẵn và {c} cổng CDP đang chạy", {
            n: env.installed.length,
            c: env.runningCdp.length,
          }),
        },
        3000,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setScanningBrowsers(false);
    }
  };

  const pickBrowserExe = async () => {
    try {
      const res = await call<{ path: string | null }>("workflow.pickBrowserExe", {}, { quiet: true });
      if (res.path) {
        setBrowserExePath(res.path);
        setBrowserId("custom");
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const launchToolBrowser = async (mode: "builtin_session" | "local_browser_cdp") => {
    setOpeningBrowser(true);
    try {
      const res = await call<OpenToolBrowserResult>(
        "workflow.openToolBrowser",
        {
          nodeId: node.id,
          graphId: graph.id,
          url: toolWebUrl || DEFAULT_TOOL_WEB_URL[provider],
          mode,
          browserId: browserId && browserId !== "custom" ? browserId : undefined,
          browserExePath: browserExePath || undefined,
          cdpPort,
        },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title:
            res.mode === "local_browser_cdp"
              ? t("Đã mở {name} (cổng CDP {port})", { name: res.browserName ?? "Browser", port: res.cdpPort ?? cdpPort })
              : t("Đã mở cửa sổ đăng nhập giữ phiên của New-muse"),
        },
        3000,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setOpeningBrowser(false);
    }
  };

  const inspectBrowserNow = async () => {
    setInspectingBrowser(true);
    try {
      const snap = await call<BrowserSessionSnapshot>(
        "workflow.inspectToolBrowser",
        { graphId: graph.id, nodeId: node.id },
        { quiet: true },
      );
      setLiveSnapshot(snap);
      pushToast(
        {
          tone: snap.isOpen ? "ok" : "info",
          title: snap.isOpen
            ? t("Đã đọc trạng thái trang: {title}", { title: snap.pageTitle || snap.url })
            : t("Cửa sổ trình duyệt thành phần chưa mở — hãy bấm Mở cửa sổ trước"),
        },
        3200,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setInspectingBrowser(false);
    }
  };

  const pickDirectory = async (target: "local" | "output" | "watch" = "local") => {
    try {
      const res = await call<{ path: string | null }>("workflow.pickDir", {}, { quiet: true });
      if (res.path) {
        if (target === "output") setOutputDir(res.path);
        else if (target === "watch") setWatchDir(res.path);
        else setLocalPath(res.path);
      }
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    }
  };

  const saveSecret = async (value: string | null) => {
    setBusy(true);
    try {
      await call("workflow.setNodeSecret", { id: node.id, secret: value }, { quiet: true });
      setSecretInput("");
      pushToast({ tone: "ok", title: value ? t("Đã lưu khoá bí mật vào Vault mã hoá") : t("Đã xoá khoá bí mật khỏi Vault") }, 2500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const copyColabSnippet = () => {
    void navigator.clipboard.writeText(COLAB_BRIDGE_SNIPPET);
    pushToast({ tone: "ok", title: t("Đã chép mã cầu nối Google Colab") }, 2500);
  };

  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const config: Record<string, unknown> = { note };
      if (node.kind === "group") {
        config.tone = tone;
      } else if (node.kind === "input") {
        config.sourceType = sourceType;
        config.endpoint = endpoint;
        config.scheduleCron = scheduleCron;
        config.portalServiceType = portalServiceType;
        config.defaultBrief = defaultBrief;
      } else if (node.kind === "output") {
        config.targetType = targetType;
        config.localPath = localPath;
        config.webhookUrl = webhookUrl;
        config.returnToNodeId = returnToNodeId || null;
      } else if (node.kind === "asset") {
        config.assetKind = assetKind;
        config.slug = slug;
        config.content = content;
        config.localPath = localPath;
      } else if (node.kind === "idea") {
        config.ideaColor = ideaColor;
        config.ideaStage = ideaStage;
        config.collapsed = !!node.config.collapsed;
        if (sourceUrl.trim()) config.sourceUrl = sourceUrl.trim();
        config.attachments = attachments;
      } else if (node.kind === "table") {
        config.tableData = sanitizeTableData(tableData);
      } else if (node.kind === "board") {
        config.boardData = node.config.boardData ? sanitizeBoardData(node.config.boardData) : defaultBoardData("dark");
      } else if (node.kind === "tool") {
        config.provider = provider;
        config.toolMode = toolMode;
        config.baseUrl = baseUrl;
        config.model = model;
        config.aspectRatio = aspectRatio;
        config.outputDir = outputDir;
        config.promptPrefix = promptPrefix;
        config.browserMode = browserMode;
        config.browserId = browserId;
        config.browserExePath = browserExePath;
        config.cdpPort = cdpPort;
        config.toolWebUrl = toolWebUrl;
        config.accountLabel = accountLabel;
        config.capabilityNote = capabilityNote;
        config.sessionSlot = sessionSlot;
        config.externalAccountId = externalAccountId || null;
        config.proxyId = proxyId || null;
        config.watchDir = watchDir;
      }
      await onSave({
        title,
        ...(node.kind === "employee" || node.kind === "group" ? { refId: refId || null } : {}),
        config,
      });
      pushToast({ tone: "ok", title: t("Đã lưu cấu hình nút") }, 2200);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="scroll-area flex min-h-0 flex-1 flex-col gap-3.5 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-ink">{t("Thuộc tính nút")}</h3>
          <p className="font-mono text-[11px] text-ink-3">{node.id}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="primary" icon={<Save className="size-3.5" />} loading={busy} onClick={() => void save()}>
            {t("Lưu")}
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={onDelete}>
            {t("Gỡ")}
          </Button>
        </div>
      </div>

      <Field label={t("Tên hiển thị trên sơ đồ")} htmlFor="wf-node-title">
        <TextInput id="wf-node-title" value={title} onChange={(e) => setTitle(e.target.value)} />
      </Field>

      {node.kind === "group" && (
        <>
          <Field label={t("Gắn với nhóm thực tế")} htmlFor="wf-node-group">
            <div className="flex items-center gap-2">
              <Select
                id="wf-node-group"
                value={refId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setRefId(nextId);
                  const found = groups.find((g) => g.id === nextId);
                  if (found) setTitle(found.name);
                }}
              >
                <option value="">{t("Chưa gắn nhóm thực tế")}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} ({g.memberIds.length})
                  </option>
                ))}
              </Select>
              <Button size="sm" icon={<Plus className="size-3.5" />} onClick={onCreateGroupForNode}>
                {t("Tạo nhóm")}
              </Button>
            </div>
          </Field>

          <Field label={t("Màu khung nhóm")} htmlFor="wf-node-tone">
            <Select id="wf-node-tone" value={tone} onChange={(e) => setTone(e.target.value as typeof tone)}>
              <option value="crimson">{t("Đỏ lễ hội")}</option>
              <option value="pine">{t("Xanh thông")}</option>
              <option value="sky">{t("Xanh dương")}</option>
              <option value="amber">{t("Vàng hổ phách")}</option>
              <option value="violet">{t("Tím")}</option>
              <option value="teal">{t("Xanh ngọc")}</option>
            </Select>
          </Field>

          {refId && (
            <Button size="sm" variant="ghost" icon={<MessageSquare className="size-3.5" />} onClick={() => onOpenGroupChat(refId)}>
              {t("Mở phòng chat của nhóm này")}
            </Button>
          )}
        </>
      )}

      {node.kind === "employee" && (() => {
        const boundEmp = refId ? employees.find((x) => x.id === refId) ?? null : null;
        const boundAcc = boundEmp?.accountId ? accounts.find((a) => a.id === boundEmp.accountId) ?? null : null;
        const boundBadge = boundAcc ? accountStatus(boundAcc) : null;
        const empPool = boundEmp ? classifyMuseAccountsForBind(accounts, employees, Date.now(), boundEmp.id) : null;
        const empPendingBind = boundEmp ? Object.values(pendingBinds).find((p) => p.employeeId === boundEmp.id) ?? null : null;
        const mountedForEmp = boundEmp ? getMountedBrowserTools(graph, { employeeId: boundEmp.id }) : [];
        return (
          <>
            <Field label={t("Gắn với nhân viên AI")} htmlFor="wf-node-emp">
              <Select
                id="wf-node-emp"
                value={refId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  setRefId(nextId);
                  const found = employees.find((x) => x.id === nextId);
                  if (found) setTitle(found.name);
                }}
              >
                <option value="">{t("Chưa gắn nhân viên")}</option>
                {employees.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} (@{e.handle})
                  </option>
                ))}
              </Select>
            </Field>

            {boundEmp && (
              <>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" icon={<MessageSquare className="size-3.5" />} onClick={() => onOpenEmployeeChat(boundEmp.id)}>
                    {t("Chat riêng ngay trên sơ đồ")}
                  </Button>
                  <Button size="sm" variant="ghost" icon={<ExternalLink className="size-3.5" />} onClick={() => navigate(`/employees/${boundEmp.id}`)}>
                    {t("Mở hồ sơ đầy đủ")}
                  </Button>
                </div>

                {/* Muse Account Binding Box */}
                <div className="flex flex-col gap-2.5 rounded-xl border border-line bg-ink/3 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink">{t("Gắn tài khoản Muse")}</span>
                    {boundBadge && boundAcc ? (
                      <Pill tone={boundBadge.tone} className="h-5 px-2 text-[11px]">
                        {boundAcc.alias} · {boundBadge.label}
                      </Pill>
                    ) : (
                      <Pill tone="attention" className="h-5 px-2 text-[11px]">
                        {t("Chưa gắn tài khoản")}
                      </Pill>
                    )}
                  </div>

                  {empPendingBind && (
                    <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-accent/40 bg-accent-soft/45 px-2.5 py-1.5 text-[11px]">
                      <span className="flex items-center gap-1.5 text-ink">
                        <Spinner />
                        {t("Đang chờ đăng nhập “{alias}” để tự gắn…", { alias: empPendingBind.alias })}
                      </span>
                      <Button size="sm" variant="ghost" className="h-6 px-1.5 text-[11px]" onClick={() => cancelAccountAutoBind(empPendingBind.accountId)}>
                        {t("Huỷ")}
                      </Button>
                    </div>
                  )}

                  {empPool && (
                    <div className="flex flex-col gap-2">
                      <Select
                        aria-label={t("Chọn tài khoản Muse từ kho")}
                        value={selectedBindAccId}
                        onChange={(e) => setSelectedBindAccId(e.target.value)}
                      >
                        <option value="">
                          {t("— Chọn từ toàn bộ Kho Muse ({ready} rảnh · {login} chờ đăng nhập) —", {
                            ready: empPool.ready.length,
                            login: empPool.needsLogin.length,
                          })}
                        </option>
                        {empPool.ready.length > 0 && (
                          <optgroup label={t("Tài khoản rảnh sẵn sàng ({n})", { n: empPool.ready.length })}>
                            {empPool.ready.map((item) => (
                              <option key={item.account.id} value={item.account.id}>
                                {item.account.alias}
                                {item.quotaExhausted ? ` (${t("Hết hạn mức tuần")})` : ""}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {empPool.needsLogin.length > 0 && (
                          <optgroup label={t("Cần đăng nhập rồi tự gắn ({n})", { n: empPool.needsLogin.length })}>
                            {empPool.needsLogin.map((item) => (
                              <option key={item.account.id} value={item.account.id}>
                                {item.account.alias} · {t("Đăng nhập & gắn")}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {(empPool.boundOther.length > 0 || empPool.unavailable.length > 0) && (
                          <optgroup label={t("Đang gắn nhân viên khác / Chưa sẵn sàng")}>
                            {empPool.boundOther.map((item) => (
                              <option key={item.account.id} value={item.account.id} disabled>
                                {item.account.alias} ({t("Đang gắn cho {name}", { name: item.ownerName ?? "" })})
                              </option>
                            ))}
                            {empPool.unavailable.map((item) => (
                              <option key={item.account.id} value={item.account.id} disabled>
                                {item.account.alias} ({item.reason ? t(item.reason) : t("Tài khoản chưa sẵn sàng")})
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </Select>
                      <div className="flex flex-wrap gap-1.5">
                        <Button
                          size="sm"
                          variant="primary"
                          icon={<KeyRound className="size-3.5" />}
                          loading={bindingAcc}
                          disabled={!selectedBindAccId}
                          onClick={async () => {
                            const acc = accounts.find((a) => a.id === selectedBindAccId);
                            if (!acc) return;
                            setBindingAcc(true);
                            await bindOrLoginMuseAccountForEmployee(boundEmp, acc);
                            setSelectedBindAccId("");
                            setBindingAcc(false);
                          }}
                        >
                          {boundEmp.accountId ? t("Đổi sang tài khoản đã chọn") : t("Gắn tài khoản đã chọn")}
                        </Button>
                        {onLoginNewAccountForEmployee && (
                          <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={() => onLoginNewAccountForEmployee(boundEmp)}>
                            {t("Đăng nhập tài khoản Muse mới")}
                          </Button>
                        )}
                      </div>
                    </div>
                  )}

                  {boundEmp.accountId && (
                    <div className="flex flex-wrap gap-1.5 border-t border-line/60 pt-2">
                      {onControlAccount && (
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" icon={<MonitorPlay className="size-3.5" />} onClick={() => onControlAccount(boundEmp.accountId!)}>
                          {t("Điều khiển Muse")}
                        </Button>
                      )}
                      {onReloginAccount && (
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" icon={<KeyRound className="size-3.5" />} onClick={() => onReloginAccount(boundEmp.accountId!)}>
                          {t("Đăng nhập lại")}
                        </Button>
                      )}
                      {onForceDetachEmployee && (
                        <Button size="sm" variant="ghost" className="h-7 px-2 text-xs text-attention-ink" icon={<Unlink className="size-3.5" />} onClick={() => onForceDetachEmployee(boundEmp)}>
                          {t("Ngắt tài khoản")}
                        </Button>
                      )}
                    </div>
                  )}
                </div>

                {/* Mounted External Browser Accounts Box */}
                <div className="flex flex-col gap-2 rounded-xl border border-line bg-ink/3 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-ink">
                      {t("Thành phần trình duyệt đã nối ({n})", { n: mountedForEmp.length })}
                    </span>
                  </div>
                  {mountedForEmp.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {mountedForEmp.map((tn) => (
                        <button
                          key={tn.id}
                          type="button"
                          onClick={() => onOpenToolBrowser?.(tn)}
                          className="inline-flex items-center gap-1 rounded-full border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 text-[11px] font-medium text-cyan-800 hover:bg-cyan-500/20 dark:text-cyan-200"
                        >
                          <Globe className="size-3" />
                          <span>{tn.title}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {onMountExistingExternalAccount && externalAccounts.length > 0 && (
                    <div className="flex items-center gap-1.5">
                      <Select
                        aria-label={t("Chọn tài khoản từ Kho đa nền tảng để gắn")}
                        value={selectedMountExtId}
                        onChange={(e) => setSelectedMountExtId(e.target.value)}
                        className="flex-1 text-xs"
                      >
                        <option value="">{t("— Chọn ChatGPT / Flow / Hedra từ Kho —")}</option>
                        {externalAccounts.map((ea) => (
                          <option key={ea.id} value={ea.id}>
                            {ea.alias} · {t(EXTERNAL_PLATFORM_META[ea.platform].shortLabel)}
                          </option>
                        ))}
                      </Select>
                      <Button
                        size="sm"
                        disabled={!selectedMountExtId}
                        onClick={() => {
                          const ea = externalAccounts.find((x) => x.id === selectedMountExtId);
                          if (!ea) return;
                          onMountExistingExternalAccount(node, ea);
                          setSelectedMountExtId("");
                        }}
                      >
                        {t("Gắn")}
                      </Button>
                    </div>
                  )}
                </div>
              </>
            )}
          </>
        );
      })()}

      {node.kind === "input" && (
        <>
          <Field label={t("Loại cổng đầu vào")} htmlFor="wf-in-src">
            <Select id="wf-in-src" value={sourceType} onChange={(e) => setSourceType(e.target.value as WorkflowInputSource)}>
              <option value="manual">{t("Nhập tay / gửi yêu cầu trực tiếp")}</option>
              <option value="portal">{t("Cổng web khách 24/7 (Cloudflare Portal)")}</option>
              <option value="webhook">{t("Cổng Webhook / HTTP API cục bộ")}</option>
              <option value="schedule">{t("Kích hoạt định kỳ theo lịch")}</option>
              <option value="local_watch">{t("Theo dõi thư mục / tệp cục bộ")}</option>
            </Select>
          </Field>

          {sourceType === "portal" && (
            <Field label={t("Loại đơn từ cổng web")} htmlFor="wf-in-portal">
              <Select id="wf-in-portal" value={portalServiceType} onChange={(e) => setPortalServiceType(e.target.value as typeof portalServiceType)}>
                <option value="copy">{t("Đơn nội dung / kịch bản")}</option>
                <option value="renew">{t("Đơn gia hạn / làm tiếp")}</option>
                <option value="design">{t("Đơn thiết kế / hình ảnh")}</option>
                <option value="other">{t("Đơn khác")}</option>
              </Select>
            </Field>
          )}

          {(sourceType === "webhook" || sourceType === "local_watch") && (
            <Field label={sourceType === "webhook" ? t("Đường dẫn Webhook / kênh API") : t("Thư mục theo dõi")} htmlFor="wf-in-ep">
              <TextInput id="wf-in-ep" value={endpoint} placeholder={sourceType === "webhook" ? "/v1/workflow/intake" : "D:\\..."} onChange={(e) => setEndpoint(e.target.value)} />
            </Field>
          )}

          {sourceType === "schedule" && (
            <Field label={t("Biểu thức lịch (Cron)")} htmlFor="wf-in-cron">
              <TextInput id="wf-in-cron" value={scheduleCron} placeholder="0 9 * * *" onChange={(e) => setScheduleCron(e.target.value)} />
            </Field>
          )}

          <Field label={t("Mẫu yêu cầu mặc định")} htmlFor="wf-in-brief">
            <TextArea id="wf-in-brief" rows={3} value={defaultBrief} onChange={(e) => setDefaultBrief(e.target.value)} />
          </Field>
        </>
      )}

      {node.kind === "output" && (
        <>
          <Field label={t("Đích đầu ra")} htmlFor="wf-out-target">
            <Select id="wf-out-target" value={targetType} onChange={(e) => setTargetType(e.target.value as WorkflowOutputTarget)}>
              <option value="review_gate">{t("Cổng duyệt thủ công trước khi đi tiếp")}</option>
              <option value="upstream">{t("Trả kết quả về nút giao yêu cầu")}</option>
              <option value="local_dir">{t("Lưu kết quả ra thư mục máy tính")}</option>
              <option value="portal">{t("Trả kết quả về cổng khách 24/7")}</option>
              <option value="webhook">{t("Đẩy sang Webhook / công cụ ngoài")}</option>
            </Select>
          </Field>

          {targetType === "local_dir" && (
            <Field label={t("Thư mục lưu thành phẩm")} htmlFor="wf-out-dir">
              <div className="flex items-center gap-2">
                <TextInput id="wf-out-dir" value={localPath} onChange={(e) => setLocalPath(e.target.value)} />
                <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void pickDirectory()}>
                  {t("Chọn")}
                </Button>
              </div>
            </Field>
          )}

          {targetType === "webhook" && (
            <Field label={t("URL Webhook đích")} htmlFor="wf-out-wh">
              <TextInput id="wf-out-wh" value={webhookUrl} placeholder="https://..." onChange={(e) => setWebhookUrl(e.target.value)} />
            </Field>
          )}

          {targetType === "upstream" && (
            <Field label={t("Trả về nút nguồn")} htmlFor="wf-out-up">
              <Select id="wf-out-up" value={returnToNodeId} onChange={(e) => setReturnToNodeId(e.target.value)}>
                <option value="">{t("Tự động trả về nút phát lệnh")}</option>
                {graph.nodes
                  .filter((n) => n.id !== node.id && (n.kind === "employee" || n.kind === "group"))
                  .map((n) => (
                    <option key={n.id} value={n.id}>
                      {n.title}
                    </option>
                  ))}
              </Select>
            </Field>
          )}
        </>
      )}

      {node.kind === "asset" && (
        <>
          <Field label={t("Loại tài sản đội nhóm")} htmlFor="wf-asset-kind">
            <Select id="wf-asset-kind" value={assetKind} onChange={(e) => setAssetKind(e.target.value as WorkflowAssetKind)}>
              <option value="skill">{t("Kho Skill (SKILL.md)")}</option>
              <option value="doc">{t("Tài liệu văn bản / quy chuẩn nhóm")}</option>
              <option value="prompt_template">{t("Thẻ mẫu lệnh (Prompt Template)")}</option>
              <option value="local_dir">{t("Thư mục tham khảo trên máy")}</option>
            </Select>
          </Field>

          {assetKind === "local_dir" ? (
            <Field label={t("Đường dẫn thư mục tham khảo")} htmlFor="wf-asset-dir">
              <div className="flex items-center gap-2">
                <TextInput id="wf-asset-dir" value={localPath} placeholder="D:\\..." onChange={(e) => setLocalPath(e.target.value)} />
                <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void pickDirectory()}>
                  {t("Chọn")}
                </Button>
              </div>
            </Field>
          ) : (
            <>
              <Field label={t("Mã định danh tệp (slug)")} htmlFor="wf-asset-slug">
                <TextInput id="wf-asset-slug" value={slug} placeholder="video-script-sop" onChange={(e) => setSlug(e.target.value)} />
              </Field>
              <Field label={t("Nội dung Skill / tài liệu / mẫu lệnh")} htmlFor="wf-asset-content">
                <TextArea id="wf-asset-content" rows={7} className="font-mono text-xs" value={content} onChange={(e) => setContent(e.target.value)} />
              </Field>
            </>
          )}

          {onSyncAsset && (
            <Button
              size="sm"
              variant="primary"
              icon={<RefreshCw className="size-3.5" />}
              loading={syncing}
              onClick={async () => {
                setSyncing(true);
                try {
                  await save();
                  await onSyncAsset();
                } finally {
                  setSyncing(false);
                }
              }}
            >
              {t("Lưu & Đồng bộ vào tất cả nhóm đã nối")}
            </Button>
          )}
        </>
      )}

      {node.kind === "tool" && (
        <>
          {externalAccounts.length > 0 && (
            <Field
              label={t("Chọn nhanh từ Kho tài khoản đa nền tảng (tuỳ chọn)")}
              htmlFor="wf-tool-ext-acc"
              hint={t("Dùng chung đúng phiên đăng nhập Cookie & Proxy đã thiết lập trong mục Tài khoản.")}
            >
              <Select
                id="wf-tool-ext-acc"
                value={externalAccountId}
                onChange={(e) => {
                  const chosenId = e.target.value;
                  setExternalAccountId(chosenId);
                  const acc = externalAccounts.find((x) => x.id === chosenId);
                  if (!acc) return;
                  const nextProv = platformToToolProvider(acc.platform, acc.transport);
                  setProvider(nextProv);
                  setBrowserMode(acc.transport === "api" ? "api" : acc.transport === "cdp" ? "local_browser_cdp" : "builtin_session");
                  setToolWebUrl(acc.webUrl);
                  setBaseUrl(acc.apiBaseUrl);
                  setModel(acc.model);
                  setAccountLabel(acc.alias);
                  setSessionSlot(acc.sessionSlot);
                  setProxyId(acc.proxyId ?? "");
                  setCdpPort(acc.cdpPort);
                  setWatchDir(acc.watchDir);
                  setTitle(acc.alias);
                }}
              >
                <option value="">{t("— Tự cấu hình riêng cho nút này —")}</option>
                {externalAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    [{t(EXTERNAL_PLATFORM_META[acc.platform].shortLabel)}] {acc.alias}
                  </option>
                ))}
              </Select>
            </Field>
          )}

          <Field label={t("Nhà cung cấp mô hình / công cụ")} htmlFor="wf-tool-prov">
            <Select
              id="wf-tool-prov"
              value={provider}
              onChange={(e) => {
                const next = e.target.value as WorkflowToolProvider;
                setProvider(next);
                setBaseUrl(DEFAULT_TOOL_BASE_URL[next]);
                setModel(DEFAULT_TOOL_MODEL[next]);
                setToolWebUrl(DEFAULT_TOOL_WEB_URL[next]);
                setToolMode(
                  next === "google_flow" || next === "colab_bridge" || next === "hedra" || next === "canva"
                    ? "video"
                    : next === "ffmpeg_compose" || next === "facebook_studio" || next === "youtube_studio"
                      ? "compose"
                      : next === "web_browser" || next === "chatgpt_web"
                        ? "text"
                        : "image",
                );
                if (BROWSER_FIRST_PROVIDERS.has(next) && browserMode === "api") setBrowserMode("builtin_session");
              }}
            >
              <option value="chatgpt_web">{t("ChatGPT (Trình duyệt đăng nhập giữ Cookie)")}</option>
              <option value="google_flow">{t("Google Flow (Tạo video / hoạt hình)")}</option>
              <option value="web_browser">{t("Thành phần trình duyệt web (mọi URL tuỳ chọn)")}</option>
              <option value="hedra">{t("Hedra (Hoạt hình nhân vật / đối khẩu)")}</option>
              <option value="canva">{getLocale() === "zh" ? "Canva（视频剪辑 / 字幕 / 设计）" : "Canva (Video / Captions / Design)"}</option>
              <option value="facebook_studio">{t("Facebook / Meta Business (Đăng bài)")}</option>
              <option value="youtube_studio">{t("YouTube Studio (Đăng Shorts / Video)")}</option>
              <option value="arena_ai">{t("Arena AI (Đa mô hình sinh ảnh & văn bản)")}</option>
              <option value="openai_compat">{t("ChatGPT / OpenAI API (Tương thích OpenAI)")}</option>
              <option value="colab_bridge">{t("Google Colab GPU (Cầu nối HTTP tự dựng)")}</option>
              <option value="ffmpeg_compose">{t("FFmpeg cục bộ / Webhook ghép video")}</option>
            </Select>
          </Field>

          {(provider === "ffmpeg_compose" || browserMode === "api") && (
            <>
              <div className="grid grid-cols-2 gap-2.5">
                <Field label={t("Chế độ đầu ra")} htmlFor="wf-tool-mode">
                  <Select id="wf-tool-mode" value={toolMode} onChange={(e) => setToolMode(e.target.value as WorkflowToolMode)}>
                    <option value="image">{t("Sinh ảnh")}</option>
                    <option value="text">{t("Văn bản / Kịch bản")}</option>
                    <option value="video">{t("Hoạt hình / Video")}</option>
                    <option value="compose">{t("Ghép thành phẩm")}</option>
                  </Select>
                </Field>
                <Field label={t("Tỷ lệ khung hình")} htmlFor="wf-tool-ar">
                  <Select id="wf-tool-ar" value={aspectRatio} onChange={(e) => setAspectRatio(e.target.value as typeof aspectRatio)}>
                    <option value="9:16">9:16</option>
                    <option value="16:9">16:9</option>
                    <option value="1:1">1:1</option>
                    <option value="4:5">4:5</option>
                  </Select>
                </Field>
              </div>

              <Field label={t("Tên mô hình")} htmlFor="wf-tool-model">
                <TextInput id="wf-tool-model" value={model} placeholder="gpt-image-1 / flux / wan2.1-i2v" onChange={(e) => setModel(e.target.value)} />
              </Field>

              <Field
                label={provider === "colab_bridge" ? t("URL cầu nối Colab (trycloudflare / ngrok)") : t("Địa chỉ API / Endpoint")}
                htmlFor="wf-tool-url"
              >
                <TextInput id="wf-tool-url" value={baseUrl} placeholder="https://..." onChange={(e) => setBaseUrl(e.target.value)} />
              </Field>

              <Field
                label={t("Khoá API / Token xác thực (lưu mã hoá trong Vault)")}
                htmlFor="wf-tool-secret"
                hint={node.config.hasSecret ? t("Trạng thái: Đã lưu an toàn trong Vault (để trống nếu giữ nguyên).") : t("Khoá không lưu dạng văn bản thô trong cơ sở dữ liệu.")}
              >
                <div className="flex items-center gap-1.5">
                  <TextInput
                    id="wf-tool-secret"
                    type="password"
                    value={secretInput}
                    placeholder={node.config.hasSecret ? "••••••••••••" : "sk-... / Bearer token"}
                    onChange={(e) => setSecretInput(e.target.value)}
                  />
                  <Button size="sm" icon={<KeyRound className="size-3.5" />} disabled={!secretInput.trim() || busy} onClick={() => void saveSecret(secretInput)}>
                    {t("Lưu khoá")}
                  </Button>
                  {node.config.hasSecret && (
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void saveSecret(null)}>
                      {t("Xoá")}
                    </Button>
                  )}
                </div>
              </Field>

              <Field label={t("Thư mục lưu tệp riêng (tuỳ chọn)")} htmlFor="wf-tool-out">
                <div className="flex items-center gap-2">
                  <TextInput id="wf-tool-out" value={outputDir} placeholder={t("Mặc định lưu trong thư viện workflow-runs")} onChange={(e) => setOutputDir(e.target.value)} />
                  <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void pickDirectory("output")}>
                    {t("Chọn")}
                  </Button>
                </div>
              </Field>

              <Field label={t("Tiền tố lệnh (Prompt Prefix)")} htmlFor="wf-tool-prefix">
                <TextArea id="wf-tool-prefix" rows={2} value={promptPrefix} onChange={(e) => setPromptPrefix(e.target.value)} />
              </Field>
            </>
          )}

          {provider === "colab_bridge" && (
            <div className="rounded-lg border border-line bg-ink/4 p-2.5">
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-ink">{t("Mã cầu nối Google Colab (FastAPI 35 dòng)")}</span>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" icon={<Copy className="size-3" />} onClick={copyColabSnippet}>
                  {t("Chép mã Colab")}
                </Button>
              </div>
              <pre className="max-h-28 overflow-auto font-mono text-[10px] leading-relaxed text-ink-2">{COLAB_BRIDGE_SNIPPET.slice(0, 480)}…</pre>
            </div>
          )}

          {provider !== "ffmpeg_compose" && (
            <div className="flex flex-col gap-2.5 rounded-lg border border-line bg-surface-2/60 p-2.5">
              <Field label={t("Cách kết nối / Đăng nhập")} htmlFor="wf-tool-bmode">
                <Select
                  id="wf-tool-bmode"
                  value={browserMode}
                  onChange={(e) => setBrowserMode(e.target.value as WorkflowBrowserMode)}
                >
                  <option value="api">{t("Gọi API / Cầu nối tự động (Khoá Vault)")}</option>
                  <option value="builtin_session">{t("Cửa sổ đăng nhập giữ Cookie (New-muse)")}</option>
                  <option value="local_browser_cdp">{t("Nhận diện trình duyệt trên máy (Chrome / Edge / CDP)")}</option>
                </Select>
              </Field>

              {browserMode !== "api" && (
                <>
                  <Field
                    label={t("Trang web công cụ")}
                    htmlFor="wf-tool-weburl"
                    hint={t("Bạn tự đăng nhập 1 lần để lưu Cookie trên máy — tuyệt đối không nhập hay gửi mật khẩu cho AI.")}
                  >
                    <TextInput
                      id="wf-tool-weburl"
                      value={toolWebUrl}
                      placeholder="https://chatgpt.com / https://labs.google/fx/tools/flow"
                      onChange={(e) => setToolWebUrl(e.target.value)}
                    />
                  </Field>

                  <div className="grid grid-cols-2 gap-2">
                    <Field
                      label={t("Nhãn tài khoản / Ô phiên (tuỳ chọn)")}
                      htmlFor="wf-tool-acct-label"
                      hint={t("Chỉ là tên gợi nhớ cho Muse (vd: FB-Mỹ-1), không nhập mật khẩu.")}
                    >
                      <TextInput
                        id="wf-tool-acct-label"
                        value={accountLabel}
                        placeholder="FB-US-1 / Flow-Main"
                        onChange={(e) => setAccountLabel(e.target.value)}
                      />
                    </Field>
                    <Field
                      label={t("Mã phân vùng phiên (tuỳ chọn)")}
                      htmlFor="wf-tool-slot"
                      hint={t("Để trống = mỗi nút 1 trình duyệt riêng biệt.")}
                    >
                      <TextInput
                        id="wf-tool-slot"
                        value={sessionSlot}
                        placeholder={node.id}
                        onChange={(e) => setSessionSlot(e.target.value)}
                      />
                    </Field>
                  </div>

                  {browserMode === "builtin_session" && (
                    <Field
                      label={t("Proxy riêng cho trình duyệt này (tuỳ chọn)")}
                      htmlFor="wf-tool-proxy"
                      hint={t("Mặc định dùng mạng hệ thống / VPN trên máy; chọn proxy riêng nếu chạy nhiều tài khoản ChatGPT / Flow độc lập.")}
                    >
                      <Select id="wf-tool-proxy" value={proxyId} onChange={(e) => setProxyId(e.target.value)}>
                        <option value="">{t("Mạng hệ thống / VPN trên máy (mặc định)")}</option>
                        {proxies.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.scheme}://{p.host}:{p.port}
                            {p.country ? ` (${p.country})` : ""}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  )}

                  <Field
                    label={t("Mô tả công việc của thành phần này (gửi cho Muse)")}
                    htmlFor="wf-tool-cap"
                  >
                    <TextArea
                      id="wf-tool-cap"
                      rows={2}
                      value={capabilityNote}
                      placeholder={t("VD: Tạo video hoạt hình nhân vật 9:16 hoặc đăng bài FB Reels kênh Mỹ")}
                      onChange={(e) => setCapabilityNote(e.target.value)}
                    />
                  </Field>

                  <Field
                    label={t("Thư mục tải tệp kết quả (tuỳ chọn)")}
                    htmlFor="wf-tool-watch"
                    hint={t("Mặc định quét thư mục Downloads trên máy để lấy nhanh ảnh/MP4 mới tải về.")}
                  >
                    <div className="flex items-center gap-1.5">
                      <TextInput
                        id="wf-tool-watch"
                        value={watchDir}
                        placeholder={t("Mặc định: Thư mục Downloads")}
                        onChange={(e) => setWatchDir(e.target.value)}
                      />
                      <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void pickDirectory("watch")}>
                        {t("Chọn")}
                      </Button>
                    </div>
                  </Field>

                  {browserMode === "local_browser_cdp" && (
                    <div className="flex flex-col gap-2">
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="text-[11px] font-semibold text-ink">{t("Trình duyệt máy & Cổng CDP")}</span>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="h-6 px-2 text-[11px]"
                          icon={<Search className="size-3" />}
                          disabled={scanningBrowsers}
                          onClick={() => void scanLocalBrowsers()}
                        >
                          {scanningBrowsers ? t("Đang quét…") : t("Quét trình duyệt trên máy")}
                        </Button>
                      </div>

                      {browserEnv && (
                        <div className="flex flex-col gap-1.5 rounded-md border border-line/70 bg-surface p-2 text-[11px]">
                          {browserEnv.installed.length > 0 && (
                            <div className="flex flex-wrap gap-1">
                              {browserEnv.installed.map((b) => (
                                <button
                                  key={b.id}
                                  type="button"
                                  className={cx(
                                    "rounded-full border px-2 py-0.5 text-[10px] font-medium transition-colors",
                                    browserId === b.id && !browserExePath
                                      ? "border-accent bg-accent-soft text-accent-ink"
                                      : "border-line bg-surface-2 text-ink-2 hover:text-ink",
                                  )}
                                  onClick={() => {
                                    setBrowserId(b.id);
                                    setBrowserExePath("");
                                  }}
                                >
                                  {b.name} ({b.profiles.length})
                                </button>
                              ))}
                            </div>
                          )}
                          {browserEnv.runningCdp.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                              {browserEnv.runningCdp.map((c) => (
                                <button
                                  key={c.port}
                                  type="button"
                                  className={cx(
                                    "rounded-full border px-2 py-0.5 font-mono text-[10px] font-medium",
                                    cdpPort === c.port
                                      ? "border-emerald-600/50 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                      : "border-line bg-surface-2 text-ink-2",
                                  )}
                                  onClick={() => setCdpPort(c.port)}
                                >
                                  CDP :{c.port} · {c.tabs.length} tab
                                </button>
                              ))}
                            </div>
                          ) : (
                            <div className="text-[10px] text-ink-3">
                              {t("Chưa thấy trình duyệt nào mở cổng CDP — bấm nút mở bên dưới để tự khởi chạy hồ sơ riêng.")}
                            </div>
                          )}
                        </div>
                      )}

                      <div className="grid grid-cols-3 gap-2">
                        <Field label={t("Cổng CDP")} htmlFor="wf-tool-cdp">
                          <TextInput
                            id="wf-tool-cdp"
                            type="number"
                            value={String(cdpPort)}
                            onChange={(e) => setCdpPort(Math.max(1024, Math.min(65535, Number(e.target.value) || 9222)))}
                          />
                        </Field>
                        <div className="col-span-2">
                          <Field label={t("Tệp trình duyệt riêng (tuỳ chọn)")} htmlFor="wf-tool-exe">
                            <div className="flex items-center gap-1">
                              <TextInput
                                id="wf-tool-exe"
                                value={browserExePath}
                                placeholder="chrome.exe / msedge.exe"
                                onChange={(e) => setBrowserExePath(e.target.value)}
                              />
                              <Button size="sm" icon={<FolderOpen className="size-3.5" />} onClick={() => void pickBrowserExe()}>
                                {t("Chọn")}
                              </Button>
                            </div>
                          </Field>
                        </div>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5">
                    <Button
                      size="sm"
                      variant="primary"
                      icon={<Globe className="size-3.5" />}
                      disabled={openingBrowser}
                      onClick={() => void launchToolBrowser(browserMode === "local_browser_cdp" ? "local_browser_cdp" : "builtin_session")}
                    >
                      {browserMode === "local_browser_cdp"
                        ? t("Mở bằng trình duyệt của tôi (CDP)")
                        : t("Mở cửa sổ đăng nhập giữ Cookie")}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<RefreshCw className="size-3.5" />}
                      disabled={inspectingBrowser}
                      onClick={() => void inspectBrowserNow()}
                    >
                      {t("Đọc trạng thái trang")}
                    </Button>
                  </div>

                  {liveSnapshot && (
                    <div className="rounded-md border border-line/70 bg-surface p-2 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-ink">
                          {liveSnapshot.isOpen ? t("Cửa sổ đang mở") : t("Chưa mở")}
                        </span>
                        <span className="truncate font-mono text-[10px] text-ink-3">{liveSnapshot.url}</span>
                      </div>
                      {liveSnapshot.pageTitle && (
                        <div className="mt-0.5 truncate text-ink-2">{liveSnapshot.pageTitle}</div>
                      )}
                    </div>
                  )}

                  <div className="rounded-md border border-cyan-500/30 bg-cyan-500/8 px-2.5 py-1.5 text-[11px] text-ink-2">
                    {t("Mẹo nối dây: Kéo cổng màu tím ở đáy thẻ trình duyệt này thả vào đỉnh thẻ Nhân viên hoặc Nhóm Muse để cầu nối hai chiều hoạt động tự động.")}
                  </div>
                </>
              )}
            </div>
          )}

          {(provider === "arena_ai" || provider === "google_flow" || provider === "openai_compat") && (
            <Button
              size="sm"
              variant="ghost"
              icon={<ExternalLink className="size-3.5" />}
              onClick={() =>
                void call(
                  "app.openUrl",
                  {
                    url:
                      toolWebUrl ||
                      (provider === "arena_ai"
                        ? "https://arena.ai/"
                        : provider === "google_flow"
                          ? "https://labs.google/fx/tools/flow"
                          : "https://chatgpt.com/"),
                  },
                  { quiet: true },
                )
              }
            >
              {provider === "arena_ai"
                ? t("Mở trang web Arena AI")
                : provider === "google_flow"
                  ? t("Mở trang web Google Flow")
                  : t("Mở trang web ChatGPT")}
            </Button>
          )}
        </>
      )}

      {node.kind === "idea" && (
        <div className="flex flex-col gap-3 rounded-xl border border-amber-500/35 bg-amber-500/5 p-3">
          <div className="grid grid-cols-2 gap-2">
            <Field label={t("Giai đoạn ý tưởng")} htmlFor="wf-idea-stage">
              <Select id="wf-idea-stage" value={ideaStage} onChange={(e) => setIdeaStage(e.target.value as WorkflowIdeaStage)}>
                <option value="spark">{t("Cảm hứng")}</option>
                <option value="hook">{t("Móc nối")}</option>
                <option value="script">{t("Kịch bản")}</option>
                <option value="review">{t("Chờ kiểm")}</option>
                <option value="ready">{t("Chốt sản xuất")}</option>
              </Select>
            </Field>
            <Field label={t("Màu thẻ")} htmlFor="wf-idea-color">
              <Select id="wf-idea-color" value={ideaColor} onChange={(e) => setIdeaColor(e.target.value as WorkflowIdeaColor)}>
                <option value="amber">{t("Vàng hổ phách")}</option>
                <option value="sky">{t("Xanh da trời")}</option>
                <option value="violet">{t("Tím sáng tạo")}</option>
                <option value="emerald">{t("Xanh ngọc")}</option>
                <option value="rose">{t("Hồng san hô")}</option>
                <option value="slate">{t("Xám trung tính")}</option>
              </Select>
            </Field>
          </div>

          {/* Reference Image Pack on Idea Card */}
          <div className="flex flex-col gap-2 rounded-lg border border-line/80 bg-surface/80 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1 text-xs font-semibold text-ink">
                <ImageIcon className="size-3.5 text-emerald-600" />
                <span>{t("Ảnh tham khảo / Bộ ảnh Pinterest ({n})", { n: attachments.length })}</span>
              </span>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  loading={pickingImages}
                  onClick={async () => {
                    setPickingImages(true);
                    try {
                      const res = await call<{ label: string; attachments: WorkflowNodeAttachment[] } | null>(
                        "workflow.pickImagePack",
                        { mode: "files" },
                        { quiet: true },
                      );
                      if (res?.attachments.length) {
                        const merged = [...attachments];
                        const seen = new Set(merged.map((x) => x.refId));
                        for (const item of res.attachments) {
                          if (!seen.has(item.refId)) {
                            seen.add(item.refId);
                            merged.push(item);
                          }
                        }
                        setAttachments(merged.slice(0, 24));
                        await onSave({ title, config: { ...node.config, note, ideaColor, ideaStage, sourceUrl: sourceUrl.trim() || undefined, attachments: merged.slice(0, 24) } });
                      }
                    } catch (err) {
                      pushToast({ tone: "danger", title: errText(err) }, 4000);
                    } finally {
                      setPickingImages(false);
                    }
                  }}
                >
                  {t("+ Chọn ảnh")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-6 px-2 text-[11px]"
                  loading={pickingImages}
                  onClick={async () => {
                    setPickingImages(true);
                    try {
                      const res = await call<{ label: string; attachments: WorkflowNodeAttachment[] } | null>(
                        "workflow.pickImagePack",
                        { mode: "folder" },
                        { quiet: true },
                      );
                      if (res?.attachments.length) {
                        const merged = [...attachments];
                        const seen = new Set(merged.map((x) => x.refId));
                        for (const item of res.attachments) {
                          if (!seen.has(item.refId)) {
                            seen.add(item.refId);
                            merged.push(item);
                          }
                        }
                        setAttachments(merged.slice(0, 24));
                        await onSave({ title, config: { ...node.config, note, ideaColor, ideaStage, sourceUrl: sourceUrl.trim() || undefined, attachments: merged.slice(0, 24) } });
                      }
                    } catch (err) {
                      pushToast({ tone: "danger", title: errText(err) }, 4000);
                    } finally {
                      setPickingImages(false);
                    }
                  }}
                >
                  {t("+ Thư mục ảnh")}
                </Button>
              </div>
            </div>

            {attachments.length > 0 ? (
              <div className="grid grid-cols-3 gap-1.5">
                {attachments.map((att) => (
                  <div key={att.refId} className="group relative overflow-hidden rounded-lg border border-line bg-black/5">
                    <img src={`muse-media://ref/${att.refId}`} alt={att.name} className="h-16 w-full object-cover" />
                    <button
                      type="button"
                      title={t("Gỡ ảnh này")}
                      onClick={async () => {
                        const next = attachments.filter((x) => x.refId !== att.refId);
                        setAttachments(next);
                        await onSave({ title, config: { ...node.config, note, ideaColor, ideaStage, sourceUrl: sourceUrl.trim() || undefined, attachments: next } });
                      }}
                      className="absolute right-1 top-1 flex size-4 items-center justify-center rounded-full bg-black/65 text-white opacity-0 transition-opacity group-hover:opacity-100"
                    >
                      <X className="size-2.5" />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-ink-3">
                {t("Chọn thẻ này rồi bấm Ctrl+V để dán nhanh ảnh chụp màn hình, ảnh từ Google Sheets hoặc kéo thả bộ ảnh Pinterest vào bảng.")}
              </p>
            )}
          </div>

          <Field label={t("Liên kết nguồn tham khảo (Pinterest / Web / Sheet)")} htmlFor="wf-idea-url">
            <TextInput
              id="wf-idea-url"
              value={sourceUrl}
              placeholder="https://www.pinterest.com/pin/..."
              onChange={(e) => setSourceUrl(e.target.value)}
            />
          </Field>

          <div className="flex flex-wrap gap-1.5">
            {onSendMindMapToMuse && (
              <Button size="sm" variant="primary" icon={<Send className="size-3.5" />} onClick={() => onSendMindMapToMuse("branch", node.id)}>
                {t("Nhập dữ liệu (Chữ & Ảnh) vào Muse")}
              </Button>
            )}
            {onSpawnIdeaChild && (
              <Button size="sm" variant="ghost" icon={<Plus className="size-3.5" />} onClick={onSpawnIdeaChild}>
                {t("+ Nhánh con (Tab)")}
              </Button>
            )}
            {onSendIdeaToDirectChat && (
              <Button size="sm" variant="ghost" icon={<MessageSquare className="size-3.5" />} onClick={onSendIdeaToDirectChat}>
                {t("Chat AI riêng phát tán tiếp")}
              </Button>
            )}
            {onSendIdeaToGroupChat && (
              <Button size="sm" variant="ghost" icon={<MessagesSquare className="size-3.5" />} onClick={onSendIdeaToGroupChat}>
                {t("Gửi nhóm AI thảo luận")}
              </Button>
            )}
          </div>
        </div>
      )}

      {node.kind === "table" && (() => {
        const isZh = getLocale() === "zh";
        const L = (zh: string, en: string) => (isZh ? zh : en);
        const updateCol = (ci: number, val: string) => {
          const nextCols = [...tableData.columns];
          nextCols[ci] = val;
          setTableData({ ...tableData, columns: nextCols });
        };
        const updateCell = (ri: number, ci: number, val: string) => {
          const nextRows = tableData.rows.map((r, idx) => (idx === ri ? r.map((c, j) => (j === ci ? val : c)) : r));
          setTableData({ ...tableData, rows: nextRows });
        };
        const addRow = () => {
          setTableData({ ...tableData, rows: [...tableData.rows, tableData.columns.map(() => "")] });
        };
        const removeRow = (ri: number) => {
          setTableData({ ...tableData, rows: tableData.rows.filter((_, idx) => idx !== ri) });
        };
        const addCol = () => {
          const nextCols = [...tableData.columns, `${L("列", "Col")} ${tableData.columns.length + 1}`];
          const nextRows = tableData.rows.map((r) => [...r, ""]);
          setTableData({ columns: nextCols, rows: nextRows });
        };
        const removeCol = (ci: number) => {
          if (tableData.columns.length <= 1) return;
          setTableData({
            columns: tableData.columns.filter((_, idx) => idx !== ci),
            rows: tableData.rows.map((r) => r.filter((_, idx) => idx !== ci)),
          });
        };
        const applyPastedTable = () => {
          if (!tablePasteRaw.trim()) return;
          setTableData(parseDelimitedTable(tablePasteRaw));
          setTablePasteRaw("");
          pushToast({ tone: "ok", title: L("已解析粘贴内容，请点击上方「保存」生效", "Parsed table data — click Save above to apply") }, 3000);
        };
        const exportCsv = async () => {
          try {
            const res = await call<{ saved: boolean }>("workflow.exportTableCsv", { graphId: graph.id, nodeId: node.id }, { quiet: true });
            if (res?.saved) pushToast({ tone: "ok", title: L("已导出 CSV 表格文件", "Exported CSV file") }, 2500);
          } catch (e) {
            pushToast({ tone: "danger", title: errText(e) }, 4000);
          }
        };
        return (
          <div className="flex flex-col gap-3 rounded-xl border border-teal-500/35 bg-teal-500/5 p-3">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-teal-800 dark:text-teal-200">
                <Table2 className="size-3.5" />
                <span>{L(`表格编辑 (${tableData.rows.length} 行 · ${tableData.columns.length} 列)`, `Table Editor (${tableData.rows.length} rows, ${tableData.columns.length} cols)`)}</span>
              </div>
              <div className="flex flex-wrap gap-1">
                <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" icon={<Plus className="size-3" />} onClick={addRow}>
                  {L("+ 行", "+ Row")}
                </Button>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" icon={<Plus className="size-3" />} onClick={addCol}>
                  {L("+ 列", "+ Col")}
                </Button>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-[11px]" icon={<Download className="size-3" />} onClick={() => void exportCsv()}>
                  CSV
                </Button>
              </div>
            </div>

            <div className="scroll-area max-h-64 overflow-auto rounded-lg border border-line bg-surface">
              <table className="w-full border-collapse text-xs">
                <thead>
                  <tr className="bg-teal-500/10">
                    {tableData.columns.map((col, ci) => (
                      <th key={ci} className="min-w-[96px] border-b border-r border-line p-1">
                        <div className="flex items-center gap-1">
                          <input
                            type="text"
                            value={col}
                            onChange={(e) => updateCol(ci, e.target.value)}
                            className="w-full bg-transparent px-1 py-0.5 font-semibold text-ink focus:bg-surface focus:outline-none"
                          />
                          {tableData.columns.length > 1 && (
                            <button type="button" onClick={() => removeCol(ci)} className="text-ink-3 hover:text-danger-ink" title={L("删除此列", "Delete column")}>
                              <X className="size-3" />
                            </button>
                          )}
                        </div>
                      </th>
                    ))}
                    <th className="w-7 border-b border-line p-1" />
                  </tr>
                </thead>
                <tbody>
                  {tableData.rows.map((row, ri) => (
                    <tr key={ri} className="border-b border-line/60 last:border-b-0">
                      {tableData.columns.map((_c, ci) => (
                        <td key={ci} className="border-r border-line/60 p-1">
                          <input
                            type="text"
                            value={row[ci] ?? ""}
                            onChange={(e) => updateCell(ri, ci, e.target.value)}
                            className="w-full bg-transparent px-1 py-0.5 text-ink focus:bg-ink/4 focus:outline-none"
                          />
                        </td>
                      ))}
                      <td className="p-1 text-center">
                        <button type="button" onClick={() => removeRow(ri)} className="text-ink-3 hover:text-danger-ink" title={L("删除此行", "Delete row")}>
                          <Trash2 className="size-3" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="flex flex-col gap-1.5">
              <textarea
                rows={2}
                value={tablePasteRaw}
                onChange={(e) => setTablePasteRaw(e.target.value)}
                placeholder={L("可从 Excel / 谷歌表格复制后粘贴到这里，点下方按钮一键覆盖表格…", "Paste TSV/CSV from Excel or Google Sheets here to populate table…")}
                className="w-full rounded-lg border border-line bg-surface p-2 text-xs text-ink"
              />
              <div className="flex flex-wrap gap-1.5">
                <Button size="sm" disabled={!tablePasteRaw.trim()} onClick={applyPastedTable}>
                  {L("解析粘贴表格", "Apply Pasted Table")}
                </Button>
                {onSendMindMapToMuse && (
                  <Button size="sm" variant="primary" icon={<Send className="size-3.5" />} onClick={() => onSendMindMapToMuse("branch", node.id)}>
                    {L("连线发送表格给 Muse AI", "Send Table to Muse AI")}
                  </Button>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {node.kind === "board" && (() => {
        const isZh = getLocale() === "zh";
        const L = (zh: string, en: string) => (isZh ? zh : en);
        const bd = node.config.boardData ? sanitizeBoardData(node.config.boardData) : defaultBoardData("dark");
        return (
          <div className="flex flex-col gap-3 rounded-xl border border-indigo-500/35 bg-indigo-500/5 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-700 dark:text-indigo-300">
                <LayoutGrid className="size-4" />
                <span>{L("PureRef 图片灵感板", "PureRef Visual Moodboard")}</span>
              </span>
              <Pill tone="neutral" className="h-5 px-2 text-[11px]">
                {L(`${bd.images.length} 图 · ${bd.notes.length} 便签 · ${bd.sections.length} 分区`, `${bd.images.length} imgs · ${bd.notes.length} notes`)}
              </Pill>
            </div>

            {bd.images.length > 0 ? (
              <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-[#181a1f] p-2">
                {bd.images.slice(0, 6).map((im) => (
                  <img
                    key={im.id}
                    src={`muse-media://ref/${im.refId}`}
                    alt={im.name}
                    className="h-14 w-full rounded object-cover"
                  />
                ))}
              </div>
            ) : (
              <p className="text-xs text-ink-2">
                {L("进入图片板后可直接拖入多张参考图、Ctrl+V 粘贴截图、自由缩放摆放并贴思路便签，随时返回主思维导图让 AI 团队一起看。", "Open this moodboard to drop images, paste screenshots, arrange freely with sticky notes, and discuss with your AI team.")}
              </p>
            )}

            <div className="flex flex-wrap gap-1.5">
              {onOpenBoard && (
                <Button size="sm" variant="primary" icon={<Maximize2 className="size-3.5" />} onClick={() => onOpenBoard(node.id)}>
                  {L("进入 PureRef 全屏图片板", "Enter Fullscreen Moodboard")}
                </Button>
              )}
              {onSendMindMapToMuse && (
                <Button size="sm" icon={<Send className="size-3.5" />} onClick={() => onSendMindMapToMuse("branch", node.id)}>
                  {L("发给 AI / 群组一起看", "Share with AI / Group")}
                </Button>
              )}
              {onExportPack && (
                <Button size="sm" variant="ghost" icon={<Package className="size-3.5" />} onClick={() => onExportPack([node.id])}>
                  {L("打包 .nmpack", "Export .nmpack")}
                </Button>
              )}
            </div>
          </div>
        );
      })()}

      <Field label={node.kind === "idea" ? t("Nội dung ý tưởng / dàn ý chi tiết") : t("Ghi chú hiển thị trên thẻ")} htmlFor="wf-node-note">
        <div className="mb-1.5 flex items-center justify-between gap-2">
          <VoiceInputButton
            compact
            onText={(spoken) => setNote((prev) => mergeDictatedText(prev, spoken))}
          />
          <span className="text-[10px] text-ink-3">
            {getLocale() === "zh" ? "点麦克风直接语音追加笔记" : "Click mic to dictate"}
          </span>
        </div>
        <TextArea id="wf-node-note" rows={node.kind === "idea" ? 6 : 2} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
    </div>
  );
}

function EdgeInspector({
  graph,
  edge,
  onSave,
  onDelete,
}: {
  graph: WorkflowGraph;
  edge: WorkflowEdge;
  onSave: (patch: Record<string, unknown>) => Promise<void>;
  onDelete: () => void;
}) {
  const [label, setLabel] = useState(edge.label);
  const [kind, setKind] = useState<WorkflowEdgeKind>(edge.kind);
  const [triggerMode, setTriggerMode] = useState<WorkflowTriggerMode>(edge.triggerMode);
  const [conditionKeyword, setConditionKeyword] = useState(edge.conditionKeyword);
  const [promptTemplate, setPromptTemplate] = useState(edge.promptTemplate);
  const [maxLoops, setMaxLoops] = useState(edge.maxLoops);
  const [cooldownSec, setCooldownSec] = useState(edge.cooldownSec);
  const [enabled, setEnabled] = useState(edge.enabled);
  const [busy, setBusy] = useState(false);

  const fromNode = graph.nodes.find((n) => n.id === edge.fromNodeId);
  const toNode = graph.nodes.find((n) => n.id === edge.toNodeId);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onSave({ label, kind, triggerMode, conditionKeyword, promptTemplate, maxLoops, cooldownSec, enabled });
      pushToast({ tone: "ok", title: t("Đã lưu luật dây nối") }, 2200);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="scroll-area flex min-h-0 flex-1 flex-col gap-3.5 p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
            <GitBranch className="size-4 text-accent-ink" />
            <span>{t("Cấu hình dây nối")}</span>
          </h3>
          <p className="truncate text-xs text-ink-2">
            {fromNode?.title ?? edge.fromNodeId} → {toNode?.title ?? edge.toNodeId}
          </p>
        </div>
        <div className="flex items-center gap-1.5">
          <Button size="sm" variant="primary" icon={<Save className="size-3.5" />} loading={busy} onClick={() => void save()}>
            {t("Lưu")}
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 className="size-3.5" />} onClick={onDelete}>
            {t("Xoá")}
          </Button>
        </div>
      </div>

      <Field label={t("Nhãn tuyến (ví dụ: Tuyến làm tiếp phần sau)")} htmlFor="wf-edge-lbl">
        <TextInput id="wf-edge-lbl" value={label} onChange={(e) => setLabel(e.target.value)} />
      </Field>

      {edge.kind !== "asset" && (
        <>
          <Field label={t("Chế độ chuyển tiếp")}>
            <Segmented<WorkflowTriggerMode>
              label={t("Chế độ chuyển tiếp")}
              size="sm"
              value={triggerMode}
              onChange={setTriggerMode}
              options={[
                { value: "approval", label: t("Duyệt tay") },
                { value: "manual", label: t("Thủ công") },
                { value: "auto", label: t("Tự động") },
              ]}
            />
          </Field>

          <Field label={t("Kiểu dây")}>
            <Segmented<"flow" | "feedback">
              label={t("Kiểu dây")}
              size="sm"
              value={kind === "feedback" ? "feedback" : "flow"}
              onChange={setKind}
              options={[
                { value: "flow", label: t("Luồng xuôi") },
                { value: "feedback", label: t("Vòng phản hồi / làm tiếp") },
              ]}
            />
          </Field>

          <Field label={t("Từ khoá điều kiện (tuỳ chọn)")} htmlFor="wf-edge-kw" hint={t("Chỉ kích hoạt dây này khi kết quả có chứa từ khoá (để trống = luôn khớp).")}>
            <TextInput id="wf-edge-kw" value={conditionKeyword} placeholder="续贴 / viral" onChange={(e) => setConditionKeyword(e.target.value)} />
          </Field>

          <Field label={t("Mẫu gói lệnh gửi sang nút đích")} htmlFor="wf-edge-tpl" hint={t("Dùng {{input}} để chèn kết quả từ nút nguồn.")}>
            <TextArea id="wf-edge-tpl" rows={3} value={promptTemplate} placeholder="{{input}}" onChange={(e) => setPromptTemplate(e.target.value)} />
          </Field>

          <div className="grid grid-cols-2 gap-3">
            <Field label={t("Giới hạn vòng lặp tối đa")}>
              <Stepper value={maxLoops} onChange={setMaxLoops} min={WORKFLOW_MAX_LOOPS_MIN} max={WORKFLOW_MAX_LOOPS_MAX} label={t("Vòng lặp tối đa")} />
            </Field>
            <Field label={t("Thời gian nghỉ (giây)")} htmlFor="wf-edge-cd">
              <TextInput
                id="wf-edge-cd"
                type="number"
                min={0}
                max={86400}
                value={String(cooldownSec)}
                onChange={(e) => setCooldownSec(Math.max(0, Math.min(86400, Number(e.target.value) || 0)))}
              />
            </Field>
          </div>
        </>
      )}

      <label className="flex items-center gap-2 text-xs font-medium text-ink">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} className="size-4 accent-[var(--color-accent)]" />
        <span>{t("Bật dây nối này")}</span>
      </label>
    </div>
  );
}

// ---------------------------------------------------------------- Shared Bidirectional Browser Bridge UI (Direct + Group Chat)

export function MountedBrowserBar({
  graphId,
  tools,
  includeContext,
  onToggleIncludeContext,
  onInsertFeedback,
}: {
  graphId: string;
  tools: WorkflowNode[];
  includeContext: boolean;
  onToggleIncludeContext: (v: boolean) => void;
  onInsertFeedback: (text: string) => void;
}) {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selectedToolId, setSelectedToolId] = useState<string>(tools[0]?.id ?? "");

  useEffect(() => {
    if (!tools.some((x) => x.id === selectedToolId)) {
      setSelectedToolId(tools[0]?.id ?? "");
    }
  }, [tools, selectedToolId]);

  if (tools.length === 0) return null;

  const openComponent = async (node: WorkflowNode) => {
    setBusyId(node.id);
    try {
      await call<OpenToolBrowserResult>(
        "workflow.openToolBrowser",
        { graphId, nodeId: node.id },
        { quiet: true },
      );
      pushToast({ tone: "ok", title: t("Đã mở trình duyệt thành phần: {name}", { name: node.title }) }, 2400);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    } finally {
      setBusyId(null);
    }
  };

  const captureBackToChat = async () => {
    const target = tools.find((x) => x.id === selectedToolId) ?? tools[0];
    if (!target) return;
    setBusyId(`cap:${target.id}`);
    try {
      const [snap, files] = await Promise.all([
        call<BrowserSessionSnapshot>("workflow.inspectToolBrowser", { graphId, nodeId: target.id }, { quiet: true }),
        call<BrowserWatchFileResult[]>("workflow.listToolWatchFiles", { graphId, nodeId: target.id, limit: 3 }, { quiet: true }).catch(
          () => [] as BrowserWatchFileResult[],
        ),
      ]);
      const parts = [
        t("[Kết quả từ trình duyệt thành phần: {title}]", {
          title: target.config.accountLabel ? `${target.title} (${target.config.accountLabel})` : target.title,
        }),
        snap.url ? `URL: ${snap.url}` : "",
        snap.pageTitle ? t("Tiêu đề trang: {title}", { title: snap.pageTitle }) : "",
        snap.textExcerpt
          ? t("Nội dung trang hiện tại:\n{text}", { text: snap.textExcerpt })
          : snap.isOpen
            ? ""
            : t("(Cửa sổ chưa mở — hãy mở và đăng nhập trước)"),
        files.length > 0
          ? t("Tệp mới tải về gần đây:\n{files}", { files: files.map((f) => `- ${f.name} (${f.path})`).join("\n") })
          : "",
      ].filter(Boolean);
      onInsertFeedback(parts.join("\n"));
      pushToast({ tone: "ok", title: t("Đã chụp tóm tắt trang vào ô nhập tin nhắn") }, 2500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4000);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="mb-2 flex flex-col gap-1.5 rounded-lg border border-cyan-500/30 bg-cyan-500/8 px-2.5 py-2 text-[11px]">
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1 font-semibold text-cyan-800 dark:text-cyan-200">
          <Globe className="size-3.5" />
          <span>{t("Thành phần trình duyệt đã nối ({n})", { n: tools.length })}</span>
        </span>
        <div className="flex items-center gap-1.5">
          {tools.length > 1 && (
            <Select
              aria-label={t("Chọn thành phần trình duyệt")}
              value={selectedToolId}
              onChange={(e) => setSelectedToolId(e.target.value)}
              className="h-6 w-auto max-w-[140px] py-0 text-[10px]"
            >
              {tools.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.title}
                  {n.config.accountLabel ? ` (${n.config.accountLabel})` : ""}
                </option>
              ))}
            </Select>
          )}
          <button
            type="button"
            disabled={busyId !== null}
            onClick={() => void captureBackToChat()}
            className="inline-flex h-6 items-center gap-1 rounded-md border border-cyan-600/40 bg-surface px-2 text-[10px] font-medium text-cyan-800 hover:bg-cyan-500/15 disabled:opacity-50 dark:text-cyan-200"
            title={t("Đọc trạng thái trang hiện tại và tệp mới tải về để gửi lại cho Muse")}
          >
            <Download className="size-3" />
            <span>{t("Lấy trang trả về AI")}</span>
          </button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {tools.map((node) => (
          <button
            key={node.id}
            type="button"
            disabled={busyId === node.id}
            onClick={() => void openComponent(node)}
            className="inline-flex items-center gap-1 rounded-full border border-cyan-600/35 bg-surface px-2 py-0.5 text-[10px] font-medium text-ink hover:border-cyan-600 hover:bg-cyan-500/10"
            title={t("Nhấp để mở cửa sổ đăng nhập giữ Cookie của thành phần này")}
          >
            <Globe className="size-2.5 text-cyan-600" />
            <span>{node.title}</span>
            {node.config.accountLabel && <span className="font-mono text-[9px] text-ink-3">· {node.config.accountLabel}</span>}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-1.5 text-[10px] text-ink-2">
        <input
          type="checkbox"
          checked={includeContext}
          onChange={(e) => onToggleIncludeContext(e.target.checked)}
          className="size-3 accent-[var(--color-accent)]"
        />
        <span>{t("Tự động đính kèm URL & trạng thái trang đã lọc nhạy cảm (tuyệt đối không gửi mật khẩu / Cookie)")}</span>
      </label>
    </div>
  );
}

export function BrowserReplyActions({
  graphId,
  replyText,
  tools,
}: {
  graphId: string;
  replyText: string;
  tools: WorkflowNode[];
}) {
  const actions = useMemo(() => extractBrowserActionsFromReply(replyText, tools), [replyText, tools]);
  const [targetByIdx, setTargetByIdx] = useState<Record<number, string>>({});
  const [quickNodeId, setQuickNodeId] = useState<string>(tools[0]?.id ?? "");
  const [runningKey, setRunningKey] = useState<string | null>(null);

  useEffect(() => {
    if (!tools.some((x) => x.id === quickNodeId)) setQuickNodeId(tools[0]?.id ?? "");
  }, [tools, quickNodeId]);

  if (tools.length === 0 || !replyText.trim()) return null;

  const runBridge = async (key: string, nodeId: string, act: Pick<BrowserBridgeAction, "action" | "url" | "text">) => {
    setRunningKey(key);
    try {
      const res = await call<BrowserBridgeExecuteResult>(
        "workflow.executeToolBridge",
        {
          graphId,
          nodeId,
          action: act.action,
          ...(act.url ? { url: act.url } : {}),
          ...(act.text ? { text: act.text } : {}),
        },
        { quiet: true },
      );
      pushToast(
        {
          tone: "ok",
          title: res.filled
            ? t("Đã mở trình duyệt thành phần và tự điền nội dung")
            : res.copiedToClipboard
              ? t("Đã mở trình duyệt thành phần và chép sẵn nội dung (Ctrl+V)")
              : t("Đã mở trình duyệt thành phần"),
          body: res.url,
        },
        3600,
      );
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setRunningKey(null);
    }
  };

  return (
    <div className="mt-2 flex flex-col gap-1.5 border-t border-line/50 pt-1.5">
      {actions.map((act, idx) => {
        const chosenId = targetByIdx[idx] ?? act.nodeId ?? tools[0]?.id ?? "";
        const targetNode = tools.find((x) => x.id === chosenId) ?? tools[0];
        if (!targetNode) return null;
        return (
          <div key={`${idx}-${act.component}`} className="rounded-lg border border-cyan-500/40 bg-cyan-500/8 p-2 text-[11px]">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <div className="flex min-w-0 items-center gap-1.5 font-semibold text-cyan-800 dark:text-cyan-200">
                <Globe className="size-3.5 shrink-0" />
                <span className="truncate">{act.summary || t("Đề xuất thao tác trình duyệt thành phần")}</span>
              </div>
              <div className="flex items-center gap-1">
                {tools.length > 1 && (
                  <Select
                    aria-label={t("Chọn thành phần trình duyệt")}
                    value={chosenId}
                    onChange={(e) => setTargetByIdx((prev) => ({ ...prev, [idx]: e.target.value }))}
                    className="h-6 w-auto max-w-[130px] py-0 text-[10px]"
                  >
                    {tools.map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.title}
                      </option>
                    ))}
                  </Select>
                )}
                <button
                  type="button"
                  disabled={runningKey !== null}
                  onClick={() => void runBridge(`act-${idx}`, chosenId, act)}
                  className="inline-flex h-6 items-center gap-1 rounded-md bg-cyan-600 px-2 text-[10px] font-semibold text-white hover:bg-cyan-700 disabled:opacity-50"
                >
                  <Play className="size-2.5" />
                  <span>{t("Xác nhận & chạy")}</span>
                </button>
              </div>
            </div>
            {act.url && <div className="mt-0.5 truncate font-mono text-[10px] text-ink-3">{act.url}</div>}
            {act.text && <p className="mt-1 line-clamp-3 whitespace-pre-wrap rounded bg-surface/80 px-2 py-1 text-[10px] text-ink">{act.text}</p>}
          </div>
        );
      })}

      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {tools.length > 1 && (
          <Select
            aria-label={t("Chọn thành phần trình duyệt")}
            value={quickNodeId}
            onChange={(e) => setQuickNodeId(e.target.value)}
            className="h-6 w-auto max-w-[140px] py-0 text-[10px]"
          >
            {tools.map((n) => (
              <option key={n.id} value={n.id}>
                {n.title}
                {n.config.accountLabel ? ` (${n.config.accountLabel})` : ""}
              </option>
            ))}
          </Select>
        )}
        <button
          type="button"
          disabled={runningKey !== null || !quickNodeId}
          onClick={() => void runBridge("quick", quickNodeId, { action: "fill_prompt", text: replyText })}
          className="inline-flex items-center gap-1 rounded-full border border-cyan-500/45 bg-cyan-500/10 px-2.5 py-0.5 text-[11px] font-medium text-cyan-800 hover:bg-cyan-500/20 disabled:opacity-50 dark:text-cyan-200"
          title={t("Mở trình duyệt thành phần và tự điền nội dung phản hồi này vào ô nhập chính")}
        >
          <Globe className="size-3" />
          <span>
            {tools.length === 1
              ? t("Đẩy sang {name}", { name: tools[0]!.title })
              : t("Đẩy sang trình duyệt thành phần")}
          </span>
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- In-Canvas Direct 1-on-1 Employee Chat Pane

export function EmployeeDirectChatPane({
  graph,
  employee,
  employees,
  onSelectEmployee,
  onControlAccount,
  pendingPrompt,
  onExtractToCanvas,
}: {
  graph?: WorkflowGraph | null;
  employee: EmployeeView | null;
  employees: EmployeeView[];
  onSelectEmployee: (empId: string) => void;
  onControlAccount?: (accountId: string) => void;
  pendingPrompt?: { seq: number; text: string; sourceNodeId?: string } | null;
  onExtractToCanvas?: (replyText: string, anchorNodeId?: string | null) => void;
}) {
  const empId = employee?.id ?? "";
  const list = useTaskList({ employee: empId }, { key: `direct:${empId}`, limit: 20, enabled: !!empId });
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [newMode, setNewMode] = useState(false);
  const [text, setText] = useState("");
  const [attachedRefs, setAttachedRefs] = useState<WorkflowNodeAttachment[]>([]);
  const [autonomous, setAutonomous] = useState(false);
  const [includeBrowserCtx, setIncludeBrowserCtx] = useState(true);
  const [busy, setBusy] = useState(false);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const bottomRef = useRef<HTMLDivElement>(null);
  const seenThreadRef = useRef<string | null>(null);

  const mountedTools = useMemo(
    () => (graph && employee ? getMountedBrowserTools(graph, { employeeId: employee.id }) : []),
    [graph, employee],
  );

  useEffect(() => {
    setSelectedCode(null);
    setNewMode(false);
    setText("");
  }, [empId]);

  useEffect(() => {
    if (!pendingPrompt?.text) return;
    setText(pendingPrompt.text);
  }, [pendingPrompt?.seq]);

  const activeCode = useMemo(() => {
    if (newMode) return null;
    if (selectedCode && list.items.some((x) => x.code === selectedCode)) return selectedCode;
    return list.items[0]?.code ?? null;
  }, [newMode, selectedCode, list.items]);

  const { detail, loading: loadingDetail } = useTaskDetail(activeCode);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [detail?.turns.length]);

  useEffect(() => {
    if (!detail?.task.code) return;
    const code = detail.task.code;
    if (seenThreadRef.current !== code) {
      seenThreadRef.current = code;
      for (const turn of detail.turns) {
        if (turn.answer?.text) markReplySeenForAutoSpeak(`emp-turn-${code}-${turn.no}`);
      }
      return;
    }
    for (const turn of detail.turns) {
      if (turn.answer?.text) speakReplyIfAuto(`emp-turn-${code}-${turn.no}`, turn.answer.text);
    }
  }, [detail?.task.code, detail?.turns]);

  const send = async () => {
    if (!employee || !text.trim() || busy) return;
    setBusy(true);
    try {
      let msg = text.trim();
      if (includeBrowserCtx && graph && mountedTools.length > 0) {
        const snapshots = new Map<string, BrowserSessionSnapshot>();
        await Promise.all(
          mountedTools.map(async (node) => {
            const snap = await call<BrowserSessionSnapshot>(
              "workflow.inspectToolBrowser",
              { graphId: graph.id, nodeId: node.id },
              { quiet: true },
            ).catch(() => null);
            if (snap) snapshots.set(node.id, snap);
          }),
        );
        const ctx = buildMountedBrowserContextPrompt(mountedTools, snapshots);
        if (ctx) msg = `${ctx}\n\n${msg}`;
      }
      const refIds = attachedRefs.map((r) => r.refId);
      if (activeCode && detail?.task && (detail.task.state === "done" || detail.task.state === "failed" || detail.task.state === "cancelled")) {
        await call("task.reply", { code: activeCode, message: msg, ...(refIds.length ? { referenceIds: refIds } : {}) }, { quiet: true });
      } else if (activeCode && detail?.task) {
        await call("task.reply", { code: activeCode, message: msg, ...(refIds.length ? { referenceIds: refIds } : {}) }, { quiet: true });
      } else {
        const created = await call<Task>(
          "task.assign",
          {
            employee: employee.id,
            prompt: msg,
            autonomous,
            ...(refIds.length ? { referenceIds: refIds } : {}),
            clientRequestId: `wf_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
          },
          { quiet: true },
        );
        setNewMode(false);
        setSelectedCode(created.code);
      }
      setText("");
      setAttachedRefs([]);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  const sendReplyOption = async (optionText: string) => {
    if (!activeCode || busy) return;
    setBusy(true);
    try {
      await call("task.reply", { code: activeCode, message: optionText }, { quiet: true });
      pushToast({ tone: "ok", title: t("Đã gửi phê duyệt: {opt}", { opt: optionText.slice(0, 60) }) }, 2500);
    } catch (err) {
      pushToast({ tone: "danger", title: errText(err) }, 4500);
    } finally {
      setBusy(false);
    }
  };

  if (!employee) {
    return (
      <Empty
        icon={<MessageSquare className="size-6" />}
        title={t("Chọn một nhân viên AI để chat trực tiếp")}
        body={t("Chuột phải hoặc nhấp đúp vào thẻ nhân viên trên sơ đồ để trao đổi riêng ngay tại đây.")}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header: switch employee + switch conversation / new thread */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3.5 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <EmployeeAvatar avatar={employee.avatar} size={26} />
          <Select
            aria-label={t("Chọn nhân viên")}
            value={employee.id}
            onChange={(e) => onSelectEmployee(e.target.value)}
            className="h-8 w-auto max-w-[165px] text-xs font-semibold"
          >
            {employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} (@{e.handle})
              </option>
            ))}
          </Select>
          {detail?.task && (
            <Pill tone={TASK_TONE[detail.task.state]} className="h-5 px-2 text-[10px]">
              {taskLabel(detail.task.state)}
            </Pill>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {list.items.length > 0 && (
            <Select
              aria-label={t("Chọn luồng hội thoại")}
              value={activeCode ?? "__new__"}
              onChange={(e) => {
                if (e.target.value === "__new__") {
                  setNewMode(true);
                  setSelectedCode(null);
                } else {
                  setNewMode(false);
                  setSelectedCode(e.target.value);
                }
              }}
              className="h-8 w-auto max-w-[170px] text-xs"
            >
              <option value="__new__">+ {t("Hội thoại mới")}</option>
              {list.items.map((item) => (
                <option key={item.code} value={item.code}>
                  {item.code}: {item.title}
                </option>
              ))}
            </Select>
          )}
          <Button
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            icon={<Plus className="size-3.5" />}
            onClick={() => {
              setNewMode(true);
              setSelectedCode(null);
            }}
          >
            {t("Mới")}
          </Button>
          <AutoSpeakToggle compact />
          {employee.accountId && onControlAccount && (
            <Button
              size="sm"
              variant="ghost"
              className="h-7 px-2 text-xs"
              icon={<MonitorPlay className="size-3.5" />}
              onClick={() => onControlAccount(employee.accountId!)}
            >
              {t("Điều khiển Muse")}
            </Button>
          )}
        </div>
      </div>

      {/* Messages */}
      <div className="scroll-area flex min-h-0 flex-1 flex-col gap-3 p-3.5">
        {!employee.accountId && (
          <Band tone="attention">{t("Nhân viên này chưa gắn tài khoản Muse — hãy gắn tài khoản để gửi tin.")}</Band>
        )}
        {newMode || (!activeCode && !list.loading) ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 py-8 text-center">
            <EmployeeAvatar avatar={employee.avatar} size={42} />
            <div className="text-sm font-semibold text-ink">{employee.name}</div>
            <p className="max-w-xs text-xs text-ink-2">
              {employee.description || t("Gửi tin nhắn hoặc giao yêu cầu trực tiếp cho nhân viên này ngay bên cạnh sơ đồ.")}
            </p>
          </div>
        ) : loadingDetail && !detail ? (
          <div className="flex flex-1 items-center justify-center">
            <Spinner label={t("Đang tải")} />
          </div>
        ) : detail ? (
          <>
            {detail.turns.map((turn) => (
              <div key={turn.no} className="flex flex-col gap-2">
                <div className="ml-6 self-end rounded-2xl rounded-tr-sm bg-accent/14 px-3 py-2 text-xs leading-relaxed text-ink">
                  <div className="mb-0.5 text-[10px] font-medium text-accent-ink">
                    {turn.origin === "autonomous" ? t("Tự quyết · lượt {no}", { no: turn.no }) : t("Bạn")}
                  </div>
                  <div className="whitespace-pre-wrap break-words">{turn.message}</div>
                </div>
                {turn.answer ? (
                  <div className="mr-4 rounded-2xl rounded-tl-sm border border-line bg-surface px-3 py-2.5 text-xs text-ink">
                    <div className="mb-1 flex items-center justify-between gap-1.5 text-[10px] font-semibold text-ink-2">
                      <span className="inline-flex items-center gap-1.5">
                        <EmployeeAvatar avatar={employee.avatar} size={16} />
                        <span>{employee.name}</span>
                      </span>
                      <SpeakReplyButton compact id={`emp-turn-${detail.task.code}-${turn.no}`} text={turn.answer.text} />
                    </div>
                    <AnswerBody text={turn.answer.text} clamp={false} />
                    {graph && mountedTools.length > 0 && turn.answer.text.trim().length > 0 && (
                      <BrowserReplyActions graphId={graph.id} replyText={turn.answer.text} tools={mountedTools} />
                    )}
                    {turn.answer.text.trim().length > 0 && (
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5 border-t border-line/50 pt-1.5">
                        <FirefoxReplyDispatchBar replyText={turn.answer.text} />
                        {onExtractToCanvas && (
                          <button
                            type="button"
                            onClick={() => onExtractToCanvas(turn.answer!.text, pendingPrompt?.sourceNodeId ?? null)}
                            className="inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2.5 py-0.5 text-[11px] font-medium text-amber-800 hover:bg-amber-500/20 dark:text-amber-200"
                          >
                            <Lightbulb className="size-3" />
                            <span>{t("Tách thành nhánh sơ đồ")}</span>
                          </button>
                        )}
                      </div>
                    )}
                    {turn.answer.choices && turn.answer.choices.length > 0 && turn.no === detail.turns[detail.turns.length - 1]?.no && (
                      <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-line/60 pt-2">
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold text-accent-ink">
                          <CheckCheck className="size-3" />
                          {t("Phê duyệt nhanh:")}
                        </span>
                        {turn.answer.choices.flatMap((c) => c.options).slice(0, 6).map((opt) => (
                          <button
                            key={opt}
                            type="button"
                            disabled={busy}
                            onClick={() => void sendReplyOption(opt)}
                            className="rounded-full border border-accent/40 bg-accent-soft/60 px-2.5 py-0.5 text-[11px] font-medium text-accent-ink hover:bg-accent-soft disabled:opacity-50"
                          >
                            {opt}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : turn.error ? (
                  <Band tone="danger">{t(turn.error)}</Band>
                ) : (
                  <div className="mr-4 flex items-center gap-2 rounded-xl border border-line bg-surface/60 px-3 py-2 text-xs text-ink-2">
                    <Spinner />
                    <span>{t("Đang xử lý…")}</span>
                  </div>
                )}
              </div>
            ))}
            <div ref={bottomRef} />
          </>
        ) : null}
      </div>

      {/* Composer */}
      <div className="border-t border-line bg-surface/75 p-3">
        {graph && mountedTools.length > 0 && (
          <MountedBrowserBar
            graphId={graph.id}
            tools={mountedTools}
            includeContext={includeBrowserCtx}
            onToggleIncludeContext={setIncludeBrowserCtx}
            onInsertFeedback={(snippet) => setText((cur) => (cur.trim() ? `${cur.trim()}\n\n${snippet}` : snippet))}
          />
        )}
        {!activeCode && (
          <label className="mb-2 flex items-center gap-2 text-[11px] text-ink-2">
            <input type="checkbox" checked={autonomous} onChange={(e) => setAutonomous(e.target.checked)} className="size-3.5 accent-[var(--color-accent)]" />
            <span>{t("Tự quyết trong phạm vi việc này (tối đa 6 lượt)")}</span>
          </label>
        )}
        {attachedRefs.length > 0 && (
          <div className="mb-2 flex flex-wrap gap-1.5">
            {attachedRefs.map((att) => (
              <div key={att.refId} className="relative overflow-hidden rounded-lg border border-line bg-surface">
                <img src={`muse-media://ref/${att.refId}`} alt={att.name} className="size-12 object-cover" />
                <button
                  type="button"
                  onClick={() => setAttachedRefs((prev) => prev.filter((x) => x.refId !== att.refId))}
                  className="absolute right-0.5 top-0.5 flex size-4 items-center justify-center rounded-full bg-black/65 text-white"
                  title={t("Gỡ ảnh này")}
                >
                  <X className="size-2.5" />
                </button>
              </div>
            ))}
          </div>
        )}
        <div className="flex items-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            className="h-9 shrink-0 px-2"
            icon={<ImageIcon className="size-4" />}
            title={t("Đính kèm ảnh gửi trực tiếp cho nhân viên Muse (hoặc dán ảnh Ctrl+V vào ô nhập)")}
            onClick={async () => {
              try {
                const ref = await call<{ id: string; name: string; mime: string } | null>("reference.pick", {}, { quiet: true });
                if (ref && !attachedRefs.some((x) => x.refId === ref.id)) {
                  setAttachedRefs((prev) => [...prev, { refId: ref.id, name: ref.name, mime: ref.mime }].slice(0, 10));
                }
              } catch (err) {
                pushToast({ tone: "danger", title: errText(err) }, 4000);
              }
            }}
          />
          <VoiceInputButton
            compact
            targetRef={taRef}
            disabled={busy || !employee.accountId}
            onText={(spoken) => setText((cur) => mergeDictatedText(cur, spoken))}
          />
          <TextArea
            ref={taRef}
            rows={2}
            value={text}
            placeholder={
              activeCode
                ? t("Nhắn tiếp trong luồng {code}… (Ctrl+Enter để gửi · Ctrl+V dán ảnh)", { code: activeCode })
                : t("Giao yêu cầu hoặc trò chuyện với {name}… (Ctrl+Enter để gửi · Ctrl+V dán ảnh)", { name: employee.name })
            }
            onChange={(e) => setText(e.target.value)}
            onPaste={(e) => {
              const items = Array.from(e.clipboardData?.items ?? []);
              const img = items.find((it) => it.kind === "file" && it.type.startsWith("image/"))?.getAsFile();
              if (!img) return;
              e.preventDefault();
              const reader = new FileReader();
              reader.onload = () => {
                if (typeof reader.result !== "string") return;
                void call<{ id: string; name: string; mime: string }>("reference.addBytes", { data: reader.result, name: img.name || "pasted.png" }, { quiet: true })
                  .then((ref) => {
                    if (ref && !attachedRefs.some((x) => x.refId === ref.id)) {
                      setAttachedRefs((prev) => [...prev, { refId: ref.id, name: ref.name, mime: ref.mime }].slice(0, 10));
                    }
                  })
                  .catch((err) => pushToast({ tone: "danger", title: errText(err) }, 4000));
              };
              reader.readAsDataURL(img);
            }}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                e.preventDefault();
                void send();
              }
            }}
            className="text-sm"
          />
          <Button
            variant="primary"
            size="sm"
            icon={<Send className="size-3.5" />}
            loading={busy}
            disabled={!text.trim() || !employee.accountId}
            onClick={() => void send()}
          >
            {t("Gửi")}
          </Button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Pack Selected Employee Nodes into a Group Dialog

export function PackNodesToGroupDialog({
  open,
  selectedNodes,
  employees,
  onConfirm,
  onClose,
}: {
  open: boolean;
  selectedNodes: WorkflowNode[];
  employees: EmployeeView[];
  onConfirm: (input: { name: string; description: string; leaderEmployeeId: string | null }) => Promise<void>;
  onClose: () => void;
}) {
  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const selectedEmps = useMemo(
    () => selectedNodes.map((n) => (n.refId ? empMap.get(n.refId) : undefined)).filter((e): e is EmployeeView => !!e),
    [selectedNodes, empMap],
  );
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [leaderId, setLeaderId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName("");
    setDescription("");
    setLeaderId(selectedEmps[0]?.id ?? "");
    setBusy(false);
    setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = async () => {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onConfirm({ name: name.trim(), description: description.trim(), leaderEmployeeId: leaderId || null });
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={t("Đóng gói nhân viên thành nhóm mới")}
      width={500}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" icon={<Boxes className="size-4" />} loading={busy} disabled={!name.trim()} onClick={() => void submit()}>
            {t("Tạo nhóm trên sơ đồ")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div className="flex flex-wrap gap-1.5">
          {selectedEmps.map((emp) => (
            <span key={emp.id} className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink">
              <EmployeeAvatar avatar={emp.avatar} size={18} />
              <span>{emp.name}</span>
              {leaderId === emp.id && <Crown className="size-3 text-amber-600" />}
            </span>
          ))}
        </div>
        <Field label={t("Tên nhóm")} htmlFor="pack-grp-name">
          <TextInput id="pack-grp-name" value={name} placeholder={t("Ví dụ: Nhóm Sản Xuất Video")} onChange={(e) => setName(e.target.value)} autoFocus />
        </Field>
        <Field label={t("Chức năng / mục tiêu của nhóm (tuỳ chọn)")} htmlFor="pack-grp-desc">
          <TextArea id="pack-grp-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        {selectedEmps.length > 0 && (
          <Field label={t("Chọn trưởng nhóm phụ trách chia việc")} htmlFor="pack-grp-leader">
            <Select id="pack-grp-leader" value={leaderId} onChange={(e) => setLeaderId(e.target.value)}>
              {selectedEmps.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.name} (@{e.handle})
                </option>
              ))}
            </Select>
          </Field>
        )}
        {error && <Band tone="danger">{error}</Band>}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------- Quick Create & Login New Muse Account + Auto-Bind to Employee

export function QuickLoginBindAccountDialog({
  open,
  employee,
  onStarted,
  onClose,
}: {
  open: boolean;
  employee: EmployeeView | null;
  onStarted?: (info: { accountId: string; alias: string; employeeId: string; employeeName: string }) => void;
  onClose: () => void;
}) {
  const accounts = useUi((s) => s.snap?.accounts ?? []);
  const proxies = useUi((s) => s.snap?.proxies ?? []);
  const sysNet = useUi((s) => !!s.snap?.settings?.allowSystemNetwork);
  const healthyProxies = useMemo(() => proxies.filter((p) => p.health === "healthy"), [proxies]);
  const unhealthyProxies = useMemo(() => proxies.filter((p) => p.health !== "healthy"), [proxies]);
  const [alias, setAlias] = useState("");
  const [proxyId, setProxyId] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !employee) return;
    const taken = new Set(accounts.map((a) => a.alias.trim().toLowerCase()));
    let candidate = employee.name.trim() || "Muse";
    let n = 2;
    while (taken.has(candidate.toLowerCase())) {
      candidate = `${employee.name.trim() || "Muse"} #${n++}`;
    }
    setAlias(candidate);
    setEmail("");
    setProxyId(sysNet ? "" : (healthyProxies[0]?.id ?? ""));
    setBusy(false);
    setError(null);
    void call<{ proxyId: string | null }>("account.suggestProxy", {}, { quiet: true })
      .then((res) => {
        if (res?.proxyId && healthyProxies.some((p) => p.id === res.proxyId)) {
          setProxyId(res.proxyId);
        }
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, employee?.id]);

  const canUseRoute = Boolean(proxyId) || sysNet;

  const submit = async () => {
    if (!employee || !alias.trim() || !canUseRoute || busy) return;
    setBusy(true);
    setError(null);
    try {
      const created = await call<Account>(
        "account.add",
        {
          alias: alias.trim(),
          avatar: employee.avatar,
          proxyId: proxyId || null,
        },
        { quiet: true },
      );
      const cleanEmail = email.trim();
      if (cleanEmail) {
        await call("account.setLoginHint", { id: created.id, email: cleanEmail }, { quiet: true }).catch(() => undefined);
      }
      const info = {
        accountId: created.id,
        alias: created.alias,
        employeeId: employee.id,
        employeeName: employee.name,
      };
      // Register in global store BEFORE opening login so navigating to takeover/accounts never loses it.
      queueAccountAutoBind(info);
      await call("account.openLogin", { id: created.id, site: "muse" }, { quiet: true });
      pushToast(
        {
          tone: "info",
          title: t("Đã mở cửa sổ đăng nhập Muse “{alias}” — đăng nhập xong sẽ tự gắn cho {name}", {
            alias: info.alias,
            name: info.employeeName,
          }),
        },
        4500,
      );
      onStarted?.(info);
      onClose();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open && !!employee}
      onClose={busy ? () => undefined : onClose}
      dismissable={!busy}
      title={t("Đăng nhập tài khoản Muse mới cho {name}", { name: employee?.name ?? "" })}
      width={480}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            {t("Huỷ")}
          </Button>
          <Button variant="primary" icon={<KeyRound className="size-4" />} loading={busy} disabled={!alias.trim() || !canUseRoute} onClick={() => void submit()}>
            {t("Mở cửa sổ đăng nhập & tự gắn")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="text-xs leading-relaxed text-ink-2">
          {t("New-muse sẽ tạo tài khoản cô lập mới và mở cửa sổ đăng nhập Muse ngay. Sau khi bạn đăng nhập xong, tài khoản sẽ tự động gắn vào nhân viên này.")}
        </p>
        <Field label={t("Tên gợi nhớ cho tài khoản Muse")} htmlFor="ql-acc-alias">
          <TextInput id="ql-acc-alias" value={alias} onChange={(e) => setAlias(e.target.value)} autoFocus />
        </Field>
        <Field label={t("Proxy cho tài khoản này (tuỳ chọn)")} htmlFor="ql-acc-proxy">
          {!sysNet && healthyProxies.length === 0 ? (
            <div className="flex items-center justify-between gap-2 rounded-lg bg-attention-soft px-3 py-2 text-xs text-ink">
              <span>{t("Chưa có proxy khoẻ và chưa bật Mạng hệ thống / VPN.")}</span>
              <Button
                size="sm"
                onClick={() => {
                  onClose();
                  navigate("/settings/proxy");
                }}
              >
                {t("Nhập proxy")}
              </Button>
            </div>
          ) : (
            <Select id="ql-acc-proxy" value={proxyId} onChange={(e) => setProxyId(e.target.value)}>
              {sysNet && <option value="">{t("Mạng hệ thống / VPN trên máy (mặc định)")}</option>}
              {healthyProxies.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label ? `${p.label} · ` : ""}
                  {p.scheme}://{p.host}:{p.port}
                  {p.country ? ` (${p.country})` : ""}
                </option>
              ))}
              {unhealthyProxies.map((p) => (
                <option key={p.id} value={p.id} disabled>
                  {p.label ? `${p.label} · ` : ""}
                  {p.scheme}://{p.host}:{p.port} ({t("Chưa kiểm / Lỗi")})
                </option>
              ))}
            </Select>
          )}
        </Field>
        <Field
          label={t("Email đăng nhập gợi nhớ (tuỳ chọn)")}
          htmlFor="ql-acc-email"
          hint={t("Chỉ hỗ trợ điền sẵn email vào cửa sổ đăng nhập — tuyệt đối không lưu mật khẩu.")}
        >
          <TextInput id="ql-acc-email" type="email" value={email} placeholder="name@yourdomain.com" onChange={(e) => setEmail(e.target.value)} />
        </Field>
        {error && <Band tone="danger">{error}</Band>}
      </div>
    </Dialog>
  );
}

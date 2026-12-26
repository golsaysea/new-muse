import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  buildMountedBrowserContextPrompt,
  DEFAULT_WORKFLOW_GRAPH_ID,
  edgeMatchesCondition,
  getMountedBrowserTools,
  renderEdgePrompt,
  safeExternalHttpUrl,
  WORKFLOW_DEDUP_WINDOW_MS,
  WORKFLOW_MAX_RUN_STEPS,
  type BrowserBridgeExecuteResult,
  type BrowserSessionSnapshot,
  type OpenToolBrowserResult,
  type WorkflowApproval,
  type WorkflowAuditEntry,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowRunFile,
  type WorkflowRunStep,
} from "../../shared/workflow";
import { CommandError } from "../commandError";
import type { GroupService } from "../employee/groups";
import type { EmployeeStore } from "../employee/store";
import type { TaskService } from "../employee/tasks";
import type { Vault } from "../vault";
import type { WorkflowService } from "./service";
import type { WorkflowStore } from "./store";
import { classifyFileKind, runToolNode } from "./toolRunner";

export interface WorkflowEngineHost {
  now(): number;
  emit(type: string, payload: unknown): void;
  notify?(n: { kind: "info"; title: string; body: string; route: string }): void;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
  fetchImpl?: typeof fetch;
  outputRoot(): string;
  makePreviewUrl(filePath: string): string;
  openBrowser?: (opts: {
    slotId: string;
    title: string;
    url: string;
    mode: "builtin_session" | "local_browser_cdp";
    browserId?: string;
    browserExePath?: string;
    cdpPort?: number;
    promptToCopy?: string;
  }) => Promise<OpenToolBrowserResult>;
  inspectToolSession?: (node: WorkflowNode) => Promise<BrowserSessionSnapshot | null>;
  executeToolBridge?: (
    node: WorkflowNode,
    opts: { action: "open" | "fill_prompt" | "inspect"; url?: string; text?: string },
  ) => Promise<BrowserBridgeExecuteResult>;
}

const TOOL_SECRET_PREFIX = "wf_tool_secret_";

export function toolSecretKey(nodeId: string): string {
  return `${TOOL_SECRET_PREFIX}${nodeId}`;
}

export class WorkflowEngine {
  /** 5-minute duplicate dispatch guard (hash of runId + nodeId + payload -> timestamp). */
  private readonly recentDispatches = new Map<string, number>();
  /** Per-edge last fire timestamp for cooldown guard. */
  private readonly edgeLastFired = new Map<string, number>();
  private unsubTask: (() => void) | null = null;
  private unsubGroup: (() => void) | null = null;

  constructor(
    private readonly store: WorkflowStore,
    private readonly workflow: WorkflowService,
    private readonly empStore: EmployeeStore,
    private readonly tasks: TaskService,
    private readonly groups: GroupService,
    private readonly vault: Vault | null,
    private readonly host: WorkflowEngineHost,
  ) {
    this.unsubTask = tasks.onTaskChanged((task) => this.onTaskChanged(task.code, task.state, task.error));
    this.unsubGroup = groups.onSessionChanged((session) => this.onGroupSessionChanged(session.id, session.state, session.error));
  }

  stop(): void {
    this.unsubTask?.();
    this.unsubGroup?.();
    this.unsubTask = null;
    this.unsubGroup = null;
  }

  private now(): number {
    return this.host.now();
  }

  private fetchFn(): typeof fetch {
    return this.host.fetchImpl ?? globalThis.fetch;
  }

  private emitRun(runId: string): void {
    const detail = this.store.getRunDetail(runId);
    if (detail) this.host.emit("workflow.run", detail);
  }

  private audit(kind: WorkflowAuditEntry["kind"], summary: string, runId?: string | null, nodeId?: string | null): void {
    const entry = this.store.appendAudit({ at: this.now(), kind, summary, runId: runId ?? null, nodeId: nodeId ?? null });
    this.host.emit("workflow.audit", entry);
  }

  listRuns(graphId = DEFAULT_WORKFLOW_GRAPH_ID): WorkflowRun[] {
    return this.store.listRuns(graphId);
  }

  listPendingApprovals(graphId = DEFAULT_WORKFLOW_GRAPH_ID): WorkflowApproval[] {
    return this.store.listPendingApprovals(graphId);
  }

  listAudit(limit = 100): WorkflowAuditEntry[] {
    return this.store.listAudit(limit);
  }

  getRunDetail(runId: string): WorkflowRunDetail {
    const d = this.store.getRunDetail(runId);
    if (!d) throw new CommandError("Không tìm thấy lượt chạy sơ đồ này", "not_found");
    return d;
  }

  private readToolSecret(nodeId: string): string | null {
    if (!this.vault) return null;
    try {
      return this.vault.get(toolSecretKey(nodeId));
    } catch {
      return null;
    }
  }

  private runOutputDir(runId: string): string {
    const dir = path.join(this.host.outputRoot(), "workflow-runs", runId);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  private async enrichPromptWithMountedBrowsers(graph: WorkflowGraph, node: WorkflowNode, inputText: string): Promise<string> {
    const mounted = getMountedBrowserTools(graph, {
      nodeId: node.id,
      employeeId: node.kind === "employee" ? node.refId : null,
      groupIds: node.kind === "group" && node.refId ? [node.refId] : undefined,
    });
    if (mounted.length === 0) return inputText;
    const snapshots = new Map<string, BrowserSessionSnapshot>();
    if (this.host.inspectToolSession) {
      await Promise.all(
        mounted.map(async (toolNode) => {
          const snap = await this.host.inspectToolSession!(toolNode).catch(() => null);
          if (snap) snapshots.set(toolNode.id, snap);
        }),
      );
    }
    const ctx = buildMountedBrowserContextPrompt(mounted, snapshots);
    return ctx ? `${ctx}\n\n${inputText}` : inputText;
  }

  /** Starts a new workflow run from an entry node (defaults to the first Input node on the graph). */
  async startRun(input: {
    graphId?: string;
    entryNodeId?: string | null;
    inputText: string;
    title?: string;
    files?: WorkflowRunFile[];
  }): Promise<WorkflowRunDetail> {
    const graph = this.workflow.getGraph(input.graphId ?? DEFAULT_WORKFLOW_GRAPH_ID);
    const entry =
      (input.entryNodeId ? graph.nodes.find((n) => n.id === input.entryNodeId) : null) ??
      graph.nodes.find((n) => n.kind === "input") ??
      graph.nodes.find((n) => n.kind === "group" || n.kind === "employee");
    if (!entry) throw new CommandError("Sơ đồ chưa có nút nào để bắt đầu chạy", "validation");

    const rawText = input.inputText.trim() || entry.config.defaultBrief?.trim() || "";
    if (!rawText) throw new CommandError("Nhập nội dung yêu cầu để khởi chạy luồng", "validation");

    const title = (input.title || "").trim().slice(0, 120) || `${entry.title}: ${rawText.split("\n")[0]!.slice(0, 60)}`;
    const run = this.store.insertRun({
      graphId: graph.id,
      entryNodeId: entry.id,
      title,
      initialInput: rawText,
      now: this.now(),
    });
    this.audit("run_start", `${entry.title}: ${rawText.slice(0, 100)}`, run.id, entry.id);
    this.emitRun(run.id);
    await this.executeNode(run.id, graph, entry, null, rawText, input.files ?? []);
    return this.getRunDetail(run.id);
  }

  cancelRun(runId: string): WorkflowRunDetail {
    const run = this.store.getRun(runId);
    if (!run) throw new CommandError("Không tìm thấy lượt chạy sơ đồ này", "not_found");
    const t0 = this.now();
    for (const s of this.store.listStepsForRun(runId)) {
      if (s.state === "running" || s.state === "waiting_review" || s.state === "queued") {
        this.store.updateStep(s.id, { state: "cancelled", endedAt: t0 });
      }
    }
    for (const a of this.store.getRunDetail(runId)?.approvals ?? []) {
      if (a.state === "pending") this.store.decideApproval(a.id, "rejected", "Cancelled", t0);
    }
    this.store.updateRun(runId, { state: "cancelled", endedAt: t0 }, t0);
    this.emitRun(runId);
    return this.getRunDetail(runId);
  }

  /** Attaches a local media file (e.g. MP4 produced on Google Flow web) to a pending approval step. */
  attachFileToApproval(approvalId: string, filePath: string): WorkflowRunDetail {
    const ap = this.store.getApproval(approvalId);
    if (!ap) throw new CommandError("Không tìm thấy mục duyệt này", "not_found");
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      throw new CommandError("Không tìm thấy tệp trên máy", "not_found");
    }
    const dir = this.runOutputDir(ap.runId);
    const dest = path.join(dir, `${this.now()}_${path.basename(filePath).replace(/[^a-zA-Z0-9._-]+/g, "_")}`);
    fs.copyFileSync(filePath, dest);
    const nextFile: WorkflowRunFile = {
      path: dest,
      name: path.basename(dest),
      kind: classifyFileKind(dest),
      previewUrl: this.host.makePreviewUrl(dest),
    };
    const nextFiles = [...ap.files, nextFile];
    const step = this.store.getStep(ap.stepId);
    if (step) this.store.updateStep(step.id, { files: [...step.files, nextFile] });
    this.store.updateApprovalFiles(ap.id, nextFiles);
    this.emitRun(ap.runId);
    return this.getRunDetail(ap.runId);
  }

  /**
   * Approves a pending handoff OR chooses a specific branch at an Output Review Gate
   * (e.g., Approve -> Publishing Team, Rework Image -> Image Tool/Group, Rework Animation -> Video Tool/Group).
   */
  async approveAndContinue(input: {
    approvalId: string;
    edgeId?: string | null;
    editedText?: string;
    reviewerNote?: string;
  }): Promise<WorkflowRunDetail> {
    const ap = this.store.getApproval(input.approvalId);
    if (!ap) throw new CommandError("Không tìm thấy mục duyệt này", "not_found");
    if (ap.state !== "pending") throw new CommandError("Mục duyệt này đã được xử lý", "conflict");

    const run = this.store.getRun(ap.runId);
    if (!run) throw new CommandError("Không tìm thấy lượt chạy sơ đồ này", "not_found");
    const graph = this.workflow.getGraph(ap.graphId);
    const step = this.store.getStep(ap.stepId);
    const files = step && step.files.length >= ap.files.length ? step.files : ap.files;
    const baseText = (input.editedText !== undefined ? input.editedText : ap.payloadText).trim();
    const note = (input.reviewerNote ?? "").trim();

    const chosenEdgeId = input.edgeId ?? ap.edgeId;
    const edge = chosenEdgeId ? graph.edges.find((e) => e.id === chosenEdgeId) ?? null : null;

    const isRework = edge?.kind === "feedback";
    const t0 = this.now();
    this.store.decideApproval(ap.id, isRework ? "reworked" : "approved", note, t0);
    if (step && step.state === "waiting_review") {
      this.store.updateStep(step.id, { state: "done", outputText: baseText, endedAt: t0 });
    }

    // If this approval was a manual tool step with no edge selected yet, evaluate outgoing edges of that tool node now!
    if (!edge && ap.reason === "manual_tool") {
      const fromNode = graph.nodes.find((n) => n.id === ap.fromNodeId);
      this.audit("approval", `${ap.fromNodeTitle}: manual output confirmed`, run.id, ap.fromNodeId);
      if (fromNode && step) {
        await this.advanceFromStep(run.id, graph, fromNode, { ...step, outputText: baseText, files });
      }
      return this.getRunDetail(run.id);
    }

    if (!edge) {
      // Final approval at terminal Review Gate with no downstream edge selected -> complete the run!
      this.audit("approval", `${ap.fromNodeTitle}: approved final output`, run.id, ap.fromNodeId);
      this.refreshRunState(run.id);
      return this.getRunDetail(run.id);
    }

    const toNode = graph.nodes.find((n) => n.id === edge.toNodeId);
    if (!toNode) throw new CommandError("Không tìm thấy nút đích của dây nối", "not_found");

    // Increment edge loop counter
    const counts = { ...run.edgeCounts, [edge.id]: (run.edgeCounts[edge.id] ?? 0) + 1 };
    this.store.updateRun(run.id, { state: "running", edgeCounts: counts, lastError: null }, t0);
    this.edgeLastFired.set(`${run.id}:${edge.id}`, t0);

    const payload = renderEdgePrompt(edge.promptTemplate, baseText, note);
    this.audit(
      isRework ? "rework" : "approval",
      `${ap.fromNodeTitle} → ${toNode.title}${edge.label ? ` (${edge.label})` : ""}`,
      run.id,
      toNode.id,
    );
    this.emitRun(run.id);

    await this.executeNode(run.id, graph, toNode, edge, payload, files, true);
    return this.getRunDetail(run.id);
  }

  rejectApproval(approvalId: string, reviewerNote = ""): WorkflowRunDetail {
    const ap = this.store.getApproval(approvalId);
    if (!ap) throw new CommandError("Không tìm thấy mục duyệt này", "not_found");
    if (ap.state !== "pending") throw new CommandError("Mục duyệt này đã được xử lý", "conflict");
    const t0 = this.now();
    this.store.decideApproval(ap.id, "rejected", reviewerNote.trim(), t0);
    const step = this.store.getStep(ap.stepId);
    if (step && step.state === "waiting_review") {
      this.store.updateStep(step.id, { state: "cancelled", endedAt: t0 });
    }
    this.audit("approval", `${ap.fromNodeTitle}: rejected`, ap.runId, ap.fromNodeId);
    this.refreshRunState(ap.runId);
    return this.getRunDetail(ap.runId);
  }

  /** Approves all pending workflow approvals originating from a specific node (e.g. a Group node's pending handoffs). */
  async approveAllPendingForNode(graphId: string, nodeId: string, reviewerNote = ""): Promise<{ approved: number }> {
    const pending = this.store.listPendingApprovals(graphId).filter((a) => a.fromNodeId === nodeId);
    let approved = 0;
    for (const ap of pending) {
      try {
        await this.approveAndContinue({ approvalId: ap.id, edgeId: ap.edgeId, reviewerNote });
        approved++;
      } catch {
        /* skip already resolved */
      }
    }
    return { approved };
  }

  async retryStep(stepId: string): Promise<WorkflowRunDetail> {
    const step = this.store.getStep(stepId);
    if (!step) throw new CommandError("Không tìm thấy bước chạy này", "not_found");
    const graph = this.workflow.getGraph(step.graphId);
    const node = graph.nodes.find((n) => n.id === step.nodeId);
    if (!node) throw new CommandError("Không tìm thấy nút tương ứng trên sơ đồ", "not_found");
    const edge = step.edgeId ? graph.edges.find((e) => e.id === step.edgeId) ?? null : null;
    this.store.updateRun(step.runId, { state: "running", lastError: null, endedAt: null }, this.now());
    await this.executeNode(step.runId, graph, node, edge, step.inputText, step.files, true);
    return this.getRunDetail(step.runId);
  }

  private async executeNode(
    runId: string,
    graph: WorkflowGraph,
    node: WorkflowNode,
    viaEdge: WorkflowEdge | null,
    inputText: string,
    inputFiles: readonly WorkflowRunFile[],
    bypassDedup = false,
  ): Promise<void> {
    const run = this.store.getRun(runId);
    if (!run || run.state === "cancelled") return;
    const t0 = this.now();

    if (run.stepCount >= WORKFLOW_MAX_RUN_STEPS) {
      this.audit("guard_blocked", `${node.title}: reached max steps (${WORKFLOW_MAX_RUN_STEPS})`, runId, node.id);
      this.store.updateRun(runId, { state: "paused", lastError: "Đã đạt giới hạn bước tối đa của lượt chạy" }, t0);
      this.emitRun(runId);
      return;
    }

    // 5-minute same-node same-payload (text + media paths) dedup guard (skip for entry node or explicit human rework/retry)
    if (viaEdge && !bypassDedup) {
      const fileSig = inputFiles.map((f) => f.path).join("|");
      const fp = createHash("sha256").update(`${runId}|${node.id}|${inputText}|${fileSig}`).digest("hex");
      const prevAt = this.recentDispatches.get(fp);
      if (prevAt !== undefined && t0 - prevAt < WORKFLOW_DEDUP_WINDOW_MS) {
        this.audit("guard_blocked", `${node.title}: blocked duplicate dispatch within 5m`, runId, node.id);
        this.refreshRunState(runId);
        return;
      }
      this.recentDispatches.set(fp, t0);
    }

    const step = this.store.insertStep({
      runId,
      graphId: graph.id,
      nodeId: node.id,
      nodeKind: node.kind,
      nodeTitle: node.title,
      edgeId: viaEdge?.id ?? null,
      state: "running",
      inputText,
      files: [...inputFiles],
      now: t0,
    });
    this.store.updateRun(runId, { state: "running", stepCount: run.stepCount + 1, lastError: null }, t0);
    this.emitRun(runId);

    try {
      // 1. Input or Router node: immediate pass-through to outgoing edges
      if (node.kind === "input" || node.kind === "router") {
        const doneStep = this.store.updateStep(step.id, { state: "done", outputText: inputText, endedAt: this.now() })!;
        this.audit("step_done", node.title, runId, node.id);
        await this.advanceFromStep(runId, graph, node, doneStep);
        return;
      }

      // 2. Output node (Review Gate / Local Dir / Upstream / Webhook)
      if (node.kind === "output") {
        const target = node.config.targetType ?? "review_gate";
        if (target === "review_gate") {
          this.store.updateStep(step.id, { state: "waiting_review", outputText: inputText });
          this.store.insertApproval({
            runId,
            graphId: graph.id,
            stepId: step.id,
            fromNodeId: node.id,
            fromNodeTitle: node.title,
            edgeId: null,
            toNodeId: null,
            toNodeTitle: node.title,
            reason: "review_gate",
            payloadText: inputText,
            files: [...inputFiles],
            now: this.now(),
          });
          this.store.updateRun(runId, { state: "waiting_approval" }, this.now());
          this.host.notify?.({
            kind: "info",
            title: `Chờ duyệt thành phẩm: ${node.title}`,
            body: inputText.slice(0, 140),
            route: "/employees",
          });
          this.emitRun(runId);
          return;
        }

        if (target === "local_dir") {
          const outDir = (node.config.localPath || "").trim() || this.runOutputDir(runId);
          fs.mkdirSync(outDir, { recursive: true });
          const reportPath = path.join(outDir, `result_${this.now()}.md`);
          fs.writeFileSync(reportPath, `# ${node.title}\n\n${inputText}\n`, "utf8");
          const savedFiles: WorkflowRunFile[] = [
            { path: reportPath, name: path.basename(reportPath), kind: "file", previewUrl: null },
          ];
          for (const f of inputFiles) {
            if (!fs.existsSync(f.path)) continue;
            const dest = path.join(outDir, `${this.now()}_${path.basename(f.path)}`);
            if (path.resolve(f.path) !== path.resolve(dest)) fs.copyFileSync(f.path, dest);
            savedFiles.push({ ...f, path: dest, name: path.basename(dest) });
          }
          const doneStep = this.store.updateStep(step.id, {
            state: "done",
            outputText: `${inputText}\n\n[Saved to ${outDir}]`,
            files: savedFiles,
            endedAt: this.now(),
          })!;
          this.audit("step_done", `${node.title} -> ${outDir}`, runId, node.id);
          await this.advanceFromStep(runId, graph, node, doneStep);
          return;
        }

        if (target === "webhook") {
          const safeUrl = safeExternalHttpUrl(node.config.webhookUrl || "");
          if (!safeUrl) throw new CommandError("URL Webhook đầu ra không hợp lệ", "validation");
          const res = await this.fetchFn()(safeUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ runId, nodeId: node.id, title: node.title, text: inputText, files: inputFiles.map((f) => f.path) }),
          });
          if (!res.ok) throw new CommandError(`Webhook đầu ra trả lỗi HTTP ${res.status}`, "io");
          const doneStep = this.store.updateStep(step.id, { state: "done", outputText: inputText, endedAt: this.now() })!;
          this.audit("step_done", `${node.title} -> webhook`, runId, node.id);
          await this.advanceFromStep(runId, graph, node, doneStep);
          return;
        }

        // `upstream` or `portal`: complete step and forward any outgoing wires
        const doneStep = this.store.updateStep(step.id, { state: "done", outputText: inputText, endedAt: this.now() })!;
        this.audit("step_done", node.title, runId, node.id);
        await this.advanceFromStep(runId, graph, node, doneStep);
        return;
      }

      // 2b. Local Brainstorm Idea node -> formats idea title + notes and passes cleanly downstream
      if (node.kind === "idea") {
        const note = (node.config.note || "").trim();
        const combined = [node.title, note, inputText].filter((s) => s.trim().length > 0).join("\n\n");
        const doneStep = this.store.updateStep(step.id, { state: "done", outputText: combined, endedAt: this.now() })!;
        this.audit("step_done", node.title, runId, node.id);
        await this.advanceFromStep(runId, graph, node, doneStep);
        return;
      }

      // 3. Single AI Employee node -> real TaskService.assign (auto-attaches desensitized context of mounted browser components)
      if (node.kind === "employee") {
        if (!node.refId) throw new CommandError("Nút nhân viên AI chưa gắn với nhân viên thực tế", "validation");
        const promptWithBrowsers = await this.enrichPromptWithMountedBrowsers(graph, node, inputText);
        const task = this.tasks.assign({
          employee: node.refId,
          prompt: promptWithBrowsers,
          title: `${node.title} (${runId})`,
          idempotencyKey: `wf_${step.id}`,
        });
        this.store.updateStep(step.id, { externalRef: `task:${task.code}` });
        this.emitRun(runId);
        // If task already finished synchronously (in fast tests), finalize immediately
        const curTask = this.empStore.getTask(task.seq);
        if (curTask && (curTask.state === "done" || curTask.state === "failed" || curTask.state === "cancelled")) {
          this.onTaskChanged(curTask.code, curTask.state, curTask.error);
        }
        return;
      }

      // 4. AI Group / Department node -> real GroupService.createSession (Leader dispatches to members!)
      if (node.kind === "group") {
        if (!node.refId) throw new CommandError("Nút nhóm chưa gắn với nhóm thực tế", "validation");
        const goalWithBrowsers = await this.enrichPromptWithMountedBrowsers(graph, node, inputText);
        const detail = this.groups.createSession({
          title: `${node.title} (${runId})`,
          scope: "group",
          mode: "task",
          groupIds: [node.refId],
          primaryGroupId: node.refId,
          goal: goalWithBrowsers,
          startNow: true,
        });
        this.store.updateStep(step.id, { externalRef: `group:${detail.session.id}` });
        this.emitRun(runId);
        if (detail.session.state === "done" || detail.session.state === "failed") {
          this.onGroupSessionChanged(detail.session.id, detail.session.state, detail.session.error);
        }
        return;
      }

      // 5. External Tool / Model Provider / Browser Component node (ChatGPT / Arena AI / Google Flow / Hedra / FB / YT / Colab / FFmpeg)
      if (node.kind === "tool") {
        const result = await runToolNode(node, inputText, inputFiles, this.readToolSecret(node.id), this.runOutputDir(runId), {
          fetchImpl: this.fetchFn(),
          makePreviewUrl: (p) => this.host.makePreviewUrl(p),
          now: () => this.now(),
          openBrowser: this.host.openBrowser,
          executeBridge: this.host.executeToolBridge,
        });
        if (result.status === "failed") {
          throw new CommandError(result.error, "io");
        }
        if (result.status === "needs_manual") {
          this.store.updateStep(step.id, { state: "waiting_review", outputText: result.message, files: result.files });
          this.store.insertApproval({
            runId,
            graphId: graph.id,
            stepId: step.id,
            fromNodeId: node.id,
            fromNodeTitle: node.title,
            edgeId: null,
            toNodeId: null,
            toNodeTitle: node.title,
            reason: "manual_tool",
            payloadText: `${result.message}\n\n---\n${inputText}`,
            files: result.files,
            now: this.now(),
          });
          this.store.updateRun(runId, { state: "waiting_approval" }, this.now());
          this.emitRun(runId);
          return;
        }
        const doneStep = this.store.updateStep(step.id, {
          state: "done",
          outputText: result.outputText,
          files: result.files,
          endedAt: this.now(),
        })!;
        this.audit("step_done", `${node.title} (${node.config.provider ?? "tool"})`, runId, node.id);
        await this.advanceFromStep(runId, graph, node, doneStep);
        return;
      }

      // Asset nodes are not executable flow steps
      this.store.updateStep(step.id, { state: "done", outputText: inputText, endedAt: this.now() });
      this.refreshRunState(runId);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.store.updateStep(step.id, { state: "failed", error: msg, endedAt: this.now() });
      this.store.updateRun(runId, { state: "failed", lastError: `${node.title}: ${msg}` }, this.now());
      this.audit("step_failed", `${node.title}: ${msg}`, runId, node.id);
      this.emitRun(runId);
    }
  }

  private onTaskChanged(taskCode: string, state: string, error: string | null): void {
    if (state !== "done" && state !== "failed" && state !== "cancelled") return;
    const step = this.store.findRunningStepByExternalRef(`task:${taskCode}`);
    if (!step) return;
    if (state === "failed" || state === "cancelled") {
      const msg = error || "Việc của nhân viên không hoàn tất";
      this.store.updateStep(step.id, { state: state === "cancelled" ? "cancelled" : "failed", error: msg, endedAt: this.now() });
      this.store.updateRun(step.runId, { state: state === "cancelled" ? "cancelled" : "failed", lastError: msg }, this.now());
      this.audit("step_failed", `${step.nodeTitle}: ${msg}`, step.runId, step.nodeId);
      this.emitRun(step.runId);
      return;
    }
    const taskDetail = this.tasks.detail(taskCode);
    const lastTurn = [...taskDetail.turns].reverse().find((x) => x.answer?.text);
    const outText = lastTurn?.answer?.text?.trim() || "(Không có nội dung phản hồi)";
    const doneStep = this.store.updateStep(step.id, { state: "done", outputText: outText, endedAt: this.now() })!;
    this.audit("step_done", `${step.nodeTitle} (${taskCode})`, step.runId, step.nodeId);
    const graph = this.workflow.getGraph(step.graphId);
    const node = graph.nodes.find((n) => n.id === step.nodeId);
    if (node) void this.advanceFromStep(step.runId, graph, node, doneStep);
  }

  private onGroupSessionChanged(sessionId: string, state: string, error: string | null): void {
    if (state !== "done" && state !== "failed") return;
    const step = this.store.findRunningStepByExternalRef(`group:${sessionId}`);
    if (!step) return;
    if (state === "failed") {
      const msg = error || "Phiên thảo luận nhóm gặp lỗi";
      this.store.updateStep(step.id, { state: "failed", error: msg, endedAt: this.now() });
      this.store.updateRun(step.runId, { state: "failed", lastError: msg }, this.now());
      this.audit("step_failed", `${step.nodeTitle}: ${msg}`, step.runId, step.nodeId);
      this.emitRun(step.runId);
      return;
    }
    const detail = this.groups.sessionDetail(sessionId);
    const lastAi = [...detail.messages].reverse().find((m) => m.senderType === "leader" || m.senderType === "member");
    const outText = detail.session.summary?.trim() || lastAi?.content?.trim() || "(Nhóm đã hoàn tất)";
    const doneStep = this.store.updateStep(step.id, { state: "done", outputText: outText, endedAt: this.now() })!;
    this.audit("step_done", `${step.nodeTitle} (${sessionId})`, step.runId, step.nodeId);
    const graph = this.workflow.getGraph(step.graphId);
    const node = graph.nodes.find((n) => n.id === step.nodeId);
    if (node) void this.advanceFromStep(step.runId, graph, node, doneStep);
  }

  private async advanceFromStep(runId: string, graph: WorkflowGraph, fromNode: WorkflowNode, step: WorkflowRunStep): Promise<void> {
    const run = this.store.getRun(runId);
    if (!run || run.state === "cancelled") return;

    const outgoing = graph.edges.filter(
      (e) => e.fromNodeId === fromNode.id && e.enabled && e.kind !== "asset" && edgeMatchesCondition(e, step.outputText),
    );
    if (outgoing.length === 0) {
      this.refreshRunState(runId);
      return;
    }

    const t0 = this.now();
    for (const edge of outgoing) {
      const toNode = graph.nodes.find((n) => n.id === edge.toNodeId);
      if (!toNode) continue;

      const usedLoops = run.edgeCounts[edge.id] ?? 0;
      const loopExceeded = usedLoops >= edge.maxLoops;
      const lastFired = this.edgeLastFired.get(`${runId}:${edge.id}`) ?? 0;
      const cooling = edge.cooldownSec > 0 && lastFired > 0 && t0 - lastFired < edge.cooldownSec * 1000;

      // Decide whether to hold for approval or auto-fire
      if (graph.paused || loopExceeded || cooling || edge.triggerMode !== "auto") {
        if (edge.triggerMode === "manual" && !graph.paused) {
          // Still create a lightweight pending handoff so user can click "Send" from the Run panel
        }
        const reason: WorkflowApproval["reason"] = graph.paused
          ? "paused"
          : loopExceeded
            ? "loop_limit"
            : "approval";
        if (loopExceeded) {
          this.audit("guard_blocked", `${fromNode.title} → ${toNode.title}: maxLoops (${edge.maxLoops}) reached`, runId, toNode.id);
        }
        this.store.insertApproval({
          runId,
          graphId: graph.id,
          stepId: step.id,
          fromNodeId: fromNode.id,
          fromNodeTitle: fromNode.title,
          edgeId: edge.id,
          toNodeId: toNode.id,
          toNodeTitle: toNode.title,
          reason,
          payloadText: step.outputText,
          files: step.files,
          now: t0,
        });
        this.store.updateRun(runId, { state: "waiting_approval" }, t0);
        this.emitRun(runId);
        continue;
      }

      // Auto-flow edge!
      const freshRun = this.store.getRun(runId)!;
      const counts = { ...freshRun.edgeCounts, [edge.id]: (freshRun.edgeCounts[edge.id] ?? 0) + 1 };
      this.store.updateRun(runId, { edgeCounts: counts }, t0);
      this.edgeLastFired.set(`${runId}:${edge.id}`, t0);
      const payload = renderEdgePrompt(edge.promptTemplate, step.outputText);
      await this.executeNode(runId, graph, toNode, edge, payload, step.files);
    }

    this.refreshRunState(runId);
  }

  private refreshRunState(runId: string): void {
    const detail = this.store.getRunDetail(runId);
    if (!detail) return;
    if (detail.run.state === "cancelled") {
      this.emitRun(runId);
      return;
    }
    const hasRunning = detail.steps.some((s) => s.state === "running" || s.state === "queued");
    const hasPendingApproval = detail.approvals.some((a) => a.state === "pending");
    const hasFailed = detail.steps.some((s) => s.state === "failed");
    const t0 = this.now();
    if (hasRunning) {
      this.store.updateRun(runId, { state: "running", endedAt: null }, t0);
    } else if (hasPendingApproval) {
      this.store.updateRun(runId, { state: "waiting_approval", endedAt: null }, t0);
    } else if (hasFailed) {
      this.store.updateRun(runId, { state: "failed", endedAt: t0 }, t0);
    } else {
      this.store.updateRun(runId, { state: "done", endedAt: t0 }, t0);
    }
    this.emitRun(runId);
  }
}

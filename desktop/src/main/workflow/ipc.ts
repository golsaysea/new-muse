import {
  DEFAULT_WORKFLOW_GRAPH_ID,
  isBrowserComponentNode,
  resolveBrowserSlotId,
  type WorkflowEdgeKind,
  type WorkflowIdeaColor,
  type WorkflowIdeaStage,
  type WorkflowNodeKind,
  type WorkflowPortSide,
  type WorkflowPreset,
  type WorkflowTriggerMode,
  type WorkflowViewport,
} from "../../shared/workflow";
import { CommandError } from "../commandError";
import type { BrowserBridge } from "./browserBridge";
import type { WorkflowEngine } from "./engine";
import type { WorkflowService } from "./service";

export interface WorkflowShell {
  pickDirectory(): Promise<string | null>;
  openFileDialog(kind: "batch" | "image" | "proxy" | "chat" | "employee"): Promise<string | null>;
  pickExecutable?(): Promise<string | null>;
}

export class WorkflowIpc {
  constructor(
    private readonly workflow: WorkflowService | null | undefined,
    private readonly engine: WorkflowEngine | null | undefined,
    private readonly sh: WorkflowShell,
    private readonly browsers?: BrowserBridge | null,
  ) {}

  static handles(name: string): boolean {
    return name.startsWith("workflow.");
  }

  private mustWorkflow(): WorkflowService {
    if (!this.workflow) throw new CommandError("Sơ đồ luồng việc chưa sẵn sàng", "unavailable");
    return this.workflow;
  }

  private mustEngine(): WorkflowEngine {
    if (!this.engine) throw new CommandError("Bộ chạy tự động sơ đồ chưa sẵn sàng", "unavailable");
    return this.engine;
  }

  private mustBrowsers(): BrowserBridge {
    if (!this.browsers) throw new CommandError("Cầu nối trình duyệt chưa sẵn sàng", "unavailable");
    return this.browsers;
  }

  async run(name: string, a: Record<string, unknown> & { id?: string }): Promise<unknown> {
    const w = this.mustWorkflow();
    const graphId = typeof a.graphId === "string" && a.graphId ? a.graphId : DEFAULT_WORKFLOW_GRAPH_ID;
    switch (name) {
      case "workflow.get":
        return w.getGraph(graphId);
      case "workflow.listGraphs":
        return w.listGraphs();
      case "workflow.createGraph":
        return w.createGraph({ name: a.name, description: a.description });
      case "workflow.duplicateGraph":
        return w.duplicateGraph(String(a.graphId), a.name);
      case "workflow.deleteGraph":
        return w.deleteGraph(String(a.graphId));
      case "workflow.globalTemplates":
        return w.listGlobalTemplates();
      case "workflow.cleanupBroken":
        return w.cleanupBrokenNodes({
          graphId: typeof a.graphId === "string" ? a.graphId : undefined,
          removeBrokenAccountNodes: !!a.removeBrokenAccountNodes,
        });
      case "workflow.approveNodePending":
        return this.mustEngine().approveAllPendingForNode(
          graphId,
          String(a.nodeId),
          typeof a.reviewerNote === "string" ? a.reviewerNote : "",
        );
      case "workflow.updateGraph":
        return w.updateGraph(graphId, {
          name: a.name,
          description: a.description,
          paused: typeof a.paused === "boolean" ? a.paused : undefined,
          viewport: a.viewport && typeof a.viewport === "object" ? (a.viewport as Partial<WorkflowViewport>) : undefined,
        });
      case "workflow.createNode":
        return w.createNode({
          graphId,
          kind: a.kind as WorkflowNodeKind,
          title: a.title,
          refId: a.refId === null || typeof a.refId === "string" ? (a.refId as string | null) : undefined,
          parentNodeId: a.parentNodeId === null || typeof a.parentNodeId === "string" ? (a.parentNodeId as string | null) : undefined,
          x: Number(a.x ?? 120),
          y: Number(a.y ?? 120),
          w: typeof a.w === "number" ? a.w : undefined,
          h: typeof a.h === "number" ? a.h : undefined,
          config: a.config,
        });
      case "workflow.updateNode":
        return w.updateNode(String(a.id), {
          title: a.title,
          refId: a.refId === null || typeof a.refId === "string" ? (a.refId as string | null) : undefined,
          parentNodeId: a.parentNodeId === null || typeof a.parentNodeId === "string" ? (a.parentNodeId as string | null) : undefined,
          x: typeof a.x === "number" ? a.x : undefined,
          y: typeof a.y === "number" ? a.y : undefined,
          w: typeof a.w === "number" ? a.w : undefined,
          h: typeof a.h === "number" ? a.h : undefined,
          config: a.config,
        });
      case "workflow.setNodeSecret":
        return w.setNodeSecret(
          String(a.id),
          a.secret === null || typeof a.secret === "string" ? (a.secret as string | null) : null,
        );
      case "workflow.syncAsset":
        return w.syncAssetNode(String(a.nodeId));
      case "workflow.moveNodes":
        return w.moveNodes(
          graphId,
          Array.isArray(a.moves)
            ? (a.moves as { id: string; x: number; y: number; w?: number; h?: number; parentNodeId?: string | null }[])
            : [],
        );
      case "workflow.deleteNodes":
        return w.deleteNodes(graphId, Array.isArray(a.ids) ? (a.ids as string[]) : []);
      case "workflow.groupNodes":
        return w.groupNodes({
          graphId,
          nodeIds: Array.isArray(a.nodeIds) ? (a.nodeIds as string[]) : [],
          name: String(a.name ?? ""),
          description: typeof a.description === "string" ? a.description : undefined,
          leaderEmployeeId:
            a.leaderEmployeeId === null || typeof a.leaderEmployeeId === "string"
              ? (a.leaderEmployeeId as string | null)
              : undefined,
        });
      case "workflow.createEdge":
        return w.createEdge({
          graphId,
          fromNodeId: String(a.fromNodeId),
          fromPort: a.fromPort as WorkflowPortSide | undefined,
          toNodeId: String(a.toNodeId),
          toPort: a.toPort as WorkflowPortSide | undefined,
          kind: a.kind as WorkflowEdgeKind | undefined,
          label: a.label,
          triggerMode: a.triggerMode as WorkflowTriggerMode | undefined,
          conditionKeyword: a.conditionKeyword,
          promptTemplate: a.promptTemplate,
          maxLoops: typeof a.maxLoops === "number" ? a.maxLoops : undefined,
          cooldownSec: typeof a.cooldownSec === "number" ? a.cooldownSec : undefined,
          enabled: typeof a.enabled === "boolean" ? a.enabled : undefined,
        });
      case "workflow.updateEdge":
        return w.updateEdge(String(a.id), {
          kind: a.kind as WorkflowEdgeKind | undefined,
          label: a.label,
          triggerMode: a.triggerMode as WorkflowTriggerMode | undefined,
          conditionKeyword: a.conditionKeyword,
          promptTemplate: a.promptTemplate,
          maxLoops: typeof a.maxLoops === "number" ? a.maxLoops : undefined,
          cooldownSec: typeof a.cooldownSec === "number" ? a.cooldownSec : undefined,
          enabled: typeof a.enabled === "boolean" ? a.enabled : undefined,
        });
      case "workflow.deleteEdge":
        return w.deleteEdge(String(a.id));
      case "workflow.spawnIdeaBranches":
        return w.spawnIdeaBranches({
          graphId,
          parentNodeId: a.parentNodeId === null || typeof a.parentNodeId === "string" ? (a.parentNodeId as string | null) : undefined,
          mode: a.mode === "sibling" ? "sibling" : "child",
          items: Array.isArray(a.items)
            ? (a.items as { title: string; note?: string; ideaColor?: WorkflowIdeaColor; ideaStage?: WorkflowIdeaStage }[])
            : [],
        });
      case "workflow.applyPreset":
        return w.applyPreset(graphId, a.preset as WorkflowPreset);
      case "workflow.pickDir":
        return { path: await this.sh.pickDirectory() };

      // Phase 3 — Live Runs, Approvals, Rework & Audit
      case "workflow.runList":
        return this.mustEngine().listRuns(graphId);
      case "workflow.runDetail":
        return this.mustEngine().getRunDetail(String(a.runId));
      case "workflow.runStart":
        return this.mustEngine().startRun({
          graphId,
          entryNodeId: typeof a.entryNodeId === "string" ? a.entryNodeId : null,
          inputText: String(a.inputText ?? ""),
          title: typeof a.title === "string" ? a.title : undefined,
        });
      case "workflow.runCancel":
        return this.mustEngine().cancelRun(String(a.runId));
      case "workflow.stepRetry":
        return this.mustEngine().retryStep(String(a.stepId));
      case "workflow.approvalList":
        return this.mustEngine().listPendingApprovals(graphId);
      case "workflow.approvalApprove":
        return this.mustEngine().approveAndContinue({
          approvalId: String(a.approvalId),
          edgeId: a.edgeId === null || typeof a.edgeId === "string" ? (a.edgeId as string | null) : undefined,
          editedText: typeof a.editedText === "string" ? a.editedText : undefined,
          reviewerNote: typeof a.reviewerNote === "string" ? a.reviewerNote : undefined,
        });
      case "workflow.approvalReject":
        return this.mustEngine().rejectApproval(String(a.approvalId), typeof a.reviewerNote === "string" ? a.reviewerNote : "");
      case "workflow.approvalAttachFile": {
        const picked = await this.sh.openFileDialog("chat");
        if (!picked) return null;
        return this.mustEngine().attachFileToApproval(String(a.approvalId), picked);
      }
      case "workflow.auditList":
        return this.mustEngine().listAudit(typeof a.limit === "number" ? a.limit : 100);
      case "workflow.browserDetect": {
        const extra = Array.isArray(a.extraPorts) ? (a.extraPorts as number[]) : [];
        return this.mustBrowsers().detectEnvironment(extra);
      }
      case "workflow.openToolBrowser": {
        const b = this.mustBrowsers();
        const graph = w.getGraph(graphId);
        const node = typeof a.nodeId === "string" ? graph.nodes.find((n) => n.id === a.nodeId) ?? null : null;
        const url = node
          ? b.resolveToolWebUrl(node, typeof a.url === "string" ? a.url : undefined)
          : typeof a.url === "string" && a.url.trim()
            ? a.url.trim()
            : "https://chatgpt.com";
        const mode =
          a.mode === "builtin_session" || a.mode === "local_browser_cdp"
            ? a.mode
            : node?.config.browserMode === "local_browser_cdp"
              ? "local_browser_cdp"
              : "builtin_session";
        return b.openToolBrowser({
          slotId: node ? resolveBrowserSlotId(node) : "manual_tool",
          title: node
            ? node.config.accountLabel
              ? `${node.title} (${node.config.accountLabel})`
              : node.title
            : "Trình duyệt công cụ AI",
          url,
          mode,
          browserId: typeof a.browserId === "string" ? a.browserId : node?.config.browserId,
          browserExePath: typeof a.browserExePath === "string" ? a.browserExePath : node?.config.browserExePath,
          cdpPort: typeof a.cdpPort === "number" ? a.cdpPort : node?.config.cdpPort,
          promptToCopy: typeof a.promptToCopy === "string" ? a.promptToCopy : undefined,
          proxyId: node?.config.proxyId ?? null,
        });
      }
      case "workflow.inspectToolBrowser": {
        const b = this.mustBrowsers();
        const graph = w.getGraph(graphId);
        const node = graph.nodes.find((n) => n.id === String(a.nodeId));
        if (!node || node.kind !== "tool") {
          throw new CommandError("Không tìm thấy thành phần trình duyệt này trên sơ đồ", "not_found");
        }
        return b.inspectToolSession(node);
      }
      case "workflow.inspectGraphBrowsers": {
        const b = this.mustBrowsers();
        const graph = w.getGraph(graphId);
        const browserNodes = graph.nodes.filter((n) => isBrowserComponentNode(n));
        return Promise.all(browserNodes.map((n) => b.inspectToolSession(n)));
      }
      case "workflow.executeToolBridge": {
        const b = this.mustBrowsers();
        const graph = w.getGraph(graphId);
        const node = graph.nodes.find((n) => n.id === String(a.nodeId));
        if (!node || node.kind !== "tool") {
          throw new CommandError("Không tìm thấy thành phần trình duyệt này trên sơ đồ", "not_found");
        }
        const action = a.action === "open" || a.action === "inspect" ? a.action : "fill_prompt";
        return b.executeToolBridgeAction(node, {
          action,
          url: typeof a.url === "string" ? a.url : undefined,
          text: typeof a.text === "string" ? a.text : undefined,
        });
      }
      case "workflow.listToolWatchFiles": {
        const b = this.mustBrowsers();
        const graph = w.getGraph(graphId);
        const node = graph.nodes.find((n) => n.id === String(a.nodeId));
        if (!node || node.kind !== "tool") {
          throw new CommandError("Không tìm thấy thành phần trình duyệt này trên sơ đồ", "not_found");
        }
        return b.listRecentWatchFiles(node, typeof a.limit === "number" ? a.limit : 8);
      }
      case "workflow.pickBrowserExe":
        return { path: this.sh.pickExecutable ? await this.sh.pickExecutable() : null };
    }
    throw new CommandError("Lệnh không hợp lệ", "unknown_command");
  }
}

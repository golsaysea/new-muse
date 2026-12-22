import {
  DEFAULT_WORKFLOW_GRAPH_ID,
  type WorkflowEdgeKind,
  type WorkflowNodeKind,
  type WorkflowPortSide,
  type WorkflowTriggerMode,
  type WorkflowViewport,
} from "../../shared/workflow";
import { CommandError } from "../commandError";
import type { WorkflowEngine } from "./engine";
import type { WorkflowService } from "./service";

export interface WorkflowShell {
  pickDirectory(): Promise<string | null>;
  openFileDialog(kind: "batch" | "image" | "proxy" | "chat" | "employee"): Promise<string | null>;
}

export class WorkflowIpc {
  constructor(
    private readonly workflow: WorkflowService | null | undefined,
    private readonly engine: WorkflowEngine | null | undefined,
    private readonly sh: WorkflowShell,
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

  async run(name: string, a: Record<string, unknown> & { id?: string }): Promise<unknown> {
    const w = this.mustWorkflow();
    const graphId = typeof a.graphId === "string" && a.graphId ? a.graphId : DEFAULT_WORKFLOW_GRAPH_ID;
    switch (name) {
      case "workflow.get":
        return w.getGraph(graphId);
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
      case "workflow.applyPreset":
        return w.applyPreset(graphId, a.preset as "sync_team" | "video_loop" | "studio_pipeline");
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
    }
    throw new CommandError("Lệnh không hợp lệ", "unknown_command");
  }
}

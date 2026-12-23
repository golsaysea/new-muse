import { randomUUID } from "node:crypto";
import {
  clampCooldownSec,
  clampMaxLoops,
  clampZoom,
  DEFAULT_NODE_SIZE,
  DEFAULT_WORKFLOW_GRAPH_ID,
  sanitizeNodeConfig,
  WORKFLOW_APPROVAL_ID_PREFIX,
  WORKFLOW_EDGE_ID_PREFIX,
  WORKFLOW_GRAPH_ID_PREFIX,
  WORKFLOW_NODE_ID_PREFIX,
  WORKFLOW_RUN_ID_PREFIX,
  WORKFLOW_STEP_ID_PREFIX,
  type WorkflowApproval,
  type WorkflowApprovalState,
  type WorkflowAuditEntry,
  type WorkflowEdge,
  type WorkflowEdgeKind,
  type WorkflowGraph,
  type WorkflowGraphSummary,
  type WorkflowNode,
  type WorkflowNodeConfig,
  type WorkflowNodeKind,
  type WorkflowPortSide,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowRunFile,
  type WorkflowRunState,
  type WorkflowRunStep,
  type WorkflowStepState,
  type WorkflowTriggerMode,
  type WorkflowViewport,
} from "../../shared/workflow";
import type { Repo } from "../repo";

type Row = Record<string, unknown>;
const S = (v: unknown): string => (v === null || v === undefined ? "" : String(v));
const SN = (v: unknown): string | null => (v === null || v === undefined || v === "" ? null : String(v));

function parseJson<T>(v: unknown, fallback: T): T {
  if (typeof v !== "string" || !v) return fallback;
  try {
    return JSON.parse(v) as T;
  } catch {
    return fallback;
  }
}

function parseViewport(raw: unknown): WorkflowViewport {
  const v = parseJson<Partial<WorkflowViewport>>(raw, {});
  return {
    x: typeof v.x === "number" && Number.isFinite(v.x) ? Math.round(v.x) : 0,
    y: typeof v.y === "number" && Number.isFinite(v.y) ? Math.round(v.y) : 0,
    zoom: clampZoom(typeof v.zoom === "number" ? v.zoom : 0.92),
  };
}

export class WorkflowStore {
  private txDepth = 0;
  constructor(private readonly repo: Repo) {}

  private get db() {
    return this.repo.db;
  }

  tx<T>(fn: () => T): T {
    if (this.txDepth > 0) return fn();
    this.txDepth++;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        /* ignore rollback failure */
      }
      throw e;
    } finally {
      this.txDepth--;
    }
  }

  private mapNode(r: Row): WorkflowNode {
    const kind = S(r.kind) as WorkflowNodeKind;
    const def = DEFAULT_NODE_SIZE[kind] ?? DEFAULT_NODE_SIZE.employee;
    return {
      id: S(r.id),
      graphId: S(r.graph_id),
      kind,
      title: S(r.title),
      refId: SN(r.ref_id),
      parentNodeId: SN(r.parent_node_id),
      x: Number(r.x ?? 0),
      y: Number(r.y ?? 0),
      w: Number(r.w || def.w),
      h: Number(r.h || def.h),
      config: sanitizeNodeConfig(kind, parseJson<WorkflowNodeConfig>(r.config_json, {})),
      createdAt: Number(r.created_at ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
      rev: Number(r.rev ?? 1),
    };
  }

  private mapEdge(r: Row): WorkflowEdge {
    return {
      id: S(r.id),
      graphId: S(r.graph_id),
      fromNodeId: S(r.from_node_id),
      fromPort: (S(r.from_port) || "out") as WorkflowPortSide,
      toNodeId: S(r.to_node_id),
      toPort: (S(r.to_port) || "in") as WorkflowPortSide,
      kind: (S(r.kind) || "flow") as WorkflowEdgeKind,
      label: S(r.label),
      triggerMode: (S(r.trigger_mode) || "approval") as WorkflowTriggerMode,
      conditionKeyword: S(r.condition_keyword),
      promptTemplate: S(r.prompt_template),
      maxLoops: clampMaxLoops(Number(r.max_loops ?? 3)),
      cooldownSec: clampCooldownSec(Number(r.cooldown_sec ?? 60)),
      enabled: Number(r.enabled ?? 1) === 1,
      createdAt: Number(r.created_at ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
      rev: Number(r.rev ?? 1),
    };
  }

  listGraphs(): WorkflowGraphSummary[] {
    const rows = this.db
      .prepare(
        `SELECT g.*,
                (SELECT COUNT(*) FROM workflow_nodes n WHERE n.graph_id = g.id) AS node_count,
                (SELECT COUNT(*) FROM workflow_edges e WHERE e.graph_id = g.id) AS edge_count
         FROM workflow_graphs g
         ORDER BY CASE WHEN g.id = ? THEN 0 ELSE 1 END, g.updated_at DESC`,
      )
      .all(DEFAULT_WORKFLOW_GRAPH_ID) as Row[];
    return rows.map((g) => ({
      id: S(g.id),
      name: S(g.name),
      description: S(g.description),
      paused: Number(g.paused) === 1,
      nodeCount: Number(g.node_count ?? 0),
      edgeCount: Number(g.edge_count ?? 0),
      createdAt: Number(g.created_at ?? 0),
      updatedAt: Number(g.updated_at ?? 0),
    }));
  }

  deleteGraph(id: string): boolean {
    return this.tx(() => {
      this.db.prepare("DELETE FROM workflow_edges WHERE graph_id=?").run(id);
      this.db.prepare("DELETE FROM workflow_nodes WHERE graph_id=?").run(id);
      const r = this.db.prepare("DELETE FROM workflow_graphs WHERE id=?").run(id);
      return Number(r.changes ?? 0) > 0;
    });
  }

  listAllNodesByKinds(kinds: readonly WorkflowNodeKind[]): (WorkflowNode & { graphName: string })[] {
    if (kinds.length === 0) return [];
    const ph = kinds.map(() => "?").join(",");
    const rows = this.db
      .prepare(
        `SELECT n.*, g.name AS graph_name
         FROM workflow_nodes n
         JOIN workflow_graphs g ON g.id = n.graph_id
         WHERE n.kind IN (${ph})
         ORDER BY n.updated_at DESC`,
      )
      .all(...kinds) as Row[];
    return rows.map((r) => ({ ...this.mapNode(r), graphName: S(r.graph_name) }));
  }

  getGraph(id: string): WorkflowGraph | null {
    const g = this.db.prepare("SELECT * FROM workflow_graphs WHERE id=?").get(id) as Row | undefined;
    if (!g) return null;
    const nodes = (this.db.prepare("SELECT * FROM workflow_nodes WHERE graph_id=? ORDER BY created_at ASC, id ASC").all(id) as Row[]).map((r) =>
      this.mapNode(r),
    );
    const edges = (this.db.prepare("SELECT * FROM workflow_edges WHERE graph_id=? ORDER BY created_at ASC, id ASC").all(id) as Row[]).map((r) =>
      this.mapEdge(r),
    );
    return {
      id: S(g.id),
      name: S(g.name),
      description: S(g.description),
      paused: Number(g.paused) === 1,
      viewport: parseViewport(g.viewport_json),
      nodes,
      edges,
      createdAt: Number(g.created_at ?? 0),
      updatedAt: Number(g.updated_at ?? 0),
      rev: Number(g.rev ?? 1),
    };
  }

  createGraph(input: { id?: string; name: string; description?: string; paused?: boolean; viewport?: WorkflowViewport; now: number }): WorkflowGraph {
    const id = input.id ?? `${WORKFLOW_GRAPH_ID_PREFIX}${randomUUID().slice(0, 8)}`;
    const rev = this.repo.nextRev();
    const vp = input.viewport ?? { x: 0, y: 0, zoom: 0.92 };
    this.db
      .prepare(
        `INSERT INTO workflow_graphs(id,name,description,paused,viewport_json,created_at,updated_at,rev)
         VALUES(?,?,?,?,?,?,?,?)`,
      )
      .run(id, input.name, input.description ?? "", input.paused ? 1 : 0, JSON.stringify(vp), input.now, input.now, rev);
    return this.getGraph(id)!;
  }

  touchGraph(graphId: string, now: number): number {
    const rev = this.repo.nextRev();
    this.db.prepare("UPDATE workflow_graphs SET updated_at=?, rev=? WHERE id=?").run(now, rev, graphId);
    return rev;
  }

  updateGraph(
    id: string,
    patch: Partial<{ name: string; description: string; paused: boolean; viewport: WorkflowViewport }>,
    now: number,
  ): WorkflowGraph | null {
    const cur = this.getGraph(id);
    if (!cur) return null;
    const rev = this.repo.nextRev();
    this.db
      .prepare("UPDATE workflow_graphs SET name=?, description=?, paused=?, viewport_json=?, updated_at=?, rev=? WHERE id=?")
      .run(
        patch.name ?? cur.name,
        patch.description ?? cur.description,
        (patch.paused ?? cur.paused) ? 1 : 0,
        JSON.stringify(patch.viewport ?? cur.viewport),
        now,
        rev,
        id,
      );
    return this.getGraph(id);
  }

  getNode(id: string): WorkflowNode | null {
    const r = this.db.prepare("SELECT * FROM workflow_nodes WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapNode(r) : null;
  }

  insertNode(input: {
    id?: string;
    graphId: string;
    kind: WorkflowNodeKind;
    title: string;
    refId?: string | null;
    parentNodeId?: string | null;
    x: number;
    y: number;
    w: number;
    h: number;
    config: WorkflowNodeConfig;
    now: number;
  }): WorkflowNode {
    const id = input.id ?? `${WORKFLOW_NODE_ID_PREFIX}${randomUUID().slice(0, 8)}`;
    const rev = this.repo.nextRev();
    this.db
      .prepare(
        `INSERT INTO workflow_nodes(id,graph_id,kind,title,ref_id,parent_node_id,x,y,w,h,config_json,created_at,updated_at,rev)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.graphId,
        input.kind,
        input.title,
        input.refId ?? null,
        input.parentNodeId ?? null,
        Math.round(input.x),
        Math.round(input.y),
        Math.round(input.w),
        Math.round(input.h),
        JSON.stringify(input.config ?? {}),
        input.now,
        input.now,
        rev,
      );
    this.touchGraph(input.graphId, input.now);
    return this.getNode(id)!;
  }

  updateNode(
    id: string,
    patch: Partial<{
      title: string;
      refId: string | null;
      parentNodeId: string | null;
      x: number;
      y: number;
      w: number;
      h: number;
      config: WorkflowNodeConfig;
    }>,
    now: number,
  ): WorkflowNode | null {
    const cur = this.getNode(id);
    if (!cur) return null;
    const rev = this.repo.nextRev();
    this.db
      .prepare(
        `UPDATE workflow_nodes
         SET title=?, ref_id=?, parent_node_id=?, x=?, y=?, w=?, h=?, config_json=?, updated_at=?, rev=?
         WHERE id=?`,
      )
      .run(
        patch.title ?? cur.title,
        patch.refId !== undefined ? patch.refId : cur.refId,
        patch.parentNodeId !== undefined ? patch.parentNodeId : cur.parentNodeId,
        Math.round(patch.x ?? cur.x),
        Math.round(patch.y ?? cur.y),
        Math.round(patch.w ?? cur.w),
        Math.round(patch.h ?? cur.h),
        JSON.stringify(patch.config ?? cur.config),
        now,
        rev,
        id,
      );
    this.touchGraph(cur.graphId, now);
    return this.getNode(id);
  }

  deleteNodes(graphId: string, ids: readonly string[], now: number): number {
    if (ids.length === 0) return 0;
    return this.tx(() => {
      let deleted = 0;
      const delNode = this.db.prepare("DELETE FROM workflow_nodes WHERE graph_id=? AND id=?");
      const delEdges = this.db.prepare("DELETE FROM workflow_edges WHERE graph_id=? AND (from_node_id=? OR to_node_id=?)");
      const clearParent = this.db.prepare("UPDATE workflow_nodes SET parent_node_id=NULL WHERE graph_id=? AND parent_node_id=?");
      for (const id of ids) {
        delEdges.run(graphId, id, id);
        clearParent.run(graphId, id);
        const r = delNode.run(graphId, id);
        deleted += Number(r.changes ?? 0);
      }
      if (deleted > 0) this.touchGraph(graphId, now);
      return deleted;
    });
  }

  getEdge(id: string): WorkflowEdge | null {
    const r = this.db.prepare("SELECT * FROM workflow_edges WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapEdge(r) : null;
  }

  insertEdge(input: {
    id?: string;
    graphId: string;
    fromNodeId: string;
    fromPort: WorkflowPortSide;
    toNodeId: string;
    toPort: WorkflowPortSide;
    kind: WorkflowEdgeKind;
    label: string;
    triggerMode: WorkflowTriggerMode;
    conditionKeyword: string;
    promptTemplate: string;
    maxLoops: number;
    cooldownSec: number;
    enabled: boolean;
    now: number;
  }): WorkflowEdge {
    const id = input.id ?? `${WORKFLOW_EDGE_ID_PREFIX}${randomUUID().slice(0, 8)}`;
    const rev = this.repo.nextRev();
    this.db
      .prepare(
        `INSERT INTO workflow_edges(
           id,graph_id,from_node_id,from_port,to_node_id,to_port,kind,label,
           trigger_mode,condition_keyword,prompt_template,max_loops,cooldown_sec,enabled,created_at,updated_at,rev
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.graphId,
        input.fromNodeId,
        input.fromPort,
        input.toNodeId,
        input.toPort,
        input.kind,
        input.label,
        input.triggerMode,
        input.conditionKeyword,
        input.promptTemplate,
        input.maxLoops,
        input.cooldownSec,
        input.enabled ? 1 : 0,
        input.now,
        input.now,
        rev,
      );
    this.touchGraph(input.graphId, input.now);
    return this.getEdge(id)!;
  }

  updateEdge(
    id: string,
    patch: Partial<{
      kind: WorkflowEdgeKind;
      label: string;
      triggerMode: WorkflowTriggerMode;
      conditionKeyword: string;
      promptTemplate: string;
      maxLoops: number;
      cooldownSec: number;
      enabled: boolean;
    }>,
    now: number,
  ): WorkflowEdge | null {
    const cur = this.getEdge(id);
    if (!cur) return null;
    const rev = this.repo.nextRev();
    this.db
      .prepare(
        `UPDATE workflow_edges
         SET kind=?, label=?, trigger_mode=?, condition_keyword=?, prompt_template=?, max_loops=?, cooldown_sec=?, enabled=?, updated_at=?, rev=?
         WHERE id=?`,
      )
      .run(
        patch.kind ?? cur.kind,
        patch.label ?? cur.label,
        patch.triggerMode ?? cur.triggerMode,
        patch.conditionKeyword ?? cur.conditionKeyword,
        patch.promptTemplate ?? cur.promptTemplate,
        patch.maxLoops ?? cur.maxLoops,
        patch.cooldownSec ?? cur.cooldownSec,
        (patch.enabled ?? cur.enabled) ? 1 : 0,
        now,
        rev,
        id,
      );
    this.touchGraph(cur.graphId, now);
    return this.getEdge(id);
  }

  deleteEdge(id: string, now: number): WorkflowEdge | null {
    const cur = this.getEdge(id);
    if (!cur) return null;
    this.db.prepare("DELETE FROM workflow_edges WHERE id=?").run(id);
    this.touchGraph(cur.graphId, now);
    return cur;
  }

  clearRefId(kind: "employee" | "group", refId: string, now: number): string[] {
    const rows = this.db
      .prepare("SELECT DISTINCT graph_id FROM workflow_nodes WHERE kind=? AND ref_id=?")
      .all(kind, refId) as { graph_id: string }[];
    if (rows.length === 0) return [];
    const graphIds = rows.map((r) => r.graph_id);
    this.tx(() => {
      const nodeIds = (
        this.db.prepare("SELECT id, graph_id FROM workflow_nodes WHERE kind=? AND ref_id=?").all(kind, refId) as {
          id: string;
          graph_id: string;
        }[]
      );
      const delEdges = this.db.prepare("DELETE FROM workflow_edges WHERE graph_id=? AND (from_node_id=? OR to_node_id=?)");
      const delNode = this.db.prepare("DELETE FROM workflow_nodes WHERE id=?");
      for (const n of nodeIds) {
        delEdges.run(n.graph_id, n.id, n.id);
        delNode.run(n.id);
      }
      for (const gid of graphIds) this.touchGraph(gid, now);
    });
    return graphIds;
  }

  // ---------------------------------------------------------------- Runs, Steps, Approvals & Audit (Migration 13)

  private mapRun(r: Row): WorkflowRun {
    return {
      id: S(r.id),
      graphId: S(r.graph_id),
      entryNodeId: S(r.entry_node_id),
      title: S(r.title),
      initialInput: S(r.initial_input),
      state: S(r.state) as WorkflowRunState,
      stepCount: Number(r.step_count ?? 0),
      edgeCounts: parseJson<Record<string, number>>(r.edge_counts_json, {}),
      lastError: SN(r.last_error),
      createdAt: Number(r.created_at ?? 0),
      updatedAt: Number(r.updated_at ?? 0),
      endedAt: r.ended_at === null || r.ended_at === undefined ? null : Number(r.ended_at),
      rev: Number(r.rev ?? 1),
    };
  }

  private mapStep(r: Row): WorkflowRunStep {
    return {
      id: S(r.id),
      runId: S(r.run_id),
      graphId: S(r.graph_id),
      nodeId: S(r.node_id),
      nodeKind: S(r.node_kind) as WorkflowNodeKind,
      nodeTitle: S(r.node_title),
      edgeId: SN(r.edge_id),
      state: S(r.state) as WorkflowStepState,
      inputText: S(r.input_text),
      outputText: S(r.output_text),
      files: parseJson<WorkflowRunFile[]>(r.files_json, []),
      externalRef: SN(r.external_ref),
      error: SN(r.error),
      startedAt: Number(r.started_at ?? 0),
      endedAt: r.ended_at === null || r.ended_at === undefined ? null : Number(r.ended_at),
    };
  }

  private mapApproval(r: Row): WorkflowApproval {
    return {
      id: S(r.id),
      runId: S(r.run_id),
      graphId: S(r.graph_id),
      stepId: S(r.step_id),
      fromNodeId: S(r.from_node_id),
      fromNodeTitle: S(r.from_node_title),
      edgeId: SN(r.edge_id),
      toNodeId: SN(r.to_node_id),
      toNodeTitle: S(r.to_node_title),
      reason: S(r.reason) as WorkflowApproval["reason"],
      state: S(r.state) as WorkflowApprovalState,
      payloadText: S(r.payload_text),
      files: parseJson<WorkflowRunFile[]>(r.files_json, []),
      reviewerNote: S(r.reviewer_note),
      createdAt: Number(r.created_at ?? 0),
      decidedAt: r.decided_at === null || r.decided_at === undefined ? null : Number(r.decided_at),
    };
  }

  listRuns(graphId?: string, limit = 40): WorkflowRun[] {
    const rows = graphId
      ? (this.db.prepare("SELECT * FROM workflow_runs WHERE graph_id=? ORDER BY updated_at DESC, rowid DESC LIMIT ?").all(graphId, limit) as Row[])
      : (this.db.prepare("SELECT * FROM workflow_runs ORDER BY updated_at DESC, rowid DESC LIMIT ?").all(limit) as Row[]);
    return rows.map((r) => this.mapRun(r));
  }

  getRun(id: string): WorkflowRun | null {
    const r = this.db.prepare("SELECT * FROM workflow_runs WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapRun(r) : null;
  }

  getRunDetail(id: string): WorkflowRunDetail | null {
    const run = this.getRun(id);
    if (!run) return null;
    const steps = (this.db.prepare("SELECT * FROM workflow_run_steps WHERE run_id=? ORDER BY started_at ASC, rowid ASC").all(id) as Row[]).map((r) =>
      this.mapStep(r),
    );
    const approvals = (
      this.db.prepare("SELECT * FROM workflow_approvals WHERE run_id=? ORDER BY created_at DESC, rowid DESC").all(id) as Row[]
    ).map((r) => this.mapApproval(r));
    return { run, steps, approvals };
  }

  insertRun(input: { graphId: string; entryNodeId: string; title: string; initialInput: string; now: number }): WorkflowRun {
    const id = `${WORKFLOW_RUN_ID_PREFIX}${randomUUID().slice(0, 8)}`;
    const rev = this.repo.nextRev();
    this.db
      .prepare(
        `INSERT INTO workflow_runs(id,graph_id,entry_node_id,title,initial_input,state,step_count,edge_counts_json,last_error,created_at,updated_at,ended_at,rev)
         VALUES(?,?,?,?,?,'running',0,'{}',NULL,?,?,NULL,?)`,
      )
      .run(id, input.graphId, input.entryNodeId, input.title, input.initialInput, input.now, input.now, rev);
    return this.getRun(id)!;
  }

  updateRun(
    id: string,
    patch: Partial<{
      state: WorkflowRunState;
      stepCount: number;
      edgeCounts: Record<string, number>;
      lastError: string | null;
      endedAt: number | null;
    }>,
    now: number,
  ): WorkflowRun | null {
    const cur = this.getRun(id);
    if (!cur) return null;
    const rev = this.repo.nextRev();
    this.db
      .prepare(
        `UPDATE workflow_runs SET state=?, step_count=?, edge_counts_json=?, last_error=?, updated_at=?, ended_at=?, rev=? WHERE id=?`,
      )
      .run(
        patch.state ?? cur.state,
        patch.stepCount ?? cur.stepCount,
        JSON.stringify(patch.edgeCounts ?? cur.edgeCounts),
        patch.lastError !== undefined ? patch.lastError : cur.lastError,
        now,
        patch.endedAt !== undefined ? patch.endedAt : cur.endedAt,
        rev,
        id,
      );
    return this.getRun(id);
  }

  getStep(id: string): WorkflowRunStep | null {
    const r = this.db.prepare("SELECT * FROM workflow_run_steps WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapStep(r) : null;
  }

  findRunningStepByExternalRef(externalRef: string): WorkflowRunStep | null {
    const r = this.db
      .prepare("SELECT * FROM workflow_run_steps WHERE external_ref=? AND state='running' ORDER BY started_at DESC LIMIT 1")
      .get(externalRef) as Row | undefined;
    return r ? this.mapStep(r) : null;
  }

  listStepsForRun(runId: string): WorkflowRunStep[] {
    return (this.db.prepare("SELECT * FROM workflow_run_steps WHERE run_id=? ORDER BY started_at ASC, rowid ASC").all(runId) as Row[]).map((r) =>
      this.mapStep(r),
    );
  }

  insertStep(input: {
    runId: string;
    graphId: string;
    nodeId: string;
    nodeKind: WorkflowNodeKind;
    nodeTitle: string;
    edgeId: string | null;
    state: WorkflowStepState;
    inputText: string;
    files?: WorkflowRunFile[];
    externalRef?: string | null;
    now: number;
  }): WorkflowRunStep {
    const id = `${WORKFLOW_STEP_ID_PREFIX}${randomUUID().slice(0, 8)}`;
    this.db
      .prepare(
        `INSERT INTO workflow_run_steps(id,run_id,graph_id,node_id,node_kind,node_title,edge_id,state,input_text,output_text,files_json,external_ref,error,started_at,ended_at)
         VALUES(?,?,?,?,?,?,?,?,?,'',?,?,NULL,?,NULL)`,
      )
      .run(
        id,
        input.runId,
        input.graphId,
        input.nodeId,
        input.nodeKind,
        input.nodeTitle,
        input.edgeId,
        input.state,
        input.inputText,
        JSON.stringify(input.files ?? []),
        input.externalRef ?? null,
        input.now,
      );
    return this.getStep(id)!;
  }

  updateStep(
    id: string,
    patch: Partial<{
      state: WorkflowStepState;
      outputText: string;
      files: WorkflowRunFile[];
      externalRef: string | null;
      error: string | null;
      endedAt: number | null;
    }>,
  ): WorkflowRunStep | null {
    const cur = this.getStep(id);
    if (!cur) return null;
    this.db
      .prepare(
        `UPDATE workflow_run_steps SET state=?, output_text=?, files_json=?, external_ref=?, error=?, ended_at=? WHERE id=?`,
      )
      .run(
        patch.state ?? cur.state,
        patch.outputText ?? cur.outputText,
        JSON.stringify(patch.files ?? cur.files),
        patch.externalRef !== undefined ? patch.externalRef : cur.externalRef,
        patch.error !== undefined ? patch.error : cur.error,
        patch.endedAt !== undefined ? patch.endedAt : cur.endedAt,
        id,
      );
    return this.getStep(id);
  }

  getApproval(id: string): WorkflowApproval | null {
    const r = this.db.prepare("SELECT * FROM workflow_approvals WHERE id=?").get(id) as Row | undefined;
    return r ? this.mapApproval(r) : null;
  }

  listPendingApprovals(graphId?: string): WorkflowApproval[] {
    const rows = graphId
      ? (this.db.prepare("SELECT * FROM workflow_approvals WHERE graph_id=? AND state='pending' ORDER BY created_at DESC, rowid DESC").all(graphId) as Row[])
      : (this.db.prepare("SELECT * FROM workflow_approvals WHERE state='pending' ORDER BY created_at DESC, rowid DESC").all() as Row[]);
    return rows.map((r) => this.mapApproval(r));
  }

  insertApproval(input: {
    runId: string;
    graphId: string;
    stepId: string;
    fromNodeId: string;
    fromNodeTitle: string;
    edgeId: string | null;
    toNodeId: string | null;
    toNodeTitle: string;
    reason: WorkflowApproval["reason"];
    payloadText: string;
    files: WorkflowRunFile[];
    now: number;
  }): WorkflowApproval {
    const id = `${WORKFLOW_APPROVAL_ID_PREFIX}${randomUUID().slice(0, 8)}`;
    this.db
      .prepare(
        `INSERT INTO workflow_approvals(id,run_id,graph_id,step_id,from_node_id,from_node_title,edge_id,to_node_id,to_node_title,reason,state,payload_text,files_json,reviewer_note,created_at,decided_at)
         VALUES(?,?,?,?,?,?,?,?,?,?,'pending',?,?,'',?,NULL)`,
      )
      .run(
        id,
        input.runId,
        input.graphId,
        input.stepId,
        input.fromNodeId,
        input.fromNodeTitle,
        input.edgeId,
        input.toNodeId,
        input.toNodeTitle,
        input.reason,
        input.payloadText,
        JSON.stringify(input.files),
        input.now,
      );
    return this.getApproval(id)!;
  }

  decideApproval(id: string, state: WorkflowApprovalState, reviewerNote: string, now: number): WorkflowApproval | null {
    const cur = this.getApproval(id);
    if (!cur) return null;
    this.db
      .prepare("UPDATE workflow_approvals SET state=?, reviewer_note=?, decided_at=? WHERE id=?")
      .run(state, reviewerNote, now, id);
    return this.getApproval(id);
  }

  updateApprovalFiles(id: string, files: WorkflowRunFile[]): WorkflowApproval | null {
    const cur = this.getApproval(id);
    if (!cur) return null;
    this.db.prepare("UPDATE workflow_approvals SET files_json=? WHERE id=?").run(JSON.stringify(files), id);
    return this.getApproval(id);
  }

  appendAudit(entry: Omit<WorkflowAuditEntry, "id">): WorkflowAuditEntry {
    const id = `wau_${randomUUID().slice(0, 8)}`;
    this.db
      .prepare("INSERT INTO workflow_audit(id,at,kind,summary,run_id,node_id) VALUES(?,?,?,?,?,?)")
      .run(id, entry.at, entry.kind, entry.summary.slice(0, 400), entry.runId ?? null, entry.nodeId ?? null);
    // Keep the newest 200 entries so audit stays lightweight.
    this.db
      .prepare("DELETE FROM workflow_audit WHERE id NOT IN (SELECT id FROM workflow_audit ORDER BY at DESC, rowid DESC LIMIT 200)")
      .run();
    return { id, ...entry };
  }

  listAudit(limit = 100): WorkflowAuditEntry[] {
    return (this.db.prepare("SELECT * FROM workflow_audit ORDER BY at DESC, rowid DESC LIMIT ?").all(limit) as Row[]).map((r) => ({
      id: S(r.id),
      at: Number(r.at ?? 0),
      kind: S(r.kind) as WorkflowAuditEntry["kind"],
      summary: S(r.summary),
      runId: SN(r.run_id),
      nodeId: SN(r.node_id),
    }));
  }
}

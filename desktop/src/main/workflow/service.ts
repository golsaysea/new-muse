import fs from "node:fs";
import path from "node:path";
import { getLocale } from "../../shared/i18n";
import { checkProfileOp, MEMORY_DIR, SKILLS_DIR } from "../../shared/employee/scope";
import {
  boundingBoxOfNodes,
  canConnectPorts,
  clampCooldownSec,
  clampMaxLoops,
  clampZoom,
  cleanSingleLine,
  DEFAULT_NODE_SIZE,
  DEFAULT_TOOL_BASE_URL,
  DEFAULT_TOOL_MODEL,
  DEFAULT_WORKFLOW_GRAPH_ID,
  edgeCreatesCycle,
  parseSpokenTextToOutline,
  sanitizeEdgeLabel,
  sanitizeKeyword,
  sanitizeNodeConfig,
  sanitizeNodeTitle,
  sanitizePromptTemplate,
  snapCoord,
  VALID_NODE_KINDS,
  VALID_TRIGGER_MODES,
  WORKFLOW_DEFAULT_COOLDOWN_SEC,
  WORKFLOW_DEFAULT_MAX_LOOPS,
  WORKFLOW_DESC_MAX,
  WORKFLOW_TITLE_MAX,
  type WorkflowAssetSyncResult,
  type WorkflowCleanupResult,
  type WorkflowEdge,
  type WorkflowEdgeKind,
  type WorkflowGraph,
  type WorkflowGraphSummary,
  type WorkflowIdeaColor,
  type LayoutNodePlan,
  type WorkflowIdeaStage,
  type WorkflowNode,
  type WorkflowNodeConfig,
  type WorkflowNodeKind,
  type WorkflowPortSide,
  type WorkflowPreset,
  type WorkflowTemplateItem,
  type WorkflowTriggerMode,
  type WorkflowViewport,
} from "../../shared/workflow";
import { CommandError } from "../commandError";
import type { GroupService } from "../employee/groups";
import type { EmployeeService } from "../employee/service";
import type { EmployeeStore } from "../employee/store";
import type { Vault } from "../vault";
import { toolSecretKey } from "./engine";
import type { WorkflowStore } from "./store";

export interface WorkflowHost {
  now(): number;
  emit(type: string, payload: unknown): void;
  log?(level: "info" | "warn" | "error", scope: string, msg: string, data?: Record<string, unknown>): void;
}

const DEFAULT_TITLE_BY_KIND: Record<WorkflowNodeKind, string> = {
  employee: "Nhân viên AI",
  group: "Nhóm AI",
  input: "Cổng đầu vào",
  output: "Cổng đầu ra",
  asset: "Tài sản đội nhóm",
  router: "Điều hướng điều kiện",
  tool: "Phụ kiện mô hình / Công cụ",
  idea: "Ý tưởng mới",
  table: "Bảng dữ liệu",
  board: "Bảng ảnh cảm hứng",
  doc: "Google 文档",
};

const TONES = ["crimson", "pine", "amber", "sky", "violet", "teal"] as const;

export class WorkflowService {
  constructor(
    private readonly store: WorkflowStore,
    private readonly empStore: EmployeeStore,
    private readonly employees: EmployeeService,
    private readonly groups: GroupService,
    private readonly host: WorkflowHost,
    private readonly vault: Vault | null = null,
  ) {
    employees.onRemoved((empId) => this.onEmployeeRemoved(empId));
  }

  private now(): number {
    return this.host.now();
  }

  private hasSecretFor(nodeId: string): boolean {
    if (!this.vault) return false;
    try {
      return Boolean(this.vault.get(toolSecretKey(nodeId)));
    } catch {
      return false;
    }
  }

  private decorateGraph(graph: WorkflowGraph): WorkflowGraph {
    return {
      ...graph,
      nodes: graph.nodes.map((n) => (n.kind === "tool" ? { ...n, config: { ...n.config, hasSecret: this.hasSecretFor(n.id) } } : n)),
    };
  }

  private emitGraph(graph: WorkflowGraph): void {
    this.host.emit("workflow.graph", this.decorateGraph(graph));
  }

  private onEmployeeRemoved(empId: string): void {
    const affected = this.store.clearRefId("employee", empId, this.now());
    for (const gid of affected) {
      const g = this.store.getGraph(gid);
      if (g) this.emitGraph(g);
    }
  }

  /** Returns the active workflow graph, seeding the default graph from existing groups & employees on first open. */
  getGraph(graphId = DEFAULT_WORKFLOW_GRAPH_ID): WorkflowGraph {
    const existing = this.store.getGraph(graphId);
    if (existing) return this.decorateGraph(existing);
    if (graphId !== DEFAULT_WORKFLOW_GRAPH_ID) {
      throw new CommandError("Không tìm thấy sơ đồ luồng việc này", "not_found");
    }
    return this.decorateGraph(this.seedDefaultGraph());
  }

  /** Lists all mind-map projects (ensuring at least the default workspace exists). */
  listGraphs(): WorkflowGraphSummary[] {
    if (!this.store.getGraph(DEFAULT_WORKFLOW_GRAPH_ID)) {
      this.seedDefaultGraph();
    }
    return this.store.listGraphs();
  }

  /** Creates a brand-new project canvas with a starter Request Intake Port. */
  createGraph(input: { name: unknown; description?: unknown }): WorkflowGraph {
    const name = cleanSingleLine(input.name, WORKFLOW_TITLE_MAX);
    if (!name) throw new CommandError("Nhập tên dự án", "validation");
    const desc = typeof input.description === "string" ? cleanSingleLine(input.description, WORKFLOW_DESC_MAX) : "";
    const now = this.now();
    const graph = this.store.tx(() => {
      const created = this.store.createGraph({ name, description: desc, now });
      this.store.insertNode({
        graphId: created.id,
        kind: "input",
        title: getLocale() === "zh" ? "需求接收口" : "Request Intake",
        x: 64,
        y: 160,
        w: DEFAULT_NODE_SIZE.input.w,
        h: DEFAULT_NODE_SIZE.input.h,
        config: { sourceType: "manual" },
        now,
      });
      return this.store.getGraph(created.id)!;
    });
    this.emitGraph(graph);
    return this.decorateGraph(graph);
  }

  /** Duplicates an existing project canvas (nodes, wires, tool/asset configs) into a new independent project. */
  duplicateGraph(sourceGraphId: string, nameInput: unknown): WorkflowGraph {
    const src = this.store.getGraph(sourceGraphId);
    if (!src) throw new CommandError("Không tìm thấy sơ đồ luồng việc này", "not_found");
    const name = cleanSingleLine(nameInput, WORKFLOW_TITLE_MAX) || `${src.name} (Bản sao)`;
    const now = this.now();
    const cloned = this.store.tx(() => {
      const created = this.store.createGraph({ name, description: src.description, viewport: src.viewport, now });
      const idMap = new Map<string, string>();
      for (const n of src.nodes) {
        const copy = this.store.insertNode({
          graphId: created.id,
          kind: n.kind,
          title: n.title,
          refId: n.refId,
          parentNodeId: null,
          x: n.x,
          y: n.y,
          w: n.w,
          h: n.h,
          config: { ...n.config, hasSecret: undefined },
          now,
        });
        idMap.set(n.id, copy.id);
      }
      for (const n of src.nodes) {
        if (n.parentNodeId && idMap.has(n.parentNodeId)) {
          this.store.updateNode(idMap.get(n.id)!, { parentNodeId: idMap.get(n.parentNodeId)! }, now);
        }
      }
      for (const e of src.edges) {
        const from = idMap.get(e.fromNodeId);
        const to = idMap.get(e.toNodeId);
        if (!from || !to) continue;
        this.store.insertEdge({
          graphId: created.id,
          fromNodeId: from,
          fromPort: e.fromPort,
          toNodeId: to,
          toPort: e.toPort,
          kind: e.kind,
          label: e.label,
          triggerMode: e.triggerMode,
          conditionKeyword: e.conditionKeyword,
          promptTemplate: e.promptTemplate,
          maxLoops: e.maxLoops,
          cooldownSec: e.cooldownSec,
          enabled: e.enabled,
          now,
        });
      }
      return this.store.getGraph(created.id)!;
    });
    this.emitGraph(cloned);
    return this.decorateGraph(cloned);
  }

  /** Deletes a project canvas (refuses to delete the final remaining project). */
  deleteGraph(graphId: string): { deleted: boolean; nextGraphId: string } {
    const all = this.listGraphs();
    if (all.length <= 1) {
      throw new CommandError("Không thể xoá dự án duy nhất còn lại", "conflict");
    }
    const existing = this.store.getGraph(graphId);
    if (!existing) throw new CommandError("Không tìm thấy sơ đồ luồng việc này", "not_found");
    // Clean up any Vault secrets tied to tool nodes inside the deleted project
    if (this.vault) {
      for (const n of existing.nodes) {
        if (n.kind === "tool") {
          try {
            this.vault.delete(toolSecretKey(n.id));
          } catch {
            /* ignore */
          }
        }
      }
    }
    this.store.deleteGraph(graphId);
    const remaining = this.store.listGraphs();
    const nextGraphId = remaining[0]?.id ?? DEFAULT_WORKFLOW_GRAPH_ID;
    const next = this.getGraph(nextGraphId);
    this.emitGraph(next);
    return { deleted: true, nextGraphId };
  }

  /** Lists reusable Tool and Team Asset nodes across ALL projects so any project can pull from the Master Library. */
  listGlobalTemplates(): WorkflowTemplateItem[] {
    const raw = this.store.listAllNodesByKinds(["tool", "asset"]);
    const seen = new Set<string>();
    const out: WorkflowTemplateItem[] = [];
    for (const n of raw) {
      const sig =
        n.kind === "tool"
          ? `tool:${n.title}:${n.config.provider ?? ""}:${n.config.model ?? ""}:${n.config.baseUrl ?? ""}:${n.config.browserMode ?? ""}`
          : `asset:${n.title}:${n.config.assetKind ?? ""}:${n.config.slug ?? ""}:${n.config.localPath ?? ""}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      out.push({
        sourceNodeId: n.id,
        sourceGraphId: n.graphId,
        sourceGraphName: n.graphName,
        kind: n.kind as "tool" | "asset",
        title: n.title,
        config: n.kind === "tool" ? { ...n.config, hasSecret: this.hasSecretFor(n.id) } : n.config,
      });
    }
    return out;
  }

  /**
   * Sweeps orphan/broken nodes (pointing to deleted employees or deleted groups, OR employees with broken/missing accounts when requested)
   * across all projects (or one project) and cleans dead member references out of groups.
   */
  cleanupBrokenNodes(opts: { graphId?: string; removeBrokenAccountNodes?: boolean } = {}): WorkflowCleanupResult {
    const now = this.now();
    const emps = this.employees.list();
    const empById = new Map(emps.map((e) => [e.id, e]));
    const grpList = this.groups.listGroups();
    const grpIds = new Set(grpList.map((g) => g.id));

    let cleanedGroups = 0;
    for (const g of grpList) {
      const validMembers = g.memberIds.filter((id) => empById.has(id));
      const validLeader = g.leaderId && validMembers.includes(g.leaderId) ? g.leaderId : (validMembers[0] ?? null);
      if (validMembers.length !== g.memberIds.length || validLeader !== g.leaderId) {
        this.groups.updateGroup(g.id, { memberIds: validMembers, leaderId: validLeader });
        cleanedGroups++;
      }
    }

    const targets = opts.graphId ? [opts.graphId] : this.listGraphs().map((g) => g.id);
    let removedNodes = 0;
    const affectedGraphIds: string[] = [];

    for (const gid of targets) {
      const g = this.store.getGraph(gid);
      if (!g) continue;
      const deadNodeIds: string[] = [];
      for (const n of g.nodes) {
        if (n.kind === "employee") {
          if (!n.refId || !empById.has(n.refId)) {
            deadNodeIds.push(n.id);
          } else if (opts.removeBrokenAccountNodes) {
            const emp = empById.get(n.refId)!;
            if (emp.status === "needs_account" || !emp.accountId || Boolean(emp.accountTrouble)) deadNodeIds.push(n.id);
          }
        } else if (n.kind === "group") {
          if (n.refId && !grpIds.has(n.refId)) deadNodeIds.push(n.id);
        }
      }
      if (deadNodeIds.length > 0) {
        removedNodes += this.store.deleteNodes(gid, deadNodeIds, now);
        affectedGraphIds.push(gid);
        const updated = this.store.getGraph(gid);
        if (updated) this.emitGraph(updated);
      }
    }

    return { removedNodes, cleanedGroups, affectedGraphIds };
  }

  /** Stores or clears an encrypted API Key / Bearer Token in OS Vault for a Tool node (never written to SQLite). */
  setNodeSecret(nodeId: string, secret: string | null): WorkflowGraph {
    const node = this.store.getNode(nodeId);
    if (!node) throw new CommandError("Không tìm thấy nút này", "not_found");
    if (!this.vault) throw new CommandError("Kho khoá bảo mật chưa sẵn sàng", "unavailable");
    const key = toolSecretKey(node.id);
    if (secret === null || !secret.trim()) this.vault.delete(key);
    else this.vault.set(key, secret.trim());
    this.store.touchGraph(node.graphId, this.now());
    const next = this.decorateGraph(this.store.getGraph(node.graphId)!);
    this.emitGraph(next);
    return next;
  }

  /**
   * One-click Asset Sync (Phase 2A):
   * Syncs a connected Skill / Team Doc / Prompt Template / Local Reference Directory node
   * into the Muse profile of every connected Group member and standalone Employee.
   */
  async syncAssetNode(assetNodeId: string): Promise<WorkflowAssetSyncResult> {
    const node = this.store.getNode(assetNodeId);
    if (!node || node.kind !== "asset") throw new CommandError("Không tìm thấy nút tài sản này", "not_found");
    const graph = this.store.getGraph(node.graphId)!;
    const links = graph.edges.filter((e) => e.fromNodeId === node.id && e.kind === "asset" && e.enabled);
    if (links.length === 0) {
      throw new CommandError("Nút tài sản chưa nối vào nhóm hoặc nhân viên nào", "validation");
    }

    const empIds = new Set<string>();
    for (const edge of links) {
      const target = graph.nodes.find((n) => n.id === edge.toNodeId);
      if (!target || !target.refId) continue;
      if (target.kind === "employee") {
        empIds.add(target.refId);
      } else if (target.kind === "group") {
        const grp = this.empStore.getGroup(target.refId);
        if (!grp) continue;
        if (grp.leaderId) empIds.add(grp.leaderId);
        for (const mid of grp.memberIds) empIds.add(mid);
      }
    }
    if (empIds.size === 0) {
      throw new CommandError("Các nhóm hoặc nút được nối chưa có nhân viên thực tế để đồng bộ", "empty");
    }

    const assetKind = node.config.assetKind ?? "skill";
    const rawSlug =
      (node.config.slug || "").trim() ||
      node.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 40) ||
      node.id.replace(/^wn_/, "");
    const safeSlug = rawSlug.replace(/[^a-z0-9-_]/g, "-") || "asset";

    let targetPath: string;
    let bodyText: string;

    if (assetKind === "skill") {
      targetPath = `${SKILLS_DIR}/${safeSlug}/SKILL.md`;
      const raw = (node.config.content || "").trim();
      bodyText = raw.startsWith("---")
        ? `${raw}\n`
        : `---\nname: ${node.title}\ndescription: ${node.config.note || node.title}\n---\n\n${raw || `# ${node.title}`}\n`;
    } else if (assetKind === "doc") {
      targetPath = `${MEMORY_DIR}/team-doc-${safeSlug}.md`;
      bodyText = `# ${node.title}\n\n${(node.config.content || "").trim() || "(Trống)"}\n`;
    } else if (assetKind === "prompt_template") {
      targetPath = `${MEMORY_DIR}/prompt-${safeSlug}.md`;
      bodyText = `# ${node.title}\n\n${(node.config.content || "").trim() || "(Trống)"}\n`;
    } else {
      // local_dir: safely scan top-level filenames (read-only) so Muse employees know available local references
      const dirPath = (node.config.localPath || "").trim();
      if (!dirPath || !fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
        throw new CommandError("Thư mục tham khảo cục bộ không tồn tại — hãy chọn thư mục hợp lệ trước", "validation");
      }
      const entries = fs
        .readdirSync(dirPath, { withFileTypes: true })
        .slice(0, 80)
        .map((e) => `- ${e.isDirectory() ? "[DIR] " : ""}${e.name}`);
      targetPath = `${MEMORY_DIR}/ref-dir-${safeSlug}.md`;
      bodyText = `# ${node.title}\n\n- Local folder: \`${path.resolve(dirPath)}\`\n- Indexed items: ${entries.length}\n\n${entries.join("\n")}\n`;
    }

    if (!checkProfileOp("write", targetPath).ok) {
      throw new CommandError("Đường dẫn tệp đồng bộ không hợp lệ", "validation");
    }

    const bytes = Buffer.from(bodyText, "utf8");
    const syncedEmployees: { id: string; name: string }[] = [];
    const failedEmployees: { id: string; name: string; error: string }[] = [];
    for (const eid of empIds) {
      const emp = this.empStore.getEmployee(eid);
      if (!emp) continue;
      try {
        await this.employees.writeFile(eid, targetPath, bytes);
        syncedEmployees.push({ id: emp.id, name: emp.name });
      } catch (err) {
        failedEmployees.push({ id: emp.id, name: emp.name, error: err instanceof Error ? err.message : String(err) });
      }
    }

    this.store.appendAudit({
      at: this.now(),
      kind: "asset_sync",
      summary: `${node.title} → ${targetPath} (${syncedEmployees.length}/${empIds.size})`,
      runId: null,
      nodeId: node.id,
    });
    return { assetNodeId: node.id, assetTitle: node.title, targetPath, syncedEmployees, failedEmployees };
  }

  private seedDefaultGraph(): WorkflowGraph {
    const t0 = this.now();
    return this.store.tx(() => {
      const isZh = getLocale() === "zh";
      const created = this.store.createGraph({
        id: DEFAULT_WORKFLOW_GRAPH_ID,
        name: isZh ? "AI 团队思维导图" : "AI Team Mind Map",
        description: "",
        paused: false,
        viewport: { x: 0, y: 0, zoom: 0.92 },
        now: t0,
      });
      const existingGroups = this.groups.listGroups();
      const existingEmployees = this.employees.list();
      const assignedEmpIds = new Set<string>();
      for (const grp of existingGroups) {
        if (grp.leaderId) assignedEmpIds.add(grp.leaderId);
        for (const mid of grp.memberIds) assignedEmpIds.add(mid);
      }

      // Place an Entry Input node on the left so the canvas immediately communicates the Fusion flow concept.
      const inputNode = this.store.insertNode({
        graphId: created.id,
        kind: "input",
        title: isZh ? "需求接收口" : "Request Intake",
        x: 64,
        y: 160,
        w: DEFAULT_NODE_SIZE.input.w,
        h: DEFAULT_NODE_SIZE.input.h,
        config: { sourceType: "manual" },
        now: t0,
      });

      const placedGroupNodes: WorkflowNode[] = [];
      existingGroups.forEach((grp, idx) => {
        const col = idx % 2;
        const row = Math.floor(idx / 2);
        const node = this.store.insertNode({
          graphId: created.id,
          kind: "group",
          title: grp.name,
          refId: grp.id,
          x: snapCoord(384 + col * 384),
          y: snapCoord(80 + row * 256),
          w: DEFAULT_NODE_SIZE.group.w,
          h: DEFAULT_NODE_SIZE.group.h,
          config: { tone: TONES[idx % TONES.length] },
          now: t0,
        });
        placedGroupNodes.push(node);
      });

      // Connect the entry input node to the first group if any exists.
      if (placedGroupNodes.length > 0) {
        this.store.insertEdge({
          graphId: created.id,
          fromNodeId: inputNode.id,
          fromPort: "out",
          toNodeId: placedGroupNodes[0]!.id,
          toPort: "in",
          kind: "flow",
          label: "",
          triggerMode: "approval",
          conditionKeyword: "",
          promptTemplate: "",
          maxLoops: WORKFLOW_DEFAULT_MAX_LOOPS,
          cooldownSec: WORKFLOW_DEFAULT_COOLDOWN_SEC,
          enabled: true,
          now: t0,
        });
      }

      // Place unassigned employees neatly underneath so the user can marquee-select and group them right away.
      const unassigned = existingEmployees.filter((e) => !assignedEmpIds.has(e.id));
      const baseEmpY = placedGroupNodes.length > 0 ? snapCoord(80 + Math.ceil(placedGroupNodes.length / 2) * 256 + 32) : 320;
      unassigned.forEach((emp, idx) => {
        this.store.insertNode({
          graphId: created.id,
          kind: "employee",
          title: emp.name,
          refId: emp.id,
          x: snapCoord(64 + (idx % 4) * 272),
          y: snapCoord(baseEmpY + Math.floor(idx / 4) * 144),
          w: DEFAULT_NODE_SIZE.employee.w,
          h: DEFAULT_NODE_SIZE.employee.h,
          config: {},
          now: t0,
        });
      });

      return this.store.getGraph(created.id)!;
    });
  }

  updateGraph(
    graphId: string,
    patch: { name?: unknown; description?: unknown; paused?: boolean; viewport?: Partial<WorkflowViewport> },
  ): WorkflowGraph {
    const cur = this.getGraph(graphId);
    const nextPatch: Partial<{ name: string; description: string; paused: boolean; viewport: WorkflowViewport }> = {};
    if (patch.name !== undefined) {
      const s = cleanSingleLine(patch.name, WORKFLOW_TITLE_MAX);
      if (!s) throw new CommandError("Nhập tên sơ đồ", "validation");
      nextPatch.name = s;
    }
    if (patch.description !== undefined) {
      nextPatch.description = cleanSingleLine(patch.description, WORKFLOW_DESC_MAX);
    }
    if (typeof patch.paused === "boolean") {
      nextPatch.paused = patch.paused;
    }
    if (patch.viewport && typeof patch.viewport === "object") {
      nextPatch.viewport = {
        x: typeof patch.viewport.x === "number" && Number.isFinite(patch.viewport.x) ? Math.round(patch.viewport.x) : cur.viewport.x,
        y: typeof patch.viewport.y === "number" && Number.isFinite(patch.viewport.y) ? Math.round(patch.viewport.y) : cur.viewport.y,
        zoom: patch.viewport.zoom !== undefined ? clampZoom(patch.viewport.zoom) : cur.viewport.zoom,
      };
    }
    const updated = this.store.updateGraph(cur.id, nextPatch, this.now())!;
    this.emitGraph(updated);
    return updated;
  }

  createNode(input: {
    graphId?: string;
    kind: WorkflowNodeKind;
    title?: unknown;
    refId?: string | null;
    parentNodeId?: string | null;
    x: number;
    y: number;
    w?: number;
    h?: number;
    config?: unknown;
  }): { graph: WorkflowGraph; node: WorkflowNode } {
    if (!VALID_NODE_KINDS.has(input.kind)) throw new CommandError("Loại nút không hợp lệ", "validation");
    const graph = this.getGraph(input.graphId ?? DEFAULT_WORKFLOW_GRAPH_ID);
    let refId: string | null = input.refId ?? null;
    let fallbackTitle = DEFAULT_TITLE_BY_KIND[input.kind];

    if (input.kind === "employee" && refId) {
      const emp = this.empStore.getEmployee(refId);
      if (!emp) throw new CommandError("Không tìm thấy nhân viên này", "not_found");
      fallbackTitle = emp.name;
    } else if (input.kind === "group" && refId) {
      const grp = this.empStore.getGroup(refId);
      if (!grp) throw new CommandError("Không tìm thấy nhóm này", "not_found");
      fallbackTitle = grp.name;
    } else if (input.kind !== "employee" && input.kind !== "group") {
      refId = null;
    }

    const def = DEFAULT_NODE_SIZE[input.kind];
    const config = sanitizeNodeConfig(input.kind, input.config);
    if (input.kind === "group" && !config.tone) {
      const groupCount = graph.nodes.filter((n) => n.kind === "group").length;
      config.tone = TONES[groupCount % TONES.length];
    }

    const node = this.store.insertNode({
      graphId: graph.id,
      kind: input.kind,
      title: sanitizeNodeTitle(input.title, fallbackTitle),
      refId,
      parentNodeId: input.parentNodeId ?? null,
      x: snapCoord(input.x),
      y: snapCoord(input.y),
      w: typeof input.w === "number" && Number.isFinite(input.w) ? Math.max(160, Math.min(900, Math.round(input.w))) : def.w,
      h: typeof input.h === "number" && Number.isFinite(input.h) ? Math.max(84, Math.min(720, Math.round(input.h))) : def.h,
      config,
      now: this.now(),
    });
    const next = this.store.getGraph(graph.id)!;
    this.emitGraph(next);
    return { graph: next, node };
  }

  updateNode(
    id: string,
    patch: {
      title?: unknown;
      refId?: string | null;
      parentNodeId?: string | null;
      x?: number;
      y?: number;
      w?: number;
      h?: number;
      config?: unknown;
    },
  ): { graph: WorkflowGraph; node: WorkflowNode } {
    const cur = this.store.getNode(id);
    if (!cur) throw new CommandError("Không tìm thấy nút này", "not_found");
    const nextPatch: Parameters<WorkflowStore["updateNode"]>[1] = {};

    if (patch.title !== undefined) {
      nextPatch.title = sanitizeNodeTitle(patch.title, cur.title);
    }
    if (patch.refId !== undefined) {
      if (cur.kind === "employee" && patch.refId) {
        const emp = this.empStore.getEmployee(patch.refId);
        if (!emp) throw new CommandError("Không tìm thấy nhân viên này", "not_found");
        nextPatch.refId = emp.id;
        if (patch.title === undefined) nextPatch.title = emp.name;
      } else if (cur.kind === "group" && patch.refId) {
        const grp = this.empStore.getGroup(patch.refId);
        if (!grp) throw new CommandError("Không tìm thấy nhóm này", "not_found");
        nextPatch.refId = grp.id;
        if (patch.title === undefined) nextPatch.title = grp.name;
      } else {
        nextPatch.refId = null;
      }
    }
    if (patch.parentNodeId !== undefined) nextPatch.parentNodeId = patch.parentNodeId;
    if (typeof patch.x === "number" && Number.isFinite(patch.x)) nextPatch.x = snapCoord(patch.x);
    if (typeof patch.y === "number" && Number.isFinite(patch.y)) nextPatch.y = snapCoord(patch.y);
    if (typeof patch.w === "number" && Number.isFinite(patch.w)) nextPatch.w = Math.max(160, Math.min(900, Math.round(patch.w)));
    if (typeof patch.h === "number" && Number.isFinite(patch.h)) nextPatch.h = Math.max(84, Math.min(720, Math.round(patch.h)));
    if (patch.config !== undefined) {
      const merged = { ...cur.config, ...(patch.config && typeof patch.config === "object" ? (patch.config as WorkflowNodeConfig) : {}) };
      nextPatch.config = sanitizeNodeConfig(cur.kind, merged);
    }

    const node = this.store.updateNode(id, nextPatch, this.now())!;
    const graph = this.store.getGraph(cur.graphId)!;
    this.emitGraph(graph);
    return { graph, node };
  }

  moveNodes(
    graphId: string,
    moves: readonly { id: string; x: number; y: number; w?: number; h?: number; parentNodeId?: string | null }[],
  ): WorkflowGraph {
    const graph = this.getGraph(graphId);
    const t0 = this.now();
    this.store.tx(() => {
      for (const m of moves) {
        const cur = this.store.getNode(m.id);
        if (!cur || cur.graphId !== graph.id) continue;
        this.store.updateNode(
          m.id,
          {
            x: snapCoord(m.x),
            y: snapCoord(m.y),
            ...(m.w !== undefined ? { w: Math.max(160, Math.min(900, Math.round(m.w))) } : {}),
            ...(m.h !== undefined ? { h: Math.max(84, Math.min(720, Math.round(m.h))) } : {}),
            ...(m.parentNodeId !== undefined ? { parentNodeId: m.parentNodeId } : {}),
          },
          t0,
        );
      }
    });
    const next = this.store.getGraph(graph.id)!;
    this.emitGraph(next);
    return next;
  }

  deleteNodes(graphId: string, ids: readonly string[]): WorkflowGraph {
    const graph = this.getGraph(graphId);
    this.store.deleteNodes(graph.id, ids, this.now());
    const next = this.store.getGraph(graph.id)!;
    this.emitGraph(next);
    return next;
  }

  /**
   * Fusion-style "Group Selected":
   * Packs selected AI Employee nodes into a real Employee Group (creating it in GroupService),
   * places a Group Container node at their bounding box, re-wires external incoming/outgoing edges
   * onto the new Group container's ports, and removes the absorbed floating employee nodes.
   */
  groupNodes(input: {
    graphId?: string;
    nodeIds: readonly string[];
    name: string;
    description?: string;
    leaderEmployeeId?: string | null;
  }): { graph: WorkflowGraph; groupNode: WorkflowNode; groupId: string } {
    const graph = this.getGraph(input.graphId ?? DEFAULT_WORKFLOW_GRAPH_ID);
    const idSet = new Set(input.nodeIds);
    const selected = graph.nodes.filter((n) => idSet.has(n.id) && n.kind === "employee");
    if (selected.length === 0) {
      throw new CommandError("Chọn ít nhất một nút nhân viên AI để gộp thành nhóm", "validation");
    }
    const memberIds = [...new Set(selected.map((n) => n.refId).filter((x): x is string => !!x))];
    const leaderId =
      input.leaderEmployeeId && memberIds.includes(input.leaderEmployeeId)
        ? input.leaderEmployeeId
        : (memberIds[0] ?? null);

    // Create the real Group in GroupService first (validates unique name & members).
    const group = this.groups.createGroup({
      name: input.name,
      description: input.description ?? "",
      leaderId,
      memberIds,
    });

    const t0 = this.now();
    const box = boundingBoxOfNodes(selected, 24);
    const groupCount = graph.nodes.filter((n) => n.kind === "group").length;

    const groupNode = this.store.tx(() => {
      const created = this.store.insertNode({
        graphId: graph.id,
        kind: "group",
        title: group.name,
        refId: group.id,
        x: box.x,
        y: box.y,
        w: DEFAULT_NODE_SIZE.group.w,
        h: DEFAULT_NODE_SIZE.group.h,
        config: { tone: TONES[groupCount % TONES.length] },
        now: t0,
      });

      // Re-attach external edges that entered or exited any packed employee node onto the new Group node.
      const seenRewire = new Set<string>();
      for (const e of graph.edges) {
        const fromIn = idSet.has(e.fromNodeId);
        const toIn = idSet.has(e.toNodeId);
        if (fromIn === toIn) continue; // internal edge or unrelated edge
        const nextFrom = fromIn ? created.id : e.fromNodeId;
        const nextTo = toIn ? created.id : e.toNodeId;
        const key = `${nextFrom}:${e.fromPort}->${nextTo}:${e.toPort}`;
        if (seenRewire.has(key)) continue;
        seenRewire.add(key);
        this.store.insertEdge({
          graphId: graph.id,
          fromNodeId: nextFrom,
          fromPort: e.fromPort,
          toNodeId: nextTo,
          toPort: e.toPort,
          kind: e.kind,
          label: e.label,
          triggerMode: e.triggerMode,
          conditionKeyword: e.conditionKeyword,
          promptTemplate: e.promptTemplate,
          maxLoops: e.maxLoops,
          cooldownSec: e.cooldownSec,
          enabled: e.enabled,
          now: t0,
        });
      }

      // Remove absorbed employee nodes (their old edges are removed inside deleteNodes).
      for (const n of selected) {
        this.store.deleteNodes(graph.id, [n.id], t0);
      }

      return created;
    });

    const next = this.store.getGraph(graph.id)!;
    this.emitGraph(next);
    return { graph: next, groupNode, groupId: group.id };
  }

  createEdge(input: {
    graphId?: string;
    fromNodeId: string;
    fromPort?: WorkflowPortSide;
    toNodeId: string;
    toPort?: WorkflowPortSide;
    kind?: WorkflowEdgeKind;
    label?: unknown;
    triggerMode?: WorkflowTriggerMode;
    conditionKeyword?: unknown;
    promptTemplate?: unknown;
    maxLoops?: number;
    cooldownSec?: number;
    enabled?: boolean;
  }): { graph: WorkflowGraph; edge: WorkflowEdge } {
    const graph = this.getGraph(input.graphId ?? DEFAULT_WORKFLOW_GRAPH_ID);
    const fromNode = graph.nodes.find((n) => n.id === input.fromNodeId);
    const toNode = graph.nodes.find((n) => n.id === input.toNodeId);
    if (!fromNode || !toNode) throw new CommandError("Không tìm thấy nút đầu hoặc cuối của dây nối", "not_found");

    const fromPort: WorkflowPortSide = input.fromPort ?? (fromNode.kind === "asset" ? "asset_out" : "out");
    const toPort: WorkflowPortSide = input.toPort ?? (fromNode.kind === "asset" ? "asset" : "in");

    const check = canConnectPorts(fromNode.kind, fromPort, toNode.kind, toPort, fromNode.id, toNode.id);
    if (!check.ok) throw new CommandError(check.reason, "validation");

    // Prevent exact duplicate wire on the same pair of ports (except labeled branch/feedback wires).
    const label = sanitizeEdgeLabel(input.label);
    const conditionKeyword = sanitizeKeyword(input.conditionKeyword);
    const dup = graph.edges.find(
      (e) =>
        e.fromNodeId === fromNode.id &&
        e.fromPort === fromPort &&
        e.toNodeId === toNode.id &&
        e.toPort === toPort &&
        e.label === label &&
        e.conditionKeyword === conditionKeyword,
    );
    if (dup) return { graph, edge: dup };

    let edgeKind: WorkflowEdgeKind = check.edgeKind;
    if (edgeKind === "flow") {
      if (input.kind === "feedback" || edgeCreatesCycle(graph.edges, fromNode.id, toNode.id)) {
        edgeKind = "feedback";
      }
    }

    const triggerMode: WorkflowTriggerMode =
      input.triggerMode && VALID_TRIGGER_MODES.has(input.triggerMode) ? input.triggerMode : "approval";

    const edge = this.store.insertEdge({
      graphId: graph.id,
      fromNodeId: fromNode.id,
      fromPort,
      toNodeId: toNode.id,
      toPort,
      kind: edgeKind,
      label,
      triggerMode,
      conditionKeyword,
      promptTemplate: sanitizePromptTemplate(input.promptTemplate),
      maxLoops: clampMaxLoops(input.maxLoops),
      cooldownSec: clampCooldownSec(input.cooldownSec),
      enabled: input.enabled ?? true,
      now: this.now(),
    });
    const next = this.store.getGraph(graph.id)!;
    this.emitGraph(next);
    return { graph: next, edge };
  }

  updateEdge(
    id: string,
    patch: {
      kind?: WorkflowEdgeKind;
      label?: unknown;
      triggerMode?: WorkflowTriggerMode;
      conditionKeyword?: unknown;
      promptTemplate?: unknown;
      maxLoops?: number;
      cooldownSec?: number;
      enabled?: boolean;
    },
  ): { graph: WorkflowGraph; edge: WorkflowEdge } {
    const cur = this.store.getEdge(id);
    if (!cur) throw new CommandError("Không tìm thấy dây nối này", "not_found");
    const nextPatch: Parameters<WorkflowStore["updateEdge"]>[1] = {};
    if (patch.kind && (cur.kind === "asset" ? patch.kind === "asset" : patch.kind === "flow" || patch.kind === "feedback")) {
      nextPatch.kind = patch.kind;
    }
    if (patch.label !== undefined) nextPatch.label = sanitizeEdgeLabel(patch.label);
    if (patch.triggerMode && VALID_TRIGGER_MODES.has(patch.triggerMode)) nextPatch.triggerMode = patch.triggerMode;
    if (patch.conditionKeyword !== undefined) nextPatch.conditionKeyword = sanitizeKeyword(patch.conditionKeyword);
    if (patch.promptTemplate !== undefined) nextPatch.promptTemplate = sanitizePromptTemplate(patch.promptTemplate);
    if (patch.maxLoops !== undefined) nextPatch.maxLoops = clampMaxLoops(patch.maxLoops);
    if (patch.cooldownSec !== undefined) nextPatch.cooldownSec = clampCooldownSec(patch.cooldownSec);
    if (typeof patch.enabled === "boolean") nextPatch.enabled = patch.enabled;

    const edge = this.store.updateEdge(id, nextPatch, this.now())!;
    const graph = this.store.getGraph(cur.graphId)!;
    this.emitGraph(graph);
    return { graph, edge };
  }

  deleteEdge(id: string): WorkflowGraph {
    const deleted = this.store.deleteEdge(id, this.now());
    if (!deleted) throw new CommandError("Không tìm thấy dây nối này", "not_found");
    const graph = this.store.getGraph(deleted.graphId)!;
    this.emitGraph(graph);
    return graph;
  }

  /**
   * Spawns 1–8 connected local brainstorm Idea nodes as children (`mode="child"`, to the right) or siblings
   * (`mode="sibling"`, stacked underneath) of `parentNodeId` in a single atomic transaction.
   */
  spawnIdeaBranches(input: {
    graphId?: string;
    parentNodeId?: string | null;
    mode?: "child" | "sibling";
    items: { title: string; note?: string; ideaColor?: WorkflowIdeaColor; ideaStage?: WorkflowIdeaStage }[];
  }): { graph: WorkflowGraph; createdNodes: WorkflowNode[] } {
    const graph = this.getGraph(input.graphId ?? DEFAULT_WORKFLOW_GRAPH_ID);
    const items = (input.items ?? []).slice(0, 8);
    if (items.length === 0) throw new CommandError("Cần ít nhất một ý tưởng để thêm nhánh", "validation");
    const t0 = this.now();
    const mode = input.mode === "sibling" ? "sibling" : "child";
    const anchor = input.parentNodeId ? graph.nodes.find((n) => n.id === input.parentNodeId) ?? null : null;

    let wireParent: WorkflowNode | null = anchor;
    if (mode === "sibling" && anchor) {
      const parentEdge = graph.edges.find((e) => e.enabled && e.toNodeId === anchor.id && e.kind === "flow");
      wireParent = parentEdge ? graph.nodes.find((n) => n.id === parentEdge.fromNodeId) ?? null : null;
    }

    const createdNodes: WorkflowNode[] = [];
    this.store.tx(() => {
      if (wireParent && wireParent.kind === "idea" && wireParent.config.collapsed) {
        this.store.updateNode(wireParent.id, { config: { ...wireParent.config, collapsed: false } }, t0);
      }

      const w = DEFAULT_NODE_SIZE.idea.w;
      const h = DEFAULT_NODE_SIZE.idea.h;
      const gapY = 24;

      let baseX = 120;
      let startY = 120;
      if (mode === "sibling" && anchor) {
        baseX = anchor.x;
        const siblingIds = wireParent
          ? graph.edges.filter((e) => e.fromNodeId === wireParent!.id && e.kind === "flow").map((e) => e.toNodeId)
          : [anchor.id];
        const lowestBottom = siblingIds.reduce((m, sid) => {
          const sn = graph.nodes.find((x) => x.id === sid);
          return sn ? Math.max(m, sn.y + sn.h) : m;
        }, anchor.y + anchor.h);
        startY = snapCoord(lowestBottom + gapY);
      } else if (wireParent) {
        baseX = snapCoord(wireParent.x + wireParent.w + 88);
        const existingChildren = graph.edges
          .filter((e) => e.fromNodeId === wireParent!.id && e.kind === "flow")
          .map((e) => graph.nodes.find((x) => x.id === e.toNodeId))
          .filter((x): x is WorkflowNode => !!x);
        if (existingChildren.length > 0) {
          const lowestBottom = existingChildren.reduce((m, c) => Math.max(m, c.y + c.h), wireParent.y);
          startY = snapCoord(lowestBottom + gapY);
        } else {
          const totalH = items.length * h + (items.length - 1) * gapY;
          startY = snapCoord(Math.max(32, wireParent.y + Math.round((wireParent.h - totalH) / 2)));
        }
      } else {
        const lowest = graph.nodes.reduce((m, n) => Math.max(m, n.y + n.h), 48);
        startY = snapCoord(lowest + 36);
      }

      const palette: WorkflowIdeaColor[] = ["amber", "sky", "violet", "emerald", "rose", "slate"];
      items.forEach((it, idx) => {
        const color =
          it.ideaColor ??
          (wireParent?.kind === "idea" && wireParent.config.ideaColor ? wireParent.config.ideaColor : palette[idx % palette.length]);
        const node = this.store.insertNode({
          graphId: graph.id,
          kind: "idea",
          title: sanitizeNodeTitle(it.title, DEFAULT_TITLE_BY_KIND.idea),
          refId: null,
          x: baseX,
          y: snapCoord(startY + idx * (h + gapY)),
          w,
          h,
          config: sanitizeNodeConfig("idea", {
            note: it.note ?? "",
            ideaColor: color,
            ideaStage: it.ideaStage ?? "spark",
            collapsed: false,
          }),
          now: t0,
        });
        createdNodes.push(node);
        if (wireParent && wireParent.kind !== "asset") {
          this.store.insertEdge({
            graphId: graph.id,
            fromNodeId: wireParent.id,
            fromPort: "out",
            toNodeId: node.id,
            toPort: "in",
            kind: "flow",
            label: "",
            triggerMode: "manual",
            conditionKeyword: "",
            promptTemplate: "",
            maxLoops: 1,
            cooldownSec: 0,
            enabled: true,
            now: t0,
          });
        }
      });
    });

    const next = this.decorateGraph(this.store.getGraph(graph.id)!);
    this.emitGraph(next);
    return { graph: next, createdNodes };
  }

  /**
   * Parses spoken voice dictation text into a Center Topic -> Level-1 -> Level-2 Mind-Map hierarchy
   * (or sticky note card) and inserts all nodes & connectors atomically.
   */
  spawnSpokenOutline(input: {
    graphId?: string;
    parentNodeId?: string | null;
    text: string;
    stickyMode?: boolean;
    ideaColor?: WorkflowIdeaColor;
    startX?: number;
    startY?: number;
  }): { graph: WorkflowGraph; createdNodes: WorkflowNode[]; rootNodeId: string } {
    const graph = this.getGraph(input.graphId ?? DEFAULT_WORKFLOW_GRAPH_ID);
    const plan = parseSpokenTextToOutline(input.text, getLocale() === "zh" ? "语音灵感" : "Voice Idea");
    const t0 = this.now();
    const palette: WorkflowIdeaColor[] = ["amber", "sky", "violet", "emerald", "rose", "slate"];
    const w = DEFAULT_NODE_SIZE.idea.w;
    const h = DEFAULT_NODE_SIZE.idea.h;
    const colStep = w + 76;
    const rowGap = 28;
    const parent = input.parentNodeId ? graph.nodes.find((n) => n.id === input.parentNodeId) ?? null : null;
    const baseX = snapCoord(
      typeof input.startX === "number"
        ? input.startX
        : parent
          ? parent.x + parent.w + 80
          : Math.max(80, ...graph.nodes.map((n) => n.x)) > 80
            ? 80
            : 112,
    );
    const baseY = snapCoord(
      typeof input.startY === "number"
        ? input.startY
        : parent
          ? parent.y
          : graph.nodes.length > 0
            ? Math.max(...graph.nodes.map((n) => n.y + n.h)) + 64
            : 120,
    );

    const createdNodes: WorkflowNode[] = [];
    let rootId = "";

    const wire = (fromId: string, toId: string) => {
      this.store.insertEdge({
        graphId: graph.id,
        fromNodeId: fromId,
        fromPort: "out",
        toNodeId: toId,
        toPort: "in",
        kind: "flow",
        label: "",
        triggerMode: "manual",
        conditionKeyword: "",
        promptTemplate: "",
        maxLoops: 1,
        cooldownSec: 0,
        enabled: true,
        now: t0,
      });
    };

    this.store.tx(() => {
      const branchSpans = plan.branches.map((b) => Math.max(1, b.subItems.length) * (h + rowGap) - rowGap);
      const totalSpan =
        branchSpans.length > 0 ? branchSpans.reduce((a, b) => a + b, 0) + (branchSpans.length - 1) * rowGap : h;
      const rootNode = this.store.insertNode({
        graphId: graph.id,
        kind: "idea",
        title: sanitizeNodeTitle(plan.rootTitle, getLocale() === "zh" ? "语音灵感" : "Voice Idea"),
        refId: null,
        x: baseX,
        y: snapCoord(baseY + Math.max(0, (totalSpan - h) / 2)),
        w,
        h,
        config: sanitizeNodeConfig("idea", {
          note: plan.rootNote,
          ideaColor: input.ideaColor ?? "amber",
          ideaStage: "spark",
          stickyMode: Boolean(input.stickyMode),
          collapsed: false,
        }),
        now: t0,
      });
      rootId = rootNode.id;
      createdNodes.push(rootNode);
      if (parent && parent.kind !== "asset") {
        wire(parent.id, rootNode.id);
      }

      let cursorY = baseY;
      plan.branches.forEach((b, bIdx) => {
        const span = branchSpans[bIdx] ?? h;
        const bColor = input.ideaColor ?? palette[(bIdx + 1) % palette.length]!;
        const bNode = this.store.insertNode({
          graphId: graph.id,
          kind: "idea",
          title: sanitizeNodeTitle(b.title, getLocale() === "zh" ? "一级分支" : "Branch"),
          refId: null,
          x: snapCoord(baseX + colStep),
          y: snapCoord(cursorY + Math.max(0, (span - h) / 2)),
          w,
          h,
          config: sanitizeNodeConfig("idea", {
            note: b.note,
            ideaColor: bColor,
            ideaStage: "spark",
            stickyMode: Boolean(input.stickyMode),
            collapsed: false,
          }),
          now: t0,
        });
        createdNodes.push(bNode);
        wire(rootNode.id, bNode.id);

        b.subItems.forEach((sub, sIdx) => {
          const sNode = this.store.insertNode({
            graphId: graph.id,
            kind: "idea",
            title: sanitizeNodeTitle(sub.title, getLocale() === "zh" ? "二级要点" : "Sub-idea"),
            refId: null,
            x: snapCoord(baseX + colStep * 2),
            y: snapCoord(cursorY + sIdx * (h + rowGap)),
            w,
            h,
            config: sanitizeNodeConfig("idea", {
              note: sub.note,
              ideaColor: bColor,
              ideaStage: "spark",
              stickyMode: Boolean(input.stickyMode),
              collapsed: false,
            }),
            now: t0,
          });
          createdNodes.push(sNode);
          wire(bNode.id, sNode.id);
        });

        cursorY += span + rowGap;
      });
    });

    const next = this.decorateGraph(this.store.getGraph(graph.id)!);
    this.emitGraph(next);
    return { graph: next, createdNodes, rootNodeId: rootId };
  }

  /**
   * Presets:
   * - `"sync_team"`: places any existing Groups or unassigned Employees not yet represented on the canvas.
   * - `"video_loop"`: self-looping AI Content Company blueprint (Research -> Video -> Publishing + Feedback & Sequel).
   * - `"studio_pipeline"`: full end-to-end Production + External Models + QA Review & Rework Loop.
   * - `"brainstorm_starter"`: local freeform mind-map starter tree ready for Tab/Enter branching + AI chat.
   * - `"christian_studio"`: 8-group US/CA/AU/NZ Christian Short-Form Video Matrix (3 mid-office + 5 content groups + SOP assets + feedback loop).
   */
  applyPreset(graphId: string, preset: WorkflowPreset): WorkflowGraph {
    const graph = this.getGraph(graphId);
    const t0 = this.now();

    if (preset === "sync_team") {
      this.store.tx(() => {
        const haveGroups = new Set(graph.nodes.filter((n) => n.kind === "group" && n.refId).map((n) => n.refId!));
        const haveEmps = new Set(graph.nodes.filter((n) => n.kind === "employee" && n.refId).map((n) => n.refId!));
        const existingGroups = this.groups.listGroups();
        const existingEmps = this.employees.list();
        const assignedEmpIds = new Set<string>();
        for (const g of existingGroups) {
          if (g.leaderId) assignedEmpIds.add(g.leaderId);
          for (const mid of g.memberIds) assignedEmpIds.add(mid);
        }

        const maxY = graph.nodes.reduce((m, n) => Math.max(m, n.y + n.h), 64);
        let yCursor = snapCoord(maxY + 48);
        let gx = 80;
        let gIdx = haveGroups.size;
        for (const grp of existingGroups) {
          if (haveGroups.has(grp.id)) continue;
          this.store.insertNode({
            graphId: graph.id,
            kind: "group",
            title: grp.name,
            refId: grp.id,
            x: gx,
            y: yCursor,
            w: DEFAULT_NODE_SIZE.group.w,
            h: DEFAULT_NODE_SIZE.group.h,
            config: { tone: TONES[gIdx++ % TONES.length] },
            now: t0,
          });
          gx += 352;
        }
        if (gx > 80) yCursor += DEFAULT_NODE_SIZE.group.h + 48;

        let ex = 80;
        for (const emp of existingEmps) {
          if (haveEmps.has(emp.id) || assignedEmpIds.has(emp.id)) continue;
          this.store.insertNode({
            graphId: graph.id,
            kind: "employee",
            title: emp.name,
            refId: emp.id,
            x: ex,
            y: yCursor,
            w: DEFAULT_NODE_SIZE.employee.w,
            h: DEFAULT_NODE_SIZE.employee.h,
            config: {},
            now: t0,
          });
          ex += 272;
        }
      });
      const next = this.store.getGraph(graph.id)!;
      this.emitGraph(next);
      return this.decorateGraph(next);
    }

    if (preset === "brainstorm_starter") {
      this.store.tx(() => {
        const baseY = graph.nodes.length === 0 ? 176 : snapCoord(graph.nodes.reduce((m, n) => Math.max(m, n.y + n.h), 0) + 128);
        const root = this.store.insertNode({
          graphId: graph.id,
          kind: "idea",
          title: "Chủ đề phát tán ý tưởng",
          x: 64,
          y: baseY + 144,
          w: DEFAULT_NODE_SIZE.idea.w,
          h: DEFAULT_NODE_SIZE.idea.h,
          config: sanitizeNodeConfig("idea", {
            note: "Bấm Tab để mọc nhánh con, Enter để thêm nhánh ngang, hoặc chuột phải gửi AI phát tán tiếp.",
            ideaColor: "amber",
            ideaStage: "spark",
          }),
          now: t0,
        });
        const branches: { title: string; note: string; color: WorkflowIdeaColor; stage: WorkflowIdeaStage; dy: number }[] = [
          { title: "Móc nối nỗi đau 3 giây đầu", note: "Đời sống thực tế tại Mỹ / Canada / Úc / NZ (lo âu, gia đình, mất ngủ…)", color: "rose", stage: "hook", dy: 0 },
          { title: "Câu chuyện / Lời cầu nguyện chính", note: "30–50 giây chạm cảm xúc, có câu Kinh Thánh ứng dụng thực tế", color: "sky", stage: "script", dy: 152 },
          { title: "Kêu gọi bình luận & vào thông công", note: "Ghim bình luận mời để lại lời xin cầu nguyện hoặc nhắn PRAY", color: "emerald", stage: "ready", dy: 304 },
        ];
        for (const b of branches) {
          const child = this.store.insertNode({
            graphId: graph.id,
            kind: "idea",
            title: b.title,
            x: 392,
            y: baseY + b.dy,
            w: DEFAULT_NODE_SIZE.idea.w,
            h: DEFAULT_NODE_SIZE.idea.h,
            config: sanitizeNodeConfig("idea", { note: b.note, ideaColor: b.color, ideaStage: b.stage }),
            now: t0,
          });
          this.store.insertEdge({
            graphId: graph.id,
            fromNodeId: root.id,
            fromPort: "out",
            toNodeId: child.id,
            toPort: "in",
            kind: "flow",
            label: "",
            triggerMode: "manual",
            conditionKeyword: "",
            promptTemplate: "",
            maxLoops: 1,
            cooldownSec: 0,
            enabled: true,
            now: t0,
          });
        }
      });
      const next = this.decorateGraph(this.store.getGraph(graph.id)!);
      this.emitGraph(next);
      return next;
    }

    if (preset === "christian_studio") {
      this.store.tx(() => {
        const baseY = graph.nodes.length === 0 ? 160 : snapCoord(graph.nodes.reduce((m, n) => Math.max(m, n.y + n.h), 0) + 192);
        const existingGroups = this.groups.listGroups();
        const findGroupByHint = (re: RegExp) => existingGroups.find((g) => re.test(`${g.name} ${g.description}`))?.id ?? null;

        const ideaRoot = this.store.insertNode({
          graphId: graph.id,
          kind: "idea",
          title: "Cây phát tán đề tài Cơ Đốc (US/CA/AU/NZ)",
          x: 48,
          y: baseY + 460,
          w: DEFAULT_NODE_SIZE.idea.w,
          h: DEFAULT_NODE_SIZE.idea.h,
          config: sanitizeNodeConfig("idea", {
            note: "Ghi ý tưởng mới tại đây (Tab thêm nhánh) rồi nối vào Trung tâm khai thác đề tài để giao cho 5 nhóm chuyên trách.",
            ideaColor: "amber",
            ideaStage: "spark",
          }),
          now: t0,
        });

        const researchGrp = this.store.insertNode({
          graphId: graph.id,
          kind: "group",
          title: "Trung tâm · Khai thác đề tài & nỗi đau bình luận",
          refId: findGroupByHint(/đề tài|选题|tham khảo|参考|research/i),
          x: 368,
          y: baseY + 420,
          w: DEFAULT_NODE_SIZE.group.w,
          h: DEFAULT_NODE_SIZE.group.h,
          config: { tone: "sky", note: "Thu thập nỗi đau thật từ bình luận FB/YT/TT Mỹ-Canada-Úc-NZ và phân luồng sang 5 nhóm nội dung." },
          now: t0,
        });

        const specSpecs: {
          title: string;
          hint: RegExp;
          tone: NonNullable<WorkflowNodeConfig["tone"]>;
          note: string;
          edgeLabel: string;
        }[] = [
          {
            title: "Nhóm 1 · Móc nối đời sống + Thiên Đàng (30%)",
            hint: /thiên đàng|天堂|hook|钩子/i,
            tone: "crimson",
            note: "Chủ lực kéo người xem chuẩn: 3s đầu móc nối đời sống Mỹ/Canada + hình ảnh Thiên Đàng chữa lành (FB Reels & TikTok).",
            edgeLabel: "30% · Đời sống + Thiên Đàng",
          },
          {
            title: "Nhóm 2 · Cầu nguyện đúng nỗi đau (25%)",
            hint: /cầu nguyện|祷告|prayer/i,
            tone: "pine",
            note: "Chủ lực dẫn vào thông công: cầu nguyện theo từng hoàn cảnh (lo âu, gia đình, bệnh tật, mất ngủ) + ghim lời mời cầu thay.",
            edgeLabel: "25% · Cầu nguyện nỗi đau",
          },
          {
            title: "Nhóm 3 · Chuyện Kinh Thánh & Làm chứng (20%)",
            hint: /chuyện|故事|làm chứng|见证|story/i,
            tone: "violet",
            note: "Chuyện ngắn 35–60s (hy vọng Thiên Đàng, nhân vật Kinh Thánh, làm chứng biến đổi) — đánh mạnh YouTube Shorts & FB.",
            edgeLabel: "20% · Truyện ngắn & Làm chứng",
          },
          {
            title: "Nhóm 4 · Giải đáp đức tin & Phụ đề từng chữ (15%)",
            hint: /giải đáp|解惑|phụ đề|逐字|reels/i,
            tone: "amber",
            note: "Nâng cấp dạng âm thanh + phụ đề từng chữ thành giải đáp thắc mắc thật & đính chính hiểu lầm Kinh Thánh.",
            edgeLabel: "15% · Giải đáp & Từng chữ",
          },
          {
            title: "Nhóm 5 · Câu ngắn tương tác đo từ khoá (10%)",
            hint: /câu ngắn|短句|测词|quote/i,
            tone: "teal",
            note: "Sản xuất nhẹ chi phí thấp để đo từ khoá cảm xúc đang nóng, có bài chạy tốt chuyển ngay sang Nhóm 1–3 đào sâu.",
            edgeLabel: "10% · Câu ngắn đo từ khoá",
          },
        ];

        const specNodes = specSpecs.map((sp, i) =>
          this.store.insertNode({
            graphId: graph.id,
            kind: "group",
            title: sp.title,
            refId: findGroupByHint(sp.hint),
            x: 784,
            y: baseY + i * 240,
            w: DEFAULT_NODE_SIZE.group.w,
            h: DEFAULT_NODE_SIZE.group.h,
            config: { tone: sp.tone, note: sp.note },
            now: t0,
          }),
        );

        const editGrp = this.store.insertNode({
          graphId: graph.id,
          kind: "group",
          title: "Trung tâm · Dựng hình, lồng tiếng & ghép FFmpeg",
          refId: findGroupByHint(/dựng|剪辑|合成|video|ffmpeg/i),
          x: 1200,
          y: baseY + 420,
          w: DEFAULT_NODE_SIZE.group.w,
          h: DEFAULT_NODE_SIZE.group.h,
          config: { tone: "crimson", note: "Quản lý kho phong cảnh Mỹ/Canada, kho hoạt hình Thiên Đàng, lồng tiếng Anh & phụ đề 9:16." },
          now: t0,
        });

        const reviewGate = this.store.insertNode({
          graphId: graph.id,
          kind: "output",
          title: "Cổng duyệt thành phẩm & chọn nhánh sửa",
          x: 1584,
          y: baseY + 464,
          w: DEFAULT_NODE_SIZE.output.w,
          h: DEFAULT_NODE_SIZE.output.h,
          config: { targetType: "review_gate", note: "Xem trước thành phẩm 9:16 · Duyệt đăng bài hoặc trả lại chỉnh sửa." },
          now: t0,
        });

        const publishGrp = this.store.insertNode({
          graphId: graph.id,
          kind: "group",
          title: "Trung tâm · Đăng bài (FB / YT / TT) & dẫn vào thông công",
          refId: findGroupByHint(/đăng|发帖|publish|团契|fellowship/i),
          x: 1888,
          y: baseY + 420,
          w: DEFAULT_NODE_SIZE.group.w,
          h: DEFAULT_NODE_SIZE.group.h,
          config: { tone: "pine", note: "Đăng theo giờ Mỹ (EST 7–9am / 12–1pm / 7–9pm) · Ghim bình luận mời cầu thay · Báo bài hot để làm phần 2." },
          now: t0,
        });

        const hooksAsset = this.store.insertNode({
          graphId: graph.id,
          kind: "asset",
          title: "Kho mẫu Hook & Kịch bản Cơ Đốc (US/CA/AU/NZ)",
          x: 784,
          y: Math.max(24, baseY - 144),
          w: DEFAULT_NODE_SIZE.asset.w + 48,
          h: DEFAULT_NODE_SIZE.asset.h,
          config: {
            assetKind: "skill",
            slug: "us-christian-shortform-sop",
            content: [
              "---",
              "name: US/CA/AU/NZ Christian Short-Form SOP",
              "description: Proven hooks, 35-60s structures, and 2-tier fellowship CTAs for FB Reels, YT Shorts & TikTok",
              "---",
              "",
              "# Proven 3-Second Hooks",
              "- Life + Heaven: \"If you've been holding back tears all week, pause for 20 seconds...\"",
              "- Specific Prayer: \"A 30-second prayer for the mother crying in her car right now.\"",
              "- Real Question: \"Why does God feel completely silent when life falls apart?\"",
              "- Bible Story: \"The night Peter thought he failed Jesus forever — what happened next.\"",
              "- Myth Busting: \"3 things Christians think are in the Bible, but actually aren't.\"",
              "",
              "# Two-Tier Conversion Funnel",
              "1. End-of-video CTA (reach): \"Type 'PEACE' if you needed this reminder today.\"",
              "2. Pinned First Comment (fellowship): \"If you're carrying a heavy burden today, drop a short prayer request below or message us 'PRAY' — our small fellowship prays through every single name tonight.\"",
            ].join("\n"),
          },
          now: t0,
        });

        const scheduleAsset = this.store.insertNode({
          graphId: graph.id,
          kind: "asset",
          title: "Lịch đăng giờ Mỹ & Kịch bản ghim bình luận",
          x: 1888,
          y: Math.max(24, baseY + 256),
          w: DEFAULT_NODE_SIZE.asset.w + 48,
          h: DEFAULT_NODE_SIZE.asset.h,
          config: {
            assetKind: "prompt_template",
            slug: "us-publish-fellowship-cta",
            content: [
              "Posting Windows (US Eastern / EST):",
              "- 07:30 AM EST: Specific Morning Prayer (FB Reels)",
              "- 12:15 PM EST: Faith Q&A / Kinetic Captions (YT Shorts + TikTok)",
              "- 08:00 PM EST: Life Hook + Heaven / Testimony Story (FB Reels + YT Shorts)",
              "",
              "Trigger Sequel ('续贴') whenever a post exceeds 2x average long comments or 5+ prayer requests.",
            ].join("\n"),
          },
          now: t0,
        });

        const addEdge = (
          from: string,
          to: string,
          label: string,
          kind: WorkflowEdgeKind = "flow",
          fromPort: WorkflowPortSide = "out",
          toPort: WorkflowPortSide = "in",
          kw = "",
          tpl = "",
        ) =>
          this.store.insertEdge({
            graphId: graph.id,
            fromNodeId: from,
            fromPort,
            toNodeId: to,
            toPort,
            kind,
            label,
            triggerMode: kind === "asset" ? "manual" : "approval",
            conditionKeyword: kw,
            promptTemplate: tpl,
            maxLoops: 3,
            cooldownSec: 60,
            enabled: true,
            now: t0,
          });

        addEdge(ideaRoot.id, researchGrp.id, "Đưa ý tưởng vào phân tích");
        specNodes.forEach((sn, idx) => {
          addEdge(researchGrp.id, sn.id, specSpecs[idx]!.edgeLabel);
          addEdge(sn.id, editGrp.id, "Chuyển kịch bản & tài nguyên");
        });
        addEdge(editGrp.id, reviewGate.id, "Gửi bản dựng 9:16 duyệt");
        addEdge(reviewGate.id, publishGrp.id, "Duyệt đạt → Đăng đa nền tảng");
        addEdge(
          reviewGate.id,
          editGrp.id,
          "Chưa đạt → Trả sửa dựng/phụ đề",
          "feedback",
          "out",
          "in",
          "",
          "Chỉnh sửa thành phẩm theo góp ý sau:\n{{feedback}}\n\nBản gốc:\n{{input}}",
        );
        addEdge(
          publishGrp.id,
          researchGrp.id,
          "Phản hồi bình luận & chủ đề hot",
          "feedback",
          "out",
          "in",
          "",
          "Tổng hợp chủ đề có nhiều bình luận thật / lời xin cầu nguyện để khai thác tiếp:\n{{input}}",
        );
        addEdge(
          publishGrp.id,
          specNodes[0]!.id,
          "Tuyến làm tiếp phần 2 (续贴)",
          "feedback",
          "out",
          "in",
          "续贴",
          "Bài đăng đang nhận nhiều tương tác thật, hãy viết ngay Phần 2 cùng cảm xúc:\n{{input}}",
        );
        addEdge(hooksAsset.id, specNodes[0]!.id, "SOP & Hook", "asset", "asset_out", "asset");
        addEdge(scheduleAsset.id, publishGrp.id, "Lịch & CTA", "asset", "asset_out", "asset");
      });

      const next = this.decorateGraph(this.store.getGraph(graph.id)!);
      this.emitGraph(next);
      return next;
    }

    if (preset === "studio_pipeline") {
      this.store.tx(() => {
        const baseY = graph.nodes.length === 0 ? 192 : snapCoord(graph.nodes.reduce((m, n) => Math.max(m, n.y + n.h), 0) + 192);
        const existingGroups = this.groups.listGroups();
        const findGroupByHint = (re: RegExp) => existingGroups.find((g) => re.test(`${g.name} ${g.description}`))?.id ?? null;

        const intake = this.store.insertNode({
          graphId: graph.id,
          kind: "input",
          title: "Đầu vào ý tưởng / Đơn hàng",
          x: 48,
          y: baseY + 48,
          w: DEFAULT_NODE_SIZE.input.w,
          h: DEFAULT_NODE_SIZE.input.h,
          config: { sourceType: "manual", defaultBrief: "Chủ đề video ngắn 15 giây, chia 4 phân cảnh có lời thoại và mô tả khung hình" },
          now: t0,
        });

        const scriptGroup = this.store.insertNode({
          graphId: graph.id,
          kind: "group",
          title: "Nhóm Kịch Bản & Phân Cảnh",
          refId: findGroupByHint(/kịch bản|脚本|tham khảo|参考|script/i),
          x: 336,
          y: baseY,
          w: DEFAULT_NODE_SIZE.group.w,
          h: DEFAULT_NODE_SIZE.group.h,
          config: { tone: "sky", note: "Viết kịch bản · Tách prompt vẽ ảnh & chuyển động từng cảnh" },
          now: t0,
        });

        const imageTool = this.store.insertNode({
          graphId: graph.id,
          kind: "tool",
          title: "Phụ kiện Sinh Ảnh (Arena AI / GPT)",
          x: 704,
          y: baseY + 32,
          w: DEFAULT_NODE_SIZE.tool.w,
          h: DEFAULT_NODE_SIZE.tool.h,
          config: {
            provider: "arena_ai",
            toolMode: "image",
            baseUrl: DEFAULT_TOOL_BASE_URL.arena_ai,
            model: DEFAULT_TOOL_MODEL.arena_ai,
            aspectRatio: "9:16",
            note: "Gọi Arena AI hoặc ChatGPT Image API tạo ảnh phân cảnh",
          },
          now: t0,
        });

        const animTool = this.store.insertNode({
          graphId: graph.id,
          kind: "tool",
          title: "Phụ kiện Hoạt Hình (Colab / Flow)",
          x: 1024,
          y: baseY + 32,
          w: DEFAULT_NODE_SIZE.tool.w,
          h: DEFAULT_NODE_SIZE.tool.h,
          config: {
            provider: "colab_bridge",
            toolMode: "video",
            baseUrl: "",
            model: DEFAULT_TOOL_MODEL.colab_bridge,
            aspectRatio: "9:16",
            note: "Nối cầu nối Google Colab GPU hoặc Google Flow tạo video",
          },
          now: t0,
        });

        const composeTool = this.store.insertNode({
          graphId: graph.id,
          kind: "tool",
          title: "Ghép Thành Phẩm (FFmpeg)",
          x: 1344,
          y: baseY + 32,
          w: DEFAULT_NODE_SIZE.tool.w,
          h: DEFAULT_NODE_SIZE.tool.h,
          config: {
            provider: "ffmpeg_compose",
            toolMode: "compose",
            model: "slideshow-mp4",
            aspectRatio: "9:16",
            note: "Ghép các phân cảnh thành video MP4 xem trước",
          },
          now: t0,
        });

        const reviewGate = this.store.insertNode({
          graphId: graph.id,
          kind: "output",
          title: "Cổng Duyệt Thành Phẩm & Sửa Lỗi",
          x: 1664,
          y: baseY + 40,
          w: DEFAULT_NODE_SIZE.output.w,
          h: DEFAULT_NODE_SIZE.output.h,
          config: { targetType: "review_gate", note: "Xem trước MP4 · Duyệt đăng hoặc trả về vẽ lại ảnh / chạy lại hoạt hình" },
          now: t0,
        });

        const pubGroup = this.store.insertNode({
          graphId: graph.id,
          kind: "group",
          title: "Nhóm Đăng Bài (YT / FB)",
          refId: findGroupByHint(/đăng|发帖|publish|youtube|facebook/i),
          x: 1968,
          y: baseY,
          w: DEFAULT_NODE_SIZE.group.w,
          h: DEFAULT_NODE_SIZE.group.h,
          config: { tone: "pine", note: "Đăng bài · Theo dõi hiệu quả · Gửi phản hồi về nhóm kịch bản" },
          now: t0,
        });

        const addFlow = (from: string, to: string, label: string, kind: WorkflowEdgeKind = "flow", kw = "", tpl = "") =>
          this.store.insertEdge({
            graphId: graph.id,
            fromNodeId: from,
            fromPort: "out",
            toNodeId: to,
            toPort: "in",
            kind,
            label,
            triggerMode: "approval",
            conditionKeyword: kw,
            promptTemplate: tpl,
            maxLoops: 3,
            cooldownSec: 30,
            enabled: true,
            now: t0,
          });

        addFlow(intake.id, scriptGroup.id, "Đầu vào yêu cầu");
        addFlow(scriptGroup.id, imageTool.id, "Gửi prompt vẽ phân cảnh");
        addFlow(imageTool.id, animTool.id, "Đưa ảnh sang tạo hoạt hình");
        addFlow(animTool.id, composeTool.id, "Chuyển clip sang ghép video");
        addFlow(composeTool.id, reviewGate.id, "Đưa thành phẩm vào cổng duyệt");
        addFlow(reviewGate.id, pubGroup.id, "Duyệt đạt → Đăng bài");
        // Rework branch 1: Review Gate -> Image Tool (redraw bad frames)
        addFlow(
          reviewGate.id,
          imageTool.id,
          "Sửa lại ảnh phân cảnh",
          "feedback",
          "",
          "Cổng duyệt yêu cầu vẽ lại ảnh phân cảnh theo góp ý sau:\n{{feedback}}\n\nNội dung gốc:\n{{input}}",
        );
        // Rework branch 2: Review Gate -> Animation Tool (regenerate motion only)
        addFlow(
          reviewGate.id,
          animTool.id,
          "Chạy lại hoạt hình",
          "feedback",
          "",
          "Ảnh đạt chuẩn nhưng chuyển động cần làm lại theo góp ý sau:\n{{feedback}}\n\nNội dung gốc:\n{{input}}",
        );
        // Performance feedback loop: Publish -> Script Team
        addFlow(
          pubGroup.id,
          scriptGroup.id,
          "Phản hồi hiệu quả bài đăng",
          "feedback",
          "",
          "Dựa trên thống kê bài chạy tốt bên dưới, hãy lên kịch bản nối tiếp:\n{{input}}",
        );
      });

      const next = this.decorateGraph(this.store.getGraph(graph.id)!);
      this.emitGraph(next);
      return next;
    }

    // `"video_loop"` preset: creates a clean, ready-to-bind closed-loop blueprint underneath existing nodes.
    this.store.tx(() => {
      const baseY = graph.nodes.length === 0 ? 192 : snapCoord(graph.nodes.reduce((m, n) => Math.max(m, n.y + n.h), 0) + 192);
      const existingGroups = this.groups.listGroups();
      const findGroupByHint = (re: RegExp) => existingGroups.find((g) => re.test(`${g.name} ${g.description}`))?.id ?? null;

      const inputNode = this.store.insertNode({
        graphId: graph.id,
        kind: "input",
        title: "Cổng yêu cầu / Portal 24/7",
        x: 64,
        y: baseY + 48,
        w: DEFAULT_NODE_SIZE.input.w,
        h: DEFAULT_NODE_SIZE.input.h,
        config: { sourceType: "portal", portalServiceType: "copy" },
        now: t0,
      });

      const refGroup = this.store.insertNode({
        graphId: graph.id,
        kind: "group",
        title: "Nhóm Tham Khảo & Đề Xuất",
        refId: findGroupByHint(/tham khảo|参考|research|brief|ý tưởng/i),
        x: 368,
        y: baseY,
        w: DEFAULT_NODE_SIZE.group.w,
        h: DEFAULT_NODE_SIZE.group.h,
        config: { tone: "sky", note: "Tìm mẫu hot · Phân tích ý tưởng · Lập yêu cầu gửi nhóm Video" },
        now: t0,
      });

      const videoGroup = this.store.insertNode({
        graphId: graph.id,
        kind: "group",
        title: "Nhóm Sản Xuất Video",
        refId: findGroupByHint(/video|视频|kịch bản|dựng/i),
        x: 752,
        y: baseY,
        w: DEFAULT_NODE_SIZE.group.w,
        h: DEFAULT_NODE_SIZE.group.h,
        config: { tone: "crimson", note: "Trưởng nhóm chia việc · Tạo kịch bản & thành phẩm" },
        now: t0,
      });

      const pubGroup = this.store.insertNode({
        graphId: graph.id,
        kind: "group",
        title: "Nhóm Đăng Bài (YT / FB)",
        refId: findGroupByHint(/đăng|发帖|publish|youtube|facebook|fb/i),
        x: 1136,
        y: baseY,
        w: DEFAULT_NODE_SIZE.group.w,
        h: DEFAULT_NODE_SIZE.group.h,
        config: { tone: "pine", note: "Đăng bài · Thống kê hiệu quả · Gửi phản hồi & kích hoạt làm phần tiếp" },
        now: t0,
      });

      const outputNode = this.store.insertNode({
        graphId: graph.id,
        kind: "output",
        title: "Cổng duyệt & Lưu thành phẩm",
        x: 1520,
        y: baseY + 48,
        w: DEFAULT_NODE_SIZE.output.w,
        h: DEFAULT_NODE_SIZE.output.h,
        config: { targetType: "review_gate" },
        now: t0,
      });

      const skillNode = this.store.insertNode({
        graphId: graph.id,
        kind: "asset",
        title: "Kho Skill & Chuẩn Video",
        x: 784,
        y: Math.max(32, baseY - 160),
        w: DEFAULT_NODE_SIZE.asset.w,
        h: DEFAULT_NODE_SIZE.asset.h,
        config: {
          assetKind: "skill",
          slug: "video-production-sop",
          content: "---\nname: Video Production SOP\ndescription: Script structure, 3s hook and publishing guidelines\n---\n\n# Production SOP\n",
        },
        now: t0,
      });

      const refDirNode = this.store.insertNode({
        graphId: graph.id,
        kind: "asset",
        title: "Thư mục tham khảo nội bộ",
        x: 400,
        y: Math.max(32, baseY - 160),
        w: DEFAULT_NODE_SIZE.asset.w,
        h: DEFAULT_NODE_SIZE.asset.h,
        config: { assetKind: "local_dir", localPath: "" },
        now: t0,
      });

      // Forward edges
      this.store.insertEdge({
        graphId: graph.id,
        fromNodeId: inputNode.id,
        fromPort: "out",
        toNodeId: refGroup.id,
        toPort: "in",
        kind: "flow",
        label: "Đầu vào yêu cầu",
        triggerMode: "approval",
        conditionKeyword: "",
        promptTemplate: "",
        maxLoops: 3,
        cooldownSec: 60,
        enabled: true,
        now: t0,
      });
      this.store.insertEdge({
        graphId: graph.id,
        fromNodeId: refGroup.id,
        fromPort: "out",
        toNodeId: videoGroup.id,
        toPort: "in",
        kind: "flow",
        label: "Giao yêu cầu sản xuất",
        triggerMode: "approval",
        conditionKeyword: "",
        promptTemplate: "",
        maxLoops: 3,
        cooldownSec: 60,
        enabled: true,
        now: t0,
      });
      this.store.insertEdge({
        graphId: graph.id,
        fromNodeId: videoGroup.id,
        fromPort: "out",
        toNodeId: pubGroup.id,
        toPort: "in",
        kind: "flow",
        label: "Chuyển thành phẩm đăng bài",
        triggerMode: "approval",
        conditionKeyword: "",
        promptTemplate: "",
        maxLoops: 3,
        cooldownSec: 60,
        enabled: true,
        now: t0,
      });
      this.store.insertEdge({
        graphId: graph.id,
        fromNodeId: pubGroup.id,
        fromPort: "out",
        toNodeId: outputNode.id,
        toPort: "in",
        kind: "flow",
        label: "Báo cáo & xuất cổng",
        triggerMode: "approval",
        conditionKeyword: "",
        promptTemplate: "",
        maxLoops: 3,
        cooldownSec: 60,
        enabled: true,
        now: t0,
      });

      // Feedback loop 1: Publishing Team -> Research/Reference Team (performance analytics loop)
      this.store.insertEdge({
        graphId: graph.id,
        fromNodeId: pubGroup.id,
        fromPort: "out",
        toNodeId: refGroup.id,
        toPort: "in",
        kind: "feedback",
        label: "Phản hồi hiệu quả bài đăng",
        triggerMode: "approval",
        conditionKeyword: "",
        promptTemplate: "Dựa trên thống kê bài chạy tốt bên dưới, hãy tìm thêm tham khảo cùng hướng:\n{{input}}",
        maxLoops: 3,
        cooldownSec: 300,
        enabled: true,
        now: t0,
      });

      // Feedback loop 2: Publishing Team -> Video Team directly (Sequel / Continuation wire "续贴")
      this.store.insertEdge({
        graphId: graph.id,
        fromNodeId: pubGroup.id,
        fromPort: "out",
        toNodeId: videoGroup.id,
        toPort: "in",
        kind: "feedback",
        label: "Tuyến làm tiếp phần sau",
        triggerMode: "approval",
        conditionKeyword: "续贴",
        promptTemplate: "Bài này đang chạy rất tốt, hãy sản xuất ngay phần tiếp theo theo hướng dẫn:\n{{input}}",
        maxLoops: 3,
        cooldownSec: 120,
        enabled: true,
        now: t0,
      });

      // Asset mount wires
      this.store.insertEdge({
        graphId: graph.id,
        fromNodeId: skillNode.id,
        fromPort: "asset_out",
        toNodeId: videoGroup.id,
        toPort: "asset",
        kind: "asset",
        label: "Skill",
        triggerMode: "manual",
        conditionKeyword: "",
        promptTemplate: "",
        maxLoops: 1,
        cooldownSec: 0,
        enabled: true,
        now: t0,
      });
      this.store.insertEdge({
        graphId: graph.id,
        fromNodeId: refDirNode.id,
        fromPort: "asset_out",
        toNodeId: refGroup.id,
        toPort: "asset",
        kind: "asset",
        label: "Tham khảo",
        triggerMode: "manual",
        conditionKeyword: "",
        promptTemplate: "",
        maxLoops: 1,
        cooldownSec: 0,
        enabled: true,
        now: t0,
      });
    });

    const next = this.store.getGraph(graph.id)!;
    this.emitGraph(next);
    return next;
  }

  /**
   * Imports a laid-out Mind-Map tree (from XMind / FreeMind / OPML / Markdown / JSON) into `graphId`
   * as editable, wireable `idea` cards in one atomic transaction.
   */
  importMindMapTree(input: {
    graphId?: string;
    plans: readonly LayoutNodePlan[];
  }): { createdNodes: WorkflowNode[]; createdEdges: WorkflowEdge[]; graph: WorkflowGraph } {
    const graphId = input.graphId || DEFAULT_WORKFLOW_GRAPH_ID;
    const existing = this.getGraph(graphId);
    if (!input.plans || input.plans.length === 0) {
      throw new CommandError("Tệp sơ đồ tư duy không có nhánh nào để nhập", "validation");
    }
    const capped = input.plans.slice(0, 200);
    let maxExistingY = 0;
    for (const n of existing.nodes) {
      if (n.y + n.h > maxExistingY) maxExistingY = n.y + n.h;
    }
    const minPlanY = Math.min(...capped.map((p) => p.y));
    const offsetY = existing.nodes.length > 0 && minPlanY < maxExistingY + 48 ? snapCoord(maxExistingY + 72 - minPlanY) : 0;

    const now = this.now();
    const createdNodes: WorkflowNode[] = [];
    const createdEdges: WorkflowEdge[] = [];
    const idMap = new Map<string, string>();

    this.store.tx(() => {
      for (const p of capped) {
        const cfg = sanitizeNodeConfig("idea", {
          note: p.note,
          ideaColor: p.ideaColor,
          ideaStage: "spark",
          ...(p.sourceUrl ? { sourceUrl: p.sourceUrl } : {}),
          ...(p.attachments && p.attachments.length > 0 ? { attachments: p.attachments } : {}),
        });
        const node = this.store.insertNode({
          graphId,
          kind: "idea",
          title: sanitizeNodeTitle(p.title, "Ý tưởng mới"),
          x: Math.max(24, snapCoord(p.x)),
          y: Math.max(24, snapCoord(p.y + offsetY)),
          w: p.w || DEFAULT_NODE_SIZE.idea.w,
          h: p.h || DEFAULT_NODE_SIZE.idea.h,
          config: cfg,
          now,
        });
        idMap.set(p.tempId, node.id);
        createdNodes.push(node);
      }

      for (const p of capped) {
        if (!p.parentTempId) continue;
        const fromId = idMap.get(p.parentTempId);
        const toId = idMap.get(p.tempId);
        if (!fromId || !toId) continue;
        const edge = this.store.insertEdge({
          graphId,
          fromNodeId: fromId,
          fromPort: "out",
          toNodeId: toId,
          toPort: "in",
          kind: "flow",
          label: "",
          triggerMode: "manual",
          conditionKeyword: "",
          promptTemplate: "{{input}}",
          maxLoops: WORKFLOW_DEFAULT_MAX_LOOPS,
          cooldownSec: WORKFLOW_DEFAULT_COOLDOWN_SEC,
          enabled: true,
          now,
        });
        createdEdges.push(edge);
      }
    });

    const graph = this.store.getGraph(graphId)!;
    this.emitGraph(graph);
    return { createdNodes, createdEdges, graph: this.decorateGraph(graph) };
  }
}

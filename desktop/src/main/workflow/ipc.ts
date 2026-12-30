import fs from "node:fs";
import path from "node:path";
import {
  arrangeBoardMasonry,
  buildMindMapPackManifest,
  DEFAULT_WORKFLOW_GRAPH_ID,
  docToHtml,
  docToMarkdown,
  exportMindMapToJson,
  exportMindMapToMarkdown,
  exportMindMapToOpml,
  isBrowserComponentNode,
  layoutMindMapTree,
  parseFreeMindXml,
  parseMarkdownMindMap,
  parseMindMapPackManifest,
  parseNewMuseMindMapJson,
  parseOpmlXml,
  parseXMindContentJson,
  resolveBrowserSlotId,
  safeExternalHttpUrl,
  tableToCsv,
  type ParsedMindMapImport,
  type WorkflowEdgeKind,
  type WorkflowIdeaColor,
  type WorkflowIdeaStage,
  type WorkflowNodeAttachment,
  type WorkflowNodeKind,
  type WorkflowPortSide,
  type WorkflowPreset,
  type WorkflowTriggerMode,
  type WorkflowViewport,
} from "../../shared/workflow";
import { CommandError } from "../commandError";
import type { Services } from "../services";
import { makeZip, readZip } from "../zip";
import type { BrowserBridge } from "./browserBridge";
import type { WorkflowEngine } from "./engine";
import type { WorkflowService } from "./service";

const IMAGE_PACK_EXT = new Set([".png", ".jpg", ".jpeg", ".webp"]);
const MAX_URL_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_MINDMAP_FILE_BYTES = 25 * 1024 * 1024;

function isPrivateOrLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1" || h.endsWith(".local") || h.endsWith(".internal")) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^169\.254\./.test(h) || /^192\.168\./.test(h)) return true;
  const m172 = /^172\.(\d+)\./.exec(h);
  if (m172 && Number(m172[1]) >= 16 && Number(m172[1]) <= 31) return true;
  return false;
}

function safePublicHttpsUrl(raw: string): string | null {
  const safe = safeExternalHttpUrl(raw);
  if (!safe) return null;
  try {
    const u = new URL(safe);
    if (u.protocol !== "https:") return null;
    if (isPrivateOrLocalHost(u.hostname)) return null;
    return u.toString();
  } catch {
    return null;
  }
}

function extractMetaImageAndTitle(html: string, baseUrl: string): { imageUrl: string | null; pageTitle: string | null } {
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  const pageTitle = titleMatch ? titleMatch[1]!.replace(/\s+/g, " ").trim().slice(0, 140) || null : null;
  const patterns = [
    /<meta[^>]+(?:property|name)\s*=\s*["'](?:og:image|og:image:secure_url|twitter:image)["'][^>]+content\s*=\s*["']([^"']+)["']/i,
    /<meta[^>]+content\s*=\s*["']([^"']+)["'][^>]+(?:property|name)\s*=\s*["'](?:og:image|og:image:secure_url|twitter:image)["']/i,
  ];
  for (const re of patterns) {
    const m = re.exec(html);
    if (m?.[1]) {
      try {
        const resolved = new URL(m[1].replace(/&amp;/g, "&"), baseUrl).toString();
        const checked = safePublicHttpsUrl(resolved);
        if (checked) return { imageUrl: checked, pageTitle };
      } catch {
        /* ignore invalid og:image */
      }
    }
  }
  return { imageUrl: null, pageTitle };
}

export interface WorkflowShell {
  pickDirectory(): Promise<string | null>;
  openFileDialog(kind: "batch" | "image" | "proxy" | "chat" | "employee" | "kdbx" | "keyfile" | "backup"): Promise<string | null>;
  pickFilesDialog?(kind: "mindmap" | "images" | "pack"): Promise<string[]>;
  saveFileDialog?(defaultName: string, ext: "csv" | "zip" | "md" | "opml" | "json" | "html" | "doc"): Promise<string | null>;
  pickExecutable?(): Promise<string | null>;
}

export class WorkflowIpc {
  constructor(
    private readonly workflow: WorkflowService | null | undefined,
    private readonly engine: WorkflowEngine | null | undefined,
    private readonly sh: WorkflowShell,
    private readonly browsers?: BrowserBridge | null,
    private readonly services?: Services | null,
    private readonly fetchImpl?: typeof fetch,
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

      // Build 6.9 (v1.0.14) — Visual Mind-Map Media Ingestion & External Mind-Map Import/Export
      case "workflow.ingestUrlImage": {
        const rawUrl = String(a.url ?? "").trim();
        const safeUrl = safePublicHttpsUrl(rawUrl);
        if (!safeUrl) {
          throw new CommandError("Chỉ hỗ trợ tải ảnh xem trước từ liên kết HTTPS công khai", "validation");
        }
        if (!this.services) {
          return { refId: null, name: null, mime: null, url: null, sourceUrl: safeUrl, pageTitle: null };
        }
        const fetcher = this.fetchImpl ?? globalThis.fetch;
        const fetchWithTimeout = async (target: string): Promise<Response> => {
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 10_000);
          try {
            return await fetcher(target, {
              signal: ac.signal,
              headers: { "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36" },
            });
          } finally {
            clearTimeout(timer);
          }
        };
        const readCappedBytes = async (res: Response): Promise<Uint8Array> => {
          const ab = await res.arrayBuffer();
          if (ab.byteLength > MAX_URL_IMAGE_BYTES) throw new CommandError("Ảnh tải từ mạng lớn hơn 12 MB", "limit");
          return new Uint8Array(ab);
        };
        try {
          const res = await fetchWithTimeout(safeUrl);
          if (!res.ok) return { refId: null, name: null, mime: null, url: null, sourceUrl: safeUrl, pageTitle: null };
          const ctype = (res.headers.get("content-type") || "").toLowerCase();
          if (ctype.startsWith("image/")) {
            const bytes = await readCappedBytes(res);
            const baseName = path.basename(new URL(safeUrl).pathname) || "web-image.png";
            const ref = await this.services.addReferenceBytes(bytes, baseName);
            return { refId: ref.id, name: ref.name, mime: ref.mime, url: ref.url, sourceUrl: safeUrl, pageTitle: null };
          }
          if (ctype.includes("text/html")) {
            const html = (await res.text()).slice(0, 260_000);
            const { imageUrl, pageTitle } = extractMetaImageAndTitle(html, safeUrl);
            if (!imageUrl) {
              return { refId: null, name: null, mime: null, url: null, sourceUrl: safeUrl, pageTitle };
            }
            const imgRes = await fetchWithTimeout(imageUrl);
            if (!imgRes.ok) {
              return { refId: null, name: null, mime: null, url: null, sourceUrl: safeUrl, pageTitle };
            }
            const bytes = await readCappedBytes(imgRes);
            const baseName = path.basename(new URL(imageUrl).pathname) || "preview.jpg";
            const ref = await this.services.addReferenceBytes(bytes, baseName);
            return { refId: ref.id, name: ref.name, mime: ref.mime, url: ref.url, sourceUrl: safeUrl, pageTitle };
          }
          return { refId: null, name: null, mime: null, url: null, sourceUrl: safeUrl, pageTitle: null };
        } catch {
          return { refId: null, name: null, mime: null, url: null, sourceUrl: safeUrl, pageTitle: null };
        }
      }

      case "workflow.pickImagePack": {
        if (!this.services) throw new CommandError("Dịch vụ lưu tệp chưa sẵn sàng", "unavailable");
        const mode = a.mode === "folder" ? "folder" : "files";
        const filePaths: string[] = [];
        let label = "";
        if (mode === "folder") {
          const dir = await this.sh.pickDirectory();
          if (!dir) return null;
          label = path.basename(dir) || dir;
          const entries = fs.readdirSync(dir, { withFileTypes: true });
          for (const ent of entries) {
            if (!ent.isFile()) continue;
            if (!IMAGE_PACK_EXT.has(path.extname(ent.name).toLowerCase())) continue;
            filePaths.push(path.join(dir, ent.name));
            if (filePaths.length >= 60) break;
          }
        } else {
          const picked = this.sh.pickFilesDialog
            ? await this.sh.pickFilesDialog("images")
            : (() => {
                return this.sh.openFileDialog("image").then((p) => (p ? [p] : []));
              })();
          const resolved = await picked;
          if (!resolved.length) return null;
          filePaths.push(...resolved.slice(0, 60));
          label = resolved.length === 1 ? path.basename(resolved[0]!, path.extname(resolved[0]!)) : `${path.basename(path.dirname(resolved[0]!))} (${resolved.length})`;
        }
        const attachments: (WorkflowNodeAttachment & { width?: number; height?: number })[] = [];
        for (const fp of filePaths) {
          try {
            const ref = await this.services.addReferencePath(fp);
            attachments.push({ refId: ref.id, name: ref.name, mime: ref.mime, width: ref.width, height: ref.height });
          } catch {
            /* skip unreadable or oversized file */
          }
        }
        return { label, attachments };
      }

      case "workflow.importMindMap": {
        const mode = a.mode === "text" ? "text" : "file";
        let parsed: ParsedMindMapImport;
        let zipResourceMap = new Map<string, Uint8Array>();

        if (mode === "text") {
          const text = String(a.text ?? "").trim();
          if (!text) throw new CommandError("Nhập nội dung sơ đồ tư duy cần nhập", "validation");
          if (text.startsWith("{") || text.startsWith("[")) {
            parsed = parseNewMuseMindMapJson(text);
          } else if (/<opml\b/i.test(text)) {
            parsed = parseOpmlXml(text);
          } else if (/<map\b/i.test(text) && /<node\b/i.test(text)) {
            parsed = parseFreeMindXml(text);
          } else {
            parsed = parseMarkdownMindMap(text);
          }
        } else {
          const picked = this.sh.pickFilesDialog ? await this.sh.pickFilesDialog("mindmap") : [];
          const filePath = picked[0];
          if (!filePath) return null;
          const st = fs.statSync(filePath);
          if (st.size > MAX_MINDMAP_FILE_BYTES) {
            throw new CommandError("Tệp sơ đồ tư duy lớn hơn 25 MB", "limit");
          }
          const ext = path.extname(filePath).toLowerCase();
          if (ext === ".xmind") {
            const zipBytes = fs.readFileSync(filePath);
            const entries = readZip(zipBytes, {
              maxEntries: 500,
              maxFileBytes: 15 * 1024 * 1024,
              maxTotalBytes: 60 * 1024 * 1024,
            });
            const contentJson = entries.find((e) => !e.dir && e.name.toLowerCase() === "content.json");
            if (!contentJson) {
              throw new CommandError("Không tìm thấy content.json bên trong tệp XMind (hãy lưu bằng XMind 2020+ hoặc xuất sang OPML / Markdown)", "invalid");
            }
            parsed = parseXMindContentJson(Buffer.from(contentJson.data).toString("utf8"));
            for (const ent of entries) {
              if (!ent.dir && IMAGE_PACK_EXT.has(path.extname(ent.name).toLowerCase())) {
                zipResourceMap.set(ent.name.replace(/^\/+/, "").toLowerCase(), ent.data);
              }
            }
          } else {
            const rawText = fs.readFileSync(filePath, "utf8");
            if (ext === ".mm") parsed = parseFreeMindXml(rawText);
            else if (ext === ".opml") parsed = parseOpmlXml(rawText);
            else if (ext === ".json") parsed = parseNewMuseMindMapJson(rawText);
            else parsed = parseMarkdownMindMap(rawText);
          }
        }

        const plans = layoutMindMapTree(
          parsed.roots,
          typeof a.startX === "number" ? a.startX : 96,
          typeof a.startY === "number" ? a.startY : 96,
        );
        let imageCount = 0;
        if (this.services && zipResourceMap.size > 0) {
          for (const plan of plans) {
            if (!plan.archiveImagePaths?.length) continue;
            const atts: WorkflowNodeAttachment[] = [...(plan.attachments ?? [])];
            for (const rel of plan.archiveImagePaths) {
              const bytes = zipResourceMap.get(rel.toLowerCase());
              if (!bytes) continue;
              try {
                const ref = await this.services.addReferenceBytes(bytes, path.basename(rel));
                atts.push({ refId: ref.id, name: ref.name, mime: ref.mime });
                imageCount++;
              } catch {
                /* skip invalid embedded image */
              }
            }
            plan.attachments = atts;
          }
        }
        let targetGraphId = graphId;
        let createdGraphId: string | null = null;
        if (a.asNewProject === true) {
          const fresh = w.createGraph({ name: parsed.title || "Imported Project", description: "" });
          // Remove default starter intake node so the imported project starts clean
          if (fresh.nodes.length > 0) {
            w.deleteNodes(fresh.id, fresh.nodes.map((n) => n.id));
          }
          targetGraphId = fresh.id;
          createdGraphId = fresh.id;
        }
        const res = w.importMindMapTree({ graphId: targetGraphId, plans });
        return {
          format: parsed.format,
          title: parsed.title,
          nodeCount: res.createdNodes.length,
          edgeCount: res.createdEdges.length,
          imageCount,
          createdGraphId,
          rootNodeIds: res.createdNodes.filter((_n, idx) => plans[idx]?.parentTempId === null).map((n) => n.id),
        };
      }

      case "workflow.exportMindMap": {
        const format = a.format === "opml" ? "opml" : a.format === "json" ? "json" : "md";
        const graph = w.getGraph(graphId);
        const content =
          format === "opml"
            ? exportMindMapToOpml(graph)
            : format === "json"
              ? exportMindMapToJson(graph)
              : exportMindMapToMarkdown(graph);
        const base = graph.name.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-").trim() || "mindmap";
        if (!this.sh.saveFileDialog) {
          return { saved: false, path: null, content };
        }
        const dest = await this.sh.saveFileDialog(`${base}.${format}`, format);
        if (!dest) return { saved: false, path: null };
        fs.writeFileSync(dest, content, "utf8");
        return { saved: true, path: dest };
      }

      case "workflow.exportPack": {
        const graph = w.getGraph(graphId);
        const wantedIds = Array.isArray(a.nodeIds) && a.nodeIds.length > 0 ? new Set(a.nodeIds.map(String)) : null;
        const targetNodes = wantedIds ? graph.nodes.filter((n) => wantedIds.has(n.id)) : graph.nodes;
        const targetEdges = graph.edges.filter((e) => !wantedIds || (wantedIds.has(e.fromNodeId) && wantedIds.has(e.toNodeId)));
        const packName = (typeof a.packName === "string" && a.packName.trim()) || graph.name || "mindmap-pack";
        const zipEntries: { name: string; data: Uint8Array }[] = [];
        const addedMedia = new Map<string, string>();
        let mediaSeq = 0;

        const manifest = buildMindMapPackManifest(packName, targetNodes, targetEdges, (refId, fileName) => {
          if (addedMedia.has(refId)) return addedMedia.get(refId)!;
          const ref = this.services?.getReference(refId);
          if (!ref || !ref.path || !fs.existsSync(ref.path)) return null;
          try {
            const bytes = fs.readFileSync(ref.path);
            const ext = path.extname(fileName || ref.path) || ".png";
            const archivePath = `media/img_${++mediaSeq}${ext.toLowerCase()}`;
            zipEntries.push({ name: archivePath, data: bytes });
            addedMedia.set(refId, archivePath);
            return archivePath;
          } catch {
            return null;
          }
        });

        if (manifest.nodes.length === 0) {
          throw new CommandError("当前没有可打包的灵感卡、图片或表格节点", "validation");
        }
        zipEntries.unshift({
          name: "pack.json",
          data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8"),
        });

        const safeBase = packName.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-").trim() || "mindmap-pack";
        if (!this.sh.saveFileDialog) return { saved: false, path: null, nodeCount: manifest.nodes.length, imageCount: addedMedia.size };
        const dest = await this.sh.saveFileDialog(`${safeBase}.nmpack.zip`, "zip");
        if (!dest) return { saved: false, path: null };
        const zipBuf = makeZip(zipEntries);
        fs.writeFileSync(dest, zipBuf);
        return { saved: true, path: dest, nodeCount: manifest.nodes.length, imageCount: addedMedia.size };
      }

      case "workflow.importPack": {
        const mode = a.mode === "folder" ? "folder" : "pack";
        const startX = typeof a.startX === "number" ? a.startX : 120;
        const startY = typeof a.startY === "number" ? a.startY : 120;

        if (mode === "folder") {
          const dirPath = await this.sh.pickDirectory();
          if (!dirPath) return { canceled: true };
          const entries = fs
            .readdirSync(dirPath, { withFileTypes: true })
            .filter((e) => e.isFile() && IMAGE_PACK_EXT.has(path.extname(e.name).toLowerCase()))
            .sort((x, y) => x.name.localeCompare(y.name))
            .slice(0, 60);
          if (entries.length === 0) {
            throw new CommandError("所选文件夹内没有 PNG / JPG / WebP 图片文件", "validation");
          }
          const boardImages: { id: string; refId: string; name: string; mime: string; x: number; y: number; w: number; h: number; z: number }[] = [];
          if (this.services) {
            for (const entry of entries) {
              try {
                const ref = await this.services.addReferencePath(path.join(dirPath, entry.name));
                const aspect = ref.width > 0 && ref.height > 0 ? ref.height / ref.width : 0.75;
                boardImages.push({
                  id: `bimg_${boardImages.length + 1}`,
                  refId: ref.id,
                  name: ref.name,
                  mime: ref.mime,
                  x: 48,
                  y: 48,
                  w: 280,
                  h: Math.max(120, Math.min(520, Math.round(280 * aspect))),
                  z: boardImages.length + 1,
                });
              } catch {
                /* skip unreadable image */
              }
            }
          }
          const folderTitle = path.basename(dirPath) || "PureRef Board";
          const arranged = arrangeBoardMasonry({
            bg: "dark",
            viewport: { x: 60, y: 40, zoom: 0.85 },
            images: boardImages,
            notes: [],
            sections: [],
          });
          const created = w.createNode({
            graphId,
            kind: "board",
            title: folderTitle,
            x: startX,
            y: startY,
            w: 300,
            h: 214,
            config: {
              note: `PureRef board imported from folder (${boardImages.length} images)`,
              boardData: arranged,
            },
          });
          return { canceled: false, mode: "folder", name: folderTitle, nodeCount: 1, imageCount: boardImages.length, nodeIds: [created.node.id] };
        }

        // Open standalone `.nmpack.zip` inspiration pack
        if (!this.sh.pickFilesDialog) throw new CommandError("无法打开文件选择框", "unavailable");
        const files = await this.sh.pickFilesDialog("pack");
        const filePath = files[0];
        if (!filePath) return { canceled: true };
        const st = fs.statSync(filePath);
        if (st.size > 120 * 1024 * 1024) throw new CommandError("灵感包体积超过 120 MB 上限", "validation");
        const zipEntries = readZip(fs.readFileSync(filePath), {
          maxEntries: 500,
          maxFileBytes: 40 * 1024 * 1024,
          maxTotalBytes: 120 * 1024 * 1024,
        });
        const packEntry = zipEntries.find((e) => !e.dir && e.name.replace(/^\/+/, "").toLowerCase() === "pack.json");
        if (!packEntry) throw new CommandError("所选 ZIP 不是有效的 New-muse 灵感包（缺少 pack.json）", "validation");

        const manifest = parseMindMapPackManifest(Buffer.from(packEntry.data).toString("utf8"));
        const mediaMap = new Map<string, Uint8Array>();
        for (const ent of zipEntries) {
          if (!ent.dir) mediaMap.set(ent.name.replace(/^\/+/, "").toLowerCase(), ent.data);
        }

        let targetGraphId = graphId;
        let createdGraphId: string | null = null;
        if (a.asNewProject === true) {
          const fresh = w.createGraph({ name: manifest.name || "Imported Pack", description: "" });
          if (fresh.nodes.length > 0) {
            w.deleteNodes(fresh.id, fresh.nodes.map((n) => n.id));
          }
          targetGraphId = fresh.id;
          createdGraphId = fresh.id;
        }

        const tempToReal = new Map<string, string>();
        let imageCount = 0;
        const createdIds: string[] = [];

        for (const pn of manifest.nodes) {
          const attachments: WorkflowNodeAttachment[] = [];
          if (this.services && pn.mediaFiles?.length) {
            for (const mf of pn.mediaFiles) {
              const bytes = mediaMap.get(mf.archivePath.toLowerCase());
              if (!bytes) continue;
              try {
                const ref = await this.services.addReferenceBytes(bytes, mf.name);
                attachments.push({ refId: ref.id, name: ref.name, mime: ref.mime, ...(mf.sourceUrl ? { sourceUrl: mf.sourceUrl } : {}) });
                imageCount++;
              } catch {
                /* skip corrupt image */
              }
            }
          }
          let restoredBoardData = pn.boardData;
          if (pn.kind === "board" && pn.boardData && this.services && pn.boardImageArchiveMap) {
            const nextImages = [];
            for (const bimg of pn.boardData.images) {
              const arch = pn.boardImageArchiveMap[bimg.id];
              const bytes = arch ? mediaMap.get(arch.toLowerCase()) : undefined;
              if (bytes) {
                try {
                  const ref = await this.services.addReferenceBytes(bytes, bimg.name);
                  nextImages.push({ ...bimg, refId: ref.id, name: ref.name, mime: ref.mime });
                  imageCount++;
                  continue;
                } catch {
                  /* skip corrupt image */
                }
              }
            }
            restoredBoardData = { ...pn.boardData, images: nextImages };
          }
          const created = w.createNode({
            graphId: targetGraphId,
            kind: pn.kind,
            title: pn.title,
            x: (createdGraphId ? 80 : startX) + pn.x,
            y: (createdGraphId ? 80 : startY) + pn.y,
            w: pn.w,
            h: pn.h,
            config: {
              ...(pn.note ? { note: pn.note } : {}),
              ...(pn.content ? { content: pn.content } : {}),
              ...(pn.ideaColor ? { ideaColor: pn.ideaColor } : {}),
              ...(pn.ideaStage ? { ideaStage: pn.ideaStage } : {}),
              ...(pn.stickyMode ? { stickyMode: true } : {}),
              ...(pn.sourceUrl ? { sourceUrl: pn.sourceUrl } : {}),
              ...(pn.tableData ? { tableData: pn.tableData } : {}),
              ...(pn.docData ? { docData: pn.docData } : {}),
              ...(restoredBoardData ? { boardData: restoredBoardData } : {}),
              ...(attachments.length > 0 ? { attachments } : {}),
            },
          });
          tempToReal.set(pn.tempId, created.node.id);
          createdIds.push(created.node.id);
        }

        let edgeCount = 0;
        for (const pe of manifest.edges) {
          const fromNodeId = tempToReal.get(pe.fromTempId);
          const toNodeId = tempToReal.get(pe.toTempId);
          if (!fromNodeId || !toNodeId) continue;
          try {
            w.createEdge({
              graphId: targetGraphId,
              fromNodeId,
              fromPort: pe.fromPort,
              toNodeId,
              toPort: pe.toPort,
              kind: pe.kind,
              label: pe.label,
            });
            edgeCount++;
          } catch {
            /* skip incompatible edge */
          }
        }
        return {
          canceled: false,
          mode: "pack",
          name: manifest.name,
          nodeCount: createdIds.length,
          edgeCount,
          imageCount,
          createdGraphId,
          nodeIds: createdIds,
        };
      }

      case "workflow.exportTableCsv": {
        const graph = w.getGraph(graphId);
        const node = graph.nodes.find((n) => n.id === String(a.nodeId));
        if (!node || node.kind !== "table" || !node.config.tableData) {
          throw new CommandError("找不到目标表格节点", "not_found");
        }
        const csv = tableToCsv(node.config.tableData, true);
        const safeBase = node.title.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-").trim() || "table";
        if (!this.sh.saveFileDialog) return { saved: false, path: null, csv };
        const dest = await this.sh.saveFileDialog(`${safeBase}.csv`, "csv");
        if (!dest) return { saved: false, path: null };
        fs.writeFileSync(dest, csv, "utf8");
        return { saved: true, path: dest };
      }

      case "workflow.exportDoc": {
        const graph = w.getGraph(graphId);
        const node = graph.nodes.find((n) => n.id === String(a.nodeId));
        if (!node || node.kind !== "doc" || !node.config.docData) {
          throw new CommandError("找不到目标文档节点", "not_found");
        }
        const fmt = a.format === "md" ? "md" : a.format === "html" ? "html" : "doc";
        const content = fmt === "md" ? docToMarkdown(node.title, node.config.docData) : docToHtml(node.title, node.config.docData);
        const safeBase = node.title.replace(/[<>:"/\\|?*\u0000-\u001f]+/g, "-").trim() || "document";
        if (!this.sh.saveFileDialog) return { saved: false, path: null, content };
        const dest = await this.sh.saveFileDialog(`${safeBase}.${fmt}`, fmt);
        if (!dest) return { saved: false, path: null };
        fs.writeFileSync(dest, (fmt === "md" ? "" : "\uFEFF") + content, "utf8");
        return { saved: true, path: dest };
      }

      case "workflow.spawnSpokenOutline": {
        return w.spawnSpokenOutline({
          graphId,
          parentNodeId: a.parentNodeId === null || typeof a.parentNodeId === "string" ? (a.parentNodeId as string | null) : undefined,
          text: String(a.text ?? ""),
          stickyMode: Boolean(a.stickyMode),
          ideaColor: typeof a.ideaColor === "string" ? (a.ideaColor as WorkflowIdeaColor) : undefined,
          startX: typeof a.startX === "number" ? a.startX : undefined,
          startY: typeof a.startY === "number" ? a.startY : undefined,
        });
      }
    }
    throw new CommandError("Lệnh không hợp lệ", "unknown_command");
  }
}

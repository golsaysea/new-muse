import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildMindMapPackManifest,
  computeIdeaDepthMap,
  defaultDocData,
  docToHtml,
  docToMarkdown,
  exportMindMapToMarkdown,
  layoutIdeaHierarchy,
  parseMindMapPackManifest,
  parseSpokenTextToOutline,
  sanitizeDocData,
  sanitizeNodeConfig,
  tableToTsv,
  type WorkflowEdge,
  type WorkflowNode,
} from "../src/shared/workflow";
import { SETTINGS_VALIDATORS } from "../src/shared/ipc";

function makeNode(id: string, kind: WorkflowNode["kind"], title: string, x = 80, y = 80, config: WorkflowNode["config"] = {}): WorkflowNode {
  return {
    id,
    graphId: "wg_test",
    kind,
    title,
    refId: null,
    parentNodeId: null,
    x,
    y,
    w: 240,
    h: 128,
    config,
    createdAt: 1,
    updatedAt: 1,
    rev: 1,
  };
}

function makeEdge(id: string, fromNodeId: string, toNodeId: string): WorkflowEdge {
  return {
    id,
    graphId: "wg_test",
    fromNodeId,
    fromPort: "out",
    toNodeId,
    toPort: "in",
    kind: "flow",
    label: "",
    triggerMode: "manual",
    conditionKeyword: "",
    promptTemplate: "",
    maxLoops: 1,
    cooldownSec: 0,
    enabled: true,
    createdAt: 1,
    updatedAt: 1,
    rev: 1,
  };
}

describe("v1.0.23 Icons, Theme, Voice Hierarchy, Google Docs/Sheets & Project Pack", () => {
  it("ships a Windows-standard hybrid icon.ico (DIB frames for <256px, PNG for 256px) and all 6 Inno Setup wizard BMPs", () => {
    const icoPath = path.resolve(__dirname, "../resources/icon.ico");
    const buf = fs.readFileSync(icoPath);
    expect(buf.readUInt16LE(0)).toBe(0);
    expect(buf.readUInt16LE(2)).toBe(1);
    const count = buf.readUInt16LE(4);
    expect(count).toBeGreaterThanOrEqual(6);

    for (let i = 0; i < count; i++) {
      const o = 6 + i * 16;
      const w = buf[o] || 256;
      const off = buf.readUInt32LE(o + 12);
      const sig = buf.subarray(off, off + 4).toString("hex");
      if (w < 256) {
        // BITMAPINFOHEADER starts with biSize = 40 (0x28000000) — never raw PNG for small Windows icons!
        expect(buf.readUInt32LE(off)).toBe(40);
      } else {
        expect(sig).toBe("89504e47");
      }
    }

    const installerDir = path.resolve(__dirname, "../installer");
    for (const bmp of [
      "wizard-100.bmp",
      "wizard-150.bmp",
      "wizard-200.bmp",
      "wizard-small-100.bmp",
      "wizard-small-150.bmp",
      "wizard-small-200.bmp",
    ]) {
      const p = path.join(installerDir, bmp);
      expect(fs.existsSync(p), `Missing ${bmp}`).toBe(true);
      const hdr = fs.readFileSync(p).subarray(0, 2).toString("ascii");
      expect(hdr).toBe("BM");
    }
  });

  it("validates themeMode setting across system, light, and dark", () => {
    expect(SETTINGS_VALIDATORS.themeMode.safeParse("system").success).toBe(true);
    expect(SETTINGS_VALIDATORS.themeMode.safeParse("light").success).toBe(true);
    expect(SETTINGS_VALIDATORS.themeMode.safeParse("dark").success).toBe(true);
    expect(SETTINGS_VALIDATORS.themeMode.safeParse("neon").success).toBe(false);
  });

  it("computes multi-level mind-map depth (Root -> L1 -> L2 -> L3) and auto-lays out cleanly", () => {
    const nodes = [
      makeNode("n0", "idea", "中心主题", 64, 64),
      makeNode("n1", "idea", "一级A", 64, 64),
      makeNode("n2", "idea", "一级B", 64, 64),
      makeNode("n3", "idea", "二级A1", 64, 64),
      makeNode("n4", "doc", "二级文档", 64, 64, { docData: defaultDocData(true) }),
    ];
    const edges = [
      makeEdge("e1", "n0", "n1"),
      makeEdge("e2", "n0", "n2"),
      makeEdge("e3", "n1", "n3"),
      makeEdge("e4", "n1", "n4"),
    ];
    const depth = computeIdeaDepthMap(nodes, edges);
    expect(depth.get("n0")).toBe(0);
    expect(depth.get("n1")).toBe(1);
    expect(depth.get("n2")).toBe(1);
    expect(depth.get("n3")).toBe(2);
    expect(depth.get("n4")).toBe(2);

    const moves = layoutIdeaHierarchy(nodes, edges);
    expect(moves.length).toBe(5);
    const byId = new Map(moves.map((m) => [m.id, m]));
    expect(byId.get("n1")!.x).toBeGreaterThan(byId.get("n0")!.x);
    expect(byId.get("n3")!.x).toBeGreaterThan(byId.get("n1")!.x);
    expect(byId.get("n4")!.y).toBeGreaterThan(byId.get("n3")!.y);
  });

  it("parses spoken voice dictation into Center Topic + Level-1 + Level-2 branches", () => {
    const spoken = [
      "圣诞节信仰短视频企划",
      "开场钩子：晨光风景，温暖提问，3秒留人",
      "正文内容：真实见证，经文金句",
      "结尾互动：引导评论Amen，邀请加入团契",
    ].join("\n");
    const plan = parseSpokenTextToOutline(spoken);
    expect(plan.rootTitle).toBe("圣诞节信仰短视频企划");
    expect(plan.branches.length).toBe(3);
    expect(plan.branches[0]!.title).toBe("开场钩子");
    expect(plan.branches[0]!.subItems.length).toBe(3);
    expect(plan.branches[0]!.subItems[0]!.title).toBe("晨光风景");
  });

  it("sanitizes, exports, and packs Google Docs (`doc`) and Google Sheets (`table`) nodes losslessly", () => {
    const cleanDoc = sanitizeDocData({
      body: "# 标题\n- [ ] 待办1\n- **加粗要点**",
      googleUrl: "https://docs.google.com/document/d/abc123/edit",
    });
    expect(cleanDoc.googleUrl).toBe("https://docs.google.com/document/d/abc123/edit");
    const html = docToHtml("脚本策划", cleanDoc);
    expect(html).toContain("<h1>脚本策划</h1>");
    expect(html).toContain("<strong>加粗要点</strong>");
    expect(html).toContain("&#9744; 待办1");
    expect(docToMarkdown("脚本策划", cleanDoc)).toContain("https://docs.google.com/document/d/abc123/edit");

    const cfg = sanitizeNodeConfig("idea", { stickyMode: true, ideaColor: "rose" });
    expect(cfg.stickyMode).toBe(true);

    const tsv = tableToTsv({ columns: ["选题", "状态"], rows: [["晨祷", "已发布"]] });
    expect(tsv).toBe("选题\t状态\n晨祷\t已发布");

    const nodes = [
      makeNode("s1", "idea", "便签A", 80, 80, { stickyMode: true, note: "我的想法", ideaColor: "amber" }),
      makeNode("d1", "doc", "Google文档A", 360, 80, { docData: cleanDoc }),
      makeNode("t1", "table", "排期表", 360, 280, {
        tableData: { columns: ["A", "B"], rows: [["1", "2"]] },
        sourceUrl: "https://docs.google.com/spreadsheets/d/xyz/edit",
      }),
    ];
    const edges = [makeEdge("e1", "s1", "d1")];
    const manifest = buildMindMapPackManifest("测试项目", nodes, edges, () => null);
    const parsed = parseMindMapPackManifest(JSON.stringify(manifest));
    expect(parsed.nodes.length).toBe(3);
    expect(parsed.nodes.find((n) => n.kind === "idea")?.stickyMode).toBe(true);
    expect(parsed.nodes.find((n) => n.kind === "doc")?.docData?.googleUrl).toBe("https://docs.google.com/document/d/abc123/edit");

    const md = exportMindMapToMarkdown({ name: "测试项目", nodes, edges });
    expect(md).toContain("# 测试项目");
    expect(md).toContain("Google文档A");
    expect(md).toContain("| A | B |");
  });
});

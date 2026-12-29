import { describe, expect, it } from "vitest";
import {
  buildMindMapPackManifest,
  collectMindMapPackageForMuse,
  defaultTableData,
  looksLikeSpreadsheetText,
  NMPACK_FORMAT,
  parseDelimitedTable,
  parseMindMapPackManifest,
  sanitizeTableData,
  tableToCsv,
  tableToMarkdown,
  type WorkflowEdge,
  type WorkflowNode,
} from "../src/shared/workflow";

describe("Mind-Map Table Nodes & PureRef-style Standalone .nmpack Packs (v1.0.20)", () => {
  it("parses Excel/Google Sheets TSV and CSV into normalized tables, Markdown, and CSV", () => {
    const tsv = "Scene\tPrompt\tStatus\nHook 0-3s\tGolden sunrise over hills\tReady\nBody 3-8s\tPeaceful prayer caption\tDraft";
    expect(looksLikeSpreadsheetText(tsv)).toBe(true);
    expect(looksLikeSpreadsheetText("Just a normal single line")).toBe(false);

    const parsed = parseDelimitedTable(tsv);
    expect(parsed.columns).toEqual(["Scene", "Prompt", "Status"]);
    expect(parsed.rows).toHaveLength(2);
    expect(parsed.rows[0]?.[1]).toBe("Golden sunrise over hills");

    const csvParsed = parseDelimitedTable('Title,Note\n"Hook, Part 1","Says ""Amen"""');
    expect(csvParsed.columns).toEqual(["Title", "Note"]);
    expect(csvParsed.rows[0]).toEqual(["Hook, Part 1", 'Says "Amen"']);

    const md = tableToMarkdown("Reels Script Plan", parsed);
    expect(md).toContain("### Reels Script Plan");
    expect(md).toContain("| Scene | Prompt | Status |");
    expect(md).toContain("| Hook 0-3s | Golden sunrise over hills | Ready |");

    const csvOut = tableToCsv(parsed, false);
    expect(csvOut).toContain("Scene,Prompt,Status");
    expect(csvOut).toContain("Hook 0-3s,Golden sunrise over hills,Ready");

    expect(sanitizeTableData(defaultTableData(false)).columns.length).toBe(3);
  });

  it("includes wired Table Nodes as formatted Markdown inside Muse AI dispatch packages", () => {
    const nodes: WorkflowNode[] = [
      {
        id: "wn_table",
        graphId: "wg_1",
        kind: "table",
        title: "Daily Hooks",
        refId: null,
        parentNodeId: null,
        x: 40,
        y: 40,
        w: 320,
        h: 196,
        config: {
          tableData: {
            columns: ["Hook", "Duration"],
            rows: [["Do you trust God?", "8s"]],
          },
        },
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
      },
      {
        id: "wn_emp",
        graphId: "wg_1",
        kind: "employee",
        title: "Scriptwriter",
        refId: "emp_1",
        parentNodeId: null,
        x: 420,
        y: 40,
        w: 230,
        h: 112,
        config: {},
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
      },
    ];
    const edges: WorkflowEdge[] = [
      {
        id: "we_1",
        graphId: "wg_1",
        fromNodeId: "wn_table",
        fromPort: "out",
        toNodeId: "wn_emp",
        toPort: "in",
        kind: "flow",
        label: "",
        triggerMode: "manual",
        conditionKeyword: "",
        promptTemplate: "",
        maxLoops: 3,
        cooldownSec: 60,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
      },
    ];
    const pkg = collectMindMapPackageForMuse({ name: "Faith Reels", nodes, edges }, { mode: "branch", nodeId: "wn_table" });
    expect(pkg.suggestedTarget?.id).toBe("emp_1");
    expect(pkg.promptText).toContain("### Daily Hooks");
    expect(pkg.promptText).toContain("| Do you trust God? | 8s |");
  });

  it("round-trips standalone .nmpack manifests with embedded media references, tables, and edges", () => {
    const nodes: WorkflowNode[] = [
      {
        id: "wn_idea",
        graphId: "wg_1",
        kind: "idea",
        title: "PureRef Board",
        refId: null,
        parentNodeId: null,
        x: 200,
        y: 150,
        w: 280,
        h: 180,
        config: {
          ideaColor: "violet",
          ideaStage: "hook",
          note: "Warm parchment palette",
          attachments: [{ refId: "ref_1", name: "rose.png", mime: "image/png" }],
        },
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
      },
      {
        id: "wn_table",
        graphId: "wg_1",
        kind: "table",
        title: "Shot List",
        refId: null,
        parentNodeId: null,
        x: 560,
        y: 150,
        w: 320,
        h: 196,
        config: {
          tableData: { columns: ["Shot", "Prompt"], rows: [["#1", "Soft light"]] },
        },
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
      },
    ];
    const edges: WorkflowEdge[] = [
      {
        id: "we_1",
        graphId: "wg_1",
        fromNodeId: "wn_idea",
        fromPort: "out",
        toNodeId: "wn_table",
        toPort: "in",
        kind: "flow",
        label: "feeds",
        triggerMode: "manual",
        conditionKeyword: "",
        promptTemplate: "",
        maxLoops: 3,
        cooldownSec: 60,
        enabled: true,
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
      },
    ];

    const manifest = buildMindMapPackManifest("Faith Pack", nodes, edges, (_refId, name) => `media/${name}`);
    expect(manifest.format).toBe(NMPACK_FORMAT);
    expect(manifest.nodes).toHaveLength(2);
    expect(manifest.nodes[0]?.x).toBe(0); // normalized relative coordinates
    expect(manifest.nodes[0]?.mediaFiles?.[0]?.archivePath).toBe("media/rose.png");
    expect(manifest.edges).toHaveLength(1);

    const parsed = parseMindMapPackManifest(JSON.stringify(manifest));
    expect(parsed.name).toBe("Faith Pack");
    expect(parsed.nodes[1]?.tableData?.rows[0]).toEqual(["#1", "Soft light"]);
    expect(parsed.edges[0]?.label).toBe("feeds");
  });
});

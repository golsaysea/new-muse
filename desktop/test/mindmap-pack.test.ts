import { describe, expect, it } from "vitest";
import {
  arrangeBoardMasonry,
  boardToMuseSummary,
  buildMindMapPackManifest,
  collectMindMapPackageForMuse,
  defaultBoardData,
  defaultTableData,
  looksLikeSpreadsheetText,
  NMPACK_FORMAT,
  parseDelimitedTable,
  parseMindMapPackManifest,
  sanitizeBoardData,
  sanitizeTableData,
  tableToCsv,
  tableToMarkdown,
  type WorkflowBoardData,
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

  it("supports PureRef-style drill-down visual moodboards, masonry packing, selection AI summaries, and .nmpack round-trip (v1.0.21)", () => {
    const rawBoard: WorkflowBoardData = {
      ...defaultBoardData("dark"),
      sections: [{ id: "sec_1", title: "Hook Lighting", x: 0, y: 0, w: 700, h: 600, color: "violet" }],
      images: [
        { id: "img_1", refId: "ref_sun", name: "sunrise.png", mime: "image/png", x: 40, y: 40, w: 300, h: 200, z: 1, caption: "Warm golden rim light" },
        { id: "img_2", refId: "ref_sky", name: "clouds.jpg", mime: "image/jpeg", x: 900, y: 80, w: 200, h: 320, z: 2 },
      ],
      notes: [
        { id: "note_1", text: "Open with 3s peaceful US sunrise + Bible verse", x: 100, y: 260, w: 240, h: 120, z: 3, color: "amber" },
        { id: "note_2", text: "Outside section note", x: 920, y: 420, w: 220, h: 120, z: 4, color: "sky" },
      ],
    };

    const sanitized = sanitizeBoardData(rawBoard);
    expect(sanitized.images).toHaveLength(2);
    expect(sanitized.notes).toHaveLength(2);
    expect(sanitized.sections).toHaveLength(1);

    // Selecting a section automatically captures images and notes located inside that section
    const secSummary = boardToMuseSummary("Heaven Palette", sanitized, ["sec_1"]);
    expect(secSummary.imageCount).toBe(1);
    expect(secSummary.attachments[0]?.refId).toBe("ref_sun");
    expect(secSummary.text).toContain("Hook Lighting");
    expect(secSummary.text).toContain("Warm golden rim light");
    expect(secSummary.text).toContain("Open with 3s peaceful US sunrise");
    expect(secSummary.text).not.toContain("Outside section note");

    // PureRef masonry auto-pack lays out images cleanly and puts notes neatly beside them
    const packed = arrangeBoardMasonry(sanitized, 2);
    expect(packed.images[0]?.w).toBe(280);
    expect(packed.notes[0]!.x).toBeGreaterThan(packed.images[1]!.x);

    // Wiring a PureRef board node to a Group feeds all board images + notes into Muse dispatch
    const boardNode: WorkflowNode = {
      id: "wn_board",
      graphId: "wg_1",
      kind: "board",
      title: "Heaven Moodboard",
      refId: null,
      parentNodeId: null,
      x: 80,
      y: 80,
      w: 300,
      h: 214,
      config: { boardData: sanitized },
      createdAt: 1,
      updatedAt: 1,
      rev: 1,
    };
    const groupNode: WorkflowNode = {
      id: "wn_grp",
      graphId: "wg_1",
      kind: "group",
      title: "Reels Team",
      refId: "grp_reels",
      parentNodeId: null,
      x: 460,
      y: 80,
      w: 300,
      h: 210,
      config: {},
      createdAt: 1,
      updatedAt: 1,
      rev: 1,
    };
    const edges: WorkflowEdge[] = [
      {
        id: "we_bg",
        graphId: "wg_1",
        fromNodeId: "wn_board",
        fromPort: "out",
        toNodeId: "wn_grp",
        toPort: "in",
        kind: "flow",
        label: "reference",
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
    const pkg = collectMindMapPackageForMuse({ name: "Main", nodes: [boardNode, groupNode], edges }, { mode: "branch", nodeId: "wn_board" });
    expect(pkg.suggestedTarget?.kind).toBe("group");
    expect(pkg.suggestedTarget?.id).toBe("grp_reels");
    expect(pkg.attachments.map((a) => a.refId)).toEqual(["ref_sun", "ref_sky"]);
    expect(pkg.promptText).toContain("[PureRef Moodboard] Heaven Moodboard");

    // Round-trip .nmpack manifest preserves boardData & boardImageArchiveMap
    const manifest = buildMindMapPackManifest("Board Export", [boardNode], [], (_ref, name) => `media/${name}`);
    expect(manifest.nodes[0]?.kind).toBe("board");
    expect(manifest.nodes[0]?.boardImageArchiveMap).toEqual({
      img_1: "media/sunrise.png",
      img_2: "media/clouds.jpg",
    });
    const parsedPack = parseMindMapPackManifest(JSON.stringify(manifest));
    expect(parsedPack.nodes[0]?.boardData?.images).toHaveLength(2);
    expect(parsedPack.nodes[0]?.boardImageArchiveMap?.img_1).toBe("media/sunrise.png");
  });
});

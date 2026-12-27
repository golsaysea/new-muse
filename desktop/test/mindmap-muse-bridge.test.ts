import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  collectMindMapPackageForMuse,
  exportMindMapToJson,
  exportMindMapToMarkdown,
  exportMindMapToOpml,
  layoutMindMapTree,
  parseClipboardContent,
  parseFreeMindXml,
  parseMarkdownMindMap,
  parseNewMuseMindMapJson,
  parseOpmlXml,
  parseXMindContentJson,
  type WorkflowGraph,
} from "../src/shared/workflow";
import { openDatabase } from "../src/main/db";
import { BlobStore } from "../src/main/employee/blobs";
import { GroupService } from "../src/main/employee/groups";
import { EmployeeService } from "../src/main/employee/service";
import { EmployeeStore } from "../src/main/employee/store";
import { TaskService } from "../src/main/employee/tasks";
import { Repo } from "../src/main/repo";
import { WorkflowService } from "../src/main/workflow/service";
import { WorkflowStore } from "../src/main/workflow/store";
import { makeZip, readZip } from "../src/main/zip";
import type { Account } from "../src/shared/types";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const sqlite = require("node:sqlite") as typeof import("node:sqlite");

describe("Visual Mind-Map Import/Export, Rich Clipboard & Multimodal Muse Bridge (v1.0.14)", () => {
  const temps: string[] = [];
  afterEach(() => {
    for (const d of temps.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  it("parses XMind (.xmind ZIP + embedded image path), FreeMind (.mm), OPML (.opml), Markdown (.md), and JSON round-trip cleanly", () => {
    const xmindJson = JSON.stringify([
      {
        title: "Campaign Map",
        rootTopic: {
          title: "Christmas Reels Ideas",
          notes: { plain: { content: "Target US/CA/AU/NZ audience" } },
          children: {
            attached: [
              {
                title: "Pinterest Moodboard",
                href: "https://www.pinterest.com/pin/123456/",
                image: { src: "xap:resources/mood1.png" },
                children: { attached: [{ title: "Warm golden light" }] },
              },
              { title: "Morning Prayer Hook" },
            ],
          },
        },
      },
    ]);
    const zip = makeZip([
      { name: "content.json", data: Buffer.from(xmindJson, "utf8") },
      { name: "resources/mood1.png", data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
    ]);
    const entries = readZip(zip, { maxEntries: 20, maxFileBytes: 1024 * 1024, maxTotalBytes: 2 * 1024 * 1024 });
    const content = entries.find((e) => e.name === "content.json")!;
    const xm = parseXMindContentJson(Buffer.from(content.data).toString("utf8"));
    expect(xm.format).toBe("xmind");
    expect(xm.roots[0]!.title).toBe("Christmas Reels Ideas");
    expect(xm.roots[0]!.children[0]!.archiveImagePaths).toEqual(["resources/mood1.png"]);
    expect(xm.roots[0]!.children[0]!.sourceUrl).toBe("https://www.pinterest.com/pin/123456");

    const mm = parseFreeMindXml(
      `<map version="1.0.1"><node TEXT="Root"><node TEXT="Child A" LINK="https://example.com/ref"><richcontent TYPE="NOTE"><html><body><p>Detailed note</p></body></html></richcontent></node><node TEXT="Child B" /></node></map>`,
    );
    expect(mm.format).toBe("freemind");
    expect(mm.roots[0]!.children).toHaveLength(2);
    expect(mm.roots[0]!.children[0]!.note).toContain("Detailed note");

    const opml = parseOpmlXml(
      `<opml version="2.0"><head><title>My Board</title></head><body><outline text="Topic 1" _note="First note"><outline text="Sub 1" /></outline></body></opml>`,
    );
    expect(opml.format).toBe("opml");
    expect(opml.roots[0]!.children[0]!.title).toBe("Sub 1");

    const md = parseMarkdownMindMap(`# Main Plan\n- Hook\n  - Sleep anxiety\n- CTA\n  - Pin comment`);
    expect(md.format).toBe("markdown");
    expect(md.roots[0]!.children.map((c) => c.title)).toEqual(["Hook", "CTA"]);

    // Auto-layout produces non-overlapping coordinates and survives JSON/OPML/Markdown export
    const plans = layoutMindMapTree(xm.roots, 80, 80);
    expect(plans).toHaveLength(4);
    const mockGraph: WorkflowGraph = {
      id: "wg_test",
      name: "Campaign Map",
      description: "",
      paused: false,
      viewport: { x: 0, y: 0, zoom: 1 },
      nodes: plans.map((p) => ({
        id: p.tempId,
        graphId: "wg_test",
        kind: "idea",
        title: p.title,
        refId: null,
        parentNodeId: null,
        x: p.x,
        y: p.y,
        w: p.w,
        h: p.h,
        config: { note: p.note, sourceUrl: p.sourceUrl, ideaColor: p.ideaColor },
        createdAt: 1,
        updatedAt: 1,
        rev: 1,
      })),
      edges: plans
        .filter((p) => p.parentTempId)
        .map((p, i) => ({
          id: `we_${i}`,
          graphId: "wg_test",
          fromNodeId: p.parentTempId!,
          fromPort: "out",
          toNodeId: p.tempId,
          toPort: "in",
          kind: "flow",
          label: "",
          triggerMode: "manual",
          conditionKeyword: "",
          promptTemplate: "{{input}}",
          maxLoops: 3,
          cooldownSec: 60,
          enabled: true,
          createdAt: 1,
          updatedAt: 1,
          rev: 1,
        })),
      createdAt: 1,
      updatedAt: 1,
      rev: 1,
    };
    expect(exportMindMapToMarkdown(mockGraph)).toContain("Christmas Reels Ideas");
    expect(exportMindMapToOpml(mockGraph)).toContain("<opml");
    const reparsed = parseNewMuseMindMapJson(exportMindMapToJson(mockGraph));
    expect(reparsed.roots[0]!.title).toBe("Christmas Reels Ideas");
  });

  it("parses Google Sheets HTML tables with embedded images, plain TSV tables, and Pinterest links", () => {
    const sheetsHtml = `<table><tr><td>Scene 1</td><td>Heaven sunrise</td><td><img src="https://i.pinimg.com/originals/aa/bb.jpg" /></td></tr><tr><td>Scene 2</td><td>Prayer caption</td><td><img src="data:image/png;base64,iVBORw0KGgo=" /></td></tr></table>`;
    const parsedSheet = parseClipboardContent(sheetsHtml, "Scene 1\tHeaven sunrise\nScene 2\tPrayer caption");
    expect(parsedSheet.kind).toBe("sheet_table");
    expect(parsedSheet.rows).toHaveLength(2);
    expect(parsedSheet.imageUrls).toEqual(["https://i.pinimg.com/originals/aa/bb.jpg"]);
    expect(parsedSheet.dataImages).toHaveLength(1);

    const parsedPin = parseClipboardContent("", "https://www.pinterest.com/pin/987654321/");
    expect(parsedPin.kind).toBe("web_url");
    expect(parsedPin.sourceUrl).toBe("https://www.pinterest.com/pin/987654321");

    const parsedOutline = parseClipboardContent("", "- Idea A\n  - Sub A1\n- Idea B");
    expect(parsedOutline.kind).toBe("outline");
  });

  it("packages connected Mind-Map branch text + ALL attachments, detects wired Muse target, and delivers referenceIds to TaskService & GroupService", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nm-mm-muse-"));
    temps.push(tmp);
    const { db } = openDatabase(sqlite, path.join(tmp, "muse.sqlite"), path.join(tmp, "backups"));
    try {
      const repo = new Repo(db);
      const empStore = new EmployeeStore(repo);
      const blobs = new BlobStore(path.join(tmp, "emp-blobs"));
      let clock = 1_700_000_000_000;
      const readyAccount: Account = {
        id: "acc_ready_1",
        alias: "001 Muse",
        avatar: 0,
        proxyId: null,
        state: "ready",
        stateUntil: null,
        stateNote: null,
        failTimes: [],
        todayDate: "2026-12-27",
        todayCount: 0,
        lastActiveAt: null,
        maxConcurrent: 3,
        uiMaxConcurrent: 1,
        capabilities: {},
        currentJobId: null,
        currentSite: null,
        vibes: { enabled: false, status: "off", note: null, statusUntil: null, hasIdentity: false, identityMasked: null, pendingIdentityMasked: null, checkedAt: null },
        quota: null,
        execMode: "auto",
        mediaWhenStaffed: false,
        createdAt: 1,
        rev: 1,
      };
      const employees = new EmployeeService(empStore, blobs, {
        now: () => (clock += 100),
        accounts: () => [readyAccount],
        account: (id) => (id === readyAccount.id ? readyAccount : null),
        files: () => {
          throw new Error("not needed");
        },
        channelOpen: () => false,
        hold: () => ({ release: () => undefined, signal: new AbortController().signal }),
        emit: () => undefined,
        log: () => undefined,
      });

      const receivedChatCalls: { prompt: string; accountId: string; referenceIds: string[] }[] = [];
      const tasks = new TaskService(empStore, employees, {
        now: () => (clock += 100),
        account: (id) => (id === readyAccount.id ? readyAccount : null),
        job: () => null,
        assets: () => [],
        createChatJob: (input) => {
          receivedChatCalls.push({
            prompt: input.prompt,
            accountId: input.accountId,
            referenceIds: [...(input.referenceIds ?? [])],
          });
          return `job_${receivedChatCalls.length}`;
        },
        cancelJob: () => undefined,
        emit: () => undefined,
        log: () => undefined,
        defer: (fn) => fn(),
      });
      const groups = new GroupService(empStore, employees, tasks, {
        now: () => (clock += 100),
        emit: () => undefined,
      });
      const wfStore = new WorkflowStore(repo);
      const wf = new WorkflowService(wfStore, empStore, employees, groups, {
        now: () => (clock += 100),
        emit: () => undefined,
      });

      const emp = employees.create({ name: "小言" });
      empStore.updateEmployee(emp.id, { accountId: readyAccount.id }, clock);
      const grp = groups.createGroup({ name: "视觉组", leaderId: emp.id, memberIds: [emp.id] });

      // Import a laid-out mind-map tree with attachments directly into SQLite WorkflowStore
      const plans = layoutMindMapTree(
        [
          {
            title: "Pinterest 天堂风格包",
            note: "暖金色晨光 + 柔和云海",
            sourceUrl: "https://www.pinterest.com/pin/111222",
            attachments: [
              { refId: "ref_pin_1", name: "pin1.jpg", mime: "image/jpeg" },
              { refId: "ref_pin_2", name: "pin2.jpg", mime: "image/jpeg" },
            ],
            children: [
              {
                title: "Google 表格文案",
                note: "3秒钩子：深夜睡不着吗？",
                attachments: [{ refId: "ref_sheet_3", name: "sheet-img.png", mime: "image/png" }],
                children: [],
              },
            ],
          },
        ],
        80,
        80,
      );
      const imported = wf.importMindMapTree({ plans });
      expect(imported.createdNodes).toHaveLength(2);
      expect(imported.createdEdges).toHaveLength(1);

      // Wire the idea root node -> Employee node on canvas
      const empNode = wf.createNode({ kind: "employee", title: emp.name, refId: emp.id, x: 700, y: 120 }).node;
      wf.createEdge({ fromNodeId: imported.createdNodes[0]!.id, fromPort: "out", toNodeId: empNode.id, toPort: "in" });

      const g = wf.getGraph();
      const pkg = collectMindMapPackageForMuse(g, { mode: "branch", nodeId: imported.createdNodes[0]!.id });
      expect(pkg.nodeCount).toBe(2);
      expect(pkg.attachments.map((a) => a.refId)).toEqual(["ref_pin_1", "ref_pin_2", "ref_sheet_3"]);
      expect(pkg.suggestedTarget).toEqual({ kind: "employee", id: emp.id, label: "小言" });
      expect(pkg.promptText).toContain("Pinterest 天堂风格包");
      expect(pkg.promptText).toContain("Google 表格文案");

      // Dispatch directly to Muse employee with ALL 3 image referenceIds
      tasks.assign({
        employee: emp.id,
        title: pkg.title,
        prompt: pkg.promptText,
        referenceIds: pkg.attachments.map((a) => a.refId),
      });
      expect(receivedChatCalls).toHaveLength(1);
      expect(receivedChatCalls[0]!.referenceIds).toEqual(["ref_pin_1", "ref_pin_2", "ref_sheet_3"]);

      // Also verify GroupSession carries referenceIds straight to the first Muse turn
      groups.createSession({
        title: "图包讨论",
        scope: "group",
        mode: "task",
        groupIds: [grp.id],
        primaryGroupId: grp.id,
        goal: pkg.promptText,
        startNow: true,
        referenceIds: ["ref_pin_1", "ref_sheet_3"],
      });
      expect(receivedChatCalls).toHaveLength(2);
      expect(receivedChatCalls[1]!.referenceIds).toEqual(["ref_pin_1", "ref_sheet_3"]);
    } finally {
      db.close();
    }
  });
});

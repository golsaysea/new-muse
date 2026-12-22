import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { openDatabase, readSchemaVersion, SCHEMA_VERSION } from "../src/main/db";
import { PortalStore } from "../src/main/portal/store";
import { Repo } from "../src/main/repo";
import { WorkflowStore } from "../src/main/workflow/store";
import { DEFAULT_NODE_SIZE, DEFAULT_WORKFLOW_GRAPH_ID } from "../src/shared/workflow";
import { sqlite } from "./helpers";

it("upgrades v11 database with backup, preserves portal config, creates workflow tables, and persists after reopen", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-v12-"));
  const file = path.join(dir, "store.sqlite");
  const backups = path.join(dir, "backups");
  const dbs: { close(): void }[] = [];

  try {
    const v11 = openDatabase(sqlite, file, backups, { targetVersion: 11 });
    dbs.push(v11.db);
    new PortalStore(new Repo(v11.db)).saveConfig({ enabled: true, baseUrl: "https://kf.example.com" }, true);
    v11.db.close();

    const v12 = openDatabase(sqlite, file, backups);
    dbs.push(v12.db);
    expect(v12.migratedFrom).toBe(11);
    expect(v12.backupPath).toBeTruthy();
    const bak = new sqlite.DatabaseSync(v12.backupPath!, { readOnly: true });
    dbs.push(bak);
    expect(readSchemaVersion(bak)).toBe(11);
    bak.close();
    expect(readSchemaVersion(v12.db)).toBe(SCHEMA_VERSION);

    let repo = new Repo(v12.db);
    expect(new PortalStore(repo).getConfig(true)).toMatchObject({ enabled: true, baseUrl: "https://kf.example.com" });

    let wfStore = new WorkflowStore(repo);
    wfStore.createGraph({ id: DEFAULT_WORKFLOW_GRAPH_ID, name: "Studio", now: 100 });
    const n1 = wfStore.insertNode({
      graphId: DEFAULT_WORKFLOW_GRAPH_ID,
      kind: "input",
      title: "Intake",
      x: 64,
      y: 128,
      w: DEFAULT_NODE_SIZE.input.w,
      h: DEFAULT_NODE_SIZE.input.h,
      config: { sourceType: "portal" },
      now: 100,
    });
    const n2 = wfStore.insertNode({
      graphId: DEFAULT_WORKFLOW_GRAPH_ID,
      kind: "group",
      title: "Video Team",
      refId: "grp_1",
      x: 400,
      y: 128,
      w: DEFAULT_NODE_SIZE.group.w,
      h: DEFAULT_NODE_SIZE.group.h,
      config: { tone: "crimson" },
      now: 100,
    });
    wfStore.insertEdge({
      graphId: DEFAULT_WORKFLOW_GRAPH_ID,
      fromNodeId: n1.id,
      fromPort: "out",
      toNodeId: n2.id,
      toPort: "in",
      kind: "flow",
      label: "Brief",
      triggerMode: "approval",
      conditionKeyword: "",
      promptTemplate: "{{input}}",
      maxLoops: 3,
      cooldownSec: 60,
      enabled: true,
      now: 100,
    });
    v12.db.close();

    const again = openDatabase(sqlite, file, backups);
    dbs.push(again.db);
    expect(readSchemaVersion(again.db)).toBe(SCHEMA_VERSION);
    repo = new Repo(again.db);
    wfStore = new WorkflowStore(repo);
    const loaded = wfStore.getGraph(DEFAULT_WORKFLOW_GRAPH_ID);
    expect(loaded).not.toBeNull();
    expect(loaded!.nodes).toHaveLength(2);
    expect(loaded!.edges).toHaveLength(1);
    expect(loaded!.edges[0]).toMatchObject({ label: "Brief", triggerMode: "approval", maxLoops: 3 });
    again.db.close();
  } finally {
    for (const d of dbs) {
      try {
        d.close();
      } catch {
        /* ignore already-closed handle */
      }
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { openDatabase, readSchemaVersion, SCHEMA_VERSION } from "../src/main/db";
import { Repo } from "../src/main/repo";
import { WorkflowStore } from "../src/main/workflow/store";
import { DEFAULT_WORKFLOW_GRAPH_ID } from "../src/shared/workflow";
import { sqlite } from "./helpers";

it("upgrades v12 database with backup, preserves workflow graph, creates run/approval/audit tables, and persists after reopen", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "muse-v13-"));
  const file = path.join(dir, "store.sqlite");
  const backups = path.join(dir, "backups");
  const dbs: { close(): void }[] = [];

  try {
    const v12 = openDatabase(sqlite, file, backups, { targetVersion: 12 });
    dbs.push(v12.db);
    new WorkflowStore(new Repo(v12.db)).createGraph({ id: DEFAULT_WORKFLOW_GRAPH_ID, name: "Studio v12", now: 100 });
    v12.db.close();

    const v13 = openDatabase(sqlite, file, backups);
    dbs.push(v13.db);
    expect(v13.migratedFrom).toBe(12);
    expect(v13.backupPath).toBeTruthy();
    const bak = new sqlite.DatabaseSync(v13.backupPath!, { readOnly: true });
    dbs.push(bak);
    expect(readSchemaVersion(bak)).toBe(12);
    bak.close();
    expect(readSchemaVersion(v13.db)).toBe(SCHEMA_VERSION);

    let wfStore = new WorkflowStore(new Repo(v13.db));
    expect(wfStore.getGraph(DEFAULT_WORKFLOW_GRAPH_ID)?.name).toBe("Studio v12");

    const run = wfStore.insertRun({
      graphId: DEFAULT_WORKFLOW_GRAPH_ID,
      entryNodeId: "wn_1",
      title: "Episode 1",
      initialInput: "Make a 15s animation",
      now: 200,
    });
    const step = wfStore.insertStep({
      runId: run.id,
      graphId: DEFAULT_WORKFLOW_GRAPH_ID,
      nodeId: "wn_1",
      nodeKind: "tool",
      nodeTitle: "Arena AI",
      edgeId: null,
      state: "waiting_review",
      inputText: "prompt",
      now: 200,
    });
    wfStore.insertApproval({
      runId: run.id,
      graphId: DEFAULT_WORKFLOW_GRAPH_ID,
      stepId: step.id,
      fromNodeId: "wn_1",
      fromNodeTitle: "Arena AI",
      edgeId: null,
      toNodeId: null,
      toNodeTitle: "Review",
      reason: "review_gate",
      payloadText: "Ready for QA",
      files: [],
      now: 200,
    });
    wfStore.appendAudit({ at: 200, kind: "run_start", summary: "Started Episode 1", runId: run.id, nodeId: "wn_1" });
    v13.db.close();

    const again = openDatabase(sqlite, file, backups);
    dbs.push(again.db);
    expect(readSchemaVersion(again.db)).toBe(SCHEMA_VERSION);
    wfStore = new WorkflowStore(new Repo(again.db));
    const detail = wfStore.getRunDetail(run.id);
    expect(detail?.run.title).toBe("Episode 1");
    expect(detail?.steps).toHaveLength(1);
    expect(detail?.approvals).toHaveLength(1);
    expect(wfStore.listAudit(10)).toHaveLength(1);
    again.db.close();
  } finally {
    for (const d of dbs) {
      try {
        d.close();
      } catch {
        /* ignore */
      }
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

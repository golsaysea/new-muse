import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_WORKFLOW_GRAPH_ID,
  type WorkflowApproval,
  type WorkflowAuditEntry,
  type WorkflowGraph,
  type WorkflowGraphSummary,
  type WorkflowRun,
  type WorkflowRunDetail,
  type WorkflowTemplateItem,
} from "@shared/workflow";
import { call } from "./api";
import { onEntity, setState, useUi } from "./store";

const ACTIVE_GRAPH_STORAGE_KEY = "new_muse_active_workflow_graph_id";

function loadSavedGraphId(): string {
  try {
    return localStorage.getItem(ACTIVE_GRAPH_STORAGE_KEY) || DEFAULT_WORKFLOW_GRAPH_ID;
  } catch {
    return DEFAULT_WORKFLOW_GRAPH_ID;
  }
}

function saveGraphId(id: string): void {
  try {
    localStorage.setItem(ACTIVE_GRAPH_STORAGE_KEY, id);
  } catch {
    /* ignore */
  }
}

/** Subscribes to the default workflow graph in the live snapshot (backwards-compatible helper). */
export function useWorkflowGraph(): WorkflowGraph | null {
  const graph = useUi((s) => s.snap?.workflowGraph ?? null);
  useEffect(() => {
    if (graph) return;
    let alive = true;
    void call<WorkflowGraph>("workflow.get", { graphId: DEFAULT_WORKFLOW_GRAPH_ID }, { quiet: true })
      .then((g) => {
        if (!alive || !g) return;
        setState((s) => (s.snap ? { snap: { ...s.snap, workflowGraph: g } } : {}));
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [graph]);
  return graph;
}

/** Manages multiple mind-map project canvases + global reusable templates across all projects. */
export function useWorkflowProjects() {
  const snapGraph = useUi((s) => s.snap?.workflowGraph ?? null);
  const [projects, setProjects] = useState<WorkflowGraphSummary[]>([]);
  const [activeGraphId, setActiveGraphId] = useState<string>(loadSavedGraphId);
  const [activeGraph, setActiveGraph] = useState<WorkflowGraph | null>(null);
  const [templates, setTemplates] = useState<WorkflowTemplateItem[]>([]);

  const reloadProjects = useCallback(async () => {
    try {
      const [list, tpls] = await Promise.all([
        call<WorkflowGraphSummary[]>("workflow.listGraphs", {}, { quiet: true }),
        call<WorkflowTemplateItem[]>("workflow.globalTemplates", {}, { quiet: true }),
      ]);
      setProjects(list);
      setTemplates(tpls);
      return list;
    } catch {
      return [] as WorkflowGraphSummary[];
    }
  }, []);

  const loadGraph = useCallback(async (gid: string) => {
    try {
      const g = await call<WorkflowGraph>("workflow.get", { graphId: gid }, { quiet: true });
      setActiveGraph(g);
      return g;
    } catch {
      if (gid !== DEFAULT_WORKFLOW_GRAPH_ID) {
        saveGraphId(DEFAULT_WORKFLOW_GRAPH_ID);
        setActiveGraphId(DEFAULT_WORKFLOW_GRAPH_ID);
        const fallback = await call<WorkflowGraph>("workflow.get", { graphId: DEFAULT_WORKFLOW_GRAPH_ID }, { quiet: true }).catch(() => null);
        if (fallback) setActiveGraph(fallback);
        return fallback;
      }
      return null;
    }
  }, []);

  useEffect(() => {
    void reloadProjects();
  }, [reloadProjects]);

  useEffect(() => {
    void loadGraph(activeGraphId);
  }, [activeGraphId, loadGraph]);

  // Keep snapshot-pushed updates in sync for whichever project is currently open
  useEffect(() => {
    if (snapGraph && snapGraph.id === activeGraphId) {
      setActiveGraph(snapGraph);
    }
  }, [snapGraph, activeGraphId]);

  useEffect(
    () =>
      onEntity((type, payload) => {
        if (type === "workflow.graph") {
          const g = payload as WorkflowGraph;
          if (g.id === activeGraphId) setActiveGraph(g);
          void reloadProjects();
        }
      }),
    [activeGraphId, reloadProjects],
  );

  const switchProject = useCallback((id: string) => {
    saveGraphId(id);
    setActiveGraphId(id);
  }, []);

  const createProject = useCallback(
    async (name: string, description = "") => {
      const created = await call<WorkflowGraph>("workflow.createGraph", { name, description }, { quiet: true });
      saveGraphId(created.id);
      setActiveGraphId(created.id);
      setActiveGraph(created);
      await reloadProjects();
      return created;
    },
    [reloadProjects],
  );

  const duplicateProject = useCallback(
    async (sourceId: string, name?: string) => {
      const cloned = await call<WorkflowGraph>("workflow.duplicateGraph", { graphId: sourceId, name }, { quiet: true });
      saveGraphId(cloned.id);
      setActiveGraphId(cloned.id);
      setActiveGraph(cloned);
      await reloadProjects();
      return cloned;
    },
    [reloadProjects],
  );

  const renameProject = useCallback(
    async (graphId: string, name: string, description?: string) => {
      const updated = await call<WorkflowGraph>(
        "workflow.updateGraph",
        { graphId, name, ...(description !== undefined ? { description } : {}) },
        { quiet: true },
      );
      if (graphId === activeGraphId) setActiveGraph(updated);
      await reloadProjects();
      return updated;
    },
    [activeGraphId, reloadProjects],
  );

  const deleteProject = useCallback(
    async (graphId: string) => {
      const res = await call<{ deleted: boolean; nextGraphId: string }>("workflow.deleteGraph", { graphId }, { quiet: true });
      saveGraphId(res.nextGraphId);
      setActiveGraphId(res.nextGraphId);
      await loadGraph(res.nextGraphId);
      await reloadProjects();
      return res;
    },
    [loadGraph, reloadProjects],
  );

  return {
    projects,
    activeGraphId,
    activeGraph,
    templates,
    switchProject,
    createProject,
    renameProject,
    duplicateProject,
    deleteProject,
    reloadProjects,
    reloadActive: () => loadGraph(activeGraphId),
  };
}

/** Subscribes to live workflow runs, selected run detail, pending approvals and audit log. */
export function useWorkflowRuns(graphId: string) {
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [approvals, setApprovals] = useState<WorkflowApproval[]>([]);
  const [audit, setAudit] = useState<WorkflowAuditEntry[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [detail, setDetail] = useState<WorkflowRunDetail | null>(null);
  const [loading, setLoading] = useState(false);

  const reloadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [r, a, au] = await Promise.all([
        call<WorkflowRun[]>("workflow.runList", { graphId }, { quiet: true }),
        call<WorkflowApproval[]>("workflow.approvalList", { graphId }, { quiet: true }),
        call<WorkflowAuditEntry[]>("workflow.auditList", { limit: 60 }, { quiet: true }),
      ]);
      setRuns(r);
      setApprovals(a);
      setAudit(au);
      const targetId = selectedRunId && r.some((x) => x.id === selectedRunId) ? selectedRunId : (r[0]?.id ?? null);
      setSelectedRunId(targetId);
      if (targetId) {
        const d = await call<WorkflowRunDetail>("workflow.runDetail", { runId: targetId }, { quiet: true });
        setDetail(d);
      } else {
        setDetail(null);
      }
    } catch {
      /* keep previous state */
    } finally {
      setLoading(false);
    }
  }, [graphId, selectedRunId]);

  useEffect(() => {
    void reloadAll();
  }, [graphId]);

  useEffect(() => {
    if (!selectedRunId) {
      setDetail(null);
      return;
    }
    let alive = true;
    void call<WorkflowRunDetail>("workflow.runDetail", { runId: selectedRunId }, { quiet: true })
      .then((d) => {
        if (alive) setDetail(d);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [selectedRunId]);

  useEffect(
    () =>
      onEntity((type, payload) => {
        if (type === "workflow.run") {
          const d = payload as WorkflowRunDetail;
          if (d.run.graphId !== graphId) return;
          setRuns((prev) => {
            const idx = prev.findIndex((x) => x.id === d.run.id);
            if (idx < 0) return [d.run, ...prev];
            const next = prev.slice();
            next[idx] = d.run;
            return next;
          });
          setSelectedRunId((cur) => cur ?? d.run.id);
          setDetail((cur) => (!cur || cur.run.id === d.run.id ? d : cur));
          void call<WorkflowApproval[]>("workflow.approvalList", { graphId }, { quiet: true })
            .then(setApprovals)
            .catch(() => undefined);
        } else if (type === "workflow.audit") {
          const entry = payload as WorkflowAuditEntry;
          setAudit((prev) => [entry, ...prev.filter((x) => x.id !== entry.id)].slice(0, 60));
        }
      }),
    [graphId],
  );

  return {
    runs,
    approvals,
    audit,
    selectedRunId,
    setSelectedRunId,
    detail,
    setDetail,
    loading,
    reloadAll,
  };
}

import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_WORKFLOW_GRAPH_ID,
  type WorkflowApproval,
  type WorkflowAuditEntry,
  type WorkflowGraph,
  type WorkflowRun,
  type WorkflowRunDetail,
} from "@shared/workflow";
import { call } from "./api";
import { onEntity, setState, useUi } from "./store";

/** Subscribes to the main-process workflow graph in the live snapshot, fetching once if absent. */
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

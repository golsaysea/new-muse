import type { Group } from "./groups";
import type { EmployeeView } from "./types";

// Pure layout geometry for the Employee Groups Mind-Map canvas.
// Zero DOM dependency so both the React canvas and unit tests share identical coordinates.

export const MAP_PADDING_X = 44;
export const MAP_PADDING_Y = 36;
export const ROOT_W = 228;
export const ROOT_H = 112;
export const GROUP_W = 264;
export const GROUP_H = 128;
export const LEAF_W = 224;
export const LEAF_H = 56;
export const COL_GAP_1 = 96;
export const COL_GAP_2 = 84;
export const LEAF_GAP_Y = 12;
export const BRANCH_GAP_Y = 26;

export type BranchTone = "crimson" | "pine" | "amber" | "sky" | "violet" | "teal";

const TONES: readonly BranchTone[] = ["crimson", "pine", "amber", "sky", "violet", "teal"];

export function groupBranchTone(index: number): BranchTone {
  return TONES[((index % TONES.length) + TONES.length) % TONES.length]!;
}

export interface MindMapPoint {
  x: number;
  y: number;
}

export interface MindMapLeafNode {
  kind: "member" | "add_member" | "unassigned";
  key: string;
  groupId: string | null;
  employee: EmployeeView | null;
  isLeader: boolean;
  tone: BranchTone | "muted";
  x: number;
  y: number;
  w: number;
  h: number;
  inPoint: MindMapPoint;
}

export interface MindMapBranchNode {
  kind: "group" | "unassigned_bucket";
  key: string;
  group: Group | null;
  tone: BranchTone | "muted";
  collapsed: boolean;
  memberCount: number;
  x: number;
  y: number;
  w: number;
  h: number;
  inPoint: MindMapPoint;
  outPoint: MindMapPoint;
  leaves: MindMapLeafNode[];
}

export interface MindMapEdge {
  id: string;
  from: MindMapPoint;
  to: MindMapPoint;
  tone: BranchTone | "muted";
  dashed?: boolean;
  groupId: string | null;
}

export interface MindMapLayout {
  width: number;
  height: number;
  root: {
    x: number;
    y: number;
    w: number;
    h: number;
    outPoint: MindMapPoint;
  };
  branches: MindMapBranchNode[];
  edges: MindMapEdge[];
}

export function bezierPath(a: MindMapPoint, b: MindMapPoint): string {
  const dx = Math.max(32, Math.abs(b.x - a.x) * 0.52);
  return `M ${a.x} ${a.y} C ${a.x + dx} ${a.y}, ${b.x - dx} ${b.y}, ${b.x} ${b.y}`;
}

export function computeGroupMindMapLayout(
  groups: readonly Group[],
  employees: readonly EmployeeView[],
  collapsedIds: ReadonlySet<string> = new Set(),
): MindMapLayout {
  const empById = new Map(employees.map((e) => [e.id, e]));
  const assignedIds = new Set<string>();
  for (const g of groups) {
    if (g.leaderId) assignedIds.add(g.leaderId);
    for (const mid of g.memberIds) assignedIds.add(mid);
  }
  const unassigned = employees.filter((e) => !assignedIds.has(e.id));

  const groupColX = MAP_PADDING_X + ROOT_W + COL_GAP_1;
  const leafColX = groupColX + GROUP_W + COL_GAP_2;

  type BranchSpec = {
    kind: "group" | "unassigned_bucket";
    key: string;
    group: Group | null;
    tone: BranchTone | "muted";
    collapsed: boolean;
    items: { kind: "member" | "add_member" | "unassigned"; emp: EmployeeView | null; isLeader: boolean }[];
    memberCount: number;
  };

  const specs: BranchSpec[] = groups.map((g, idx) => {
    const tone = groupBranchTone(idx);
    const collapsed = collapsedIds.has(g.id);
    const orderedIds = [
      ...(g.leaderId ? [g.leaderId] : []),
      ...g.memberIds.filter((id) => id !== g.leaderId),
    ];
    const memberEmps = orderedIds.map((id) => empById.get(id)).filter((e): e is EmployeeView => !!e);
    const items = collapsed
      ? []
      : [
          ...memberEmps.map((emp) => ({
            kind: "member" as const,
            emp,
            isLeader: emp.id === g.leaderId,
          })),
          { kind: "add_member" as const, emp: null, isLeader: false },
        ];
    return {
      kind: "group",
      key: g.id,
      group: g,
      tone,
      collapsed,
      items,
      memberCount: memberEmps.length,
    };
  });

  if (unassigned.length > 0) {
    const collapsed = collapsedIds.has("__unassigned__");
    specs.push({
      kind: "unassigned_bucket",
      key: "__unassigned__",
      group: null,
      tone: "muted",
      collapsed,
      items: collapsed
        ? []
        : unassigned.map((emp) => ({ kind: "unassigned" as const, emp, isLeader: false })),
      memberCount: unassigned.length,
    });
  }

  let cursorY = MAP_PADDING_Y;
  const branches: MindMapBranchNode[] = [];
  const edges: MindMapEdge[] = [];
  let hasExpandedLeaf = false;

  for (const spec of specs) {
    const leafStackH =
      spec.items.length > 0 ? spec.items.length * LEAF_H + (spec.items.length - 1) * LEAF_GAP_Y : 0;
    const bandH = Math.max(GROUP_H, leafStackH);
    const groupY = Math.round(cursorY + (bandH - GROUP_H) / 2);
    const inPoint = { x: groupColX, y: Math.round(groupY + GROUP_H / 2) };
    const outPoint = { x: groupColX + GROUP_W, y: Math.round(groupY + GROUP_H / 2) };

    const leaves: MindMapLeafNode[] = [];
    if (spec.items.length > 0) {
      hasExpandedLeaf = true;
      let ly = Math.round(cursorY + (bandH - leafStackH) / 2);
      for (const item of spec.items) {
        const key =
          item.kind === "add_member"
            ? `${spec.key}:add`
            : `${spec.key}:${item.emp?.id ?? "unknown"}`;
        const leafIn = { x: leafColX, y: Math.round(ly + LEAF_H / 2) };
        leaves.push({
          kind: item.kind,
          key,
          groupId: spec.group?.id ?? null,
          employee: item.emp,
          isLeader: item.isLeader,
          tone: spec.tone,
          x: leafColX,
          y: ly,
          w: LEAF_W,
          h: LEAF_H,
          inPoint: leafIn,
        });
        edges.push({
          id: `e:${spec.key}->${key}`,
          from: outPoint,
          to: leafIn,
          tone: spec.tone,
          dashed: item.kind === "add_member" || spec.kind === "unassigned_bucket",
          groupId: spec.group?.id ?? null,
        });
        ly += LEAF_H + LEAF_GAP_Y;
      }
    }

    branches.push({
      kind: spec.kind,
      key: spec.key,
      group: spec.group,
      tone: spec.tone,
      collapsed: spec.collapsed,
      memberCount: spec.memberCount,
      x: groupColX,
      y: groupY,
      w: GROUP_W,
      h: GROUP_H,
      inPoint,
      outPoint,
      leaves,
    });

    cursorY += bandH + BRANCH_GAP_Y;
  }

  const contentBottom = branches.length > 0 ? cursorY - BRANCH_GAP_Y : MAP_PADDING_Y + ROOT_H;
  const height = Math.max(ROOT_H + MAP_PADDING_Y * 2, contentBottom + MAP_PADDING_Y);
  const rootY =
    branches.length > 0
      ? Math.round((branches[0]!.inPoint.y + branches[branches.length - 1]!.inPoint.y) / 2 - ROOT_H / 2)
      : Math.round((height - ROOT_H) / 2);
  const rootOut = { x: MAP_PADDING_X + ROOT_W, y: Math.round(rootY + ROOT_H / 2) };

  const rootEdges: MindMapEdge[] = branches.map((b) => ({
    id: `e:root->${b.key}`,
    from: rootOut,
    to: b.inPoint,
    tone: b.tone,
    dashed: b.kind === "unassigned_bucket",
    groupId: b.group?.id ?? null,
  }));

  const width =
    branches.length === 0
      ? MAP_PADDING_X * 2 + ROOT_W + 40
      : (hasExpandedLeaf ? leafColX + LEAF_W : groupColX + GROUP_W) + MAP_PADDING_X;

  return {
    width,
    height,
    root: {
      x: MAP_PADDING_X,
      y: rootY,
      w: ROOT_W,
      h: ROOT_H,
      outPoint: rootOut,
    },
    branches,
    edges: [...rootEdges, ...edges],
  };
}

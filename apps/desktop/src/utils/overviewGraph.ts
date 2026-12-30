import type { EnrichedWorkNode } from "../types.ts";

export interface OverviewCluster {
  id: string;
  members: EnrichedWorkNode[];
  x: number;
  y: number;
}
export interface OverviewLink {
  source: string;
  target: string;
  from: string;
  to: string;
}

// Geometry belongs only to this view. Never persist these coordinates to the editable canvas.
export const TILE_WIDTH = 164;
export const TILE_HEIGHT = 102;
const COLUMN_STEP = 226;
const ROW_STEP = 155;

export function overviewGraph(nodes: EnrichedWorkNode[], fold: boolean, focusIds: string[]) {
  const graph = layout(nodes, fold, focusIds);
  if (!fold || !graph.clusters.some(c => c.members.length > 1)) return graph;
  // A folded path occupies its first slot. All unrelated coordinates and the board scale stay fixed.
  const full = layout(nodes, false, []);
  const anchors = new Map(full.clusters.map(c => [c.id, c]));
  for (const cluster of graph.clusters) {
    const { x, y } = anchors.get(cluster.id)!;
    cluster.x = x;
    cluster.y = y;
  }
  return { ...graph, size: full.size };
}

function layout(nodes: EnrichedWorkNode[], fold: boolean, focusIds: string[]) {
  const byId = new Map(nodes.map(n => [n.id, n]));
  const incoming = new Map<string, string[]>();
  const outgoing = new Map(nodes.map(n => [n.id, [] as string[]]));
  for (const node of nodes) {
    const deps = [...new Set(node.dependsOn)].filter(id => byId.has(id) && id !== node.id);
    incoming.set(node.id, deps);
    for (const id of deps) outgoing.get(id)!.push(node.id);
  }

  // Only compress uninterrupted paths. A fork, merge, or project endpoint stays addressable.
  const linear = (id: string) => incoming.get(id)?.length === 1 && outgoing.get(id)?.length === 1;
  const paths: EnrichedWorkNode[][] = [];
  const visited = new Set<string>();
  for (const node of nodes) {
    if (!linear(node.id) || linear(incoming.get(node.id)![0])) continue;
    const path: EnrichedWorkNode[] = [];
    let id = node.id;
    while (linear(id) && !visited.has(id)) {
      visited.add(id);
      path.push(byId.get(id)!);
      id = outgoing.get(id)![0];
    }
    if (path.length > 1) paths.push(path);
  }

  const owner = new Map<string, string>();
  const clusters: OverviewCluster[] = [];
  function addCluster(members: EnrichedWorkNode[]) {
    const id = members[0].id;
    clusters.push({ id, members, x: 0, y: 0 });
    for (const n of members) owner.set(n.id, id);
  }
  if (fold) {
    const focus = new Set(focusIds);
    for (const path of paths) {
      if (!path.some(n => focus.has(n.id))) addCluster(path);
    }
  }
  for (const node of nodes) if (!owner.has(node.id)) addCluster([node]);

  const links: OverviewLink[] = [];
  const degree = new Map(clusters.map(c => [c.id, 0]));
  const next = new Map(clusters.map(c => [c.id, [] as string[]]));
  for (const [to, deps] of incoming) {
    const target = owner.get(to)!;
    for (const from of deps) {
      const source = owner.get(from)!;
      if (source === target) continue;
      links.push({ source, target, from, to });
      degree.set(target, degree.get(target)! + 1);
      next.get(source)!.push(target);
    }
  }
  const rank = new Map<string, number>();
  const queue = clusters.filter(c => !degree.get(c.id)).map(c => c.id);
  let last = 0;
  for (const id of queue) {
    const column = rank.get(id) ?? 0;
    rank.set(id, column);
    last = Math.max(last, column);
    for (const child of next.get(id)!) {
      rank.set(child, Math.max(rank.get(child) ?? 0, column + 1));
      degree.set(child, degree.get(child)! - 1);
      if (degree.get(child) === 0) queue.push(child);
    }
  }
  // A malformed cycle must not make its nodes disappear or hang the application.
  const columns = new Map<number, OverviewCluster[]>();
  for (const c of clusters) {
    const column = degree.get(c.id) ? last + 1 : rank.get(c.id)!;
    const list = columns.get(column) ?? [];
    list.push(c);
    columns.set(column, list);
  }
  const row = new Map<string, number>();
  for (const col of [...columns.keys()].sort((a, b) => a - b)) {
    const column = columns.get(col)!;
    const scores = new Map(column.map(c => {
      const prior = incoming.get(c.id)!.map(id => row.get(owner.get(id)!)).filter(v => v !== undefined);
      return [c.id, prior.length ? prior.reduce((sum, y) => sum + y, 0) / prior.length : 0];
    }));
    column.sort((a, b) => scores.get(a.id)! - scores.get(b.id)!
      || a.members[0].posY - b.members[0].posY
      || a.members[0].posX - b.members[0].posX
      || a.id.localeCompare(b.id));
    // Continue a single predecessor in its own lane when adjacent paths are shorter or folded.
    const lanes = column.map(c => {
      const deps = incoming.get(c.id)!;
      if (deps.length !== 1) return undefined;
      const parent = owner.get(deps[0])!;
      if (next.get(parent)?.length !== 1) return undefined;
      return row.get(parent);
    });
    const aligned = lanes.every((y, i) => y !== undefined && (i === 0 || y - lanes[i - 1]! >= ROW_STEP));
    column.forEach((cluster, i) => {
      cluster.x = col * COLUMN_STEP;
      cluster.y = aligned ? lanes[i]! : (i - (column.length - 1) / 2) * ROW_STEP;
      row.set(cluster.id, cluster.y);
    });
  }
  const lanes = Array.from(row.values(), y => y / ROW_STEP);
  const size = {
    columns: columns.size,
    rows: lanes.length ? Math.max(...lanes) - Math.min(...lanes) + 1 : 0,
  };
  return { clusters, links, size, foldable: paths.length > 0, hasCycle: queue.length !== clusters.length };
}

export function overviewGeometry(
  cluster: OverviewCluster,
  boardWidth: number,
  boardHeight: number,
  size: { columns: number; rows: number },
) {
  const col = cluster.x / COLUMN_STEP;
  const lane = cluster.y / ROW_STEP;
  if (boardWidth > 0 && boardWidth < 570) {
    return { position: { x: lane * 122, y: col * 80 }, width: 110, height: 50 };
  }
  const perColumn = boardWidth / Math.max(1, size.columns);
  const narrow = perColumn < 170;
  const compact = perColumn < 202;
  const perRow = boardHeight / Math.max(1, size.rows);
  const short = perRow < 122;
  const rowStep = Math.max(103, Math.min(ROW_STEP, Math.floor(perRow)));
  const width = narrow ? 113 : compact ? 136 : TILE_WIDTH;
  const gap = narrow ? 40 : compact ? 50 : COLUMN_STEP - TILE_WIDTH;
  return {
    position: { x: col * (width + gap), y: lane * rowStep },
    width,
    height: short ? 80 : TILE_HEIGHT,
  };
}

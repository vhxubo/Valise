/** 搜索结果的分组聚合与树状展开（纯函数，方便单测）。 */

import { treePrefixes } from "./ui";

export type GroupMode = "root" | "ext" | "file";

/** 统一后的结果行：文件名命中和文本命中都归到这一种形状。 */
export interface Row {
  key: string;
  kind: "file" | "text";
  path: string;
  name: string;
  dir: string;
  ext: string;
  groupId: string;
  groupName: string;
  rootName: string;
  rootPath: string;
  line: number;
  text: string;
  size: number;
  modified: number;
}

/** 一个可折叠的分组段。 */
export interface Section {
  key: string;
  title: string;
  subtitle: string;
  count: number;
  rows: Row[];
}

export function fromFileHits(hits: readonly any[]): Row[] {
  return hits.map((h) => ({
    key: `f:${h.path}`,
    kind: "file" as const,
    path: h.path,
    name: h.name,
    dir: h.relativeDir || h.rootPath,
    ext: h.ext,
    groupId: h.groupId,
    groupName: h.groupName,
    rootName: h.rootName,
    rootPath: h.rootPath,
    line: 0,
    text: "",
    size: h.size,
    modified: h.modified,
  }));
}

export function fromTextHits(hits: readonly any[]): Row[] {
  return hits.map((h) => ({
    key: `t:${h.path}:${h.line}:${h.column}`,
    kind: "text" as const,
    path: h.path,
    name: h.name,
    dir: h.relativeDir || h.rootPath,
    ext: h.ext,
    groupId: h.groupId,
    groupName: h.groupName,
    rootName: h.rootName,
    rootPath: h.rootPath,
    line: h.line,
    text: h.text,
    size: 0,
    modified: 0,
  }));
}

/**
 * 按「固定文件夹/分组」「扩展名」「单个文件」聚合。
 * 顺序保持后端给的顺序（后端已按 分组 → 根目录 → 路径 → 行号 排好）。
 */
export function buildSections(mode: GroupMode, rows: Row[]): Section[] {
  if (rows.length === 0) return [];
  const map = new Map<string, Section>();
  for (const row of rows) {
    let key: string;
    let title: string;
    let subtitle: string;
    if (mode === "ext") {
      const ext = row.ext || "无后缀";
      key = `e:${ext}`;
      title = row.ext ? `.${row.ext}` : "无后缀";
      subtitle = "";
    } else if (mode === "file") {
      key = `p:${row.path.toLowerCase()}`;
      title = row.name;
      subtitle = row.dir;
    } else {
      key = `r:${row.groupId}:${row.rootPath.toLowerCase()}`;
      title = row.rootName;
      subtitle = row.groupName;
    }
    let section = map.get(key);
    if (!section) {
      section = { key, title, subtitle, count: 0, rows: [] };
      map.set(key, section);
    }
    section.rows.push(row);
    section.count = section.rows.length;
  }
  const out = Array.from(map.values());
  if (mode === "ext") {
    out.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
  } else if (mode === "file") {
    out.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));
  }
  return out;
}

/** 当前分组模式下所有段的 key（用于「全部展开 / 全部收起」）。 */
export function sectionKeys(sections: Section[]): string[] {
  return sections.map((s) => s.key);
}


// ---- 树状展示 -------------------------------------------------------------

export type SearchTreeKind = "root" | "dir" | "file" | "hit";

/** 树状视图里的一行（目录 / 文件 / 文本命中）。 */
export interface SearchTreeRow {
  key: string;
  kind: SearchTreeKind;
  depth: number;
  /** `├─` / `└─` / `│` 拼出的树状前缀（根节点为空串）。 */
  prefix: string;
  label: string;
  subtitle: string;
  expanded: boolean;
  hasChildren: boolean;
  /** 该节点下的文件数（文本文件按命中行数计）。 */
  count: number;
  /** 文件名命中 / 文本命中对应的结果行；目录与文本文件容器没有。 */
  row?: Row;
}

interface SearchNode {
  key: string;
  kind: "root" | "dir" | "file";
  label: string;
  subtitle: string;
  children: SearchNode[];
  hits: Row[];
  row?: Row;
}

/** 结果文件相对所属根目录的路径片段（兼容正反斜杠）。 */
function pathSegments(row: Row): string[] {
  const root = row.rootPath.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();
  const full = row.path.replace(/\//g, "\\");
  const lower = full.toLowerCase();
  if (lower.startsWith(`${root}\\`)) {
    return full.slice(root.length + 1).split("\\").filter(Boolean);
  }
  const dir = row.dir && row.dir.toLowerCase() !== row.rootPath.toLowerCase() ? row.dir : "";
  const rel = dir ? `${dir.replace(/\//g, "\\")}\\${row.name}` : row.name;
  return rel.split("\\").filter(Boolean);
}

function ensureDirNode(parent: SearchNode, key: string, label: string): SearchNode {
  let node = parent.children.find((c) => c.key === key && c.kind === "dir");
  if (!node) {
    node = { key, kind: "dir", label, subtitle: "", children: [], hits: [] };
    parent.children.push(node);
  }
  return node;
}

function sortSearchNodes(node: SearchNode) {
  node.children.sort((a, b) => {
    const ak = a.kind === "dir" ? 0 : 1;
    const bk = b.kind === "dir" ? 0 : 1;
    if (ak !== bk) return ak - bk;
    return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
  });
  for (const child of node.children) sortSearchNodes(child);
}

function countSearchNode(node: SearchNode): number {
  if (node.kind === "file") return node.row ? 1 : node.hits.length;
  return node.children.reduce((n, c) => n + countSearchNode(c), 0);
}

/**
 * 把搜索结果按「根目录 → 子目录 → 文件 → 文本命中行」组织成树并压平成可见行。
 * 折叠的子树不出现；顺序保持目录在前、同类按名称排序。
 */
export function buildSearchTree(
  rows: Row[],
  collapsed: Record<string, boolean> = {},
): SearchTreeRow[] {
  if (rows.length === 0) return [];
  const roots: SearchNode[] = [];
  const rootMap = new Map<string, SearchNode>();

  for (const row of rows) {
    const rootKey = `root:${row.groupId}:${row.rootPath.toLowerCase()}`;
    let root = rootMap.get(rootKey);
    if (!root) {
      root = {
        key: rootKey,
        kind: "root",
        label: row.rootName,
        subtitle: row.groupName,
        children: [],
        hits: [],
      };
      rootMap.set(rootKey, root);
      roots.push(root);
    }
    const segs = pathSegments(row);
    const fileName = segs.length > 0 ? segs[segs.length - 1] : row.name;
    const dirs = segs.slice(0, -1);
    let cur = root;
    let acc = "";
    for (const d of dirs) {
      acc = acc ? `${acc}\\${d}` : d;
      cur = ensureDirNode(cur, `${rootKey}/d/${acc.toLowerCase()}`, d);
    }
    const fileKey = `${rootKey}/f/${row.path.toLowerCase()}`;
    let fileNode = cur.children.find((c) => c.key === fileKey && c.kind === "file");
    if (!fileNode) {
      fileNode = { key: fileKey, kind: "file", label: fileName, subtitle: "", children: [], hits: [] };
      cur.children.push(fileNode);
    }
    if (row.kind === "text") {
      fileNode.hits.push(row);
    } else if (!fileNode.row) {
      fileNode.row = row;
    }
  }
  for (const root of roots) sortSearchNodes(root);

  interface FlatNode {
    key: string;
    kind: SearchTreeKind;
    depth: number;
    label: string;
    subtitle: string;
    expanded: boolean;
    hasChildren: boolean;
    count: number;
    row?: Row;
  }
  const flat: FlatNode[] = [];
  const walk = (node: SearchNode, depth: number) => {
    const hasChildren = node.kind === "file" ? node.hits.length > 0 : node.children.length > 0;
    const expanded = !collapsed[node.key];
    flat.push({
      key: node.key,
      kind: node.kind,
      depth,
      label: node.label,
      subtitle: node.subtitle,
      expanded,
      hasChildren,
      count: countSearchNode(node),
      row: node.row,
    });
    if (!hasChildren || !expanded) return;
    if (node.kind === "file") {
      for (const hit of node.hits) {
        flat.push({
          key: hit.key,
          kind: "hit",
          depth: depth + 1,
          label: hit.name,
          subtitle: "",
          expanded: false,
          hasChildren: false,
          count: 1,
          row: hit,
        });
      }
      return;
    }
    for (const child of node.children) walk(child, depth + 1);
  };
  for (const root of roots) walk(root, 0);

  const prefixes = treePrefixes(flat, (r) => r.depth);
  return flat.map((r, i) => ({ ...r, prefix: prefixes[i] }));
}

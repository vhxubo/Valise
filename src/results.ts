/** 搜索结果的分组聚合（纯函数，方便单测）。 */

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

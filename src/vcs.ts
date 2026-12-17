/** 变更模式（git / svn）的纯函数：筛选、分组、diff 行解析与统计。 */

import type { VcsChange, VcsCommit } from "valise-native";

import { treePrefixes } from "./ui";

export type DiffLineKind = "meta" | "hunk" | "add" | "del" | "ctx";

export interface DiffLine {
  kind: DiffLineKind;
  text: string;
}

/** 工作区变更按「仓库 / 根目录」分组后的一个段。 */
export interface ChangeSection {
  key: string;
  title: string;
  subtitle: string;
  repoKind: string;
  /** 所属固定文件夹的绝对路径（用于根目录右键压缩 / 打开等操作）。 */
  rootPath: string;
  count: number;
  changes: VcsChange[];
}

/** 状态码 → 中文（历史记录里由后端给出，这里只做兜底）。 */
const STATUS_TEXT: Record<string, string> = {
  M: "修改",
  A: "新增",
  D: "删除",
  R: "重命名",
  C: "复制",
  "?": "未跟踪",
  U: "冲突",
  "!": "缺失",
  O: "阻塞",
  G: "合并",
  I: "不完整",
};

export function statusText(status: string, fallback = ""): string {
  return STATUS_TEXT[status] ?? (fallback || status || "变更");
}

/** 路径关键词筛选（大小写不敏感，匹配相对路径 / 旧路径 / 文件名）。 */
export function changeMatches(c: VcsChange, filter: string): boolean {
  const q = filter.trim().toLowerCase();
  if (!q) return true;
  const hay = `${c.relativePath ?? ""}\n${c.oldRelativePath ?? ""}\n${c.name ?? ""}`.toLowerCase();
  return hay.includes(q);
}

/** 状态码归一（缺省按修改 M 处理，与 statusSummary 保持一致）。 */
export function normalizeStatus(status: string | undefined): string {
  return String(status || "M");
}

/** 是否被状态标签反选排除。`excluded` 为空 = 全选（默认）。 */
export function statusExcluded(c: VcsChange, excluded: readonly string[] = []): boolean {
  return excluded.includes(normalizeStatus(c.status));
}

export function filterChanges(
  changes: readonly VcsChange[],
  filter: string,
  excludedStatuses: readonly string[] = [],
): VcsChange[] {
  return changes.filter((c) => changeMatches(c, filter) && !statusExcluded(c, excludedStatuses));
}

/** 工作区变更按「所属根目录」分组（保持后端给的仓库顺序与文件顺序）。 */
export function buildChangeSections(
  changes: readonly VcsChange[],
  filter: string,
  excludedStatuses: readonly string[] = [],
): ChangeSection[] {
  const map = new Map<string, ChangeSection>();
  for (const c of changes) {
    if (!changeMatches(c, filter) || statusExcluded(c, excludedStatuses)) continue;
    const key = `${c.groupId}:${String(c.rootPath).toLowerCase()}:${c.repoKind}`;
    let section = map.get(key);
    if (!section) {
      section = {
        key,
        title: c.rootName,
        subtitle: `${c.groupName} · ${c.repoKind}`,
        repoKind: c.repoKind,
        rootPath: c.rootPath,
        count: 0,
        changes: [],
      };
      map.set(key, section);
    }
    section.changes.push(c);
    section.count = section.changes.length;
  }
  return Array.from(map.values());
}

/**
 * 历史记录筛选：关键词命中提交信息 / 作者 / 短 id 时保留整条提交；
 * 否则只保留路径匹配的文件；没有文件的提交被丢掉。
 */
export function filterCommits(commits: readonly VcsCommit[], filter: string): VcsCommit[] {
  const q = filter.trim().toLowerCase();
  const out: VcsCommit[] = [];
  for (const commit of commits) {
    const metaHit =
      !q ||
      `${commit.message ?? ""}\n${commit.author ?? ""}\n${commit.shortId ?? ""}\n${commit.id ?? ""}`
        .toLowerCase()
        .includes(q);
    if (metaHit) {
      out.push(commit);
      continue;
    }
    const files = (commit.files ?? []).filter((f) => changeMatches(f, q));
    if (files.length > 0) out.push({ ...commit, files });
  }
  return out;
}

/** 把 unified diff 文本拆成带类型的行，供界面着色。 */
export function parseDiffLines(text: string): DiffLine[] {
  if (!text) return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  // 末尾换行会多出一个空串，去掉
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.map((raw) => ({ kind: classifyDiffLine(raw), text: raw.replace(/\t/g, "    ") }));
}

export function classifyDiffLine(line: string): DiffLineKind {
  if (line.startsWith("@@")) return "hunk";
  if (
    line.startsWith("diff --git") ||
    line.startsWith("index ") ||
    line.startsWith("new file mode") ||
    line.startsWith("deleted file mode") ||
    line.startsWith("old mode") ||
    line.startsWith("new mode") ||
    line.startsWith("similarity index") ||
    line.startsWith("rename from") ||
    line.startsWith("rename to") ||
    line.startsWith("copy from") ||
    line.startsWith("copy to") ||
    line.startsWith("--- ") ||
    line.startsWith("+++ ") ||
    line.startsWith("Index: ") ||
    line.startsWith("======") ||
    line.startsWith("\\ No newline")
  ) {
    return "meta";
  }
  if (line.startsWith("+")) return "add";
  if (line.startsWith("-")) return "del";
  return "ctx";
}

/** 统计 diff 里的新增 / 删除行数（不算 --- / +++ 文件头）。 */
export function diffStats(text: string): { add: number; del: number } {
  let add = 0;
  let del = 0;
  if (!text) return { add, del };
  for (const raw of text.replace(/\r\n/g, "\n").split("\n")) {
    if (raw.startsWith("+++") || raw.startsWith("---")) continue;
    if (raw.startsWith("+")) add += 1;
    else if (raw.startsWith("-")) del += 1;
  }
  return { add, del };
}

/** 工作区状态汇总（按状态码计数，固定顺序）。 */
export function statusSummary(changes: readonly VcsChange[]): Array<{ status: string; text: string; count: number }> {
  const order = ["M", "A", "D", "R", "C", "?", "U", "!"];
  const counts = new Map<string, number>();
  for (const c of changes) {
    const k = String(c.status || "M");
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  const keys = [
    ...order.filter((k) => counts.has(k)),
    ...Array.from(counts.keys()).filter((k) => !order.includes(k)),
  ];
  return keys.map((k) => ({ status: k, text: statusText(k), count: counts.get(k) ?? 0 }));
}

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

/** Unix 秒 → 本地时间 `YYYY-MM-DD HH:mm`。 */
export function formatTimestamp(ts: number): string {
  if (!ts || ts <= 0) return "";
  const d = new Date(ts * 1000);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

/** 选择文件用的稳定 key（工作区按路径，历史按 提交 + 路径）。 */
export function changeKey(c: VcsChange): string {
  return `${c.commitId ?? ""}:${String(c.path ?? "").toLowerCase()}`;
}

// ---- 工作区写操作入口（右键菜单 / diff 头部共用） -------------------------

/** 右键菜单 / diff 头部可用的写操作类别。 */
export type VcsRowAction = "stage" | "unstage" | "discard" | "delete";

/** 一个写操作入口的描述（菜单与 diff 头部由同源数据决定可见性）。 */
export interface VcsRowMenuItem {
  action: VcsRowAction;
  /** 右键菜单文案。 */
  label: string;
  /** diff 头部短文案。 */
  headerLabel: string;
  /** 危险操作：需要二次确认，菜单用 destructive 样式。 */
  destructive: boolean;
  confirmTitle: string;
  confirmBody: string;
  /** svn 的 discard 语义：还原（revert）还是删除（delete）；非 svn 为空串。 */
  svnVerb?: "revert" | "delete";
}

/** 工作区变更是否可以纳入提交：git 全部可提交（提交时自动暂存）；svn 未纳入版本控制的 `?` 需先 add。 */
export function isCommittable(c: VcsChange): boolean {
  if (c.commitId) return false;
  const kind = String(c.repoKind || "").toLowerCase();
  if (kind === "svn") return c.status !== "?";
  return true;
}

/** 提交勾选的稳定 key（工作区按绝对路径小写）。 */
export function commitKey(c: VcsChange): string {
  return String(c.path || "").toLowerCase();
}

/** git 暂存区是否有该文件的改动（X 非空、非非法值）。 */
export function isGitStaged(c: VcsChange): boolean {
  const x = c.indexStatus ?? "";
  return x.length > 0 && x !== " " && x !== "?";
}

/** git 工作区是否有该文件的改动（Y 非空；未跟踪 `??` 的 Y 为 `?`，也算可暂存）。 */
export function isGitUnstaged(c: VcsChange): boolean {
  const y = c.worktreeStatus ?? "";
  return y.length > 0 && y !== " ";
}

/** 工作区变更行 / diff 头部的操作入口（按仓库类型与状态决定可见性）。 */
export function vcsRowMenu(c: VcsChange, repoKind?: string): VcsRowMenuItem[] {
  const kind = String(repoKind || c.repoKind || "").toLowerCase();
  const name = c.name || c.path;
  const items: VcsRowMenuItem[] = [];

  if (kind === "svn") {
    if (c.status === "?") {
      items.push({
        action: "stage",
        label: "添加到版本库",
        headerLabel: "添加",
        destructive: false,
        confirmTitle: "",
        confirmBody: "",
      });
    }
    const revertible = ["M", "A", "D", "!", "R", "U"].includes(c.status);
    if (revertible) {
      items.push({
        action: "discard",
        label: "还原更改…",
        headerLabel: "还原",
        destructive: true,
        confirmTitle: "还原更改",
        confirmBody: `确定要还原「${name}」的更改吗？还原后无法恢复。`,
        svnVerb: "revert",
      });
    }
    const versioned = !["?", "A", "D", "!"].includes(c.status);
    if (versioned) {
      items.push({
        action: "discard",
        label: "从版本库删除…",
        headerLabel: "删除",
        destructive: true,
        confirmTitle: "从版本库删除",
        confirmBody: `确定要从版本库删除「${name}」吗？删除会标记为待提交，提交后生效。`,
        svnVerb: "delete",
      });
    }
    return items;
  }

  const unstaged = isGitUnstaged(c);
  const staged = isGitStaged(c);
  if (unstaged) {
    items.push({
      action: "stage",
      label: "暂存",
      headerLabel: "暂存",
      destructive: false,
      confirmTitle: "",
      confirmBody: "",
    });
  }
  if (staged) {
    items.push({
      action: "unstage",
      label: "取消暂存",
      headerLabel: "取消暂存",
      destructive: false,
      confirmTitle: "",
      confirmBody: "",
    });
  }
  const untracked = c.status === "?";
  // 已跟踪且有未暂存改动才可丢弃（未跟踪文件走「删除文件」，不在此处理）。
  if (!untracked && unstaged) {
    items.push({
      action: "discard",
      label: "丢弃更改…",
      headerLabel: "丢弃",
      destructive: true,
        confirmTitle: "丢弃更改",
        confirmBody: `确定要丢弃「${name}」的未提交更改吗？丢弃后无法恢复。`,
      });
  }
  if (untracked) {
    items.push({
      action: "delete",
      label: "删除文件…",
      headerLabel: "删除",
      destructive: true,
      confirmTitle: "删除文件",
      confirmBody: `确定要把「${name}」移到回收站吗？`,
    });
  }
  return items;
}


// ---- 树状展示 -------------------------------------------------------------

/** 变更文件树里的一行（目录或文件）。 */
export interface ChangeTreeRow {
  key: string;
  kind: "dir" | "file";
  depth: number;
  /** `├─` / `└─` / `│` 拼出的树状前缀（相对所属 section / commit 的根）。 */
  prefix: string;
  label: string;
  hasChildren: boolean;
  expanded: boolean;
  /** 目录下的文件数（文件为 1）。 */
  count: number;
  /** 目录行的绝对路径；文件行没有（用 change.path）。 */
  path: string;
  /** 文件行对应的变更；目录没有。 */
  change?: VcsChange;
}

interface ChangeNode {
  key: string;
  kind: "dir" | "file";
  label: string;
  /** 目录的绝对路径（反斜杠），从首个落入该目录的变更推导。 */
  path: string;
  children: ChangeNode[];
  change?: VcsChange;
}

/** 把绑定根目录与相对目录段拼成绝对路径（反斜杠，去掉重复分隔符）。 */
function joinDir(rootPath: string, relativeDir: string): string {
  const root = String(rootPath || "").replace(/[\\/]+$/, "");
  const rel = String(relativeDir || "").replace(/^[\\/]+/, "");
  if (!rel) return root;
  return root ? `${root}\\${rel}` : rel;
}

/**
 * 把一组变更文件按相对路径组织成目录树并压平成可见行。
 *
 * `scope` 用于区分不同 section / 提交的折叠键，避免同名目录互相影响。
 * 顶层从 depth 1 开始：调用方渲染的 section 标题 / 提交卡片就是第 0 层的根，
 * 树状连接线从它下面画出来。
 */
export function buildChangeTree(
  changes: readonly VcsChange[],
  collapsed: Record<string, boolean> = {},
  scope = "",
): ChangeTreeRow[] {
  if (changes.length === 0) return [];
  const roots: ChangeNode[] = [];
  const base = scope ? `${scope}:` : "";

  for (const c of changes) {
    const rel = (c.relativePath || c.name || c.path || "").replace(/\//g, "\\");
    const segs = rel.split("\\").filter(Boolean);
    const fileName = segs.length > 0 ? segs[segs.length - 1] : c.name;
    const dirs = segs.slice(0, -1);
    let siblings = roots;
    let acc = "";
    for (const d of dirs) {
      acc = acc ? `${acc}\\${d}` : d;
      const key = `${base}d:${acc.toLowerCase()}`;
      let node = siblings.find((n) => n.key === key && n.kind === "dir");
      if (!node) {
        node = { key, kind: "dir", label: d, path: joinDir(c.rootPath, acc), children: [] };
        siblings.push(node);
      }
      siblings = node.children;
    }
    const fileKey = `${base}f:${String(c.path || rel).toLowerCase()}`;
    if (!siblings.some((n) => n.key === fileKey)) {
      siblings.push({ key: fileKey, kind: "file", label: fileName, path: "", children: [], change: c });
    }
  }

  const sortNodes = (nodes: ChangeNode[]) => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.label.localeCompare(b.label, undefined, { sensitivity: "base" });
    });
    for (const n of nodes) if (n.children.length > 0) sortNodes(n.children);
  };
  sortNodes(roots);

  const countNode = (n: ChangeNode): number =>
    n.kind === "file" ? 1 : n.children.reduce((sum, c) => sum + countNode(c), 0);

  interface FlatNode {
    key: string;
    kind: "dir" | "file";
    depth: number;
    label: string;
    hasChildren: boolean;
    expanded: boolean;
    count: number;
    path: string;
    change?: VcsChange;
  }
  const flat: FlatNode[] = [];
  const walk = (n: ChangeNode, depth: number) => {
    const hasChildren = n.kind === "dir" && n.children.length > 0;
    const expanded = !collapsed[n.key];
    flat.push({
      key: n.key,
      kind: n.kind,
      depth,
      label: n.label,
      hasChildren,
      expanded,
      count: countNode(n),
      path: n.path,
      change: n.change,
    });
    if (!hasChildren || !expanded) return;
    for (const child of n.children) walk(child, depth + 1);
  };
  for (const root of roots) walk(root, 1);

  const prefixes = treePrefixes(flat, (r) => r.depth);
  return flat.map((r, i) => ({ ...r, prefix: prefixes[i] }));
}

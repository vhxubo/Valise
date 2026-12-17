// 变更模式纯函数单测：筛选、分组、diff 行分类与统计。
import { expect, test } from "nsh/test";

import {
  buildChangeSections,
  buildChangeTree,
  classifyDiffLine,
  commitKey,
  diffStats,
  filterChanges,
  filterCommits,
  formatTimestamp,
  isCommittable,
  isGitStaged,
  isGitUnstaged,
  parseDiffLines,
  statusSummary,
  vcsRowMenu,
} from "./vcs";

const change = (over: Record<string, unknown> = {}) => ({
  path: "C:\\repo\\src\\a.ts",
  name: "a.ts",
  relativePath: "src\\a.ts",
  oldRelativePath: "",
  oldPath: "",
  ext: "ts",
  status: "M",
  statusText: "修改",
  indexStatus: " ",
  worktreeStatus: "M",
  groupId: "default",
  groupName: "默认",
  rootPath: "C:\\repo",
  rootName: "repo",
  repoKind: "git",
  repoRoot: "C:\\repo",
  commitId: "",
  ...over,
});

test("工作区变更按根目录分组并按关键词筛选", () => {
  const list = [
    change(),
    change({ name: "b.rs", relativePath: "src\\b.rs", path: "C:\\repo\\src\\b.rs", status: "A", statusText: "新增" }),
    change({ name: "c.md", relativePath: "docs\\c.md", path: "C:\\other\\docs\\c.md", rootPath: "C:\\other", rootName: "other", groupId: "g2", repoKind: "svn" }),
  ];
  const sections = buildChangeSections(list, "");
  expect(sections.length).toBe(2);
  expect(sections[0].title).toBe("repo");
  expect(sections[0].subtitle).toBe("默认 · git");
  expect(sections[0].count).toBe(2);
  expect(sections[1].repoKind).toBe("svn");

  const filtered = buildChangeSections(list, "b.rs");
  expect(filtered.length).toBe(1);
  expect(filtered[0].changes[0].name).toBe("b.rs");

  // 匹配旧路径（重命名前的名字）
  const renamed = [change({ name: "new.ts", relativePath: "new.ts", oldRelativePath: "old.ts", status: "R" })];
  expect(buildChangeSections(renamed, "old.ts").length).toBe(1);
  expect(buildChangeSections(list, "不存在").length).toBe(0);
});

test("工作区状态反选：默认全选，排除指定状态后隐藏对应文件", () => {
  const list = [
    change({ status: "M" }),
    change({ name: "b.rs", relativePath: "src\\b.rs", path: "C:\\repo\\src\\b.rs", status: "A", statusText: "新增" }),
    change({ name: "c.txt", relativePath: "c.txt", path: "C:\\repo\\c.txt", status: "?", statusText: "未跟踪" }),
    change({ name: "d.txt", relativePath: "d.txt", path: "C:\\repo\\d.txt", status: "!", statusText: "缺失" }),
  ];
  // 默认（空排除列表）= 全选
  expect(filterChanges(list, "").length).toBe(4);
  // 反选「修改」：只剩新增 / 未跟踪 / 缺失
  const noM = filterChanges(list, "", ["M"]);
  expect(noM.map((c) => c.name).join(",")).toBe("b.rs,c.txt,d.txt");
  // 多个状态同时反选
  const noMA = filterChanges(list, "", ["M", "A"]);
  expect(noMA.map((c) => c.name).join(",")).toBe("c.txt,d.txt");
  // 全部反选 → 空列表
  expect(filterChanges(list, "", ["M", "A", "?", "!"]).length).toBe(0);
  // 与关键词筛选叠加生效
  expect(filterChanges(list, "b.rs", ["M"]).map((c) => c.name).join(",")).toBe("b.rs");
  expect(filterChanges(list, "b.rs", ["A"]).length).toBe(0);
  // 分组视图同样遵循状态反选
  const sections = buildChangeSections(list, "", ["M", "!"]);
  expect(sections.length).toBe(1);
  expect(sections[0].changes.map((c) => c.status).join(",")).toBe("A,?");
});

test("历史筛选：命中提交信息保留整条，否则只留匹配的文件", () => {
  const commits = [
    {
      id: "aaaa1111",
      shortId: "aaaa111",
      author: "alice",
      timestamp: 1797311375,
      message: "feat: 新增变更视图",
      files: [change({ commitId: "aaaa1111" }), change({ commitId: "aaaa1111", name: "b.rs", relativePath: "src\\b.rs" })],
    },
    {
      id: "bbbb2222",
      shortId: "bbbb222",
      author: "bob",
      timestamp: 1797311000,
      message: "fix: 修正路径",
      files: [change({ commitId: "bbbb2222", name: "c.md", relativePath: "docs\\c.md" })],
    },
  ];
  expect(filterCommits(commits, "").length).toBe(2);
  expect(filterCommits(commits, "alice").length).toBe(1);
  expect(filterCommits(commits, "alice")[0].files.length).toBe(2);
  expect(filterCommits(commits, "bbbb222").length).toBe(1);

  const byFile = filterCommits(commits, "b.rs");
  expect(byFile.length).toBe(1);
  expect(byFile[0].files.length).toBe(1);
  expect(byFile[0].files[0].name).toBe("b.rs");

  expect(filterCommits(commits, "zzz").length).toBe(0);
});

test("diff 行分类与新增删除统计", () => {
  const text = [
    "diff --git a/a.ts b/a.ts",
    "index 111..222 100644",
    "--- a/a.ts",
    "+++ b/a.ts",
    "@@ -1,2 +1,2 @@",
    " const x = 1;",
    "-const y = 2;",
    "+const y = 3;",
    "\\ No newline at end of file",
    "",
  ].join("\n");
  const lines = parseDiffLines(text);
  expect(lines.length).toBe(9);
  expect(lines[0].kind).toBe("meta");
  expect(lines[4].kind).toBe("hunk");
  expect(lines[5].kind).toBe("ctx");
  expect(lines[6].kind).toBe("del");
  expect(lines[7].kind).toBe("add");
  expect(lines[8].kind).toBe("meta");
  expect(diffStats(text)).toEqual({ add: 1, del: 1 });

  // svn 风格头部
  expect(classifyDiffLine("Index: a.txt")).toBe("meta");
  expect(classifyDiffLine("===================================================================")).toBe("meta");
  expect(classifyDiffLine("+added")).toBe("add");
  expect(parseDiffLines("").length).toBe(0);
});

test("状态汇总与时间格式化", () => {
  const sum = statusSummary([
    change({ status: "M" }),
    change({ status: "M" }),
    change({ status: "?" }),
    change({ status: "A" }),
  ]);
  expect(sum.map((s) => `${s.status}:${s.count}`).join(",")).toBe("M:2,A:1,?:1");
  expect(formatTimestamp(0)).toBe("");
  const ts = Math.floor(new Date(2026, 11, 15, 9, 5).getTime() / 1000);
  expect(formatTimestamp(ts)).toBe("2026-12-15 09:05");
});


test("git 暂存 / 未暂存判定与行操作入口", () => {
  // " M"：仅工作区修改；"M "：仅暂存；"MM"：两者都有；"??"：未跟踪
  const unstaged = change({ status: "M", indexStatus: " ", worktreeStatus: "M" });
  const staged = change({ status: "A", indexStatus: "A", worktreeStatus: " " });
  const both = change({ status: "M", indexStatus: "M", worktreeStatus: "M" });
  const untracked = change({ status: "?", indexStatus: "?", worktreeStatus: "?" });

  expect(isGitStaged(unstaged)).toBe(false);
  expect(isGitUnstaged(unstaged)).toBe(true);
  expect(isGitStaged(staged)).toBe(true);
  expect(isGitUnstaged(staged)).toBe(false);
  expect(isGitStaged(both)).toBe(true);
  expect(isGitUnstaged(both)).toBe(true);
  expect(isGitStaged(untracked)).toBe(false);
  expect(isGitUnstaged(untracked)).toBe(true);

  // 仅未暂存：暂存 + 丢弃
  expect(vcsRowMenu(unstaged, "git").map((i) => i.label)).toEqual(["暂存", "丢弃更改…"]);
  expect(vcsRowMenu(unstaged, "git").map((i) => i.action)).toEqual(["stage", "discard"]);
  expect(vcsRowMenu(unstaged, "git")[1].destructive).toBe(true);
  // 仅暂存：取消暂存
  expect(vcsRowMenu(staged, "git").map((i) => i.action)).toEqual(["unstage"]);
  // MM：三项都在，顺序 暂存 → 取消暂存 → 丢弃；diff 头部最多取前两个
  const mm = vcsRowMenu(both, "git");
  expect(mm.map((i) => i.action)).toEqual(["stage", "unstage", "discard"]);
  expect(mm.map((i) => i.headerLabel)).toEqual(["暂存", "取消暂存", "丢弃"]);
  // 未跟踪：可暂存，但不能走丢弃（走删除文件，进回收站）
  const un = vcsRowMenu(untracked, "git");
  expect(un.map((i) => i.action)).toEqual(["stage", "delete"]);
  expect(un[1].label).toBe("删除文件…");
  expect(un[1].destructive).toBe(true);
  expect(un[1].confirmBody).toContain("a.ts");
});

test("提交可选项判定：git 全部可提交，svn 未纳入版本控制的文件不可提交", () => {
  const gitMod = change({ repoKind: "git", status: "M" });
  const gitUntracked = change({ repoKind: "git", status: "?", indexStatus: "?", worktreeStatus: "?" });
  const svnMod = change({ repoKind: "svn", status: "M", indexStatus: "", worktreeStatus: "" });
  const svnUntracked = change({ repoKind: "svn", status: "?", indexStatus: "", worktreeStatus: "" });
  const history = change({ repoKind: "git", commitId: "abc", path: "C:////repo////a.ts" });

  expect(isCommittable(gitMod)).toBe(true);
  expect(isCommittable(gitUntracked)).toBe(true);
  expect(isCommittable(svnMod)).toBe(true);
  expect(isCommittable(svnUntracked)).toBe(false);
  expect(isCommittable(history)).toBe(false);
  // 提交勾选 key 用绝对路径小写，便于跨仓库多选去重
  expect(commitKey(change({ path: "C:////Repo////A.ts" }))).toBe("c:////repo////a.ts");
});

test("svn 行操作入口：无暂存区，按状态区分添加 / 还原 / 删除", () => {
  const unversioned = change({ repoKind: "svn", status: "?", indexStatus: "", worktreeStatus: "" });
  const added = change({ repoKind: "svn", status: "A", indexStatus: "", worktreeStatus: "" });
  const modified = change({ repoKind: "svn", status: "M", indexStatus: "", worktreeStatus: "" });

  // 未纳入版本控制：只显示添加到版本库，不出现暂存 / 取消暂存
  const un = vcsRowMenu(unversioned, "svn");
  expect(un.map((i) => i.label)).toEqual(["添加到版本库"]);
  expect(un[0].action).toBe("stage");
  // 已添加：可还原，不能删除
  expect(vcsRowMenu(added, "svn").map((i) => i.label)).toEqual(["还原更改…"]);
  expect(vcsRowMenu(added, "svn")[0].svnVerb).toBe("revert");
  // 已修改：还原 + 从版本库删除；都走 vcs_discard 但 svnVerb 不同
  const mod = vcsRowMenu(modified, "svn");
  expect(mod.map((i) => i.label)).toEqual(["还原更改…", "从版本库删除…"]);
  expect(mod.map((i) => i.action)).toEqual(["discard", "discard"]);
  expect(mod.map((i) => i.svnVerb)).toEqual(["revert", "delete"]);
  expect(mod.every((i) => i.destructive)).toBe(true);
  // svn 任何状态都不出现暂存 / 取消暂存
  for (const c of [unversioned, added, modified]) {
    const labels = vcsRowMenu(c, "svn").map((i) => i.label);
    expect(labels).not.toContain("暂存");
    expect(labels).not.toContain("取消暂存");
  }
});

test("变更文件树：目录层级、树状前缀与折叠", () => {
  const list = [
    change(),
    change({ name: "b.rs", relativePath: "src\\b.rs", path: "C:////repo////src////b.rs" }),
    change({ name: "c.md", relativePath: "docs\\c.md", path: "C:////repo////docs////c.md" }),
  ];
  const tree = buildChangeTree(list, {}, "s");
  // 目录在前且按名称排序；顶层从 depth 1 开始（section / 提交卡片是根）。
  expect(tree[0].kind).toBe("dir");
  expect(tree[0].label).toBe("docs");
  expect(tree[0].depth).toBe(1);
  expect(tree[0].prefix).toBe("├─ ");
  expect(tree[0].count).toBe(1);
  // docs 下的 c.md 延续竖线。
  const c = tree.find((r) => r.label === "c.md");
  expect(c!.depth).toBe(2);
  expect(c!.prefix).toBe("│  └─ ");

  // 折叠 docs 目录后只隐藏它的子文件，src 下的文件不受影响。
  const docs = tree.find((r) => r.label === "docs")!;
  const folded = buildChangeTree(list, { [docs.key]: true }, "s");
  expect(folded.some((r) => r.label === "c.md")).toBe(false);
  expect(folded.some((r) => r.label === "a.ts")).toBe(true);

  // 不同 scope 的折叠键互不影响。
  const other = buildChangeTree(list, { [docs.key]: true }, "other");
  expect(other.some((r) => r.label === "c.md")).toBe(true);
});

test("变更文件树：目录行带绝对路径，供右键压缩 zip 使用", () => {
  const list = [
    change(),
    change({ name: "b.rs", relativePath: "src\\b.rs", path: "C:\\repo\\src\\b.rs" }),
    change({
      name: "c.md",
      relativePath: "docs\\api\\c.md",
      path: "C:\\repo\\docs\\api\\c.md",
    }),
  ];
  const tree = buildChangeTree(list);
  expect(tree.find((r) => r.label === "src")!.path).toBe("C:\\repo\\src");
  expect(tree.find((r) => r.label === "docs")!.path).toBe("C:\\repo\\docs");
  expect(tree.find((r) => r.label === "api")!.path).toBe("C:\\repo\\docs\\api");
  // 文件行自身不带目录路径，仍用 change.path。
  const file = tree.find((r) => r.label === "a.ts")!;
  expect(file.path).toBe("");
  expect(file.change!.path).toBe("C:\\repo\\src\\a.ts");

  // 根目录路径去掉尾部斜杠后再拼接，避免出现双分隔符。
  const rooted = buildChangeTree([
    change({ rootPath: "C:\\repo\\", relativePath: "src\\a.ts", path: "C:\\repo\\src\\a.ts" }),
  ]);
  expect(rooted.find((r) => r.label === "src")!.path).toBe("C:\\repo\\src");
});

/** 变更模式：左侧工作区修改 / 历史提交文件列表，右侧 diff 预览与打开入口。 */

import { Scroll, Text, View } from "nsh";
import { ContextMenu, MenuItem, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import type { CustomMenu, VcsChange } from "valise-native";

import {
  clearVcsStatusFilter,
  config,
  copyPath,
  isVcsSelected,
  isVcsStatusActive,
  openElevated,
  openInPowerShell,
  openVcsChange,
  query,
  reveal,
  runCustomMenu,
  selectVcsChange,
  setVcsDiffWidth,
  toggleTreeCollapsed,
  toggleVcsCommit,
  toggleVcsStatus,
  vcsChangeSections,
  vcsExcludedStatuses,
  vcsCollapsedCommits,
  VCS_DIFF_MAX_WIDTH,
  VCS_DIFF_MIN_WIDTH,
  vcsDiff,
  vcsDiffLines,
  vcsDiffLoading,
  vcsDiffStat,
  vcsDiffWidth,
  vcsHistory,
  vcsHistoryLimit,
  vcsHistoryViews,
  vcsLoading,
  vcsSelected,
  vcsStatus,
  vcsSummary,
  zoom,
  vcsTab,
  vcsVisibleCommits,
  vcsWorktreeSections,
  viewMode,
} from "../store";
import { cls, formatElapsed, isDoubleClick, shortPath } from "../ui";
import { FileIcon } from "./FileIcon";
import { TreeGuides } from "./Tree";
import type { ChangeTreeRow, DiffLineKind } from "../vcs";
import { formatTimestamp } from "../vcs";

const POPUP = "min-w-(--z-208) rounded-(--z-8) border border-border bg-popover p-(--z-4) shadow-xl";
const ITEM =
  "rounded-(--z-6) px-(--z-10) py-(--z-4) text-(length:--z-12) text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";

/** 状态码配色：修改琥珀、新增绿、删除红、重命名蓝、未跟踪灰、冲突红。 */
function statusTone(status: string): string {
  switch (status) {
    case "M":
      return "bg-warning/15 text-warning";
    case "A":
    case "C":
      return "bg-success/15 text-success";
    case "D":
    case "!":
      return "bg-destructive/15 text-destructive";
    case "R":
      return "bg-primary/15 text-primary";
    case "U":
      return "bg-destructive/20 text-destructive";
    default:
      return "bg-muted text-muted-foreground";
  }
}

function StatusBadge(props: { status: string }) {
  return (
    <View
      class={cls(
        "shrink-0 items-center justify-center rounded-(--z-4) px-(--z-4) py-px",
        statusTone(props.status),
      )}
    >
      <Text class="font-mono text-(length:--z-9) font-semibold">{props.status}</Text>
    </View>
  );
}

/** 相对路径去掉文件名后的目录部分（没有目录返回空串）。 */
function relDir(c: VcsChange): string {
  const p = c.relativePath || "";
  const i = Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/"));
  return i > 0 ? p.slice(0, i) : "";
}

/** 行内展示用的副标题：重命名显示 `旧路径 → 新路径`，否则显示所在目录。 */
function rowSubtitle(c: VcsChange): string {
  if (c.oldRelativePath) return `${c.oldRelativePath} → ${c.relativePath}`;
  return relDir(c);
}

/**
 * 双击判定状态。放在组件外：行会因为选中态变化而重渲染，
 * 状态若挂在组件实例上会被重置，第二次按下就认不出是双击了。
 */
const pressState = { at: 0, key: "" };

/** 一条文件变更行（工作区 / 历史共用）：单击看 diff，双击打开，右键更多操作。 */
function ChangeRow(props: { change: () => VcsChange; guides?: number }) {
  const c = props.change;
  const customMenus = (): CustomMenu[] =>
    (config()?.menus ?? []).filter((m) => m.enabled && m.target === "file");
  const selected = () => isVcsSelected(c());
  const rowKey = () => `${c().commitId}:${c().path}`;

  return (
    <ContextMenu
      popupClass={POPUP}
      onOpenChange={(e) => {
        if (e.open && !isVcsSelected(c())) selectVcsChange(c());
      }}
      trigger={
        <View class="flex-row items-stretch" style={{ minWidth: 0 }}>
          {props.guides ? <TreeGuides count={props.guides} /> : null}
          <View
            testID={`vcs-row-${c().name}`}
            tooltip={c().path}
            class={cls(
              "flex-1 flex-row items-center gap-(--z-6) rounded-(--z-6) border px-(--z-4) py-(--z-3)",
              props.guides ? "px-(--z-4)" : "px-(--z-6)",
              selected()
                ? "border-primary/40 bg-primary/10"
                : "border-transparent hover:bg-accent/60 active:bg-accent/80",
            )}
            style={{ minWidth: 0 }}
            onPress={(e) => {
              if (isDoubleClick(pressState, rowKey(), e.clickCount)) {
                openVcsChange(c());
                return;
              }
              selectVcsChange(c());
            }}
          >
            <StatusBadge status={c().status} />
            <FileIcon name={() => c().name} size={16} />
            <View class="flex-1 gap-0" style={{ minWidth: 0 }}>
              <Text class="text-(length:--z-12) font-medium text-foreground truncate">{c().name}</Text>
              <Text class="text-(length:--z-10) text-muted-foreground truncate">
                {rowSubtitle(c()) || "根目录"}
              </Text>
            </View>
            <Text class="shrink-0 text-(length:--z-9) text-muted-foreground">{c().statusText}</Text>
          </View>
        </View>
      }
    >
      <MenuItem class={ITEM} onSelect={() => openVcsChange(c())}>
        <Text class="text-(length:--z-12)">打开</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openInPowerShell(c().path)}>
        <Text class="text-(length:--z-12)">PowerShell 打开</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openElevated(c().path)}>
        <Text class="text-(length:--z-12)">管理员打开（白名单校验）</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => reveal(c().path)}>
        <Text class="text-(length:--z-12)">打开所在目录</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => copyPath(c().path)}>
        <Text class="text-(length:--z-12)">复制路径</Text>
      </MenuItem>
      <Each of={customMenus()}>
        {(m) => (
          <MenuItem
            class={ITEM}
            onSelect={() =>
              runCustomMenu(
                m().id,
                "file",
                c().path,
                c().groupName,
                c().rootName,
                0,
              )
            }
          >
            <Text class="text-(length:--z-12)">{m().label}</Text>
          </MenuItem>
        )}
      </Each>
    </ContextMenu>
  );
}

/** 变更文件树里的目录行（点击折叠 / 展开）。 */
function ChangeTreeDirRow(props: { node: () => ChangeTreeRow }) {
  const n = props.node;
  return (
    <View class="flex-row items-stretch" style={{ minWidth: 0 }}>
      {n().depth > 0 ? <TreeGuides count={n().depth} /> : null}
      <View
        testID={`vcs-tree-${n().label}`}
        class="flex-1 flex-row items-center gap-(--z-6) rounded-(--z-6) px-(--z-4) py-(--z-2) hover:bg-accent/50"
        style={{ minWidth: 0 }}
        onPress={() => toggleTreeCollapsed(n().key)}
      >
        <Text class="w-(--z-10) shrink-0 text-(length:--z-10) text-muted-foreground">
          {n().expanded ? "▾" : "▸"}
        </Text>
        <Text class="flex-1 text-(length:--z-11) font-medium text-foreground truncate">{n().label}</Text>
        <View class="shrink-0 rounded-full bg-muted px-(--z-6) py-px">
          <Text class="text-(length:--z-9) font-medium text-muted-foreground">{n().count}</Text>
        </View>
      </View>
    </View>
  );
}

/** 变更文件树的一行：目录走目录行，文件复用 ChangeRow。 */
function ChangeTreeItem(props: { node: () => ChangeTreeRow }) {
  const n = props.node;
  return (
    <View>
      {n().change ? (
        <ChangeRow change={() => n().change!} guides={n().depth} />
      ) : (
        <ChangeTreeDirRow node={n} />
      )}
    </View>
  );
}

function ListEmpty(props: { title: string; hint: string; tone?: "ok" }) {
  return (
    <View class="items-center justify-center gap-(--z-6) px-(--z-12) py-(--z-24)">
      <View
        class={cls(
          "size-(--z-32) items-center justify-center rounded-(--z-8) border",
          props.tone === "ok" ? "border-success/30 bg-success/10" : "border-border bg-muted/50",
        )}
      >
        <Text
          class={cls(
            "text-(length:--z-13)",
            props.tone === "ok" ? "text-success" : "text-muted-foreground",
          )}
        >
          {props.tone === "ok" ? "✓" : "∅"}
        </Text>
      </View>
      <Text class="text-(length:--z-11) font-medium text-foreground">{props.title}</Text>
      <Text class="text-center text-(length:--z-11) leading-relaxed text-muted-foreground">
        {props.hint}
      </Text>
    </View>
  );
}

/** 工作区页：按「仓库 / 根目录」分组的变更文件列表。 */
function WorktreeList() {
  const hasFilter = () => query().trim().length > 0;
  const hasStatusFilter = () => vcsExcludedStatuses().length > 0;
  const total = () => vcsStatus()?.changes.length ?? 0;
  const repoCount = () => vcsStatus()?.repos.length ?? 0;
  return (
    <Scroll class="flex-1 px-(--z-6) py-(--z-4)">
      {vcsWorktreeSections().length === 0 ? (
        vcsLoading() && !vcsStatus() ? (
          <ListEmpty title="正在读取工作区状态…" hint="正在执行 git status / svn status" />
        ) : total() === 0 ? (
          repoCount() === 0 ? (
            <ListEmpty
              title="当前范围里没有 git / svn 仓库"
              hint="只支持 git 与 svn 仓库（绑定仓库子目录也可以）；可在左侧选择具体文件夹后重试。"
            />
          ) : (
            <ListEmpty
              tone="ok"
              title="工作区干净"
              hint="没有未提交的修改。切到「历史」可以看最近几次提交改过哪些文件。"
            />
          )
        ) : (
          <ListEmpty
            title={
              hasFilter()
                ? `没有匹配「${query().trim()}」的文件`
                : hasStatusFilter()
                  ? "没有符合当前状态筛选的文件"
                  : "没有匹配的文件"
            }
            hint={
              hasFilter() && hasStatusFilter()
                ? "清空上方筛选词，或点击状态标签恢复全选。"
                : hasFilter()
                  ? "清空上方筛选词即可看到全部变更。"
                  : hasStatusFilter()
                    ? "点击上方状态标签恢复显示（或点「恢复全选」）。"
                    : "换个关键词试试。"
            }
          />
        )
      ) : (
        <Each of={vcsWorktreeSections()}>
          {(s) => (
            <View class="mb-(--z-4)">
              <View class="flex-row items-center gap-(--z-6) px-(--z-6) py-(--z-4)" style={{ minWidth: 0 }}>
                <View
                  class={cls(
                    "shrink-0 rounded-(--z-4) px-(--z-4) py-px",
                    s().repoKind === "git" ? "bg-warning/15" : "bg-primary/10",
                  )}
                >
                  <Text
                    class={cls(
                      "text-(length:--z-9) font-semibold uppercase",
                      s().repoKind === "git" ? "text-warning" : "text-primary",
                    )}
                  >
                    {s().repoKind}
                  </Text>
                </View>
                <Text class="shrink-0 text-(length:--z-11) font-semibold text-foreground truncate">
                  {s().title}
                </Text>
                <Text class="flex-1 text-(length:--z-10) text-muted-foreground truncate">{s().subtitle}</Text>
                <View class="shrink-0 rounded-full bg-primary/10 px-(--z-6) py-px">
                  <Text class="text-(length:--z-9) font-medium text-primary">{s().count}</Text>
                </View>
              </View>
              <View class="gap-0">
                {viewMode() === "tree" ? (
                  <Each of={s().treeRows}>{(t) => <ChangeTreeItem node={t} />}</Each>
                ) : (
                  <Each of={s().changes}>{(c) => <ChangeRow change={c} />}</Each>
                )}
              </View>
            </View>
          )}
        </Each>
      )}
    </Scroll>
  );
}

/** 历史页：提交卡片（可折叠）+ 该次提交改动的文件。 */
function HistoryList() {
  const views = vcsHistoryViews;
  const hasFilter = () => query().trim().length > 0;
  return (
    <Scroll class="flex-1 px-(--z-6) py-(--z-4)">
      {views().length === 0 ? (
        vcsLoading() && !vcsHistory() ? (
          <ListEmpty title="正在读取提交历史…" hint="正在执行 git log / svn log" />
        ) : (vcsHistory()?.commits.length ?? 0) === 0 ? (
          <ListEmpty
            title="没有提交记录"
            hint={
              (vcsHistory()?.warnings ?? [])[0] ||
              "当前范围里没有 git / svn 仓库，或仓库还没有任何提交。"
            }
          />
        ) : (
          <ListEmpty
            title={`没有匹配「${query().trim()}」的记录`}
            hint={hasFilter() ? "筛选会匹配提交说明、作者、提交号和文件路径。" : "换个关键词试试。"}
          />
        )
      ) : (
        <Each of={views()}>
          {(v) => {
            const c = () => v().commit;
            const collapsed = () => !!vcsCollapsedCommits()[c().id];
            return (
              <View class="mb-(--z-6) rounded-(--z-8) border border-border bg-card" style={{ minWidth: 0 }}>
                <View
                  testID={`vcs-commit-${c().shortId}`}
                  class="flex-row items-start gap-(--z-4) rounded-t-(--z-8) px-(--z-6) py-(--z-4) hover:bg-accent/50"
                  onPress={() => toggleVcsCommit(c().id)}
                >
                  <Text class="mt-(--z-2) w-(--z-10) text-(length:--z-10) text-muted-foreground">
                    {collapsed() ? "▸" : "▾"}
                  </Text>
                  <View class="gap-(--z-2)" style={{ flex: 1, minWidth: 0 }}>
                    <View class="flex-row items-center gap-(--z-4)" style={{ minWidth: 0 }}>
                      <View class="shrink-0 rounded-(--z-4) bg-primary/10 px-(--z-4) py-px">
                        <Text class="font-mono text-(length:--z-9) font-medium text-primary">
                          {c().shortId}
                        </Text>
                      </View>
                      <Text class="flex-1 text-(length:--z-11) font-medium text-foreground truncate">
                        {c().message || "（无提交说明）"}
                      </Text>
                    </View>
                    <Text class="text-(length:--z-10) text-muted-foreground truncate">
                      {c().author || "未知作者"} · {formatTimestamp(c().timestamp)} · {c().files.length}{" "}
                      个文件
                    </Text>
                  </View>
                </View>
                {collapsed() ? null : (
                  <View class="gap-0 border-t border-border px-(--z-4) py-(--z-4)">
                    {viewMode() === "tree" ? (
                      <Each of={v().treeRows}>{(t) => <ChangeTreeItem node={t} />}</Each>
                    ) : (
                      <Each of={c().files}>{(f) => <ChangeRow change={f} />}</Each>
                    )}
                  </View>
                )}
              </View>
            );
          }}
        </Each>
      )}
    </Scroll>
  );
}

function diffLineBg(kind: DiffLineKind): string {
  switch (kind) {
    case "add":
      return "bg-success/10";
    case "del":
      return "bg-destructive/10";
    case "hunk":
      return "bg-primary/5";
    default:
      return "";
  }
}

function diffLineText(kind: DiffLineKind): string {
  switch (kind) {
    case "add":
      return "text-success";
    case "del":
      return "text-destructive";
    case "hunk":
      return "text-primary";
    case "meta":
      return "text-muted-foreground";
    default:
      return "text-foreground/80";
  }
}

/** 历史文件所属提交的上下文（作者 · 时间 · 说明）。 */
function commitContext(change: VcsChange): string {
  const commits = vcsHistory()?.commits ?? [];
  const found = commits.find((c) => c.id === change.commitId);
  if (!found) return "";
  return `${found.author || "未知作者"} · ${formatTimestamp(found.timestamp)} · ${found.message || "（无提交说明）"}`;
}

/** 右侧 diff 预览：文件头 + 操作按钮 + 着色 diff 行。 */
function DiffPanel() {
  const sel = vcsSelected;
  const d = vcsDiff;
  return (
    <View testID="vcs-diff-pane" class="flex-1" style={{ minHeight: 0, minWidth: 0 }}>
      {!sel() ? (
        <View class="flex-1 items-center justify-center gap-(--z-6) p-(--z-16)">
          <View class="size-(--z-36) items-center justify-center rounded-(--z-12) border border-border bg-muted/50">
            <Text class="text-(length:--z-15) text-muted-foreground">±</Text>
          </View>
          <Text class="text-(length:--z-12) font-medium text-foreground">选择左侧文件查看 diff</Text>
          <Text class="max-w-(--z-340) text-center text-(length:--z-10) leading-relaxed text-muted-foreground">
            {vcsTab() === "worktree"
              ? "工作区页列出未提交的修改；单击文件在这里预览 diff，双击或点「打开」用编辑器打开。"
              : "历史页列出最近提交改动的文件；单击文件看它在那次提交里的改动，双击或点「打开」打开文件。"}
          </Text>
        </View>
      ) : (
        <View class="flex-1" style={{ minHeight: 0, minWidth: 0 }}>
          {/* 文件头 */}
          <View class="gap-(--z-4) border-b border-border bg-card px-(--z-8) py-(--z-6)" style={{ minWidth: 0 }}>
            <View class="flex-row items-center gap-(--z-6)" style={{ minWidth: 0 }}>
              <StatusBadge status={sel()!.status} />
              <FileIcon name={() => sel()!.name} size={16} />
              <View class="flex-1" style={{ minWidth: 0 }}>
                <Text class="text-(length:--z-12) font-semibold text-foreground truncate">
                  {sel()!.name}
                </Text>
              </View>
              {d() && !d()!.binary && !d()!.empty ? (
                <Text class="shrink-0 font-mono text-(length:--z-10) text-success">
                  +{vcsDiffStat().add}
                </Text>
              ) : null}
              {d() && !d()!.binary && !d()!.empty ? (
                <Text class="shrink-0 font-mono text-(length:--z-10) text-destructive">
                  -{vcsDiffStat().del}
                </Text>
              ) : null}
              <View
                testID="vcs-open"
                class="shrink-0 rounded-(--z-4) bg-primary px-(--z-6) py-(--z-2) hover:bg-primary/90 active:bg-primary/80"
                onPress={() => openVcsChange(sel()!)}
              >
                <Text class="text-(length:--z-10) font-medium text-primary-foreground">打开</Text>
              </View>
              <View
                testID="vcs-reveal"
                class="shrink-0 rounded-(--z-4) border border-border bg-background px-(--z-6) py-(--z-2) hover:bg-accent active:bg-accent/70"
                onPress={() => reveal(sel()!.path)}
              >
                <Text class="text-(length:--z-10) text-muted-foreground">所在目录</Text>
              </View>
              <View
                testID="vcs-copy"
                class="shrink-0 rounded-(--z-4) border border-border bg-background px-(--z-6) py-(--z-2) hover:bg-accent active:bg-accent/70"
                onPress={() => copyPath(sel()!.path)}
              >
                <Text class="text-(length:--z-10) text-muted-foreground">复制路径</Text>
              </View>
            </View>
            {sel()!.relativePath !== sel()!.name || sel()!.oldRelativePath ? (
              <Text tooltip={sel()!.path} class="text-(length:--z-10) text-muted-foreground truncate">
                {sel()!.relativePath}
                {sel()!.oldRelativePath ? `（原：${sel()!.oldRelativePath}）` : ""}
              </Text>
            ) : null}
            {sel()!.commitId ? (
              <Text class="text-(length:--z-10) text-muted-foreground truncate">
                提交 {sel()!.commitId.length > 12 ? sel()!.commitId.slice(0, 10) : sel()!.commitId}
                {" · "}
                {commitContext(sel()!)}
              </Text>
            ) : null}
          </View>

          {/* diff 正文 */}
          {vcsDiffLoading() ? (
            <View class="flex-1 items-center justify-center">
              <Text class="text-(length:--z-11) text-muted-foreground">正在加载 diff…</Text>
            </View>
          ) : d() && d()!.binary ? (
            <View class="flex-1 items-center justify-center gap-(--z-6) p-(--z-16)">
              <Text class="text-(length:--z-12) font-medium text-foreground">二进制文件</Text>
              <Text class="text-center text-(length:--z-11) text-muted-foreground">
                {d()!.message || "无法以文本形式显示 diff"}
              </Text>
            </View>
          ) : d() && d()!.empty ? (
            <View class="flex-1 items-center justify-center gap-(--z-6) p-(--z-16)">
              <Text class="text-(length:--z-12) font-medium text-foreground">没有可显示的差异</Text>
              <Text class="text-center text-(length:--z-11) text-muted-foreground">
                {d()!.message || "文件内容与对比基准一致"}
              </Text>
            </View>
          ) : d() ? (
            <View class="flex-1" style={{ minHeight: 0, minWidth: 0 }}>
              <Scroll class="flex-1 bg-muted/20 px-(--z-6) py-(--z-4)">
                <Each of={vcsDiffLines()}>
                  {(line) => (
                    <View class={cls("rounded-(--z-2) px-(--z-4)", diffLineBg(line().kind))}>
                      <Text
                        class={cls(
                          "font-mono text-(length:--z-11) leading-(--z-17)",
                          diffLineText(line().kind),
                        )}
                      >
                        {line().text || " "}
                      </Text>
                    </View>
                  )}
                </Each>
              </Scroll>
              {d()!.truncated ? (
                <View class="border-t border-warning/30 bg-warning/10 px-(--z-12) py-(--z-4)">
                  <Text class="text-(length:--z-10) text-warning">
                    diff 较长，已截断显示（可打开文件查看完整内容）
                  </Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      )}
    </View>
  );
}

/** 变更模式主视图：元信息栏 + 左列表 / 右 diff + 底部状态条。 */
export function VcsView() {
  const warnings = () =>
    vcsTab() === "worktree" ? (vcsStatus()?.warnings ?? []) : (vcsHistory()?.warnings ?? []);
  const command = () =>
    vcsTab() === "worktree" ? (vcsStatus()?.command ?? "") : (vcsHistory()?.command ?? "");
  const totalFiles = () =>
    vcsVisibleCommits().reduce((n, c) => n + (c.files?.length ?? 0), 0);

  return (
    <View class="flex-1" style={{ minHeight: 0, minWidth: 0 }}>
      {/* 元信息栏 */}
      <View
        class="flex-row items-center gap-(--z-6) border-b border-border bg-card/60 px-(--z-8) py-(--z-4)"
        style={{ minWidth: 0 }}
      >
        {vcsTab() === "worktree" ? (
          <>
            <Text class="shrink-0 text-(length:--z-11) font-medium text-foreground">
              {vcsStatus()?.changes.length ?? 0} 个文件有修改
            </Text>
            <Each of={vcsSummary()}>
              {(s) => {
                const active = () => isVcsStatusActive(s().status);
                return (
                  <View
                    testID={`vcs-status-${s().status}`}
                    tooltip={
                      active()
                        ? `点击反选：隐藏「${s().text}」文件`
                        : `已反选，点击恢复显示「${s().text}」文件`
                    }
                    class={cls(
                      "shrink-0 rounded-full border px-(--z-6) py-px hover:bg-accent active:bg-accent/70",
                      active()
                        ? "border-transparent bg-muted"
                        : "border-dashed border-border bg-transparent opacity-50",
                    )}
                    onPress={() => toggleVcsStatus(s().status)}
                  >
                    <Text
                      class={cls(
                        "text-(length:--z-10)",
                        active() ? "text-muted-foreground" : "text-muted-foreground/60",
                      )}
                    >
                      {s().text} {s().count}
                    </Text>
                  </View>
                );
              }}
            </Each>
            {vcsExcludedStatuses().length > 0 ? (
              <View
                testID="vcs-status-reset"
                tooltip="恢复显示全部状态"
                class="shrink-0 rounded-full border border-primary/30 bg-primary/10 px-(--z-6) py-px hover:bg-primary/15 active:bg-primary/20"
                onPress={() => clearVcsStatusFilter()}
              >
                <Text class="text-(length:--z-9) font-medium text-primary">恢复全选</Text>
              </View>
            ) : null}
            {vcsStatus() ? (
              <Text class="shrink-0 text-(length:--z-10) text-muted-foreground">
                · {formatElapsed(vcsStatus()!.elapsedMs)}
              </Text>
            ) : null}
          </>
        ) : (
          <>
            <Text class="shrink-0 text-(length:--z-11) font-medium text-foreground">
              {vcsHistory()?.commits.length ?? 0} 次提交
            </Text>
            <Text class="shrink-0 text-(length:--z-10) text-muted-foreground">· {totalFiles()} 个文件</Text>
            {vcsHistory() ? (
              <Text class="shrink-0 text-(length:--z-10) text-muted-foreground">
                · {formatElapsed(vcsHistory()!.elapsedMs)}
              </Text>
            ) : null}
            {vcsHistory()?.truncated ? (
              <View class="shrink-0 rounded-full bg-warning/15 px-(--z-6) py-px">
                <Text class="text-(length:--z-9) font-medium text-warning">单次提交文件过多，已截断</Text>
              </View>
            ) : null}
          </>
        )}
        {warnings().length > 0 ? (
          <Text
            tooltip={warnings().join("\n")}
            class="shrink-0 max-w-(--z-240) text-(length:--z-10) text-warning truncate"
          >
            {warnings()[0]}
            {warnings().length > 1 ? ` 等 ${warnings().length} 条` : ""}
          </Text>
        ) : null}
        <View class="flex-1" />
        {query().trim() ? (
          <View class="shrink-0 rounded-full bg-primary/10 px-(--z-6) py-px">
            <Text class="text-(length:--z-9) font-medium text-primary">筛选：{query().trim()}</Text>
          </View>
        ) : null}
        <Text
          tooltip={command()}
          class="shrink-0 max-w-(--z-200) font-mono text-(length:--z-9) text-muted-foreground/80 truncate"
        >
          {shortPath(command(), 44)}
        </Text>
      </View>

      {/* 左列表 + 右 diff：拖动中间分隔条调整 diff 预览宽度 */}
      <ResizablePanelGroup
        axis="horizontal"
        class="flex-1"
        style={{ minHeight: 0, minWidth: 0 }}
        handleClass="w-(--z-2) bg-transparent group-hover:bg-primary/40 group-active:bg-primary/70"
        handleThumbClass="h-(--z-32) w-(--z-3) rounded-full bg-muted-foreground opacity-0 transition group-hover:opacity-40 group-active:opacity-90"
        handleAccessibilityLabel="调整 diff 宽度"
      >
        <ResizablePanel minSize={120 * zoom()} class="min-h-0">
          {vcsTab() === "worktree" ? <WorktreeList /> : <HistoryList />}
        </ResizablePanel>
        <ResizablePanel
          size={vcsDiffWidth() * zoom()}
          minSize={VCS_DIFF_MIN_WIDTH * zoom()}
          maxSize={VCS_DIFF_MAX_WIDTH * zoom()}
          onResize={({ size }) => setVcsDiffWidth(size / zoom())}
          class="min-h-0"
        >
          <DiffPanel />
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* 底部状态条 */}
      <View class="flex-row items-center gap-(--z-6) border-t border-border bg-card/60 px-(--z-8) py-(--z-4)">
        <View class={cls("size-(--z-6) rounded-full", vcsLoading() ? "bg-warning" : "bg-success")} />
        <Text class="text-(length:--z-10) text-muted-foreground">
          {vcsLoading()
            ? "正在读取版本库…"
            : vcsTab() === "worktree"
              ? "工作区状态：git status / svn status"
              : `历史记录：最近 ${vcsHistoryLimit()} 次提交（git log / svn log）`}
        </Text>
        <View class="flex-1" />
        <Text class="text-(length:--z-10) text-muted-foreground">
          单击查看 diff · 双击打开文件 · 右键更多操作
        </Text>
      </View>
    </View>
  );
}

/** 变更模式：左侧工作区修改 / 历史提交文件列表，右侧 diff 预览与打开入口。 */

import { Scroll, Text, View } from "nsh";
import { Checkbox, ContextMenu, MenuItem, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import type { VcsChange } from "valise-native";

import {
  activeGroups,
  askTrashPath,
  cancelVcs,
  clearVcsCommitSelection,
  clearVcsStatusFilter,
  config,
  copyPath,
  copyText,
  handleVcsAction,
  isVcsCommitSelected,
  isVcsSelected,
  isVcsStatusActive,
  openCommitDialog,
  openElevated,
  openInPowerShell,
  openPath,
  openVcsChange,
  pushVcs,
  query,
  setPaletteInput,
  reveal,
  selectAllFolders,
  selectAllVcsCommit,
  selectFolder,
  selectVcsChange,
  setVcsCommitSelected,
  setVcsDiffWidth,
  toggleTreeCollapsed,
  toggleVcsCommit,
  toggleVcsStatus,
  vcsActionBusy,
  vcsChangeSections,
  vcsCommitCount,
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
  vcsPushBusy,
  vcsPushRepos,
  vcsScopeReady,
  vcsSelected,
  vcsStatus,
  vcsSummary,
  zoom,
  vcsTab,
  vcsVisibleCommits,
  vcsWorktreeSections,
  viewMode,
  zipDir,
} from "../store";
import { cls, fileNameOf, formatElapsed, isDoubleClick, shortPath } from "../ui";
import { AgentMenu } from "./AgentMenu";
import { FileIcon } from "./FileIcon";
import { GLYPH, IconBadge, IconButton } from "./IconButton";
import {
  CopyMoreMenu,
  CustomMenusMenu,
  MenuSection,
  OpenWithMenu,
  useMenuLater,
} from "./Menus";
import { TreeGuides } from "./Tree";
import { ZoomControl } from "./ZoomControl";
import {
  isCommittable,
  vcsRowMenu,
  type ChangeTreeRow,
  type DiffLineKind,
  type VcsRowMenuItem,
} from "../vcs";
import { formatTimestamp } from "../vcs";
import { tip } from "../tip";

const POPUP = "min-w-(--z-208) rounded-(--z-8) border border-border bg-popover p-(--z-4) shadow-xl";
const ITEM =
  "rounded-(--z-6) px-(--z-10) py-(--z-4) text-(length:--z-12) text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";

const ACTION_GLYPH: Record<string, string> = {
  stage: GLYPH.stage,
  unstage: GLYPH.unstage,
  discard: GLYPH.discard,
};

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
  const later = useMenuLater();
  const selected = () => isVcsSelected(c());
  const rowKey = () => `${c().commitId}:${c().path}`;
  const rowActions = (): VcsRowMenuItem[] =>
    vcsTab() === "worktree" ? vcsRowMenu(c(), c().repoKind) : [];
  const canCommit = () => vcsTab() === "worktree" && isCommittable(c());
  // 工作区里仍存在于磁盘的文件 / 文件夹：支持直接移到回收站（未跟踪项的「删除文件…」已在版本控制区）。
  const canTrash = () =>
    !c().commitId &&
    c().status !== "D" &&
    c().status !== "!" &&
    !rowActions().some((i) => i.action === "delete");

  return (
    <ContextMenu
      popupClass={POPUP}
      onClose={later.flush}
      onOpenChange={(e) => {
        if (e.open && !isVcsSelected(c())) selectVcsChange(c());
      }}
      trigger={
        <View class="flex-row items-stretch" style={{ minWidth: 0 }}>
          {props.guides ? <TreeGuides count={props.guides} /> : null}
          <View
            testID={`vcs-row-${c().name}`}
            tooltip={tip(c().path)}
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
            {vcsTab() === "worktree" ? (
              <Checkbox
                testID={`vcs-check-${c().name}`}
                checked={isVcsCommitSelected(c())}
                disabled={!isCommittable(c())}
                accessibilityLabel={
                  isCommittable(c())
                    ? `${isVcsCommitSelected(c()) ? "取消勾选" : "勾选"} ${c().name} 用于提交`
                    : `${c().name} 未纳入版本控制，请先添加到版本库`
                }
                indicatorClass="size-3.5 shrink-0 items-center justify-center rounded-[3px] border border-input bg-card checked:border-primary checked:bg-primary disabled:opacity-40"
                indicator={
                  isVcsCommitSelected(c()) ? (
                    <Text class="text-(length:--z-9) font-bold text-primary-foreground">✓</Text>
                  ) : null
                }
                class="size-(--z-14) shrink-0"
                onChange={(e) => setVcsCommitSelected(c(), e.checked)}
              />
            ) : null}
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
      {!c().commitId ? <MenuSection title="协作" /> : null}
      {!c().commitId ? <AgentMenu itemClass={ITEM} paths={() => [c().path]} /> : null}
      {rowActions().length > 0 ? <MenuSection title="版本控制" /> : null}
      <Each of={rowActions()}>
        {(item) => (
          <MenuItem
            class={ITEM}
            destructive={item().destructive}
            onSelect={() => handleVcsAction(c(), item())}
          >
            <Text
              class={cls(
                "text-(length:--z-12)",
                item().destructive ? "text-destructive" : "",
              )}
            >
              {item().label}
            </Text>
          </MenuItem>
        )}
      </Each>
      {canCommit() ? (
        <MenuItem
          class={ITEM}
          onSelect={() =>
            later.set(() => {
              if (!isVcsCommitSelected(c())) setVcsCommitSelected(c(), true);
              openCommitDialog();
            })
          }
        >
          <Text class="text-(length:--z-12)">提交更改…</Text>
        </MenuItem>
      ) : null}
      <MenuSection title="打开" />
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
      <OpenWithMenu path={() => c().path} isDir={() => false} itemClass={ITEM} />
      <MenuSection title="复制" />
      <MenuItem class={ITEM} onSelect={() => copyPath(c().path)}>
        <Text class="text-(length:--z-12)">复制路径</Text>
      </MenuItem>
      <CopyMoreMenu
        path={() => c().path}
        name={() => c().name}
        relativePath={() => c().relativePath}
        itemClass={ITEM}
        extra={() =>
          c().oldPath
            ? [{ label: "复制旧路径", text: c().oldPath, done: "已复制旧路径" }]
            : []
        }
      />
      {c().commitId ? (
        <MenuItem class={ITEM} onSelect={() => copyText(c().commitId, "已复制提交 ID")}>
          <Text class="text-(length:--z-12)">复制提交 ID</Text>
        </MenuItem>
      ) : null}
      {canTrash() ? (
        <>
          <MenuSection title="文件" />
          <MenuItem
            class={ITEM}
            onSelect={() => later.set(() => askTrashPath(c().path, c().name))}
          >
            <Text class="text-(length:--z-12) text-destructive">删除到回收站…</Text>
          </MenuItem>
        </>
      ) : null}
      <CustomMenusMenu
        target="file"
        path={() => c().path}
        groupName={() => c().groupName}
        folderName={() => c().rootName}
        itemClass={ITEM}
      />
    </ContextMenu>
  );
}

/** 变更文件树里的目录行（点击折叠 / 展开，右键目录操作）。 */
function ChangeTreeDirRow(props: { node: () => ChangeTreeRow }) {
  const n = props.node;
  const later = useMenuLater();
  const row = (
    <View class="flex-row items-stretch" style={{ minWidth: 0 }}>
      {n().depth > 0 ? <TreeGuides count={n().depth} /> : null}
      <View
        testID={`vcs-tree-${n().label}`}
        tooltip={tip(n().path)}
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
  // 没有绝对路径（后端未给 rootPath）时不挂右键菜单，避免对空路径执行目录操作。
  if (!n().path) return row;
  return (
    <ContextMenu popupClass={POPUP} onClose={later.flush} trigger={row}>
      <MenuSection title="协作" />
      <AgentMenu itemClass={ITEM} paths={() => [n().path]} />
      <MenuSection title="打开" />
      <MenuItem class={ITEM} onSelect={() => openInPowerShell(n().path)}>
        <Text class="text-(length:--z-12)">PowerShell 打开</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => reveal(n().path)}>
        <Text class="text-(length:--z-12)">打开所在目录</Text>
      </MenuItem>
      <OpenWithMenu path={() => n().path} isDir={() => true} itemClass={ITEM} />
      <MenuSection title="复制" />
      <MenuItem class={ITEM} onSelect={() => copyPath(n().path)}>
        <Text class="text-(length:--z-12)">复制路径</Text>
      </MenuItem>
      <CopyMoreMenu
        path={() => n().path}
        name={() => fileNameOf(n().path)}
        itemClass={ITEM}
      />
      <MenuSection title="文件" />
      <MenuItem class={ITEM} onSelect={() => void zipDir(n().path)}>
        <Text class="text-(length:--z-12)">压缩到 zip</Text>
      </MenuItem>
      {vcsTab() === "worktree" ? (
        <MenuItem
          class={ITEM}
          onSelect={() => later.set(() => askTrashPath(n().path, fileNameOf(n().path)))}
        >
          <Text class="text-(length:--z-12) text-destructive">删除到回收站…</Text>
        </MenuItem>
      ) : null}
      <CustomMenusMenu
        target="folder"
        path={() => n().path}
        groupName={() => ""}
        folderName={() => fileNameOf(n().path)}
        itemClass={ITEM}
      />
    </ContextMenu>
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
              hint="该文件夹不是 git / svn 仓库；在左侧选择带 git / svn 标记的文件夹，或点空态里的「查看全部变更」。"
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
              <ContextMenu
                popupClass={POPUP}
                trigger={
                  <View
                    testID={`vcs-root-${s().title}`}
                    class="flex-row items-center gap-(--z-6) px-(--z-6) py-(--z-4)"
                    tooltip={tip(s().rootPath)}
                    style={{ minWidth: 0 }}
                  >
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
                    <Text class="flex-1 text-(length:--z-10) text-muted-foreground truncate">
                      {s().subtitle}
                    </Text>
                    <View class="shrink-0 rounded-full bg-primary/10 px-(--z-6) py-px">
                      <Text class="text-(length:--z-9) font-medium text-primary">{s().count}</Text>
                    </View>
                  </View>
                }
              >
                <MenuSection title="协作" />
                <AgentMenu itemClass={ITEM} paths={() => [s().rootPath]} />
                <MenuSection title="打开" />
                <MenuItem class={ITEM} onSelect={() => openPath(s().rootPath)}>
                  <Text class="text-(length:--z-12)">打开（资源管理器）</Text>
                </MenuItem>
                <MenuItem class={ITEM} onSelect={() => openInPowerShell(s().rootPath)}>
                  <Text class="text-(length:--z-12)">PowerShell 打开</Text>
                </MenuItem>
                <MenuItem class={ITEM} onSelect={() => reveal(s().rootPath)}>
                  <Text class="text-(length:--z-12)">打开所在目录</Text>
                </MenuItem>
                <OpenWithMenu path={() => s().rootPath} isDir={() => true} itemClass={ITEM} />
                <MenuSection title="复制" />
                <MenuItem class={ITEM} onSelect={() => copyPath(s().rootPath)}>
                  <Text class="text-(length:--z-12)">复制路径</Text>
                </MenuItem>
                <CopyMoreMenu
                  path={() => s().rootPath}
                  name={() => s().title}
                  itemClass={ITEM}
                />
                <MenuSection title="文件" />
                <MenuItem class={ITEM} onSelect={() => void zipDir(s().rootPath)}>
                  <Text class="text-(length:--z-12)">压缩到 zip</Text>
                </MenuItem>
                <CustomMenusMenu
                  target="folder"
                  path={() => s().rootPath}
                  groupName={() => ""}
                  folderName={() => s().title}
                  itemClass={ITEM}
                />
              </ContextMenu>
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
                <ContextMenu
                  popupClass={POPUP}
                  trigger={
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
                  }
                >
                  <MenuSection title="提交" />
                  <MenuItem class={ITEM} onSelect={() => toggleVcsCommit(c().id)}>
                    <Text class="text-(length:--z-12)">{collapsed() ? "展开提交" : "折叠提交"}</Text>
                  </MenuItem>
                  <MenuSection title="复制" />
                  <MenuItem class={ITEM} onSelect={() => void copyText(c().id, "已复制提交 ID")}>
                    <Text class="text-(length:--z-12)">复制提交 ID</Text>
                  </MenuItem>
                  <MenuItem class={ITEM} onSelect={() => void copyText(c().shortId, "已复制短提交 ID")}>
                    <Text class="text-(length:--z-12)">复制短提交 ID</Text>
                  </MenuItem>
                  <MenuItem class={ITEM} onSelect={() => void copyText(c().message || "", "已复制提交说明")}>
                    <Text class="text-(length:--z-12)">复制提交说明</Text>
                  </MenuItem>
                  <MenuItem class={ITEM} onSelect={() => void copyText(c().author || "", "已复制作者")}>
                    <Text class="text-(length:--z-12)">复制作者</Text>
                  </MenuItem>
                  <MenuItem
                    class={ITEM}
                    disabled={c().files.length === 0}
                    onSelect={() =>
                      void copyText(
                        c()
                          .files.map((f) => f.path)
                          .join("\n"),
                        `已复制 ${c().files.length} 个文件路径`,
                      )
                    }
                  >
                    <Text class="text-(length:--z-12)">复制修改文件路径</Text>
                  </MenuItem>
                </ContextMenu>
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
  const headerActions = (): VcsRowMenuItem[] => {
    const c = sel();
    if (!c || vcsTab() !== "worktree" || c.repoKind.toLowerCase() !== "git") return [];
    return vcsRowMenu(c, c.repoKind)
      .filter(
        (i) => i.action === "stage" || i.action === "unstage" || i.action === "discard",
      )
      .slice(0, 2);
  };
  const busyAction = () => {
    const b = vcsActionBusy();
    const c = sel();
    if (!b || !c || b.path !== c.path) return null;
    return b.action;
  };
  const actionTestId = (action: string) =>
    action === "stage" ? "vcs-stage" : action === "unstage" ? "vcs-unstage" : "vcs-discard";
  const busyText = (action: string) =>
    action === "stage"
      ? "暂存中…"
      : action === "unstage"
        ? "取消暂存中…"
        : action === "discard"
          ? "丢弃中…"
          : "处理中…";
  return (
    <View testID="vcs-diff-pane" class="flex-1" style={{ minHeight: 0, minWidth: 0 }}>
      {!sel() ? (
        <View class="flex-1 items-center justify-center gap-(--z-6) p-(--z-16)">
          <View class="size-(--z-36) items-center justify-center rounded-(--z-12) border border-border bg-muted/50">
            <Text class="text-(length:--z-15) text-muted-foreground">±</Text>
          </View>
          <Text class="text-(length:--z-12) font-medium text-foreground">选择左侧文件查看 diff</Text>
          <Text
            tooltip={tip(
              vcsTab() === "worktree"
                ? "工作区页列出未提交的修改；单击文件在这里预览 diff，双击用编辑器打开。"
                : "历史页列出最近提交改动的文件；单击文件看它在那次提交里的改动，双击打开文件。"
            )}
            class="max-w-(--z-340) text-center text-(length:--z-10) leading-relaxed text-muted-foreground"
          >
            单击文件查看改动，双击打开。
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
              <Each of={headerActions()}>
                {(item) => {
                  const action = () => item().action;
                  const isBusy = () => busyAction() === action();
                  const anyBusy = () => busyAction() !== null;
                  const label = () => (isBusy() ? busyText(action()) : item().headerLabel);
                  const primary = () => action() === "stage";
                  const danger = () => action() === "discard";
                  return (
                    <IconButton
                      testID={actionTestId(action())}
                      glyph={ACTION_GLYPH[action()] ?? GLYPH.vcs}
                      label={label()}
                      size={12}
                      tone={primary() ? "onPrimary" : danger() ? "danger" : "muted"}
                      class={cls(
                        "size-(--z-20) shrink-0 rounded-(--z-4) active:opacity-80",
                        primary()
                          ? "bg-primary hover:bg-primary/90"
                          : danger()
                            ? "border border-destructive/40 bg-background hover:bg-destructive/10 active:bg-destructive/20"
                            : "border border-border bg-background hover:bg-accent active:bg-accent/70",
                        anyBusy() ? "opacity-60" : "",
                      )}
                      onPress={() => {
                        if (anyBusy()) return;
                        const c = sel();
                        if (c) handleVcsAction(c, item(), { fromHeader: true });
                      }}
                    />
                  );
                }}
              </Each>
              <IconButton
                testID="vcs-open"
                glyph={GLYPH.open}
                label="打开"
                size={12}
                tone="onPrimary"
                class="size-(--z-20) shrink-0 rounded-(--z-4) bg-primary hover:bg-primary/90 active:bg-primary/80"
                onPress={() => openVcsChange(sel()!)}
              />
              <IconButton
                testID="vcs-reveal"
                glyph={GLYPH.scope}
                label="所在目录"
                size={12}
                class="size-(--z-20) shrink-0 rounded-(--z-4) border border-border bg-background hover:bg-accent active:bg-accent/70"
                onPress={() => reveal(sel()!.path)}
              />
              <IconButton
                testID="vcs-copy"
                glyph={GLYPH.copy}
                label="复制路径"
                size={12}
                class="size-(--z-20) shrink-0 rounded-(--z-4) border border-border bg-background hover:bg-accent active:bg-accent/70"
                onPress={() => copyPath(sel()!.path)}
              />
            </View>
            {sel()!.relativePath !== sel()!.name || sel()!.oldRelativePath ? (
              <Text tooltip={tip(sel()!.path)} class="text-(length:--z-10) text-muted-foreground truncate">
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

/** 当前生效分组里的 git / svn 仓库文件夹（空态引导里给快捷入口）。 */
function repoFolders() {
  const cfg = config();
  if (!cfg) return [];
  const active = new Set(activeGroups());
  return cfg.groups
    .filter((g) => active.has(g.id))
    .flatMap((g) => g.folders)
    .filter((f) => {
      const kind = String(f.repoKind || "").toLowerCase();
      return kind === "git" || kind === "svn";
    });
}

/** 变更模式空态引导：默认不扫描全部，提示在左侧选择文件夹或显式查看全部。 */
function VcsGuide() {
  return (
    <View testID="vcs-guide" class="flex-1 items-center justify-center gap-(--z-10) p-(--z-16)">
      <View class="size-(--z-40) items-center justify-center rounded-(--z-12) border border-border bg-muted/50">
        <Text class="text-(length:--z-16) text-muted-foreground">±</Text>
      </View>
      <View class="items-center gap-(--z-4)">
        <Text class="text-(length:--z-12) font-semibold text-foreground">
          {vcsTab() === "worktree" ? "选择一个文件夹查看变更" : "选择一个文件夹查看提交历史"}
        </Text>
          <Text class="max-w-(--z-420) text-center text-(length:--z-11) leading-relaxed text-muted-foreground">
            在左侧点击文件夹查看，默认不扫描全部。
          </Text>
      </View>
      {repoFolders().length > 0 ? (
        <View class="max-w-(--z-420) flex-row flex-wrap items-center justify-center gap-(--z-6)">
          <Each of={repoFolders()}>
            {(f) => (
              <View
                testID={`vcs-guide-folder-${f().name}`}
                tooltip={tip(f().path)}
                class="flex-row items-center gap-(--z-4) rounded-full border border-border bg-card px-(--z-8) py-(--z-2) hover:border-primary/40 hover:bg-primary/5 active:bg-primary/10"
                onPress={() => selectFolder(f().id, false, false)}
              >
                <View
                  class={cls(
                    "rounded-(--z-4) px-(--z-4) py-px",
                    String(f().repoKind).toLowerCase() === "git" ? "bg-warning/15" : "bg-primary/10",
                  )}
                >
                  <Text
                    class={cls(
                      "text-(length:--z-9) font-semibold uppercase",
                      String(f().repoKind).toLowerCase() === "git" ? "text-warning" : "text-primary",
                    )}
                  >
                    {f().repoKind}
                  </Text>
                </View>
                <Text class="text-(length:--z-11) font-medium text-foreground">{f().name}</Text>
              </View>
            )}
          </Each>
        </View>
      ) : (
        <Text class="text-(length:--z-10) text-muted-foreground">
          当前生效分组里没有 git / svn 仓库
        </Text>
      )}
      <View
        testID="vcs-show-all"
        class="rounded-(--z-6) border border-border bg-background px-(--z-10) py-(--z-4) hover:bg-accent active:bg-accent/70"
        onPress={() => selectAllFolders()}
      >
        <Text class="text-(length:--z-11) font-medium text-foreground">查看全部变更</Text>
      </View>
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
      {vcsScopeReady() ? (
        <>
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
                    tooltip={tip(
                      active()
                        ? `点击反选：隐藏「${s().text}」文件`
                        : `已反选，点击恢复显示「${s().text}」文件`
                    )}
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
              <IconButton
                testID="vcs-status-reset"
                glyph={GLYPH.refresh}
                label="恢复全选"
                tooltip={"恢复显示全部状态"}
                size={11}
                tone="primary"
                class="size-(--z-20) rounded-full border border-primary/30 bg-primary/10 hover:bg-primary/15 active:bg-primary/20"
                onPress={() => clearVcsStatusFilter()}
              />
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
            tooltip={tip(warnings().join("\n"))}
            class="shrink-0 max-w-(--z-240) text-(length:--z-10) text-warning truncate"
          >
            {warnings()[0]}
            {warnings().length > 1 ? ` 等 ${warnings().length} 条` : ""}
          </Text>
        ) : null}
        <View class="flex-1" />
        {query().trim() ? (
          <IconButton
            testID="vcs-filter-clear"
            glyph={GLYPH.close}
            label={`筛选：${query().trim()}`}
            tooltip={"清空路径筛选词"}
            size={10}
            tone="primary"
            class="shrink-0 rounded-full bg-primary/10 px-(--z-6) hover:bg-primary/15 active:bg-primary/20"
            onPress={() => setPaletteInput("")}
          />
        ) : null}
        {vcsTab() === "worktree" && vcsPushRepos().length > 0 ? (
          <IconButton
            testID="vcs-push"
            glyph={GLYPH.push}
            label="推送"
            tooltip={vcsPushBusy() ? "正在推送到远端…" : "把本地提交推送到远端（git push；无上游且有 origin 时自动设上游）"}
            size={11}
            tone="muted"
            class={cls(
              "size-(--z-20) rounded-(--z-4) border border-border bg-background hover:bg-accent active:bg-accent/70",
              vcsPushBusy() ? "opacity-50" : "",
            )}
            onPress={() => {
              if (!vcsPushBusy()) void pushVcs();
            }}
          />
        ) : null}
        {vcsTab() === "worktree" && vcsStatus() ? (
          <View class="shrink-0 flex-row items-center gap-(--z-2)">
            <IconButton
              testID="vcs-commit-all"
              glyph={GLYPH.expand}
              label="全选提交文件"
              tooltip={"勾选全部可提交文件"}
              size={10}
              tone="muted"
              class="size-(--z-20) rounded-(--z-4) border border-border bg-background hover:bg-accent active:bg-accent/70"
              onPress={() => selectAllVcsCommit()}
            />
            <IconButton
              testID="vcs-commit-none"
              glyph={GLYPH.clearSelection}
              label="清空提交勾选"
              tooltip={"取消勾选全部文件"}
              size={11}
              tone="muted"
              class="size-(--z-20) rounded-(--z-4) border border-border bg-background hover:bg-accent active:bg-accent/70"
              onPress={() => clearVcsCommitSelection()}
            />
            <IconButton
              testID="vcs-commit"
              glyph={GLYPH.commit}
              label={`提交(${vcsCommitCount()})`}
              tooltip={
                vcsCommitCount() > 0
                  ? "填写提交说明并提交所选文件（支持 git / svn）"
                  : "先勾选要提交的文件"
              }
              size={12}
              tone={vcsCommitCount() > 0 ? "onPrimary" : "muted"}
              class={cls(
                "size-(--z-20) rounded-(--z-4) active:opacity-80",
                vcsCommitCount() > 0
                  ? "bg-primary hover:bg-primary/90"
                  : "border border-border bg-muted opacity-60",
              )}
              onPress={() => {
                if (vcsCommitCount() > 0) openCommitDialog();
              }}
            />
            <Text class="text-(length:--z-10) text-muted-foreground">{vcsCommitCount()}</Text>
          </View>
        ) : null}
        <Text
          tooltip={tip(command())}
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
        </>
      ) : (
        <VcsGuide />
      )}

      {/* 底部状态条：右端放缩放控件 */}
      <View testID="status-bar" class="flex-row items-center gap-(--z-6) border-t border-border bg-card/60 px-(--z-8) py-(--z-4)">
        <View class={cls("size-(--z-6) rounded-full", vcsLoading() ? "bg-warning" : "bg-success")} />
        <IconBadge
          testID="status-mode"
          glyph={GLYPH.vcs}
          label={
            vcsLoading()
              ? "正在读取版本库…"
              : !vcsScopeReady()
                ? "未选择文件夹"
                : vcsTab() === "worktree"
                  ? "工作区状态：git status / svn status"
                  : `历史记录：最近 ${vcsHistoryLimit()} 次提交（git log / svn log）`
          }
          size={11}
        />
        <View class="flex-1" />
        {vcsLoading() ? (
          <IconButton
            testID="status-cancel"
            glyph={GLYPH.cancel}
            label="取消读取"
            size={11}
            tone="primary"
            class="size-(--z-20)"
            onPress={() => cancelVcs()}
          />
        ) : !vcsScopeReady() ? (
          <IconBadge glyph={GLYPH.help} label="默认不扫描全部文件夹" size={11} />
        ) : (
          <IconBadge
            testID="status-help"
            glyph={GLYPH.help}
            label="操作说明"
            tooltip={"单击文件查看 diff，双击用默认程序打开；↑↓ 切换选中文件，Enter 打开；右键查看更多操作。"}
            size={11}
          />
        )}
        <ZoomControl />
      </View>
    </View>
  );
}

/** 主区域：搜索栏 + 结果元信息 + 按「文件夹 / 后缀 / 文件」分组的结果列表。 */

import { Scroll, Text, View } from "nsh";
import { ContextMenu, Input, MenuItem, ResizablePanel, ResizablePanelGroup } from "nsh/base";

import type { Row, SearchTreeRow } from "../results";
import {
  askRename,
  askReplaceAll,
  askTrashPath,
  browseDirPath,
  cancelSearch,
  clearFolderSelection,
  clearRowSelection,
  closePreview,
  collapseAll,
  collapseAllVcsCommits,
  collapseTree,
  collapsed,
  config,
  copyPath,
  elapsed,
  ensureRowSelected,
  errorText,
  expandAll,
  expandAllTree,
  expandAllVcsCommits,
  folderTotal,
  groupMode,
  lastCommand,
  loading,
  mode,
  openElevated,
  openInPowerShell,
  openRow,
  openSelectedRows,
  PREVIEW_MAX_WIDTH,
  PREVIEW_MIN_WIDTH,
  previewData,
  previewRow,
  previewTarget,
  previewWidth,
  query,
  recentError,
  recentLoading,
  replaceOpen,
  replaceText,
  replacing,
  returnToBrowse,
  reveal,
  rows,
  runSearch,
  scopeLabel,
  searchActive,
  searchTreeCollapsibleKeys,
  searchTreeRows,
  showingRecent,
  sections,
  selectRow,
  setPaletteInput,
  selectedFileCount,
  selectedKeys,
  setPreviewWidth,
  setVcsLimit,
  zoom,
  showSettings,
  switchGroupMode,
  switchViewMode,
  switchVcsTab,
  toggleReplaceBar,
  toggleTreeCollapsed,
  toolReady,
  tools,
  truncated,
  vcsHistoryLimit,
  vcsScopeReady,
  vcsTab,
  vcsTreeCollapsibleKeys,
  vcsVisibleCommits,
  viewMode,
  warnings,
} from "../store";
import {
  cls,
  formatBytes,
  formatElapsed,
  isDoubleClick,
  pathTailParts,
  relativePathUnder,
  shortPath,
} from "../ui";
import { formatTimestamp } from "../vcs";
import { AgentMenu } from "./AgentMenu";
import {
  CopyMoreMenu,
  CustomMenusMenu,
  MenuSection,
  OpenWithMenu,
  useMenuLater,
} from "./Menus";
import { FileIcon, FolderIcon } from "./FileIcon";
import { GLYPH, IconBadge, IconButton } from "./IconButton";
import { ChildDirPane, DirBrowsePane, FileContentPane } from "./FilePreview";
import { TreeGuides } from "./Tree";
import { VcsView } from "./VcsPane";
import { ZoomControl } from "./ZoomControl";
import { tip } from "../tip";

const POPUP = "min-w-(--z-208) rounded-(--z-8) border border-border bg-popover p-(--z-4) shadow-xl";
const ITEM =
  "rounded-(--z-6) px-(--z-10) py-(--z-4) text-(length:--z-12) text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";

/** 分段控件的一段：图标 + tooltip，选中态用卡片色浮在轨道上。 */
function Seg(props: {
  active: boolean;
  glyph: string;
  label: string;
  onPress: () => void;
  testID?: string;
  tooltip?: string;
}) {
  return (
    <IconButton
      testID={props.testID}
      glyph={props.glyph}
      label={props.label}
      tooltip={props.tooltip}
      size={11}
      tone={props.active ? "default" : "muted"}
      class={cls(
        "h-(--z-20) min-w-(--z-20) rounded-(--z-4) px-(--z-4)",
        props.active ? "bg-card shadow-sm" : "hover:bg-accent/70",
      )}
      glyphClass={props.active ? "font-medium" : undefined}
      onPress={props.onPress}
    />
  );
}

/** 工具条上的全展开 / 全收起：只留图标，文案走 tooltip。 */
function GhostButton(props: { glyph: string; label: string; onPress: () => void; testID?: string }) {
  return (
    <IconButton
      testID={props.testID}
      glyph={props.glyph}
      label={props.label}
      size={11}
      class="size-(--z-20)"
      onPress={props.onPress}
    />
  );
}

/**
 * 双击判定状态。放在组件外：行会因为选中态变化而重渲染，
 * 状态若挂在组件实例上会被重置，第二次按下就认不出是双击了。
 */
const pressState = { at: 0, key: "" };

/** 单条结果（文件名命中 / 文本命中 / 最近修改默认列表）。`guides` 是树状视图里的层级引导线数量。 */
function ResultRow(props: { row: () => Row; guides?: number; recent?: boolean }) {
  const r = props.row;
  const later = useMenuLater();
  const isSelected = () => selectedKeys().includes(r().key);
  // 该行属于多选且选中了多个文件：右键「打开」与双击都打开整组。
  const multiOpen = () => isSelected() && selectedFileCount() > 1;
  // 交给 Agent 的路径：右键未选中行时只发这一行；已多选时发全部选中的文件（去重）。
  const agentPaths = (): string[] => {
    if (!isSelected()) return [r().path];
    const keys = selectedKeys();
    const out: string[] = [];
    for (const row of rows()) {
      if (!keys.includes(row.key)) continue;
      if (!out.some((p) => p.toLowerCase() === row.path.toLowerCase())) out.push(row.path);
    }
    return out.length > 0 ? out : [r().path];
  };
  // 文件就在根目录时 dir 等于 rootPath，与上一行的「分组 / 根」重复，不再展示。
  const relDir = () => {
    const d = r().dir;
    return d && d.toLowerCase() !== r().rootPath.toLowerCase() ? d : "";
  };

  return (
    <ContextMenu
      popupClass={POPUP}
      onClose={later.flush}
      onOpenChange={(e) => {
        // 右键未选中的行时先选中它；右键已选中的行保留整组多选（便于一起打开）。
        if (e.open) ensureRowSelected(r().key);
      }}
      trigger={
        <View class="flex-row items-stretch" style={{ minWidth: 0 }}>
          {props.guides ? <TreeGuides count={props.guides} /> : null}
          <View
            testID={`result-${r().name}`}
            tooltip={tip(r().path)}
            class={cls(
              "flex-1 flex-row items-start gap-(--z-8) rounded-(--z-6) border px-(--z-6) py-(--z-4)",
              props.guides ? "px-(--z-4)" : "px-(--z-6)",
              isSelected()
                ? "border-primary/40 bg-primary/10"
                : "border-transparent hover:bg-accent/60 active:bg-accent/80",
            )}
            style={{ minWidth: 0 }}
            onPress={(e) => {
              // 双击 = 按配置打开：多选时把选中的文件一起打开到 winc，否则只开这一行。
              if (isDoubleClick(pressState, r().key, e.clickCount)) {
                openRow(r());
                return;
              }
              selectRow(r().key, e.modifiers.control, e.modifiers.shift);
              // 单击 = 在右侧展示文件预览；Ctrl 取消选中同一行时收起预览。
              if (selectedKeys().includes(r().key)) {
                previewRow(r());
              } else if (previewTarget()?.path === r().path) {
                closePreview();
              }
            }}
          >
            <View class="mt-(--z-2) h-(--z-24) w-(--z-24) shrink-0 items-center justify-center rounded-(--z-6) border border-border bg-muted/60">
              <FileIcon name={() => r().name} size={16} />
            </View>
            <View class="flex-1 gap-(--z-2)" style={{ minWidth: 0 }}>
              <View class="flex-row items-center gap-(--z-4)" style={{ minWidth: 0 }}>
                <View class="flex-1" style={{ minWidth: 0 }}>
                  <Text class="text-(length:--z-12) font-medium text-foreground truncate">{r().name}</Text>
                </View>
                {r().line > 0 ? (
                  <View class="shrink-0 rounded-(--z-4) bg-primary/10 px-(--z-4) py-px">
                    <Text class="font-mono text-(length:--z-9) font-medium text-primary">:{r().line}</Text>
                  </View>
                ) : null}
              </View>
              {r().kind === "text" ? (
                <View class="rounded-(--z-4) bg-muted/70 px-(--z-6) py-px">
                  <Text class="font-mono text-(length:--z-10) text-foreground/80 truncate">{r().text}</Text>
                </View>
              ) : null}
              <View class="flex-row items-center gap-(--z-6)" style={{ minWidth: 0 }}>
                {/* 宽度优先给末两级（根目录 + 相对目录），开头用 … 省略；完整路径仍由 tooltip 提供 */}
                <Text class="flex-1 text-(length:--z-10) text-muted-foreground truncate">
                  {pathTailParts([r().groupName, r().rootName, relDir()])}
                </Text>
                {props.recent && r().modified > 0 ? (
                  <Text class="shrink-0 text-(length:--z-10) text-muted-foreground">
                    {formatTimestamp(r().modified)}
                  </Text>
                ) : null}
                {r().size > 0 ? (
                  <Text class="shrink-0 text-(length:--z-10) text-muted-foreground">{formatBytes(r().size)}</Text>
                ) : null}
              </View>
            </View>
          </View>
        </View>
      }
    >
      <MenuSection title="协作" />
      <AgentMenu itemClass={ITEM} paths={agentPaths} />
      <MenuSection title="打开" />
      <MenuItem class={ITEM} onSelect={() => openRow(r())}>
        <Text class="text-(length:--z-12)">
          {multiOpen() ? `打开选中的 ${selectedFileCount()} 个文件` : "打开"}
        </Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openInPowerShell(r().path)}>
        <Text class="text-(length:--z-12)">PowerShell 打开</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openElevated(r().path)}>
        <Text class="text-(length:--z-12)">管理员打开（白名单校验）</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => reveal(r().path)}>
        <Text class="text-(length:--z-12)">打开所在目录</Text>
      </MenuItem>
      <OpenWithMenu path={() => r().path} isDir={() => false} itemClass={ITEM} />
      <MenuSection title="复制" />
      <MenuItem class={ITEM} onSelect={() => copyPath(r().path)}>
        <Text class="text-(length:--z-12)">复制路径</Text>
      </MenuItem>
      <CopyMoreMenu
        path={() => r().path}
        name={() => r().name}
        relativePath={() => relativePathUnder(r().path, r().rootPath)}
        allPaths={agentPaths}
        itemClass={ITEM}
        extra={() => {
          const out: Array<{ label: string; text: string; done?: string }> = [];
          if (r().kind === "text" && r().text) out.push({ label: "复制匹配行", text: r().text });
          const p = previewData();
          if (
            p?.kind === "text" &&
            p.path.toLowerCase() === r().path.toLowerCase() &&
            p.text
          ) {
            out.push({ label: "复制文件内容", text: p.text, done: "已复制文件内容" });
          }
          return out;
        }}
      />
      <MenuSection title="文件" />
      <MenuItem class={ITEM} onSelect={() => later.set(() => askRename(r().path, r().name))}>
        <Text class="text-(length:--z-12)">重命名…</Text>
      </MenuItem>
      <MenuItem
        class={ITEM}
        onSelect={() => later.set(() => askTrashPath(r().path, r().name))}
      >
        <Text class="text-(length:--z-12) text-destructive">删除到回收站…</Text>
      </MenuItem>
      <CustomMenusMenu
        target="file"
        path={() => r().path}
        groupName={() => r().groupName}
        folderName={() => r().rootName}
        line={() => r().line}
        itemClass={ITEM}
      />
    </ContextMenu>
  );
}

/** 一个可折叠分组段。 */
function SectionView(props: { sectionKey: string; title: string; subtitle: string; count: number; children: any }) {
  const isCollapsed = () => !!collapsed()[props.sectionKey];
  return (
    <View class="mb-(--z-4)">
      <View
        class="flex-row items-center gap-(--z-6) rounded-(--z-6) px-(--z-6) py-(--z-4) hover:bg-accent/60"
        onPress={() => {
          const cur = { ...collapsed() };
          if (cur[props.sectionKey]) delete cur[props.sectionKey];
          else cur[props.sectionKey] = true;
          collapsed.set(cur);
        }}
      >
        <Text class="w-(--z-10) text-(length:--z-10) text-muted-foreground">{isCollapsed() ? "▸" : "▾"}</Text>
        <Text class="shrink-0 text-(length:--z-11) font-semibold text-foreground">{props.title}</Text>
        {props.subtitle ? (
          <View class="rounded-full bg-muted px-(--z-6) py-px" style={{ minWidth: 0 }}>
            <Text class="text-(length:--z-9) text-muted-foreground truncate">{props.subtitle}</Text>
          </View>
        ) : null}
        <View class="flex-1" />
        <View class="rounded-full bg-primary/10 px-(--z-6) py-px">
          <Text class="text-(length:--z-9) font-medium text-primary">{props.count}</Text>
        </View>
      </View>
      {isCollapsed() ? null : <View class="gap-0 pl-(--z-2) pr-(--z-2)">{props.children}</View>}
    </View>
  );
}

/** 工具条上的「树状 / 平铺」切换。 */
function ViewSeg() {
  return (
    <View class="flex-row items-center gap-(--z-2) rounded-(--z-6) bg-muted p-(--z-2)">
      <Seg
        testID="view-tree"
        active={viewMode() === "tree"}
        glyph={GLYPH.tree}
        label="树状"
        onPress={() => switchViewMode("tree")}
      />
      <Seg
        testID="view-flat"
        active={viewMode() === "flat"}
        glyph={GLYPH.flat}
        label="平铺"
        onPress={() => switchViewMode("flat")}
      />
    </View>
  );
}

/** 树状视图里的目录 / 根节点 / 文本文件容器行（点击折叠或展开）。 */
function TreeDirRow(props: { node: () => SearchTreeRow }) {
  const n = props.node;
  const isRoot = () => n().kind === "root";
  return (
    <View class="flex-row items-stretch" style={{ minWidth: 0 }}>
      {n().depth > 0 ? <TreeGuides count={n().depth} /> : null}
      <View
        testID={`tree-node-${n().label}`}
        class={cls(
          "flex-1 flex-row items-center gap-(--z-6) rounded-(--z-6) px-(--z-4)",
          isRoot() ? "py-(--z-4) hover:bg-accent/60" : "py-(--z-2) hover:bg-accent/50",
        )}
        style={{ minWidth: 0 }}
        onPress={() => toggleTreeCollapsed(n().key)}
      >
        <Text class="w-(--z-10) shrink-0 text-(length:--z-10) text-muted-foreground">
          {n().expanded ? "▾" : "▸"}
        </Text>
        <FolderIcon kind={isRoot() ? "root" : "dir"} expanded={() => n().expanded} size={14} />
        <Text
          class={cls(
            "shrink-0 truncate",
            isRoot()
              ? "text-(length:--z-11) font-semibold text-foreground"
              : "text-(length:--z-11) font-medium text-foreground",
          )}
        >
          {n().label}
        </Text>
        {n().subtitle ? (
          <View class="rounded-full bg-muted px-(--z-6) py-px" style={{ minWidth: 0 }}>
            <Text class="text-(length:--z-9) text-muted-foreground truncate">{n().subtitle}</Text>
          </View>
        ) : null}
        <View class="flex-1" />
        <View class="rounded-full bg-primary/10 px-(--z-6) py-px">
          <Text class="text-(length:--z-9) font-medium text-primary">{n().count}</Text>
        </View>
      </View>
    </View>
  );
}

/** 树状视图的一行：目录走 TreeDirRow，文件 / 文本命中复用 ResultRow。 */
function SearchTreeItem(props: { node: () => SearchTreeRow }) {
  const n = props.node;
  return (
    <View>
      {n().row ? (
        <ResultRow row={() => n().row!} guides={n().depth} />
      ) : (
        <TreeDirRow node={n} />
      )}
    </View>
  );
}

/** 空结果里的示例关键词：点一下直接填入并搜索。 */
function ExampleChip(props: { text: string }) {
  return (
    <View
      class="rounded-full border border-border bg-card px-(--z-8) py-(--z-2) hover:border-primary/40 hover:bg-primary/5 active:bg-primary/10"
      onPress={() => {
        setPaletteInput(props.text);
        runSearch();
      }}
    >
      <Text class="font-mono text-(length:--z-10) text-muted-foreground">{props.text}</Text>
    </View>
  );
}

/**
 * 空结果提示。`folderTotal()` 必须写在 JSX 表达式里：
 * 组件体只跑一次，提前算成局部变量会一直停在挂载时的值（配置是异步读进来的）。
 */
function EmptyState() {
  return (
    <View class="flex-1 items-center justify-center gap-(--z-10) p-(--z-16)">
      <View class="size-(--z-40) items-center justify-center rounded-(--z-12) border border-border bg-muted/50">
        <Text class="text-(length:--z-16) text-muted-foreground">⌕</Text>
      </View>
      <View class="items-center gap-(--z-4)">
        <Text class="text-(length:--z-12) font-semibold text-foreground">
          {folderTotal() === 0 ? "先绑定几个常用文件夹" : "输入关键词开始搜索"}
        </Text>
        <Text class="max-w-(--z-420) text-center text-(length:--z-11) leading-relaxed text-muted-foreground">
          {folderTotal() === 0
            ? "从资源管理器把文件夹拖到左侧的分组卡片上，或拖到底部绑定区；也可以右键分组「手动添加路径」。"
            : "文件名模式走 fd：支持子串（report）和通配符（*app*、*.ps1）；文本模式走 rg：在生效分组的固定文件夹里搜内容行。"}
        </Text>
      </View>
      {folderTotal() > 0 ? (
        <View class="flex-row items-center gap-(--z-6)">
          <Text class="text-(length:--z-10) text-muted-foreground">试试</Text>
          <ExampleChip text="*.ps1" />
          <ExampleChip text="*app*" />
          <ExampleChip text="report" />
        </View>
      ) : null}
    </View>
  );
}

/**
 * 默认视图：选中侧边栏文件夹且未搜索 / 未浏览目录时，按修改时间从新到旧
 * 展示最近修改的文件（后端已排除 ignore / svn 忽略项与排除目录）。
 */
function RecentPane() {
  return (
    <View testID="recent-pane" class="flex-1" style={{ minWidth: 0, minHeight: 0 }}>
      <View
        class="flex-row items-center gap-(--z-6) border-b border-border bg-card/60 px-(--z-8) py-(--z-4)"
        style={{ minWidth: 0 }}
      >
        <Text class="shrink-0 text-(length:--z-11) font-semibold text-foreground">最近修改</Text>
        <View class="rounded-full bg-primary/10 px-(--z-6) py-px">
          <Text testID="recent-count" class="text-(length:--z-9) font-medium text-primary">
            {rows().length}
          </Text>
        </View>
        {recentLoading() ? (
          <View class="flex-row items-center gap-(--z-4)">
            <View class="size-(--z-6) rounded-full bg-warning" />
            <Text class="text-(length:--z-10) text-muted-foreground">读取中…</Text>
          </View>
        ) : null}
        <View class="flex-1" />
        <Text
          tooltip={tip("已排除 .gitignore / .ignore / svn 忽略项与排除目录")}
          class="text-(length:--z-10) text-muted-foreground truncate"
        >
          按修改时间 · 已排除忽略项
        </Text>
      </View>
      {recentError() ? (
        <View class="items-center justify-center gap-(--z-4) p-(--z-16)">
          <Text class="text-(length:--z-12) font-semibold text-destructive">无法读取最近修改</Text>
          <Text class="text-center text-(length:--z-11) text-muted-foreground">{recentError()}</Text>
        </View>
      ) : rows().length === 0 && !recentLoading() ? (
        <View
          testID="recent-empty"
          class="flex-1 items-center justify-center gap-(--z-6) p-(--z-16)"
        >
          <Text class="text-(length:--z-12) font-semibold text-foreground">没有可展示的文件</Text>
          <Text class="text-center text-(length:--z-11) text-muted-foreground">
            该范围内没有未被忽略的文件。
          </Text>
        </View>
      ) : (
        <Scroll class="flex-1 px-(--z-6) py-(--z-4)">
          <View class="gap-0">
            <Each of={rows()}>{(r) => <ResultRow row={r} recent />}</Each>
          </View>
        </Scroll>
      )}
    </View>
  );
}

export function SearchPane() {
  const modeHint = () =>
    mode() === "files"
      ? "fd · 文件名 / 通配符"
      : mode() === "text"
        ? "rg · 文本内容"
        : vcsTab() === "worktree"
          ? "git / svn · 工作区状态"
          : "git / svn · 历史修改记录";

  return (
    <View testID="search-pane" class="bg-background" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      {/* 主区域头部：只剩一行上下文工具条（模式 / 输入框 / 搜索按钮已移到标题栏） */}
      <View class="gap-(--z-6) border-b border-border bg-card px-(--z-8) py-(--z-6)">
        {mode() === "vcs" ? (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 * zoom() }}>
            <View class="flex-row items-center gap-(--z-6)" style={{ minWidth: 0 }}>
              <View class="flex-row items-center gap-(--z-2) rounded-(--z-6) bg-muted p-(--z-2)">
                <Seg
                  testID="vcs-tab-worktree"
                  active={vcsTab() === "worktree"}
                  glyph={GLYPH.vcs}
                  label="工作区"
                  onPress={() => switchVcsTab("worktree")}
                />
                <Seg
                  testID="vcs-tab-history"
                  active={vcsTab() === "history"}
                  glyph={GLYPH.history}
                  label="历史"
                  onPress={() => switchVcsTab("history")}
                />
              </View>
              <View
                testID="scope-label"
                accessibilityLabel={`范围：${scopeLabel()}`}
                tooltip={tip("当前生效范围，可在左侧选择文件夹调整")}
                class="flex-row items-center gap-(--z-4) rounded-(--z-4) border border-border bg-background px-(--z-6) py-(--z-2)"
                style={{ minWidth: 0 }}
              >
                <IconBadge glyph={GLYPH.scope} label="生效范围" size={11} />
                <Text class="text-(length:--z-10) text-muted-foreground truncate">{scopeLabel()}</Text>
                {vcsScopeReady() ? (
                  <View
                    testID="scope-clear"
                    tooltip={tip("清空范围，回到空态引导")}
                    class="size-(--z-16) shrink-0 items-center justify-center rounded-(--z-4) hover:bg-accent active:bg-accent/70"
                    onPress={() => clearFolderSelection()}
                  >
                    <Text class="text-(length:--z-10) leading-none text-muted-foreground">×</Text>
                  </View>
                ) : null}
              </View>
              <IconBadge
                testID="mode-hint"
                glyph={mode() === "vcs" ? GLYPH.vcs : mode() === "text" ? GLYPH.text : GLYPH.files}
                label={modeHint()}
                size={11}
                class="rounded-(--z-4) border border-border bg-background px-(--z-6) py-(--z-2)"
              />
            </View>
            <View class="flex-row items-center gap-(--z-6)">
              <ViewSeg />
              <View class="h-(--z-12) w-px bg-border" />
              {vcsTab() === "history" ? (
                <>
                  <View class="flex-row items-center gap-(--z-2) rounded-(--z-6) bg-muted p-(--z-2)">
                    <Seg
                      active={vcsHistoryLimit() === 10}
                      glyph="10"
                      label="最近 10 次"
                      onPress={() => setVcsLimit(10)}
                    />
                    <Seg
                      active={vcsHistoryLimit() === 30}
                      glyph="30"
                      label="最近 30 次"
                      onPress={() => setVcsLimit(30)}
                    />
                    <Seg
                      active={vcsHistoryLimit() === 100}
                      glyph="100"
                      label="最近 100 次"
                      onPress={() => setVcsLimit(100)}
                    />
                  </View>
                  <View class="h-(--z-12) w-px bg-border" />
                  <GhostButton
                    glyph={GLYPH.expand}
                    label="全展开"
                    onPress={() => {
                      expandAllVcsCommits();
                      expandAllTree();
                    }}
                  />
                  <GhostButton
                    glyph={GLYPH.collapse}
                    label="全收起"
                    onPress={() => {
                      collapseAllVcsCommits(vcsVisibleCommits().map((c) => c.id));
                      if (viewMode() === "tree") collapseTree(vcsTreeCollapsibleKeys());
                    }}
                  />
                </>
              ) : viewMode() === "tree" ? (
                <>
                  <GhostButton glyph={GLYPH.expand} label="全展开" onPress={() => expandAllTree()} />
                  <GhostButton
                    glyph={GLYPH.collapse}
                    label="全收起"
                    onPress={() => collapseTree(vcsTreeCollapsibleKeys())}
                  />
                </>
              ) : null}
            </View>
          </View>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 * zoom() }}>
            <View class="flex-row items-center gap-(--z-6)" style={{ minWidth: 0 }}>
              <IconBadge
                testID="mode-hint"
                glyph={mode() === "vcs" ? GLYPH.vcs : mode() === "text" ? GLYPH.text : GLYPH.files}
                label={modeHint()}
                size={11}
                class="rounded-(--z-4) border border-border bg-background px-(--z-6) py-(--z-2)"
              />
              <View
                testID="scope-label"
                accessibilityLabel={`范围：${scopeLabel()}`}
                tooltip={tip("当前生效范围，可在左侧选择文件夹调整")}
                class="flex-row items-center gap-(--z-4) rounded-(--z-4) border border-border bg-background px-(--z-6) py-(--z-2)"
                style={{ minWidth: 0 }}
              >
                <IconBadge glyph={GLYPH.scope} label="生效范围" size={11} />
                <Text class="text-(length:--z-10) text-muted-foreground truncate">{scopeLabel()}</Text>
              </View>
            </View>
            <View class="flex-row items-center gap-(--z-6)">
              <ViewSeg />
              <View class="h-(--z-12) w-px bg-border" />
              <View class="flex-row items-center gap-(--z-2) rounded-(--z-6) bg-muted p-(--z-2)">
                <Seg
                  active={groupMode() === "root"}
                  glyph={GLYPH.scope}
                  label="文件夹"
                  onPress={() => switchGroupMode("root")}
                />
                <Seg
                  active={groupMode() === "ext"}
                  glyph={GLYPH.ext}
                  label="后缀"
                  onPress={() => switchGroupMode("ext")}
                />
                <Seg
                  active={groupMode() === "file"}
                  glyph={GLYPH.files}
                  label="文件"
                  onPress={() => switchGroupMode("file")}
                />
              </View>
              <View class="h-(--z-12) w-px bg-border" />
              <GhostButton
                glyph={GLYPH.expand}
                label="全展开"
                onPress={() => {
                  if (viewMode() === "tree") expandAllTree();
                  else expandAll();
                }}
              />
              <GhostButton
                glyph={GLYPH.collapse}
                label="全收起"
                onPress={() => {
                  if (viewMode() === "tree") collapseTree(searchTreeCollapsibleKeys());
                  else collapseAll(sections().map((s) => s.key));
                }}
              />
            </View>
          </View>
        )}
      </View>

      {/* 工具缺失提示（仅文件名 / 文本模式） */}
      {mode() !== "vcs" && errorText() ? (
        <View class="flex-row items-center gap-(--z-6) border-b border-destructive/30 bg-destructive/10 px-(--z-8) py-(--z-4)">
          <View class="size-(--z-14) shrink-0 items-center justify-center rounded-full bg-destructive/15">
            <Text class="text-(length:--z-9) font-bold text-destructive">!</Text>
          </View>
          <Text class="flex-1 text-(length:--z-11) text-destructive">{errorText()}</Text>
          <IconButton
            glyph={GLYPH.settings}
            label="去设置"
            size={12}
            tone="danger"
            class="size-(--z-20) rounded-(--z-4) border border-destructive/30 hover:bg-destructive/15"
            onPress={() => showSettings.set(true)}
          />
        </View>
      ) : null}

      {/* 变更模式：独立的结果区（列表 + diff 预览） */}
      {mode() === "vcs" ? (
        <View class="flex-1" style={{ minHeight: 0, minWidth: 0 }}>
          {errorText() ? (
            <View class="flex-row items-center gap-(--z-6) border-b border-destructive/30 bg-destructive/10 px-(--z-8) py-(--z-4)">
              <View class="size-(--z-14) shrink-0 items-center justify-center rounded-full bg-destructive/15">
                <Text class="text-(length:--z-9) font-bold text-destructive">!</Text>
              </View>
              <Text class="flex-1 text-(length:--z-11) text-destructive">{errorText()}</Text>
            </View>
          ) : null}
          <VcsView />
        </View>
      ) : null}

      {/* 结果元信息（仅搜索态展示） */}
      {mode() !== "vcs" ? (
      <View class="flex-1" style={{ minHeight: 0, minWidth: 0 }}>
      {searchActive() ? (
      <View class="flex-row items-center gap-(--z-6) border-b border-border bg-card/60 px-(--z-8) py-(--z-4)">
        {browseDirPath() ? (
          <IconButton
            testID="back-to-folder"
            glyph={GLYPH.back}
            label="返回文件夹"
            tooltip={"清空搜索并回到文件夹目录"}
            size={12}
            class="size-(--z-20) rounded-(--z-4) border border-border bg-background hover:bg-accent active:bg-accent/70"
            onPress={() => returnToBrowse()}
          />
        ) : null}
        <Text class="text-(length:--z-11) font-medium text-foreground">{rows().length} 条结果</Text>
        {rows().length > 0 ? (
          <Text class="text-(length:--z-10) text-muted-foreground">· {formatElapsed(elapsed())}</Text>
        ) : null}
        {selectedKeys().length > 0 ? (
          <View class="rounded-full bg-primary/10 px-(--z-6) py-px">
            <Text class="text-(length:--z-9) font-medium text-primary">已选 {selectedKeys().length} 项</Text>
          </View>
        ) : null}
        {truncated() ? (
          <View
            tooltip={tip("已达结果上限，可缩小范围或在设置里调高上限")}
            class="rounded-full bg-warning/15 px-(--z-6) py-px"
          >
            <Text class="text-(length:--z-9) font-medium text-warning">已截断</Text>
          </View>
        ) : null}
        {warnings().length > 0 ? (
          <Text class="max-w-(--z-220) text-(length:--z-10) text-muted-foreground truncate">
            {warnings()[0]}
          </Text>
        ) : null}
        <View class="flex-1" />
        {mode() === "text" ? (
          <IconButton
            testID="replace-toggle"
            glyph={GLYPH.replace}
            label="替换"
            tooltip={replaceOpen() ? "收起替换栏" : "替换当前搜索范围内的文本"}
            size={12}
            tone={replaceOpen() ? "primary" : "default"}
            class={cls(
              "size-(--z-20) rounded-(--z-4) border active:opacity-80",
              replaceOpen()
                ? "border-primary/40 bg-primary/10"
                : "border-border bg-background hover:bg-accent active:bg-accent/70",
            )}
            onPress={() => toggleReplaceBar()}
          />
        ) : null}
        {selectedFileCount() > 1 ? (
          <View class="flex-row items-center gap-(--z-4)">
            <IconButton
              testID="open-selected"
              glyph={GLYPH.open}
              label={
                (config()?.settings.openWith ?? "").trim().toLowerCase() === "winc"
                  ? `打开到 winc（${selectedFileCount()}）`
                  : `打开选中项（${selectedFileCount()}）`
              }
              tooltip={`打开选中的 ${selectedFileCount()} 个文件`}
              size={12}
              tone="onPrimary"
              class="size-(--z-20) rounded-(--z-4) bg-primary hover:bg-primary/90 active:bg-primary/80"
              onPress={() => openSelectedRows()}
            />
            <IconButton
              testID="clear-selected"
              glyph={GLYPH.clearSelection}
              label="清空选择"
              size={12}
              class="size-(--z-20) rounded-(--z-4) border border-border bg-background hover:bg-accent active:bg-accent/70"
              onPress={() => clearRowSelection()}
            />
          </View>
        ) : null}
        <Text
          tooltip={tip(lastCommand())}
          class="max-w-(--z-240) font-mono text-(length:--z-9) text-muted-foreground/80 truncate"
        >
          {shortPath(lastCommand(), 60)}
        </Text>
      </View>
      ) : null}

      {/* 文本模式替换栏：按当前搜索范围做字面量替换（先预检统计，再确认写盘） */}
      {mode() === "text" && searchActive() && replaceOpen() ? (
        <View
          testID="replace-bar"
          class="flex-row items-center gap-(--z-6) border-b border-border bg-card/60 px-(--z-8) py-(--z-4)"
        >
          <Text class="shrink-0 text-(length:--z-11) font-medium text-foreground">替换为</Text>
          <Input
            testID="replace-input"
            class="h-(--z-24) flex-1 rounded-(--z-4) border border-input bg-background px-(--z-8) text-(length:--z-11) text-foreground"
            style={{ minWidth: 0 }}
            value={replaceText()}
            placeholder="替换为（留空表示删除）"
            onSubmit={() => {
              if (!replacing()) void askReplaceAll();
            }}
            onChange={(e) => replaceText.set(e.value)}
          />
          <View
            testID="replace-all"
            role="button"
            accessibilityLabel={replacing() ? "替换中…" : "全部替换"}
            tooltip={tip("在当前搜索范围内替换所有匹配文件")}
            class={cls(
              "h-(--z-24) shrink-0 flex-row items-center rounded-(--z-4) px-(--z-8)",
              replacing() || !query().trim()
                ? "bg-muted"
                : "bg-primary hover:bg-primary/90 active:bg-primary/80",
            )}
            onPress={() => {
              if (!replacing()) void askReplaceAll();
            }}
          >
            <Text
              class={cls(
                "text-(length:--z-11) font-medium",
                replacing() || !query().trim() ? "text-muted-foreground" : "text-primary-foreground",
              )}
            >
              {replacing() ? "替换中…" : "全部替换"}
            </Text>
          </View>
          <Text class="shrink-0 max-w-(--z-200) text-(length:--z-10) text-muted-foreground truncate">
            范围：{scopeLabel()}
          </Text>
        </View>
      ) : null}

      {/* 左栏（浏览态目录 / 搜索态结果） + 右栏单栏预览：拖动分隔条调整预览宽度 */}
      <ResizablePanelGroup
        axis="horizontal"
        class="flex-1"
        style={{ minHeight: 0, minWidth: 0 }}
        handleClass="w-(--z-2) bg-transparent group-hover:bg-primary/40 group-active:bg-primary/70"
        handleThumbClass="h-(--z-32) w-(--z-3) rounded-full bg-muted-foreground opacity-0 transition group-hover:opacity-40 group-active:opacity-90"
        handleAccessibilityLabel="调整预览宽度"
      >
        <ResizablePanel minSize={120 * zoom()} class="min-h-0">
          {!searchActive() ? (
            browseDirPath() ? (
              <DirBrowsePane />
            ) : showingRecent() ? (
              <RecentPane />
            ) : (
              <EmptyState />
            )
          ) : rows().length === 0 ? (
            <EmptyState />
          ) : viewMode() === "tree" ? (
            <Scroll class="flex-1 px-(--z-6) py-(--z-4)">
              <View class="gap-0">
                <Each of={searchTreeRows()}>{(n) => <SearchTreeItem node={n} />}</Each>
              </View>
            </Scroll>
          ) : (
            <Scroll class="flex-1 px-(--z-6) py-(--z-4)">
              <Each of={sections()}>
                {(s) => (
                  <SectionView
                    sectionKey={s().key}
                    title={s().title}
                    subtitle={s().subtitle}
                    count={s().count}
                  >
                    <Each of={s().rows}>{(r) => <ResultRow row={r} />}</Each>
                  </SectionView>
                )}
              </Each>
            </Scroll>
          )}
        </ResizablePanel>
        <ResizablePanel
          size={previewWidth() * zoom()}
          minSize={PREVIEW_MIN_WIDTH * zoom()}
          maxSize={PREVIEW_MAX_WIDTH * zoom()}
          visible={!!previewTarget() || (!searchActive() && !!browseDirPath())}
          onResize={({ size }) => setPreviewWidth(size / zoom())}
          class="min-h-0"
        >
          {previewTarget() ? (
            <FileContentPane />
          ) : !searchActive() && browseDirPath() ? (
            <ChildDirPane />
          ) : (
            <View />
          )}
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* 底部状态条：右端放缩放控件。 */}
      <View
        testID="status-bar-files"
        class="flex-row items-center gap-(--z-6) border-t border-border bg-card/60 px-(--z-8) py-(--z-4)"
      >
        {loading() ? (
          <>
            <View class="size-(--z-6) rounded-full bg-warning" />
            <Text class="text-(length:--z-10) text-muted-foreground">搜索中…</Text>
            <View class="flex-1" />
            <IconButton
              testID="status-cancel"
              glyph={GLYPH.cancel}
              label="取消搜索"
              size={11}
              tone="primary"
              class="size-(--z-20)"
              onPress={() => cancelSearch()}
            />
          </>
        ) : (
          <>
            <View
              class={cls(
                "size-(--z-6) rounded-full",
                toolReady() ? "bg-success" : "bg-destructive",
              )}
            />
            <IconBadge
              glyph={mode() === "text" ? GLYPH.text : GLYPH.files}
              label={
                toolReady()
                  ? `${mode() === "files" ? "fd" : "rg"} ${tools()?.[mode() === "files" ? "fd" : "rg"].version || "已就绪"}`
                  : "工具未就绪"
              }
              size={11}
            />
            <View class="flex-1" />
            <IconBadge
              testID="status-help"
              glyph={GLYPH.help}
              label="操作说明"
              tooltip={
                !searchActive() && browseDirPath()
                  ? "单击文件夹在右侧看下级；单击文件预览；双击用系统程序打开；「上级」返回上一级。"
                  : !searchActive() && showingRecent()
                    ? "默认按修改时间从新到旧展示最近修改的文件（已排除忽略项）；单击预览，双击打开，Ctrl / Shift 多选。"
                    : "单击预览文件，双击用默认程序打开；Ctrl / Shift 多选；↑↓ 切换选中行，Enter 打开当前行；右键查看更多操作。"
              }
              size={11}
              class="size-(--z-20)"
            />
          </>
        )}
        <ZoomControl />
      </View>
      </View>
      ) : null}
    </View>
  );
}

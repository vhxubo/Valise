/** 主区域：搜索栏 + 结果元信息 + 按「文件夹 / 后缀 / 文件」分组的结果列表。 */

import { Scroll, Text, View } from "nsh";
import { Button, ContextMenu, Input, MenuItem, ResizablePanel, ResizablePanelGroup } from "nsh/base";
import type { CustomMenu } from "folderquicktool-native";

import type { Row, SearchTreeRow } from "../results";
import {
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
  previewRow,
  previewTarget,
  previewWidth,
  query,
  reveal,
  rows,
  runCustomMenu,
  runSearch,
  scopeLabel,
  searchTreeCollapsibleKeys,
  searchTreeRows,
  sections,
  selectRow,
  selectedFileCount,
  selectedKeys,
  setPreviewWidth,
  setVcsLimit,
  showSettings,
  switchGroupMode,
  switchMode,
  switchViewMode,
  switchVcsTab,
  toggleTreeCollapsed,
  toolReady,
  tools,
  truncated,
  vcsHistoryLimit,
  vcsLoading,
  vcsTab,
  vcsTreeCollapsibleKeys,
  vcsVisibleCommits,
  viewMode,
  warnings,
} from "../store";
import { cls, formatBytes, formatElapsed, isDoubleClick, shortPath } from "../ui";
import { FileIcon, FolderIcon } from "./FileIcon";
import { FilePreviewPane } from "./FilePreview";
import { TreeGuides } from "./Tree";
import { VcsView } from "./VcsPane";

const POPUP = "min-w-52 rounded-lg border border-border bg-popover p-1 shadow-xl";
const ITEM =
  "rounded-md px-2.5 py-1 text-[12px] text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";

/** 分段控件的一段：选中态用卡片色浮在轨道上，比整块主色更轻。 */
function Seg(props: { active: boolean; label: string; onPress: () => void; testID?: string }) {
  return (
    <View
      testID={props.testID}
      class={cls(
        "rounded px-1.5 py-0.5",
        props.active ? "bg-card shadow-sm" : "hover:bg-accent/70",
      )}
      onPress={props.onPress}
    >
      <Text
        class={cls(
          "text-[11px]",
          props.active ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** 轻量文字按钮（工具条上的全展开 / 全收起）。 */
function GhostButton(props: { label: string; onPress: () => void }) {
  return (
    <View
      class="rounded px-1.5 py-0.5 hover:bg-accent active:bg-accent/70"
      onPress={props.onPress}
    >
      <Text class="text-[10px] text-muted-foreground">{props.label}</Text>
    </View>
  );
}

/**
 * 双击判定状态。放在组件外：行会因为选中态变化而重渲染，
 * 状态若挂在组件实例上会被重置，第二次按下就认不出是双击了。
 */
const pressState = { at: 0, key: "" };

/** 单条结果（文件名命中 / 文本命中）。`guides` 是树状视图里的层级引导线数量。 */
function ResultRow(props: { row: () => Row; guides?: number }) {
  const r = props.row;
  const customMenus = (): CustomMenu[] =>
    (config()?.menus ?? []).filter((m) => m.enabled && m.target === "file");
  const isSelected = () => selectedKeys().includes(r().key);
  // 该行属于多选且选中了多个文件：右键「打开」与双击都打开整组。
  const multiOpen = () => isSelected() && selectedFileCount() > 1;
  // 文件就在根目录时 dir 等于 rootPath，与上一行的「分组 / 根」重复，不再展示。
  const relDir = () => {
    const d = r().dir;
    return d && d.toLowerCase() !== r().rootPath.toLowerCase() ? d : "";
  };

  return (
    <ContextMenu
      popupClass={POPUP}
      onOpenChange={(e) => {
        // 右键未选中的行时先选中它；右键已选中的行保留整组多选（便于一起打开）。
        if (e.open) ensureRowSelected(r().key);
      }}
      trigger={
        <View class="flex-row items-stretch" style={{ minWidth: 0 }}>
          {props.guides ? <TreeGuides count={props.guides} /> : null}
          <View
            testID={`result-${r().name}`}
            tooltip={r().path}
            class={cls(
              "flex-1 flex-row items-start gap-2 rounded-md border px-1.5 py-1",
              props.guides ? "px-1" : "px-1.5",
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
            <View class="mt-0.5 h-6 w-6 shrink-0 items-center justify-center rounded-md border border-border bg-muted/60">
              <FileIcon name={() => r().name} size={16} />
            </View>
            <View class="flex-1 gap-0.5" style={{ minWidth: 0 }}>
              <View class="flex-row items-center gap-1" style={{ minWidth: 0 }}>
                <View class="flex-1" style={{ minWidth: 0 }}>
                  <Text class="text-[12px] font-medium text-foreground truncate">{r().name}</Text>
                </View>
                {r().line > 0 ? (
                  <View class="shrink-0 rounded bg-primary/10 px-1 py-px">
                    <Text class="font-mono text-[9px] font-medium text-primary">:{r().line}</Text>
                  </View>
                ) : null}
              </View>
              {r().kind === "text" ? (
                <View class="rounded bg-muted/70 px-1.5 py-px">
                  <Text class="font-mono text-[10px] text-foreground/80 truncate">{r().text}</Text>
                </View>
              ) : null}
              <View class="flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
                <Text class="flex-1 text-[10px] text-muted-foreground truncate">
                  {r().groupName} / {r().rootName}
                  {relDir() ? ` / ${relDir()}` : ""}
                </Text>
                {r().size > 0 ? (
                  <Text class="shrink-0 text-[10px] text-muted-foreground">{formatBytes(r().size)}</Text>
                ) : null}
              </View>
            </View>
          </View>
        </View>
      }
    >
      <MenuItem class={ITEM} onSelect={() => openRow(r())}>
        <Text class="text-[12px]">
          {multiOpen() ? `打开选中的 ${selectedFileCount()} 个文件` : "打开"}
        </Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openInPowerShell(r().path)}>
        <Text class="text-[12px]">PowerShell 打开</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openElevated(r().path)}>
        <Text class="text-[12px]">管理员打开（白名单校验）</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => reveal(r().path)}>
        <Text class="text-[12px]">打开所在目录</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => copyPath(r().path)}>
        <Text class="text-[12px]">复制路径</Text>
      </MenuItem>
      <Each of={customMenus()}>
        {(m) => (
          <MenuItem
            class={ITEM}
            onSelect={() =>
              runCustomMenu(m().id, "file", r().path, r().groupName, r().rootName, r().line)
            }
          >
            <Text class="text-[12px]">{m().label}</Text>
          </MenuItem>
        )}
      </Each>
    </ContextMenu>
  );
}

/** 一个可折叠分组段。 */
function SectionView(props: { sectionKey: string; title: string; subtitle: string; count: number; children: any }) {
  const isCollapsed = () => !!collapsed()[props.sectionKey];
  return (
    <View class="mb-1">
      <View
        class="flex-row items-center gap-1.5 rounded-md px-1.5 py-1 hover:bg-accent/60"
        onPress={() => {
          const cur = { ...collapsed() };
          if (cur[props.sectionKey]) delete cur[props.sectionKey];
          else cur[props.sectionKey] = true;
          collapsed.set(cur);
        }}
      >
        <Text class="w-2.5 text-[10px] text-muted-foreground">{isCollapsed() ? "▸" : "▾"}</Text>
        <Text class="shrink-0 text-[11px] font-semibold text-foreground">{props.title}</Text>
        {props.subtitle ? (
          <View class="rounded-full bg-muted px-1.5 py-px" style={{ minWidth: 0 }}>
            <Text class="text-[9px] text-muted-foreground truncate">{props.subtitle}</Text>
          </View>
        ) : null}
        <View class="flex-1" />
        <View class="rounded-full bg-primary/10 px-1.5 py-px">
          <Text class="text-[9px] font-medium text-primary">{props.count}</Text>
        </View>
      </View>
      {isCollapsed() ? null : <View class="gap-0 pl-0.5 pr-0.5">{props.children}</View>}
    </View>
  );
}

/** 工具条上的「展示：树状 / 平铺」切换。 */
function ViewSeg() {
  return (
    <>
      <Text class="text-[10px] text-muted-foreground">展示</Text>
      <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
        <Seg
          testID="view-tree"
          active={viewMode() === "tree"}
          label="树状"
          onPress={() => switchViewMode("tree")}
        />
        <Seg
          testID="view-flat"
          active={viewMode() === "flat"}
          label="平铺"
          onPress={() => switchViewMode("flat")}
        />
      </View>
    </>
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
          "flex-1 flex-row items-center gap-1.5 rounded-md px-1",
          isRoot() ? "py-1 hover:bg-accent/60" : "py-0.5 hover:bg-accent/50",
        )}
        style={{ minWidth: 0 }}
        onPress={() => toggleTreeCollapsed(n().key)}
      >
        <Text class="w-2.5 shrink-0 text-[10px] text-muted-foreground">
          {n().expanded ? "▾" : "▸"}
        </Text>
        <FolderIcon kind={isRoot() ? "root" : "dir"} expanded={() => n().expanded} size={14} />
        <Text
          class={cls(
            "shrink-0 truncate",
            isRoot()
              ? "text-[11px] font-semibold text-foreground"
              : "text-[11px] font-medium text-foreground",
          )}
        >
          {n().label}
        </Text>
        {n().subtitle ? (
          <View class="rounded-full bg-muted px-1.5 py-px" style={{ minWidth: 0 }}>
            <Text class="text-[9px] text-muted-foreground truncate">{n().subtitle}</Text>
          </View>
        ) : null}
        <View class="flex-1" />
        <View class="rounded-full bg-primary/10 px-1.5 py-px">
          <Text class="text-[9px] font-medium text-primary">{n().count}</Text>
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
      class="rounded-full border border-border bg-card px-2 py-0.5 hover:border-primary/40 hover:bg-primary/5 active:bg-primary/10"
      onPress={() => {
        query.set(props.text);
        runSearch();
      }}
    >
      <Text class="font-mono text-[10px] text-muted-foreground">{props.text}</Text>
    </View>
  );
}

/**
 * 空结果提示。`folderTotal()` 必须写在 JSX 表达式里：
 * 组件体只跑一次，提前算成局部变量会一直停在挂载时的值（配置是异步读进来的）。
 */
function EmptyState() {
  return (
    <View class="flex-1 items-center justify-center gap-2.5 p-4">
      <View class="size-10 items-center justify-center rounded-xl border border-border bg-muted/50">
        <Text class="text-[16px] text-muted-foreground">⌕</Text>
      </View>
      <View class="items-center gap-1">
        <Text class="text-[12px] font-semibold text-foreground">
          {folderTotal() === 0 ? "先绑定几个常用文件夹" : "输入关键词开始搜索"}
        </Text>
        <Text class="max-w-[420px] text-center text-[11px] leading-relaxed text-muted-foreground">
          {folderTotal() === 0
            ? "从资源管理器把文件夹拖到左侧的分组卡片上，或拖到底部绑定区；也可以右键分组「手动添加路径」。"
            : "文件名模式走 fd：支持子串（report）和通配符（*app*、*.ps1）；文本模式走 rg：在生效分组的固定文件夹里搜内容行。"}
        </Text>
      </View>
      {folderTotal() > 0 ? (
        <View class="flex-row items-center gap-1.5">
          <Text class="text-[10px] text-muted-foreground">试试</Text>
          <ExampleChip text="*.ps1" />
          <ExampleChip text="*app*" />
          <ExampleChip text="report" />
        </View>
      ) : null}
    </View>
  );
}

export function SearchPane() {
  const q = query;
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
      {/* 搜索栏 */}
      <View class="gap-1.5 border-b border-border bg-card px-2 py-1.5">
        {/* 输入框吃掉剩余宽度；minWidth: 0 让它能被压缩，不会把「搜索」按钮挤出可视区 */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
            <Seg active={mode() === "vcs"} label="变更" onPress={() => switchMode("vcs")} />
            <Seg active={mode() === "files"} label="文件名" onPress={() => switchMode("files")} />
            <Seg active={mode() === "text"} label="文本" onPress={() => switchMode("text")} />
          </View>
          <Input
            testID="search-input"
            class="h-7 rounded-md border border-input bg-background px-2 text-[12px] text-foreground"
            style={{ flex: 1, minWidth: 0 }}
            value={q()}
            placeholder={
              mode() === "files"
                ? "文件名关键词，或 *.ps1 / *app*"
                : mode() === "text"
                  ? "要搜索的文本内容（按字面量）"
                  : "筛选路径关键词（输入即筛选，留空看全部）"
            }
            onSubmit={() => runSearch()}
            onChange={(e) => q.set(e.value)}
          />
          <Button
            testID="search-button"
            class="h-7 items-center justify-center rounded-md bg-primary px-3 hover:bg-primary/90 active:bg-primary/80"
            onPress={() => runSearch()}
          >
            <Text class="text-[12px] font-medium text-primary-foreground">
              {mode() === "vcs"
                ? vcsLoading()
                  ? "读取中…"
                  : "刷新"
                : loading()
                  ? "搜索中…"
                  : "搜索"}
            </Text>
          </Button>
        </View>

        {mode() === "vcs" ? (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <View class="flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
              <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                <Seg active={vcsTab() === "worktree"} label="工作区" onPress={() => switchVcsTab("worktree")} />
                <Seg active={vcsTab() === "history"} label="历史" onPress={() => switchVcsTab("history")} />
              </View>
              <View class="rounded border border-border bg-background px-1.5 py-0.5" style={{ minWidth: 0 }}>
                <Text class="text-[10px] text-muted-foreground truncate">范围：{scopeLabel()}</Text>
              </View>
              <View class="rounded border border-border bg-background px-1.5 py-0.5">
                <Text class="text-[10px] text-muted-foreground">{modeHint()}</Text>
              </View>
            </View>
            <View class="flex-row items-center gap-1.5">
              <ViewSeg />
              <View class="h-3 w-px bg-border" />
              {vcsTab() === "history" ? (
                <>
                  <Text class="text-[10px] text-muted-foreground">最近</Text>
                  <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                    <Seg
                      active={vcsHistoryLimit() === 10}
                      label="10 次"
                      onPress={() => setVcsLimit(10)}
                    />
                    <Seg
                      active={vcsHistoryLimit() === 30}
                      label="30 次"
                      onPress={() => setVcsLimit(30)}
                    />
                    <Seg
                      active={vcsHistoryLimit() === 100}
                      label="100 次"
                      onPress={() => setVcsLimit(100)}
                    />
                  </View>
                  <View class="h-3 w-px bg-border" />
                  <GhostButton
                    label="全展开"
                    onPress={() => {
                      expandAllVcsCommits();
                      expandAllTree();
                    }}
                  />
                  <GhostButton
                    label="全收起"
                    onPress={() => {
                      collapseAllVcsCommits(vcsVisibleCommits().map((c) => c.id));
                      if (viewMode() === "tree") collapseTree(vcsTreeCollapsibleKeys());
                    }}
                  />
                </>
              ) : viewMode() === "tree" ? (
                <>
                  <GhostButton label="全展开" onPress={() => expandAllTree()} />
                  <GhostButton label="全收起" onPress={() => collapseTree(vcsTreeCollapsibleKeys())} />
                </>
              ) : null}
            </View>
          </View>
        ) : (
          <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
            <View class="flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
              <View class="rounded border border-border bg-background px-1.5 py-0.5">
                <Text class="text-[10px] text-muted-foreground">{modeHint()}</Text>
              </View>
              <View class="rounded border border-border bg-background px-1.5 py-0.5" style={{ minWidth: 0 }}>
                <Text class="text-[10px] text-muted-foreground truncate">范围：{scopeLabel()}</Text>
              </View>
            </View>
            <View class="flex-row items-center gap-1.5">
              <ViewSeg />
              <View class="h-3 w-px bg-border" />
              <Text class="text-[10px] text-muted-foreground">分组方式</Text>
              <View class="flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
                <Seg active={groupMode() === "root"} label="文件夹" onPress={() => switchGroupMode("root")} />
                <Seg active={groupMode() === "ext"} label="后缀" onPress={() => switchGroupMode("ext")} />
                <Seg active={groupMode() === "file"} label="文件" onPress={() => switchGroupMode("file")} />
              </View>
              <View class="h-3 w-px bg-border" />
              <GhostButton
                label="全展开"
                onPress={() => {
                  if (viewMode() === "tree") expandAllTree();
                  else expandAll();
                }}
              />
              <GhostButton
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
        <View class="flex-row items-center gap-1.5 border-b border-destructive/30 bg-destructive/10 px-2 py-1">
          <View class="size-3.5 shrink-0 items-center justify-center rounded-full bg-destructive/15">
            <Text class="text-[9px] font-bold text-destructive">!</Text>
          </View>
          <Text class="flex-1 text-[11px] text-destructive">{errorText()}</Text>
          <View class="shrink-0 rounded border border-destructive/30 px-1.5 py-px hover:bg-destructive/15" onPress={() => showSettings.set(true)}>
            <Text class="text-[10px] font-medium text-destructive">去设置</Text>
          </View>
        </View>
      ) : null}

      {/* 变更模式：独立的结果区（列表 + diff 预览） */}
      {mode() === "vcs" ? (
        <View class="flex-1" style={{ minHeight: 0, minWidth: 0 }}>
          {errorText() ? (
            <View class="flex-row items-center gap-1.5 border-b border-destructive/30 bg-destructive/10 px-2 py-1">
              <View class="size-3.5 shrink-0 items-center justify-center rounded-full bg-destructive/15">
                <Text class="text-[9px] font-bold text-destructive">!</Text>
              </View>
              <Text class="flex-1 text-[11px] text-destructive">{errorText()}</Text>
            </View>
          ) : null}
          <VcsView />
        </View>
      ) : null}

      {/* 结果元信息 */}
      {mode() !== "vcs" ? (
      <View class="flex-1" style={{ minHeight: 0, minWidth: 0 }}>
      <View class="flex-row items-center gap-1.5 border-b border-border bg-card/60 px-2 py-1">
        <Text class="text-[11px] font-medium text-foreground">{rows().length} 条结果</Text>
        {rows().length > 0 ? (
          <Text class="text-[10px] text-muted-foreground">· {formatElapsed(elapsed())}</Text>
        ) : null}
        {selectedKeys().length > 0 ? (
          <View class="rounded-full bg-primary/10 px-1.5 py-px">
            <Text class="text-[9px] font-medium text-primary">已选 {selectedKeys().length} 项</Text>
          </View>
        ) : null}
        {truncated() ? (
          <View class="rounded-full bg-warning/15 px-1.5 py-px">
            <Text class="text-[9px] font-medium text-warning">已截断（达结果上限，可缩小范围或调高上限）</Text>
          </View>
        ) : null}
        {warnings().length > 0 ? (
          <Text class="max-w-[220px] text-[10px] text-muted-foreground truncate">
            {warnings()[0]}
          </Text>
        ) : null}
        <View class="flex-1" />
        {selectedFileCount() > 1 ? (
          <View class="flex-row items-center gap-1">
            <View
              testID="open-selected"
              class="rounded bg-primary px-1.5 py-0.5 hover:bg-primary/90 active:bg-primary/80"
              onPress={() => openSelectedRows()}
            >
              <Text class="text-[10px] font-medium text-primary-foreground">
                {(config()?.settings.openWith ?? "").trim().toLowerCase() === "winc"
                  ? "打开到 winc"
                  : "打开选中项"}
                （{selectedFileCount()}）
              </Text>
            </View>
            <View
              testID="clear-selected"
              class="rounded border border-border bg-background px-1.5 py-0.5 hover:bg-accent active:bg-accent/70"
              onPress={() => clearRowSelection()}
            >
              <Text class="text-[10px] text-muted-foreground">清空选择</Text>
            </View>
          </View>
        ) : null}
        <Text
          tooltip={lastCommand()}
          class="max-w-[240px] font-mono text-[9px] text-muted-foreground/80 truncate"
        >
          {shortPath(lastCommand(), 60)}
        </Text>
      </View>

      {/* 结果区 + 右侧预览：拖动中间分隔条调整预览宽度；未单击结果时预览面板隐藏 */}
      <ResizablePanelGroup
        axis="horizontal"
        class="flex-1"
        style={{ minHeight: 0, minWidth: 0 }}
        handleClass="w-[2px] bg-transparent group-hover:bg-primary/40 group-active:bg-primary/70"
        handleThumbClass="h-8 w-[3px] rounded-full bg-muted-foreground opacity-0 transition group-hover:opacity-40 group-active:opacity-90"
        handleAccessibilityLabel="调整预览宽度"
      >
        <ResizablePanel minSize={120} class="min-h-0">
          {rows().length === 0 ? (
            <EmptyState />
          ) : viewMode() === "tree" ? (
            <Scroll class="flex-1 px-1.5 py-1">
              <View class="gap-0">
                <Each of={searchTreeRows()}>{(n) => <SearchTreeItem node={n} />}</Each>
              </View>
            </Scroll>
          ) : (
            <Scroll class="flex-1 px-1.5 py-1">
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
          size={previewWidth()}
          minSize={PREVIEW_MIN_WIDTH}
          maxSize={PREVIEW_MAX_WIDTH}
          visible={!!previewTarget()}
          onResize={({ size }) => setPreviewWidth(size)}
          class="min-h-0"
        >
          {previewTarget() ? <FilePreviewPane /> : <View />}
        </ResizablePanel>
      </ResizablePanelGroup>

      {/* 底部状态条 */}
      <View class="flex-row items-center gap-1.5 border-t border-border bg-card/60 px-2 py-1">
        <View
          class={cls(
            "size-1.5 rounded-full",
            toolReady() ? "bg-success" : "bg-destructive",
          )}
        />
        <Text class="text-[10px] text-muted-foreground">
          {toolReady()
            ? mode() === "files"
              ? `fd：${tools()?.fd.version || "已就绪"}`
              : `rg：${tools()?.rg.version || "已就绪"}`
            : "工具未就绪"}
        </Text>
        <View class="flex-1" />
        <Text class="text-[10px] text-muted-foreground">
          单击预览 · 双击打开文件 · Ctrl / Shift 多选 · 右键更多操作
        </Text>
      </View>
      </View>
      ) : null}
    </View>
  );
}

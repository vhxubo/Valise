/** 主区域：搜索栏 + 结果元信息 + 按「文件夹 / 后缀 / 文件」分组的结果列表。 */

import { Scroll, Text, View } from "nsh";
import { Button, ContextMenu, Input, MenuItem } from "nsh/base";
import type { CustomMenu } from "folderquicktool-native";

import type { Row } from "../results";
import {
  clearRowSelection,
  collapseAll,
  collapsed,
  config,
  copyPath,
  elapsed,
  ensureRowSelected,
  errorText,
  expandAll,
  folderTotal,
  groupMode,
  lastCommand,
  loading,
  mode,
  openElevated,
  openInPowerShell,
  openRow,
  openSelectedRows,
  query,
  reveal,
  rows,
  runCustomMenu,
  runSearch,
  scopeLabel,
  sections,
  selectRow,
  selectedFileCount,
  selectedKeys,
  showSettings,
  switchGroupMode,
  switchMode,
  toolReady,
  tools,
  truncated,
  warnings,
} from "../store";
import { cls, formatBytes, formatElapsed, isDoubleClick, shortPath } from "../ui";

const POPUP = "min-w-56 rounded-lg border border-border bg-popover p-1 shadow-xl";
const ITEM =
  "rounded-md px-3 py-1.5 text-sm text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";

/** 分段控件的一段：选中态用卡片色浮在轨道上，比整块主色更轻。 */
function Seg(props: { active: boolean; label: string; onPress: () => void }) {
  return (
    <View
      class={cls(
        "rounded-md px-2.5 py-1",
        props.active ? "bg-card shadow-sm" : "hover:bg-accent/70",
      )}
      onPress={props.onPress}
    >
      <Text
        class={cls(
          "text-[12px]",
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
      class="rounded-md px-2 py-1 hover:bg-accent active:bg-accent/70"
      onPress={props.onPress}
    >
      <Text class="text-[11px] text-muted-foreground">{props.label}</Text>
    </View>
  );
}

/**
 * 双击判定状态。放在组件外：行会因为选中态变化而重渲染，
 * 状态若挂在组件实例上会被重置，第二次按下就认不出是双击了。
 */
const pressState = { at: 0, key: "" };

/** 单条结果（文件名命中 / 文本命中）。 */
function ResultRow(props: { row: () => Row }) {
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
        <View
          testID={`result-${r().name}`}
          tooltip={r().path}
          class={cls(
            "flex-row items-start gap-3 rounded-lg border px-2.5 py-2",
            isSelected()
              ? "border-primary/40 bg-primary/10"
              : "border-transparent hover:bg-accent/60 active:bg-accent/80",
          )}
          onPress={(e) => {
            // 双击 = 按配置打开：多选时把选中的文件一起打开到 winc，否则只开这一行。
            if (isDoubleClick(pressState, r().key, e.clickCount)) {
              openRow(r());
              return;
            }
            selectRow(r().key, e.modifiers.control, e.modifiers.shift);
          }}
        >
          <View class="mt-0.5 h-9 w-11 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60 px-1">
            <Text class="font-mono text-[10px] font-medium text-muted-foreground truncate">
              {r().ext ? `.${r().ext}` : "—"}
            </Text>
          </View>
          <View class="flex-1 gap-1" style={{ minWidth: 0 }}>
            <View class="flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
              <View class="flex-1" style={{ minWidth: 0 }}>
                <Text class="text-[13px] font-medium text-foreground truncate">{r().name}</Text>
              </View>
              {r().line > 0 ? (
                <View class="shrink-0 rounded bg-primary/10 px-1.5 py-px">
                  <Text class="font-mono text-[10px] font-medium text-primary">:{r().line}</Text>
                </View>
              ) : null}
            </View>
            {r().kind === "text" ? (
              <View class="rounded-md bg-muted/70 px-2 py-1">
                <Text class="font-mono text-[11px] text-foreground/80 truncate">{r().text}</Text>
              </View>
            ) : null}
            <View class="flex-row items-center gap-2" style={{ minWidth: 0 }}>
              <Text class="flex-1 text-[11px] text-muted-foreground truncate">
                {r().groupName} / {r().rootName}
                {relDir() ? ` / ${relDir()}` : ""}
              </Text>
              {r().size > 0 ? (
                <Text class="shrink-0 text-[10px] text-muted-foreground">{formatBytes(r().size)}</Text>
              ) : null}
            </View>
          </View>
        </View>
      }
    >
      <MenuItem class={ITEM} onSelect={() => openRow(r())}>
        <Text class="text-sm">
          {multiOpen() ? `打开选中的 ${selectedFileCount()} 个文件` : "打开"}
        </Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openInPowerShell(r().path)}>
        <Text class="text-sm">PowerShell 打开</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openElevated(r().path)}>
        <Text class="text-sm">管理员打开（白名单校验）</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => reveal(r().path)}>
        <Text class="text-sm">打开所在目录</Text>
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => copyPath(r().path)}>
        <Text class="text-sm">复制路径</Text>
      </MenuItem>
      <Each of={customMenus()}>
        {(m) => (
          <MenuItem
            class={ITEM}
            onSelect={() =>
              runCustomMenu(m().id, "file", r().path, r().groupName, r().rootName, r().line)
            }
          >
            <Text class="text-sm">{m().label}</Text>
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
    <View class="mb-1.5">
      <View
        class="flex-row items-center gap-2 rounded-lg px-2.5 py-2 hover:bg-accent/60"
        onPress={() => {
          const cur = { ...collapsed() };
          if (cur[props.sectionKey]) delete cur[props.sectionKey];
          else cur[props.sectionKey] = true;
          collapsed.set(cur);
        }}
      >
        <Text class="w-3 text-[11px] text-muted-foreground">{isCollapsed() ? "▸" : "▾"}</Text>
        <Text class="shrink-0 text-[12px] font-semibold text-foreground">{props.title}</Text>
        {props.subtitle ? (
          <View class="rounded-full bg-muted px-2 py-0.5" style={{ minWidth: 0 }}>
            <Text class="text-[10px] text-muted-foreground truncate">{props.subtitle}</Text>
          </View>
        ) : null}
        <View class="flex-1" />
        <View class="rounded-full bg-primary/10 px-2 py-0.5">
          <Text class="text-[10px] font-medium text-primary">{props.count}</Text>
        </View>
      </View>
      {isCollapsed() ? null : <View class="gap-0.5 pl-1 pr-0.5">{props.children}</View>}
    </View>
  );
}

/** 空结果里的示例关键词：点一下直接填入并搜索。 */
function ExampleChip(props: { text: string }) {
  return (
    <View
      class="rounded-full border border-border bg-card px-2.5 py-1 hover:border-primary/40 hover:bg-primary/5 active:bg-primary/10"
      onPress={() => {
        query.set(props.text);
        runSearch();
      }}
    >
      <Text class="font-mono text-[11px] text-muted-foreground">{props.text}</Text>
    </View>
  );
}

/**
 * 空结果提示。`folderTotal()` 必须写在 JSX 表达式里：
 * 组件体只跑一次，提前算成局部变量会一直停在挂载时的值（配置是异步读进来的）。
 */
function EmptyState() {
  return (
    <View class="flex-1 items-center justify-center gap-4 p-8">
      <View class="size-14 items-center justify-center rounded-2xl border border-border bg-muted/50">
        <Text class="text-[22px] text-muted-foreground">⌕</Text>
      </View>
      <View class="items-center gap-1.5">
        <Text class="text-[15px] font-semibold text-foreground">
          {folderTotal() === 0 ? "先绑定几个常用文件夹" : "输入关键词开始搜索"}
        </Text>
        <Text class="max-w-[440px] text-center text-[12px] leading-relaxed text-muted-foreground">
          {folderTotal() === 0
            ? "从资源管理器把文件夹拖到左侧的分组卡片上，或拖到底部绑定区；也可以右键分组「手动添加路径」。"
            : "文件名模式走 fd：支持子串（report）和通配符（*app*、*.ps1）；文本模式走 rg：在生效分组的固定文件夹里搜内容行。"}
        </Text>
      </View>
      {folderTotal() > 0 ? (
        <View class="flex-row items-center gap-2">
          <Text class="text-[11px] text-muted-foreground">试试</Text>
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
  const modeHint = () => (mode() === "files" ? "fd · 文件名 / 通配符" : "rg · 文本内容");

  return (
    <View class="bg-background" style={{ flex: 1, minWidth: 0 }}>
      {/* 搜索栏 */}
      <View class="gap-3 border-b border-border bg-card px-5 py-4">
        {/* 输入框吃掉剩余宽度；minWidth: 0 让它能被压缩，不会把「搜索」按钮挤出可视区 */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-1">
            <Seg active={mode() === "files"} label="文件名" onPress={() => switchMode("files")} />
            <Seg active={mode() === "text"} label="文本" onPress={() => switchMode("text")} />
          </View>
          <Input
            testID="search-input"
            class="h-10 rounded-lg border border-input bg-background px-3 text-[13px] text-foreground"
            style={{ flex: 1, minWidth: 0 }}
            value={q()}
            placeholder={
              mode() === "files" ? "文件名关键词，或 *.ps1 / *app*" : "要搜索的文本内容（按字面量）"
            }
            onSubmit={() => runSearch()}
            onChange={(e) => q.set(e.value)}
          />
          <Button
            testID="search-button"
            class="h-10 items-center justify-center rounded-lg bg-primary px-5 hover:bg-primary/90 active:bg-primary/80"
            onPress={() => runSearch()}
          >
            <Text class="text-[13px] font-medium text-primary-foreground">
              {loading() ? "搜索中…" : "搜索"}
            </Text>
          </Button>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <View class="flex-row items-center gap-2" style={{ minWidth: 0 }}>
            <View class="rounded-md border border-border bg-background px-2 py-1">
              <Text class="text-[11px] text-muted-foreground">{modeHint()}</Text>
            </View>
            <View class="rounded-md border border-border bg-background px-2 py-1" style={{ minWidth: 0 }}>
              <Text class="text-[11px] text-muted-foreground truncate">范围：{scopeLabel()}</Text>
            </View>
          </View>
          <View class="flex-row items-center gap-2">
            <Text class="text-[11px] text-muted-foreground">分组方式</Text>
            <View class="flex-row items-center gap-0.5 rounded-lg bg-muted p-1">
              <Seg active={groupMode() === "root"} label="文件夹" onPress={() => switchGroupMode("root")} />
              <Seg active={groupMode() === "ext"} label="后缀" onPress={() => switchGroupMode("ext")} />
              <Seg active={groupMode() === "file"} label="文件" onPress={() => switchGroupMode("file")} />
            </View>
            <View class="h-4 w-px bg-border" />
            <GhostButton label="全展开" onPress={() => expandAll()} />
            <GhostButton
              label="全收起"
              onPress={() => collapseAll(sections().map((s) => s.key))}
            />
          </View>
        </View>
      </View>

      {/* 工具缺失提示 */}
      {errorText() ? (
        <View class="flex-row items-center gap-2 border-b border-destructive/30 bg-destructive/10 px-5 py-2">
          <View class="size-4 shrink-0 items-center justify-center rounded-full bg-destructive/15">
            <Text class="text-[10px] font-bold text-destructive">!</Text>
          </View>
          <Text class="flex-1 text-[12px] text-destructive">{errorText()}</Text>
          <View class="shrink-0 rounded-md border border-destructive/30 px-2 py-0.5 hover:bg-destructive/15" onPress={() => showSettings.set(true)}>
            <Text class="text-[11px] font-medium text-destructive">去设置</Text>
          </View>
        </View>
      ) : null}

      {/* 结果元信息 */}
      <View class="flex-row items-center gap-2 border-b border-border bg-card/60 px-5 py-2">
        <Text class="text-[12px] font-medium text-foreground">{rows().length} 条结果</Text>
        {rows().length > 0 ? (
          <Text class="text-[11px] text-muted-foreground">· {formatElapsed(elapsed())}</Text>
        ) : null}
        {selectedKeys().length > 0 ? (
          <View class="rounded-full bg-primary/10 px-2 py-0.5">
            <Text class="text-[10px] font-medium text-primary">已选 {selectedKeys().length} 项</Text>
          </View>
        ) : null}
        {truncated() ? (
          <View class="rounded-full bg-warning/15 px-2 py-0.5">
            <Text class="text-[10px] font-medium text-warning">已截断（达结果上限，可缩小范围或调高上限）</Text>
          </View>
        ) : null}
        {warnings().length > 0 ? (
          <Text class="max-w-[220px] text-[11px] text-muted-foreground truncate">
            {warnings()[0]}
          </Text>
        ) : null}
        <View class="flex-1" />
        {selectedFileCount() > 1 ? (
          <View class="flex-row items-center gap-1.5">
            <View
              testID="open-selected"
              class="rounded-md bg-primary px-2.5 py-1 hover:bg-primary/90 active:bg-primary/80"
              onPress={() => openSelectedRows()}
            >
              <Text class="text-[11px] font-medium text-primary-foreground">
                {(config()?.settings.openWith ?? "").trim().toLowerCase() === "winc"
                  ? "打开到 winc"
                  : "打开选中项"}
                （{selectedFileCount()}）
              </Text>
            </View>
            <View
              testID="clear-selected"
              class="rounded-md border border-border bg-background px-2 py-1 hover:bg-accent active:bg-accent/70"
              onPress={() => clearRowSelection()}
            >
              <Text class="text-[11px] text-muted-foreground">清空选择</Text>
            </View>
          </View>
        ) : null}
        <Text
          tooltip={lastCommand()}
          class="max-w-[260px] font-mono text-[10px] text-muted-foreground/80 truncate"
        >
          {shortPath(lastCommand(), 60)}
        </Text>
      </View>

      {/* 结果区 */}
      {rows().length === 0 ? (
        <EmptyState />
      ) : (
        <Scroll class="flex-1 px-2.5 py-3">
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

      {/* 底部状态条 */}
      <View class="flex-row items-center gap-2 border-t border-border bg-card/60 px-5 py-2">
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
          双击打开文件 · Ctrl / Shift 多选 · 右键更多操作
        </Text>
      </View>
    </View>
  );
}

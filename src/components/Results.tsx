/** 主区域：搜索栏 + 结果元信息 + 按「文件夹 / 后缀 / 文件」分组的结果列表。 */

import { Scroll, Text, View } from "nsh";
import { Button, ContextMenu, Input, MenuItem } from "nsh/base";
import type { CustomMenu } from "folderquicktool-native";

import type { Row } from "../results";
import {
  collapseAll,
  collapsed,
  config,
  copyPath,
  elapsed,
  errorText,
  expandAll,
  folderTotal,
  groupMode,
  lastCommand,
  loading,
  mode,
  openElevated,
  openInPowerShell,
  openPath,
  query,
  reveal,
  rows,
  runCustomMenu,
  runSearch,
  scopeLabel,
  sections,
  selectedKey,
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

function Seg(props: { active: boolean; label: string; hint?: string; onPress: () => void }) {
  return (
    <View
      class={cls(
        "rounded-md px-2.5 py-1",
        props.active ? "bg-primary" : "hover:bg-accent",
      )}
      onPress={props.onPress}
    >
      <Text class={cls("text-[12px]", props.active ? "text-primary-foreground" : "text-muted-foreground")}>
        {props.label}
      </Text>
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

  return (
    <ContextMenu
      popupClass={POPUP}
      trigger={
        <View
          class={cls(
            "flex-row items-start gap-2 rounded-md px-2 py-1.5",
            selectedKey() === r().key ? "bg-primary/15" : "hover:bg-accent/50",
          )}
          onPress={(e) => {
            selectedKey.set(r().key);
            // 双击 = 按配置打开这个文件（默认 winc，可在设置里切回系统默认程序）。
            if (isDoubleClick(pressState, r().key, e.clickCount)) openPath(r().path);
          }}
        >
          <View class="mt-0.5 min-w-10 items-center rounded bg-muted px-1 py-0.5">
            <Text class="text-[9px] text-muted-foreground">
              {r().ext ? `.${r().ext}` : "—"}
            </Text>
          </View>
          <View class="flex-1 gap-0.5" style={{ minWidth: 0 }}>
            <View class="flex-row items-center gap-1.5">
              <Text class="text-[13px] text-foreground truncate">{r().name}</Text>
              {r().line > 0 ? (
                <Text class="text-[10px] text-primary">:{r().line}</Text>
              ) : null}
            </View>
            {r().kind === "text" ? (
              <Text class="font-mono text-[11px] text-foreground/80 truncate">{r().text}</Text>
            ) : null}
            <Text class="text-[10px] text-muted-foreground truncate">
              {r().groupName} / {r().rootName}
              {r().dir ? ` \\ ${r().dir}` : ""}
              {r().size > 0 ? ` · ${formatBytes(r().size)}` : ""}
            </Text>
          </View>
        </View>
      }
    >
      <MenuItem class={ITEM} onSelect={() => openPath(r().path)}>
        <Text class="text-sm">打开</Text>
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
    <View class="mb-1">
      <View
        class="flex-row items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/40"
        onPress={() => {
          const cur = { ...collapsed() };
          if (cur[props.sectionKey]) delete cur[props.sectionKey];
          else cur[props.sectionKey] = true;
          collapsed.set(cur);
        }}
      >
        <Text class="text-[11px] text-muted-foreground">{isCollapsed() ? "▸" : "▾"}</Text>
        <Text class="text-[12px] font-semibold text-foreground truncate">{props.title}</Text>
        {props.subtitle ? (
          <Text class="text-[10px] text-muted-foreground truncate">{props.subtitle}</Text>
        ) : null}
        <View class="flex-1" />
        <View class="rounded-full bg-muted px-1.5">
          <Text class="text-[10px] text-muted-foreground">{props.count}</Text>
        </View>
      </View>
      {isCollapsed() ? null : <View class="pl-1">{props.children}</View>}
    </View>
  );
}

/**
 * 空结果提示。`noFolders` 由父组件算好传进来：
 * 组件挂载时配置可能还没读完，自己读 `config()` 会停在「没有文件夹」这一版文案上。
 */
/**
 * 空结果提示。`folderTotal()` 必须写在 JSX 表达式里：
 * 组件体只跑一次，提前算成局部变量会一直停在挂载时的值（配置是异步读进来的）。
 */
function EmptyState() {
  return (
    <View class="flex-1 items-center justify-center gap-2 p-8">
      <Text class="text-[15px] text-foreground">
        {folderTotal() === 0 ? "先绑定几个常用文件夹" : "输入关键词开始搜索"}
      </Text>
      <Text class="max-w-[420px] text-center text-[12px] text-muted-foreground">
        {folderTotal() === 0
          ? "从资源管理器把文件夹拖到左侧的分组卡片上，或拖到底部绑定区；也可以右键分组「手动添加路径」。"
          : "文件名模式走 fd：支持子串（report）和通配符（*app*、*.ps1）；文本模式走 rg：在生效分组的固定文件夹里搜内容行。"}
      </Text>
    </View>
  );
}

export function SearchPane() {
  const q = query;
  const modeHint = () => (mode() === "files" ? "fd · 文件名 / 通配符" : "rg · 文本内容");

  return (
    <View class="bg-background" style={{ flex: 1, minWidth: 0 }}>
      {/* 搜索栏 */}
      <View class="gap-2 border-b border-border px-4 py-3">
        {/* 输入框吃掉剩余宽度；minWidth: 0 让它能被压缩，不会把「搜索」按钮挤出可视区 */}
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
            <Seg active={mode() === "files"} label="文件名" onPress={() => switchMode("files")} />
            <Seg active={mode() === "text"} label="文本" onPress={() => switchMode("text")} />
          </View>
          <Input
            testID="search-input"
            class="h-9 rounded-lg border border-input bg-background px-3 text-[13px] text-foreground"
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
            class="h-9 items-center justify-center rounded-lg bg-primary px-4"
            onPress={() => runSearch()}
          >
            <Text class="text-[13px] font-medium text-primary-foreground">
              {loading() ? "搜索中…" : "搜索"}
            </Text>
          </Button>
        </View>

        <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text class="text-[11px] text-muted-foreground">{modeHint()}</Text>
            <Text class="text-[11px] text-muted-foreground">·</Text>
            <Text class="text-[11px] text-muted-foreground">范围：{scopeLabel()}</Text>
          </View>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Text class="text-[11px] text-muted-foreground">分组方式</Text>
            <View class="flex-row items-center gap-1 rounded-lg bg-muted p-0.5">
              <Seg active={groupMode() === "root"} label="文件夹" onPress={() => switchGroupMode("root")} />
              <Seg active={groupMode() === "ext"} label="后缀" onPress={() => switchGroupMode("ext")} />
              <Seg active={groupMode() === "file"} label="文件" onPress={() => switchGroupMode("file")} />
            </View>
            <View class="rounded px-1.5 py-0.5 hover:bg-accent" onPress={() => expandAll()}>
              <Text class="text-[11px] text-muted-foreground">全展开</Text>
            </View>
            <View
              class="rounded px-1.5 py-0.5 hover:bg-accent"
              onPress={() => collapseAll(sections().map((s) => s.key))}
            >
              <Text class="text-[11px] text-muted-foreground">全收起</Text>
            </View>
          </View>
        </View>
      </View>

      {/* 工具缺失提示 */}
      {errorText() ? (
        <View class="flex-row items-start gap-2 border-b border-destructive/40 bg-destructive/10 px-4 py-2">
          <Text class="text-[12px] text-destructive">!</Text>
          <Text class="flex-1 text-[12px] text-destructive">{errorText()}</Text>
          <View class="rounded px-1.5 py-0.5 hover:bg-destructive/20" onPress={() => showSettings.set(true)}>
            <Text class="text-[11px] text-destructive">去设置</Text>
          </View>
        </View>
      ) : null}

      {/* 结果元信息 */}
      <View class="flex-row items-center gap-3 border-b border-border px-4 py-1.5">
        <Text class="text-[11px] text-foreground">
          {rows().length} 条结果
          {rows().length > 0 ? ` · ${formatElapsed(elapsed())}` : ""}
        </Text>
        {truncated() ? (
          <Text class="text-[11px] text-primary">已截断（达结果上限，可缩小范围或调高上限）</Text>
        ) : null}
        {warnings().length > 0 ? (
          <Text class="max-w-[220px] text-[11px] text-muted-foreground truncate">
            {warnings()[0]}
          </Text>
        ) : null}
        <View class="flex-1" />
        <Text class="max-w-[260px] text-[10px] text-muted-foreground truncate">
          {shortPath(lastCommand(), 60)}
        </Text>
      </View>

      {/* 结果区 */}
      {rows().length === 0 ? (
        <EmptyState />
      ) : (
        <Scroll class="flex-1 px-2 py-2">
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
      <View class="flex-row items-center gap-3 border-t border-border px-4 py-1.5">
        <Text class="text-[10px] text-muted-foreground">
          {toolReady()
            ? mode() === "files"
              ? `fd：${tools()?.fd.version || "已就绪"}`
              : `rg：${tools()?.rg.version || "已就绪"}`
            : "工具未就绪"}
        </Text>
        <View class="flex-1" />
        <Text class="text-[10px] text-muted-foreground">
          双击 → 打开文件 · 右键 → PowerShell / 管理员 / 所在目录
        </Text>
      </View>
    </View>
  );
}

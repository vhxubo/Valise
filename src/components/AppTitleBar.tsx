/** 自绘标题栏：侧栏开关 + 搜索命令区（模式 / 输入框 / 搜索按钮）+ 右侧工具状态与设置入口。
 *
 * 窗口使用 `titleBar: { style: "hidden" }` 后，系统窗口按钮仍保留在右上角；
 * `nsh/base` 的 `TitleBar` 负责拖动窗口、双击最大化，并自动在右侧让出窗口按钮的宽度。
 * 所以标题栏自身不写左右内边距，内容区的间距都放在里面的视图上。
 *
 * 标题栏不参与页面缩放（ZoomSurface 只包住下方内容区），所以这里一律用固定像素，
 * 不引用 `--z-*` token，避免放大页面时标题栏内控件被撑出 32px 高度。
 */

import { Text, View } from "nsh";
import { Button, Input, TitleBar } from "nsh/base";

import {
  clearSearch,
  loading,
  mode,
  query,
  runSearch,
  showSettings,
  sidebarOpen,
  switchMode,
  toggleSidebar,
  tools,
  vcsLoading,
  vcsScopeReady,
} from "../store";
import { cls } from "../ui";

/** 标题栏高度（点），与 App.tsx 里 Window 的 titleBar.height 保持一致。 */
export const TITLEBAR_HEIGHT = 32;

/** 侧栏开关图标：带左侧分栏的小窗口；展开时左栏填主色，收起时只留淡色占位。 */
function SidebarIcon(props: { open: boolean }) {
  return (
    <View
      class={cls(
        "h-3.5 w-4 flex-row items-center gap-[2px] rounded-[3px] border p-[2px]",
        props.open ? "border-primary/70" : "border-muted-foreground/70",
      )}
    >
      <View
        class={cls(
          "h-2 w-[4px] rounded-[1px]",
          props.open ? "bg-primary" : "bg-muted-foreground/25",
        )}
      />
      <View class="h-2 flex-1 rounded-[1px] bg-muted-foreground/15" />
    </View>
  );
}

/** 标题栏里的模式分段：固定 11px 字号、22px 高，选中态用卡片色浮在轨道上。 */
function TitleSeg(props: { active: boolean; label: string; onPress: () => void; testID: string }) {
  return (
    <View
      testID={props.testID}
      class={cls(
        "h-[22px] flex-row items-center rounded-[4px] px-2",
        props.active ? "bg-card shadow-sm" : "hover:bg-accent/70",
      )}
      onPress={props.onPress}
    >
      <Text
        class={cls(
          "text-[11px] leading-none",
          props.active ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** 标题栏右侧的工具状态：小圆点 + 工具名，悬浮显示版本或缺失提示。 */
function ToolDot(props: { name: string; ok: () => boolean; tip: () => string }) {
  return (
    <View
      testID={`title-tool-${props.name}`}
      tooltip={props.tip()}
      class="h-[22px] flex-row items-center gap-1 rounded-[4px] px-1.5"
    >
      <View class={cls("size-[6px] rounded-full", props.ok() ? "bg-success" : "bg-destructive")} />
      <Text
        class={cls(
          "text-[10px] font-medium leading-none",
          props.ok() ? "text-success" : "text-destructive",
        )}
      >
        {props.name}
      </Text>
    </View>
  );
}

/** 输入框占位文案随模式变化。 */
function searchPlaceholder(): string {
  return mode() === "files"
    ? "文件名关键词，或 *.ps1 / *app*"
    : mode() === "text"
      ? "要搜索的文本内容（按字面量）"
      : "筛选路径关键词（输入即筛选，留空看全部）";
}

export function AppTitleBar() {
  const vcsBlocked = () => mode() === "vcs" && !vcsScopeReady();
  const searchLabel = () =>
    mode() === "vcs"
      ? vcsLoading()
        ? "读取中…"
        : "刷新"
      : loading()
        ? "搜索中…"
        : "搜索";

  return (
    <TitleBar testID="app-titlebar" class="h-8 flex-row items-center gap-1.5 border-b border-border bg-sidebar">
      <View
        testID="sidebar-toggle"
        role="button"
        accessibilityLabel={sidebarOpen() ? "收起侧边栏" : "展开侧边栏"}
        tooltip={sidebarOpen() ? "收起侧边栏" : "展开侧边栏"}
        class="ml-1.5 size-7 shrink-0 items-center justify-center rounded-md hover:bg-accent active:bg-accent/70"
        onPress={() => toggleSidebar()}
      >
        <SidebarIcon open={sidebarOpen()} />
      </View>

      <View class="h-4 w-px shrink-0 bg-border" />

      {/* 一级模式：变更 / 文件名 / 文本，集中在标题栏，省掉主区域顶部的模式行 */}
      <View class="h-[26px] shrink-0 flex-row items-center gap-0.5 rounded-md bg-muted p-0.5">
        <TitleSeg
          testID="mode-vcs"
          active={mode() === "vcs"}
          label="变更"
          onPress={() => switchMode("vcs")}
        />
        <TitleSeg
          testID="mode-files"
          active={mode() === "files"}
          label="文件名"
          onPress={() => switchMode("files")}
        />
        <TitleSeg
          testID="mode-text"
          active={mode() === "text"}
          label="文本"
          onPress={() => switchMode("text")}
        />
      </View>

      {/* 搜索命令区：输入框吃掉剩余宽度，右侧紧跟清空与搜索 / 刷新按钮 */}
      <View class="flex-1 flex-row items-center gap-1" style={{ minWidth: 0 }}>
        <Input
          testID="search-input"
          class="h-[26px] rounded-[5px] border border-input bg-background px-2 text-[12px] text-foreground"
          style={{ flex: 1, minWidth: 0 }}
          value={query()}
          placeholder={searchPlaceholder()}
          onSubmit={() => runSearch()}
          onChange={(e) => query.set(e.value)}
        />
        {query() ? (
          <View
            testID="search-clear"
            tooltip="清空搜索"
            class="size-[22px] shrink-0 items-center justify-center rounded-[4px] hover:bg-accent active:bg-accent/70"
            onPress={() => clearSearch()}
          >
            <Text class="text-[13px] leading-none text-muted-foreground">×</Text>
          </View>
        ) : null}
        <Button
          testID="search-button"
          tooltip={vcsBlocked() ? "先在左侧选择文件夹，或点「查看全部变更」" : undefined}
          class={cls(
            "h-[26px] shrink-0 items-center justify-center rounded-[5px] px-3",
            vcsBlocked() ? "bg-muted opacity-60" : "bg-primary hover:bg-primary/90 active:bg-primary/80",
          )}
          onPress={() => {
            if (vcsBlocked()) return;
            runSearch();
          }}
        >
          <Text
            class={cls(
              "text-[12px] font-medium leading-none",
              vcsBlocked() ? "text-muted-foreground" : "text-primary-foreground",
            )}
          >
            {searchLabel()}
          </Text>
        </Button>
      </View>

      {/* 右侧功能区：工具就绪状态 + 设置入口，紧贴系统窗口按钮左侧 */}
      <View class="mr-1.5 shrink-0 flex-row items-center gap-1">
        <ToolDot
          name="fd"
          ok={() => !!tools()?.fd.available}
          tip={() => (tools()?.fd.available ? `fd ${tools()?.fd.version || ""}` : "未检测到 fd")}
        />
        <ToolDot
          name="rg"
          ok={() => !!tools()?.rg.available}
          tip={() => (tools()?.rg.available ? `rg ${tools()?.rg.version || ""}` : "未检测到 rg")}
        />
        <View class="h-4 w-px bg-border" />
        <View
          testID="titlebar-settings"
          role="button"
          accessibilityLabel="设置"
          tooltip="设置"
          class="h-[24px] flex-row items-center rounded-[4px] px-2 hover:bg-accent active:bg-accent/70"
          onPress={() => showSettings.set(true)}
        >
          <Text class="text-[12px] font-medium leading-none text-foreground">设置</Text>
        </View>
      </View>
    </TitleBar>
  );
}

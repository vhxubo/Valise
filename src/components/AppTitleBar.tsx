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
import { Input, TitleBar } from "nsh/base";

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
import { GLYPH, IconButton } from "./IconButton";
import { tip } from "../tip";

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

/** 标题栏里的模式分段：图标 + tooltip，固定 22px 高，不参与内容区缩放。 */
function TitleSeg(props: {
  active: boolean;
  glyph: string;
  label: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <IconButton
      testID={props.testID}
      glyph={props.glyph}
      label={props.label}
      size={11}
      fixed
      tone={props.active ? "default" : "muted"}
      class={cls(
        "h-[22px] min-w-[24px] rounded-[4px] px-1.5",
        props.active ? "bg-card shadow-sm" : "hover:bg-accent/70",
      )}
      glyphClass={props.active ? "font-medium" : undefined}
      onPress={props.onPress}
    />
  );
}

/** 标题栏右侧的工具状态：只留状态点，名称与版本走 tooltip。 */
function ToolDot(props: { name: string; ok: () => boolean; tip: () => string }) {
  return (
    <View
      testID={`title-tool-${props.name}`}
      accessibilityLabel={props.name}
      tooltip={tip(props.tip())}
      class="h-[22px] w-[14px] items-center justify-center rounded-[4px]"
    >
      <View class={cls("size-[6px] rounded-full", props.ok() ? "bg-success" : "bg-destructive")} />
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
      {/* 左侧区：与右侧等分弹性空间，侧栏开关与模式切换靠左 */}
      <View class="flex-1 flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
        <View
          testID="sidebar-toggle"
          role="button"
          accessibilityLabel={sidebarOpen() ? "收起侧边栏" : "展开侧边栏"}
          tooltip={tip(sidebarOpen() ? "收起侧边栏" : "展开侧边栏")}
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
            glyph={GLYPH.vcs}
            label="变更"
            onPress={() => switchMode("vcs")}
          />
          <TitleSeg
            testID="mode-files"
            active={mode() === "files"}
            glyph={GLYPH.files}
            label="文件名"
            onPress={() => switchMode("files")}
          />
          <TitleSeg
            testID="mode-text"
            active={mode() === "text"}
            glyph={GLYPH.text}
            label="文本"
            onPress={() => switchMode("text")}
          />
        </View>
      </View>

      {/* 中部搜索胶囊：定宽 380px 居中，两侧剩余空白都是可拖动标题栏。
          输入框与清空、搜索按钮收进同一个圆角外框，视觉整齐且不抢宽度。 */}
      <View
        testID="search-bar"
        class="h-[26px] flex-row items-center gap-1 rounded-full border border-border bg-background pl-3 pr-[3px]"
        style={{ flexBasis: 380, flexGrow: 1, flexShrink: 1, maxWidth: 380, minWidth: 0 }}
      >
        <Input
          testID="search-input"
          class="h-[24px] flex-1 border-0 bg-transparent px-0 text-[12px] text-foreground"
          style={{ flex: 1, minWidth: 0 }}
          value={query()}
          placeholder={searchPlaceholder()}
          onSubmit={() => runSearch()}
          onChange={(e) => query.set(e.value)}
        />
        {query() ? (
          <View
            testID="search-clear"
            tooltip={tip("清空搜索")}
            class="size-[20px] shrink-0 items-center justify-center rounded-full hover:bg-accent active:bg-accent/70"
            onPress={() => clearSearch()}
          >
            <Text class="text-[13px] leading-none text-muted-foreground">×</Text>
          </View>
        ) : null}
        <View
          testID="search-button"
          role="button"
          accessibilityLabel={searchLabel()}
          tooltip={tip(vcsBlocked() ? "先在左侧选择文件夹，或点「查看全部变更」" : searchLabel())}
          class={cls(
            "h-[20px] w-[22px] shrink-0 items-center justify-center rounded-full p-0",
            vcsBlocked() ? "bg-muted" : "bg-primary hover:bg-primary/90 active:bg-primary/80",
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
            {mode() === "vcs" ? GLYPH.refresh : GLYPH.search}
          </Text>
        </View>
      </View>

      {/* 右侧功能区：与左侧等分弹性空间，工具状态 + 设置靠右，紧贴系统窗口按钮左侧 */}
      <View
        class="mr-1.5 flex-1 flex-row items-center justify-end gap-1"
        style={{ minWidth: 0 }}
      >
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
        <IconButton
          testID="titlebar-settings"
          glyph={GLYPH.settings}
          label="设置"
          size={14}
          fixed
          class="size-[24px] hover:bg-accent active:bg-accent/70"
          onPress={() => showSettings.set(true)}
        />
      </View>
    </TitleBar>
  );
}

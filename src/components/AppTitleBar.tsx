/** 自绘标题栏：只保留侧边栏展开 / 收起开关。
 *
 * 窗口使用 `titleBar: { style: "hidden" }` 后，系统窗口按钮仍保留在右上角；
 * `nsh/base` 的 `TitleBar` 负责拖动窗口、双击最大化，并自动在右侧让出窗口按钮的宽度。
 * 所以标题栏自身不写左右内边距，内容区的间距都放在里面的视图上。
 */

import { Text, View } from "nsh";
import { TitleBar } from "nsh/base";

import {
  resetZoom,
  sidebarOpen,
  stepZoom,
  toggleSidebar,
  zoomLabel,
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

export function AppTitleBar() {
  return (
    <TitleBar testID="app-titlebar" class="h-8 flex-row items-center border-b border-border bg-sidebar">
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

      {/* 缩放控件：标题栏不参与页面缩放，始终与右上角系统窗口按钮对齐。 */}
      <View class="ml-2 flex-row items-center gap-px rounded-md border border-border bg-background/70 p-px">
        <View
          testID="zoom-out"
          role="button"
          accessibilityLabel="缩小"
          tooltip="缩小 (Ctrl+-)"
          class="size-5 items-center justify-center rounded hover:bg-accent active:bg-accent/70"
          onPress={() => stepZoom(-1)}
        >
          <Text class="text-[13px] leading-none text-muted-foreground">−</Text>
        </View>
        <View
          testID="zoom-reset"
          role="button"
          accessibilityLabel="恢复缩放"
          tooltip="恢复 100% (Ctrl+0)"
          class="min-w-9 items-center justify-center rounded px-1 hover:bg-accent active:bg-accent/70"
          onPress={() => resetZoom()}
        >
          <Text class="text-[10px] font-medium text-foreground">{zoomLabel()}</Text>
        </View>
        <View
          testID="zoom-in"
          role="button"
          accessibilityLabel="放大"
          tooltip="放大 (Ctrl+=)"
          class="size-5 items-center justify-center rounded hover:bg-accent active:bg-accent/70"
          onPress={() => stepZoom(1)}
        >
          <Text class="text-[13px] leading-none text-muted-foreground">+</Text>
        </View>
      </View>

      <View class="flex-1" style={{ minWidth: 0 }} />
    </TitleBar>
  );
}

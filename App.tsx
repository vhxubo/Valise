/** 应用外壳：一个 Win32 窗口，顶部自绘标题栏，下方左侧分组栏（可收起 / 可拖宽）+ 右侧搜索/结果区，外加各种弹层。 */

import { View, mount } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Window } from "nsh/desktop";

import { AppTitleBar, TITLEBAR_HEIGHT } from "./src/components/AppTitleBar";
import { Dialogs } from "./src/components/Dialogs";
import { SearchPane } from "./src/components/Results";
import { SettingsPanel } from "./src/components/Settings";
import { Sidebar } from "./src/components/Sidebar";
import { ZoomSurface } from "./src/components/ZoomSurface";
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  boot,
  setSidebarWidth,
  showSettings,
  sidebarOpen,
  sidebarWidth,
  zoom,
} from "./src/store";

// 启动时读配置、探测 fd/rg；失败信息会显示在主区域顶部。
boot();

function App() {
  return (
    <Window
      id="main"
      title="Valise — 本地项目搜索与变更浏览"
      defaultSize={{ width: 1200, height: 780 }}
      minSize={{ width: 940, height: 560 }}
      defaultPosition="center"
      titleBar={{ style: "hidden", height: TITLEBAR_HEIGHT }}
    >
      <View class="bg-background" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        {/* 自绘标题栏：侧栏开关 + 应用标识；右侧自动给系统窗口按钮让位 */}
        <AppTitleBar />

        {/* 侧栏与主区域：拖动中间分隔条调整侧栏宽度；收起时侧栏面板不占空间。
            整块放进缩放外壳，Ctrl+= / Ctrl+- / Ctrl+滚轮 只缩放这里，标题栏保持原尺寸。 */}
        <ZoomSurface>
          <ResizablePanelGroup
            axis="horizontal"
            class="flex-1"
            style={{ minHeight: 0, minWidth: 0 }}
            handleClass="w-(--z-2) bg-transparent group-hover:bg-primary/40 group-active:bg-primary/70"
            handleThumbClass="h-(--z-32) w-(--z-3) rounded-full bg-muted-foreground opacity-0 transition group-hover:opacity-40 group-active:opacity-90"
            handleAccessibilityLabel="调整侧边栏宽度"
          >
            <ResizablePanel
              size={sidebarWidth() * zoom()}
              minSize={SIDEBAR_MIN_WIDTH * zoom()}
              maxSize={SIDEBAR_MAX_WIDTH * zoom()}
              fixed
              visible={sidebarOpen()}
              onResize={({ size }) => setSidebarWidth(size / zoom())}
              class="min-h-0"
            >
              <Sidebar />
            </ResizablePanel>
            <ResizablePanel class="min-h-0">
              <SearchPane />
            </ResizablePanel>
          </ResizablePanelGroup>
        </ZoomSurface>

        <Dialogs />
        {showSettings() ? <SettingsPanel /> : null}
      </View>
    </Window>
  );
}

mount(() => <App />);

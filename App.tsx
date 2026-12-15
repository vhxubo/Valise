/** 应用外壳：一个 Win32 窗口，顶部自绘标题栏，下方左侧分组栏（可收起 / 可拖宽）+ 右侧搜索/结果区，外加各种弹层。 */

import { View, mount } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Window } from "nsh/desktop";

import { AppTitleBar, TITLEBAR_HEIGHT } from "./src/components/AppTitleBar";
import { Dialogs } from "./src/components/Dialogs";
import { SearchPane } from "./src/components/Results";
import { SettingsPanel } from "./src/components/Settings";
import { Sidebar } from "./src/components/Sidebar";
import {
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
  boot,
  setSidebarWidth,
  showSettings,
  sidebarOpen,
  sidebarWidth,
} from "./src/store";

// 启动时读配置、探测 fd/rg；失败信息会显示在主区域顶部。
boot();

function App() {
  return (
    <Window
      id="main"
      title="FolderQuickTool — 本地文件夹搜索与快捷启动"
      defaultSize={{ width: 1200, height: 780 }}
      minSize={{ width: 940, height: 560 }}
      defaultPosition="center"
      titleBar={{ style: "hidden", height: TITLEBAR_HEIGHT }}
    >
      <View class="bg-background" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        {/* 自绘标题栏：侧栏开关 + 应用标识；右侧自动给系统窗口按钮让位 */}
        <AppTitleBar />

        {/* 侧栏与主区域：拖动中间分隔条调整侧栏宽度；收起时侧栏面板不占空间 */}
        <ResizablePanelGroup
          axis="horizontal"
          class="flex-1"
          style={{ minHeight: 0, minWidth: 0 }}
          handleClass="w-[2px] bg-transparent group-hover:bg-primary/40 group-active:bg-primary/70"
          handleThumbClass="h-8 w-[3px] rounded-full bg-muted-foreground opacity-0 transition group-hover:opacity-40 group-active:opacity-90"
          handleAccessibilityLabel="调整侧边栏宽度"
        >
          <ResizablePanel
            size={sidebarWidth()}
            minSize={SIDEBAR_MIN_WIDTH}
            maxSize={SIDEBAR_MAX_WIDTH}
            fixed
            visible={sidebarOpen()}
            onResize={({ size }) => setSidebarWidth(size)}
            class="min-h-0"
          >
            <Sidebar />
          </ResizablePanel>
          <ResizablePanel class="min-h-0">
            <SearchPane />
          </ResizablePanel>
        </ResizablePanelGroup>

        <Dialogs />
        {showSettings() ? <SettingsPanel /> : null}
      </View>
    </Window>
  );
}

mount(() => <App />);

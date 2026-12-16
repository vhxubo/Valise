/** 应用外壳：一个 Win32 窗口，顶部自绘标题栏，下方左侧分组栏（可收起 / 可拖宽）+ 右侧搜索/结果区，外加各种弹层。 */

import { View, mount } from "nsh";
import { ResizablePanel, ResizablePanelGroup } from "nsh/base";
import { Window, type WindowOptions } from "nsh/desktop";
import { promptForUpdate, shellInfo } from "nsh/updater";

import { AppTitleBar, TITLEBAR_HEIGHT } from "./src/components/AppTitleBar";
import { Dialogs } from "./src/components/Dialogs";
import { PowerShellBar } from "./src/components/PowerShellBar";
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
import {
  PS_MAX_HEIGHT,
  PS_MIN_HEIGHT,
  psHeight,
  psPanelOpen,
  setPsHeight,
} from "./src/terminal";
import { hideMainWindow, registerMainWindowOpener, setupTray } from "./src/tray";

// 启动时读配置、探测 fd/rg；失败信息会显示在主区域顶部。
boot();

// 后台静默检查更新：已是最新 / 检查失败 / 用户跳过时不弹窗；
// 用户选择自动更新后，更新会在后台下载并在退出时安装。
// 开发 / 测试运行没有已安装外壳版本，跳过以免多余请求。
if (shellInfo().version) void promptForUpdate({ quiet: true });

/** 主窗口选项：初始声明与托盘唤回重建共用同一套。 */
const MAIN_WINDOW: WindowOptions = {
  id: "main",
  title: "Valise — 本地项目搜索与变更浏览",
  defaultSize: { width: 1200, height: 780 },
  minSize: { width: 940, height: 560 },
  defaultPosition: "center",
  titleBar: { style: "hidden", height: TITLEBAR_HEIGHT },
  // 关闭键改成隐藏到托盘，真正退出走托盘菜单。
  closeOnPress: false,
};

/** 主窗口内容：也作为托盘唤回时重新打开窗口的组件。 */
function MainWindowContent() {
  return (
    <View class="bg-background" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
      {/* 自绘标题栏：侧栏开关 + 应用标识；右侧自动给系统窗口按钮让位 */}
      <AppTitleBar />

      {/* 侧栏与主区域：拖动中间分隔条调整侧栏宽度；收起时侧栏面板不占空间。
          整块放进缩放外壳，Ctrl+= / Ctrl+- / Ctrl+滚轮 只缩放这里，标题栏保持原尺寸。 */}
      <ZoomSurface>
        <ResizablePanelGroup
          axis="vertical"
          class="flex-1"
          style={{ minHeight: 0, minWidth: 0 }}
          handleClass="h-(--z-2) bg-transparent group-hover:bg-primary/40 group-active:bg-primary/70"
          handleThumbClass="h-(--z-3) w-(--z-32) rounded-full bg-muted-foreground opacity-0 transition group-hover:opacity-40 group-active:opacity-90"
          handleAccessibilityLabel="调整 PowerShell 面板高度"
        >
          {/* 上半区：左侧分组栏 + 右侧搜索 / 预览区 */}
          <ResizablePanel class="min-h-0">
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
          </ResizablePanel>

          {/* 下半区：与文件夹绑定的底部终端（可拖高 / 收起） */}
          <ResizablePanel
            size={psHeight() * zoom()}
            minSize={PS_MIN_HEIGHT * zoom()}
            maxSize={PS_MAX_HEIGHT * zoom()}
            visible={psPanelOpen()}
            onResize={({ size }) => setPsHeight(size / zoom())}
            class="min-h-0"
          >
            <PowerShellBar />
          </ResizablePanel>
        </ResizablePanelGroup>
      </ZoomSurface>

      <Dialogs />
      {showSettings() ? <SettingsPanel /> : null}
    </View>
  );
}

function App() {
  return (
    <Window {...MAIN_WINDOW} onClosePress={() => hideMainWindow()}>
      <MainWindowContent />
    </Window>
  );
}

// 窗口被彻底关闭时，托盘仍能把它开回来。
registerMainWindowOpener(() => {
  const win = Window.open(MainWindowContent, MAIN_WINDOW);
  win.on("closePress", () => hideMainWindow());
});
setupTray();

mount(() => <App />);

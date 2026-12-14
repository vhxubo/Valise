/** 应用外壳：一个 Win32 窗口，左侧分组栏 + 右侧搜索/结果区，外加各种弹层。 */

import { View, mount } from "nsh";
import { Window } from "nsh/desktop";

import { Dialogs } from "./src/components/Dialogs";
import { SearchPane } from "./src/components/Results";
import { SettingsPanel } from "./src/components/Settings";
import { Sidebar } from "./src/components/Sidebar";
import { boot, showSettings } from "./src/store";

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
    >
      <View class="bg-background" style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
        <View style={{ flex: 1, flexDirection: "row", minWidth: 0, minHeight: 0 }}>
          <Sidebar />
          <SearchPane />
        </View>
        <Dialogs />
        {showSettings() ? <SettingsPanel /> : null}
      </View>
    </Window>
  );
}

mount(() => <App />);

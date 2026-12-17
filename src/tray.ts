/** 系统托盘与后台运行。
 *
 * 关闭主窗口只把它隐藏，进程继续跑；托盘图标可唤回窗口或彻底退出。
 * 托盘图标由 nsh 的 `nsh/desktop` 提供，使用单色 SVG 模板图标（随系统主题变色）。
 */

import { Application, Tray, Window } from "nsh/desktop";

import trayIcon from "../assets/valise-icons/valise-mono.svg";

import { refreshCurrentList } from "./store";

/** App 注入的「重新创建主窗口」回调：窗口被彻底关闭时用它唤回。 */
let reopenMain: (() => void) | null = null;

export function registerMainWindowOpener(opener: () => void) {
  reopenMain = opener;
}

/** 显示（必要时恢复、聚焦）主窗口；已被关闭则重新打开。 */
export function showMainWindow() {
  const win = Window.get("main");
  if (win) {
    if (win.state()?.minimized) win.restore();
    win.show();
    win.focus();
    // 后台期间文件可能被外部程序改动：唤回时刷新当前文件列表。
    void refreshCurrentList();
    return;
  }
  reopenMain?.();
}

/** 隐藏主窗口到托盘，终端会话与搜索状态都留在内存里。 */
export function hideMainWindow() {
  Window.get("main")?.hide();
}

/** 启动时调用一次：留在后台运行，并注册托盘图标与菜单。 */
export function setupTray() {
  // 关掉最后一个窗口不退出进程：托盘图标仍在，可再次打开窗口。
  Application.setQuitMode("explicit");
  // 单实例启动 / 系统「重新打开」时唤回窗口。
  Application.on("reopen", () => showMainWindow());

  Tray.set({
    // 单色 SVG 作为 template icon，颜色随 Windows 任务栏文字色切换。
    icon: trayIcon,
    tooltip: "Valise — 本地项目搜索",
    onClick: () => showMainWindow(),
    menu: [
      { label: "显示主窗口", onSelect: () => showMainWindow() },
      { label: "隐藏到托盘", onSelect: () => hideMainWindow() },
      { type: "separator" },
      { label: "退出 Valise", onSelect: () => Application.quit() },
    ],
  });
}

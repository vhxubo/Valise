/** 底部终端：每个标签绑定一个文件夹，背后是真实的 ConPTY shell 会话。 */

import { Storage, computed, signal } from "nsh";
import { Valise } from "valise-native";
import type { AgentLaunch, TerminalLine } from "valise-native";

import { errText, fileNameOf, parentPath } from "./ui";
import { refreshCurrentList, scheduleListRefresh } from "./store";

export interface PsTab {
  /** 界面内唯一 id（同时用作 testID 后缀）。 */
  id: string;
  /** 绑定的文件夹绝对路径（同一文件夹只保留一个标签）。 */
  folderPath: string;
  /** 文件夹展示名（标签标题）。 */
  folderName: string;
  title: string;
  /** Rust 侧会话 id，尚未连接时为空串。 */
  sessionId: string;
  /** 实际启动的 shell 展示名（PowerShell 7 / Windows PowerShell / cmd）。 */
  shell: string;
  /** 会话是否已就绪。 */
  ready: boolean;
  /** 终端进程是否仍在运行。 */
  alive: boolean;
  /** 屏幕网格尺寸（列 / 行）。 */
  cols: number;
  rows: number;
  /** 最近一次拿到的整屏内容。 */
  lines: TerminalLine[];
  cursorX: number;
  cursorY: number;
  /** 光标所在行的显示字符下标（宽字符算一个），用于把光标内联画进文本流。 */
  cursorChar: number;
  cursorVisible: boolean;
  /** 已应用到界面的屏幕版本号。 */
  version: number;
  /** 启动 / 通信失败时的提示。 */
  error: string;
  /** 是否是「发送到 Agent」直接启动的命令行 Agent 会话（不参与文件夹终端复用）。 */
  agent?: boolean;
}

export const PS_MIN_HEIGHT = 160;
export const PS_MAX_HEIGHT = 620;
export const PS_DEFAULT_HEIGHT = 300;
const PS_PREFS_KEY = "valise.pspanel.v1";

export const psPanelOpen = signal(false);
/** 底部终端面板高度（点），由上方分隔条拖动调整。 */
export const psHeight = signal(PS_DEFAULT_HEIGHT);
export const psTabs = signal<PsTab[]>([]);
export const psActiveId = signal("");
export const psActiveTab = computed<PsTab | null>(() => {
  const tabs = psTabs();
  return tabs.find((t) => t.id === psActiveId()) ?? tabs[0] ?? null;
});
/** 当前标签是否就绪（仅在就绪态变化时更新，避免按键时反复抢焦点）。 */
export const psActiveReady = computed(() => {
  const t = psActiveTab();
  return !!t && t.ready && t.alive;
});

let psPrefsLoaded = false;
let psIdSeq = 0;
let psPolling = false;

function clampHeight(height: number): number {
  if (!Number.isFinite(height)) return PS_DEFAULT_HEIGHT;
  return Math.round(Math.min(PS_MAX_HEIGHT, Math.max(PS_MIN_HEIGHT, height)));
}

function savePsPrefs() {
  if (!psPrefsLoaded) return;
  const payload = JSON.stringify({ height: psHeight() });
  void Storage.setItem(PS_PREFS_KEY, payload).catch(() => {});
}

async function loadPsPrefs() {
  try {
    const raw = await Storage.getItem(PS_PREFS_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as { height?: unknown };
      if (typeof saved.height === "number") psHeight.set(clampHeight(saved.height));
    }
  } catch {
    // 存储不可用或内容损坏时退回默认值。
  } finally {
    psPrefsLoaded = true;
  }
}

void loadPsPrefs();

export function setPsHeight(height: number) {
  const next = clampHeight(height);
  if (next === psHeight()) return;
  psHeight.set(next);
  savePsPrefs();
}

function updatePsTab(id: string, fn: (tab: PsTab) => PsTab) {
  const tabs = psTabs();
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const next = tabs.slice();
  next[idx] = fn(tabs[idx]);
  psTabs.set(next);
}

async function connectPsTab(id: string, folderPath: string) {
  const start = psTabs().find((t) => t.id === id);
  if (!start) return;
  const wantCols = start.cols > 0 ? start.cols : 120;
  const wantRows = start.rows > 0 ? start.rows : 30;
  try {
    const opened = await Valise.terminalOpen(folderPath, wantCols, wantRows);
    const latest = psTabs().find((t) => t.id === id);
    if (!latest) {
      void Valise.terminalClose(opened.id).catch(() => {});
      return;
    }
    const cols = latest.cols > 0 ? latest.cols : opened.cols;
    const rows = latest.rows > 0 ? latest.rows : opened.rows;
    updatePsTab(id, (t) => ({
      ...t,
      sessionId: opened.id,
      shell: opened.shellName,
      ready: true,
      alive: true,
      cols,
      rows,
      error: "",
    }));
    if (cols !== opened.cols || rows !== opened.rows) {
      void Valise.terminalResize(opened.id, cols, rows).catch(() => {});
    }
  } catch (e) {
    updatePsTab(id, (t) => ({
      ...t,
      ready: false,
      alive: false,
      error: errText(e),
    }));
  }
}

/**
 * 为某个文件夹打开底部终端：同一文件夹已有标签时直接复用并切到前台。
 * 返回标签 id；文件夹路径为空时返回 null。
 */
export function openFolderTerminal(folderPath: string, folderName?: string): string | null {
  const path = folderPath.trim();
  if (!path) return null;
  const key = path.toLowerCase();
  const existing = psTabs().find((t) => !t.agent && t.folderPath.toLowerCase() === key);
  if (existing) {
    psActiveId.set(existing.id);
    psPanelOpen.set(true);
    return existing.id;
  }
  const id = `ps-${++psIdSeq}`;
  const name = (folderName || fileNameOf(path) || path).trim();
  const tab: PsTab = {
    id,
    folderPath: path,
    folderName: name,
    title: name,
    sessionId: "",
    shell: "",
    ready: false,
    alive: true,
    cols: 0,
    rows: 0,
    lines: [],
    cursorX: 0,
    cursorY: 0,
    cursorChar: 0,
    cursorVisible: true,
    version: 0,
    error: "",
  };
  psTabs.set([...psTabs(), tab]);
  psActiveId.set(id);
  psPanelOpen.set(true);
  void connectPsTab(id, path);
  return id;
}

/**
 * 把后端已创建的命令行 Agent 会话（ConPTY 里直接运行 Agent 程序）挂成一个底部终端标签，
 * 并切到前台展开面板。会话已就绪，无需再次调用 terminalOpen。
 */
export function openAgentTerminal(launch: AgentLaunch): string {
  const id = `ps-${++psIdSeq}`;
  const cwd = launch.cwd || "";
  const folderName = fileNameOf(cwd) || cwd;
  const title = launch.title || folderName || "Agent";
  const tab: PsTab = {
    id,
    folderPath: cwd,
    folderName,
    title,
    sessionId: launch.terminalId,
    shell: launch.shellName || title,
    ready: true,
    alive: true,
    cols: launch.cols > 0 ? launch.cols : 120,
    rows: launch.rows > 0 ? launch.rows : 30,
    lines: [],
    cursorX: 0,
    cursorY: 0,
    cursorChar: 0,
    cursorVisible: true,
    version: 0,
    error: "",
    agent: true,
  };
  psTabs.set([...psTabs(), tab]);
  psActiveId.set(id);
  psPanelOpen.set(true);
  return id;
}

/**
 * 在底部终端打开路径所在文件夹：目录直接绑定，文件绑定其父目录。
 * 用于右键菜单，让文件行也能一键开终端。
 */
export function openPathTerminal(path: string, isDir: boolean, name?: string): string | null {
  const dir = isDir ? path : parentPath(path) ?? path;
  return openFolderTerminal(dir, name || fileNameOf(dir));
}

/** 展开 / 收起底部终端面板（没有标签时不会展开）。 */
export function togglePsPanel(force?: boolean) {
  const next = force ?? !psPanelOpen();
  if (next && psTabs().length === 0) return;
  if (next === psPanelOpen()) return;
  psPanelOpen.set(next);
  // 收起终端时把期间在命令行里改动过的文件同步回列表。
  if (!next) void refreshCurrentList();
}

export function switchPsTab(id: string) {
  if (!psTabs().some((t) => t.id === id)) return;
  if (psActiveId() === id) return;
  psActiveId.set(id);
}

/** 关闭一个标签：结束对应的终端进程；关掉最后一个时收起面板。 */
export function closePsTab(id: string) {
  const tabs = psTabs();
  const idx = tabs.findIndex((t) => t.id === id);
  if (idx < 0) return;
  const closing = tabs[idx];
  const rest = tabs.filter((t) => t.id !== id);
  psTabs.set(rest);
  if (psActiveId() === id) {
    const next = rest[Math.min(idx, rest.length - 1)] ?? null;
    psActiveId.set(next ? next.id : "");
  }
  if (closing.sessionId) {
    void Valise.terminalClose(closing.sessionId)
      .catch(() => {})
      .finally(() => void refreshCurrentList());
  } else {
    void refreshCurrentList();
  }
  if (rest.length === 0) {
    psPanelOpen.set(false);
  }
}

/** 重启当前标签的 shell（保留文件夹绑定，清屏后按当前配置重新连接）。 */
export function restartPsTab(id: string) {
  const tab = psTabs().find((t) => t.id === id);
  if (!tab) return;
  const oldSession = tab.sessionId;
  updatePsTab(id, (t) => ({
    ...t,
    sessionId: "",
    ready: false,
    alive: true,
    lines: [],
    cursorX: 0,
    cursorY: 0,
    cursorChar: 0,
    version: 0,
    error: "",
  }));
  if (oldSession) {
    void Valise.terminalClose(oldSession)
      .catch(() => {})
      .finally(() => void refreshCurrentList());
  } else {
    void refreshCurrentList();
  }
  void connectPsTab(id, tab.folderPath);
}

/** 向终端写入键盘输入（原样字节 / 控制序列）。 */
export function writePsInput(id: string, data: string) {
  if (!data) return;
  const tab = psTabs().find((t) => t.id === id);
  if (!tab || !tab.sessionId || !tab.alive) return;
  const sessionId = tab.sessionId;
  void Valise.terminalWrite(sessionId, data).catch((e) => {
    updatePsTab(id, (t) =>
      t.sessionId === sessionId ? { ...t, error: errText(e) } : t,
    );
  });
  // 回车 / 粘贴执行命令后，命令可能新增 / 删除 / 改名文件：延迟刷新列表。
  if (data.includes("\r") || data.includes("\n")) scheduleListRefresh(450);
}

/** 根据可用像素区域调整终端列数 / 行数（会同步给 ConPTY，让 PowerShell 自己换行重绘）。 */
export function resizePsTerminal(id: string, cols: number, rows: number) {
  const nextCols = Math.max(20, Math.min(400, Math.floor(cols)));
  const nextRows = Math.max(5, Math.min(200, Math.floor(rows)));
  const tab = psTabs().find((t) => t.id === id);
  if (!tab) return;
  if (tab.cols === nextCols && tab.rows === nextRows) return;
  updatePsTab(id, (t) => ({ ...t, cols: nextCols, rows: nextRows }));
  if (tab.sessionId && tab.ready) {
    const sessionId = tab.sessionId;
    void Valise.terminalResize(sessionId, nextCols, nextRows).catch(() => {});
  }
}

function applySnapshot(
  id: string,
  sessionId: string,
  snap: {
    version: number;
    cols: number;
    rows: number;
    cursorX: number;
    cursorY: number;
    cursorChar: number;
    cursorVisible: boolean;
    lines: TerminalLine[];
    alive: boolean;
  },
) {
  const cur = psTabs().find((t) => t.id === id);
  if (!cur || cur.sessionId !== sessionId) return;
  if (snap.version === cur.version && snap.alive === cur.alive) return;
  const versionChanged = snap.version !== cur.version;
  updatePsTab(id, (t) =>
    t.sessionId === sessionId
      ? {
          ...t,
          version: snap.version,
          cols: snap.cols,
          rows: snap.rows,
          cursorX: snap.cursorX,
          cursorY: snap.cursorY,
          cursorChar: snap.cursorChar,
          cursorVisible: snap.cursorVisible,
          lines: versionChanged ? snap.lines : t.lines,
          alive: snap.alive,
        }
      : t,
  );
}

/** 轮询所有存活会话的最新屏幕快照（由终端组件按帧间隔驱动）。 */
export async function pollPsTabs() {
  if (psPolling) return;
  psPolling = true;
  try {
    const tabs = psTabs().filter((t) => t.sessionId && t.alive);
    for (const tab of tabs) {
      const sid = tab.sessionId;
      try {
        const snap = await Valise.terminalRead(sid, tab.version);
        applySnapshot(tab.id, sid, snap);
      } catch {
        // 会话关闭 / 重启中：忽略这一轮。
      }
    }
  } finally {
    psPolling = false;
  }
}

/** 标题栏命令面板：模式入口 + 命令列表（`>` 前缀或空输入时展示），按输入过滤。 */

import { computed } from "nsh";

import {
  clearSearch,
  mode,
  paletteInput,
  refreshCurrentList,
  showSettings,
  switchGroupMode,
  switchMode,
  switchVcsTab,
  switchViewMode,
  toggleSidebar,
  type SearchMode,
} from "./store";

export interface PaletteModeEntry {
  kind: "mode";
  id: string;
  mode: SearchMode;
  sigil: string;
  label: string;
  hint: string;
  glyph: string;
  active: boolean;
}

export interface PaletteCommandEntry {
  kind: "command";
  id: string;
  label: string;
  hint: string;
  glyph: string;
  run: () => void;
}

export type PaletteEntry = PaletteModeEntry | PaletteCommandEntry;

const MODES: Array<{
  mode: SearchMode;
  sigil: string;
  label: string;
  hint: string;
  glyph: string;
  keywords: string;
}> = [
  {
    mode: "vcs",
    sigil: "v",
    label: "变更",
    hint: "git / svn · 工作区与历史，输入即筛选路径",
    glyph: "±",
    keywords: "vcs git svn 变更 工作区 历史",
  },
  {
    mode: "files",
    sigil: "f",
    label: "文件名",
    hint: "fd · 按文件名 / 通配符搜索",
    glyph: "▤",
    keywords: "files file fd 文件名 文件",
  },
  {
    mode: "text",
    sigil: "t",
    label: "文本",
    hint: "rg · 在文件内容里搜索",
    glyph: "Aa",
    keywords: "text rg 文本 内容",
  },
];

const COMMANDS: Array<PaletteCommandEntry & { keywords: string }> = [
  {
    kind: "command",
    id: "cmd-settings",
    label: "打开设置",
    hint: "工具路径、默认模式与偏好",
    glyph: "⚙",
    keywords: "settings preferences config 设置 配置 偏好",
    run: () => showSettings.set(true),
  },
  {
    kind: "command",
    id: "cmd-refresh",
    label: "刷新当前列表",
    hint: "重新读取当前结果 / 变更",
    glyph: "↻",
    keywords: "refresh reload 刷新 重载",
    run: () => void refreshCurrentList(),
  },
  {
    kind: "command",
    id: "cmd-toggle-sidebar",
    label: "切换侧边栏",
    hint: "展开或收起左侧分组栏",
    glyph: "◧",
    keywords: "sidebar 侧栏 侧边栏 收起 展开",
    run: () => toggleSidebar(),
  },
  {
    kind: "command",
    id: "cmd-clear",
    label: "清空输入并退出搜索",
    hint: "回到当前模式的默认视图",
    glyph: "✕",
    keywords: "clear reset 清空 重置 退出 取消",
    run: () => clearSearch(),
  },
  {
    kind: "command",
    id: "cmd-group-root",
    label: "按文件夹分组",
    hint: "搜索结果按所属文件夹分段",
    glyph: "◫",
    keywords: "group folder 分组 文件夹",
    run: () => switchGroupMode("root"),
  },
  {
    kind: "command",
    id: "cmd-group-ext",
    label: "按后缀分组",
    hint: "搜索结果按扩展名分段",
    glyph: ".*",
    keywords: "group ext suffix 分组 后缀 扩展名",
    run: () => switchGroupMode("ext"),
  },
  {
    kind: "command",
    id: "cmd-group-file",
    label: "按文件分组",
    hint: "搜索结果按文件名分段",
    glyph: "▤",
    keywords: "group file 分组 文件",
    run: () => switchGroupMode("file"),
  },
  {
    kind: "command",
    id: "cmd-view-flat",
    label: "扁平列表视图",
    hint: "分组列表展示结果",
    glyph: "☰",
    keywords: "flat list 扁平 列表 视图",
    run: () => switchViewMode("flat"),
  },
  {
    kind: "command",
    id: "cmd-view-tree",
    label: "树状视图",
    hint: "按目录层级展示结果",
    glyph: "┬",
    keywords: "tree 树 树状 目录 视图",
    run: () => switchViewMode("tree"),
  },
  {
    kind: "command",
    id: "cmd-vcs-worktree",
    label: "查看工作区变更",
    hint: "切到变更模式的工作区页",
    glyph: "±",
    keywords: "vcs worktree git svn 工作区 变更",
    run: () => {
      if (mode() !== "vcs") switchMode("vcs");
      switchVcsTab("worktree");
    },
  },
  {
    kind: "command",
    id: "cmd-vcs-history",
    label: "查看历史提交",
    hint: "切到变更模式的历史页",
    glyph: "◷",
    keywords: "vcs history log git svn 历史 提交",
    run: () => {
      if (mode() !== "vcs") switchMode("vcs");
      switchVcsTab("history");
    },
  },
];

function matches(text: string, query: string): boolean {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return true;
  const hay = text.toLowerCase();
  return tokens.every((t) => hay.includes(t));
}

export const paletteEntries = computed<PaletteEntry[]>(() => {
  const raw = paletteInput();
  const current = mode();
  if (raw.startsWith(">")) {
    const q = raw.slice(1);
    return COMMANDS.filter((c) => matches(`${c.label} ${c.hint} ${c.keywords}`, q)).map(
      ({ keywords: _keywords, ...entry }) => entry,
    );
  }
  if (raw.trim() !== "") return [];
  const modes: PaletteModeEntry[] = MODES.map((m) => ({
    kind: "mode",
    id: `mode-${m.mode}`,
    mode: m.mode,
    sigil: m.sigil,
    label: m.label,
    hint: m.hint,
    glyph: m.glyph,
    active: current === m.mode,
  }));
  return [...modes, ...COMMANDS.map(({ keywords: _keywords, ...entry }) => entry)];
});

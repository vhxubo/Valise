/** UI 状态与动作：所有对 Rust 的调用都从这里出发，组件只读信号、调动作。 */

import { Clipboard, Storage, computed, signal } from "nsh";
import { Valise } from "valise-native";
import type {
  AddOutcome,
  AgentInfo,
  AgentLaunch,
  Config,
  CustomAgent,
  CustomMenu,
  DirEntry,
  FilePreview,
  FileSearchResult,
  FolderEntry,
  Group,
  RepoNode,
  Settings,
  TextSearchResult,
  ToolStatus,
  VcsChange,
  VcsDiffResult,
  VcsHistoryResult,
  VcsRepoInfo,
  VcsStatusResult,
  ZipProgress,
} from "valise-native";

import {
  buildSearchTree,
  buildSections,
  fromFileHits,
  fromTextHits,
  type GroupMode,
  type Row,
  type SearchTreeRow,
} from "./results";
import {
  errText,
  extOf,
  fileNameOf,
  parentPath,
  treePrefixes,
  validateFileName,
  zipTimeStamp,
} from "./ui";
import {
  accumulateWheel,
  clampZoom,
  claimImageWheel,
  stepZoom as stepZoomValue,
  zoomPercent,
  DEFAULT_ZOOM,
  type WheelAccumulator,
} from "./zoom";
import {
  buildChangeSections,
  buildChangeTree,
  commitKey,
  diffStats,
  filterChanges,
  filterCommits,
  isCommittable,
  parseDiffLines,
  statusSummary,
  type VcsRowMenuItem,
} from "./vcs";

export type SearchMode = "files" | "text" | "vcs";

/** 右侧搜索 / 变更列表的展示方式：平铺（原有分组列表）或树状（按目录层级）。 */
export type ViewMode = "flat" | "tree";

/** 变更模式的两个子页：当前工作区编辑状态 / 最近提交改动的文件。 */
export type VcsTab = "worktree" | "history";

export interface Notice {
  text: string;
  tone: "info" | "error";
}

export interface DialogState {
  title: string;
  body: string;
  tone: "info" | "error" | "warning";
  /** 给定时渲染「取消 + 确认」双按钮；不给则只有「知道了」。 */
  confirmLabel?: string;
  onConfirm?: () => void;
}

export interface PromptState {
  title: string;
  label: string;
  value: string;
  placeholder: string;
  confirm: string;
  onSubmit: (value: string) => void;
}

export interface PickerOption {
  id: string;
  label: string;
  hint: string;
}

export interface PickerState {
  title: string;
  body: string;
  options: PickerOption[];
  onPick: (id: string) => void;
}

/**
 * 「加入文件夹」时发现仓库后的层级选择状态。
 *
 * 这里只放「打开弹窗时就定下来、打开期间不会变」的数据。勾选态、展开态
 * 刻意分开放在 `repoChecked` / `repoExpanded` 里：弹窗是按
 * `repoPick() ? <RepoPickBox/> : null` 条件挂载的，这个条件一旦因为对象换了
 * 引用而重新求值，组件就会被销毁重建、`Dialog` 重新挂载并重播一次弹出动画。
 * 所以凡是打开期间会变的状态，都不能住在这里。
 */
export interface RepoPickState {
  /** 目标分组 id。 */
  groupId: string;
  /** 目标分组名（展示用）。 */
  groupName: string;
  /** 发现的仓库层级树。 */
  trees: RepoNode[];
  /** 扫描时拒绝的非目录路径。 */
  invalid: string[];
  /** 是否因上限被截断。 */
  truncated: boolean;
}
// ---- 状态 ---------------------------------------------------------------

export const config = signal<Config | null>(null);
export const tools = signal<ToolStatus | null>(null);
/** 右键「发送到 Agent」可用的桌面 Agent（Rust 侧按 WorkBuddy → WorkBuddy AI 顺序返回）。 */
export const agents = signal<AgentInfo[]>([]);
export const query = signal("");
/** 标题栏命令面板的原始输入（可带 `f ` / `t ` / `v ` 模式前缀或 `>` 命令前缀）；`query` 始终是解析后的有效搜索词。 */
export const paletteInput = signal("");
export const mode = signal<SearchMode>("vcs");
export const groupMode = signal<GroupMode>("root");
/** 当前展示方式（启动时取设置里的默认值，工具条可随时切换）。 */
export const viewMode = signal<ViewMode>("flat");
/** 树状视图中被折叠的节点 key（目录 / 文本文件容器 / 根节点）。 */
export const treeCollapsed = signal<Record<string, boolean>>({});
export const loading = signal(false);
export const errorText = signal<string | null>(null);
export const notice = signal<Notice | null>(null);
export const dialog = signal<DialogState | null>(null);
export const prompt = signal<PromptState | null>(null);
export const picker = signal<PickerState | null>(null);
export const repoPick = signal<RepoPickState | null>(null);
/** 当前压缩任务进度；`null` 表示没有进行中的压缩。按字段比较，轮询拿到相同进度时不触发重绘。 */
export const zipProgress = signal<ZipProgress | null>(null, {
  equals: (a, b) =>
    a === b ||
    (a !== null &&
      b !== null &&
      a.jobId === b.jobId &&
      a.phase === b.phase &&
      a.done === b.done &&
      a.total === b.total &&
      a.current === b.current &&
      a.message === b.message &&
      a.ok === b.ok),
});
/** 只有出现 / 收起才变化；避免进度数值更新时重建弹窗、重播进场动画。 */
export const zipProgressOpen = computed(() => zipProgress() !== null);
/** 层级选择弹窗里被勾选的节点 id（扁平集合）。与 `repoPick` 分开，避免勾选时重建弹窗。 */
export const repoChecked = signal<string[]>([]);
/** 层级选择弹窗里被展开的节点 id（默认全展开，只影响展示不影响勾选）。 */
export const repoExpanded = signal<string[]>([]);
export const fileResult = signal<FileSearchResult | null>(null);
export const textResult = signal<TextSearchResult | null>(null);
/** 「最近修改」默认视图的结果（选中侧边栏文件夹且未搜索 / 未浏览目录时展示）。 */
export const recentResult = signal<FileSearchResult | null>(null);
export const recentLoading = signal(false);
export const recentError = signal<string | null>(null);
let recentSeq = 0;
/** 默认视图最多展示多少条最近修改的文件。 */
const RECENT_LIMIT = 100;
/**
 * 文件名 / 文本模式下左栏当前是否展示搜索结果。
 * false 时左栏展示当前文件夹的目录条目（浏览态），没有浏览目录则显示空态。
 */
export const searchActive = signal(false);
/** 文本模式下替换栏是否展开、替换输入框内容、替换请求是否正在进行。 */
export const replaceOpen = signal(false);
export const replaceText = signal("");
export const replacing = signal(false);
// ---- 变更模式（git / svn）状态 ----
/**
 * 用户显式点击「全部文件夹 / 查看全部变更」后才为 true；默认不选中任何文件夹，
 * 搜索模式按生效分组、变更模式停在空态引导。
 */
export const allFoldersSelected = signal(false);
export const vcsTab = signal<VcsTab>("worktree");
/** 历史页最多取多少次提交（10 / 30 / 100）。 */
export const vcsHistoryLimit = signal(30);
export const vcsStatus = signal<VcsStatusResult | null>(null);
export const vcsHistory = signal<VcsHistoryResult | null>(null);
/** 当前选中查看 diff 的文件变更。 */
export const vcsSelected = signal<VcsChange | null>(null);
export const vcsDiff = signal<VcsDiffResult | null>(null);
export const vcsDiffLoading = signal(false);
export const vcsLoading = signal(false);
/** 历史页里被折叠的提交 id。 */
export const vcsCollapsedCommits = signal<Record<string, boolean>>({});
/**
 * 工作区状态标签里被反选（排除）的状态码。默认空数组 = 全选；
 * 点击某个状态标签把它加入 / 移出这里，列表只显示未被排除的状态。
 */
export const vcsExcludedStatuses = signal<string[]>([]);
/** 勾选待提交的工作区变更（key 为小写绝对路径，见 `commitKey`）。 */
export const vcsCommitSelection = signal<string[]>([]);
/** 提交弹窗开关、说明草稿、行内错误与提交中状态。 */
export const commitOpen = signal(false);
export const commitSubject = signal("");
export const commitBody = signal("");
export const commitError = signal("");
export const commitBusy = signal(false);
export const collapsed = signal<Record<string, boolean>>({});
/** 左侧栏分组的折叠状态（按分组 id，缺省为展开）。纯界面态，不落盘。 */
export const collapsedGroups = signal<Record<string, boolean>>({});
export const dragGroup = signal<string | null>(null);
/** 组内拖拽排序：正在拖的文件夹 id（文件夹 id 全局唯一）。 */
export const dragFolderId = signal<string | null>(null);
/** 组内拖拽排序：拖动所属的分组 id；落点信号只对这一组有效。 */
export const dragGroupId = signal<string | null>(null);
/** 组内拖拽落点：在移除被拖文件夹后的数组里的插入下标；null 表示没有落点。 */
export const dropFolderIndex = signal<number | null>(null);
export const showSettings = signal(false);
export const showHelp = signal(false);

// ---- 主界面布局（标题栏侧栏开关 / 侧栏宽度） -----------------------------

/** 侧栏宽度范围（点）：默认 272，拖动分隔条时限制在这个区间。 */
export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 520;
export const SIDEBAR_DEFAULT_WIDTH = 272;

/** 右侧文件预览宽度范围（点）：默认 520，拖动尽量放开，仅保留避免面板消失 / 爆表的边界。 */
export const PREVIEW_MIN_WIDTH = 160;
export const PREVIEW_MAX_WIDTH = 1600;
export const PREVIEW_DEFAULT_WIDTH = 520;

/** 变更模式右侧 diff 宽度范围（点）：与文件预览一致，尽量放开拖动范围。 */
export const VCS_DIFF_MIN_WIDTH = 160;
export const VCS_DIFF_MAX_WIDTH = 1600;
export const VCS_DIFF_DEFAULT_WIDTH = 520;
const UI_PREFS_KEY = "valise.ui.v1";

/** 左侧栏是否展开（由标题栏开关切换）。与宽度一起记入 Storage，下次启动恢复。 */
export const sidebarOpen = signal(true);
/** 左侧栏宽度（点），由标题栏下方、侧栏与主区域之间的分隔条拖动调整。 */
export const sidebarWidth = signal(SIDEBAR_DEFAULT_WIDTH);
/** 右侧预览宽度（点），由结果列表与预览面板之间的分隔条拖动调整。 */
export const previewWidth = signal(PREVIEW_DEFAULT_WIDTH);
/** 变更模式右侧 diff 预览宽度（点），由变更列表与 diff 面板之间的分隔条拖动调整。 */
export const vcsDiffWidth = signal(VCS_DIFF_DEFAULT_WIDTH);
/** 页面缩放比例（1 = 100%），与主区域一起记入 Storage，下次启动恢复。 */
export const zoom = signal(DEFAULT_ZOOM);
/** 缩放展示文本（标题栏百分比按钮用）。 */
export const zoomLabel = () => zoomPercent(zoom());

/**
 * Markdown 文件预览视图：`rendered` 渲染排版，`source` 看原始文本。
 * 作为偏好记入 Storage，切换文件与重启后都保留用户选择。
 */
export type MarkdownViewMode = "rendered" | "source";
export const markdownViewMode = signal<MarkdownViewMode>("rendered");

// ---- 预览面板内独立的文本查找（Ctrl+F） ------------------------------------
// 与标题栏的全局搜索完全解耦：只作用于当前预览的文件，不触发 rg 搜索。
/** 查找栏是否展开。 */
export const previewFindOpen = signal(false);
/** 查找词。 */
export const previewFindQuery = signal("");
/** 查找选项：区分大小写 / 全词匹配 / 正则。 */
export const previewFindCaseSensitive = signal(false);
export const previewFindWholeWord = signal(false);
export const previewFindRegex = signal(false);
/** 最近一次查找的命中统计：总数、当前命中（0 基）、正则错误。 */
export const previewFindResult = signal<{ count: number; current: number | null; error: string }>({
  count: 0,
  current: null,
  error: "",
});

// 由预览面板在编辑器挂载时注册的引用，供查找导航 / 快捷键调用。
let previewFindEditorRef: { run(command: "findNext" | "findPrevious"): void; focus(): void } | null = null;
export function registerPreviewFindEditor(ref: typeof previewFindEditorRef) {
  previewFindEditorRef = ref;
}

/** 展开查找栏（输入框 autoFocus 会接管焦点并全选）。 */
export function openPreviewFind() {
  previewFindOpen.set(true);
}

/** 收起查找栏，但保留查找词与选项（再次展开时可继续用）。 */
export function closePreviewFind() {
  previewFindOpen.set(false);
}

/** 切换查找栏展开状态。 */
export function togglePreviewFind() {
  previewFindOpen.set(!previewFindOpen());
}

export function setPreviewFindResult(result: { count: number; current: number | null; error: string }) {
  previewFindResult.set(result);
}

/** 跳到下一个 / 上一个命中（复用只读编辑器内置的查找导航）。 */
export function previewFindNext() {
  previewFindEditorRef?.run("findNext");
}
export function previewFindPrevious() {
  previewFindEditorRef?.run("findPrevious");
}

/** 关闭查找栏后把焦点还给预览编辑器，便于继续浏览 / 用键盘。 */
export function focusPreviewEditor() {
  previewFindEditorRef?.focus();
}

/** 切换预览文件 / 关闭预览时清空查找会话，避免上一个文件的查找词残留。 */
function resetPreviewFind() {
  previewFindOpen.set(false);
  previewFindQuery.set("");
  previewFindResult.set({ count: 0, current: null, error: "" });
  previewFindEditorRef = null;
}

let uiPrefsLoaded = false;

function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return SIDEBAR_DEFAULT_WIDTH;
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, width)));
}

function clampPreviewWidth(width: number): number {
  if (!Number.isFinite(width)) return PREVIEW_DEFAULT_WIDTH;
  return Math.round(Math.min(PREVIEW_MAX_WIDTH, Math.max(PREVIEW_MIN_WIDTH, width)));
}

function clampVcsDiffWidth(width: number): number {
  if (!Number.isFinite(width)) return VCS_DIFF_DEFAULT_WIDTH;
  return Math.round(Math.min(VCS_DIFF_MAX_WIDTH, Math.max(VCS_DIFF_MIN_WIDTH, width)));
}

function saveUiPrefs() {
  // 偏好还没读完时不写，避免用默认值覆盖上次保存的布局。
  if (!uiPrefsLoaded) return;
  const payload = JSON.stringify({
    sidebarOpen: sidebarOpen(),
    sidebarWidth: sidebarWidth(),
    previewWidth: previewWidth(),
    vcsDiffWidth: vcsDiffWidth(),
    zoom: zoom(),
    markdownViewMode: markdownViewMode(),
  });
  void Storage.setItem(UI_PREFS_KEY, payload).catch(() => {});
}

async function loadUiPrefs() {
  try {
    const raw = await Storage.getItem(UI_PREFS_KEY);
    if (raw) {
      const saved = JSON.parse(raw) as {
        sidebarOpen?: unknown;
        sidebarWidth?: unknown;
        previewWidth?: unknown;
        vcsDiffWidth?: unknown;
        zoom?: unknown;
        markdownViewMode?: unknown;
      };
      if (typeof saved.sidebarOpen === "boolean") sidebarOpen.set(saved.sidebarOpen);
      if (typeof saved.sidebarWidth === "number") sidebarWidth.set(clampSidebarWidth(saved.sidebarWidth));
      if (typeof saved.previewWidth === "number") previewWidth.set(clampPreviewWidth(saved.previewWidth));
      if (typeof saved.vcsDiffWidth === "number") vcsDiffWidth.set(clampVcsDiffWidth(saved.vcsDiffWidth));
      if (typeof saved.zoom === "number") zoom.set(clampZoom(saved.zoom));
      if (saved.markdownViewMode === "rendered" || saved.markdownViewMode === "source") {
        markdownViewMode.set(saved.markdownViewMode);
      }
    }
  } catch {
    // 存储不可用或内容损坏时退回默认布局，不影响启动。
  } finally {
    uiPrefsLoaded = true;
  }
}

/** 切换侧栏展开 / 收起（标题栏按钮）。 */
export function toggleSidebar() {
  sidebarOpen.set(!sidebarOpen());
  saveUiPrefs();
}

/** 设置侧栏展开状态（收起后仍保留上次宽度，再展开时恢复）。 */
export function setSidebarOpen(open: boolean) {
  if (sidebarOpen() === open) return;
  sidebarOpen.set(open);
  saveUiPrefs();
}

/** 拖动分隔条结束后写入侧栏宽度（限制在 [SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH]）。 */
export function setSidebarWidth(width: number) {
  const next = clampSidebarWidth(width);
  if (next === sidebarWidth()) return;
  sidebarWidth.set(next);
  saveUiPrefs();
}

/** 拖动预览分隔条后写入宽度（限制在 [PREVIEW_MIN_WIDTH, PREVIEW_MAX_WIDTH]）。 */
export function setPreviewWidth(width: number) {
  const next = clampPreviewWidth(width);
  if (next === previewWidth()) return;
  previewWidth.set(next);
  saveUiPrefs();
}

/** 拖动 diff 分隔条后写入宽度（限制在 [VCS_DIFF_MIN_WIDTH, VCS_DIFF_MAX_WIDTH]）。 */
export function setVcsDiffWidth(width: number) {
  const next = clampVcsDiffWidth(width);
  if (next === vcsDiffWidth()) return;
  vcsDiffWidth.set(next);
  saveUiPrefs();
}

let wheelZoom: WheelAccumulator = { rest: 0, steps: 0 };

/** 设置页面缩放（夹取到最近档位后立即落盘）。 */
export function setZoom(value: number) {
  const next = clampZoom(value);
  wheelZoom = { rest: 0, steps: 0 };
  if (next === zoom()) return;
  zoom.set(next);
  saveUiPrefs();
}

/** 按档位调整缩放：正数放大，负数缩小。 */
export function stepZoom(steps: number) {
  if (!steps) return;
  setZoom(stepZoomValue(zoom(), steps));
}

/** 恢复 100%。 */
export function resetZoom() {
  setZoom(DEFAULT_ZOOM);
}

/** Ctrl + 滚轮：把滚轮增量折算成档位数。非 Ctrl 的调用方不要调它。 */
export function zoomFromWheel(deltaY: number, deltaMode: "points" | "lines") {
  wheelZoom = accumulateWheel(wheelZoom.rest, deltaY, deltaMode);
  if (wheelZoom.steps !== 0) stepZoom(wheelZoom.steps);
}

/** 结果列表里被选中的行 key（多选：Ctrl 加选 / Shift 连选）。 */
export const selectedKeys = signal<string[]>([]);
/** Shared membership index keeps each visible result row check constant-time. */
export const selectedKeySet = computed(() => new Set(selectedKeys()));
// Shift 连选的锚点：记录上一次普通/Ctrl 点击的结果行。
const resultSelectionAnchor = signal<string | null>(null);

/**
 * 多选状态下普通点击某一行会立刻收拢成单选；如果紧接着的第二下是双击，
 * 仍要按「原来的多选」一起打开。这里记住收拢前的那组 key（只保留最近一次）。
 */
let collapseMemory: { keys: string[]; key: string; at: number } | null = null;

// 被选中参与搜索的固定文件夹 id（跨分组）。空数组 = 未做选择，沿用「生效范围」按组搜索。
export const selectedFolderIds = signal<string[]>([]);
// Shift 连选的锚点：记录上一次普通/Ctrl 点击的文件夹。
const selectionAnchor = signal<string | null>(null);

/** 是否有可用于「最近修改」默认视图的范围（选中了文件夹或显式查看全部文件夹）。 */
export const hasRecentScope = computed(
  () => selectedFolderIds().length > 0 || allFoldersSelected(),
);

// ---- 派生 ---------------------------------------------------------------

export const rows = computed<Row[]>(() => {
  if (mode() !== "vcs" && showingRecent()) {
    const rr = recentResult();
    return rr ? fromFileHits(rr.hits) : [];
  }
  if (mode() === "files") {
    const r = fileResult();
    return r ? fromFileHits(r.hits) : [];
  }
  const r = textResult();
  return r ? fromTextHits(r.hits) : [];
});

export const sections = computed(() => buildSections(groupMode(), rows()));

/** 当前搜索结果对应的可见树状行（折叠的子树不出现）。 */
export const searchTreeRows = computed<SearchTreeRow[]>(() =>
  buildSearchTree(rows(), treeCollapsed()),
);

/** 当前搜索结果树里所有可折叠节点的 key（「全收起」用）。 */
export const searchTreeCollapsibleKeys = computed<string[]>(() =>
  buildSearchTree(rows(), {})
    .filter((r) => r.hasChildren)
    .map((r) => r.key),
);

export const activeGroups = computed(() => config()?.activeGroups ?? []);

export const isAllGroups = computed(() => {
  const cfg = config();
  if (!cfg) return true;
  return cfg.activeGroups.length >= cfg.groups.length;
});

export const scopeLabel = computed(() => {
  const picked = selectedFolderIds();
  if (picked.length > 0) {
    const cfg = config();
    if (picked.length === 1) {
      const found = cfg?.groups.flatMap((g) => g.folders).find((f) => f.id === picked[0]);
      return `选中文件夹：${found?.name ?? picked[0]}`;
    }
    return `选中 ${picked.length} 个文件夹`;
  }
  if (allFoldersSelected()) return "全部文件夹";
  if (mode() === "vcs") return "未选择文件夹";
  const cfg = config();
  if (!cfg) return "";
  const names = cfg.groups
    .filter((g) => cfg.activeGroups.includes(g.id))
    .map((g) => g.name);
  if (names.length === cfg.groups.length) return "生效分组（全部）";
  return `生效分组（${names.join("、") || "未选择"}）`;
});

/** 变更模式当前是否有可查询的范围（选中了文件夹，或用户显式点了查看全部）。 */
export const vcsScopeReady = computed(
  () => selectedFolderIds().length > 0 || allFoldersSelected(),
);

/** 所有文件夹按界面顺序铺平（跨分组），用于 Shift 连选。 */
function allFolderIds(): string[] {
  const cfg = config();
  if (!cfg) return [];
  return cfg.groups.flatMap((g) => g.folders.map((f) => f.id));
}

/**
 * 点击一个文件夹更新选择。
 * - 普通点击：只选它（**不再反选**；取消请走「全部文件夹」或清空选择）；
 * - Ctrl：加入 / 移出，实现多选；
 * - Shift：连选到锚点之间的一段（跨分组按界面顺序）。
 * 变更模式下任何范围变化都会按当前范围刷新；搜索模式下范围变化会退出文件夹浏览态。
 */
export function selectFolder(folderId: string, control: boolean, shift: boolean) {
  const current = selectedFolderIds();
  let next: string[] | null = null;
  if (shift && selectionAnchor()) {
    const ids = allFolderIds();
    const a = ids.indexOf(selectionAnchor()!);
    const b = ids.indexOf(folderId);
    if (a >= 0 && b >= 0) {
      next = ids.slice(Math.min(a, b), Math.max(a, b) + 1);
    }
  }
  if (next === null) {
    if (control) {
      next = current.includes(folderId)
        ? current.filter((id) => id !== folderId)
        : [...current, folderId];
    } else {
      next = [folderId];
    }
  }
  selectedFolderIds.set(next);
  selectionAnchor.set(folderId);
  allFoldersSelected.set(false);
  if (mode() === "vcs") {
    loadVcs();
  } else {
    // 范围变化后退出文件夹浏览态（预览文件夹由双击显式打开），
    // 未搜索时左栏自动展示新范围的最近修改文件。
    exitBrowseState();
    syncRecentView();
  }
}

/**
 * 整组选中 / 取消：右键菜单或 Ctrl + 点击组名选中该组全部文件夹（已全选则整组取消）。
 * 不影响其它分组已选中的文件夹，因此可以连续点多个分组实现「多组选中」。
 */
export function toggleGroupFolders(groupId: string) {
  const cfg = config();
  const group = cfg?.groups.find((g) => g.id === groupId);
  if (!group || group.folders.length === 0) return;
  const ids = group.folders.map((f) => f.id);
  const current = selectedFolderIds();
  const allIn = ids.every((id) => current.includes(id));
  const next = allIn
    ? current.filter((id) => !ids.includes(id))
    : [...current, ...ids.filter((id) => !current.includes(id))];
  selectedFolderIds.set(next);
  selectionAnchor.set(ids[0] ?? null);
  allFoldersSelected.set(false);
  if (mode() === "vcs") {
    if (next.length > 0) loadVcs();
    else resetVcsScope();
  } else {
    exitBrowseState();
    syncRecentView();
  }
}

/** 范围 / 分组配置变化后刷新当前正在展示的列表（变更、搜索结果或浏览目录）。 */
function reloadVcsIfActive() {
  if (mode() === "vcs") loadVcs();
  else void refreshFileLists();
}

/** 显式选中「全部文件夹」：变更模式触发全量加载；搜索模式按全部文件夹搜索。 */
export function selectAllFolders() {
  selectionAnchor.set(null);
  selectedFolderIds.set([]);
  allFoldersSelected.set(true);
  if (mode() === "vcs") {
    loadVcs();
    return;
  }
  exitBrowseState();
  syncRecentView();
}

export function clearFolderSelection() {
  selectedFolderIds.set([]);
  selectionAnchor.set(null);
  allFoldersSelected.set(false);
  if (mode() === "vcs") {
    resetVcsScope();
  } else {
    exitBrowseState();
    syncRecentView();
  }
}

// ---- 结果列表多选 ---------------------------------------------------------

/** 当前界面展示顺序下的结果行 key（分组后的顺序），用于 Shift 连选。 */
function visibleRowKeys(): string[] {
  return sections().flatMap((s) => s.rows.map((r) => r.key));
}

/** 按路径去重（Windows 不区分大小写，保留首次出现的写法）。 */
function dedupePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of paths) {
    const k = p.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(p);
  }
  return out;
}

/**
 * 点击一条结果更新多选态。
 * - 普通点击：只选它；若点在已多选的某一行上，先收拢为单选并记住原多选（供双击继续用）；
 * - Ctrl：加入 / 移出，实现多选；
 * - Shift：连选到锚点之间的一段（按当前分组展示顺序）。
 */
export function selectRow(key: string, control: boolean, shift: boolean) {
  const current = selectedKeys();
  if (shift && resultSelectionAnchor()) {
    const keys = visibleRowKeys();
    const a = keys.indexOf(resultSelectionAnchor()!);
    const b = keys.indexOf(key);
    if (a >= 0 && b >= 0) {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      selectedKeys.set(keys.slice(lo, hi + 1));
      return;
    }
  }
  if (control) {
    selectedKeys.set(
      current.includes(key) ? current.filter((k) => k !== key) : [...current, key],
    );
    resultSelectionAnchor.set(key);
    return;
  }
  if (current.length > 1 && current.includes(key)) {
    collapseMemory = { keys: current, key, at: Date.now() };
  }
  selectedKeys.set([key]);
  resultSelectionAnchor.set(key);
}

/** 右键某一行时：它不在当前多选里才改成单选，已在多选里则保留整组选择。 */
export function ensureRowSelected(key: string) {
  if (selectedKeys().includes(key)) return;
  selectedKeys.set([key]);
  resultSelectionAnchor.set(key);
  collapseMemory = null;
  // 右键未选中的行时先单选并同步右侧预览（与变更模式右键即看 diff 的行为一致）。
  const row = rows().find((r) => r.key === key);
  if (row) previewRow(row);
}

export function clearRowSelection() {
  selectedKeys.set([]);
  resultSelectionAnchor.set(null);
  collapseMemory = null;
  closePreview();
}

// ---- 文件预览（右栏单栏）与文件夹浏览（左栏浏览态） --------------------------

/** 视为 Markdown 的后缀：这些文本预览可渲染排版（其余走纯文本只读编辑器）。 */
const MARKDOWN_EXTS = new Set([
  "md",
  "markdown",
  "mdown",
  "mdwn",
  "mdtxt",
  "mdtext",
  "mkd",
  "mkdn",
  "mdx",
]);

/** 预览结果是否为可渲染的 Markdown 文本。 */
export function isMarkdownPreview(data: FilePreview | null): boolean {
  return !!data && data.kind === "text" && MARKDOWN_EXTS.has(data.ext.toLowerCase());
}

/** 切换 Markdown 预览的渲染 / 源码视图并写入偏好。 */
export function setMarkdownViewMode(next: MarkdownViewMode) {
  if (markdownViewMode() === next) return;
  markdownViewMode.set(next);
  saveUiPrefs();
}

/** 右侧预览的目标：路径 + 文件名 + 文本搜索命中的行号（文件名模式为 0）。 */
export interface PreviewTarget {
  path: string;
  name: string;
  ext: string;
  line: number;
}

/** 当前预览的文件（空表示未打开预览，左栏占满整个区域）。 */
export const previewTarget = signal<PreviewTarget | null>(null);
/** 当前预览的读取结果。 */
export const previewData = signal<FilePreview | null>(null);
export const previewLoading = signal(false);
let previewRequestSeq = 0;

// 浏览态：左栏当前目录的路径 / 条目 / 加载态（与搜索结果共用左栏容器）。
export const browseDirPath = signal("");
export const browseDirData = signal<FilePreview | null>(null);
export const browseDirLoading = signal(false);
let browseSeq = 0;

/**
 * 文件名 / 文本模式下是否展示「最近修改」默认列表：
 * 没有进行中的搜索、没有进入文件夹浏览，且选中有范围（选中文件夹 / 全部文件夹）。
 */
export const showingRecent = computed(
  () => mode() !== "vcs" && !searchActive() && !browseDirPath() && hasRecentScope(),
);

// 浏览态：右栏当前选中子目录的条目（左栏展示当前级，右栏展示下级）。
export const browseChildData = signal<FilePreview | null>(null);
export const browseChildLoading = signal(false);
let browseChildSeq = 0;

/**
 * 左栏中被选中的条目路径（空表示没有选中）。
 * 阶梯式下钻时右栏整份内容移到左栏，这个信号保留「刚点中的那一项」的高亮，
 * 让左栏始终指着右栏正在展示的下级来源。
 */
export const browseDirSelected = signal("");

function clearBrowseChild() {
  browseChildSeq += 1;
  browseChildData.set(null);
  browseChildLoading.set(false);
}

/** 图片预览的缩放比例（与整页缩放解耦）。 */
export const imageZoom = signal(1);
export const IMAGE_ZOOM_MIN = 0.25;
export const IMAGE_ZOOM_MAX = 8;
let imageWheelZoom: WheelAccumulator = { rest: 0, steps: 0 };

function resetImageZoom() {
  imageWheelZoom = { rest: 0, steps: 0 };
  if (imageZoom() !== 1) imageZoom.set(1);
}

/** 图片模式下 Ctrl+滚轮：只缩放图片，并声明本次事件不触发整页缩放。 */
export function imageZoomFromWheel(deltaY: number, deltaMode: "points" | "lines") {
  claimImageWheel();
  imageWheelZoom = accumulateWheel(imageWheelZoom.rest, deltaY, deltaMode);
  if (imageWheelZoom.steps === 0) return;
  const next = imageZoom() * Math.pow(1.15, imageWheelZoom.steps);
  const clamped = Math.min(IMAGE_ZOOM_MAX, Math.max(IMAGE_ZOOM_MIN, next));
  imageZoom.set(Math.round(clamped * 100) / 100);
}

export const imageZoomLabel = computed(() => `${Math.round(imageZoom() * 100)}%`);

/** 关闭右侧预览并丢弃尚未返回的读取结果。 */
export function closePreview() {
  previewRequestSeq += 1;
  previewTarget.set(null);
  previewData.set(null);
  previewLoading.set(false);
  resetImageZoom();
  resetPreviewFind();
}

/**
 * 读取任意路径的文件预览并替换当前右栏目标（结果行 / 目录条目共用）。
 * 用请求序号丢弃过期响应——快速连续点不同文件时，先发出的读取不会覆盖后点的结果。
 */
export async function loadPreviewAt(path: string, line = 0) {
  const seq = ++previewRequestSeq;
  const name = fileNameOf(path);
  const ext = extOf(name);
  clearBrowseChild();
  previewTarget.set({ path, name, ext, line });
  previewData.set(null);
  previewLoading.set(true);
  resetImageZoom();
  // 换文件即关闭查找栏并清空查找词；查找选项（大小写 / 全词 / 正则）保留。
  previewFindOpen.set(false);
  previewFindQuery.set("");
  previewFindResult.set({ count: 0, current: null, error: "" });
  previewFindEditorRef = null;
  try {
    const r = await Valise.previewFile(path);
    if (seq !== previewRequestSeq) return;
    previewData.set(r);
  } catch (e) {
    if (seq !== previewRequestSeq) return;
    previewData.set({
      path,
      name,
      ext,
      size: 0,
      modified: 0,
      kind: "missing",
      language: "",
      text: "",
      truncated: false,
      lines: 0,
      dataUrl: "",
      message: errText(e),
      entries: [],
    });
  } finally {
    if (seq === previewRequestSeq) previewLoading.set(false);
  }
}

/** 单击结果行：右侧单栏预览文件内容。 */
export async function previewRow(row: Row) {
  await loadPreviewAt(row.path, row.kind === "text" ? row.line : 0);
}

// ---- 文件夹浏览（左栏浏览态：目录条目） --------------------------------------

/** 读取目录条目并作为左栏浏览态展示；同时收起右栏的子目录 / 预览。 */
async function loadBrowseDir(path: string) {
  const seq = ++browseSeq;
  browseDirPath.set(path);
  browseDirData.set(null);
  browseDirSelected.set("");
  browseDirLoading.set(true);
  clearBrowseChild();
  closePreview();
  try {
    const r = await Valise.previewFile(path);
    if (seq !== browseSeq) return;
    browseDirData.set(r);
  } catch (e) {
    if (seq !== browseSeq) return;
    browseDirData.set({
      path,
      name: fileNameOf(path),
      ext: "",
      size: 0,
      modified: 0,
      kind: "missing",
      language: "",
      text: "",
      truncated: false,
      lines: 0,
      dataUrl: "",
      message: errText(e),
      entries: [],
    });
  } finally {
    if (seq === browseSeq) browseDirLoading.set(false);
  }
}

/** 退出文件夹浏览态（清空当前目录 / 子目录与右栏预览，不动搜索结果）。 */
function exitBrowseState() {  browseSeq += 1;
  browseDirPath.set("");
  browseDirData.set(null);
  browseDirSelected.set("");
  browseDirLoading.set(false);
  clearBrowseChild();
  closePreview();
}

// ---- 默认视图：最近修改的文件 ----------------------------------------------

/** 清空「最近修改」结果并作废进行中的请求。 */
function resetRecent() {
  recentSeq += 1;
  recentResult.set(null);
  recentLoading.set(false);
  recentError.set(null);
}

/** 读取当前范围（选中文件夹 / 全部文件夹）内最近修改的文件。 */
async function loadRecent() {
  if (!showingRecent()) return;
  const cfg = config();
  if (!cfg) return;
  const ids = allFoldersSelected() ? cfg.groups.map((g) => g.id) : cfg.activeGroups;
  const folderIds = selectedFolderIds();
  const seq = ++recentSeq;
  recentLoading.set(true);
  recentError.set(null);
  try {
    const r = await Valise.recentFiles(ids, folderIds, RECENT_LIMIT);
    if (seq !== recentSeq) return;
    recentResult.set(r);
    pruneSelection(fromFileHits(r.hits).map((row) => row.key));
  } catch (e) {
    if (seq !== recentSeq) return;
    recentResult.set(null);
    recentError.set(errText(e));
  } finally {
    if (seq === recentSeq) recentLoading.set(false);
  }
}

/**
 * 范围 / 模式变化后同步「最近修改」默认视图：
 * 当前会展示它时加载 / 刷新；范围被清空时丢弃旧结果与进行中的请求。
 */
function syncRecentView() {
  if (mode() === "vcs") return;
  if (showingRecent()) void loadRecent();
  else if (!hasRecentScope()) resetRecent();
}

/**
 * 从侧栏固定文件夹进入文件夹浏览：设为搜索范围、清空搜索态、左栏加载该目录条目。
 * 变更模式下会先切到文件名模式。
 */
export async function openFolderBrowse(folderId: string, path: string) {
  selectedFolderIds.set([folderId]);
  selectionAnchor.set(folderId);
  allFoldersSelected.set(false);
  if (mode() === "vcs") {
    // switchMode 会按「单选文件夹」自动进入该文件夹的浏览态。
    switchMode("files");
    return;
  }
  query.set("");
  paletteInput.set("");
  resetReplace();
  searchSeq += 1;
  loading.set(false);
  searchActive.set(false);
  fileResult.set(null);
  textResult.set(null);
  resetRecent();
  collapsed.set({});
  treeCollapsed.set({});
  clearRowSelection();
  await loadBrowseDir(path);
}

/** 浏览态左栏单击条目：目录 → 选中该行并在右栏展示下级；文件 → 选中该行并预览。 */
export async function browseDirEntry(entry: DirEntry) {
  browseDirSelected.set(entry.path);
  if (entry.isDir) {
    await loadBrowseChild(entry);
    return;
  }
  await loadPreviewAt(entry.path, 0);
}

/** 在右栏读取并展示一个子目录的内容（左栏保持当前级不变）。 */
export async function loadBrowseChild(entry: DirEntry) {
  const seq = ++browseChildSeq;
  const path = entry.path;
  browseChildData.set(null);
  browseChildLoading.set(true);
  closePreview();
  try {
    const r = await Valise.previewFile(path);
    if (seq !== browseChildSeq) return;
    browseChildData.set(r);
  } catch (e) {
    if (seq !== browseChildSeq) return;
    browseChildData.set({
      path,
      name: entry.name,
      ext: "",
      size: 0,
      modified: 0,
      kind: "missing",
      language: "",
      text: "",
      truncated: false,
      lines: 0,
      dataUrl: "",
      message: errText(e),
      entries: [],
    });
  } finally {
    if (seq === browseChildSeq) browseChildLoading.set(false);
  }
}

/**
 * 浏览态右栏子目录列表单击条目：
 * 文件 → 右栏切为文件预览；
 * 目录 → 阶梯式下钻：右栏这一级整份搬到左栏（保留已加载结果，不重新读取），
 * 左栏高亮刚点中的目录，右栏改为读取它的下级。
 */
export async function browseChildEntry(entry: DirEntry) {
  if (entry.isDir) {
    const parent = browseChildData();
    browseSeq += 1; // 丢弃可能还在进行中的左栏读取，避免旧结果回填。
    browseDirLoading.set(false);
    browseDirPath.set(parent?.path ?? "");
    browseDirData.set(parent);
    browseDirSelected.set(entry.path);
    await loadBrowseChild(entry);
    return;
  }
  await loadPreviewAt(entry.path, 0);
}

/** 浏览态「上级」：进入父目录（已在盘符根目录时无动作）。 */
export async function browseUp() {
  const cur = browseDirPath();
  if (!cur) return;
  const parent = parentPath(cur);
  if (!parent) return;
  await loadBrowseDir(parent);
}

function missingPreview(path: string, name: string, message: string): FilePreview {
  return {
    path,
    name,
    ext: extOf(name),
    size: 0,
    modified: 0,
    kind: "missing",
    language: "",
    text: "",
    truncated: false,
    lines: 0,
    dataUrl: "",
    message,
    entries: [],
  };
}

/** 重新读取当前预览文件，保持预览目标 / 位置不变，只更新内容与元信息。 */
async function refreshOpenPreview() {
  const target = previewTarget();
  if (!target) return;
  const seq = ++previewRequestSeq;
  try {
    const r = await Valise.previewFile(target.path);
    if (seq !== previewRequestSeq) return;
    const cur = previewTarget();
    if (!cur || cur.path !== target.path) return;
    previewData.set(r);
  } catch (e) {
    if (seq !== previewRequestSeq) return;
    const cur = previewTarget();
    if (!cur || cur.path !== target.path) return;
    previewData.set(missingPreview(target.path, target.name, errText(e)));
  } finally {
    if (seq === previewRequestSeq) previewLoading.set(false);
  }
}

/** 静默刷新左栏浏览目录（保留当前选中项与预览，不清空旧列表避免闪烁）。 */
async function refreshBrowseDir() {
  const path = browseDirPath();
  if (!path) return;
  const seq = ++browseSeq;
  try {
    const r = await Valise.previewFile(path);
    if (seq !== browseSeq || browseDirPath() !== path) return;
    browseDirData.set(r);
    if (r.kind === "directory") {
      const entries = r.entries ?? [];
      const selected = browseDirSelected();
      if (selected && !entries.some((e) => e.path.toLowerCase() === selected.toLowerCase())) {
        browseDirSelected.set("");
      }
    }
  } catch (e) {
    if (seq !== browseSeq || browseDirPath() !== path) return;
    browseDirData.set(missingPreview(path, fileNameOf(path), errText(e)));
  }
}

/** 静默刷新右栏子目录列表（仍停留在同一子目录时更新条目）。 */
async function refreshBrowseChild() {
  const cur = browseChildData();
  if (!cur) return;
  const path = cur.path;
  const seq = ++browseChildSeq;
  try {
    const r = await Valise.previewFile(path);
    if (seq !== browseChildSeq) return;
    const now = browseChildData();
    if (!now || now.path.toLowerCase() !== path.toLowerCase()) return;
    browseChildData.set(r);
  } catch (e) {
    if (seq !== browseChildSeq) return;
    const now = browseChildData();
    if (!now || now.path.toLowerCase() !== path.toLowerCase()) return;
    browseChildData.set({
      ...now,
      kind: "missing",
      message: errText(e),
      entries: [],
    });
  }
}

/** 只保留仍存在于最新结果里的选中行，并同步清理失效的连选锚点。 */
function pruneSelection(validKeys: readonly string[]) {
  const valid = new Set(validKeys);
  const current = selectedKeys();
  const next = current.filter((k) => valid.has(k));
  if (next.length !== current.length) selectedKeys.set(next);
  const anchor = resultSelectionAnchor();
  if (anchor && !valid.has(anchor)) resultSelectionAnchor.set(null);
}

/** 静默重跑当前搜索，更新结果并修剪已不存在的选中项（不弹重复提示、不重置折叠态）。 */
async function refreshSearchResults() {
  const q = query().trim();
  const searchMode = mode();
  if (!q || searchMode === "vcs") return;
  const cfg = config();
  if (!cfg) return;
  const ids = allFoldersSelected() ? cfg.groups.map((g) => g.id) : cfg.activeGroups;
  const folderIds = selectedFolderIds();
  const seq = ++searchSeq;
  loading.set(true);
  errorText.set(null);
  try {
    if (searchMode === "files") {
      const r = await Valise.searchFiles(q, ids, folderIds);
      if (seq !== searchSeq) return;
      fileResult.set(r);
      textResult.set(null);
      pruneSelection(fromFileHits(r.hits).map((row) => row.key));
    } else {
      const r = await Valise.searchText(q, ids, folderIds);
      if (seq !== searchSeq) return;
      textResult.set(r);
      fileResult.set(null);
      pruneSelection(fromTextHits(r.hits).map((row) => row.key));
    }
  } catch (e) {
    if (seq !== searchSeq) return;
    errorText.set(errText(e));
  } finally {
    if (seq === searchSeq) loading.set(false);
  }
}

/** 刷新当前模式下的文件列表（搜索结果 / 最近修改 / 浏览目录 / 子目录 / 预览）；变更模式走 loadVcs。 */
async function refreshFileLists() {
  if (mode() === "vcs") return;
  const tasks: Promise<void>[] = [];
  if (searchActive()) tasks.push(refreshSearchResults());
  if (showingRecent()) tasks.push(loadRecent());
  if (browseDirPath()) tasks.push(refreshBrowseDir());
  if (browseChildData()) tasks.push(refreshBrowseChild());
  if (previewTarget()) tasks.push(refreshOpenPreview());
  await Promise.all(tasks);
}

/**
 * 任意会改动磁盘或影响列表内容的操作成功后调用：按当前模式刷新正在展示的文件列表，
 * 确保界面上的结果 / 目录 / 变更列表始终与磁盘一致。
 */
export async function refreshCurrentList(): Promise<void> {
  if (mode() === "vcs") {
    await loadVcs();
    return;
  }
  await refreshFileLists();
}

let listRefreshTimer: any = null;

/** 延迟触发一次列表刷新并做去抖（终端连续回车 / 粘贴多行时只刷新最后状态）。 */
export function scheduleListRefresh(delay = 450) {
  if (listRefreshTimer) clearTimeout(listRefreshTimer);
  listRefreshTimer = setTimeout(() => {
    listRefreshTimer = null;
    void refreshCurrentList();
  }, delay);
}

/** 搜索态「返回文件夹」：退出搜索结果，左栏恢复当前浏览目录并刷新为磁盘最新。 */
export function returnToBrowse() {
  if (!browseDirPath()) return;
  searchSeq += 1;
  loading.set(false);
  searchActive.set(false);
  query.set("");
  paletteInput.set("");
  resetReplace();
  clearRowSelection();
  clearBrowseChild();
  void refreshBrowseDir();
}

/** 收起替换栏并清空替换内容（切换模式 / 退出搜索态时调用）。 */
function resetReplace() {
  replaceOpen.set(false);
  replaceText.set("");
  replacing.set(false);
}

/** 清空搜索词：若处于搜索态则回到浏览态（或空态）；浏览态下只清输入框，不动目录与预览。 */
export function clearSearch() {
  searchSeq += 1;
  loading.set(false);
  query.set("");
  paletteInput.set("");
  resetReplace();
  if (mode() === "vcs") return;
  if (!searchActive()) return;
  searchActive.set(false);
  clearRowSelection();
  clearBrowseChild();
  fileResult.set(null);
  textResult.set(null);
  collapsed.set({});
  treeCollapsed.set({});
  syncRecentView();
}

/** 当前多选里涉及的唯一文件数（文本模式同一文件多行只算一个）。 */
export const selectedFileCount = computed(() => {
  const keys = new Set(selectedKeys());
  if (keys.size === 0) return 0;
  const paths = new Set<string>();
  for (const r of rows()) {
    if (keys.has(r.key)) paths.add(r.path.toLowerCase());
  }
  return paths.size;
});

export const folderTotal = computed(() => {
  const cfg = config();
  if (!cfg) return 0;
  return cfg.groups.reduce((n, g) => n + g.folders.length, 0);
});

export const elapsed = computed(() => {
  if (mode() === "files") return fileResult()?.elapsedMs ?? 0;
  return textResult()?.elapsedMs ?? 0;
});

export const truncated = computed(() => {
  if (mode() === "files") return fileResult()?.truncated ?? false;
  return textResult()?.truncated ?? false;
});

export const warnings = computed(() => {
  if (mode() === "files") return fileResult()?.warnings ?? [];
  return textResult()?.warnings ?? [];
});

export const lastCommand = computed(() => {
  if (mode() === "files") return fileResult()?.command ?? "";
  return textResult()?.command ?? "";
});

// ---- 小工具 -------------------------------------------------------------

let noticeTimer: any = null;

export function toast(text: string, tone: "info" | "error" = "info") {
  notice.set({ text, tone });
  if (noticeTimer) clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.set(null), 4200);
}

export function alert(title: string, body: string, tone: "info" | "error" = "error") {
  dialog.set({ title, body, tone });
}

/** 二次确认弹窗（复用消息框形态：取消 + 确认双按钮）。 */
export function askConfirm(
  title: string,
  body: string,
  confirmLabel: string,
  onConfirm: () => void,
  tone: "warning" | "info" = "warning",
) {
  dialog.set({ title, body, tone, confirmLabel, onConfirm });
}

/** 弹一个单行输入框（重命名 / 提交说明等）。 */
export function askText(
  title: string,
  label: string,
  value: string,
  onSubmit: (v: string) => void,
  confirm = "确定",
  placeholder = "",
) {
  prompt.set({ title, label, value, placeholder, confirm, onSubmit });
}

/** 弹一个选项列表（移动分组等）。 */
export function askPick(
  title: string,
  body: string,
  options: PickerOption[],
  onPick: (id: string) => void,
) {
  picker.set({ title, body, options, onPick });
}

function applyConfig(next: Config) {
  config.set(next);
  // 文件夹被删除 / 移动分组后，清掉选择里已不存在的 id，避免搜索范围指向悬空项。
  const valid = new Set(next.groups.flatMap((g) => g.folders.map((f) => f.id)));
  const picked = selectedFolderIds().filter((id) => valid.has(id));
  if (picked.length !== selectedFolderIds().length) selectedFolderIds.set(picked);
  // 分组被删掉后顺手清掉它的折叠记录，避免残留。
  const alive = new Set(next.groups.map((g) => g.id));
  const cg = collapsedGroups();
  const kept: Record<string, boolean> = {};
  for (const id of Object.keys(cg)) if (alive.has(id)) kept[id] = cg[id];
  if (Object.keys(kept).length !== Object.keys(cg).length) collapsedGroups.set(kept);
}

// ---- 启动 ---------------------------------------------------------------

/** 设置里的默认模式：只认已知值，其余回退到「变更工作区」。 */
function normalizeDefaultMode(value: string | undefined): SearchMode {
  return value === "files" || value === "text" ? value : "vcs";
}

function applyDefaultView(value: string | undefined) {
  viewMode.set(value === "tree" ? "tree" : "flat");
}

export async function boot() {
  try {
    await loadUiPrefs();
    // 配置、工具与 Agent 探测彼此独立，并行执行，避免全局扫描拖慢首屏。
    const [cfg, st, detectedAgents] = await Promise.all([
      Valise.loadConfig(),
      Valise.detectTools(),
      Valise.listAgents().catch(() => []),
    ]);
    agents.set(detectedAgents);
    applyConfig(cfg);
    const startMode = normalizeDefaultMode(cfg.settings.defaultMode);
    mode.set(startMode);
    if (startMode === "vcs") vcsTab.set("worktree");
    applyDefaultView(cfg.settings.defaultView);
    tools.set(st);
    if (!st.fd.available || !st.rg.available) {
      const missing = [!st.fd.available ? "fd" : "", !st.rg.available ? "rg" : ""]
        .filter(Boolean)
        .join(" / ");
      errorText.set(`未检测到 ${missing}，对应搜索不可用。点右上角「设置」可指定路径，或按提示安装。`);
    }
    // 默认停在「变更工作区」时不自动扫描：等用户在左侧选择文件夹（或显式查看全部）再加载。
  } catch (e) {
    errorText.set(errText(e));
  }
}

// ---- 搜索 ---------------------------------------------------------------

/** 搜索请求序号：取消 / 重新搜索后，旧请求返回的结果直接丢弃。 */
let searchSeq = 0;

export function cancelSearch() {
  searchSeq += 1;
  loading.set(false);
  toast("已取消");
}

/** 模式前缀：`f ` 文件名 / `t ` 文本 / `v ` 变更；`>` 进入命令列表。 */
const PALETTE_SIGIL: Record<string, SearchMode> = { f: "files", t: "text", v: "vcs" };

export interface PaletteParse {
  kind: "search" | "command";
  /** 解析后的有效模式（命令输入时沿用当前模式）。 */
  mode: SearchMode;
  /** 有效搜索词（命令输入时为 `>` 后面的命令查询）。 */
  text: string;
  /** 是否显式写了模式前缀。 */
  explicit: boolean;
}

/**
 * 解析命令面板输入：
 * - `>xxx` → 命令列表查询；
 * - `f ` / `f:` / `t ` / `t:` / `v ` / `v:` → 指定搜索模式（前缀后紧跟分隔符，避免误伤 `foo` 这类普通词）；
 * - 其它 → 当前模式的普通搜索词。
 */
export function parsePaletteInput(raw: string, currentMode: SearchMode = mode()): PaletteParse {
  if (raw.startsWith(">")) {
    return { kind: "command", mode: currentMode, text: raw.slice(1).trim(), explicit: false };
  }
  const m = /^([ftv])(?:\s+|[:：]\s*)([\s\S]*)$/i.exec(raw);
  if (m) {
    const target = PALETTE_SIGIL[m[1].toLowerCase()];
    return { kind: "search", mode: target, text: m[2].trim(), explicit: true };
  }
  return { kind: "search", mode: currentMode, text: raw.trim(), explicit: false };
}

/** 输入框文本变化：写入原始输入，并把有效搜索词同步到 `query`（保持变更筛选实时生效）。 */
export function setPaletteInput(raw: string) {
  paletteInput.set(raw);
  const p = parsePaletteInput(raw);
  if (p.kind === "search" && p.mode === mode()) query.set(p.text);
}

/** 提交输入框：按前缀切到目标模式并执行搜索（变更模式等价于按筛选词刷新）。 */
export async function submitPaletteInput(): Promise<void> {
  const raw = paletteInput();
  const p = parsePaletteInput(raw);
  if (p.kind !== "search") return;
  if (p.mode !== mode()) {
    switchMode(p.mode);
    query.set(p.text);
    // 只写前缀不带词（如 `t `）：仅切换模式，停在该模式的默认视图，不弹空搜索提示。
    if (!p.text) {
      paletteInput.set("");
      return;
    }
    // switchMode 会清空输入框，这里把用户写的原始输入（含前缀）放回去。
    paletteInput.set(raw);
  } else {
    query.set(p.text);
  }
  await runSearch();
}

export async function runSearch() {
  // 变更模式下「搜索」按钮 / 回车 = 刷新（输入框只用来筛选当前列表）。
  if (mode() === "vcs") {
    await loadVcs();
    return;
  }
  const q = query().trim();
  if (!q) {
    if (searchActive() || browseDirPath()) {
      clearSearch();
      return;
    }
    toast("请输入要搜索的内容", "error");
    return;
  }
  const cfg = config();
  if (!cfg) return;
  if (cfg.groups.every((g) => g.folders.length === 0)) {
    alert("还没有固定文件夹", "先把常用文件夹加入左侧的分组，再开始搜索。");
    return;
  }
  const ids = allFoldersSelected() ? cfg.groups.map((g) => g.id) : cfg.activeGroups;
  const folderIds = selectedFolderIds();
  const seq = ++searchSeq;
  const searchMode = mode();
  // 新搜索开始就收起旧的预览并切到搜索态（浏览目录保留，供「返回文件夹」）。
  clearRowSelection();
  clearBrowseChild();
  searchActive.set(true);
  loading.set(true);
  errorText.set(null);
  try {
    if (searchMode === "files") {
      const r = await Valise.searchFiles(q, ids, folderIds);
      if (seq !== searchSeq) return;
      fileResult.set(r);
      textResult.set(null);
      if (r.hits.length === 0) toast(`没有匹配「${q}」的文件名`);
    } else {
      const r = await Valise.searchText(q, ids, folderIds);
      if (seq !== searchSeq) return;
      textResult.set(r);
      fileResult.set(null);
      if (r.hits.length === 0) toast(`没有匹配「${q}」的文本`);
    }
    if (seq !== searchSeq) return;
    collapsed.set({});
    treeCollapsed.set({});
    clearRowSelection();
  } catch (e) {
    if (seq !== searchSeq) return;
    const msg = errText(e);
    errorText.set(msg);
    alert(searchMode === "files" ? "fd 搜索失败" : "rg 搜索失败", msg);
  } finally {
    if (seq === searchSeq) loading.set(false);
  }
}

export function switchMode(next: SearchMode) {
  if (mode() === next) return;
  // 切换模式时立刻作废进行中的搜索 / 变更读取，避免旧结果回填到新界面。
  searchSeq += 1;
  loading.set(false);
  vcsRequestSeq += 1;
  vcsDiffRequestSeq += 1;
  vcsLoading.set(false);
  vcsDiffLoading.set(false);
  const prev = mode();
  const fromVcs = prev === "vcs";
  mode.set(next);
  fileResult.set(null);
  textResult.set(null);
  resetRecent();
  collapsed.set({});
  treeCollapsed.set({});
  searchActive.set(false);
  query.set("");
  paletteInput.set("");
  resetReplace();
  clearRowSelection();
  vcsSelected.set(null);
  vcsDiff.set(null);
  vcsStatus.set(null);
  vcsHistory.set(null);
  vcsExcludedStatuses.set([]);
  allFoldersSelected.set(false);
  errorText.set(null);
  if (next === "vcs") {
    exitBrowseState();
    // 已选文件夹则按选中范围加载；未选则展示空态引导，不自动全量扫描。
    if (selectedFolderIds().length > 0) loadVcs();
    return;
  }
  if (fromVcs) {
    // 从变更模式切回搜索：清掉浏览态；若此前单选了某个文件夹，直接进入它的目录浏览。
    browseSeq += 1;
    browseDirPath.set("");
    browseDirData.set(null);
    browseDirSelected.set("");
    browseDirLoading.set(false);
    clearBrowseChild();
    const picked = selectedFolderIds();
    if (picked.length === 1) {
      const folder = config()
        ?.groups.flatMap((g) => g.folders)
        .find((f) => f.id === picked[0]);
      if (folder) void loadBrowseDir(folder.path);
    }
  }
  // 文件名 ↔ 文本：保留当前范围与浏览目录，只退出搜索态（上方已清空搜索结果与搜索词）。
  // 没有浏览目录时回到默认视图：有选中范围则展示最近修改的文件。
  syncRecentView();
}

export function switchGroupMode(next: GroupMode) {
  groupMode.set(next);
  collapsed.set({});
}

export function switchViewMode(next: ViewMode) {
  if (viewMode() === next) return;
  viewMode.set(next);
}

export function toggleTreeCollapsed(key: string) {
  const cur = treeCollapsed();
  const next = { ...cur };
  if (next[key]) delete next[key];
  else next[key] = true;
  treeCollapsed.set(next);
}

export function expandAllTree() {
  treeCollapsed.set({});
}

export function collapseTree(keys: string[]) {
  const next: Record<string, boolean> = {};
  for (const k of keys) next[k] = true;
  treeCollapsed.set(next);
}

export function toggleSection(key: string) {
  const cur = collapsed();
  const next = { ...cur };
  if (next[key]) delete next[key];
  else next[key] = true;
  collapsed.set(next);
}

export function collapseAll(keys: string[]) {
  const next: Record<string, boolean> = {};
  for (const k of keys) next[k] = true;
  collapsed.set(next);
}

export function expandAll() {
  collapsed.set({});
}

// ---- 左侧栏分组折叠 -------------------------------------------------------

/** 某个分组当前是否折叠（缺省展开）。 */
export function isGroupCollapsed(groupId: string): boolean {
  return !!collapsedGroups()[groupId];
}

/** 折叠 / 展开一个分组卡片。 */
export function toggleGroupCollapsed(groupId: string) {
  const next = { ...collapsedGroups() };
  if (next[groupId]) delete next[groupId];
  else next[groupId] = true;
  collapsedGroups.set(next);
}

/** 折叠全部给定分组。 */
export function collapseAllGroups(ids: string[]) {
  const next: Record<string, boolean> = {};
  for (const id of ids) next[id] = true;
  collapsedGroups.set(next);
}

/** 展开全部（清空折叠记录）。 */
export function expandAllGroups() {
  collapsedGroups.set({});
}

// ---- 拖入绑定 / 仓库层级发现 ---------------------------------------------

/** 收集一棵发现树里的全部节点（含各级子节点），用于默认勾选与数量统计。 */
function flattenRepoTree(node: RepoNode, out: RepoNode[] = []): RepoNode[] {
  out.push(node);
  for (const child of node.children) flattenRepoTree(child, out);
  return out;
}

function allRepoTrees(trees: RepoNode[]): RepoNode[] {
  const out: RepoNode[] = [];
  for (const tree of trees) flattenRepoTree(tree, out);
  return out;
}

function reportAddOutcome(out: AddOutcome, noun = "文件夹") {
  applyConfig(out.config);
  const parts: string[] = [];
  if (out.added.length) parts.push(`已绑定 ${out.added.length} 个${noun}到「${out.groupName}」`);
  if (out.duplicates.length) parts.push(`跳过 ${out.duplicates.length} 个重复项`);
  if (out.invalid.length) parts.push(`拒绝 ${out.invalid.length} 个非文件夹项`);
  if (out.invalid.length > 0) {
    alert(
      "有内容不是有效文件夹",
      `只能绑定真实存在的文件夹。以下项已被忽略：\n${out.invalid.join("\n")}`,
    );
  }
  if (out.added.length) {
    toast(parts.join("，"));
    if (mode() === "vcs") {
      loadVcs();
    } else {
      const q = query().trim();
      if (q) runSearch();
    }
  } else if (out.duplicates.length && out.invalid.length === 0) {
    toast(parts.join("，"));
  }
}

/**
 * 加入文件夹的入口（拖入 / 手动添加共用）。
 *
 * 先扫描其中的 git / svn 仓库（含最底层嵌套仓库）。发现仓库时弹出层级选择框，
 * 让用户勾选要绑定的层级；没有发现仓库时回退到旧的「直接绑定该文件夹」行为。
 */
export async function bindPaths(uris: string[], groupId: string) {
  if (!uris || uris.length === 0) {
    alert("没有接收到文件夹", "拖入的内容不是本地文件夹，请从资源管理器拖一个文件夹进来。");
    return;
  }
  try {
    const disc = await Valise.discoverRepos(uris);
    if (disc.repoCount > 0) {
      const cfg = config();
      const groupName =
        cfg?.groups.find((g) => g.id === groupId)?.name ?? cfg?.groups[0]?.name ?? "默认";
      const all = allRepoTrees(disc.trees);
      // 勾选态与展开态先于 repoPick 落位：弹窗首帧就是「全选 + 展开」，
      // 且这三个信号各管一段，勾选/折叠都不会让 repoPick 换引用（否则弹窗会重建、动画重播）。
      repoChecked.set(all.map((n) => n.id));
      repoExpanded.set(all.filter((n) => n.children.length > 0).map((n) => n.id));
      repoPick.set({
        groupId,
        groupName,
        trees: disc.trees,
        invalid: disc.invalid,
        truncated: disc.truncated,
      });
      return;
    }
    // 没发现项目 / 仓库：保持旧行为，把路径本身作为普通固定文件夹绑定。
    const out = await Valise.addFolders(uris, groupId);
    reportAddOutcome(out);
  } catch (e) {
    alert("加入文件夹失败", errText(e));
  }
}

/** 选择文件夹对话框的起始目录：优先该组第一个仍存在的固定文件夹，没有则留空（系统默认位置）。 */
function pickerStartDir(groupId: string): string {
  const g = config()?.groups.find((x) => x.id === groupId);
  return g?.folders.find((f) => f.exists)?.path ?? "";
}

/**
 * 打开系统「选择文件夹」对话框，把选中的文件夹绑定到指定分组。
 *
 * 取消时什么都不做；选中后复用 `bindPaths`（先识别仓库，需要时弹层级选择），
 * 与拖入 / 手动添加走同一条校验与落盘链路。
 */
export async function pickFoldersInto(groupId: string) {
  try {
    const r = await Valise.pickFolders(pickerStartDir(groupId));
    if (r.cancelled || r.paths.length === 0) return;
    await bindPaths(r.paths, groupId);
  } catch (e) {
    alert("选择文件夹失败", errText(e));
  }
}

/** 切换一个仓库节点的勾选态；勾选父级会把其所有后代一并勾上，取消父级一并取消后代。 */
export function toggleRepoNode(id: string) {
  const st = repoPick();
  if (!st) return;
  const all = allRepoTrees(st.trees);
  const target = all.find((n) => n.id === id);
  if (!target) return;
  const affected = new Set(flattenRepoTree(target).map((n) => n.id));
  const checked = new Set(repoChecked());
  const willCheck = !checked.has(id);
  for (const nid of affected) {
    if (willCheck) checked.add(nid);
    else checked.delete(nid);
  }
  // 只动 repoChecked：不碰 repoPick，弹窗就不会重建（否则每点一下都重播弹出动画）。
  repoChecked.set([...checked]);
}

/** 用当前勾选的仓库节点替换目标分组的绑定（层级元数据随节点一起保存）。 */
export async function commitRepoPick() {
  const st = repoPick();
  if (!st) return;
  const checked = new Set(repoChecked());
  const chosen = allRepoTrees(st.trees).filter((n) => checked.has(n.id));
  if (chosen.length === 0) {
    toast("请至少勾选一个仓库", "error");
    return;
  }
  try {
    const out = await Valise.addRepos(chosen, st.groupId);
    repoPick.set(null);
    repoChecked.set([]);
    repoExpanded.set([]);
    reportAddOutcome(out, "仓库");
  } catch (e) {
    alert("绑定仓库失败", errText(e));
  }
}

export function cancelRepoPick() {
  repoPick.set(null);
  repoChecked.set([]);
  repoExpanded.set([]);
}

/** 层级选择弹窗里的一行：节点 + 树前缀 + 是否有子节点 / 是否展开。 */
export interface RepoFlatNode {
  node: RepoNode;
  depth: number;
  /** `├─` / `└─` 拼出的树状前缀（顶层为空串）。 */
  prefix: string;
  hasChildren: boolean;
  expanded: boolean;
}

/** 把发现树压平成可见行（折叠的子树不出现），并带上树状前缀。 */
export const repoFlatNodes = computed<RepoFlatNode[]>(() => {
  const st = repoPick();
  if (!st) return [];
  const expanded = new Set(repoExpanded());
  const rows: { node: RepoNode; depth: number; hasChildren: boolean; expanded: boolean }[] = [];
  const walk = (node: RepoNode, depth: number) => {
    const hasChildren = node.children.length > 0;
    const open = expanded.has(node.id);
    rows.push({ node, depth, hasChildren, expanded: open });
    if (!hasChildren || !open) return;
    for (const child of node.children) walk(child, depth + 1);
  };
  for (const tree of st.trees) walk(tree, 0);

  const prefixes = treePrefixes(rows, (r) => r.depth);
  return rows.map((r, i) => ({ ...r, prefix: prefixes[i] }));
});

/** 展开 / 收起一个节点的子树（只影响展示）。 */
export function toggleRepoExpand(id: string) {
  const cur = repoExpanded();
  repoExpanded.set(cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]);
}

/** 分组内固定文件夹的一行（树状展示用）。 */
export interface FolderTreeRow {
  folder: FolderEntry;
  /** `├─` / `└─` 拼出的树状前缀（顶层为空串）。 */
  prefix: string;
  hasChildren: boolean;
}

/** 路径 `child` 是否位于目录 `parent` 之内（Windows 不区分大小写）。 */
function insidePath(child: string, parent: string): boolean {
  const c = child.replace(/\//g, "\\").toLowerCase();
  const p = parent.replace(/\//g, "\\").toLowerCase().replace(/\\+$/, "");
  return c.startsWith(`${p}\\`);
}

/**
 * 把一个分组里的固定文件夹排成树状行。
 *
 * 层级信息来自绑定仓库时落盘的 `depth`（节点之间的嵌套层数），顺序是发现时的
 * 前序顺序，所以直接按 depth 算前缀即可；「有没有子节点」按路径包含关系判断，
 * 与 `depth` 是否连续无关，避免手工绑定的平铺文件夹被误判成有子级。
 */
export function folderTreeRows(group: Group): FolderTreeRow[] {
  const folders = group.folders;
  const hasChildren = folders.map((f) =>
    folders.some((o) => o !== f && insidePath(o.path, f.path)),
  );
  const prefixes = treePrefixes(folders, (f) => Math.min(f.depth, 8));
  return folders.map((f, i) => ({ folder: f, prefix: prefixes[i], hasChildren: hasChildren[i] }));
}

export function repoCheckedCount(): number {
  return repoChecked().length;
}

export function selectAllRepos() {
  const st = repoPick();
  if (!st) return;
  repoChecked.set(allRepoTrees(st.trees).map((n) => n.id));
}

export function clearRepoSelection() {
  if (!repoPick()) return;
  repoChecked.set([]);
}

// ---- 分组 / 文件夹维护 ---------------------------------------------------

export async function toggleGroupActive(groupId: string) {
  const cfg = config();
  if (!cfg) return;
  const has = cfg.activeGroups.includes(groupId);
  let next: string[];
  if (has) {
    if (cfg.activeGroups.length <= 1) {
      toast("至少保留一个生效分组", "error");
      return;
    }
    next = cfg.activeGroups.filter((id) => id !== groupId);
  } else {
    next = [...cfg.activeGroups, groupId];
  }
  try {
    applyConfig(await Valise.setActiveGroups(next));
    reloadVcsIfActive();
  } catch (e) {
    toast(errText(e), "error");
  }
}

export async function activateAllGroups() {
  const cfg = config();
  if (!cfg) return;
  try {
    applyConfig(await Valise.setActiveGroups(cfg.groups.map((g) => g.id)));
    reloadVcsIfActive();
  } catch (e) {
    toast(errText(e), "error");
  }
}

export async function createGroup(name: string) {
  try {
    applyConfig(await Valise.createGroup(name));
    toast(`已创建分组「${name}」`);
  } catch (e) {
    alert("新建分组失败", errText(e));
  }
}

export async function renameGroup(groupId: string, name: string) {
  try {
    applyConfig(await Valise.renameGroup(groupId, name));
    toast("分组已重命名");
    reloadVcsIfActive();
  } catch (e) {
    alert("重命名失败", errText(e));
  }
}

export async function deleteGroup(groupId: string) {
  try {
    applyConfig(await Valise.deleteGroup(groupId));
    toast("分组已删除");
    reloadVcsIfActive();
  } catch (e) {
    alert("删除分组失败", errText(e));
  }
}

export async function renameFolder(folderId: string, name: string) {
  try {
    applyConfig(await Valise.renameFolder(folderId, name));
    toast("文件夹已重命名");
    reloadVcsIfActive();
  } catch (e) {
    alert("重命名失败", errText(e));
  }
}

/** 设置 / 清除文件夹的侧栏别名（空字符串恢复原名展示，不改原名）。 */
export async function setFolderAlias(folderId: string, alias: string) {
  try {
    applyConfig(await Valise.setFolderAlias(folderId, alias));
    toast(alias.trim() ? "别名已设置" : "已清除别名");
  } catch (e) {
    toast(errText(e), "error");
  }
}

async function dropFolderBinding(folderId: string) {
  applyConfig(await Valise.removeFolder(folderId));
  reloadVcsIfActive();
}

export async function removeFolder(folderId: string) {
  try {
    await dropFolderBinding(folderId);
    toast("已移除该文件夹");
  } catch (e) {
    alert("移除失败", errText(e));
  }
}

export async function moveFolder(folderId: string, groupId: string) {
  try {
    applyConfig(await Valise.moveFolder(folderId, groupId));
    toast("已移动到新分组");
    reloadVcsIfActive();
  } catch (e) {
    alert("移动失败", errText(e));
  }
}

/**
 * 按给定顺序重排一个分组内的文件夹（拖拽结束调用）。
 * `folderIds` 必须是该组全部文件夹的新顺序；顺序没变就不写盘。
 */
export async function reorderFolders(groupId: string, folderIds: string[]) {
  const current = config()?.groups.find((g) => g.id === groupId)?.folders.map((f) => f.id) ?? [];
  if (
    current.length === folderIds.length &&
    current.every((id, i) => id === folderIds[i])
  ) {
    return;
  }
  try {
    applyConfig(await Valise.reorderFolders(groupId, folderIds));
    reloadVcsIfActive();
  } catch (e) {
    toast(errText(e), "error");
  }
}

export async function saveSettings(settings: Settings) {
  try {
    applyConfig(await Valise.updateSettings(settings));
    const st = await Valise.detectTools();
    tools.set(st);
    applyDefaultView(settings.defaultView);
    const targetMode = normalizeDefaultMode(settings.defaultMode);
    const modeChanged = targetMode !== mode();
    if (modeChanged) {
      if (targetMode === "vcs") vcsTab.set("worktree");
      switchMode(targetMode);
    } else {
      reloadVcsIfActive();
    }
    toast("设置已保存");
    showSettings.set(false);
  } catch (e) {
    alert("保存设置失败", errText(e));
  }
}

export async function saveMenus(menus: CustomMenu[]) {
  try {
    applyConfig(await Valise.saveMenus(menus));
    toast("右键菜单已保存");
    showSettings.set(false);
  } catch (e) {
    alert("保存菜单失败", errText(e));
  }
}

/** 重新探测全局 Agent（桌面协议 + 命令行 Agent + 自定义 Agent）。 */
export async function refreshAgents() {
  try {
    agents.set(await Valise.listAgents());
  } catch {
    agents.set([]);
  }
}

/** 保存自定义 Agent 列表并刷新探测结果。 */
export async function saveAgents(list: CustomAgent[]) {
  try {
    applyConfig(await Valise.saveAgents(list));
    await refreshAgents();
    toast("Agent 已保存");
    showSettings.set(false);
  } catch (e) {
    alert("保存 Agent 失败", errText(e));
  }
}

// ---- 变更模式（git / svn） -------------------------------------------------

// 并发请求的序号：快速切换页签 / 范围时丢弃过期结果，避免旧响应覆盖新列表或新 diff。
let vcsRequestSeq = 0;
let vcsDiffRequestSeq = 0;

/** 清空变更模式的数据并回到空态引导（未选择范围时使用）。 */
function resetVcsScope() {
  vcsRequestSeq += 1;
  vcsDiffRequestSeq += 1;
  vcsLoading.set(false);
  vcsDiffLoading.set(false);
  vcsStatus.set(null);
  vcsHistory.set(null);
  vcsSelected.set(null);
  vcsDiff.set(null);
  vcsExcludedStatuses.set([]);
  resetVcsCommitState();
  errorText.set(null);
}

/** 清空提交勾选与弹窗状态（切换范围 / 页签时调用）。 */
function resetVcsCommitState() {
  vcsCommitSeen = new Set();
  vcsCommitSelection.set([]);
  commitOpen.set(false);
  commitSubject.set("");
  commitBody.set("");
  commitError.set("");
  commitBusy.set(false);
}

/** 上一次工作区状态里出现过的可提交 key，用来识别新出现的变更并默认勾选。 */
let vcsCommitSeen: Set<string> = new Set();

/** 工作区状态刷新后同步提交勾选：首次默认全选可提交项；之后保留已勾选项、新出现的默认勾选、移除已不存在的。 */
function syncVcsCommitSelection(res: VcsStatusResult) {
  const keys = res.changes.filter(isCommittable).map(commitKey);
  const prev = vcsCommitSelection();
  const initialized = vcsCommitSeen.size > 0 || prev.length > 0;
  if (!initialized) {
    vcsCommitSelection.set(keys);
  } else {
    const prevSet = new Set(prev);
    vcsCommitSelection.set(keys.filter((k) => prevSet.has(k) || !vcsCommitSeen.has(k)));
  }
  vcsCommitSeen = new Set(keys);
}

/** 工作区页里第一个可见的变更（用于加载后自动选中并展示 diff）。 */
function firstVisibleChange(
  res: VcsStatusResult,
  filter: string,
  excluded: readonly string[] = [],
): VcsChange | null {
  return filterChanges(res.changes, filter, excluded)[0] ?? null;
}

/** 历史页里第一条可见提交的第一个文件。 */
function firstHistoryChange(res: VcsHistoryResult, filter: string): VcsChange | null {
  const commits = filterCommits(res.commits, filter);
  for (const c of commits) {
    if (c.files && c.files.length > 0) return c.files[0];
  }
  return null;
}

/**
 * 读取当前子页的数据：工作区状态（`git status` / `svn status`）或最近提交历史。
 * 加载完成后自动选中第一个文件，右侧立刻展示它的 diff。
 */
export async function loadVcs() {
  const cfg = config();
  if (!cfg) return;
  // 默认不扫描全部：未选文件夹且未显式点「查看全部」时保持空态引导，不发任何请求。
  if (!vcsScopeReady()) {
    resetVcsScope();
    return;
  }
  if (cfg.groups.every((g) => g.folders.length === 0)) {
    alert("还没有固定文件夹", "先把常用文件夹加入左侧的分组，再查看变更。");
    return;
  }
  const ids = allFoldersSelected() ? cfg.groups.map((g) => g.id) : cfg.activeGroups;
  const folderIds = selectedFolderIds();
  const tab = vcsTab();
  const filter = query().trim();
  const seq = ++vcsRequestSeq;
  vcsLoading.set(true);
  errorText.set(null);
  vcsSelected.set(null);
  vcsDiff.set(null);
  vcsDiffLoading.set(false);
  treeCollapsed.set({});
  try {
    if (tab === "worktree") {
      const r = await Valise.vcsStatus(ids, folderIds);
      if (seq !== vcsRequestSeq) return;
      vcsStatus.set(r);
      vcsHistory.set(null);
      vcsCollapsedCommits.set({});
      syncVcsCommitSelection(r);
      const first = firstVisibleChange(r, filter, vcsExcludedStatuses());
      if (first) selectVcsChange(first);
    } else {
      const r = await Valise.vcsHistory(ids, folderIds, vcsHistoryLimit());
      if (seq !== vcsRequestSeq) return;
      vcsHistory.set(r);
      vcsStatus.set(null);
      vcsCollapsedCommits.set({});
      resetVcsCommitState();
      const first = firstHistoryChange(r, filter);
      if (first) selectVcsChange(first);
    }
  } catch (e) {
    if (seq !== vcsRequestSeq) return;
    const msg = errText(e);
    errorText.set(msg);
    alert("读取变更失败", msg);
  } finally {
    if (seq === vcsRequestSeq) vcsLoading.set(false);
  }
}

export function refreshVcs() {
  loadVcs();
}

/** 取消进行中的变更读取 / diff 读取：立即恢复界面，丢弃稍后返回的旧结果。 */
export function cancelVcs() {
  vcsRequestSeq += 1;
  vcsDiffRequestSeq += 1;
  vcsLoading.set(false);
  vcsDiffLoading.set(false);
  toast("已取消");
}

export function switchVcsTab(next: VcsTab) {
  if (vcsTab() === next) return;
  vcsTab.set(next);
  vcsSelected.set(null);
  vcsDiff.set(null);
  vcsExcludedStatuses.set([]);
  resetVcsCommitState();
  loadVcs();
}

export function setVcsLimit(n: number) {
  if (vcsHistoryLimit() === n) return;
  vcsHistoryLimit.set(n);
  if (vcsTab() === "history") loadVcs();
}

export function toggleVcsCommit(id: string) {
  const cur = vcsCollapsedCommits();
  const next = { ...cur };
  if (next[id]) delete next[id];
  else next[id] = true;
  vcsCollapsedCommits.set(next);
}

export function expandAllVcsCommits() {
  vcsCollapsedCommits.set({});
}

export function collapseAllVcsCommits(ids: string[]) {
  const next: Record<string, boolean> = {};
  for (const id of ids) next[id] = true;
  vcsCollapsedCommits.set(next);
}

/** 某个状态标签当前是否处于选中（未反选）状态。 */
export function isVcsStatusActive(status: string): boolean {
  return !vcsExcludedStatuses().includes(status);
}

/** 状态筛选变化后，若当前选中的文件被隐藏，就自动改选第一个可见项（没有可见项则清空 diff）。 */
function syncVcsSelectionWithFilter() {
  if (vcsTab() !== "worktree") return;
  const res = vcsStatus();
  if (!res) return;
  const visible = filterChanges(res.changes, query(), vcsExcludedStatuses());
  const sel = vcsSelected();
  if (sel && visible.some((c) => isVcsSelected(c))) return;
  const first = visible[0] ?? null;
  if (first) {
    selectVcsChange(first);
    return;
  }
  vcsSelected.set(null);
  vcsDiff.set(null);
  vcsDiffRequestSeq += 1;
  vcsDiffLoading.set(false);
}

/** 点击工作区状态标签：默认全选，点一下反选（排除该状态），再点恢复。 */
export function toggleVcsStatus(status: string) {
  const cur = vcsExcludedStatuses();
  const next = cur.includes(status) ? cur.filter((s) => s !== status) : [...cur, status];
  vcsExcludedStatuses.set(next);
  syncVcsSelectionWithFilter();
}

/** 恢复全选（清空所有状态反选）。 */
export function clearVcsStatusFilter() {
  if (vcsExcludedStatuses().length === 0) return;
  vcsExcludedStatuses.set([]);
  syncVcsSelectionWithFilter();
}

/** 选中一个变更文件并加载它的 diff（工作区改动 / 某次提交里的改动）。 */
export async function selectVcsChange(change: VcsChange) {
  vcsSelected.set(change);
  const seq = ++vcsDiffRequestSeq;
  vcsDiff.set(null);
  vcsDiffLoading.set(true);
  try {
    const scope = change.commitId ? "commit" : "worktree";
    const r = await Valise.vcsDiff(
      change.repoKind,
      change.repoRoot,
      change.path,
      scope,
      change.commitId || "",
      change.oldPath || "",
    );
    if (seq !== vcsDiffRequestSeq) return;
    vcsDiff.set(r);
  } catch (e) {
    if (seq !== vcsDiffRequestSeq) return;
    vcsDiff.set({
      text: "",
      binary: false,
      empty: true,
      truncated: false,
      message: errText(e),
      command: "",
    });
  } finally {
    if (seq === vcsDiffRequestSeq) vcsDiffLoading.set(false);
  }
}

/** 双击 / 右键「打开」：按配置的程序打开文件。 */
export async function openVcsChange(change: VcsChange) {
  await openPath(change.path);
}

/** 工作区页当前可见（经过筛选）的变更分组。 */
export const vcsChangeSections = computed(() =>
  buildChangeSections(vcsStatus()?.changes ?? [], query(), vcsExcludedStatuses()),
);

/** 历史页当前可见（经过筛选）的提交列表。 */
export const vcsVisibleCommits = computed(() =>
  filterCommits(vcsHistory()?.commits ?? [], query()),
);

/** 工作区页每个仓库分组及其对应的树状行。 */
export const vcsWorktreeSections = computed(() =>
  vcsChangeSections().map((s) => ({
    ...s,
    treeRows: buildChangeTree(s.changes, treeCollapsed(), s.key),
  })),
);

/** 历史页每条提交及其文件列表对应的树状行。 */
export const vcsHistoryViews = computed(() =>
  vcsVisibleCommits().map((c) => ({
    commit: c,
    treeRows: buildChangeTree(c.files ?? [], treeCollapsed(), `c:${c.id}`),
  })),
);

/** 当前变更视图里所有可折叠树节点的 key（「全收起」用）。 */
export const vcsTreeCollapsibleKeys = computed<string[]>(() => {
  if (vcsTab() === "worktree") {
    return vcsChangeSections().flatMap((s) =>
      buildChangeTree(s.changes, {}, s.key)
        .filter((r) => r.hasChildren)
        .map((r) => r.key),
    );
  }
  return vcsVisibleCommits().flatMap((c) =>
    buildChangeTree(c.files ?? [], {}, `c:${c.id}`)
      .filter((r) => r.hasChildren)
      .map((r) => r.key),
  );
});

/** 当前 diff 拆成带类型的行，供界面着色渲染。 */
export const vcsDiffLines = computed(() => parseDiffLines(vcsDiff()?.text ?? ""));

/** 当前 diff 的新增 / 删除行数。 */
export const vcsDiffStat = computed(() => diffStats(vcsDiff()?.text ?? ""));

/** 工作区变更按状态码汇总（修改 3 · 新增 1 …）。 */
export const vcsSummary = computed(() => statusSummary(vcsStatus()?.changes ?? []));

/** 当前选中的变更是否就是这一条（按提交 + 路径比较）。 */
export function isVcsSelected(change: VcsChange): boolean {
  const sel = vcsSelected();
  if (!sel) return false;
  return (
    (sel.commitId || "") === (change.commitId || "") &&
    sel.path.toLowerCase() === change.path.toLowerCase()
  );
}

// ---- 文本替换（仅文本搜索模式） --------------------------------------------

/** 当前搜索范围对应的 groupIds / folderIds（与 runSearch 保持一致）。 */
function replaceScopeIds(): { groupIds: string[]; folderIds: string[] } | null {
  const cfg = config();
  if (!cfg) return null;
  return {
    groupIds: allFoldersSelected() ? cfg.groups.map((g) => g.id) : cfg.activeGroups,
    folderIds: selectedFolderIds(),
  };
}

/** 切换文本模式替换栏的展开状态。 */
export function toggleReplaceBar() {
  if (mode() !== "text") return;
  replaceOpen.set(!replaceOpen());
}

/** 替换全部：先预检统计命中文件与次数，确认后写盘并刷新结果与预览。 */
export async function askReplaceAll() {
  if (mode() !== "text" || replacing()) return;
  const q = query().trim();
  if (!q) {
    toast("请先输入要搜索的内容", "error");
    return;
  }
  const next = replaceText();
  if (q === next) {
    toast("替换内容与原内容相同", "error");
    return;
  }
  const scope = replaceScopeIds();
  if (!scope) return;
  replacing.set(true);
  try {
    const plan = await Valise.replaceText(q, next, scope.groupIds, scope.folderIds, true);
    if (plan.replacements === 0) {
      toast(`没有找到可替换的「${q}」`);
      return;
    }
    const action = next === "" ? "删除" : `替换为「${next}」`;
    const warn = plan.warnings.length > 0 ? `\n注意：${plan.warnings[0]}` : "";
    askConfirm(
      "替换全部",
      `将在 ${plan.files.length} 个文件中把「${q}」${action}，共 ${plan.replacements} 处。\n此操作会直接修改磁盘文件且不可撤销，建议先提交或备份。${warn}`,
      "全部替换",
      () => {
        void applyReplaceAll(q, next);
      },
    );
  } catch (e) {
    alert("替换失败", errText(e));
  } finally {
    replacing.set(false);
  }
}

/** 执行文本替换，并按磁盘最新内容刷新搜索结果与当前预览。 */
async function applyReplaceAll(q: string, next: string) {
  const scope = replaceScopeIds();
  if (!scope) return;
  replacing.set(true);
  try {
    const r = await Valise.replaceText(q, next, scope.groupIds, scope.folderIds, false);
    if (r.replacements === 0) {
      toast(`没有找到可替换的「${q}」`);
    } else {
      toast(`已替换 ${r.replacements} 处，修改 ${r.filesChanged} 个文件`);
    }
    if (r.warnings.length > 0) {
      alert(r.replacements > 0 ? "部分文件未替换" : "替换失败", r.warnings.join("\n"));
    }
    await refreshCurrentList();
  } catch (e) {
    alert("替换失败", errText(e));
  } finally {
    replacing.set(false);
  }
}

// ---- 文件操作（重命名 / 删除到回收站） ------------------------------------

/** 打开「重命名」输入框（标题、所在目录 label、当前文件名预填）。 */
export function askRename(path: string, name: string) {
  const dir = parentPath(path) ?? "";
  askText("重命名", dir, name, (v) => {
    void renamePathAction(path, v);
  }, "重命名");
}

/** 执行重命名：同名无变化直接返回；非法字符前端先拦一层（后端同样校验）。 */
export async function renamePathAction(path: string, newName: string) {
  const name = newName.trim();
  const current = fileNameOf(path);
  if (name.toLowerCase() === current.toLowerCase()) return;
  const invalid = validateFileName(name);
  if (invalid) {
    toast(invalid, "error");
    return;
  }
  try {
    const newPath = await Valise.renamePath(path, name);
    applyRenamed(path, newPath, name);
    await refreshCurrentList();
    toast(`已重命名：${name}`);
  } catch (e) {
    toast(errText(e), "error");
  }
}

function applyRenamed(oldPath: string, newPath: string, newName: string) {
  const k = oldPath.toLowerCase();
  const ext = extOf(newName);
  const fr = fileResult();
  if (fr) {
    fileResult.set({
      ...fr,
      hits: fr.hits.map((h) =>
        h.path.toLowerCase() === k ? { ...h, path: newPath, name: newName, ext } : h,
      ),
    });
  }
  const tr = textResult();
  if (tr) {
    textResult.set({
      ...tr,
      hits: tr.hits.map((h) =>
        h.path.toLowerCase() === k ? { ...h, path: newPath, name: newName, ext } : h,
      ),
    });
  }
  const rec = recentResult();
  if (rec) {
    recentResult.set({
      ...rec,
      hits: rec.hits.map((h) =>
        h.path.toLowerCase() === k ? { ...h, path: newPath, name: newName, ext } : h,
      ),
    });
  }
  const remap = (key: string) => (key.includes(oldPath) ? key.split(oldPath).join(newPath) : key);
  selectedKeys.set(selectedKeys().map(remap));
  const anchor = resultSelectionAnchor();
  if (anchor) resultSelectionAnchor.set(remap(anchor));
  const t = previewTarget();
  if (t && t.path.toLowerCase() === k) {
    previewTarget.set({ ...t, path: newPath, name: newName, ext });
    const d = previewData();
    if (d) previewData.set({ ...d, path: newPath, name: newName, ext });
  }
  const renameEntry = (entry: DirEntry) =>
    entry.path.toLowerCase() === k ? { ...entry, path: newPath, name: newName } : entry;
  browseDirData.set(mapDirEntries(browseDirData(), renameEntry));
  browseChildData.set(mapDirEntries(browseChildData(), renameEntry));
  const p = previewData();
  if (p) previewData.set(mapDirEntries(p, renameEntry));
  if (browseDirPath().toLowerCase() === k) browseDirPath.set(newPath);
  if (browseDirSelected().toLowerCase() === k) browseDirSelected.set(newPath);
  const cd = browseChildData();
  if (cd?.path.toLowerCase() === k) browseChildData.set({ ...cd, path: newPath, name: newName });
}

/** 删除前确认（文案含文件名）。`onDone` 只在删除成功后调用。 */
export function askTrashPath(path: string, name?: string, onDone?: (path: string) => void) {
  const label = name || fileNameOf(path);
  askConfirm(
    "删除到回收站",
    `确定要把「${label}」移到回收站吗？\n${path}`,
    "删除",
    () => {
      void trashPath(path, label, onDone);
    },
  );
}

/** 侧栏文件夹：删除磁盘目录成功后，再把它从配置里解绑。 */
export function askTrashFolder(folderId: string, path: string, name?: string) {
  askTrashPath(path, name, () => {
    void dropFolderBinding(folderId).catch((e) => alert("移除绑定失败", errText(e)));
  });
}

/** 移到回收站并从结果列表 / 目录列表移除；若预览的正是它则关闭预览。 */
export async function trashPath(path: string, name?: string, onDone?: (path: string) => void) {
  const label = name || fileNameOf(path);
  try {
    await Valise.deleteToTrash(path);
    applyTrashed(path);
    onDone?.(path);
    await refreshCurrentList();
    toast(`已移到回收站：${label}`);
  } catch (e) {
    alert("删除失败", errText(e));
  }
}

/** 目录列表条目改名 / 移除；没有变化时保留原引用。 */
function mapDirEntries(
  preview: FilePreview | null,
  fn: (entry: DirEntry) => DirEntry | null,
): FilePreview | null {
  if (!preview?.entries?.length) return preview;
  const entries: DirEntry[] = [];
  let changed = false;
  for (const entry of preview.entries) {
    const next = fn(entry);
    if (!next) {
      changed = true;
    } else {
      if (next !== entry) changed = true;
      entries.push(next);
    }
  }
  return changed ? { ...preview, entries } : preview;
}

function applyTrashed(path: string) {
  const k = path.toLowerCase();
  const drop = (entry: DirEntry) => (entry.path.toLowerCase() === k ? null : entry);
  // 正在浏览的就是被删目录时直接退出浏览态，避免留下读不到的空列表。
  if (browseDirPath().toLowerCase() === k) exitBrowseState();
  if (browseChildData()?.path.toLowerCase() === k) clearBrowseChild();
  if (browseDirSelected().toLowerCase() === k) browseDirSelected.set("");
  browseDirData.set(mapDirEntries(browseDirData(), drop));
  browseChildData.set(mapDirEntries(browseChildData(), drop));
  const p = previewData();
  if (p) previewData.set(mapDirEntries(p, drop));
  if (previewTarget()?.path.toLowerCase() === k) closePreview();
  const fr = fileResult();
  if (fr) fileResult.set({ ...fr, hits: fr.hits.filter((h) => h.path.toLowerCase() !== k) });
  const tr = textResult();
  if (tr) textResult.set({ ...tr, hits: tr.hits.filter((h) => h.path.toLowerCase() !== k) });
  const rec = recentResult();
  if (rec) recentResult.set({ ...rec, hits: rec.hits.filter((h) => h.path.toLowerCase() !== k) });
  selectedKeys.set(selectedKeys().filter((key) => !key.toLowerCase().includes(k)));
}

/** 复制任意文本到剪贴板（「复制提交 ID」等）。 */
export async function copyText(text: string, label = "已复制") {
  try {
    const r = await Clipboard.writeText(text);
    if (r === "failed") toast("复制失败", "error");
    else toast(label);
  } catch (e) {
    alert("复制失败", errText(e));
  }
}

// ---- 远程仓库地址（复制仓库 / 文件地址、浏览器打开） ------------------------

type RemoteLinkInfo = import("valise-native").RemoteLinkInfo;

/** 远程地址短期缓存：同一路径在 60 秒内不重复跑 git/svn。 */
const remoteLinkCache = new Map<string, { at: number; info: RemoteLinkInfo }>();

/** 解析某个本地路径的远程仓库地址，带短期缓存。 */
async function resolveRemoteLink(path: string, isDir: boolean): Promise<RemoteLinkInfo> {
  const key = `${isDir ? "d" : "f"}|${path.toLowerCase()}`;
  const hit = remoteLinkCache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.info;
  const info = await Valise.remoteLink(path, isDir);
  remoteLinkCache.set(key, { at: Date.now(), info });
  return info;
}

/** 解析后执行远程动作；不可用时给出可读提示。 */
async function withRemoteLink(
  path: string,
  isDir: boolean,
  action: (info: RemoteLinkInfo) => void,
) {
  try {
    const info = await resolveRemoteLink(path, isDir);
    if (info.available) action(info);
    else toast(info.message || "当前路径没有可访问的远程仓库地址", "error");
  } catch (e) {
    alert("解析远程地址失败", errText(e));
  }
}

/** 复制远程仓库地址（仓库主页）。 */
export function copyRemoteRepoUrl(path: string, isDir: boolean) {
  void withRemoteLink(path, isDir, (info) => copyText(info.repoUrl, "已复制仓库地址"));
}

/** 复制远程文件 / 文件夹地址（blob / tree 链接）。 */
export function copyRemoteFileUrl(path: string, isDir: boolean) {
  void withRemoteLink(path, isDir, (info) => copyText(info.targetUrl, "已复制文件远程地址"));
}

/** 用系统默认浏览器打开远程文件 / 文件夹地址。 */
export async function openRemoteUrl(path: string, isDir: boolean) {
  await withRemoteLink(path, isDir, (info) => {
    void (async () => {
      try {
        const r = await Valise.openUrl(info.targetUrl);
        toast(r.message, r.ok ? "info" : "error");
      } catch (e) {
        alert("打开远程地址失败", errText(e));
      }
    })();
  });
}

// ---- 变更写操作（暂存 / 取消暂存 / 丢弃 / 删除 / 提交） ----------------------

/** 正在执行中的变更操作（用于 diff 头部按钮禁用与「暂存中…」文案）。 */
export const vcsActionBusy = signal<{ path: string; action: string } | null>(null);

/** 触发一个变更写操作：危险操作先弹确认框，其余直接执行。 */
export function handleVcsAction(
  change: VcsChange,
  item: VcsRowMenuItem,
  opts: { fromHeader?: boolean } = {},
) {
  if (item.destructive) {
    const confirmLabel =
      item.svnVerb === "delete"
        ? "删除"
        : item.svnVerb === "revert"
          ? "还原"
          : item.action === "delete"
            ? "删除"
            : "丢弃";
    askConfirm(item.confirmTitle || "确认操作", item.confirmBody, confirmLabel, () => {
      void executeVcsAction(change, item, opts);
    });
    return;
  }
  void executeVcsAction(change, item, opts);
}

export async function executeVcsAction(
  change: VcsChange,
  item: VcsRowMenuItem,
  opts: { fromHeader?: boolean } = {},
) {
  const busyAction =
    item.action === "discard" && item.svnVerb === "delete" ? "delete" : item.action;
  vcsActionBusy.set({ path: change.path, action: busyAction });
  try {
    if (item.action === "stage") {
      await Valise.vcsStage(change.repoKind, change.repoRoot, change.path);
    } else if (item.action === "unstage") {
      await Valise.vcsUnstage(change.repoKind, change.repoRoot, change.path);
    } else if (item.action === "discard") {
      await Valise.vcsDiscard(
        change.repoKind,
        change.repoRoot,
        change.path,
        change.oldPath || "",
        item.svnVerb || "revert",
      );
    } else if (item.action === "delete") {
      await Valise.deleteToTrash(change.path);
    }
    toast(`${item.label.replace(/…$/, "")}：${change.name}`);
    await refreshCurrentList();
  } catch (e) {
    const msg = errText(e);
    if (opts.fromHeader) toast(msg, "error");
    else alert("操作失败", msg);
  } finally {
    const busy = vcsActionBusy();
    if (busy && busy.path === change.path) vcsActionBusy.set(null);
  }
}

/** 提交弹窗里的一个仓库分组：该仓库的全部工作区变更与已勾选数量。 */
export interface CommitRepoGroup {
  key: string;
  repoKind: string;
  repoRoot: string;
  title: string;
  changes: VcsChange[];
  selectedCount: number;
}

/** 工作区页按仓库分组的提交清单（提交弹窗与计数共用；历史页为空）。 */
export const vcsCommitGroups = computed<CommitRepoGroup[]>(() => {
  const res = vcsStatus();
  if (!res || vcsTab() !== "worktree") return [];
  const sel = new Set(vcsCommitSelection());
  const map = new Map<string, CommitRepoGroup>();
  for (const c of res.changes) {
    const kind = String(c.repoKind || "").toLowerCase();
    const key = `${kind}:${String(c.repoRoot || "").toLowerCase()}`;
    let g = map.get(key);
    if (!g) {
      const repo = res.repos.find(
        (r) =>
          String(r.kind || "").toLowerCase() === kind &&
          String(r.repoRoot || "").toLowerCase() === String(c.repoRoot || "").toLowerCase(),
      );
      g = {
        key,
        repoKind: c.repoKind,
        repoRoot: c.repoRoot,
        title: repo?.rootName || fileNameOf(c.repoRoot),
        changes: [],
        selectedCount: 0,
      };
      map.set(key, g);
    }
    g.changes.push(c);
  }
  for (const g of map.values()) {
    g.selectedCount = g.changes.filter((c) => sel.has(commitKey(c)) && isCommittable(c)).length;
  }
  return Array.from(map.values());
});

/** 当前勾选待提交的文件总数（跨仓库）。 */
export const vcsCommitCount = computed(() =>
  vcsCommitGroups().reduce((n, g) => n + g.selectedCount, 0),
);

/** 该变更是否被勾选用于提交。 */
export function isVcsCommitSelected(change: VcsChange): boolean {
  return vcsCommitSelection().includes(commitKey(change));
}

/** 勾选 / 取消勾选一个变更用于提交（不可提交的 svn 未纳入版本控制文件忽略）。 */
export function setVcsCommitSelected(change: VcsChange, checked: boolean) {
  if (!isCommittable(change)) return;
  const key = commitKey(change);
  const cur = vcsCommitSelection();
  const has = cur.includes(key);
  if (checked === has) return;
  vcsCommitSelection.set(checked ? [...cur, key] : cur.filter((k) => k !== key));
}

export function toggleVcsCommitSelected(change: VcsChange) {
  setVcsCommitSelected(change, !isVcsCommitSelected(change));
}

/** 全选所有可提交的工作区变更。 */
export function selectAllVcsCommit() {
  const keys = (vcsStatus()?.changes ?? []).filter(isCommittable).map(commitKey);
  vcsCommitSelection.set(keys);
}

/** 清空提交勾选。 */
export function clearVcsCommitSelection() {
  vcsCommitSelection.set([]);
}

/** 在提交弹窗里切换某个仓库分组的全选 / 全不选。 */
export function setVcsCommitRepoSelected(repo: CommitRepoGroup, checked: boolean) {
  const keys = new Set(repo.changes.filter(isCommittable).map(commitKey));
  const rest = vcsCommitSelection().filter((k) => !keys.has(k));
  vcsCommitSelection.set(checked ? [...rest, ...keys] : rest);
}

/** 推送进行中（按钮禁用 / 提示）。 */
export const vcsPushBusy = signal(false);

/** 当前范围可推送的 git 仓库（svn 提交即上传，不需要单独推送）。 */
export const vcsPushRepos = computed<VcsRepoInfo[]>(() => {
  if (vcsTab() !== "worktree") return [];
  return (vcsStatus()?.repos ?? []).filter((r) => String(r.kind || "").toLowerCase() === "git");
});

/** 推送当前范围内的 git 仓库：有上游走 `git push`，无上游且有 origin 时自动 `push -u origin <branch>`。 */
export async function pushVcs() {
  if (vcsPushBusy()) return;
  const repos = vcsPushRepos();
  if (repos.length === 0) {
    toast("当前范围没有可推送的 git 仓库", "error");
    return;
  }
  vcsPushBusy.set(true);
  try {
    const msgs: string[] = [];
    for (const repo of repos) {
      const r = await Valise.vcsPush("git", repo.repoRoot);
      msgs.push(
        repos.length > 1 ? `${repo.rootName || fileNameOf(repo.repoRoot)}：${r.message}` : r.message,
      );
    }
    toast(msgs.join("；"));
  } catch (e) {
    alert("推送失败", errText(e));
  } finally {
    vcsPushBusy.set(false);
  }
}

/** 打开提交弹窗（先清空上一轮的说明草稿与错误）。 */
export function openCommitDialog() {
  if (vcsTab() !== "worktree") return;
  if (vcsCommitCount() <= 0) {
    toast("请先勾选要提交的文件", "error");
    return;
  }
  commitSubject.set("");
  commitBody.set("");
  commitError.set("");
  commitBusy.set(false);
  commitOpen.set(true);
}

export function closeCommitDialog() {
  if (commitBusy()) return;
  commitOpen.set(false);
  commitError.set("");
}

/** 确认提交：按仓库分组把勾选的文件和同一条提交说明提交（git / svn 通用）。 */
export async function confirmCommit() {
  if (commitBusy()) return;
  const subject = commitSubject().trim();
  const body = commitBody().trim();
  if (!subject) {
    commitError.set("请填写提交说明。");
    return;
  }
  const sel = new Set(vcsCommitSelection());
  const groups = vcsCommitGroups()
    .map((g) => ({
      ...g,
      paths: g.changes
        .filter((c) => sel.has(commitKey(c)) && isCommittable(c))
        .flatMap((c) => {
          // git 重命名：同时带上旧路径，确保删除旧文件也落在本次提交里。
          const list = [c.path];
          if (String(c.repoKind).toLowerCase() === "git" && c.oldPath) list.push(c.oldPath);
          return list;
        }),
    }))
    .filter((g) => g.paths.length > 0);
  if (groups.length === 0) {
    commitError.set("请至少勾选一个要提交的文件。");
    return;
  }
  const message = body ? `${subject}\n\n${body}` : subject;
  commitBusy.set(true);
  commitError.set("");
  try {
    const ids: string[] = [];
    for (const g of groups) {
      const id = await Valise.vcsCommit(g.repoKind, g.repoRoot, message, g.paths);
      ids.push(groups.length > 1 ? `${g.title} ${id}` : id);
    }
    commitOpen.set(false);
    commitSubject.set("");
    commitBody.set("");
    toast(`已提交 ${ids.join("、")}`);
    await refreshCurrentList();
  } catch (e) {
    commitError.set(errText(e));
  } finally {
    commitBusy.set(false);
  }
}

// ---- 打开 / 执行 ---------------------------------------------------------

/** 按配置打开文件（默认 winc，可在设置里切回系统默认程序）；文件夹走资源管理器。 */
export async function openPath(path: string) {
  try {
    const r = await Valise.openPath(path);
    toast(r.message);
  } catch (e) {
    alert("打开失败", errText(e));
  }
}

/**
 * 一次打开多个文件：winc 模式下交给 Rust 用同一条 `winc` 命令打开
 * （默认新窗口里多个标签；「沿用已有窗口」则交给现有窗口）；其它程序逐个打开。
 */
export async function openPaths(paths: string[]) {
  const unique = dedupePaths(paths);
  if (unique.length === 0) return;
  if (unique.length === 1) {
    await openPath(unique[0]);
    return;
  }
  try {
    const r = await Valise.openPaths(unique);
    toast(r.message);
  } catch (e) {
    alert("打开失败", errText(e));
  }
}

/**
 * 结果行双击 / 右键「打开」的入口。
 * 该行在多选里且多选不止一个文件时，把选中的文件一起打开到 winc；否则只开这一行。
 */
export async function openRow(row: Row) {
  const cur = selectedKeys();
  let keys = cur;
  // 双击第一下已把多选收拢成单选：若紧接着的第二下落在同一行，恢复原多选一起打开。
  if (
    collapseMemory &&
    collapseMemory.key === row.key &&
    Date.now() - collapseMemory.at < 800 &&
    cur.length === 1 &&
    cur[0] === row.key
  ) {
    keys = collapseMemory.keys;
    selectedKeys.set(keys);
    resultSelectionAnchor.set(row.key);
  }
  collapseMemory = null;
  if (keys.length > 1 && keys.includes(row.key)) {
    const set = new Set(keys);
    const paths = dedupePaths(rows().filter((r) => set.has(r.key)).map((r) => r.path));
    if (paths.length > 1) {
      await openPaths(paths);
      return;
    }
  }
  await openPath(row.path);
}

/** 打开当前多选的全部结果文件（去重后一次交给 winc / 默认程序）。 */
export async function openSelectedRows() {
  const keys = new Set(selectedKeys());
  if (keys.size === 0) return;
  const paths = dedupePaths(rows().filter((r) => keys.has(r.key)).map((r) => r.path));
  await openPaths(paths);
}

export async function openInPowerShell(path: string) {
  try {
    const r = await Valise.openInPowershell(path);
    toast(r.message);
  } catch (e) {
    alert("PowerShell 打开失败", errText(e));
  }
}

export async function openElevated(path: string) {
  try {
    const r = await Valise.openElevated(path);
    toast(r.message);
  } catch (e) {
    alert("管理员打开被拒绝", errText(e));
  }
}

export async function openWithDefault(path: string) {
  try {
    const r = await Valise.openWithDefault(path);
    toast(r.message);
  } catch (e) {
    alert("系统默认程序打开失败", errText(e));
  }
}

export async function openWithWinc(path: string) {
  try {
    const r = await Valise.openWithWinc(path);
    toast(r.message);
  } catch (e) {
    alert("winc 打开失败", errText(e));
  }
}

/** 把选中的 .zip 交给 FolderZipReplacer（填进它的「替换压缩包」区，即待发送 zip）。 */
export async function openInFolderZipReplacer(path: string) {
  try {
    const r = await Valise.openInFolderZipReplacer(path);
    toast(r.message);
  } catch (e) {
    alert("FolderZipReplacer 启动失败", errText(e));
  }
}

export async function openInCmd(path: string) {
  try {
    const r = await Valise.openInCmd(path);
    toast(r.message);
  } catch (e) {
    alert("命令提示符打开失败", errText(e));
  }
}

export async function openWithDialog(path: string) {
  try {
    const r = await Valise.openWithDialog(path);
    toast(r.message);
  } catch (e) {
    alert("打开方式失败", errText(e));
  }
}

export async function showProperties(path: string) {
  try {
    const r = await Valise.showProperties(path);
    toast(r.message);
  } catch (e) {
    alert("打开属性失败", errText(e));
  }
}

/** 把一批文件 / 文件夹放入系统剪贴板（CF_HDROP，可直接粘贴到资源管理器）。 */
export async function copyFilesToClipboard(paths: string[]) {
  const unique = dedupePaths(paths);
  if (unique.length === 0) return;
  try {
    const r = await Valise.copyFilesToClipboard(unique);
    toast(r.message);
  } catch (e) {
    alert("复制文件失败", errText(e));
  }
}

export async function copyPath(path: string) {
  try {
    const r = await Valise.copyPath(path);
    toast(r.message);
  } catch (e) {
    alert("复制失败", errText(e));
  }
}

/**
 * 从文件 / 文件夹行「拖出」：把路径文本写进系统剪贴板，供粘贴到外部程序。
 * 水平拖动超过阈值即触发；垂直方向交给列表滚动，单击 / 双击 / 右键不受影响。
 * 多选行把整组路径一次写出（每行一个），与「发送到 Agent」的取路径规则一致。
 */
export async function dragOutPaths(paths: string[]) {
  const unique = dedupePaths(paths.filter((p) => !!p));
  if (unique.length === 0) return;
  const text = unique.join("\r\n");
  const result = await Clipboard.writeText(text);
  if (result === "failed") {
    toast("写入剪贴板失败，请右键复制路径", "error");
    return;
  }
  toast(
    unique.length > 1
      ? `已复制 ${unique.length} 个路径，可粘贴到外部`
      : "路径已复制，可粘贴到外部",
  );
}

/** 水平拖动是否达到「拖出」阈值（略大于 pan 的激活距离，避免误触）。 */
export function isDragOut(e: { cancelled: boolean; translation: { x: number; y: number } }): boolean {
  if (e.cancelled) return false;
  const { x, y } = e.translation;
  // 以水平为主，且距离够远：避免竖向滚动或轻微抖动被当成拖出。
  return Math.abs(x) >= 24 && Math.abs(x) > Math.abs(y) * 1.2;
}

export async function reveal(path: string) {
  try {
    const r = await Valise.reveal(path);
    toast(r.message);
  } catch (e) {
    alert("打开目录失败", errText(e));
  }
}

/**
 * 把目录内容压缩成同级 zip（包内是目录里的文件，不套一层目录名）。
 * 文件名 `目录名_YYYY-MM-DD_HHmm.zip`，时间精确到分钟；同名由后端加序号。
 * 压缩期间每 150ms 轮询一次进度，弹窗由 `zipProgress` 信号驱动；结束清理定时器。
 */
export async function zipDir(path: string) {
  const name = fileNameOf(path);
  const zipName = `${name}_${zipTimeStamp(new Date())}.zip`;
  // 用时间戳 + 随机数作 job id：并发压缩时轮询只认自己的任务。
  const jobId = `zip-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`;
  zipProgress.set({
    jobId,
    phase: "scan",
    done: 0,
    total: 0,
    current: "",
    message: "",
    ok: false,
  });

  // 结束标志：已发出但尚未回来的轮询不能把收起的进度弹窗又打开。
  let finished = false;
  const timer = setInterval(() => {
    void Valise.zipProgress(jobId)
      .then((p) => {
        if (!finished && p.phase) zipProgress.set(p);
      })
      .catch(() => {
        /* 轮询失败保留上一帧，下一轮再试 */
      });
  }, 150);

  try {
    const r = await Valise.zipDirectory(path, zipName, jobId);
    toast(r.message);
    await refreshCurrentList();
  } catch (e) {
    alert("压缩失败", errText(e));
  } finally {
    finished = true;
    clearInterval(timer);
    zipProgress.set(null);
  }
}

/**
 * 把选中的文件 / 文件夹交给指定 Agent：桌面端走深链，命令行 Agent 由后端在底部终端
 * 创建会话（返回 `mode = "terminal"` 与 `terminalId`，由调用方挂成终端标签）。
 */
export async function sendToAgent(
  agentId: string,
  paths: string[],
): Promise<AgentLaunch | null> {
  const agent = agents().find((a) => a.id === agentId);
  const name = agent?.name || agentId;
  try {
    return await Valise.sendToAgent(agentId, paths);
  } catch (e) {
    alert(`发送到 ${name} 失败`, errText(e));
    return null;
  }
}

export async function runCustomMenu(
  menuId: string,
  targetKind: string,
  path: string,
  groupName: string,
  folderName: string,
  line: number,
) {
  try {
    const r = await Valise.runMenu(menuId, targetKind, path, groupName, folderName, line);
    toast(r.message);
    await refreshCurrentList();
  } catch (e) {
    alert("自定义菜单执行失败", errText(e));
  }
}

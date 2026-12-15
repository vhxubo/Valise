/** UI 状态与动作：所有对 Rust 的调用都从这里出发，组件只读信号、调动作。 */

import { Storage, computed, signal } from "nsh";
import { Fqt } from "folderquicktool-native";
import type {
  AddOutcome,
  Config,
  CustomMenu,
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
  VcsStatusResult,
} from "folderquicktool-native";

import {
  buildSearchTree,
  buildSections,
  fromFileHits,
  fromTextHits,
  type GroupMode,
  type Row,
  type SearchTreeRow,
} from "./results";
import { errText, treePrefixes } from "./ui";
import {
  buildChangeSections,
  buildChangeTree,
  diffStats,
  filterChanges,
  filterCommits,
  parseDiffLines,
  statusSummary,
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
  tone: "info" | "error";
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
export const query = signal("");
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
/** 层级选择弹窗里被勾选的节点 id（扁平集合）。与 `repoPick` 分开，避免勾选时重建弹窗。 */
export const repoChecked = signal<string[]>([]);
/** 层级选择弹窗里被展开的节点 id（默认全展开，只影响展示不影响勾选）。 */
export const repoExpanded = signal<string[]>([]);
export const fileResult = signal<FileSearchResult | null>(null);
export const textResult = signal<TextSearchResult | null>(null);
// ---- 变更模式（git / svn）状态 ----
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
export const collapsed = signal<Record<string, boolean>>({});
/** 左侧栏分组的折叠状态（按分组 id，缺省为展开）。纯界面态，不落盘。 */
export const collapsedGroups = signal<Record<string, boolean>>({});
export const dragGroup = signal<string | null>(null);
export const dragBind = signal(false);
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
const UI_PREFS_KEY = "fqt.ui.v1";

/** 左侧栏是否展开（由标题栏开关切换）。与宽度一起记入 Storage，下次启动恢复。 */
export const sidebarOpen = signal(true);
/** 左侧栏宽度（点），由标题栏下方、侧栏与主区域之间的分隔条拖动调整。 */
export const sidebarWidth = signal(SIDEBAR_DEFAULT_WIDTH);
/** 右侧预览宽度（点），由结果列表与预览面板之间的分隔条拖动调整。 */
export const previewWidth = signal(PREVIEW_DEFAULT_WIDTH);
/** 变更模式右侧 diff 预览宽度（点），由变更列表与 diff 面板之间的分隔条拖动调整。 */
export const vcsDiffWidth = signal(VCS_DIFF_DEFAULT_WIDTH);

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
      };
      if (typeof saved.sidebarOpen === "boolean") sidebarOpen.set(saved.sidebarOpen);
      if (typeof saved.sidebarWidth === "number") sidebarWidth.set(clampSidebarWidth(saved.sidebarWidth));
      if (typeof saved.previewWidth === "number") previewWidth.set(clampPreviewWidth(saved.previewWidth));
      if (typeof saved.vcsDiffWidth === "number") vcsDiffWidth.set(clampVcsDiffWidth(saved.vcsDiffWidth));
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

/** 结果列表里被选中的行 key（多选：Ctrl 加选 / Shift 连选）。 */
export const selectedKeys = signal<string[]>([]);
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

// ---- 派生 ---------------------------------------------------------------

export const rows = computed<Row[]>(() => {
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
  const cfg = config();
  if (!cfg) return "";
  const names = cfg.groups
    .filter((g) => cfg.activeGroups.includes(g.id))
    .map((g) => g.name);
  if (names.length === cfg.groups.length) return "全部组";
  return names.join("、") || "未选择";
});

/** 所有文件夹按界面顺序铺平（跨分组），用于 Shift 连选。 */
function allFolderIds(): string[] {
  const cfg = config();
  if (!cfg) return [];
  return cfg.groups.flatMap((g) => g.folders.map((f) => f.id));
}

/**
 * 点击一个文件夹更新选择。
 * - 普通点击：只选它（再点一次取消）；
 * - Ctrl：加入 / 移出，实现多选；
 * - Shift：连选到锚点之间的一段（跨分组按界面顺序）。
 */
export function selectFolder(folderId: string, control: boolean, shift: boolean) {
  const current = selectedFolderIds();
  if (shift && selectionAnchor()) {
    const ids = allFolderIds();
    const a = ids.indexOf(selectionAnchor()!);
    const b = ids.indexOf(folderId);
    if (a >= 0 && b >= 0) {
      const lo = Math.min(a, b);
      const hi = Math.max(a, b);
      selectedFolderIds.set(ids.slice(lo, hi + 1));
      return;
    }
  }
  if (control) {
    const next = current.includes(folderId)
      ? current.filter((id) => id !== folderId)
      : [...current, folderId];
    selectedFolderIds.set(next);
    selectionAnchor.set(folderId);
    reloadVcsIfActive();
    return;
  }
  selectedFolderIds.set(current.length === 1 && current[0] === folderId ? [] : [folderId]);
  selectionAnchor.set(folderId);
  reloadVcsIfActive();
}

/** 变更模式下切换搜索范围后自动刷新。 */
function reloadVcsIfActive() {
  if (mode() === "vcs") loadVcs();
}

export function clearFolderSelection() {
  selectedFolderIds.set([]);
  selectionAnchor.set(null);
  reloadVcsIfActive();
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

// ---- 文件预览（单击结果行右侧展示） ----------------------------------------

/** 右侧预览的目标：路径 + 文件名 + 文本搜索命中的行号（文件名模式为 0）。 */
export interface PreviewTarget {
  path: string;
  name: string;
  ext: string;
  line: number;
}

/** 当前预览的文件（空表示未打开预览，结果列表占满整个区域）。 */
export const previewTarget = signal<PreviewTarget | null>(null);
/** 当前预览的读取结果。 */
export const previewData = signal<FilePreview | null>(null);
export const previewLoading = signal(false);
let previewRequestSeq = 0;

/** 关闭右侧预览并丢弃尚未返回的读取结果。 */
export function closePreview() {
  previewRequestSeq += 1;
  previewTarget.set(null);
  previewData.set(null);
  previewLoading.set(false);
}

/**
 * 单击结果行：立即展开右侧预览并异步读取文件内容。
 * 用请求序号丢弃过期响应——快速连续点不同文件时，先发出的读取不会覆盖后点的结果。
 */
export async function previewRow(row: Row) {
  const seq = ++previewRequestSeq;
  previewTarget.set({
    path: row.path,
    name: row.name,
    ext: row.ext,
    line: row.kind === "text" ? row.line : 0,
  });
  previewData.set(null);
  previewLoading.set(true);
  try {
    const r = await Fqt.previewFile(row.path);
    if (seq !== previewRequestSeq) return;
    previewData.set(r);
  } catch (e) {
    if (seq !== previewRequestSeq) return;
    previewData.set({
      path: row.path,
      name: row.name,
      ext: row.ext,
      size: 0,
      modified: 0,
      kind: "missing",
      language: "",
      text: "",
      truncated: false,
      lines: 0,
      dataUrl: "",
      message: errText(e),
    });
  } finally {
    if (seq === previewRequestSeq) previewLoading.set(false);
  }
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

export const toolReady = computed(() => {
  const t = tools();
  if (!t) return false;
  return mode() === "files" ? t.fd.available : t.rg.available;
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

/** 弹一个单行输入框（重命名等）。 */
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
    const cfg = await Fqt.loadConfig();
    applyConfig(cfg);
    const startMode = normalizeDefaultMode(cfg.settings.defaultMode);
    mode.set(startMode);
    if (startMode === "vcs") vcsTab.set("worktree");
    applyDefaultView(cfg.settings.defaultView);
    const st = await Fqt.detectTools();
    tools.set(st);
    if (!st.fd.available || !st.rg.available) {
      const missing = [!st.fd.available ? "fd" : "", !st.rg.available ? "rg" : ""]
        .filter(Boolean)
        .join(" / ");
      errorText.set(`未检测到 ${missing}，对应搜索不可用。点右上角「设置」可指定路径，或按提示安装。`);
    }
    // 默认停在「变更工作区」时，启动后自动读取一次工作区状态；没有可搜索的根目录就不弹提示。
    if (mode() === "vcs") {
      const hasRoots = cfg.groups.some(
        (g) => cfg.activeGroups.includes(g.id) && g.folders.length > 0,
      );
      if (hasRoots) loadVcs();
    }
  } catch (e) {
    errorText.set(errText(e));
  }
}

// ---- 搜索 ---------------------------------------------------------------

export async function runSearch() {
  // 变更模式下「搜索」按钮 / 回车 = 刷新（输入框只用来筛选当前列表）。
  if (mode() === "vcs") {
    await loadVcs();
    return;
  }
  const q = query().trim();
  if (!q) {
    toast("请输入要搜索的内容", "error");
    return;
  }
  const cfg = config();
  if (!cfg) return;
  if (cfg.groups.every((g) => g.folders.length === 0)) {
    alert("还没有固定文件夹", "先把常用文件夹拖到左侧的分组里（或底部绑定区），再开始搜索。");
    return;
  }
  const ids = cfg.activeGroups;
  const folderIds = selectedFolderIds();
  loading.set(true);
  errorText.set(null);
  try {
    if (mode() === "files") {
      const r = await Fqt.searchFiles(q, ids, folderIds);
      fileResult.set(r);
      textResult.set(null);
      if (r.hits.length === 0) toast(`没有匹配「${q}」的文件名`);
    } else {
      const r = await Fqt.searchText(q, ids, folderIds);
      textResult.set(r);
      fileResult.set(null);
      if (r.hits.length === 0) toast(`没有匹配「${q}」的文本`);
    }
    collapsed.set({});
    treeCollapsed.set({});
    clearRowSelection();
  } catch (e) {
    const msg = errText(e);
    errorText.set(msg);
    alert(mode() === "files" ? "fd 搜索失败" : "rg 搜索失败", msg);
  } finally {
    loading.set(false);
  }
}

export function switchMode(next: SearchMode) {
  if (mode() === next) return;
  const fromVcs = mode() === "vcs";
  mode.set(next);
  fileResult.set(null);
  textResult.set(null);
  treeCollapsed.set({});
  clearRowSelection();
  vcsSelected.set(null);
  vcsDiff.set(null);
  vcsStatus.set(null);
  vcsHistory.set(null);
  vcsExcludedStatuses.set([]);
  errorText.set(null);
  if (next === "vcs") {
    // 进入变更模式时清掉搜索词，避免把上一次的搜索关键词当成列表筛选条件。
    query.set("");
    loadVcs();
    return;
  }
  // 变更模式里的输入框是列表筛选词，切回搜索时不该拿它去自动搜。
  if (fromVcs) query.set("");
  const q = query().trim();
  if (q) runSearch();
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
    const disc = await Fqt.discoverRepos(uris);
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
    const out = await Fqt.addFolders(uris, groupId);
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
    const r = await Fqt.pickFolders(pickerStartDir(groupId));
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
    const out = await Fqt.addRepos(chosen, st.groupId);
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
    applyConfig(await Fqt.setActiveGroups(next));
    reloadVcsIfActive();
  } catch (e) {
    toast(errText(e), "error");
  }
}

export async function activateAllGroups() {
  const cfg = config();
  if (!cfg) return;
  try {
    applyConfig(await Fqt.setActiveGroups(cfg.groups.map((g) => g.id)));
    reloadVcsIfActive();
  } catch (e) {
    toast(errText(e), "error");
  }
}

export async function createGroup(name: string) {
  try {
    applyConfig(await Fqt.createGroup(name));
    toast(`已创建分组「${name}」`);
  } catch (e) {
    alert("新建分组失败", errText(e));
  }
}

export async function renameGroup(groupId: string, name: string) {
  try {
    applyConfig(await Fqt.renameGroup(groupId, name));
    toast("分组已重命名");
  } catch (e) {
    alert("重命名失败", errText(e));
  }
}

export async function deleteGroup(groupId: string) {
  try {
    applyConfig(await Fqt.deleteGroup(groupId));
    toast("分组已删除");
    reloadVcsIfActive();
  } catch (e) {
    alert("删除分组失败", errText(e));
  }
}

export async function renameFolder(folderId: string, name: string) {
  try {
    applyConfig(await Fqt.renameFolder(folderId, name));
    toast("文件夹已重命名");
  } catch (e) {
    alert("重命名失败", errText(e));
  }
}

export async function removeFolder(folderId: string) {
  try {
    applyConfig(await Fqt.removeFolder(folderId));
    toast("已移除该文件夹");
    reloadVcsIfActive();
  } catch (e) {
    alert("移除失败", errText(e));
  }
}

export async function moveFolder(folderId: string, groupId: string) {
  try {
    applyConfig(await Fqt.moveFolder(folderId, groupId));
    toast("已移动到新分组");
    reloadVcsIfActive();
  } catch (e) {
    alert("移动失败", errText(e));
  }
}

export async function saveSettings(settings: Settings) {
  try {
    applyConfig(await Fqt.updateSettings(settings));
    const st = await Fqt.detectTools();
    tools.set(st);
    applyDefaultView(settings.defaultView);
    const targetMode = normalizeDefaultMode(settings.defaultMode);
    if (targetMode !== mode()) {
      if (targetMode === "vcs") vcsTab.set("worktree");
      switchMode(targetMode);
    }
    toast("设置已保存");
    showSettings.set(false);
  } catch (e) {
    alert("保存设置失败", errText(e));
  }
}

export async function saveMenus(menus: CustomMenu[]) {
  try {
    applyConfig(await Fqt.saveMenus(menus));
    toast("右键菜单已保存");
    showSettings.set(false);
  } catch (e) {
    alert("保存菜单失败", errText(e));
  }
}

// ---- 变更模式（git / svn） -------------------------------------------------

// 并发请求的序号：快速切换页签 / 范围时丢弃过期结果，避免旧响应覆盖新列表或新 diff。
let vcsRequestSeq = 0;
let vcsDiffRequestSeq = 0;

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
  if (cfg.groups.every((g) => g.folders.length === 0)) {
    alert("还没有固定文件夹", "先把常用文件夹拖到左侧的分组里（或底部绑定区），再查看变更。");
    return;
  }
  const ids = cfg.activeGroups;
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
      const r = await Fqt.vcsStatus(ids, folderIds);
      if (seq !== vcsRequestSeq) return;
      vcsStatus.set(r);
      vcsHistory.set(null);
      vcsCollapsedCommits.set({});
      const first = firstVisibleChange(r, filter, vcsExcludedStatuses());
      if (first) selectVcsChange(first);
    } else {
      const r = await Fqt.vcsHistory(ids, folderIds, vcsHistoryLimit());
      if (seq !== vcsRequestSeq) return;
      vcsHistory.set(r);
      vcsStatus.set(null);
      vcsCollapsedCommits.set({});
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

export function switchVcsTab(next: VcsTab) {
  if (vcsTab() === next) return;
  vcsTab.set(next);
  vcsSelected.set(null);
  vcsDiff.set(null);
  vcsExcludedStatuses.set([]);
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
    const r = await Fqt.vcsDiff(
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

// ---- 打开 / 执行 ---------------------------------------------------------

/** 按配置打开文件（默认 winc，可在设置里切回系统默认程序）；文件夹走资源管理器。 */
export async function openPath(path: string) {
  try {
    const r = await Fqt.openPath(path);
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
    const r = await Fqt.openPaths(unique);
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
    const r = await Fqt.openInPowershell(path);
    toast(r.message);
  } catch (e) {
    alert("PowerShell 打开失败", errText(e));
  }
}

export async function openElevated(path: string) {
  try {
    const r = await Fqt.openElevated(path);
    toast(r.message);
  } catch (e) {
    alert("管理员打开被拒绝", errText(e));
  }
}

export async function copyPath(path: string) {
  try {
    const r = await Fqt.copyPath(path);
    toast(r.message);
  } catch (e) {
    alert("复制失败", errText(e));
  }
}

export async function reveal(path: string) {
  try {
    const r = await Fqt.reveal(path);
    toast(r.message);
  } catch (e) {
    alert("打开目录失败", errText(e));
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
    const r = await Fqt.runMenu(menuId, targetKind, path, groupName, folderName, line);
    toast(r.message);
  } catch (e) {
    alert("自定义菜单执行失败", errText(e));
  }
}

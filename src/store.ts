/** UI 状态与动作：所有对 Rust 的调用都从这里出发，组件只读信号、调动作。 */

import { computed, signal } from "nsh";
import { Fqt } from "folderquicktool-native";
import type {
  AddOutcome,
  Config,
  CustomMenu,
  FileSearchResult,
  FolderEntry,
  Group,
  RepoNode,
  Settings,
  TextSearchResult,
  ToolStatus,
} from "folderquicktool-native";

import { buildSections, fromFileHits, fromTextHits, type GroupMode, type Row } from "./results";
import { errText, treePrefixes } from "./ui";

export type SearchMode = "files" | "text";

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
export const mode = signal<SearchMode>("files");
export const groupMode = signal<GroupMode>("root");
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
export const collapsed = signal<Record<string, boolean>>({});
export const dragGroup = signal<string | null>(null);
export const dragBind = signal(false);
export const showSettings = signal(false);
export const showHelp = signal(false);
export const selectedKey = signal<string | null>(null);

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
    return;
  }
  selectedFolderIds.set(current.length === 1 && current[0] === folderId ? [] : [folderId]);
  selectionAnchor.set(folderId);
}

export function clearFolderSelection() {
  selectedFolderIds.set([]);
  selectionAnchor.set(null);
}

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
}

// ---- 启动 ---------------------------------------------------------------

export async function boot() {
  try {
    const cfg = await Fqt.loadConfig();
    applyConfig(cfg);
    const st = await Fqt.detectTools();
    tools.set(st);
    if (!st.fd.available || !st.rg.available) {
      const missing = [!st.fd.available ? "fd" : "", !st.rg.available ? "rg" : ""]
        .filter(Boolean)
        .join(" / ");
      errorText.set(`未检测到 ${missing}，对应搜索不可用。点右上角「设置」可指定路径，或按提示安装。`);
    }
  } catch (e) {
    errorText.set(errText(e));
  }
}

// ---- 搜索 ---------------------------------------------------------------

export async function runSearch() {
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
    selectedKey.set(null);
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
  mode.set(next);
  fileResult.set(null);
  textResult.set(null);
  const q = query().trim();
  if (q) runSearch();
}

export function switchGroupMode(next: GroupMode) {
  groupMode.set(next);
  collapsed.set({});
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
    const q = query().trim();
    if (q) runSearch();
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
  } catch (e) {
    toast(errText(e), "error");
  }
}

export async function activateAllGroups() {
  const cfg = config();
  if (!cfg) return;
  try {
    applyConfig(await Fqt.setActiveGroups(cfg.groups.map((g) => g.id)));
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
  } catch (e) {
    alert("移除失败", errText(e));
  }
}

export async function moveFolder(folderId: string, groupId: string) {
  try {
    applyConfig(await Fqt.moveFolder(folderId, groupId));
    toast("已移动到新分组");
  } catch (e) {
    alert("移动失败", errText(e));
  }
}

export async function saveSettings(settings: Settings) {
  try {
    applyConfig(await Fqt.updateSettings(settings));
    const st = await Fqt.detectTools();
    tools.set(st);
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

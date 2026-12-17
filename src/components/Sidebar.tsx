/** 左侧栏：生效范围（分组筛选）、分组卡片（拖入绑定）、绑定区、分组维护。 */

import { Scroll, Text, View, signal } from "nsh";
import { ContextMenu, Input, MenuItem } from "nsh/base";
import type { Group } from "valise-native";

import {
  activateAllGroups,
  allFoldersSelected,
  askPick,
  askText,
  askTrashFolder,
  bindPaths,
  clearFolderSelection,
  collapseAllGroups,
  collapsedGroups,
  config,
  copyPath,
  copyText,
  createGroup,
  dragOutPaths,
  deleteGroup,
  dragFolderId,
  dragGroup,
  dragGroupId,
  dropFolderIndex,
  expandAllGroups,
  isDragOut,
  folderTreeRows,
  isAllGroups,
  moveFolder,
  openFolderBrowse,
  openInPowerShell,
  openPath,
  pickFoldersInto,
  removeFolder,
  renameFolder,
  renameGroup,
  reorderFolders,
  selectFolder,
  selectedFolderIds,
  setFolderAlias,
  toggleGroupActive,
  toggleGroupCollapsed,
  toggleGroupFolders,
  zipDir,
  zoom,
  type FolderTreeRow,
} from "../store";
import { cls, isDoubleClick, pathTail } from "../ui";
import { openFolderTerminal } from "../terminal";
import { AgentMenu } from "./AgentMenu";
import { RemoteMenu } from "./RemoteMenu";
import { FolderIcon, GroupIcon } from "./FileIcon";
import { GLYPH, IconBadge, IconButton } from "./IconButton";
import {
  CopyMoreMenu,
  CustomMenusMenu,
  MenuSection,
  OpenWithMenu,
} from "./Menus";
import { tip } from "../tip";

const POPUP = "min-w-(--z-208) rounded-(--z-8) border border-border bg-popover p-(--z-4) shadow-xl";
const ITEM =
  "rounded-(--z-6) px-(--z-10) py-(--z-4) text-(length:--z-12) text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";
const ITEM_DANGER =
  "rounded-(--z-6) px-(--z-10) py-(--z-4) text-(length:--z-12) text-destructive hover:bg-destructive/10 focus:bg-destructive/10";

function MenuLabel(props: { text: string }) {
  return <Text class="text-(length:--z-12)">{props.text}</Text>;
}

/** 组内拖拽排序时的插入指示线。 */
function FolderDropLine() {
  return <View testID="folder-drop-line" class="mx-(--z-4) h-(--z-2) shrink-0 rounded-full bg-primary" />;
}

/** 攒一个「等菜单关完再做」的动作。 */
function useLater() {
  const pending = signal<null | (() => void)>(null);
  return {
    set(fn: () => void) {
      pending.set(fn);
    },
    flush() {
      const fn = pending();
      pending.set(null);
      if (fn) fn();
    },
  };
}

/**
 * 双击判定状态。放在组件外：行会因为选中态变化而重渲染，
 * 状态若挂在组件实例上会被重置，第二次按下就认不出是双击了。
 */
const pressState = { at: 0, key: "" };

/**
 * 组内拖拽排序的行几何：key 是文件夹 id，`y` / `h` 相对于文件夹列表容器。
 * 拖拽开始时留一份快照：拖动期间列表顺序不变，落点只按快照算。
 */
const folderRects = new Map<string, { y: number; h: number }>();
let dragRects: { id: string; y: number; h: number }[] = [];

/** 结束拖拽（落下、取消都走这里），顺手清掉指示线。 */
function endFolderDrag() {
  dragFolderId.set(null);
  dragGroupId.set(null);
  dropFolderIndex.set(null);
  dragRects = [];
}

/** 按拖动距离算落点：返回在「移除被拖项后」数组里的插入下标。 */
function indexFromOffset(fromId: string, dy: number): number {
  const from = dragRects.find((r) => r.id === fromId);
  if (!from) return -1;
  const movedCenter = from.y + from.h / 2 + dy;
  let index = 0;
  for (const r of dragRects) {
    if (r.id === fromId) continue;
    if (movedCenter > r.y + r.h / 2) index += 1;
  }
  return index;
}

/** 鼠标停在某一行时的落点：指针在该行上半插到它前面，下半插到它后面。 */
function hoverFolderRow(
  targetId: string,
  fromId: string,
  localY: number,
  height: number,
  ids: string[],
) {
  if (!fromId || targetId === fromId) return;
  const pos = ids.filter((id) => id !== fromId).indexOf(targetId);
  if (pos >= 0) dropFolderIndex.set(localY < height / 2 ? pos : pos + 1);
}

/** 一个固定文件夹行（单击选中/多选；双击在右侧打开预览文件夹；右键更多操作）。 */
function FolderRow(props: { row: () => FolderTreeRow; group: () => Group }) {
  const r = props.row;
  const f = () => r().folder;
  const g = props.group;
  const picked = () => selectedFolderIds().includes(f().id);
  // 别名只影响侧栏这一行；原名仍用于搜索范围、终端标签、自定义菜单占位符等。
  const alias = () => f().alias.trim();
  const shownName = () => alias() || f().name;
  // 路径默认收起；悬浮只露末两级，装不下时才用 tooltip 补完整路径。
  const hovered = signal(false);
  const pathBoxWidth = signal(0);
  const shownPath = () => (f().exists ? pathTail(f().path, 2) : "路径不存在");
  // 装不下时 tooltip 给完整路径，并单独点出末两级。
  const fullTip = () => `${f().path}\n末两级：${pathTail(f().path, 2).replace(/^…\\/, "")}`;
  const nameTip = () => {
    if (!f().exists) return "路径不存在";
    const parts: string[] = [];
    if (alias()) parts.push(`原名：${f().name}`);
    if (hovered() && overflow()) parts.push(fullTip());
    return parts.length > 0 ? parts.join("\n") : undefined;
  };
  // 10px 字约 5.6px/字符（随缩放放大）；比容器宽就认为溢出。
  const overflow = () =>
    pathBoxWidth() > 0 && shownPath().length * 5.6 * zoom() > pathBoxWidth() - 2 * zoom();
  // 交给 Agent 的路径：右键已选中的多个文件夹时整组发送，否则只发当前文件夹。
  const agentPaths = (): string[] => {
    const ids = selectedFolderIds();
    const cfg = config();
    if (!cfg || ids.length <= 1 || !ids.includes(f().id)) return [f().path];
    const out: string[] = [];
    for (const grp of cfg.groups) {
      for (const fo of grp.folders) {
        if (ids.includes(fo.id)) out.push(fo.path);
      }
    }
    return out.length > 0 ? out : [f().path];
  };
  // 菜单项要弹对话框时先存起来，等菜单真正关完（onClose）再弹：
  // 在 onSelect 里直接弹会打断关闭流程，菜单会卡在打开态，之后右键就失效。
  const later = useLater();
  return (
    <ContextMenu
      onClose={later.flush}
      popupClass={POPUP}
      trigger={
        <View
          testID={`folder-${f().name}`}
          tooltip={tip(nameTip())}
          onMouseEnter={() => hovered.set(true)}
          onMouseLeave={() => hovered.set(false)}
          onLayout={(e) => folderRects.set(f().id, { y: e.bounds.origin.y, h: e.bounds.size.height })}
          onMouseMove={(e) => {
            const fromId = dragFolderId();
            // 落点只由拖拽所属分组的行给出：鼠标经过其它分组时不能改写落点，
            // 否则那些组也会按同一按下标画插入线。
            if (fromId && dragGroupId() === g().id) {
              hoverFolderRow(
                f().id,
                fromId,
                e.position.y,
                folderRects.get(f().id)?.h ?? 0,
                g().folders.map((x) => x.id),
              );
            }
          }}
          class={cls(
            "flex-row items-center gap-(--z-4) rounded-(--z-6) border px-(--z-4) py-(--z-3)",
            dragGroupId() === g().id && dragFolderId() === f().id
              ? "border-primary bg-primary/15 opacity-60"
              : picked()
                ? "border-primary/50 bg-primary/15"
                : "border-transparent hover:bg-accent/70",
          )}
          // 横向拖动 = 把文件夹路径文本放到剪贴板，供拖出到外部程序粘贴。
          // 与竖向排序把手方向互补；单击 / 双击 / 右键不受影响。
          panActivation={{ activeOffsetX: 24, failOffsetY: 16 }}
          onPanEnd={(e) => {
            if (isDragOut(e)) void dragOutPaths(agentPaths());
          }}
          onPress={(e) => {
            if (isDoubleClick(pressState, f().id, e.clickCount)) {
              // 双击 = 打开该文件夹的右侧预览（浏览态），不再拉起外部编辑器 / 资源管理器。
              void openFolderBrowse(f().id, f().path);
            } else {
              // 单击 = 选中 / Ctrl 多选 / Shift 连选，作为搜索或变更的范围。
              selectFolder(f().id, e.modifiers.control, e.modifiers.shift);
            }
          }}
        >
          {/* 组内拖拽排序的把手：只认竖向拖动，不影响在行上滚动列表。 */}
          <View
            testID={`folder-drag-${f().name}`}
            tooltip={tip("拖动排序（同一分组内）")}
            class="size-(--z-16) shrink-0 items-center justify-center rounded-(--z-4) hover:bg-accent active:bg-accent/70"
            panActivation={{ activeOffsetY: 4, failOffsetX: 12 }}
            onPanStart={() => {
              dragRects = [];
              for (const id of g().folders.map((x) => x.id)) {
                const rect = folderRects.get(id);
                if (rect) dragRects.push({ id, ...rect });
              }
              dragFolderId.set(f().id);
              dragGroupId.set(g().id);
              dropFolderIndex.set(null);
            }}
            onPanEnd={(e) => {
              const fromId = dragFolderId();
              if (!fromId) return;
              const ids = g().folders.map((x) => x.id);
              const others = ids.filter((id) => id !== fromId);
              const hoveredIndex = dropFolderIndex();
              // 优先用拖动过程中经过的行算落点；鼠标事件没给到时退回按位移算。
              const byOffset = indexFromOffset(fromId, e.translation.y);
              const to =
                hoveredIndex !== null && hoveredIndex >= 0 && hoveredIndex <= others.length
                  ? hoveredIndex
                  : byOffset;
              endFolderDrag();
              if (e.cancelled || to < 0 || to === ids.indexOf(fromId)) return;
              const next = [...others];
              next.splice(Math.max(0, Math.min(to, next.length)), 0, fromId);
              void reorderFolders(g().id, next);
            }}
          >
            <Text class="text-(length:--z-11) leading-none text-muted-foreground/70">⠿</Text>
          </View>
          <FolderIcon
            kind="dir"
            expanded={() => r().hasChildren}
            size={14}
            testID={`folder-icon-${f().name}`}
          />
          {r().prefix ? (
            <Text class="shrink-0 font-mono text-(length:--z-10) text-muted-foreground/60">{r().prefix}</Text>
          ) : null}
          <View class="shrink" style={{ minWidth: 0 }}>
            <Text
              class={cls(
                "text-(length:--z-12) font-medium truncate",
                picked() ? "text-primary" : "text-foreground",
              )}
            >
              {shownName()}
            </Text>
          </View>
          {["git", "svn"].includes(String(f().repoKind || "").toLowerCase()) ? (
            <View
              testID={`folder-repo-${f().name}`}
              tooltip={tip(f().reason || `${f().repoKind} 仓库`)}
              class={cls(
                "shrink-0 rounded-(--z-4) px-(--z-4) py-px",
                String(f().repoKind).toLowerCase() === "git" ? "bg-warning/15" : "bg-primary/10",
              )}
            >
              <Text
                class={cls(
                  "text-(length:--z-9) font-semibold uppercase leading-none",
                  String(f().repoKind).toLowerCase() === "git" ? "text-warning" : "text-primary",
                )}
              >
                {f().repoKind}
              </Text>
            </View>
          ) : null}
          <View
            class="flex-1"
            style={{ minWidth: 0 }}
            onLayout={(e) => pathBoxWidth.set(e.bounds.size.width)}
          >
            {hovered() ? (
              <Text
                class={cls(
                  "text-(length:--z-10) truncate",
                  f().exists ? "text-muted-foreground" : "text-destructive",
                )}
              >
                {shownPath()}
              </Text>
            ) : null}
          </View>
          {hovered() && f().exists ? (
            <View
              testID={`folder-terminal-${f().name}`}
              role="button"
              accessibilityLabel={`在终端打开 ${f().name}`}
              tooltip={tip("在底部终端打开此文件夹")}
              class="size-(--z-16) shrink-0 items-center justify-center rounded-(--z-4) bg-primary/10 hover:bg-primary/20 active:bg-primary/30"
              onPress={() => openFolderTerminal(f().path, f().name)}
            >
              <Text class="font-mono text-(length:--z-9) font-semibold text-primary">{">_"}</Text>
            </View>
          ) : null}
        </View>
      }
    >
      <MenuSection title="协作" />
      <AgentMenu itemClass={ITEM} paths={agentPaths} />
      <RemoteMenu itemClass={ITEM} path={() => f().path} isDir={() => true} />
      <MenuSection title="打开" />
      <MenuItem class={ITEM} onSelect={() => openPath(f().path)}>
        <MenuLabel text="打开（资源管理器）" />
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => void openFolderBrowse(f().id, f().path)}>
        <MenuLabel text="预览文件夹" />
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openInPowerShell(f().path)}>
        <MenuLabel text="PowerShell 打开" />
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openFolderTerminal(f().path, f().name)}>
        <MenuLabel text="在底部终端打开" />
      </MenuItem>
      <OpenWithMenu
        path={() => f().path}
        isDir={() => true}
        itemClass={ITEM}
        includeTerminal={false}
        includeReveal
      />
      <MenuSection title="复制" />
      <MenuItem class={ITEM} onSelect={() => copyPath(f().path)}>
        <MenuLabel text="复制路径" />
      </MenuItem>
      <CopyMoreMenu
        path={() => f().path}
        name={() => f().name}
        allPaths={agentPaths}
        itemClass={ITEM}
      />
      <MenuSection title="文件" />
      <MenuItem class={ITEM} onSelect={() => void zipDir(f().path)}>
        <MenuLabel text="压缩到 zip" />
      </MenuItem>
      <MenuItem
        class={ITEM}
        onSelect={() =>
          later.set(() =>
            askText(
              "设置文件夹别名",
              "仅侧栏展示；原名与其它界面保持不变",
              alias(),
              (v) => setFolderAlias(f().id, v),
              "保存",
            ),
          )
        }
      >
        <MenuLabel text="设置别名…" />
      </MenuItem>
      {alias() ? (
        <MenuItem class={ITEM} onSelect={() => setFolderAlias(f().id, "")}>
          <MenuLabel text="清除别名" />
        </MenuItem>
      ) : null}
      <MenuItem
        class={ITEM}
        onSelect={() => later.set(() => askText("重命名文件夹", "展示名", f().name, (v) => renameFolder(f().id, v)))}
      >
        <MenuLabel text="重命名…" />
      </MenuItem>
      <MenuItem
        class={ITEM_DANGER}
        onSelect={() => later.set(() => askTrashFolder(f().id, f().path, f().name))}
      >
        <MenuLabel text="删除到回收站…" />
      </MenuItem>
      <MenuSection title="分组" />
      <MenuItem
        class={ITEM}
        onSelect={() => {
          const cfg = config();
          if (!cfg) return;
          const others = cfg.groups
            .filter((x) => x.id !== g().id)
            .map((x) => ({ id: x.id, label: x.name, hint: `${x.folders.length} 个文件夹` }));
          if (others.length === 0) return;
          later.set(() =>
            askPick("移动到分组", `把「${f().name}」移动到：`, others, (id) => moveFolder(f().id, id)),
          );
        }}
      >
        <MenuLabel text="移动到分组…" />
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => removeFolder(f().id)}>
        <MenuLabel text="从本组移除" />
      </MenuItem>
      <CustomMenusMenu
        target="folder"
        path={() => f().path}
        groupName={() => g().name}
        folderName={() => f().name}
        itemClass={ITEM}
      />
    </ContextMenu>
  );
}

/** 一个分组卡片：标题 + 文件夹列表 + 拖入绑定；标题可点击折叠 / 展开。 */
function GroupCard(props: { group: () => Group }) {
  const g = props.group;
  const open = () => !collapsedGroups()[g().id];
  const active = () => (config()?.activeGroups ?? []).includes(g().id);
  const hovered = () => dragGroup() === g().id;
  const pickedCount = () => {
    const ids = selectedFolderIds();
    return g().folders.reduce((n, f) => n + (ids.includes(f.id) ? 1 : 0), 0);
  };
  const total = () => g().folders.length;
  const allPicked = () => total() > 0 && pickedCount() === total();
  const somePicked = () => pickedCount() > 0 && !allPicked();
  // 落点是「移除拖动项后」的下标，换算成原列表里哪一行之前画线。
  const dropBeforeId = () => {
    const from = dragFolderId();
    const index = dropFolderIndex();
    // 落点下标只在拖拽所属分组里才有意义；其它分组一律不画插入线。
    if (!from || index === null || dragGroupId() !== g().id) return null;
    const others = g().folders.map((x) => x.id).filter((id) => id !== from);
    return index >= others.length ? "__end__" : others[index] ?? null;
  };
  // 受控：菜单项执行完（尤其是弹过输入框）后，非受控实例会卡在关闭态，
  // 表现为「同一个分组卡片再也右键不出菜单」。
  const menuOpen = signal(false);
  const later = useLater();
  return (
    <View
      class={cls(
        "gap-0 rounded-(--z-8) border",
        open() ? "p-(--z-4)" : "p-(--z-2)",
        hovered() ? "border-primary bg-primary/5" : "border-sidebar-border bg-card",
      )}
      onFileDragEnter={() => dragGroup.set(g().id)}
      onFileDragLeave={() => {
        if (dragGroup() === g().id) dragGroup.set(null);
      }}
      onFileDrop={(e) => {
        dragGroup.set(null);
        bindPaths(e.uris, g().id);
      }}
    >
      <ContextMenu
        open={menuOpen()}
        onOpenChange={(e) => menuOpen.set(e.open)}
        onClose={later.flush}
        popupClass={POPUP}
        trigger={
          <View
            testID={`group-${g().id}`}
            class="flex-row items-center gap-(--z-2) rounded-(--z-6) px-(--z-4) py-(--z-3) hover:bg-accent/60"
          >
            {/* 生效范围开关：● 生效 / ○ 未生效，点击切换（整组的文件夹选中改走右键菜单或 Ctrl + 点击组名） */}
            <View
              testID={`group-active-${g().id}`}
              tooltip={tip(active() ? "生效中，点击移出生效范围" : "未生效，点击加入生效范围")}
              class="shrink-0 rounded-full px-(--z-2) hover:bg-accent"
              onPress={() => toggleGroupActive(g().id)}
            >
              <Text class={cls("text-(length:--z-11) leading-none", active() ? "text-primary" : "text-muted-foreground/60")}>
                {active() ? "●" : "○"}
              </Text>
            </View>
            <GroupIcon size={14} testID={`group-icon-${g().id}`} />
            <View
              testID={`group-toggle-${g().id}`}
              tooltip={tip(`${open() ? "点击折叠分组" : "点击展开分组"} · Ctrl 点击选中 / 取消本组文件夹`)}
              class="flex-1 flex-row items-center gap-(--z-4)"
              style={{ minWidth: 0 }}
              onPress={(e) => {
                if (e.modifiers.control) toggleGroupFolders(g().id);
                else toggleGroupCollapsed(g().id);
              }}
            >
              <Text class="w-(--z-12) shrink-0 text-(length:--z-11) leading-none text-muted-foreground">
                {open() ? "▾" : "▸"}
              </Text>
              <Text
                class={cls(
                  "text-(length:--z-12) font-semibold truncate",
                  allPicked()
                    ? "text-primary"
                    : somePicked()
                      ? "text-primary/70"
                      : active()
                        ? "text-foreground"
                        : "text-muted-foreground",
                )}
              >
                {g().name}
              </Text>
              <View class="shrink-0 rounded-full bg-muted px-(--z-6) py-px">
                <Text class="text-(length:--z-9) font-medium leading-none text-muted-foreground">{g().folders.length}</Text>
              </View>
            </View>
            {hovered() ? (
              <IconBadge
                glyph={GLYPH.add}
                label="松开绑定到本组"
                size={13}
                tone="primary"
                class="shrink-0 px-(--z-4)"
              />
            ) : (
              <View
                testID={`group-pick-${g().id}`}
                tooltip={tip("打开文件夹选择器加入本组")}
                class="shrink-0 rounded-(--z-4) border border-sidebar-border bg-card px-(--z-4) py-px hover:border-primary/40 hover:bg-primary/10 active:bg-primary/15"
                onPress={() => pickFoldersInto(g().id)}
              >
                <Text class="text-(length:--z-12) font-medium leading-none text-primary">+</Text>
              </View>
            )}
          </View>
        }
      >
        <MenuSection title="分组" />
        <MenuItem class={ITEM} onSelect={() => toggleGroupCollapsed(g().id)}>
          <MenuLabel text={open() ? "折叠分组" : "展开分组"} />
        </MenuItem>
        <MenuItem class={ITEM} onSelect={() => toggleGroupActive(g().id)}>
          <MenuLabel text={active() ? "移出生效范围" : "加入生效范围"} />
        </MenuItem>
        <MenuItem class={ITEM} onSelect={() => toggleGroupFolders(g().id)}>
          <MenuLabel text={allPicked() ? "取消选中本组文件夹" : "选中本组全部文件夹"} />
        </MenuItem>
        <MenuSection title="文件夹" />
        <MenuItem class={ITEM} onSelect={() => pickFoldersInto(g().id)}>
          <MenuLabel text="选择文件夹…" />
        </MenuItem>
        <MenuItem
          class={ITEM}
          onSelect={() =>
            later.set(() =>
              askText(
                "手动添加文件夹",
                "文件夹绝对路径",
                "",
                (v) => bindPaths([v], g().id),
                "绑定",
                "D:\\work\\project",
              ),
            )
          }
        >
          <MenuLabel text="手动添加路径…" />
        </MenuItem>
        <MenuItem
          class={ITEM}
          disabled={g().folders.length === 0}
          onSelect={() =>
            void copyText(
              g()
                .folders.map((f) => f.path)
                .join("\n"),
              `已复制本组 ${g().folders.length} 个路径`,
            )
          }
        >
          <MenuLabel text="复制本组全部路径" />
        </MenuItem>
        <MenuSection title="管理" />
        <MenuItem
          class={ITEM}
          onSelect={() => later.set(() => askText("重命名分组", "分组名", g().name, (v) => renameGroup(g().id, v)))}
        >
          <MenuLabel text="重命名分组…" />
        </MenuItem>
        <MenuItem class={ITEM_DANGER} onSelect={() => deleteGroup(g().id)}>
          <MenuLabel text="删除分组" />
        </MenuItem>
        <CustomMenusMenu
          target="group"
          path={() => g().folders[0]?.path ?? ""}
          groupName={() => g().name}
          folderName={() => g().folders[0]?.name ?? ""}
          itemClass={ITEM}
        />
      </ContextMenu>

      {open() ? (
        <>
          <Each of={folderTreeRows(g())}>
            {(row) => (
              <>
                {dropBeforeId() === row().folder.id ? <FolderDropLine /> : null}
                <FolderRow row={row} group={g} />
              </>
            )}
          </Each>
          {dropBeforeId() === "__end__" ? <FolderDropLine /> : null}

          {g().folders.length === 0 ? (
            <IconButton
              testID={`group-empty-${g().id}`}
              glyph={GLYPH.add}
              label="加入文件夹（点击选择，或拖入这里）"
              size={13}
              class="mx-(--z-2) mb-(--z-2) h-(--z-28) rounded-(--z-6) border border-dashed border-sidebar-border hover:border-primary/40 hover:bg-primary/5 active:bg-primary/10"
              onPress={() => pickFoldersInto(g().id)}
            />
          ) : null}
        </>
      ) : null}
    </View>
  );
}

export function Sidebar() {
  const groups = () => config()?.groups ?? [];
  const allCollapsed = () =>
    groups().length > 0 && groups().every((g) => !!collapsedGroups()[g.id]);
  const creating = signal(false);
  const draft = signal("");

  const cancelCreate = () => {
    creating.set(false);
    draft.set("");
  };

  return (
    <View
      testID="sidebar"
      class="border-r border-sidebar-border bg-sidebar"
      style={{ flex: 1, minWidth: 0, minHeight: 0 }}
    >
      {/* 分组列表头部：全部生效 / 清空选择 / 全部折叠 / 展开 同一行；选中计数与上下文提示已移除 */}
      {config() ? (
        <View class="flex-row items-center gap-(--z-2) px-(--z-8) pb-(--z-4) pt-(--z-6)">
          <View class="flex-1" />
          {isAllGroups() ? null : (
            <IconButton
              testID="groups-activate-all"
              glyph={GLYPH.activateAll}
              label="全部生效"
              tooltip={"让所有分组生效"}
              size={12}
              tone="primary"
              class="size-(--z-20)"
              onPress={() => activateAllGroups()}
            />
          )}
          {selectedFolderIds().length > 0 || allFoldersSelected() ? (
            <IconButton
              testID="folder-clear-selection"
              glyph={GLYPH.clearSelection}
              label="清空选择"
              tooltip={"清空已选文件夹"}
              size={12}
              tone="primary"
              class="size-(--z-20)"
              onPress={() => clearFolderSelection()}
            />
          ) : null}
          <IconButton
            testID="groups-toggle-all"
            glyph={allCollapsed() ? GLYPH.expand : GLYPH.collapse}
            label={allCollapsed() ? "全部展开" : "全部折叠"}
            size={12}
            tone="primary"
            class="size-(--z-20)"
            onPress={() => {
              if (allCollapsed()) expandAllGroups();
              else collapseAllGroups(groups().map((g) => g.id));
            }}
          />
        </View>
      ) : null}

      {/* 分组列表 */}
      <Scroll class="flex-1 px-(--z-8) pb-(--z-4)">
        <View class="gap-(--z-4)">
          <Each of={groups()}>{(g) => <GroupCard group={g} />}</Each>
        </View>
      </Scroll>

      {/* 底部操作 */}
      <View class="flex-row items-center gap-(--z-2) border-t border-sidebar-border px-(--z-8) py-(--z-4)">
        {creating() ? (
          <View class="flex-1 flex-row items-center gap-(--z-4)">
            <Input
              class="h-(--z-28) flex-1 rounded-(--z-6) border border-input bg-background px-(--z-8) text-(length:--z-12) text-foreground"
              value={draft()}
              placeholder="分组名"
              autoFocus
              onChange={(e) => draft.set(e.value)}
              onSubmit={() => {
                const name = draft().trim();
                if (name) createGroup(name);
                cancelCreate();
              }}
            />
            <IconButton
              glyph={GLYPH.close}
              label="取消新建分组"
              size={11}
              class="size-(--z-20)"
              onPress={cancelCreate}
            />
          </View>
        ) : (
          <IconButton
            testID="sidebar-create-group"
            glyph={GLYPH.add}
            label="新建分组"
            size={13}
            tone="primary"
            class="size-(--z-20) hover:bg-primary/10 active:bg-primary/15"
            onPress={() => creating.set(true)}
          />
        )}
        {/* 工具状态与设置入口已移到标题栏右侧，侧栏底部只留新建分组 */}
      </View>
    </View>
  );
}

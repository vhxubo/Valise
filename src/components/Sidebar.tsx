/** 左侧栏：生效范围（分组筛选）、分组卡片（拖入绑定）、绑定区、分组维护。 */

import { Scroll, Text, View, signal } from "nsh";
import { ContextMenu, Input, MenuItem, MenuSeparator } from "nsh/base";
import type { Group } from "valise-native";

import {
  activateAllGroups,
  askPick,
  askText,
  bindPaths,
  clearFolderSelection,
  collapseAllGroups,
  collapsedGroups,
  config,
  copyPath,
  createGroup,
  deleteGroup,
  dragBind,
  dragGroup,
  expandAllGroups,
  folderTotal,
  folderTreeRows,
  isAllGroups,
  moveFolder,
  openInPowerShell,
  openPath,
  pickFoldersInto,
  removeFolder,
  renameFolder,
  renameGroup,
  runCustomMenu,
  selectFolder,
  selectedFolderIds,
  showSettings,
  toggleGroupActive,
  toggleGroupCollapsed,
  tools,
  zoom,
  type FolderTreeRow,
} from "../store";
import { cls, isDoubleClick, pathTail } from "../ui";

const POPUP = "min-w-(--z-208) rounded-(--z-8) border border-border bg-popover p-(--z-4) shadow-xl";
const ITEM =
  "rounded-(--z-6) px-(--z-10) py-(--z-4) text-(length:--z-12) text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";
const ITEM_DANGER =
  "rounded-(--z-6) px-(--z-10) py-(--z-4) text-(length:--z-12) text-destructive hover:bg-destructive/10 focus:bg-destructive/10";

function MenuLabel(props: { text: string }) {
  return <Text class="text-(length:--z-12)">{props.text}</Text>;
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

/** 配置里启用、且作用于 `target` 的自定义菜单项。 */
function customMenus(target: string) {
  return (config()?.menus ?? []).filter((m) => m.enabled && m.target === target);
}

/**
 * 双击判定状态。放在组件外：行会因为选中态变化而重渲染，
 * 状态若挂在组件实例上会被重置，第二次按下就认不出是双击了。
 */
const pressState = { at: 0, key: "" };

/** 工具就绪状态的小徽标（fd / rg）。 */
function ToolPill(props: { name: string; ok: () => boolean; tip: () => string }) {
  return (
    <View
      tooltip={props.tip()}
      class={cls(
        "rounded-(--z-4) px-(--z-4) py-px",
        props.ok() ? "bg-success/10" : "bg-destructive/10",
      )}
    >
      <Text class={cls("text-(length:--z-10) font-medium", props.ok() ? "text-success" : "text-destructive")}>
        {props.name}
      </Text>
    </View>
  );
}

/** 一个固定文件夹行（单击选中/多选；双击在资源管理器中打开；右键更多操作）。 */
function FolderRow(props: { row: () => FolderTreeRow; group: () => Group }) {
  const r = props.row;
  const f = () => r().folder;
  const g = props.group;
  const picked = () => selectedFolderIds().includes(f().id);
  // 路径默认收起；悬浮只露末两级，装不下时才用 tooltip 补完整路径。
  const hovered = signal(false);
  const pathBoxWidth = signal(0);
  const shownPath = () => (f().exists ? pathTail(f().path, 2) : "路径不存在");
  // 装不下时 tooltip 给完整路径，并单独点出末两级。
  const fullTip = () => `${f().path}\n末两级：${pathTail(f().path, 2).replace(/^…\\/, "")}`;
  // 10px 字约 5.6px/字符（随缩放放大）；比容器宽就认为溢出。
  const overflow = () =>
    pathBoxWidth() > 0 && shownPath().length * 5.6 * zoom() > pathBoxWidth() - 2 * zoom();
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
          tooltip={!f().exists ? "路径不存在" : hovered() && overflow() ? fullTip() : undefined}
          onMouseEnter={() => hovered.set(true)}
          onMouseLeave={() => hovered.set(false)}
          class={cls(
            "flex-row items-center gap-(--z-4) rounded-(--z-6) border px-(--z-4) py-(--z-3)",
            picked() ? "border-primary/40 bg-primary/10" : "border-transparent hover:bg-accent/70",
          )}
          onPress={(e) => {
            if (isDoubleClick(pressState, f().id, e.clickCount)) {
              // 双击 = 打开这个文件夹（旧版这里是开 PowerShell，用户看不到任何窗口）。
              openPath(f().path);
            } else {
              selectFolder(f().id, e.modifiers.control, e.modifiers.shift);
            }
          }}
        >
          <View
            class={cls(
              "size-(--z-14) shrink-0 items-center justify-center rounded-(--z-3) border",
              picked() ? "border-primary bg-primary" : "border-input bg-card",
            )}
          >
            {picked() ? <Text class="text-(length:--z-9) font-bold text-primary-foreground">✓</Text> : null}
          </View>
          {r().prefix ? (
            <Text class="shrink-0 font-mono text-(length:--z-10) text-muted-foreground/60">{r().prefix}</Text>
          ) : null}
          <View class="shrink" style={{ minWidth: 0 }}>
            <Text class="text-(length:--z-12) font-medium text-foreground truncate">{f().name}</Text>
          </View>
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
        </View>
      }
    >
      <MenuItem class={ITEM} onSelect={() => openPath(f().path)}>
        <MenuLabel text="打开（资源管理器）" />
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => openInPowerShell(f().path)}>
        <MenuLabel text="PowerShell 打开" />
      </MenuItem>
      <MenuItem class={ITEM} onSelect={() => copyPath(f().path)}>
        <MenuLabel text="复制路径" />
      </MenuItem>
      <MenuSeparator class="my-(--z-4) h-px bg-border" />
      <MenuItem
        class={ITEM}
        onSelect={() => later.set(() => askText("重命名文件夹", "展示名", f().name, (v) => renameFolder(f().id, v)))}
      >
        <MenuLabel text="重命名…" />
      </MenuItem>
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
      <MenuItem class={ITEM_DANGER} onSelect={() => removeFolder(f().id)}>
        <MenuLabel text="从本组移除" />
      </MenuItem>
      <Each of={customMenus("folder")}>
        {(m) => (
          <MenuItem
            class={ITEM}
            onSelect={() => runCustomMenu(m().id, "folder", f().path, g().name, f().name, 0)}
          >
            <MenuLabel text={m().label} />
          </MenuItem>
        )}
      </Each>
    </ContextMenu>
  );
}

/** 一个分组卡片：标题 + 文件夹列表 + 拖入绑定；标题可点击折叠 / 展开。 */
function GroupCard(props: { group: () => Group }) {
  const g = props.group;
  const open = () => !collapsedGroups()[g().id];
  const active = () => (config()?.activeGroups ?? []).includes(g().id);
  const hovered = () => dragGroup() === g().id;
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
            {/* 生效范围开关：● 生效 / ○ 未生效，点击切换（原「生效范围」区块已并入分组名） */}
            <View
              testID={`group-active-${g().id}`}
              tooltip={active() ? "生效中，点击移出生效范围" : "未生效，点击加入生效范围"}
              class="shrink-0 rounded-full px-(--z-2) hover:bg-accent"
              onPress={() => toggleGroupActive(g().id)}
            >
              <Text class={cls("text-(length:--z-11) leading-none", active() ? "text-primary" : "text-muted-foreground/60")}>
                {active() ? "●" : "○"}
              </Text>
            </View>
            <View
              testID={`group-toggle-${g().id}`}
              tooltip={open() ? "点击折叠分组" : "点击展开分组"}
              class="flex-1 flex-row items-center gap-(--z-4)"
              style={{ minWidth: 0 }}
              onPress={() => toggleGroupCollapsed(g().id)}
            >
              <Text class="w-(--z-12) shrink-0 text-(length:--z-11) leading-none text-muted-foreground">
                {open() ? "▾" : "▸"}
              </Text>
              <Text
                class={cls(
                  "text-(length:--z-12) font-semibold truncate",
                  active() ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {g().name}
              </Text>
              <View class="shrink-0 rounded-full bg-muted px-(--z-6) py-px">
                <Text class="text-(length:--z-9) font-medium leading-none text-muted-foreground">{g().folders.length}</Text>
              </View>
            </View>
            {hovered() ? (
              <Text class="shrink-0 text-(length:--z-10) font-medium text-primary">松开绑定</Text>
            ) : (
              <View
                testID={`group-pick-${g().id}`}
                tooltip="打开文件夹选择器加入本组"
                class="shrink-0 rounded-(--z-4) border border-sidebar-border bg-card px-(--z-4) py-px hover:border-primary/40 hover:bg-primary/10 active:bg-primary/15"
                onPress={() => pickFoldersInto(g().id)}
              >
                <Text class="text-(length:--z-12) font-medium leading-none text-primary">+</Text>
              </View>
            )}
          </View>
        }
      >
        <MenuItem class={ITEM} onSelect={() => toggleGroupCollapsed(g().id)}>
          <MenuLabel text={open() ? "折叠分组" : "展开分组"} />
        </MenuItem>
        <MenuItem class={ITEM} onSelect={() => toggleGroupActive(g().id)}>
          <MenuLabel text={active() ? "移出生效范围" : "加入生效范围"} />
        </MenuItem>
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
        <MenuSeparator class="my-(--z-4) h-px bg-border" />
        <MenuItem
          class={ITEM}
          onSelect={() => later.set(() => askText("重命名分组", "分组名", g().name, (v) => renameGroup(g().id, v)))}
        >
          <MenuLabel text="重命名分组…" />
        </MenuItem>
        <MenuItem class={ITEM_DANGER} onSelect={() => deleteGroup(g().id)}>
          <MenuLabel text="删除分组" />
        </MenuItem>
        <Each of={customMenus("group")}>
          {(m) => (
            <MenuItem
              class={ITEM}
              onSelect={() =>
                runCustomMenu(
                  m().id,
                  "group",
                  g().folders[0]?.path ?? "",
                  g().name,
                  g().folders[0]?.name ?? "",
                  0,
                )
              }
            >
              <MenuLabel text={m().label} />
            </MenuItem>
          )}
        </Each>
      </ContextMenu>

      {open() ? (
        <>
          <Each of={folderTreeRows(g())}>{(row) => <FolderRow row={row} group={g} />}</Each>

          {g().folders.length === 0 ? (
            <View
              testID={`group-empty-${g().id}`}
              class="mx-(--z-2) mb-(--z-2) items-center justify-center rounded-(--z-6) border border-dashed border-sidebar-border py-(--z-6) hover:border-primary/40 hover:bg-primary/5 active:bg-primary/10"
              onPress={() => pickFoldersInto(g().id)}
            >
              <Text class="text-(length:--z-10) text-muted-foreground">点击选择文件夹，或拖入这里</Text>
            </View>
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
      {/* 分组列表头部：总数 + 全部生效 + 全部折叠 / 展开（原「生效范围」「文件夹范围」区块已移除） */}
      {config() ? (
        <View class="flex-row items-center gap-(--z-2) px-(--z-8) pb-(--z-4) pt-(--z-6)">
        <Text class="text-(length:--z-11) font-medium text-muted-foreground">分组</Text>
        <Text class="text-(length:--z-11) text-muted-foreground">·</Text>
        <Text class="text-(length:--z-11) text-muted-foreground">{folderTotal()} 个固定文件夹</Text>
        <View class="flex-1" />
        {isAllGroups() ? null : (
          <View
            testID="groups-activate-all"
            class="rounded-(--z-4) px-(--z-4) py-(--z-2) hover:bg-accent active:bg-accent/70"
            onPress={() => activateAllGroups()}
          >
            <Text class="text-(length:--z-11) font-medium text-primary">全部生效</Text>
          </View>
        )}
        <View
          testID="groups-toggle-all"
          class="rounded-(--z-4) px-(--z-4) py-(--z-2) hover:bg-accent active:bg-accent/70"
          onPress={() => {
            if (allCollapsed()) expandAllGroups();
            else collapseAllGroups(groups().map((g) => g.id));
          }}
        >
          <Text class="text-(length:--z-11) font-medium text-primary">
            {allCollapsed() ? "全部展开" : "全部折叠"}
          </Text>
        </View>
        </View>
      ) : null}

      {/* 选中文件夹时的上下文提示条：只在有选择时出现，平时不占位 */}
      {selectedFolderIds().length > 0 ? (
        <View
          testID="folder-selection-bar"
          class="mx-(--z-8) mb-(--z-4) flex-row items-center gap-(--z-4) rounded-(--z-4) border border-primary/30 bg-primary/10 px-(--z-6) py-(--z-2)"
        >
          <Text class="text-(length:--z-10) font-medium text-primary">
            已选 {selectedFolderIds().length} 个文件夹 · 只搜选中项
          </Text>
          <View class="flex-1" />
          <View
            class="rounded-(--z-4) px-(--z-4) py-px hover:bg-primary/15 active:bg-primary/20"
            onPress={() => clearFolderSelection()}
          >
            <Text class="text-(length:--z-10) font-medium text-primary">清空选择</Text>
          </View>
        </View>
      ) : null}

      {/* 分组列表 */}
      <Scroll class="flex-1 px-(--z-8) pb-(--z-4)">
        <View class="gap-(--z-4)">
          <Each of={groups()}>{(g) => <GroupCard group={g} />}</Each>
        </View>
      </Scroll>

      {/* 绑定区 */}
      <View
        testID="bind-zone"
        tooltip="打开系统文件夹选择器 · 支持多选"
        class={cls(
          "mx-(--z-8) mb-(--z-6) flex-row items-center gap-(--z-6) rounded-(--z-8) border border-dashed px-(--z-8) py-(--z-4) hover:border-primary/40 hover:bg-accent/40",
          dragBind() ? "border-primary bg-primary/10" : "border-border bg-card",
        )}
        onPress={() => {
          const cfg = config();
          const target = cfg?.activeGroups[0] ?? cfg?.groups[0]?.id ?? "default";
          pickFoldersInto(target);
        }}
        onFileDragEnter={() => dragBind.set(true)}
        onFileDragLeave={() => dragBind.set(false)}
        onFileDrop={(e) => {
          dragBind.set(false);
          const cfg = config();
          const target = cfg?.activeGroups[0] ?? cfg?.groups[0]?.id ?? "default";
          bindPaths(e.uris, target);
        }}
      >
        <View
          class={cls(
            "size-(--z-16) shrink-0 items-center justify-center rounded-(--z-4)",
            dragBind() ? "bg-primary/15" : "bg-muted",
          )}
        >
          <Text class={cls("text-(length:--z-11) font-semibold leading-none", dragBind() ? "text-primary" : "text-muted-foreground")}>
            +
          </Text>
        </View>
        <Text
          class={cls(
            "flex-1 text-(length:--z-11) font-medium truncate",
            dragBind() ? "text-primary" : "text-foreground",
          )}
          style={{ minWidth: 0 }}
        >
          {dragBind() ? "松开即绑定到生效分组" : "点击选择，或拖入文件夹"}
        </Text>
        <Text class="shrink-0 text-(length:--z-10) text-muted-foreground">支持多选</Text>
      </View>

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
            <View class="rounded-(--z-4) px-(--z-6) py-(--z-4) hover:bg-accent" onPress={cancelCreate}>
              <Text class="text-(length:--z-11) text-muted-foreground">取消</Text>
            </View>
          </View>
        ) : (
          <View
            class="flex-row items-center rounded-(--z-4) px-(--z-6) py-(--z-4) hover:bg-primary/10 active:bg-primary/15"
            onPress={() => creating.set(true)}
          >
            <Text class="text-(length:--z-12) font-medium text-primary">+ 新建分组</Text>
          </View>
        )}
        <View class="flex-1" />
        <View class="flex-row items-center gap-(--z-4)">
          <ToolPill
            name="fd"
            ok={() => !!tools()?.fd.available}
            tip={() => (tools()?.fd.available ? `fd ${tools()?.fd.version || ""}` : "未检测到 fd")}
          />
          <ToolPill
            name="rg"
            ok={() => !!tools()?.rg.available}
            tip={() => (tools()?.rg.available ? `rg ${tools()?.rg.version || ""}` : "未检测到 rg")}
          />
        </View>
        <View
          class="flex-row items-center rounded-(--z-4) px-(--z-6) py-(--z-4) hover:bg-accent active:bg-accent/70"
          onPress={() => showSettings.set(true)}
        >
          <Text class="text-(length:--z-12) font-medium text-foreground">设置</Text>
        </View>
      </View>
    </View>
  );
}

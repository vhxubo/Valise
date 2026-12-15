/** 左侧栏：生效范围（分组筛选）、分组卡片（拖入绑定）、绑定区、分组维护。 */

import { Scroll, Text, View, signal } from "nsh";
import { ContextMenu, Input, MenuItem, MenuSeparator } from "nsh/base";
import type { Group } from "folderquicktool-native";

import {
  activateAllGroups,
  askPick,
  askText,
  bindPaths,
  clearFolderSelection,
  config,
  copyPath,
  createGroup,
  deleteGroup,
  dragBind,
  dragGroup,
  folderTotal,
  folderTreeRows,
  moveFolder,
  openInPowerShell,
  openPath,
  removeFolder,
  renameFolder,
  renameGroup,
  runCustomMenu,
  selectFolder,
  selectedFolderIds,
  showSettings,
  toggleGroupActive,
  tools,
  type FolderTreeRow,
} from "../store";
import { cls, isDoubleClick, shortPath } from "../ui";

const POPUP = "min-w-56 rounded-lg border border-border bg-popover p-1 shadow-xl";
const ITEM =
  "rounded-md px-3 py-1.5 text-sm text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";
const ITEM_DANGER =
  "rounded-md px-3 py-1.5 text-sm text-destructive hover:bg-destructive/10 focus:bg-destructive/10";

/** 仓库类型徽标的配色：git 用暖色、svn 用主色，其余走中性灰。 */
function kindTone(kind: string): string {
  const k = kind.toLowerCase();
  if (k === "git") return "bg-warning/15";
  if (k === "svn") return "bg-primary/10";
  return "bg-muted";
}

function kindText(kind: string): string {
  const k = kind.toLowerCase();
  if (k === "git") return "text-warning";
  if (k === "svn") return "text-primary";
  return "text-muted-foreground";
}

function MenuLabel(props: { text: string }) {
  return <Text class="text-sm">{props.text}</Text>;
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
        "rounded-md px-1.5 py-0.5",
        props.ok() ? "bg-success/10" : "bg-destructive/10",
      )}
    >
      <Text class={cls("text-[10px] font-medium", props.ok() ? "text-success" : "text-destructive")}>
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
          class={cls(
            "flex-row items-center gap-1.5 rounded-lg border px-1.5 py-1.5",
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
              "size-4 shrink-0 items-center justify-center rounded border",
              picked() ? "border-primary bg-primary" : "border-input bg-card",
            )}
          >
            {picked() ? <Text class="text-[10px] font-bold text-primary-foreground">✓</Text> : null}
          </View>
          {r().prefix ? (
            <Text class="shrink-0 font-mono text-[11px] text-muted-foreground/70">{r().prefix}</Text>
          ) : null}
          <View class="flex-1 gap-0.5" style={{ minWidth: 0 }}>
            <View class="flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
              {f().repoKind ? (
                <View class={cls("shrink-0 rounded px-1 py-px", kindTone(f().repoKind))}>
                  <Text class={cls("text-[9px] font-semibold uppercase", kindText(f().repoKind))}>
                    {f().repoKind}
                  </Text>
                </View>
              ) : null}
              <View class="flex-1" style={{ minWidth: 0 }}>
                <Text class="text-[13px] font-medium text-foreground truncate">{f().name}</Text>
              </View>
            </View>
            <Text
              class={cls(
                "text-[11px] truncate",
                f().exists ? "text-muted-foreground" : "text-destructive",
              )}
            >
              {f().exists ? shortPath(f().path, 40) : "路径不存在"}
            </Text>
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
      <MenuSeparator class="my-1 h-px bg-border" />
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

/** 一个分组卡片：标题 + 文件夹列表 + 拖入绑定。 */
function GroupCard(props: { group: () => Group }) {
  const g = props.group;
  const hovered = () => dragGroup() === g().id;
  // 受控：菜单项执行完（尤其是弹过输入框）后，非受控实例会卡在关闭态，
  // 表现为「同一个分组卡片再也右键不出菜单」。
  const menuOpen = signal(false);
  const later = useLater();
  return (
    <View
      class={cls(
        "gap-0.5 rounded-xl border p-2",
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
            class="flex-row items-center gap-2 rounded-lg px-1.5 py-1.5 hover:bg-accent/60"
          >
            <Text class="text-[13px] font-semibold text-foreground truncate">{g().name}</Text>
            <View class="rounded-full bg-muted px-2 py-0.5">
              <Text class="text-[10px] font-medium text-muted-foreground">{g().folders.length}</Text>
            </View>
            <View class="flex-1" />
            {hovered() ? (
              <Text class="text-[10px] font-medium text-primary">松开绑定</Text>
            ) : null}
          </View>
        }
      >
        <MenuItem class={ITEM} onSelect={() => toggleGroupActive(g().id)}>
          <MenuLabel text="切换为搜索范围" />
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
        <MenuSeparator class="my-1 h-px bg-border" />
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

      <Each of={folderTreeRows(g())}>{(row) => <FolderRow row={row} group={g} />}</Each>

      {g().folders.length === 0 ? (
        <View class="mx-0.5 mb-0.5 items-center justify-center rounded-lg border border-dashed border-sidebar-border py-3">
          <Text class="text-[11px] text-muted-foreground">拖一个文件夹到这里绑定</Text>
        </View>
      ) : null}
    </View>
  );
}

export function Sidebar() {
  const groups = () => config()?.groups ?? [];
  const creating = signal(false);
  const draft = signal("");

  const cancelCreate = () => {
    creating.set(false);
    draft.set("");
  };

  return (
    <View class="border-r border-sidebar-border bg-sidebar" style={{ width: 304, flexShrink: 0 }}>
      {/* 品牌区 */}
      <View class="flex-row items-center gap-2.5 border-b border-sidebar-border px-4 py-3">
        <View class="size-8 shrink-0 items-center justify-center rounded-lg bg-primary">
          <Text class="text-[12px] font-bold text-primary-foreground">FQ</Text>
        </View>
        <View class="flex-1 gap-0.5" style={{ minWidth: 0 }}>
          <Text class="text-[14px] font-semibold text-foreground truncate">FolderQuickTool</Text>
          <Text class="text-[11px] text-muted-foreground truncate">{folderTotal()} 个固定文件夹</Text>
        </View>
        <View class="flex-row items-center gap-1">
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
      </View>

      {/* 生效范围 */}
      <View class="gap-2 border-b border-sidebar-border px-4 py-3">
        <View class="flex-row items-center">
          <Text class="text-[11px] font-medium text-muted-foreground">生效范围</Text>
          <View class="flex-1" />
          <View class="rounded-md px-2 py-0.5 hover:bg-accent active:bg-accent/70" onPress={() => activateAllGroups()}>
            <Text class="text-[11px] font-medium text-primary">全部</Text>
          </View>
        </View>
        <View class="flex-row flex-wrap gap-1.5">
          <Each of={groups()}>
            {(g) => {
              const on = () => (config()?.activeGroups ?? []).includes(g().id);
              return (
                <View
                  class={cls(
                    "flex-row items-center gap-1 rounded-full border px-2.5 py-1",
                    on()
                      ? "border-primary/30 bg-primary/10"
                      : "border-sidebar-border bg-card hover:bg-accent/60",
                  )}
                  onPress={() => toggleGroupActive(g().id)}
                >
                  <Text
                    class={cls(
                      "text-[11px]",
                      on() ? "font-medium text-primary" : "text-muted-foreground",
                    )}
                  >
                    {on() ? "●" : "○"} {g().name}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
      </View>

      {/* 文件夹选择：优先级高于分组生效范围 */}
      <View class="gap-1 border-b border-sidebar-border px-4 py-3">
        <View class="flex-row items-center">
          <Text class="text-[11px] font-medium text-muted-foreground">文件夹范围</Text>
          <View class="flex-1" />
          {selectedFolderIds().length > 0 ? (
            <View class="rounded-md px-2 py-0.5 hover:bg-accent active:bg-accent/70" onPress={() => clearFolderSelection()}>
              <Text class="text-[11px] font-medium text-primary">清空选择</Text>
            </View>
          ) : null}
        </View>
        <Text class="text-[11px] leading-relaxed text-muted-foreground">
          {selectedFolderIds().length > 0
            ? `已选 ${selectedFolderIds().length} 个 · Ctrl 多选 · Shift 连选 · 再点一次取消`
            : "单击选中后只搜选中项 · 双击打开 · 不选则按生效范围"}
        </Text>
      </View>

      {/* 分组列表 */}
      <Scroll class="flex-1 px-3 py-3">
        <View class="gap-2">
          <Each of={groups()}>{(g) => <GroupCard group={g} />}</Each>
        </View>
      </Scroll>

      {/* 绑定区 */}
      <View
        testID="bind-zone"
        class={cls(
          "mx-3 mb-3 flex-row items-center gap-2.5 rounded-xl border border-dashed px-3 py-2.5",
          dragBind() ? "border-primary bg-primary/10" : "border-border bg-card",
        )}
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
            "size-8 shrink-0 items-center justify-center rounded-lg",
            dragBind() ? "bg-primary/15" : "bg-muted",
          )}
        >
          <Text class={cls("text-[14px] font-semibold", dragBind() ? "text-primary" : "text-muted-foreground")}>
            +
          </Text>
        </View>
        <View class="flex-1 gap-0.5" style={{ minWidth: 0 }}>
          <Text class={cls("text-[12px] font-medium", dragBind() ? "text-primary" : "text-foreground")}>
            {dragBind() ? "松开即绑定到生效分组" : "把文件夹拖到这里快速绑定"}
          </Text>
          <Text class="text-[10px] text-muted-foreground truncate">支持多个 · 非文件夹会被拒绝</Text>
        </View>
      </View>

      {/* 底部操作 */}
      <View class="flex-row items-center gap-1 border-t border-sidebar-border px-3 py-2">
        {creating() ? (
          <View class="flex-1 flex-row items-center gap-1">
            <Input
              class="h-8 flex-1 rounded-md border border-input bg-background px-2 text-[12px] text-foreground"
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
            <View class="rounded-md px-2 py-1.5 hover:bg-accent" onPress={cancelCreate}>
              <Text class="text-[11px] text-muted-foreground">取消</Text>
            </View>
          </View>
        ) : (
          <View
            class="flex-row items-center rounded-md px-2.5 py-1.5 hover:bg-primary/10 active:bg-primary/15"
            onPress={() => creating.set(true)}
          >
            <Text class="text-[12px] font-medium text-primary">+ 新建分组</Text>
          </View>
        )}
        <View class="flex-1" />
        <View
          class="flex-row items-center rounded-md px-2.5 py-1.5 hover:bg-accent active:bg-accent/70"
          onPress={() => showSettings.set(true)}
        >
          <Text class="text-[12px] font-medium text-foreground">设置</Text>
        </View>
      </View>
    </View>
  );
}

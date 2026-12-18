/** 右键菜单公用件：分区标题、操作项、子菜单，以及各菜单共用的「打开方式 / 更多复制 / 自定义命令」。 */

import { Text, View, signal } from "nsh";
import { MenuItem, MenuSeparator, Submenu } from "nsh/base";

import {
  config,
  copyFilesToClipboard,
  copyText,
  openInCmd,
  openInFolderZipReplacer,
  openWithDefault,
  openWithDialog,
  openWithWinc,
  reveal,
  runCustomMenu,
  showProperties,
} from "../store";
import { openPathTerminal } from "../terminal";
import { cls, extOf, fileNameOf, parentPath } from "../ui";

export const MENU_POPUP =
  "min-w-(--z-208) rounded-(--z-8) border border-border bg-popover p-(--z-4) shadow-xl";
export const MENU_ITEM =
  "rounded-(--z-6) px-(--z-10) py-(--z-4) text-(length:--z-12) text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";
export const MENU_ITEM_DANGER = `${MENU_ITEM} text-destructive hover:bg-destructive/10 focus:bg-destructive/10`;

/** 攒一个「等菜单关完再做」的动作（弹输入框 / 确认框前必须先关菜单）。 */
export function useMenuLater() {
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

/** 菜单分区：只用细分隔线分组，不再显示小标题文字。 */
export function MenuSection(_props: { title: string }) {
  return <MenuSeparator class="my-(--z-4) h-px bg-border first:hidden" />;
}

/** 一条普通菜单项（可选危险样式 / 禁用 / testID）。 */
export function MenuAction(props: {
  label: string;
  onSelect: () => void;
  itemClass?: string;
  danger?: boolean;
  disabled?: boolean;
  testID?: string;
  key?: string | number;
}) {
  return (
    <MenuItem
      testID={props.testID}
      class={props.danger ? MENU_ITEM_DANGER : props.itemClass ?? MENU_ITEM}
      destructive={props.danger}
      disabled={props.disabled}
      onSelect={props.onSelect}
    >
      <Text class={cls("text-(length:--z-12)", props.danger && "text-destructive")}>
        {props.label}
      </Text>
    </MenuItem>
  );
}

/** 菜单里的分类子菜单触发器。 */
export function MenuSub(props: {
  label: string;
  testID?: string;
  itemClass?: string;
  disabled?: boolean;
  children?: any;
}) {
  return (
    <Submenu
      disabled={props.disabled}
      trigger={
        <View
          testID={props.testID}
          accessibilityLabel={props.label}
          class={cls(
            props.itemClass ?? MENU_ITEM,
            "flex-row items-center justify-between gap-(--z-16)",
          )}
        >
          <Text class="text-(length:--z-12)">{props.label}</Text>
          <Text class="text-(length:--z-10) text-muted-foreground">›</Text>
        </View>
      }
    >
      {props.children}
    </Submenu>
  );
}

/** 打开方式的扩展子菜单：默认程序 / winc / cmd / 底部终端 / 打开方式… / 属性。 */
export function OpenWithMenu(props: {
  path: () => string;
  isDir?: () => boolean;
  itemClass?: string;
  includeTerminal?: boolean;
  terminalLabel?: string;
  includeReveal?: boolean;
}) {
  const isDir = () => !!props.isDir?.();
  return (
    <MenuSub label="打开方式" testID="menu-open-with" itemClass={props.itemClass}>
      <MenuAction
        itemClass={props.itemClass}
        label="用系统默认程序打开"
        onSelect={() => void openWithDefault(props.path())}
      />
      <MenuAction
        itemClass={props.itemClass}
        label="用 winc 打开"
        onSelect={() => void openWithWinc(props.path())}
      />
      <MenuAction
        itemClass={props.itemClass}
        label="在命令提示符中打开"
        onSelect={() => void openInCmd(props.path())}
      />
      {props.includeTerminal !== false ? (
        <MenuAction
          itemClass={props.itemClass}
          label={props.terminalLabel ?? "在底部终端打开"}
          onSelect={() => openPathTerminal(props.path(), isDir())}
        />
      ) : null}
      {props.includeReveal ? (
        <MenuAction
          itemClass={props.itemClass}
          label="在资源管理器中定位"
          onSelect={() => void reveal(props.path())}
        />
      ) : null}
      {!isDir() ? (
        <MenuAction
          itemClass={props.itemClass}
          label="打开方式…"
          onSelect={() => void openWithDialog(props.path())}
        />
      ) : null}
      <MenuAction
        itemClass={props.itemClass}
        label="属性"
        onSelect={() => void showProperties(props.path())}
      />
    </MenuSub>
  );
}

/** FolderZipReplacer：只对 .zip 文件显示，把选中的压缩包传给它的「替换压缩包」区（待发送 zip）。 */
export function FolderZipReplacerMenu(props: {
  path: () => string;
  itemClass?: string;
}) {
  if (extOf(props.path()) !== "zip") return null;
  return (
    <MenuAction
      itemClass={props.itemClass}
      label="发送到 FolderZipReplacer"
      testID="menu-folder-zip-replacer"
      onSelect={() => void openInFolderZipReplacer(props.path())}
    />
  );
}

/** 复制子菜单：路径变体、文件名 / 目录、文件对象（可粘贴到资源管理器）与额外字段。 */
export function CopyMoreMenu(props: {
  path: () => string;
  name?: () => string;
  relativePath?: () => string;
  allPaths?: () => string[];
  extra?: () => Array<{ label: string; text: string; done?: string }>;
  itemClass?: string;
}) {
  const itemClass = props.itemClass;
  const files = () => {
    const all = props.allPaths?.() ?? [];
    return all.length > 0 ? all : [props.path()];
  };
  return (
    <MenuSub label="更多复制" testID="menu-copy-more" itemClass={itemClass}>
      <MenuAction
        itemClass={itemClass}
        label="复制带引号路径"
        onSelect={() => void copyText(`"${props.path()}"`, "已复制带引号路径")}
      />
      <MenuAction
        itemClass={itemClass}
        label="复制文件名"
        onSelect={() => void copyText(props.name?.() || fileNameOf(props.path()), "已复制文件名")}
      />
      <MenuAction
        itemClass={itemClass}
        label="复制所在目录"
        onSelect={() => void copyText(parentPath(props.path()) ?? props.path(), "已复制所在目录")}
      />
      {props.relativePath ? (
        <MenuAction
          itemClass={itemClass}
          label="复制相对路径"
          onSelect={() => void copyText(props.relativePath!() || fileNameOf(props.path()), "已复制相对路径")}
        />
      ) : null}
      {props.extra
        ? props.extra().map((x) => (
            <MenuAction
              key={x.label}
              itemClass={itemClass}
              label={x.label}
              onSelect={() => void copyText(x.text, x.done ?? `已复制${x.label.replace(/^复制/, "")}`)}
            />
          ))
        : null}
      <MenuAction
        itemClass={itemClass}
        label={files().length > 1 ? `复制选中的 ${files().length} 个文件（可粘贴到资源管理器）` : "复制文件（可粘贴到资源管理器）"}
        onSelect={() => void copyFilesToClipboard(files())}
      />
      {props.allPaths && props.allPaths().length > 1 ? (
        <MenuAction
          itemClass={itemClass}
          label="复制全部选中路径（每行一个）"
          onSelect={() => void copyText(props.allPaths!().join("\n"), "已复制选中路径")}
        />
      ) : null}
    </MenuSub>
  );
}

/** 配置里的自定义右键菜单：按适用目标与后缀过滤后收进「自定义命令」子菜单。 */
export function CustomMenusMenu(props: {
  target: "file" | "folder" | "group";
  path: () => string;
  groupName: () => string;
  folderName: () => string;
  line?: () => number;
  itemClass?: string;
}) {
  const matched = () => {
    const all = config()?.menus ?? [];
    const ext = props.target === "file" ? extOf(props.path()) : "";
    return all.filter((m) => {
      if (!m.enabled || m.target !== props.target) return false;
      if (props.target !== "file" || !m.extensions?.length) return true;
      return m.extensions.some((e) => e.trim().replace(/^\./, "").toLowerCase() === ext);
    });
  };
  if (matched().length === 0) return null;
  return (
    <MenuSub label="自定义命令" testID="menu-custom" itemClass={props.itemClass}>
      {matched().map((m) => (
        <MenuAction
          key={m.id}
          itemClass={props.itemClass}
          label={m.label}
          testID={`custom-menu-${m.id}`}
          onSelect={() =>
            void runCustomMenu(
              m.id,
              props.target,
              props.path(),
              props.groupName(),
              props.folderName(),
              props.line?.() ?? 0,
            )
          }
        />
      ))}
    </MenuSub>
  );
}

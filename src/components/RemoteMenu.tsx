/** 右键菜单里的「远程地址」子菜单：复制仓库地址 / 复制文件地址 / 浏览器打开。 */

import { Text, View } from "nsh";
import { MenuItem, Submenu } from "nsh/base";

import { copyRemoteFileUrl, copyRemoteRepoUrl, openRemoteUrl } from "../store";
import { cls } from "../ui";

/** 放在各处的 `ContextMenu` 里；三个操作项在选中时实时解析远程地址（带缓存）。 */
export function RemoteMenu(props: {
  itemClass: string;
  path: () => string;
  isDir?: () => boolean;
}) {
  return (
    <Submenu
      trigger={
        <View
          testID="remote-menu-trigger"
          accessibilityLabel="远程地址"
          class={cls(props.itemClass, "flex-row items-center justify-between gap-(--z-16)")}
        >
          <Text class="text-(length:--z-12) font-medium text-primary">远程地址</Text>
          <Text class="text-(length:--z-10) text-primary">›</Text>
        </View>
      }
    >
      <MenuItem
        testID="remote-copy-repo"
        class={props.itemClass}
        onSelect={() => copyRemoteRepoUrl(props.path(), !!props.isDir?.())}
      >
        <Text class="text-(length:--z-12)">复制仓库地址</Text>
      </MenuItem>
      <MenuItem
        testID="remote-copy-file"
        class={props.itemClass}
        onSelect={() => copyRemoteFileUrl(props.path(), !!props.isDir?.())}
      >
        <Text class="text-(length:--z-12)">
          {props.isDir?.() ? "复制文件夹地址" : "复制文件地址"}
        </Text>
      </MenuItem>
      <MenuItem
        testID="remote-open-browser"
        class={props.itemClass}
        onSelect={() => void openRemoteUrl(props.path(), !!props.isDir?.())}
      >
        <Text class="text-(length:--z-12)">在浏览器中打开</Text>
      </MenuItem>
    </Submenu>
  );
}

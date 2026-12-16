/** 右键菜单里的「发送到 Agent」子菜单：把选中的文件 / 文件夹加入桌面 Agent 的输入框。 */

import { Text, View } from "nsh";
import { MenuItem, Submenu } from "nsh/base";

import { agents, sendToAgent } from "../store";
import { cls } from "../ui";

/**
 * 放在各处的 `ContextMenu` 里。
 * `itemClass` 沿用所在菜单的菜单项样式；`paths` 在真正选中 Agent 时才求值，
 * 这样多选 / 右键改选后的当前选中项都能拿到。
 */
export function AgentMenu(props: { itemClass: string; paths: () => string[] }) {
  return (
    <Submenu
      trigger={
        <View
          testID="agent-menu-trigger"
          accessibilityLabel="发送到 Agent"
          class={cls(props.itemClass, "flex-row items-center justify-between gap-(--z-16)")}
        >
          <Text class="text-(length:--z-12) font-medium text-primary">发送到 Agent</Text>
          <Text class="text-(length:--z-10) text-primary">›</Text>
        </View>
      }
    >
      {agents().length === 0 ? (
        <MenuItem class={props.itemClass} disabled>
          <Text class="text-(length:--z-12)">未检测到可用 Agent</Text>
        </MenuItem>
      ) : (
        <Each of={agents()}>
          {(a) => (
            <MenuItem
              testID={`agent-item-${a().id}`}
              class={props.itemClass}
              disabled={!a().installed}
              onSelect={() => void sendToAgent(a().id, props.paths())}
            >
              <Text class="text-(length:--z-12)">
                {a().installed ? a().name : `${a().name}（未安装）`}
              </Text>
            </MenuItem>
          )}
        </Each>
      )}
    </Submenu>
  );
}

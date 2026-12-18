/** 右键菜单里的「发送到 Agent」子菜单：把选中的文件 / 文件夹交给本机可用 Agent。 */

import { Text, View, signal } from "nsh";
import { MenuItem, Submenu } from "nsh/base";

import { agents, sendToAgent, toast } from "../store";
import { openAgentTerminal } from "../terminal";
import { cls } from "../ui";

/** 子菜单展示策略：WorkBuddy / WorkBuddy AI 始终列出；其它 Agent 只列已探测到 / 已启用的。 */
function menuAgents() {
  return agents().filter((a) => a.kind === "protocol" || a.installed);
}

async function pickAgent(agentId: string, paths: string[]) {
  const launch = await sendToAgent(agentId, paths);
  if (!launch) return;
  if (launch.mode === "terminal" && launch.terminalId) {
    openAgentTerminal(launch);
  }
  toast(launch.message);
}

/**
 * 放在各处的 `ContextMenu` 里。
 * `itemClass` 沿用所在菜单的菜单项样式；`paths` 在真正选中 Agent 时才求值，
 * 这样多选 / 右键改选后的当前选中项都能拿到。
 */
export function AgentMenu(props: { itemClass: string; paths: () => string[] }) {
  const sending = signal<string | null>(null);
  const pick = async (agentId: string, paths: string[]) => {
    if (sending()) return;
    sending.set(agentId);
    try {
      await pickAgent(agentId, paths);
    } finally {
      sending.set(null);
    }
  };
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
      {menuAgents().length === 0 ? (
        <MenuItem class={props.itemClass} disabled>
          <Text class="text-(length:--z-12)">未检测到可用 Agent</Text>
        </MenuItem>
      ) : (
        <Each of={menuAgents()}>
          {(a) => (
            <MenuItem
              testID={`agent-item-${a().id}`}
              class={props.itemClass}
              disabled={!a().installed || sending() !== null}
              onSelect={() => void pick(a().id, props.paths())}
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

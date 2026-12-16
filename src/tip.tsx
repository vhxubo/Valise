/** tooltip 统一封装：nsh 的 View.tooltip 只接受 <Tooltip> 元素，传字符串不会渲染。
 *
 * 界面里所有 `tooltip={...}` 都经这里转成气泡，避免各处重复写样式。
 * 传空值时返回 undefined（nsh 认作没有 tooltip）。
 */

import { Text } from "nsh";
import { Tooltip } from "nsh/base";

const BUBBLE = "max-w-(--z-420) rounded-(--z-6) border border-border bg-popover px-(--z-8) py-(--z-4) shadow-xl";

export function tip(text?: string | null) {
  if (!text) return undefined;
  return (
    <Tooltip class={BUBBLE}>
      <Text class="text-(length:--z-11) leading-snug text-popover-foreground">{text}</Text>
    </Tooltip>
  );
}

/** 图标按钮：功能入口只露出图标，完整说明走 tooltip / accessibilityLabel。
 *
 * nsh 的原生控件没有内置图标集，这里沿用应用现有的字形图标风格；
 * 所有图标按钮共用同一套配色、尺寸与悬浮态，避免各界面各写一套。
 */

import { Text, View } from "nsh";

import { zoom } from "../store";
import { cls } from "../ui";
import { tip } from "../tip";

/** 界面里反复用到的字形。语义名与展示分离，后续换图标只改这里。 */
export const GLYPH = {
  search: "⌕",
  refresh: "↻",
  settings: "⚙",
  close: "✕",
  add: "+",
  vcs: "±",
  files: "▤",
  ext: ".*",
  text: "Aa",
  tree: "┬",
  flat: "☰",
  expand: "⊞",
  collapse: "⊟",
  activateAll: "◎",
  clearSelection: "⊘",
  scope: "◫",
  back: "←",
  up: "↑",
  down: "↓",
  open: "↗",
  copy: "⧉",
  history: "◷",
  preview: "▧",
  source: "{}",
  terminal: ">_",
  restart: "↻",
  collapsePanel: "⌄",
  commit: "✓",
  push: "↥",
  stage: "+",
  unstage: "−",
  discard: "✕",
  cancel: "✕",
  replace: "⇄",
} as const;

const TONE = {
  default: "text-foreground",
  muted: "text-muted-foreground",
  primary: "text-primary",
  danger: "text-destructive",
  warning: "text-warning",
  success: "text-success",
  onPrimary: "text-primary-foreground",
} as const;

export type IconTone = keyof typeof TONE;

/** 可点击的图标入口。`label` 同时作为 tooltip 与无障碍名。 */
export function IconButton(props: {
  glyph: string;
  label: string;
  tooltip?: string;
  testID?: string;
  onPress: () => void;
  tone?: IconTone;
  /** 字号（点）；内容区默认随页面缩放，标题栏传 fixed。 */
  size?: number;
  fixed?: boolean;
  class?: string;
  glyphClass?: string;
}) {
  const scale = () => (props.fixed ? 1 : zoom());
  return (
    <View
      testID={props.testID}
      role="button"
      accessibilityLabel={props.label}
      tooltip={tip(props.tooltip ?? props.label)}
      class={cls("items-center justify-center rounded-(--z-4) hover:bg-accent active:bg-accent/70", props.class)}
      onPress={props.onPress}
    >
      <Text
        class={cls("leading-none", TONE[props.tone ?? "muted"], props.glyphClass)}
        style={{ fontSize: (props.size ?? 11) * scale() }}
      >
        {props.glyph}
      </Text>
    </View>
  );
}

/** 只展示状态、不接收点击的图标。`label` 同样走 tooltip / 无障碍树。 */
export function IconBadge(props: {
  glyph: string;
  label: string;
  tooltip?: string;
  testID?: string;
  tone?: IconTone;
  size?: number;
  fixed?: boolean;
  class?: string;
  glyphClass?: string;
}) {
  const scale = () => (props.fixed ? 1 : zoom());
  return (
    <View
      testID={props.testID}
      accessibilityLabel={props.label}
      tooltip={tip(props.tooltip ?? props.label)}
      class={props.class}
    >
      <Text
        class={cls("leading-none", TONE[props.tone ?? "muted"], props.glyphClass)}
        style={{ fontSize: (props.size ?? 11) * scale() }}
      >
        {props.glyph}
      </Text>
    </View>
  );
}

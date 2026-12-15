/** 树状视图的公共部件：连续的层级引导线（每层一条贯穿整行高度的细竖线）。 */

import { View } from "nsh";

import { zoom } from "../store";

/**
 * 每一层画一列宽 14 的引导线，竖线用 View 绘制而不是字符，
 * 行与行之间不留纵向间隙，整条线从上到下连续不断开。
 */
export function TreeGuides(props: { count: number }) {
  const cols = Array.from({ length: Math.max(0, props.count) }, (_, i) => i);
  return (
    <>
      <Each of={cols}>
        {() => (
          <View class="shrink-0" style={{ width: 16 * zoom(), alignSelf: "stretch", flexDirection: "column" }}>
            <View class="bg-border" style={{ width: 1, marginLeft: 10 * zoom(), flex: 1 }} />
          </View>
        )}
      </Each>
    </>
  );
}

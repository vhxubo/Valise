/** 主内容区的页面缩放外壳：只缩放标题栏下面的内容，标题栏与系统窗口按钮保持原尺寸。 */

import { View, effect, keymap } from "nsh";

import { applyZoomTheme } from "../theme";
import {
  resetZoom,
  stepZoom,
  zoom,
  zoomFromWheel,
} from "../store";
import { consumeImageWheelClaim } from "../zoom";

// 绑在应用根：整个窗口都能用，输入框里也不夺键（这些组合键不是编辑键）。
// ctrl+plus 就是 Ctrl+=（nsh 的按键名按 US 布局的无 Shift 字符拼写）。
keymap.bind("ctrl+plus", () => stepZoom(1), { repeat: true });
keymap.bind("ctrl+minus", () => stepZoom(-1), { repeat: true });
keymap.bind("ctrl+0", () => resetZoom(), { repeat: true });

export function ZoomSurface(props: { children: any }) {
  // 缩放不走 transform（会缩放字形位图发虚）：改写主题里的长度 token，让控件与文字按新尺寸原生排版。
  effect(() => {
    applyZoomTheme(zoom());
  });

  return (
    <View
      testID="zoom-surface"
      class="flex-1"
      style={{ minWidth: 0, minHeight: 0, overflow: "hidden" }}
      onWheel={(e) => {
        if (!e.modifiers.control) return;
        // 图片预览里的 Ctrl+滚轮只缩放图片，不触发整页缩放。
        if (consumeImageWheelClaim()) return;
        zoomFromWheel(e.delta.y, e.deltaMode);
      }}
    >
      <View
        testID="zoom-content"
        style={{ width: "100%", height: "100%", minWidth: 0, minHeight: 0 }}
      >
        {props.children}
      </View>
    </View>
  );
}

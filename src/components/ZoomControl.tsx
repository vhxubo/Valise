/** 页面缩放控件：嵌在主区域底部状态条右端，随内容区一起缩放。 */

import { Text, View } from "nsh";

import { resetZoom, stepZoom, zoomLabel } from "../store";
import { tip } from "../tip";

export function ZoomControl() {
  return (
    <View
      testID="zoom-control"
      class="flex-row shrink-0 items-center gap-px rounded-(--z-4) border border-border bg-background/70 p-px"
    >
      <View
        testID="zoom-out"
        role="button"
        accessibilityLabel="缩小"
        tooltip={tip("缩小 (Ctrl+-)")}
        class="size-(--z-16) items-center justify-center rounded-(--z-4) hover:bg-accent active:bg-accent/70"
        onPress={() => stepZoom(-1)}
      >
        <Text class="text-(length:--z-11) leading-none text-muted-foreground">−</Text>
      </View>
      <View
        testID="zoom-reset"
        role="button"
        accessibilityLabel="恢复缩放"
        tooltip={tip("恢复 100% (Ctrl+0)")}
        class="min-w-(--z-32) items-center justify-center rounded-(--z-4) px-(--z-4) hover:bg-accent active:bg-accent/70"
        onPress={() => resetZoom()}
      >
        <Text class="text-(length:--z-10) font-medium text-foreground">{zoomLabel()}</Text>
      </View>
      <View
        testID="zoom-in"
        role="button"
        accessibilityLabel="放大"
        tooltip={tip("放大 (Ctrl+=)")}
        class="size-(--z-16) items-center justify-center rounded-(--z-4) hover:bg-accent active:bg-accent/70"
        onPress={() => stepZoom(1)}
      >
        <Text class="text-(length:--z-11) leading-none text-muted-foreground">+</Text>
      </View>
    </View>
  );
}

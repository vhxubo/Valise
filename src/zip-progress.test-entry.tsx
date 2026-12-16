/** 压缩进度弹窗的测试入口：直接驱动 zipProgress 信号渲染 Dialogs，避免真实压缩太快看不到。 */
import { Text, View, mount, signal } from "nsh";
import { Window } from "nsh/desktop";

import { Dialogs } from "./components/Dialogs";
import { zipProgress } from "./store";

const phase = signal("zip");

mount(() => (
  <Window
    id="zip-progress-test"
    title="zip progress"
    defaultSize={{ width: 1280, height: 820 }}
    titleBar={{ style: "hidden", height: 0 }}
  >
    <View class="bg-background" style={{ flex: 1, gap: 8, padding: 16 }}>
      <View testID="set-scan" onPress={() => {
        zipProgress.set({ jobId: "j", phase: "scan", done: 0, total: 0, current: "", message: "", ok: false });
        phase.set("scan");
      }} style={{ width: 140, height: 28 }} accessibilityLabel="set-scan">
        <Text>set-scan</Text>
      </View>
      <View testID="set-zip" onPress={() => {
        zipProgress.set({ jobId: "j", phase: "zip", done: 2, total: 4, current: "sub/b.txt", message: "", ok: false });
        phase.set("zip");
      }} style={{ width: 140, height: 28 }} accessibilityLabel="set-zip">
        <Text>set-zip</Text>
      </View>
      <View testID="poll-zip" onPress={() => {
        // 模拟轮询：前几次进度完全相同，最后一次才推进。
        for (let i = 0; i < 5; i++) {
          zipProgress.set({ jobId: "j", phase: "zip", done: 2, total: 4, current: "sub/b.txt", message: "", ok: false });
        }
        zipProgress.set({ jobId: "j", phase: "zip", done: 3, total: 4, current: "sub/c.txt", message: "", ok: false });
      }} style={{ width: 140, height: 28 }} accessibilityLabel="poll-zip">
        <Text>poll-zip</Text>
      </View>
      <View testID="clear" onPress={() => zipProgress.set(null)} style={{ width: 140, height: 28 }} accessibilityLabel="clear">
        <Text>clear</Text>
      </View>
      <Dialogs />
    </View>
  </Window>
));

/** 底部真实终端面板：标签与文件夹一一对应，shell 由设置决定，屏幕由 ConPTY 输出经 VT 解析后渲染。 */

import { Text, View, effect, keymap, signal, untracked } from "nsh";
import type { InputRef } from "nsh";
import { Input } from "nsh/base";
import type { TerminalLine } from "valise-native";

import {
  closePsTab,
  pollPsTabs,
  psActiveId,
  psActiveReady,
  psActiveTab,
  psPanelOpen,
  psTabs,
  resizePsTerminal,
  restartPsTab,
  switchPsTab,
  togglePsPanel,
  writePsInput,
} from "../terminal";
import { zoom } from "../store";
import { cls } from "../ui";

/** 与 ConPTY 网格匹配的等宽字体度量（基准 12px / 18px 行高；Consolas 字宽约 0.55em）。 */
const FONT_PX = 12;
const CELL_W = 6.6;
const CELL_H = 18;
const FONT_FAMILY = "Consolas, 'Cascadia Mono', 'Courier New', monospace";
const CURSOR_BG = "rgba(255, 255, 255, 0.35)";
const DEFAULT_FG = "#cccccc";
const DEFAULT_BG = "#0c0c0c";

// 有标签时可用 Ctrl+` 展开 / 收起底部终端面板。
keymap.bind("ctrl+`", () => {
  if (psTabs().length > 0) togglePsPanel();
});

/** 最近一次由 keymap 处理的特殊键时间：避免部分平台同时触发 onKeyPress 导致重复输入。 */
let lastKeymapAt = 0;

/** 把 keymap 里的特殊按键 / Ctrl 组合翻译成终端输入字节。 */
function keystrokeToTerminalData(keystroke: string): string {
  const table: Record<string, string> = {
    up: "\x1b[A",
    down: "\x1b[B",
    right: "\x1b[C",
    left: "\x1b[D",
    home: "\x1b[H",
    end: "\x1b[F",
    pageup: "\x1b[5~",
    pagedown: "\x1b[6~",
    delete: "\x1b[3~",
    insert: "\x1b[2~",
    escape: "\x1b",
    tab: "\t",
    "shift+tab": "\x1b[Z",
  };
  if (table[keystroke]) return table[keystroke];
  const m = /^ctrl\+([a-z])$/.exec(keystroke);
  if (m) return String.fromCharCode(m[1].charCodeAt(0) - 96);
  return "";
}

interface TermPiece {
  text: string;
  fg: string;
  bg: string;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  cursor: boolean;
  /** 光标前一段：仅用于测试断言光标与文本之间没有空白。 */
  beforeCursor: boolean;
}

/**
 * 把一行切成文本片段，并把光标作为其中一段插进去。
 *
 * 光标位置由后端按「终端单元格」换算成「显示字符下标」传过来（中文算一个字符），
 * 像素位置交给文本布局自然算出。旧的写法用 `cursorX * 固定字宽` 绝对定位，
 * 但中文走 fallback 字体后实际宽度并不是 2× 固定字宽，中文越多光标越靠右，
 * 于是光标前面出现一段空白。
 */
function buildPieces(line: TerminalLine, cursorChar: number): TermPiece[] {
  const pieces: TermPiece[] = [];
  const push = (text: string, style: Omit<TermPiece, "text" | "beforeCursor">) => {
    if (text) pieces.push({ text, ...style, beforeCursor: false });
  };
  const plain = (fg: string, bg: string) => ({
    fg,
    bg,
    bold: false,
    italic: false,
    underline: false,
    cursor: false,
  });
  let seen = 0;
  let placed = false;
  for (const run of line.runs) {
    const style = {
      fg: run.fg,
      bg: run.bg,
      bold: run.bold,
      italic: run.italic,
      underline: run.underline,
      cursor: false,
    };
    const chars = Array.from(run.text);
    if (!placed && cursorChar >= seen && cursorChar < seen + chars.length) {
      const at = cursorChar - seen;
      push(chars.slice(0, at).join(""), style);
      if (pieces.length) pieces[pieces.length - 1].beforeCursor = true;
      // 覆盖光标下的字符：宽字符会得到两格宽的光标块，与终端行为一致。
      push(chars[at], { ...style, bg: CURSOR_BG, cursor: true });
      push(chars.slice(at + 1).join(""), style);
      placed = true;
    } else {
      push(run.text, style);
    }
    seen += chars.length;
  }
  if (cursorChar < 0) return pieces;
  if (!placed) {
    // 光标落在行尾空白区：普通空格的宽度就是固定字宽，据此补到目标列。
    const pad = Math.max(0, cursorChar - seen);
    if (pad > 0) push(" ".repeat(pad), plain(DEFAULT_FG, DEFAULT_BG));
    if (pieces.length) pieces[pieces.length - 1].beforeCursor = true;
    push(" ", { ...plain(DEFAULT_FG, DEFAULT_BG), bg: CURSOR_BG, cursor: true });
  }
  return pieces;
}

/** 终端里的一行：按样式片段依次渲染，光标内联在文本流中。 */
function TermLine(props: {
  line: () => TerminalLine;
  cursorChar: () => number;
  lineHeight: number;
  fontSize: number;
}) {
  const pieces = buildPieces(props.line(), props.cursorChar());
  return (
    <View
      style={{
        height: props.lineHeight,
        flexDirection: "row",
        minWidth: 0,
        overflow: "hidden",
      }}
    >
      <Each of={pieces} key="index">
        {(piece) => (
          <Text
            testID={
              piece().cursor
                ? "ps-cursor"
                : piece().beforeCursor
                  ? "ps-cursor-prev"
                  : undefined
            }
            style={{
              fontFamily: FONT_FAMILY,
              fontSize: props.fontSize,
              lineHeight: props.lineHeight,
              color: piece().fg,
              backgroundColor: piece().bg,
              fontWeight: piece().bold ? "bold" : "normal",
              fontStyle: piece().italic ? "italic" : "normal",
              textDecorationLine: piece().underline ? "underline" : "none",
            }}
          >
            {piece().text}
          </Text>
        )}
      </Each>
    </View>
  );
}

export function PowerShellBar() {
  const captureText = signal("");
  const inputFocused = signal(false);
  let inputRef: InputRef | null = null;
  let lastWidth = 0;
  let lastHeight = 0;

  const active = () => psActiveTab();
  const lines = () => psActiveTab()?.lines ?? [];
  const fontPx = () => Math.max(8, FONT_PX * zoom());
  const cellW = () => CELL_W * zoom();
  const cellH = () => CELL_H * zoom();

  const measure = () => {
    const tab = psActiveTab();
    if (!tab || lastWidth <= 0 || lastHeight <= 0) return;
    const cols = Math.max(20, Math.floor(lastWidth / cellW()));
    const rows = Math.max(5, Math.floor(lastHeight / cellH()));
    resizePsTerminal(tab.id, cols, rows);
  };

  // 面板展开期间定时轮询各会话的屏幕快照。
  effect(() => {
    if (!psPanelOpen()) return;
    const tick = () => {
      void untracked(() => pollPsTabs());
    };
    tick();
    const timer = setInterval(tick, 50);
    return () => clearInterval(timer);
  });

  // 切换标签或会话就绪后，把键盘焦点交给终端输入层；缩放变化时重新计算网格尺寸。
  effect(() => {
    void psActiveId();
    void zoom();
    if (!psPanelOpen()) return;
    if (!psActiveReady()) return;
    untracked(() => {
      measure();
      inputRef?.focus();
    });
  });

  // 终端获得焦点时接管方向键 / Esc / Tab / Ctrl+字母等非文本按键。
  effect(() => {
    if (!psPanelOpen() || !inputFocused()) return;
    const handler = (ev: { keystroke: string }) => {
      const t = active();
      if (!t) return;
      const data = keystrokeToTerminalData(ev.keystroke.toLowerCase());
      if (!data) return;
      lastKeymapAt = Date.now();
      if (data === "\x03" || data === "\x1a") captureText.set("");
      writePsInput(t.id, data);
    };
    return keymap.bind(
      {
        up: handler,
        down: handler,
        left: handler,
        right: handler,
        home: handler,
        end: handler,
        pageup: handler,
        pagedown: handler,
        delete: handler,
        insert: handler,
        escape: handler,
        tab: handler,
        "shift+tab": handler,
        "ctrl+a": handler,
        "ctrl+b": handler,
        "ctrl+c": handler,
        "ctrl+d": handler,
        "ctrl+e": handler,
        "ctrl+f": handler,
        "ctrl+h": handler,
        "ctrl+k": handler,
        "ctrl+l": handler,
        "ctrl+n": handler,
        "ctrl+p": handler,
        "ctrl+r": handler,
        "ctrl+u": handler,
        "ctrl+w": handler,
        "ctrl+z": handler,
      },
      { when: "always" },
    );
  });

  const statusText = () => {
    const tab = active();
    if (!tab) return "";
    if (tab.error) return tab.error;
    if (!tab.ready) return "正在启动终端…";
    if (!tab.alive) return "终端已退出，点击「重启」重新打开。";
    return "";
  };

  return (
    <View
      testID="terminal-panel"
      class="flex-1 border-t border-border bg-card"
      style={{ minHeight: 0, minWidth: 0 }}
    >
      {/* 标签栏：每个标签对应一个文件夹，右侧固定重启 / 收起 */}
      <View
        class="flex-row items-center gap-(--z-6) border-b border-border bg-sidebar px-(--z-8) py-(--z-4)"
        style={{ minWidth: 0 }}
      >
        <Text class="shrink-0 font-mono text-(length:--z-11) font-semibold text-primary">{">_"}</Text>
        <View class="flex-1 flex-row items-center gap-(--z-2)" style={{ minWidth: 0, overflow: "hidden" }}>
          <Each of={psTabs()}>
            {(t) => (
              <View
                class={cls(
                  "flex-row items-center rounded-t-(--z-6) border border-b-0",
                  psActiveId() === t().id
                    ? "border-border bg-card"
                    : "border-transparent bg-transparent hover:bg-accent/60",
                )}
              >
                <View
                  testID={`terminal-tab-${t().id}`}
                  tooltip={t().shell ? `${t().folderPath} · ${t().shell}` : t().folderPath}
                  class="flex-row items-center gap-(--z-4) py-(--z-4) pl-(--z-8) pr-(--z-4)"
                  onPress={() => switchPsTab(t().id)}
                >
                  <View
                    class={cls(
                      "size-(--z-6) rounded-full",
                      !t().alive ? "bg-destructive" : t().ready ? "bg-success" : "bg-warning",
                    )}
                  />
                  <Text
                    class={cls(
                      "text-(length:--z-11)",
                      psActiveId() === t().id
                        ? "font-medium text-foreground"
                        : "text-muted-foreground",
                    )}
                  >
                    {t().title}
                  </Text>
                </View>
                <View
                  testID={`terminal-tab-close-${t().id}`}
                  role="button"
                  accessibilityLabel={`关闭 ${t().title}`}
                  tooltip="关闭标签并结束终端"
                  class="mr-(--z-4) size-(--z-16) items-center justify-center rounded-(--z-4) hover:bg-accent active:bg-accent/70"
                  onPress={() => closePsTab(t().id)}
                >
                  <Text class="text-(length:--z-11) leading-none text-muted-foreground">×</Text>
                </View>
              </View>
            )}
          </Each>
        </View>
        <View
          testID="ps-restart"
          role="button"
          accessibilityLabel="重启当前终端"
          tooltip="按当前设置重启当前标签的终端进程"
          class="shrink-0 rounded-(--z-4) px-(--z-6) py-(--z-2) hover:bg-accent active:bg-accent/70"
          onPress={() => {
            const t = active();
            if (t) restartPsTab(t.id);
          }}
        >
          <Text class="text-(length:--z-10) text-muted-foreground">重启</Text>
        </View>
        <View
          testID="ps-collapse"
          role="button"
          accessibilityLabel="收起终端面板"
          tooltip="收起面板（标签保留，可从文件夹再次打开）"
          class="shrink-0 rounded-(--z-4) px-(--z-6) py-(--z-2) hover:bg-accent active:bg-accent/70"
          onPress={() => togglePsPanel(false)}
        >
          <Text class="text-(length:--z-10) text-muted-foreground">收起</Text>
        </View>
      </View>

      {/* 真实终端屏幕：聚焦隐藏输入层，文本走 onKeyPress / 粘贴，特殊键走 keymap */}
      <View
        testID="ps-screen"
        accessibilityLabel={active() ? `${active()!.title} 终端` : "终端"}
        class="flex-1"
        style={{ minHeight: 0, minWidth: 0, backgroundColor: "#0c0c0c", overflow: "hidden" }}
        onPress={() => inputRef?.focus()}
        onLayout={(e) => {
          lastWidth = e.bounds.size.width;
          lastHeight = e.bounds.size.height;
          measure();
        }}
      >
        <View style={{ position: "relative", width: "100%", height: "100%", overflow: "hidden" }}>
          <Each of={lines()}>
            {(line, index) => (
              <TermLine
                line={line}
                cursorChar={() => {
                  const tab = active();
                  return tab && tab.alive && tab.cursorVisible && index() === tab.cursorY
                    ? tab.cursorChar
                    : -1;
                }}
                lineHeight={cellH()}
                fontSize={fontPx()}
              />
            )}
          </Each>
          {/* 不可见的按键捕获层：真实 Input 负责拿键盘焦点；文本 / 退格 / 回车 / 粘贴在此转发 */}
          <Input
            testID="ps-capture"
            ref={(r) => {
              inputRef = r;
            }}
            value={captureText()}
            caret={false}
            submitBehavior="submit"
            pasteBehavior="report"
            class="p-0"
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              right: 0,
              bottom: 0,
              opacity: 0.01,
              color: "transparent",
              backgroundColor: "transparent",
            }}
            onChange={(e) => captureText.set(e.value)}
            onFocus={() => inputFocused.set(true)}
            onBlur={() => inputFocused.set(false)}
            onKeyPress={(e) => {
              const t = active();
              if (!t) return;
              if (Date.now() - lastKeymapAt < 60) return;
              const key = e.key;
              if (key === "Enter") return;
              if (key === "Backspace") {
                writePsInput(t.id, "\x7f");
                return;
              }
              if (key === "Tab") {
                writePsInput(t.id, "\t");
                return;
              }
              if (key === " " || key === "Space" || key === "Spacebar") {
                writePsInput(t.id, " ");
                return;
              }
              if (key.length === 1) writePsInput(t.id, key);
            }}
            onSubmit={() => {
              const t = active();
              captureText.set("");
              if (t) writePsInput(t.id, "\r");
            }}
            onPaste={(e) => {
              const t = active();
              if (!t || !e.text) return;
              writePsInput(t.id, e.text.replace(/\r?\n/g, "\r"));
            }}
          />
          {statusText() ? (
            <View
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                right: 0,
                bottom: 0,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: "rgba(12, 12, 12, 0.82)",
              }}
            >
              <Text
                testID="ps-status"
                style={{
                  fontFamily: FONT_FAMILY,
                  fontSize: fontPx(),
                  color: active()?.error ? "#e74856" : "#cccccc",
                }}
              >
                {statusText()}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

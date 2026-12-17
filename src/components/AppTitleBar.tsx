/** 自绘标题栏：侧栏开关 + 命令面板搜索区（内嵌模式切换 / 输入框 / 搜索按钮）+ 右侧工具状态与设置入口。
 *
 * 窗口使用 `titleBar: { style: "hidden" }` 后，系统窗口按钮仍保留在右上角；
 * `nsh/base` 的 `TitleBar` 负责拖动窗口、双击最大化，并自动在右侧让出窗口按钮的宽度。
 * 所以标题栏自身不写左右内边距，内容区的间距都放在里面的视图上。
 *
 * 标题栏不参与页面缩放（ZoomSurface 只包住下方内容区），所以这里一律用固定像素，
 * 不引用 `--z-*` token，避免放大页面时标题栏内控件被撑出 32px 高度。
 */

import { Overlay, Scroll, Text, View, effect, keymap, signal } from "nsh";
import { Input, TitleBar } from "nsh/base";

import {
  clearSearch,
  loading,
  mode,
  paletteInput,
  parsePaletteInput,
  query,
  setPaletteInput,
  showSettings,
  sidebarOpen,
  submitPaletteInput,
  switchMode,
  toggleSidebar,
  tools,
  vcsLoading,
  vcsScopeReady,
  type SearchMode,
} from "../store";
import {
  paletteEntries,
  type PaletteEntry,
  type PaletteModeEntry,
} from "../palette";
import { cls } from "../ui";
import { GLYPH, IconButton } from "./IconButton";
import { tip } from "../tip";

/** 标题栏高度（点），与 App.tsx 里 Window 的 titleBar.height 保持一致。 */
export const TITLEBAR_HEIGHT = 32;

/** 搜索胶囊的视图引用（命令面板 Overlay 的锚点）与输入框引用，供快捷键聚焦使用。 */
let searchAnchor: any = null;
let searchInputRef: any = null;

/** 命令面板是否展开（仅当输入框聚焦且有待选项时可见）与当前高亮下标。 */
const paletteOpen = signal(false);
const paletteIndex = signal(0);

/** Ctrl+K：聚焦搜索框并全选，直接输入 `>` 或模式前缀即可切换。 */
keymap.bind("mod+k", () => {
  paletteOpen.set(true);
  searchInputRef?.focus();
  const len = paletteInput().length;
  if (len > 0) searchInputRef?.setSelection(0, len);
});

/** 解析当前输入的有效模式（前缀优先于当前模式）。 */
function effectiveParse() {
  return parsePaletteInput(paletteInput(), mode());
}

function paletteVisible(): boolean {
  return paletteOpen() && paletteEntries().length > 0;
}

function commandEmpty(): boolean {
  return paletteOpen() && paletteInput().startsWith(">") && paletteEntries().length === 0;
}

/** 上下方向键在命令面板里循环移动高亮项。 */
function moveHighlight(delta: number) {
  const list = paletteEntries();
  if (list.length === 0) return;
  const cur = Math.min(paletteIndex(), list.length - 1);
  paletteIndex.set((cur + delta + list.length) % list.length);
}

/** 侧栏开关图标：带左侧分栏的小窗口；展开时左栏填主色，收起时只留淡色占位。 */
function SidebarIcon(props: { open: boolean }) {
  return (
    <View
      class={cls(
        "h-3.5 w-4 flex-row items-center gap-[2px] rounded-[3px] border p-[2px]",
        props.open ? "border-primary/70" : "border-muted-foreground/70",
      )}
    >
      <View
        class={cls(
          "h-2 w-[4px] rounded-[1px]",
          props.open ? "bg-primary" : "bg-muted-foreground/25",
        )}
      />
      <View class="h-2 flex-1 rounded-[1px] bg-muted-foreground/15" />
    </View>
  );
}

/** 输入框内置的模式分段：图标 + tooltip，固定 20px 高，不参与内容区缩放。 */
function TitleSeg(props: {
  active: boolean;
  glyph: string;
  label: string;
  onPress: () => void;
  testID: string;
}) {
  return (
    <IconButton
      testID={props.testID}
      glyph={props.glyph}
      label={props.label}
      size={11}
      fixed
      tone={props.active ? "default" : "muted"}
      class={cls(
        "h-[20px] min-w-[22px] rounded-full px-1.5",
        props.active ? "bg-card shadow-sm" : "hover:bg-accent/70",
      )}
      glyphClass={props.active ? "font-medium" : undefined}
      onPress={props.onPress}
    />
  );
}

/** 标题栏右侧的工具状态：只留状态点，名称与版本走 tooltip。 */
function ToolDot(props: { name: string; ok: () => boolean; tip: () => string }) {
  return (
    <View
      testID={`title-tool-${props.name}`}
      accessibilityLabel={props.name}
      tooltip={tip(props.tip())}
      class="h-[22px] w-[14px] items-center justify-center rounded-[4px]"
    >
      <View class={cls("size-[6px] rounded-full", props.ok() ? "bg-success" : "bg-destructive")} />
    </View>
  );
}

/** 输入框占位文案随有效模式 / 命令前缀变化。 */
function searchPlaceholder(): string {
  const parsed = effectiveParse();
  if (parsed.kind === "command") return "输入命令筛选：设置 / 刷新 / 分组 / 视图…";
  return parsed.mode === "files"
    ? "文件名关键词，或 *.ps1 / *app*"
    : parsed.mode === "text"
      ? "要搜索的文本内容（按字面量）"
      : "筛选路径关键词（输入即筛选，留空看全部）";
}

/** 命令面板的一行：模式（带前缀提示与当前标记）或命令。 */
function PaletteRow(props: {
  entry: () => PaletteEntry;
  active: () => boolean;
  onRun: () => void;
}) {
  return (
    <View
      testID={`palette-item-${props.entry().id}`}
      role="button"
      accessibilityLabel={props.entry().label}
      class={cls(
        "flex-row items-center gap-2 rounded-[5px] px-2 py-[5px]",
        props.active() ? "bg-accent" : "hover:bg-accent/60 active:bg-accent/80",
      )}
      onPress={props.onRun}
    >
      <Text class="w-[16px] text-center text-[11px] leading-none text-muted-foreground">
        {props.entry().glyph}
      </Text>
      <Text class="shrink-0 text-[12px] font-medium text-foreground">
        {props.entry().label}
      </Text>
      {props.entry().kind === "mode" && (props.entry() as PaletteModeEntry).active ? (
        <View class="rounded-full bg-primary/10 px-1.5 py-px">
          <Text class="text-[9px] font-medium text-primary">当前</Text>
        </View>
      ) : null}
      <Text class="flex-1 text-[10px] text-muted-foreground truncate">
        {props.entry().hint}
      </Text>
      {props.entry().kind === "mode" ? (
        <Text class="shrink-0 rounded-[3px] bg-muted px-1 py-px font-mono text-[9px] text-muted-foreground">
          {(props.entry() as PaletteModeEntry).sigil} ␣
        </Text>
      ) : null}
    </View>
  );
}

export function AppTitleBar() {
  // 面板展开期间接管上下方向键（输入框聚焦时也生效；面板收起即解绑，不影响其它输入框）。
  effect(() => {
    if (!paletteVisible()) return;
    return keymap.bind(
      {
        down: () => moveHighlight(1),
        up: () => moveHighlight(-1),
      },
      { when: "always", overFocused: true },
    );
  });

  const effectiveMode = (): SearchMode => effectiveParse().mode;
  const vcsBlocked = () => effectiveMode() === "vcs" && !vcsScopeReady();
  const searchLabel = () => {
    if (paletteInput().startsWith(">")) return "执行";
    return effectiveMode() === "vcs"
      ? vcsLoading()
        ? "读取中…"
        : "刷新"
      : loading()
        ? "搜索中…"
        : "搜索";
  };

  /** 执行高亮的命令 / 模式项。 */
  const runEntry = (entry: PaletteEntry) => {
    paletteOpen.set(false);
    paletteIndex.set(0);
    if (entry.kind === "mode") {
      switchMode(entry.mode);
      // 把模式前缀写进输入框，用户接着打关键词即可，无需再去别处切换。
      setPaletteInput(`${entry.sigil} `);
      searchInputRef?.focus();
      if (searchInputRef) searchInputRef.setSelection(paletteInput().length);
      return;
    }
    // 命令：输入框恢复为执行前的搜索词（清空类命令会在执行时自行清空）。
    setPaletteInput(query());
    entry.run();
  };

  const handleSubmit = async () => {
    if (paletteVisible()) {
      const list = paletteEntries();
      const entry = list[Math.min(paletteIndex(), list.length - 1)];
      if (entry) runEntry(entry);
      return;
    }
    if (commandEmpty()) {
      paletteOpen.set(false);
      return;
    }
    paletteOpen.set(false);
    await submitPaletteInput();
  };

  const pickMode = (next: SearchMode) => {
    paletteOpen.set(false);
    paletteIndex.set(0);
    switchMode(next);
  };

  return (
    <>
    <TitleBar testID="app-titlebar" class="h-8 flex-row items-center gap-1.5 border-b border-border bg-sidebar">
      {/* 左侧区：与右侧等分弹性空间，侧栏开关靠左 */}
      <View class="flex-1 flex-row items-center gap-1.5" style={{ minWidth: 0 }}>
        <View
          testID="sidebar-toggle"
          role="button"
          accessibilityLabel={sidebarOpen() ? "收起侧边栏" : "展开侧边栏"}
          tooltip={tip(sidebarOpen() ? "收起侧边栏" : "展开侧边栏")}
          class="ml-1.5 size-7 shrink-0 items-center justify-center rounded-md hover:bg-accent active:bg-accent/70"
          onPress={() => toggleSidebar()}
        >
          <SidebarIcon open={sidebarOpen()} />
        </View>
      </View>

      {/* 中部命令面板：模式切换内嵌在胶囊左侧，输入框支持模式前缀与 `>` 命令。
          输入框与清空、搜索按钮收进同一个圆角外框，视觉整齐且不抢宽度。 */}
      <View
        testID="search-bar"
        ref={(r) => {
          searchAnchor = r;
        }}
        class="h-[26px] flex-row items-center gap-1 rounded-full border border-border bg-background pl-1 pr-[3px]"
        style={{ flexBasis: 440, flexGrow: 1, flexShrink: 1, maxWidth: 440, minWidth: 0 }}
      >
        {/* 一级模式：变更 / 文件名 / 文本；前缀输入时高亮会实时跟随目标模式 */}
        <View class="h-[22px] shrink-0 flex-row items-center gap-0.5 rounded-full bg-muted p-0.5">
          <TitleSeg
            testID="mode-vcs"
            active={effectiveMode() === "vcs"}
            glyph={GLYPH.vcs}
            label="变更"
            onPress={() => pickMode("vcs")}
          />
          <TitleSeg
            testID="mode-files"
            active={effectiveMode() === "files"}
            glyph={GLYPH.files}
            label="文件名"
            onPress={() => pickMode("files")}
          />
          <TitleSeg
            testID="mode-text"
            active={effectiveMode() === "text"}
            glyph={GLYPH.text}
            label="文本"
            onPress={() => pickMode("text")}
          />
        </View>
        <Input
          testID="search-input"
          ref={(r) => {
            searchInputRef = r;
          }}
          class="h-[24px] flex-1 border-0 bg-transparent px-0 text-[12px] text-foreground"
          style={{ flex: 1, minWidth: 0 }}
          value={paletteInput()}
          placeholder={searchPlaceholder()}
          submitBehavior="submit"
          onSubmit={() => void handleSubmit()}
          onFocus={() => paletteOpen.set(true)}
          onChange={(e) => {
            const next = e.value;
            setPaletteInput(next);
            paletteIndex.set(0);
            paletteOpen.set(next.startsWith(">") || next.trim() === "");
          }}
        />
        {paletteInput() ? (
          <View
            testID="search-clear"
            tooltip={tip("清空搜索（Esc）")}
            class="size-[20px] shrink-0 items-center justify-center rounded-full hover:bg-accent active:bg-accent/70"
            onPress={() => {
              paletteOpen.set(false);
              paletteIndex.set(0);
              clearSearch();
            }}
          >
            <Text class="text-[13px] leading-none text-muted-foreground">×</Text>
          </View>
        ) : null}
        <View
          testID="search-button"
          role="button"
          accessibilityLabel={searchLabel()}
          tooltip={tip(
            vcsBlocked()
              ? "先在左侧选择文件夹，或点「查看全部变更」"
              : paletteInput().startsWith(">")
                ? "执行当前高亮的命令"
                : searchLabel(),
          )}
          class={cls(
            "h-[20px] w-[22px] shrink-0 items-center justify-center rounded-full p-0",
            vcsBlocked() && !paletteVisible() ? "bg-muted" : "bg-primary hover:bg-primary/90 active:bg-primary/80",
          )}
          onPress={() => {
            if (vcsBlocked() && !paletteVisible()) return;
            void handleSubmit();
          }}
        >
          <Text
            class={cls(
              "text-[12px] font-medium leading-none",
              vcsBlocked() && !paletteVisible() ? "text-muted-foreground" : "text-primary-foreground",
            )}
          >
            {paletteInput().startsWith(">")
              ? "↵"
              : effectiveMode() === "vcs"
                ? GLYPH.refresh
                : GLYPH.search}
          </Text>
        </View>
      </View>

      {/* 右侧功能区：与左侧等分弹性空间，工具状态 + 设置靠右，紧贴系统窗口按钮左侧 */}
      <View
        class="mr-1.5 flex-1 flex-row items-center justify-end gap-1"
        style={{ minWidth: 0 }}
      >
        <ToolDot
          name="fd"
          ok={() => !!tools()?.fd.available}
          tip={() => (tools()?.fd.available ? `fd ${tools()?.fd.version || ""}` : "未检测到 fd")}
        />
        <ToolDot
          name="rg"
          ok={() => !!tools()?.rg.available}
          tip={() => (tools()?.rg.available ? `rg ${tools()?.rg.version || ""}` : "未检测到 rg")}
        />
        <View class="h-4 w-px bg-border" />
        <IconButton
          testID="titlebar-settings"
          glyph={GLYPH.settings}
          label="设置"
          size={14}
          fixed
          class="size-[24px] hover:bg-accent active:bg-accent/70"
          onPress={() => showSettings.set(true)}
        />
      </View>
    </TitleBar>
    {/* 命令面板下拉：空输入时列出模式 + 常用命令，`>` 后按命令名称过滤 */}
    {paletteVisible() ? (
      <Overlay
        anchor={searchAnchor}
        placement="bottom"
        align="start"
        offset={6}
        margin={8}
        onPressOutside={() => paletteOpen.set(false)}
        onCancel={() => paletteOpen.set(false)}
      >
        <View
          testID="command-palette"
          class="w-[440px] gap-[1px] rounded-[8px] border border-border bg-popover p-1 shadow-xl"
        >
          <Scroll class="max-h-[320px]">
            <View class="gap-[1px]">
              <Each of={paletteEntries()}>
                {(entry, index) => (
                  <PaletteRow
                    entry={entry}
                    active={() => index() === paletteIndex()}
                    onRun={() => {
                      const e = entry();
                      if (e) runEntry(e);
                    }}
                  />
                )}
              </Each>
            </View>
          </Scroll>
          <View class="mt-1 flex-row items-center gap-2 border-t border-border px-2 pt-1.5">
            <Text class="text-[10px] text-muted-foreground">↑↓ 选择 · Enter 执行 · Esc 关闭</Text>
            <View style={{ flex: 1 }} />
            <Text class="font-mono text-[9px] text-muted-foreground">
              f ␣ 文件名 · t ␣ 文本 · v ␣ 变更 · &gt; 命令
            </Text>
          </View>
        </View>
      </Overlay>
    ) : null}
    {commandEmpty() ? (
      <Overlay
        anchor={searchAnchor}
        placement="bottom"
        align="start"
        offset={6}
        margin={8}
        onPressOutside={() => paletteOpen.set(false)}
        onCancel={() => paletteOpen.set(false)}
      >
        <View
          testID="command-palette-empty"
          class="w-[440px] rounded-[8px] border border-border bg-popover px-3 py-2 shadow-xl"
        >
          <Text class="text-[11px] text-muted-foreground">没有匹配的命令</Text>
        </View>
      </Overlay>
    ) : null}
    </>
  );
}

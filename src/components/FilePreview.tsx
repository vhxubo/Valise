/**
 * 预览相关组件：
 * - `FileContentPane`：右栏单栏文件预览（搜索结果 / 文件夹浏览共用，不再内嵌目录列表）；
 * - `DirBrowsePane`：左栏浏览态（当前文件夹的目录条目 + 面包屑操作）。
 */

import { Image, Scroll, Text, View, effect, keymap, signal } from "nsh";
import { ContextMenu, Editor, Input, TextView } from "nsh/base";
import type { EditorRef, EditorSearch } from "nsh/base";
import type { DirEntry, FilePreview } from "valise-native";

import {
  askRename,
  askTrashPath,
  browseChildData,
  browseChildEntry,
  browseChildLoading,
  browseDirData,
  browseDirEntry,
  browseDirLoading,
  browseDirPath,
  browseDirSelected,
  browseUp,
  closePreview,
  copyPath,
  dragOutPaths,
  imageZoom,
  imageZoomFromWheel,
  imageZoomLabel,
  isDragOut,
  isMarkdownPreview,
  markdownViewMode,
  mode,
  closePreviewFind,
  focusPreviewEditor,
  openElevated,
  openInPowerShell,
  openPath,
  openPreviewFind,
  previewData,
  previewFindCaseSensitive,
  previewFindNext,
  previewFindOpen,
  previewFindPrevious,
  previewFindQuery,
  previewFindRegex,
  previewFindResult,
  previewFindWholeWord,
  previewLoading,
  previewTarget,
  query,
  registerPreviewFindEditor,
  reveal,
  setMarkdownViewMode,
  setPreviewFindResult,
  togglePreviewFind,
  zipDir,
  zoom,
} from "../store";
import { cls, fileNameOf, formatBytes, isDoubleClick } from "../ui";
import { formatTimestamp } from "../vcs";
import { AgentMenu } from "./AgentMenu";
import { RemoteMenu } from "./RemoteMenu";
import { FileIcon, FolderIcon } from "./FileIcon";
import { GLYPH, IconButton } from "./IconButton";
import {
  CopyMoreMenu,
  CustomMenusMenu,
  FolderZipReplacerMenu,
  MenuAction,
  MenuSection,
  OpenWithMenu,
  useMenuLater,
} from "./Menus";
import { tip } from "../tip";

const DIR_MENU_ITEM =
  "rounded-(--z-6) px-(--z-10) py-(--z-4) text-(length:--z-12) text-popover-foreground hover:bg-accent focus:bg-accent active:bg-accent/70";
const DIR_MENU_ITEM_DANGER = `${DIR_MENU_ITEM} text-destructive`;

/** Ctrl+F：在当前文本预览里打开独立查找栏（渲染态 Markdown 先切到源码，才能用编辑器查找）。 */
keymap.bind("mod+f", () => {
  const data = previewData();
  if (!data || data.kind !== "text") return;
  if (isMarkdownPreview(data) && markdownViewMode() === "rendered") setMarkdownViewMode("source");
  openPreviewFind();
});

/** 预览区顶部的小图标按钮（打开 / 所在目录 / 复制路径）。 */
function ActionButton(props: {
  glyph: string;
  label: string;
  testID: string;
  primary?: boolean;
  onPress: () => void;
}) {
  return (
    <IconButton
      testID={props.testID}
      glyph={props.glyph}
      label={props.label}
      size={12}
      tone={props.primary ? "onPrimary" : "muted"}
      class={cls(
        "size-(--z-20) shrink-0 rounded-(--z-4) active:opacity-80",
        props.primary
          ? "bg-primary hover:bg-primary/90"
          : "border border-border bg-background hover:bg-accent active:bg-accent/70",
      )}
      onPress={props.onPress}
    />
  );
}

/** 元信息胶囊。 */
function Pill(props: { text: string; tone?: "primary" | "muted"; testID?: string }) {
  return (
    <View
      testID={props.testID}
      class={cls(
        "shrink-0 rounded-full px-(--z-6) py-px",
        props.tone === "primary" ? "bg-primary/10" : "bg-muted",
      )}
    >
      <Text
        class={cls(
          "text-(length:--z-10)",
          props.tone === "primary" ? "font-medium text-primary" : "text-muted-foreground",
        )}
      >
        {props.text}
      </Text>
    </View>
  );
}

/** Markdown 文件的「预览 / 源码」切换（仅 Markdown 文本显示）。 */
function MarkdownModeToggle() {
  const rendered = () => markdownViewMode() === "rendered";
  return (
    <View
      testID="markdown-mode-toggle"
      class="flex-row shrink-0 items-center rounded-(--z-4) border border-border p-px"
    >
      <IconButton
        testID="preview-mode-rendered"
        glyph={GLYPH.preview}
        label="预览"
        size={11}
        tone={rendered() ? "onPrimary" : "muted"}
        class={cls(
          "size-(--z-20) rounded-(--z-3) active:opacity-80",
          rendered() ? "bg-primary" : "hover:bg-accent",
        )}
        onPress={() => setMarkdownViewMode("rendered")}
      />
      <IconButton
        testID="preview-mode-source"
        glyph={GLYPH.source}
        label="源码"
        size={10}
        tone={!rendered() ? "onPrimary" : "muted"}
        class={cls(
          "size-(--z-20) rounded-(--z-3) active:opacity-80",
          !rendered() ? "bg-primary" : "hover:bg-accent",
        )}
        onPress={() => setMarkdownViewMode("source")}
      />
    </View>
  );
}

/**
 * 预览面板内的独立查找栏：只作用于当前文件，与标题栏全局搜索无关。
 * 选项（大小写 / 全词 / 正则）交给只读编辑器内置的查找高亮处理。
 */
function PreviewFindBar() {
  const result = previewFindResult;
  const matchText = () => {
    const r = result();
    if (r.error) return r.error;
    if (!previewFindQuery().trim()) return "";
    return r.count === 0 ? "无匹配" : `${(r.current ?? 0) + 1}/${r.count}`;
  };
  return (
    <View
      testID="preview-find-bar"
      class="flex-row shrink-0 items-center gap-(--z-4) border-b border-border bg-muted/40 px-(--z-8) py-(--z-3)"
      style={{ minWidth: 0 }}
    >
      <Input
        testID="preview-find-input"
        class="h-(--z-24) min-w-0 flex-1 rounded-(--z-4) border border-input bg-background px-(--z-8) text-(length:--z-11) text-foreground"
        style={{ flex: 1, minWidth: 0 }}
        value={previewFindQuery()}
        placeholder="在当前文件中查找"
        autoFocus
        selectTextOnFocus
        submitBehavior="submit"
        onChange={(e) => previewFindQuery.set(e.value)}
        onSubmit={() => previewFindNext()}
      />
      <Text
        testID="preview-find-count"
        class={cls(
          "shrink-0 text-(length:--z-10) tabular-nums",
          result().error ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {matchText()}
      </Text>
      <IconButton
        testID="preview-find-prev"
        glyph={GLYPH.up}
        label="上一个匹配"
        size={11}
        onPress={() => previewFindPrevious()}
      />
      <IconButton
        testID="preview-find-next"
        glyph={GLYPH.down}
        label="下一个匹配"
        size={11}
        onPress={() => previewFindNext()}
      />
      <View
        testID="preview-find-case"
        role="button"
        accessibilityLabel="区分大小写"
        tooltip={tip("区分大小写 (Aa)")}
        class={cls(
          "h-(--z-20) shrink-0 items-center justify-center rounded-(--z-4) border px-(--z-4)",
          previewFindCaseSensitive()
            ? "border-primary bg-primary/10"
            : "border-border hover:bg-accent",
        )}
        onPress={() => previewFindCaseSensitive.set(!previewFindCaseSensitive())}
      >
        <Text
          class={cls(
            "text-(length:--z-10) leading-none",
            previewFindCaseSensitive() ? "font-semibold text-primary" : "text-muted-foreground",
          )}
        >
          Aa
        </Text>
      </View>
      <View
        testID="preview-find-word"
        role="button"
        accessibilityLabel="全词匹配"
        tooltip={tip("全词匹配")}
        class={cls(
          "h-(--z-20) shrink-0 items-center justify-center rounded-(--z-4) border px-(--z-4)",
          previewFindWholeWord()
            ? "border-primary bg-primary/10"
            : "border-border hover:bg-accent",
        )}
        onPress={() => previewFindWholeWord.set(!previewFindWholeWord())}
      >
        <Text
          class={cls(
            "text-(length:--z-10) leading-none",
            previewFindWholeWord() ? "font-semibold text-primary" : "text-muted-foreground",
          )}
        >
          ab
        </Text>
      </View>
      <View
        testID="preview-find-regex"
        role="button"
        accessibilityLabel="正则表达式"
        tooltip={tip("正则表达式")}
        class={cls(
          "h-(--z-20) shrink-0 items-center justify-center rounded-(--z-4) border px-(--z-4)",
          previewFindRegex() ? "border-primary bg-primary/10" : "border-border hover:bg-accent",
        )}
        onPress={() => previewFindRegex.set(!previewFindRegex())}
      >
        <Text
          class={cls(
            "text-(length:--z-10) leading-none",
            previewFindRegex() ? "font-semibold text-primary" : "text-muted-foreground",
          )}
        >
          .*
        </Text>
      </View>
      <IconButton
        testID="preview-find-close"
        glyph={GLYPH.close}
        label="关闭查找 (Esc)"
        size={11}
        onPress={() => {
          closePreviewFind();
          focusPreviewEditor();
        }}
      />
    </View>
  );
}

/** 无法以文本 / 图片展示时的占位说明。 */
function Placeholder(props: { glyph: string; title: string; hint: string; testID?: string }) {
  return (
    <View testID={props.testID} class="flex-1 items-center justify-center gap-(--z-6) p-(--z-16)">
      <View class="size-(--z-36) items-center justify-center rounded-(--z-12) border border-border bg-muted/50">
        <Text class="font-mono text-(length:--z-13) text-muted-foreground">{props.glyph}</Text>
      </View>
      <Text class="text-(length:--z-12) font-medium text-foreground">{props.title}</Text>
      <Text class="max-w-(--z-320) text-center text-(length:--z-10) leading-relaxed text-muted-foreground">
        {props.hint}
      </Text>
    </View>
  );
}

function kindLabel(p: FilePreview | null): string {
  switch (p?.kind) {
    case "text":
      return isMarkdownPreview(p) ? "Markdown" : "只读预览";
    case "image":
      return "图片";
    case "binary":
      return "二进制";
    case "empty":
      return "空文件";
    case "directory":
      return "文件夹";
    case "missing":
      return "无法预览";
    default:
      return "读取中…";
  }
}

/** 菜单里要弹对话框时先存起来，菜单真正关完再弹（否则浮层会卡住）。 */
function useLater() {
  const pending = signal<null | (() => void)>(null);
  return {
    set(fn: () => void) {
      pending.set(fn);
    },
    flush() {
      const fn = pending();
      pending.set(null);
      if (fn) fn();
    },
  };
}

/** 目录条目单击延迟：留出双击判定窗口，避免一单击就切换掉列表。 */
const dirClick: { at: number; key: string; timer: any; pending: (() => void) | null } = {
  at: 0,
  key: "",
  timer: null,
  pending: null,
};

function cancelPendingDirClick() {
  if (dirClick.timer) {
    clearTimeout(dirClick.timer);
    dirClick.timer = null;
  }
  dirClick.pending = null;
}

/** 浏览态目录列表里的一行：单击目录 / 文件选中并在右栏展示，双击系统打开。 */
function DirEntryRow(props: {
  entry: () => DirEntry;
  testID: string;
  selected?: () => boolean;
  onSelect: (entry: DirEntry) => void;
}) {
  const e = props.entry;
  const later = useLater();
  const row = (
    <View
      testID={props.testID}
      tooltip={tip(e().path)}
      class={cls(
        "h-(--z-28) flex-row items-center gap-(--z-6) rounded-(--z-4) px-(--z-6)",
        props.selected?.()
          ? "bg-primary/10"
          : "hover:bg-accent/60 active:bg-accent/80",
      )}
      style={{ minWidth: 0 }}
      // 横向拖动 = 把路径文本放到剪贴板，供拖出到外部程序粘贴。
      panActivation={{ activeOffsetX: 24, failOffsetY: 16 }}
      onPanEnd={(ev) => {
        if (isDragOut(ev)) void dragOutPaths([e().path]);
      }}
      onPress={(ev) => {
        const entry = e();
        if (isDoubleClick(dirClick, entry.path, ev.clickCount)) {
          cancelPendingDirClick();
          openPath(entry.path);
          return;
        }
        cancelPendingDirClick();
        const dirSnapshot = browseDirData();
        dirClick.pending = () => {
          // 延迟期间目录已切换 / 预览目标已变化：丢弃这次单击。
          if (browseDirData() !== dirSnapshot) return;
          props.onSelect(entry);
        };
        dirClick.timer = setTimeout(() => {
          dirClick.timer = null;
          const act = dirClick.pending;
          dirClick.pending = null;
          act?.();
        }, 280);
      }}
    >
      <View class="size-(--z-20) shrink-0 items-center justify-center rounded-(--z-4) border border-border bg-muted/60">
        {e().isDir ? (
          <FolderIcon kind="dir" expanded={() => true} size={13} />
        ) : (
          <FileIcon name={() => e().name} size={14} />
        )}
      </View>
      <Text class="flex-1 text-(length:--z-12) text-foreground truncate">{e().name}</Text>
      {e().isDir ? (
        <Text class="shrink-0 text-(length:--z-10) text-muted-foreground">文件夹</Text>
      ) : e().size > 0 ? (
        <Text class="shrink-0 text-(length:--z-10) text-muted-foreground">
          {formatBytes(e().size)}
        </Text>
      ) : null}
    </View>
  );
  return (
    <ContextMenu
      popupClass="min-w-(--z-208) rounded-(--z-8) border border-border bg-popover p-(--z-4) shadow-xl"
      onClose={later.flush}
      trigger={row}
    >
      <MenuSection title="协作" />
      <AgentMenu itemClass={DIR_MENU_ITEM} paths={() => [e().path]} />
      <RemoteMenu itemClass={DIR_MENU_ITEM} path={() => e().path} isDir={() => e().isDir} />
      <MenuSection title="打开" />
      <MenuAction
        itemClass={DIR_MENU_ITEM}
        label="打开"
        onSelect={() => openPath(e().path)}
      />
      <MenuAction
        itemClass={DIR_MENU_ITEM}
        label="打开所在目录"
        onSelect={() => reveal(e().path)}
      />
      <MenuAction
        itemClass={DIR_MENU_ITEM}
        label="PowerShell 打开"
        onSelect={() => openInPowerShell(e().path)}
      />
      {!e().isDir ? (
        <MenuAction
          itemClass={DIR_MENU_ITEM}
          label="管理员打开（白名单校验）"
          onSelect={() => openElevated(e().path)}
        />
      ) : null}
      <OpenWithMenu
        path={() => e().path}
        isDir={() => e().isDir}
        itemClass={DIR_MENU_ITEM}
      />
      <FolderZipReplacerMenu path={() => e().path} itemClass={DIR_MENU_ITEM} />
      <MenuSection title="复制" />
      <MenuAction
        itemClass={DIR_MENU_ITEM}
        label="复制路径"
        onSelect={() => copyPath(e().path)}
      />
      <CopyMoreMenu
        path={() => e().path}
        name={() => e().name}
        itemClass={DIR_MENU_ITEM}
      />
      <MenuSection title="文件" />
      <MenuAction
        itemClass={DIR_MENU_ITEM}
        label="重命名…"
        onSelect={() => later.set(() => askRename(e().path, e().name))}
      />
      <MenuAction
        itemClass={DIR_MENU_ITEM_DANGER}
        danger
        label="删除到回收站…"
        onSelect={() => later.set(() => askTrashPath(e().path, e().name))}
      />
      {e().isDir ? (
        <MenuAction
          itemClass={DIR_MENU_ITEM}
          label="压缩到 zip"
          onSelect={() => void zipDir(e().path)}
        />
      ) : null}
      <CustomMenusMenu
        target={e().isDir ? "folder" : "file"}
        path={() => e().path}
        groupName={() => ""}
        folderName={() => ""}
        itemClass={DIR_MENU_ITEM}
      />
    </ContextMenu>
  );
}

/**
 * 左栏浏览态：当前文件夹的目录条目。
 * 顶部是当前目录路径与操作（上级 / 打开 / 所在目录 / 复制路径），
 * 条目单击：选中该行，目录在右栏展示下级、文件在右栏单栏预览；双击系统打开。
 */
export function DirBrowsePane() {
  const d = browseDirData;
  const path = browseDirPath;
  return (
    <View testID="browse-pane" class="flex-1" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
      <View
        class="gap-(--z-4) border-b border-border bg-card px-(--z-8) py-(--z-6)"
        style={{ minWidth: 0 }}
      >
        <View class="flex-row items-center gap-(--z-4)" style={{ minWidth: 0 }}>
          <FolderIcon kind="dir" expanded={() => true} size={14} />
          <View class="flex-1" style={{ minWidth: 0 }}>
            <Text testID="browse-name" class="text-(length:--z-12) font-semibold text-foreground truncate">
              {d()?.name || fileNameOf(path())}
            </Text>
          </View>
          <ActionButton
            testID="dir-up"
            glyph={GLYPH.up}
            label="上级"
            onPress={() => void browseUp()}
          />
          <ActionButton
            testID="browse-open"
            glyph={GLYPH.open}
            label="打开"
            primary
            onPress={() => {
              const p = path();
              if (p) openPath(p);
            }}
          />
          <ActionButton
            testID="browse-reveal"
            glyph={GLYPH.scope}
            label="所在目录"
            onPress={() => {
              const p = path();
              if (p) reveal(p);
            }}
          />
          <ActionButton
            testID="browse-copy"
            glyph={GLYPH.copy}
            label="复制路径"
            onPress={() => {
              const p = path();
              if (p) copyPath(p);
            }}
          />
        </View>
        <Text
          testID="browse-path"
          tooltip={tip(path())}
          class="text-(length:--z-10) text-muted-foreground truncate"
        >
          {path()}
        </Text>
        <View class="flex-row items-center gap-(--z-4)" style={{ minWidth: 0 }}>
          <Pill text={`文件夹 · ${d()?.entries?.length ?? 0} 项`} tone="muted" />
          <Text class="flex-1 text-(length:--z-10) text-muted-foreground truncate">
            {d()?.modified ? formatTimestamp(d()!.modified) : ""}
          </Text>
        </View>
      </View>

      {browseDirLoading() && !d() ? (
        <Placeholder testID="browse-loading" glyph="…" title="正在读取目录…" hint="" />
      ) : !d() || d()!.kind !== "directory" ? (
        <Placeholder
          testID="browse-missing"
          glyph="!"
          title="无法读取文件夹"
          hint={d()?.message || "目录不存在或已被移动。"}
        />
      ) : (d()!.entries?.length ?? 0) === 0 ? (
        <Placeholder
          testID="browse-empty"
          glyph="∅"
          title="空文件夹"
          hint="这个目录里没有文件或子目录。"
        />
      ) : (
        <Scroll class="flex-1 px-(--z-6) py-(--z-4)">
          <View class="gap-(--z-2)">
            <Each of={d()!.entries ?? []}>
              {(entry) => (
                <DirEntryRow
                  entry={entry}
                  testID={`dir-entry-${entry().name}`}
                  selected={() => browseDirSelected() === entry().path}
                  onSelect={(e) => void browseDirEntry(e)}
                />
              )}
            </Each>
          </View>
        </Scroll>
      )}
    </View>
  );
}

/**
 * 浏览态右栏（未选中文件时）：展示左侧选中子目录的下级内容。
 * 单击目录：这一级搬到左栏、右栏继续展示它的下级（阶梯式下钻）；单击文件切为文件预览。
 */
export function ChildDirPane() {
  const c = browseChildData;
  return (
    <View testID="browse-right-pane" class="flex-1 bg-card" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
      {browseChildLoading() && !c() ? (
        <Placeholder testID="child-loading" glyph="…" title="正在读取子目录…" hint="" />
      ) : !c() ? (
        <Placeholder testID="child-empty" glyph="›" title="选择子文件夹" hint="" />
      ) : c()!.kind !== "directory" ? (
        <Placeholder
          testID="child-missing"
          glyph="!"
          title="无法读取文件夹"
          hint={c()!.message || "子目录无法读取。"}
        />
      ) : (c()!.entries?.length ?? 0) === 0 ? (
        <Placeholder
          testID="child-empty"
          glyph="∅"
          title="空文件夹"
          hint="这个目录里没有文件或子目录。"
        />
      ) : (
        <>
          <View class="border-b border-border px-(--z-8) py-(--z-2)">
            <Text class="text-(length:--z-10) text-muted-foreground">
              {c()!.name} · {c()!.entries?.length ?? 0} 项
            </Text>
          </View>
          <Scroll class="flex-1 px-(--z-6) py-(--z-4)">
            <View class="gap-(--z-2)">
              <Each of={c()!.entries ?? []}>
                {(entry) => (
                  <DirEntryRow
                    entry={entry}
                    testID={`child-entry-${entry().name}`}
                    onSelect={(e) => void browseChildEntry(e)}
                  />
                )}
              </Each>
            </View>
          </Scroll>
        </>
      )}
    </View>
  );
}

/**
 * 右栏单栏文件预览：文件头（名称 / 路径 / 元信息 / 操作按钮）+ 内容。
 * 搜索结果单击与文件夹浏览单击文件共用同一个右栏容器，宽度继续用 `previewWidth`。
 */
export function FileContentPane() {
  const t = previewTarget;
  const p = previewData;
  const headerLater = useMenuLater();
  // 图片的尺寸与加载失败按路径记录：换到下一张图时旧状态自动失效。
  const imageSize = signal<{ path: string; width: number; height: number } | null>(null);
  const imageError = signal<{ path: string; message: string } | null>(null);
  let editorRef: EditorRef | null = null;

  // 查找栏展开期间接管 Esc（关闭并把焦点还给编辑器）与 Shift+Enter（上一个匹配）。
  // effect 随组件卸载自动解绑，不干扰其它输入框；弹窗的后绑定优先级更高，不受影响。
  effect(() => {
    if (!previewFindOpen()) return;
    return keymap.bind(
      {
        escape: () => {
          closePreviewFind();
          focusPreviewEditor();
        },
        "shift+enter": () => previewFindPrevious(),
      },
      { when: "always" },
    );
  });

  const dimsText = () => {
    const s = imageSize();
    if (!s || s.path !== (p()?.path ?? "")) return "";
    return `${s.width} × ${s.height}`;
  };

  /** 文本搜索命中的行高亮（行号从 1 开始，编辑器从 0 开始）。 */
  const lineDecorations = () => {
    const data = p();
    const line = t()?.line ?? 0;
    if (!data || data.kind !== "text" || line <= 0) return [];
    const ln = Math.min(line - 1, Math.max(0, data.lines - 1));
    return [
      {
        range: { start: { line: ln, column: 0 }, end: { line: ln, column: 1_000_000 } },
        lineClass: "bg-primary/10",
      },
    ];
  };

  /**
   * 编辑器查找高亮：优先用预览面板内的独立查找词；
   * 没有独立查找词时，文本模式沿用标题栏搜索词做同步高亮（保留原有体验）。
   */
  const editorSearch = (): EditorSearch | null => {
    const own = previewFindQuery().trim();
    if (own) {
      return {
        query: own,
        caseSensitive: previewFindCaseSensitive(),
        wholeWord: previewFindWholeWord(),
        regex: previewFindRegex(),
      };
    }
    const global = mode() === "text" ? query().trim() : "";
    return global ? { query: global } : null;
  };

  const body = () => {
    if (previewLoading() && !p()) {
      return <Placeholder testID="preview-loading" glyph="…" title="正在读取文件预览…" hint="" />;
    }
    if (!p()) return null;
    const data = p()!;
    if (data.kind === "directory") {
      return (
        <Placeholder
          testID="preview-directory"
          glyph="▸"
          title="文件夹"
          hint={`${data.entries?.length ?? 0} 项 · 在左侧进入浏览`}
        />
      );
    }
    if (data.kind === "text") {
      // Markdown 文本默认渲染排版；切到「源码」仍走只读编辑器（保留行号 / 命中行 / 查找高亮）。
      const renderMarkdown = isMarkdownPreview(data) && markdownViewMode() === "rendered";
      return (
        <View testID="preview-file-body" class="flex-1" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
          {previewFindOpen() ? <PreviewFindBar /> : null}
          {renderMarkdown ? (
            <Scroll
              testID="preview-markdown"
              class="flex-1 bg-card"
              style={{ flex: 1, minHeight: 0, minWidth: 0 }}
            >
              <View class="px-(--z-12) py-(--z-8)">
                <TextView
                  testID="preview-markdown-view"
                  markdown={data.text}
                  selectable
                  styles={{ root: { fontSize: 13 * zoom() } }}
                />
              </View>
            </Scroll>
          ) : (
            <Editor
              testID="preview-content"
              class="flex-1"
              style={{ flex: 1, minHeight: 0, minWidth: 0 }}
              ref={(r) => {
                editorRef = r;
                registerPreviewFindEditor(r);
                const line = t()?.line ?? 0;
                // 等编辑器完成本次布局后再定位：文本命中行滚动到视野中部，普通文件回到顶部。
                setTimeout(() => {
                  if (line > 1) r.goToLine(Math.min(line - 1, Math.max(0, data.lines - 1)));
                  else r.setScrollOffset({ x: 0, y: 0 });
                }, 0);
              }}
              value={data.text}
              language={data.language || null}
              readOnly
              lineNumbers
              softWrap={false}
              folding={false}
              activeLine={false}
              indentGuides={false}
              scrollBeyondLastLine={false}
              fontSize={12 * zoom()}
              lineHeight={19 * zoom()}
              decorations={lineDecorations()}
              search={editorSearch()}
              onSearchChange={(e) =>
                setPreviewFindResult({
                  count: e.result.count,
                  current: e.result.current ?? null,
                  error: e.result.error ?? "",
                })
              }
              onFindWithSelection={(e) => {
                // Cmd/Ctrl+E 让编辑器把选中文字带入查找栏（与全局搜索无关）。
                previewFindQuery.set(e.query);
                openPreviewFind();
              }}
              classes={{ gutter: "bg-muted/30" }}
            />
          )}
          {data.truncated ? (
            <View class="border-t border-warning/30 bg-warning/10 px-(--z-12) py-(--z-4)">
              <Text testID="preview-truncated" class="text-(length:--z-10) text-warning">
                {data.message || "内容较长，仅显示开头部分"}
              </Text>
            </View>
          ) : null}
        </View>
      );
    }
    if (data.kind === "image") {
      return data.dataUrl && imageError()?.path !== data.path ? (
        <View
          testID="preview-file-body"
          class="flex-1 overflow-hidden items-center justify-center bg-muted/20 p-(--z-8)"
          style={{ minHeight: 0, minWidth: 0 }}
          onWheel={(e) => {
            if (!e.modifiers.control) return;
            imageZoomFromWheel(e.delta.y, e.deltaMode);
          }}
        >
          <Image
            testID="preview-image"
            src={data.dataUrl}
            onLoad={(e) =>
              imageSize.set({ path: data.path, width: e.size.width, height: e.size.height })
            }
            onError={(e) =>
              imageError.set({ path: data.path, message: e.message || "图片加载失败" })
            }
            style={{
              width: `${imageZoom() * 100}%`,
              height: `${imageZoom() * 100}%`,
              objectFit: "contain",
            }}
          />
        </View>
      ) : (
        <Placeholder
          testID="preview-image-fallback"
          glyph="▧"
          title="无法预览图片"
          hint={imageError()?.message || data.message || "图片无法加载，可打开文件查看"}
        />
      );
    }
    if (data.kind === "binary") {
      return (
        <Placeholder
          testID="preview-binary"
          glyph="01"
          title="二进制文件"
          hint="无法以文本形式预览。"
        />
      );
    }
    if (data.kind === "empty") {
      return <Placeholder testID="preview-empty" glyph="∅" title="空文件" hint="这个文件没有任何内容。" />;
    }
    return (
      <Placeholder
        testID="preview-missing"
        glyph="!"
        title="无法预览"
        hint={data.message || "文件不存在或已被移动。"}
      />
    );
  };

  return (
    <View testID="preview-pane" class="flex-1 bg-card" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
      {/* 文件头：右键直接操作当前预览的文件 / 文件夹 */}
      <ContextMenu
        popupClass="min-w-(--z-208) rounded-(--z-8) border border-border bg-popover p-(--z-4) shadow-xl"
        onClose={headerLater.flush}
        trigger={
          <View class="gap-(--z-4) border-b border-border bg-card px-(--z-8) py-(--z-6)" style={{ minWidth: 0 }}>
        <View class="flex-row items-center gap-(--z-4)" style={{ minWidth: 0 }}>
          <View class="h-(--z-20) w-(--z-20) shrink-0 items-center justify-center rounded-(--z-4) border border-border bg-muted/60">
            <FileIcon name={() => p()?.name || t()?.name || ""} size={14} />
          </View>
          <View class="flex-1" style={{ minWidth: 0 }}>
            <Text testID="preview-name" class="text-(length:--z-12) font-semibold text-foreground truncate">
              {p()?.name || t()?.name || ""}
            </Text>
          </View>
          <View
            testID="preview-close"
            tooltip={tip("关闭预览")}
            class="size-(--z-20) shrink-0 items-center justify-center rounded-(--z-4) hover:bg-accent active:bg-accent/70"
            onPress={() => closePreview()}
          >
            <Text class="text-(length:--z-12) text-muted-foreground">×</Text>
          </View>
        </View>

        <Text
          testID="preview-path"
          tooltip={tip(t()?.path ?? "")}
          class="text-(length:--z-10) text-muted-foreground truncate"
        >
          {t()?.path ?? ""}
        </Text>

        <View class="flex-row items-center gap-(--z-4)" style={{ minWidth: 0 }}>
          <Pill
            text={
              p()?.kind === "directory"
                ? `文件夹 · ${p()!.entries?.length ?? 0} 项`
                : kindLabel(p())
            }
            tone={p()?.kind === "text" ? "primary" : "muted"}
          />
          {(t()?.line ?? 0) > 0 ? <Pill text={`第 ${t()!.line} 行`} tone="primary" /> : null}
          {p() && p()!.kind === "text" ? <Pill text={`${p()!.lines} 行`} /> : null}
          {isMarkdownPreview(p()) ? <MarkdownModeToggle /> : null}
          {p() && p()!.kind === "image" ? (
            <Pill testID="preview-image-zoom" text={imageZoomLabel()} tone="primary" />
          ) : null}
          {dimsText() ? <Pill text={dimsText()} /> : null}
          {p() && p()!.size > 0 ? <Pill text={formatBytes(p()!.size)} /> : null}
          <Text class="flex-1 text-(length:--z-10) text-muted-foreground truncate">
            {p()?.modified ? formatTimestamp(p()!.modified) : ""}
          </Text>
          {p() && p()!.kind === "text" ? (
            <IconButton
              testID="preview-find-toggle"
              glyph={GLYPH.search}
              label={previewFindOpen() ? "关闭查找 (Ctrl+F)" : "在预览中查找 (Ctrl+F)"}
              size={12}
              tone={previewFindOpen() ? "onPrimary" : "muted"}
              class={cls(
                "size-(--z-20) shrink-0 rounded-(--z-4) border active:opacity-80",
                previewFindOpen()
                  ? "border-primary bg-primary hover:bg-primary/90"
                  : "border-border bg-background hover:bg-accent",
              )}
              onPress={() => togglePreviewFind()}
            />
          ) : null}
          <ActionButton
            testID="preview-open"
            glyph={GLYPH.open}
            label="打开"
            primary
            onPress={() => {
              const path = t()?.path;
              if (path) openPath(path);
            }}
          />
          <ActionButton
            testID="preview-reveal"
            glyph={GLYPH.scope}
            label="所在目录"
            onPress={() => {
              const path = t()?.path;
              if (path) reveal(path);
            }}
          />
          <ActionButton
            testID="preview-copy"
            glyph={GLYPH.copy}
            label="复制路径"
            onPress={() => {
              const path = t()?.path;
              if (path) copyPath(path);
            }}
          />
        </View>
          </View>
        }
      >
        <MenuSection title="协作" />
        <AgentMenu itemClass={DIR_MENU_ITEM} paths={() => [t()?.path ?? ""]} />
        <RemoteMenu itemClass={DIR_MENU_ITEM} path={() => t()?.path ?? ""} />
        <MenuSection title="打开" />
        <MenuAction
          itemClass={DIR_MENU_ITEM}
          label="打开"
          onSelect={() => {
            const path = t()?.path;
            if (path) openPath(path);
          }}
        />
        <MenuAction
          itemClass={DIR_MENU_ITEM}
          label="打开所在目录"
          onSelect={() => {
            const path = t()?.path;
            if (path) reveal(path);
          }}
        />
        <MenuAction
          itemClass={DIR_MENU_ITEM}
          label="PowerShell 打开"
          onSelect={() => {
            const path = t()?.path;
            if (path) openInPowerShell(path);
          }}
        />
        {p()?.kind !== "directory" ? (
          <MenuAction
            itemClass={DIR_MENU_ITEM}
            label="管理员打开（白名单校验）"
            onSelect={() => {
              const path = t()?.path;
              if (path) openElevated(path);
            }}
          />
        ) : null}
        <OpenWithMenu
          path={() => t()?.path ?? ""}
          isDir={() => p()?.kind === "directory"}
          itemClass={DIR_MENU_ITEM}
        />
        <FolderZipReplacerMenu path={() => t()?.path ?? ""} itemClass={DIR_MENU_ITEM} />
        <MenuSection title="复制" />
        <MenuAction
          itemClass={DIR_MENU_ITEM}
          label="复制路径"
          onSelect={() => {
            const path = t()?.path;
            if (path) copyPath(path);
          }}
        />
        <CopyMoreMenu
          path={() => t()?.path ?? ""}
          name={() => p()?.name || t()?.name || ""}
          itemClass={DIR_MENU_ITEM}
        />
        <MenuSection title="文件" />
        <MenuAction
          itemClass={DIR_MENU_ITEM}
          label="重命名…"
          onSelect={() => {
            const path = t()?.path;
            if (path) headerLater.set(() => askRename(path, p()?.name || t()?.name || ""));
          }}
        />
        <MenuAction
          itemClass={DIR_MENU_ITEM_DANGER}
          danger
          label="删除到回收站…"
          onSelect={() => {
            const path = t()?.path;
            if (path) headerLater.set(() => askTrashPath(path, p()?.name || t()?.name));
          }}
        />
        {p()?.kind === "directory" ? (
          <MenuAction
            itemClass={DIR_MENU_ITEM}
            label="压缩到 zip"
            onSelect={() => {
              const path = t()?.path;
              if (path) void zipDir(path);
            }}
          />
        ) : null}
        <CustomMenusMenu
          target={p()?.kind === "directory" ? "folder" : "file"}
          path={() => t()?.path ?? ""}
          groupName={() => ""}
          folderName={() => ""}
          itemClass={DIR_MENU_ITEM}
        />
      </ContextMenu>

      {/* 单栏内容 */}
      {body()}
    </View>
  );
}

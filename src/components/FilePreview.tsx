/** 右侧文件预览：单击搜索结果后展示文件内容（文本只读代码视图 / 图片 / 二进制等占位说明）。 */

import { Image, Text, View, signal } from "nsh";
import { Editor } from "nsh/base";
import type { EditorRef } from "nsh/base";
import type { FilePreview } from "folderquicktool-native";

import {
  closePreview,
  copyPath,
  mode,
  openPath,
  previewData,
  previewLoading,
  previewTarget,
  query,
  reveal,
} from "../store";
import { cls, formatBytes } from "../ui";
import { formatTimestamp } from "../vcs";
import { FileIcon } from "./FileIcon";

/** 预览区顶部的小按钮（打开 / 所在目录 / 复制路径）。 */
function ActionButton(props: {
  label: string;
  testID: string;
  primary?: boolean;
  onPress: () => void;
}) {
  return (
    <View
      testID={props.testID}
      class={cls(
        "shrink-0 rounded px-1.5 py-px active:opacity-80",
        props.primary
          ? "bg-primary hover:bg-primary/90"
          : "border border-border bg-background hover:bg-accent active:bg-accent/70",
      )}
      onPress={props.onPress}
    >
      <Text
        class={cls(
          "text-[10px]",
          props.primary ? "font-medium text-primary-foreground" : "text-muted-foreground",
        )}
      >
        {props.label}
      </Text>
    </View>
  );
}

/** 元信息胶囊。 */
function Pill(props: { text: string; tone?: "primary" | "muted" }) {
  return (
    <View
      class={cls(
        "shrink-0 rounded-full px-1.5 py-px",
        props.tone === "primary" ? "bg-primary/10" : "bg-muted",
      )}
    >
      <Text
        class={cls(
          "text-[10px]",
          props.tone === "primary" ? "font-medium text-primary" : "text-muted-foreground",
        )}
      >
        {props.text}
      </Text>
    </View>
  );
}

/** 无法以文本 / 图片展示时的占位说明。 */
function Placeholder(props: { glyph: string; title: string; hint: string; testID?: string }) {
  return (
    <View testID={props.testID} class="flex-1 items-center justify-center gap-1.5 p-4">
      <View class="size-9 items-center justify-center rounded-xl border border-border bg-muted/50">
        <Text class="font-mono text-[13px] text-muted-foreground">{props.glyph}</Text>
      </View>
      <Text class="text-[12px] font-medium text-foreground">{props.title}</Text>
      <Text class="max-w-[320px] text-center text-[10px] leading-relaxed text-muted-foreground">
        {props.hint}
      </Text>
    </View>
  );
}

function kindLabel(p: FilePreview | null): string {
  switch (p?.kind) {
    case "text":
      return "只读预览";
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

/**
 * 文本 / 图片预览主体。
 *
 * 编辑器与图片都随 `previewData` 变化重新挂载：加载新文件时 `previewData` 先被清空，
 * 所以这里不需要额外的重置逻辑；图片尺寸 / 加载失败按路径记录，避免上一张图的状态串到下一张。
 */
function PreviewBody(props: {
  imageError: () => { path: string; message: string } | null;
  onImageLoad: (size: { width: number; height: number }) => void;
  onImageError: (message: string) => void;
}) {
  const p = previewData;
  const t = previewTarget;
  let editorRef: EditorRef | null = null;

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

  /** 文本搜索词在预览里同步高亮（只读编辑器内置的查找高亮）。 */
  const searchQuery = () => (mode() === "text" ? query().trim() : "");

  return (
    <View class="flex-1" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
      {previewLoading() && !p() ? (
        <Placeholder testID="preview-loading" glyph="…" title="正在读取文件预览…" hint="" />
      ) : !p() ? null : p()!.kind === "text" ? (
        <View class="flex-1" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
          <Editor
            testID="preview-content"
            class="flex-1"
            style={{ flex: 1, minHeight: 0, minWidth: 0 }}
            ref={(r) => {
              editorRef = r;
              const data = p();
              const line = t()?.line ?? 0;
              if (!data) return;
              // 等编辑器完成本次布局后再定位：文本命中行滚动到视野中部，普通文件回到顶部。
              setTimeout(() => {
                if (line > 1) r.goToLine(Math.min(line - 1, Math.max(0, data.lines - 1)));
                else r.setScrollOffset({ x: 0, y: 0 });
              }, 0);
            }}
            value={p()!.text}
            language={p()!.language || null}
            readOnly
            lineNumbers
            softWrap={false}
            folding={false}
            activeLine={false}
            indentGuides={false}
            scrollBeyondLastLine={false}
            fontSize={12}
            lineHeight={19}
            decorations={lineDecorations()}
            search={searchQuery() ? { query: searchQuery() } : null}
            classes={{ gutter: "bg-muted/30" }}
          />
          {p()!.truncated ? (
            <View class="border-t border-warning/30 bg-warning/10 px-3 py-1">
              <Text testID="preview-truncated" class="text-[10px] text-warning">
                {p()!.message || "内容较长，仅显示开头部分"}
              </Text>
            </View>
          ) : null}
        </View>
      ) : p()!.kind === "image" ? (
        p()!.dataUrl && props.imageError()?.path !== p()!.path ? (
          <View class="flex-1 bg-muted/20 p-2" style={{ minHeight: 0, minWidth: 0 }}>
            <Image
              testID="preview-image"
              src={p()!.dataUrl}
              onLoad={(e) => props.onImageLoad(e.size)}
              onError={(e) => props.onImageError(e.message || "图片加载失败")}
              style={{ flex: 1, alignSelf: "stretch", objectFit: "contain" }}
            />
          </View>
        ) : (
          <Placeholder
            testID="preview-image-fallback"
            glyph="▧"
            title="无法预览图片"
            hint={props.imageError()?.message || p()!.message || "图片无法加载，可打开文件查看"}
          />
        )
      ) : p()!.kind === "binary" ? (
        <Placeholder
          testID="preview-binary"
          glyph="01"
          title="二进制文件"
          hint="无法以文本形式预览，双击结果行或用上方「打开」查看。"
        />
      ) : p()!.kind === "empty" ? (
        <Placeholder testID="preview-empty" glyph="∅" title="空文件" hint="这个文件没有任何内容。" />
      ) : p()!.kind === "directory" ? (
        <Placeholder
          testID="preview-directory"
          glyph="▸"
          title="文件夹"
          hint="这是一个文件夹，无法预览。"
        />
      ) : (
        <Placeholder
          testID="preview-missing"
          glyph="!"
          title="无法预览"
          hint={p()!.message || "文件不存在或已被移动。"}
        />
      )}
    </View>
  );
}

/** 右侧预览面板：文件头（名称 / 路径 / 元信息 / 操作按钮）+ 预览主体。 */
export function FilePreviewPane() {
  const t = previewTarget;
  const p = previewData;
  // 图片的尺寸与加载失败按路径记录：换到下一张图时旧状态自动失效。
  const imageSize = signal<{ path: string; width: number; height: number } | null>(null);
  const imageError = signal<{ path: string; message: string } | null>(null);

  const dimsText = () => {
    const s = imageSize();
    if (!s || s.path !== (p()?.path ?? "")) return "";
    return `${s.width} × ${s.height}`;
  };

  return (
    <View testID="preview-pane" class="flex-1 bg-card" style={{ flex: 1, minHeight: 0, minWidth: 0 }}>
      {/* 文件头 */}
      <View class="gap-1 border-b border-border bg-card px-2 py-1.5" style={{ minWidth: 0 }}>
        <View class="flex-row items-center gap-1" style={{ minWidth: 0 }}>
          <View class="h-5 w-5 shrink-0 items-center justify-center rounded border border-border bg-muted/60">
            <FileIcon name={() => p()?.name || t()?.name || ""} size={14} />
          </View>
          <View class="flex-1" style={{ minWidth: 0 }}>
            <Text testID="preview-name" class="text-[12px] font-semibold text-foreground truncate">
              {p()?.name || t()?.name || ""}
            </Text>
          </View>
          <View
            testID="preview-close"
            tooltip="关闭预览"
            class="size-5 shrink-0 items-center justify-center rounded hover:bg-accent active:bg-accent/70"
            onPress={() => closePreview()}
          >
            <Text class="text-[12px] text-muted-foreground">×</Text>
          </View>
        </View>

        <Text
          testID="preview-path"
          tooltip={t()?.path ?? ""}
          class="text-[10px] text-muted-foreground truncate"
        >
          {t()?.path ?? ""}
        </Text>

        <View class="flex-row items-center gap-1" style={{ minWidth: 0 }}>
          <Pill
            text={kindLabel(p())}
            tone={p()?.kind === "text" ? "primary" : "muted"}
          />
          {(t()?.line ?? 0) > 0 ? <Pill text={`第 ${t()!.line} 行`} tone="primary" /> : null}
          {p() && p()!.kind === "text" ? <Pill text={`${p()!.lines} 行`} /> : null}
          {dimsText() ? <Pill text={dimsText()} /> : null}
          {p() && p()!.size > 0 ? <Pill text={formatBytes(p()!.size)} /> : null}
          <Text class="flex-1 text-[10px] text-muted-foreground truncate">
            {p()?.modified ? formatTimestamp(p()!.modified) : ""}
          </Text>
          <ActionButton
            testID="preview-open"
            label="打开"
            primary
            onPress={() => {
              const path = t()?.path;
              if (path) openPath(path);
            }}
          />
          <ActionButton
            testID="preview-reveal"
            label="所在目录"
            onPress={() => {
              const path = t()?.path;
              if (path) reveal(path);
            }}
          />
          <ActionButton
            testID="preview-copy"
            label="复制路径"
            onPress={() => {
              const path = t()?.path;
              if (path) copyPath(path);
            }}
          />
        </View>
      </View>

      {/* 预览主体 */}
      <PreviewBody
        imageError={imageError}
        onImageLoad={(size) =>
          imageSize.set({ path: p()?.path ?? "", width: size.width, height: size.height })
        }
        onImageError={(message) => imageError.set({ path: p()?.path ?? "", message })}
      />
    </View>
  );
}

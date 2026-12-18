// 单击搜索结果右侧展示文件预览：文本 / 图片 / 二进制 / 空文件，切换、关闭与文本命中行；
// 以及文件夹浏览与搜索合并后的左栏浏览态 / 搜索态切换与右栏单栏预览。
//
// 夹具 `test-fixtures-preview/` 是仓库里预先放好的小文件（已在 .gitignore 中），
// 无头测试沙箱不允许 JS 侧写文件系统，所以不在测试里现场创建。
import { expect, open, test } from "nsh/test";

import { DESKTOP, addPathViaMenu, boot, type TestApp } from "./test-helpers";

const PREVIEW_DIR = "C:\\Users\\92512\\Documents\\dev\\Valise\\test-fixtures-preview";
const FOLDER = "test-fixtures-preview";

/** 绑定预览夹具文件夹并只选中它作为搜索范围。 */
async function bindPreviewFixture(app: TestApp) {
  await addPathViaMenu(app, "default", PREVIEW_DIR);
  await app.waitUntil(() => !app.texts().includes("手动添加文件夹"), { timeout: 12000 });
  await app.waitUntil(() => app.texts().some((t) => t.includes(FOLDER)), { timeout: 12000 });
  await app.press(`id:folder-${FOLDER}`);
  await app.waitUntil(() => app.shows("id:folder-clear-selection"), {
    timeout: 8000,
  });
}

async function searchFiles(app: TestApp, keyword: string, expectText: string) {
  await app.press("文件名");
  // 输入框会保留上次搜索词：先清空再输入。
  await app.clear("id:search-input");
  await app.type("id:search-input", keyword);
  await app.press("id:search-button");
  await app.waitUntil(() => app.texts().join("\n").includes(expectText), { timeout: 20000 });
}

test("单击结果行右侧展示文本 / 图片预览，可切换与关闭", async () => {
  const app = await boot();
  await bindPreviewFixture(app);
  await searchFiles(app, "sample", "sample.txt");
  await app.waitUntil(() => app.shows("id:result-sample.png"), { timeout: 8000 });

  // 未单击前不显示预览面板。
  expect(app.shows("id:preview-pane")).toBe(false);

  // 单击文本文件：右侧出现只读预览，头部显示文件名 / 路径 / 行数 / 大小。
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-pane"), { timeout: 8000 });
  await app.waitUntil(() => app.texts().join("\n").includes("只读预览"), { timeout: 8000 });
  let texts = app.texts().join("\n");
  expect(texts).toContain("只读预览");
  expect(texts).toContain("4 行");
  expect(texts).toContain("sample.txt");
  expect(texts).toContain("预览命中行标记");
  expect(app.shows("id:preview-content")).toBe(true);
  // 右栏是单栏预览：不再内嵌「所在目录」列表（左栏仍是搜索结果）。
  expect(app.shows("id:preview-file-body")).toBe(true);
  expect(app.shows("id:dir-pane-left")).toBe(false);
  expect(app.shows("id:dir-pane-right")).toBe(false);
  expect(app.shows("id:browse-pane")).toBe(false);
  expect(app.shows("id:result-sample.png")).toBe(true);

  // 单击图片文件：预览切换到图片（头部类型胶囊变为「图片」）。
  await app.press("id:result-sample.png");
  await app.waitUntil(() => app.texts().join("\n").includes("图片"), { timeout: 8000 });
  await app.waitUntil(() => app.shows("id:preview-image"), { timeout: 8000 });
  expect(app.shows("id:preview-image-zoom")).toBe(true);
  texts = app.texts().join("\n");
  expect(texts).not.toContain("只读预览");
  expect(texts).toContain("sample.png");

  // 再点回文本文件：预览切回只读文本。
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.texts().join("\n").includes("只读预览"), { timeout: 8000 });

  // 关闭预览：面板收起，结果列表恢复。
  await app.press("id:preview-close");
  await app.waitUntil(() => !app.shows("id:preview-pane"), { timeout: 8000 });
  expect(app.texts().join("\n")).not.toContain("只读预览");
});

test("预览内独立查找：Ctrl+F 展开、命中计数、选项与 Esc 关闭，且与全局搜索互不影响", async () => {
  const app = await boot();
  await bindPreviewFixture(app);
  // 用文件名模式搜出文本文件：全局搜索词是 "sample"，与查找词区分开。
  await searchFiles(app, "sample", "sample.txt");
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-content"), { timeout: 8000 });
  expect(app.shows("id:preview-find-bar")).toBe(false);

  // Ctrl+F 打开查找栏，输入框自动聚焦；全局搜索框不受影响。
  await app.keyboard.press("ctrl+f");
  await app.waitUntil(() => app.shows("id:preview-find-bar"), { timeout: 8000 });
  expect(app.shows("id:preview-find-input")).toBe(true);
  expect(app.value("id:search-input")).toBe("sample");

  // 输入独立查找词：夹具 sample.txt 里 "预览" 出现 2 次。
  await app.type("id:preview-find-input", "预览");
  await app.waitUntil(() => app.texts().join("\n").includes("/2"), { timeout: 8000 });
  expect(app.value("id:search-input")).toBe("sample");
  expect(app.value("id:preview-find-input")).toBe("预览");

  // 全局搜索词不变，结果列表没有被查找词重新触发。
  expect(app.shows("id:result-sample.txt")).toBe(true);

  // Esc 收起查找栏；再次 Ctrl+F 时查找词仍在。
  await app.keyboard.press("escape");
  await app.waitUntil(() => !app.shows("id:preview-find-bar"), { timeout: 8000 });
  await app.keyboard.press("ctrl+f");
  await app.waitUntil(() => app.shows("id:preview-find-bar"), { timeout: 8000 });
  expect(app.value("id:preview-find-input")).toBe("预览");
});

test("预览查找的选项（大小写 / 全词 / 正则）与上一个/下一个导航入口齐全", async () => {
  const app = await boot();
  await bindPreviewFixture(app);
  await searchFiles(app, "sample", "sample.txt");
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-content"), { timeout: 8000 });
  await app.press("id:preview-find-toggle");
  await app.waitUntil(() => app.shows("id:preview-find-bar"), { timeout: 8000 });
  expect(app.shows("id:preview-find-case")).toBe(true);
  expect(app.shows("id:preview-find-word")).toBe(true);
  expect(app.shows("id:preview-find-regex")).toBe(true);
  expect(app.shows("id:preview-find-prev")).toBe(true);
  expect(app.shows("id:preview-find-next")).toBe(true);

  // 区分大小写：默认关闭，"HELLO" 能命中 "hello preview"；打开后变 0 命中。
  await app.type("id:preview-find-input", "HELLO");
  await app.waitUntil(() => app.texts().join("\n").includes("/1"), { timeout: 8000 });
  await app.press("id:preview-find-case");
  await app.waitUntil(() => app.texts().includes("无匹配"), { timeout: 8000 });
  expect(app.shows("id:preview-find-count")).toBe(true);
});

test("切换预览文件会清空查找词并收起查找栏", async () => {
  const app = await boot();
  await bindPreviewFixture(app);
  await searchFiles(app, "sample", "sample.txt");
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-content"), { timeout: 8000 });
  await app.keyboard.press("ctrl+f");
  await app.waitUntil(() => app.shows("id:preview-find-bar"), { timeout: 8000 });
  await app.type("id:preview-find-input", "预览");

  // 换到图片：查找栏不再渲染（非文本预览）。
  await app.press("id:result-sample.png");
  await app.waitUntil(() => app.shows("id:preview-image"), { timeout: 8000 });
  expect(app.shows("id:preview-find-bar")).toBe(false);

  // 换回文本：查找栏保持关闭，查找词已清空。
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-content"), { timeout: 8000 });
  expect(app.shows("id:preview-find-bar")).toBe(false);
  await app.keyboard.press("ctrl+f");
  await app.waitUntil(() => app.shows("id:preview-find-bar"), { timeout: 8000 });
  expect(app.value("id:preview-find-input")).toBe("");
});

test("Markdown 文件默认渲染预览，可切源码，模式跨文件与重启保留", async () => {
  const app = await boot();
  await bindPreviewFixture(app);
  await searchFiles(app, "sample", "sample.md");
  await app.waitUntil(() => app.shows("id:result-sample.md"), { timeout: 8000 });

  // 单击 md：默认走渲染视图（TextView），不是只读编辑器；头部显示切换开关与 Markdown 胶囊。
  await app.press("id:result-sample.md");
  await app.waitUntil(() => app.shows("id:preview-pane"), { timeout: 8000 });
  await app.waitUntil(() => app.shows("id:preview-markdown-view"), { timeout: 8000 });
  expect(app.shows("id:preview-markdown")).toBe(true);
  expect(app.shows("id:preview-content")).toBe(false);
  expect(app.shows("id:markdown-mode-toggle")).toBe(true);
  expect(app.texts().join("\n")).toContain("Markdown");
  // 渲染视图里能看到正文文字，而不是原始 markdown 标记。
  const rendered = app.texts().join("\n");
  expect(rendered).toContain("Markdown 预览夹具");
  expect(rendered).toContain("加粗");

  // 切到「源码」：回到只读编辑器，能看到原始 markdown 标记。
  await app.press("id:preview-mode-source");
  await app.waitUntil(() => app.shows("id:preview-content"), { timeout: 8000 });
  expect(app.shows("id:preview-markdown-view")).toBe(false);
  const source = app.texts().join("\n");
  expect(source).toContain("# Markdown 预览夹具");

  // 切回「预览」。
  await app.press("id:preview-mode-rendered");
  await app.waitUntil(() => app.shows("id:preview-markdown-view"), { timeout: 8000 });
  expect(app.shows("id:preview-content")).toBe(false);

  // 偏好写入 Storage。
  await app.wait(300);
  const saved = JSON.parse(app.storage()["valise.ui.v1"] ?? "{}") as {
    markdownViewMode?: string;
  };
  expect(saved.markdownViewMode).toBe("rendered");

  // 切到源码再打开非 md 文件：普通文本仍走编辑器，不受 md 模式影响。
  await app.press("id:preview-mode-source");
  await app.waitUntil(() => app.shows("id:preview-content"), { timeout: 8000 });
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.texts().join("\n").includes("只读预览"), { timeout: 8000 });
  expect(app.shows("id:preview-content")).toBe(true);
  expect(app.shows("id:markdown-mode-toggle")).toBe(false);
});

test("Markdown 源码偏好跨应用重启保留", async () => {
  const app = await open("../App.tsx", {
    ...DESKTOP,
    storage: {
      "valise.ui.v1": JSON.stringify({
        sidebarOpen: true,
        sidebarWidth: 272,
        previewWidth: 520,
        markdownViewMode: "source",
      }),
    },
  });
  await app.waitFor("id:groups-toggle-all", { timeout: 15000 });
  await bindPreviewFixture(app);
  await searchFiles(app, "sample", "sample.md");
  await app.press("id:result-sample.md");
  await app.waitUntil(() => app.shows("id:preview-pane"), { timeout: 8000 });
  // 恢复为源码模式：显示编辑器而非渲染视图。
  await app.waitUntil(() => app.shows("id:preview-content"), { timeout: 8000 });
  expect(app.shows("id:preview-markdown-view")).toBe(false);
  expect(app.texts().join("\n")).toContain("# Markdown 预览夹具");
});

test("预览面板宽度可拖动调整、限幅并写入布局偏好", async () => {
  const app = await boot();
  await bindPreviewFixture(app);
  await searchFiles(app, "sample", "sample.txt");
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-pane"), { timeout: 8000 });
  expect(app.layout("id:preview-pane")!.width).toBe(520);

  // 分隔条向左拖：左侧列表让出空间，预览变宽。
  await app.drag("label:调整预览宽度", { x: -80 });
  await app.wait(500);
  const wider = app.layout("id:preview-pane")?.width ?? 0;
  if (wider <= 580) throw new Error(`向左拖 80 后预览宽度为 ${wider}`);
  await app.wait(500);
  const rawAfterDrag = app.storage()["valise.ui.v1"] ?? "";
  if (!rawAfterDrag.includes('"previewWidth":')) {
    throw new Error(`拖动后偏好里没有 previewWidth：${rawAfterDrag}（宽度 ${wider}）`);
  }
  const savedAfterDrag = JSON.parse(rawAfterDrag) as { previewWidth?: unknown };
  if (typeof savedAfterDrag.previewWidth !== "number" || savedAfterDrag.previewWidth <= 580) {
    throw new Error(`拖动后偏好宽度异常：${rawAfterDrag}（界面宽度 ${wider}）`);
  }

  // 向左拖到底：继续变宽但不超过上限 1600（窗口与左侧列表最小宽度会先挡住）。
  await app.drag("label:调整预览宽度", { x: -800 });
  await app.wait(500);
  const maxWidth = app.layout("id:preview-pane")?.width ?? 0;
  if (maxWidth <= wider || maxWidth > 1600) {
    throw new Error(`向左拖到底宽度为 ${maxWidth}，期望在 (${wider}, 1600] 之间`);
  }
  if (maxWidth <= 720) throw new Error(`拖动范围未放开：最大只有 ${maxWidth}`);
  // 向右拖到底：变窄但不低于下限 160。
  await app.drag("label:调整预览宽度", { x: 1200 });
  await app.wait(500);
  const minWidth = app.layout("id:preview-pane")?.width ?? 999;
  if (minWidth >= maxWidth || minWidth < 160) {
    throw new Error(`向右拖到底宽度为 ${minWidth}，期望在 [160, ${maxWidth}) 之间`);
  }
});

test("启动时从布局偏好恢复预览宽度", async () => {
  const app = await open("../App.tsx", {
    ...DESKTOP,
    storage: {
      "valise.ui.v1": JSON.stringify({ sidebarOpen: true, sidebarWidth: 272, previewWidth: 620 }),
    },
  });
  await app.waitFor("id:groups-toggle-all", { timeout: 15000 });
  await bindPreviewFixture(app);
  await searchFiles(app, "sample", "sample.txt");
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-pane"), { timeout: 8000 });
  expect(app.layout("id:preview-pane")!.width).toBe(620);
});

test("文件夹浏览与搜索合并：左栏目录 / 结果切换、右栏单栏预览与返回文件夹", async () => {
  const app = await boot();
  await bindPreviewFixture(app);

  // 从变更模式切到文件名：此前单选了该文件夹，直接进入它的浏览态（左栏当前级 + 右栏下级占位）。
  await app.press("文件名");
  await app.waitUntil(() => app.shows("id:browse-pane"), { timeout: 8000 });
  await app.waitUntil(() => app.shows("id:dir-entry-blob.bin"), { timeout: 8000 });
  expect(app.shows("id:preview-pane")).toBe(false);
  expect(app.shows("id:browse-right-pane")).toBe(true);
  expect(app.shows("id:child-empty")).toBe(true);
  expect(app.shows("id:dir-pane-left")).toBe(false);
  expect(app.shows("id:dir-pane-right")).toBe(false);
  expect(app.shows("id:dir-up")).toBe(true);
  expect(app.texts().join("\n")).toContain("文件夹 · 5 项");

  // 左栏是单列（条目同 x、y 递增），每项接近整栏宽。
  const first = app.layout("id:dir-entry-blob.bin")!;
  const second = app.layout("id:dir-entry-empty.txt")!;
  const third = app.layout("id:dir-entry-sample.png")!;
  expect(Math.abs(first.x - second.x) < 3).toBe(true);
  expect(second.y).toBeGreaterThan(first.y + 10);
  expect(third.y).toBeGreaterThan(second.y + 10);
  const browsePane = app.layout("id:browse-pane")!;
  expect(first.width).toBeGreaterThan(browsePane.width * 0.7);

  // 浏览态单击文件 → 右栏单栏预览，左栏目录条目保留。
  await app.press("id:dir-entry-sample.txt");
  await app.waitUntil(() => app.texts().join("\n").includes("只读预览"), { timeout: 8000 });
  expect(app.shows("id:browse-pane")).toBe(true);
  expect(app.shows("id:preview-pane")).toBe(true);
  expect(app.shows("id:preview-content")).toBe(true);
  expect(app.shows("id:dir-pane-left")).toBe(false);
  expect(app.texts().join("\n")).toContain("预览命中行标记");
  expect(app.texts().join("\n")).not.toContain("文件夹 · 4 项。在左侧单击该文件夹条目可进入浏览。");

  // 搜索：左栏切到结果列表，右栏清空；保留浏览目录，可「返回文件夹」。
  await searchFiles(app, "sample", "sample.txt");
  await app.waitUntil(() => app.shows("id:result-sample.png"), { timeout: 8000 });
  expect(app.shows("id:browse-pane")).toBe(false);
  expect(app.shows("id:preview-pane")).toBe(false);
  expect(app.shows("id:back-to-folder")).toBe(true);

  // 搜索结果单击：左栏仍是结果列表，右栏单栏预览（无内嵌目录栏）。
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-pane"), { timeout: 8000 });
  expect(app.shows("id:preview-content")).toBe(true);
  expect(app.shows("id:result-sample.png")).toBe(true);
  expect(app.shows("id:dir-pane-left")).toBe(false);
  expect(app.shows("id:dir-pane-right")).toBe(false);

  // 返回文件夹：退出搜索态，左栏恢复目录条目，右栏清空。
  await app.press("id:back-to-folder");
  await app.waitUntil(() => app.shows("id:browse-pane"), { timeout: 8000 });
  expect(app.shows("id:result-sample.txt")).toBe(false);
  expect(app.shows("id:preview-pane")).toBe(false);

  // 右键「预览文件夹」重新进入浏览态。
  await app.rightClick(`id:folder-${FOLDER}`);
  await app.waitUntil(() => app.texts().includes("预览文件夹"), { timeout: 8000 });
  await app.press("预览文件夹");
  await app.waitUntil(() => app.shows("id:dir-entry-sample.png"), { timeout: 8000 });
  expect(app.shows("id:dir-entry-sample.txt")).toBe(true);

  // 点「上级」进入父目录（仓库根）。
  await app.press("id:dir-up");
  await app.waitUntil(() => app.shows("id:dir-entry-src"), { timeout: 8000 });
  expect(app.shows("id:dir-entry-test-fixtures-preview")).toBe(true);

  // 左栏单击目录 → 左栏保持当前级，右栏展示该子目录的下级内容。
  await app.press("id:dir-entry-src");
  await app.waitUntil(() => app.shows("id:child-entry-components"), { timeout: 8000 });
  expect(app.shows("id:child-entry-theme.ts")).toBe(true);
  expect(app.shows("id:dir-entry-src")).toBe(true);
  expect(app.shows("id:dir-up")).toBe(true);
  expect(app.shows("id:preview-pane")).toBe(false);

  // 右栏单击文件 → 右栏切为文件预览，左栏目录仍在。
  await app.press("id:child-entry-theme.ts");
  await app.waitUntil(() => app.texts().join("\n").includes("只读预览"), { timeout: 8000 });
  expect(app.shows("id:preview-pane")).toBe(true);
  expect(app.shows("id:preview-content")).toBe(true);
  expect(app.shows("id:browse-pane")).toBe(true);
  expect(app.shows("id:dir-up")).toBe(true);

  // 再点左栏目录回到下级列表；右栏单击目录 → 右栏这一级原样上移到左栏，右栏换成它的下级（阶梯式下钻）。
  await app.press("id:dir-entry-src");
  await app.waitUntil(() => app.shows("id:child-entry-components"), { timeout: 8000 });
  const highlightBefore = app.viewStyle("id:dir-entry-components")?.backgroundColor;
  await app.press("id:child-entry-components");
  await app.waitUntil(() => app.shows("id:child-entry-Results.tsx"), { timeout: 8000 });
  // 上移到左栏的那一项保留选中高亮，右栏展示它的下级。
  const highlightAfter = app.viewStyle("id:dir-entry-components")?.backgroundColor;
  expect(highlightAfter).toBeTruthy();
  expect(highlightAfter).not.toBe(highlightBefore);
  expect(app.shows("id:dir-entry-components")).toBe(true);
  expect(app.shows("id:dir-entry-theme.ts")).toBe(true);
  expect(app.shows("id:dir-entry-src")).toBe(false);
  expect(app.shows("id:child-empty")).toBe(false);
  expect(app.shows("id:dir-up")).toBe(true);
  expect(app.shows("id:preview-pane")).toBe(false);
});

test("浏览态目录条目右键有压缩到 zip，文件条目右键菜单不含", async () => {
  const app = await boot();
  await bindPreviewFixture(app);
  // 进入浏览态（预览文件夹）。
  await app.rightClick(`id:folder-${FOLDER}`);
  await app.waitUntil(() => app.texts().includes("预览文件夹"), { timeout: 8000 });
  await app.press("预览文件夹");
  await app.waitUntil(() => app.shows("id:dir-entry-sample.png"), { timeout: 8000 });

  // 文件条目右键：无「压缩到 zip」。
  await app.rightClick("id:dir-entry-sample.txt");
  await app.wait(400);
  expect(app.texts()).not.toContain("压缩到 zip");

  // 上一级到仓库根，目录条目右键：出现「压缩到 zip」。
  await app.press("id:dir-up");
  await app.waitUntil(() => app.shows("id:dir-entry-src"), { timeout: 8000 });
  await app.rightClick("id:dir-entry-src");
  await app.waitUntil(() => app.texts().includes("压缩到 zip"), { timeout: 8000 });
  expect(app.texts()).toContain("压缩到 zip");
});

test("浏览态右键 .zip 文件显示「发送到 FolderZipReplacer」，其它文件不显示", async () => {
  const app = await boot();
  const zipDir = "C:\\Users\\92512\\Documents\\dev\\Valise\\test-fixtures-zip";
  const zipFolder = "test-fixtures-zip";
  await addPathViaMenu(app, "default", zipDir);
  await app.waitUntil(() => !app.texts().includes("手动添加文件夹"), { timeout: 12000 });
  await app.waitUntil(() => app.texts().some((t) => t.includes(zipFolder)), { timeout: 12000 });
  await app.press(`id:folder-${zipFolder}`);
  await app.waitUntil(() => app.shows("id:folder-clear-selection"), { timeout: 8000 });
  await app.rightClick(`id:folder-${zipFolder}`);
  await app.waitUntil(() => app.texts().includes("预览文件夹"), { timeout: 8000 });
  await app.press("预览文件夹");
  await app.waitUntil(() => app.shows("id:dir-entry-sample.zip"), { timeout: 8000 });

  // .zip 文件条目右键：出现「发送到 FolderZipReplacer」入口。
  await app.rightClick("id:dir-entry-sample.zip");
  await app.waitUntil(() => app.texts().includes("发送到 FolderZipReplacer"), { timeout: 8000 });
  expect(app.shows("id:menu-folder-zip-replacer")).toBe(true);
  await app.keyboard.press("escape");

  // 非 .zip 文件条目右键：不显示该入口。
  await app.rightClick("id:dir-entry-note.txt");
  await app.wait(400);
  expect(app.texts()).not.toContain("发送到 FolderZipReplacer");
});

test("浏览态文件 / 目录条目右键都有重命名与删除到回收站入口", async () => {
  const app = await boot();
  await bindPreviewFixture(app);
  await app.rightClick(`id:folder-${FOLDER}`);
  await app.waitUntil(() => app.texts().includes("预览文件夹"), { timeout: 8000 });
  await app.press("预览文件夹");
  await app.waitUntil(() => app.shows("id:dir-entry-sample.txt"), { timeout: 8000 });

  // 文件条目：删除确认框带文件名；取消后条目仍在。
  await app.rightClick("id:dir-entry-sample.txt");
  await app.waitUntil(() => app.texts().includes("删除到回收站…"), { timeout: 8000 });
  expect(app.texts()).toContain("重命名…");
  await app.press("删除到回收站…");
  await app.waitUntil(
    () => app.texts().some((t) => t.includes("确定要把「sample.txt」移到回收站吗")),
    { timeout: 8000 },
  );
  await app.press("id:dialog-cancel");
  await app.waitUntil(() => app.shows("id:dir-entry-sample.txt"), { timeout: 8000 });

  // 目录条目：压缩 + 重命名 + 删除都在。
  await app.press("id:dir-up");
  await app.waitUntil(() => app.shows("id:dir-entry-src"), { timeout: 8000 });
  await app.rightClick("id:dir-entry-src");
  await app.waitUntil(() => app.texts().includes("压缩到 zip"), { timeout: 8000 });
  expect(app.texts()).toContain("重命名…");
  expect(app.texts()).toContain("删除到回收站…");
});

test("二进制与空文件显示占位说明", async () => {
  const app = await boot();
  await bindPreviewFixture(app);

  await searchFiles(app, "blob", "blob.bin");
  await app.press("id:result-blob.bin");
  await app.waitUntil(() => app.shows("id:preview-binary"), { timeout: 8000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("二进制文件");
  expect(texts).toContain("无法以文本形式预览");

  await searchFiles(app, "empty", "empty.txt");
  await app.waitUntil(() => !app.shows("id:preview-pane"), { timeout: 8000 });
  await app.press("id:result-empty.txt");
  await app.waitUntil(() => app.shows("id:preview-empty"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("空文件");
});

test("文本模式单击命中行：预览标记行号，Ctrl 取消选中收起预览", async () => {
  const app = await boot();
  await bindPreviewFixture(app);

  await app.press("文本");
  await app.type("id:search-input", "预览命中行标记");
  await app.press("id:search-button");
  await app.waitUntil(() => app.shows("id:result-sample.txt"), { timeout: 25000 });

  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-pane"), { timeout: 8000 });
  await app.waitUntil(() => app.texts().join("\n").includes("第 3 行"), { timeout: 8000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("只读预览");
  expect(texts).toContain("第 3 行");
  expect(texts).toContain("预览命中行标记");

  // Ctrl 再点同一行 = 取消选中，预览随之收起。
  // 等过了 isDoubleClick 的 500ms 兜底窗口，避免被判成双击「打开」。
  await app.wait(600);
  await app.keyboard.down("ctrl");
  await app.press("id:result-sample.txt");
  await app.keyboard.up("ctrl");
  await app.waitUntil(() => !app.shows("id:preview-pane"), { timeout: 8000 });
});

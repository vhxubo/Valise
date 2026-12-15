// 单击搜索结果右侧展示文件预览：文本 / 图片 / 二进制 / 空文件，切换、关闭与文本命中行。
//
// 夹具 `test-fixtures-preview/` 是仓库里预先放好的小文件（已在 .gitignore 中），
// 无头测试沙箱不允许 JS 侧写文件系统，所以不在测试里现场创建。
import { expect, open, test } from "nsh/test";

import { DESKTOP, addPathViaMenu, boot, type TestApp } from "./test-helpers";

const PREVIEW_DIR = "C:\\Users\\92512\\Documents\\dev\\FolderQuickTool\\test-fixtures-preview";
const FOLDER = "test-fixtures-preview";

/** 绑定预览夹具文件夹并只选中它作为搜索范围。 */
async function bindPreviewFixture(app: TestApp) {
  await addPathViaMenu(app, "default", PREVIEW_DIR);
  await app.waitUntil(() => !app.texts().includes("手动添加文件夹"), { timeout: 12000 });
  await app.waitUntil(() => app.texts().some((t) => t.includes(FOLDER)), { timeout: 12000 });
  await app.press(`id:folder-${FOLDER}`);
  await app.waitUntil(() => app.texts().join("\n").includes(`选中文件夹：${FOLDER}`), {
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

  // 单击图片文件：预览切换到图片（头部类型胶囊变为「图片」）。
  await app.press("id:result-sample.png");
  await app.waitUntil(() => app.texts().join("\n").includes("图片"), { timeout: 8000 });
  await app.waitUntil(() => app.shows("id:preview-image"), { timeout: 8000 });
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
  await app.waitUntil(
    () => app.texts().includes("分组") && app.texts().some((t) => t.includes("个固定文件夹")),
    { timeout: 15000 },
  );
  await bindPreviewFixture(app);
  await searchFiles(app, "sample", "sample.txt");
  await app.press("id:result-sample.txt");
  await app.waitUntil(() => app.shows("id:preview-pane"), { timeout: 8000 });
  expect(app.layout("id:preview-pane")!.width).toBe(620);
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

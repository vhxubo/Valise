// 搜索结果渲染：先通过「手动添加路径」把 ext 目录绑上，再驱动搜索，
// 验证 fd / rg 的结果真的进了列表并带行号。
import { expect, test } from "nsh/test";

import { SRC_DIR, addPathViaMenu, boot, ensureExtBound, findCargo } from "./test-helpers";

test("文件名结果渲染成分组段", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await findCargo(app);

  const texts = app.texts().join("\n");
  expect(texts).toContain("Cargo.toml");
  expect(texts).toContain("条结果");
  // 分组段的标题是所属文件夹名（`ext` 下唯一的 crate 被自动识别成节点）。
  expect(texts).toContain("folderquicktool-native");
});

test("文本结果带行号", async () => {
  const app = await boot();
  await ensureExtBound(app);

  // 先只选中这个文件夹再搜：文本搜索比 fd 贵得多，别让本地配置里其它大目录拖慢用例。
  await app.press("id:folder-folderquicktool-native");
  await app.waitUntil(
    () => app.texts().join("\n").includes("选中文件夹：folderquicktool-native"),
    { timeout: 8000 },
  );

  await app.press("文本");
  await app.type("id:search-input", "folderquicktool-native");
  await app.press("id:search-button");
  await app.waitUntil(() => /:\d+/.test(app.texts().join("\n")), { timeout: 25000 });

  const texts = app.texts().join("\n");
  expect(/:\d+/.test(texts)).toBe(true);
  expect(texts).toContain("条结果");
});

test("选中文件夹后只搜索选中的文件夹", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await addPathViaMenu(app, "default", SRC_DIR);
  await app.waitUntil(() => !app.texts().includes("手动添加文件夹"), { timeout: 12000 });

  // 默认范围：ext 下有 Cargo.toml。
  await findCargo(app);
  expect(app.texts().join("\n")).toContain("Cargo.toml");

  // 单击「src」文件夹：普通点击排他选中，范围标签随之变化。
  await app.press("id:folder-src");
  await app.waitUntil(() => app.texts().join("\n").includes("选中文件夹：src"), { timeout: 8000 });

  // src 下没有 Cargo.toml，再搜不应命中它。
  await app.press("id:search-button");
  await app.waitUntil(() => !app.texts().join("\n").includes("Cargo.toml"), { timeout: 20000 });

  // 清空选择，回到按组搜索。
  await app.press("清空选择");
  await app.waitUntil(() => app.texts().join("\n").includes("范围：全部组"), { timeout: 8000 });
  await app.press("id:search-button");
  await app.waitUntil(() => app.texts().join("\n").includes("Cargo.toml"), { timeout: 20000 });
});

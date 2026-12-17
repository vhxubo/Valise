// 搜索结果渲染：先通过「手动添加路径」把 ext 目录绑上，再驱动搜索，
// 验证 fd / rg 的结果真的进了列表并带行号。
import { expect, test } from "nsh/test";

import {
  SRC_DIR,
  addPathViaMenu,
  boot,
  ensureExtBound,
  findCargo,
} from "./test-helpers";

const PREVIEW_DIR = "C:\\Users\\92512\\Documents\\dev\\Valise\\test-fixtures-preview";
const PREVIEW_FOLDER = "test-fixtures-preview";

test("选中文件夹默认展示最近修改的文件，替代空态引导", async () => {
  const app = await boot();
  await app.press("文件名");
  await addPathViaMenu(app, "default", PREVIEW_DIR);
  await app.waitUntil(() => !app.texts().includes("手动添加文件夹"), { timeout: 12000 });
  await app.waitUntil(() => app.texts().some((t) => t.includes(PREVIEW_FOLDER)), {
    timeout: 12000,
  });

  await app.press(`id:folder-${PREVIEW_FOLDER}`);
  await app.waitUntil(
    () => app.texts().join("\n").includes(`选中文件夹：${PREVIEW_FOLDER}`),
    { timeout: 8000 },
  );
  await app.waitUntil(() => app.shows("id:recent-pane"), { timeout: 8000 });
  await app.waitUntil(() => app.shows("id:result-sample.md"), { timeout: 8000 });

  const texts = app.texts().join("\n");
  expect(texts).toContain("最近修改");
  expect(texts).not.toContain("输入关键词开始搜索");
  // 夹具里 sample.md 修改时间最新，应排在 sample.txt 前面。
  const md = app.layout("id:result-sample.md")!;
  const txt = app.layout("id:result-sample.txt")!;
  expect(md.y).toBeLessThan(txt.y);
});

test("文件名结果渲染成分组段", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await findCargo(app);

  const texts = app.texts().join("\n");
  expect(texts).toContain("Cargo.toml");
  expect(texts).toContain("条结果");
  // 分组段的标题是所属文件夹名（`ext` 下唯一的 crate 被自动识别成节点）。
  expect(texts).toContain("valise-native");
});

test("文本结果带行号", async () => {
  const app = await boot();
  await ensureExtBound(app);

  // 先只选中这个文件夹再搜：文本搜索比 fd 贵得多，别让本地配置里其它大目录拖慢用例。
  await app.press("id:folder-valise-native");
  await app.waitUntil(
    () => app.texts().join("\n").includes("选中文件夹：valise-native"),
    { timeout: 8000 },
  );

  await app.press("文本");
  await app.type("id:search-input", "valise-native");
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

  // 单击「src」文件夹：普通点击只排他选中作为范围，不自动进入预览。
  await app.press("id:folder-src");
  await app.waitUntil(() => app.texts().join("\n").includes("选中文件夹：src"), { timeout: 8000 });
  expect(app.shows("id:browse-pane")).toBe(false);
  expect(app.shows("id:result-Cargo.toml")).toBe(true);

  // 双击（500ms 内连按两次）打开右侧的文件夹预览，而不是拉起外部编辑器。
  await app.wait(600);
  await app.press("id:folder-src");
  await app.press("id:folder-src");
  await app.waitUntil(() => app.shows("id:browse-pane"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("选中文件夹：src");

  // 清空选择，回到按生效分组搜索。
  await app.press("清空选择");
  await app.waitUntil(
    () => app.accessibility("id:scope-label")?.label === "范围：生效分组（全部）",
    { timeout: 8000 },
  );
  await app.waitUntil(() => !app.shows("id:browse-pane"), { timeout: 8000 });

  // src 下没有 Cargo.toml，按生效分组重新搜应命中它。
  await app.type("id:search-input", "Cargo");
  await app.press("id:search-button");
  await app.waitUntil(() => app.texts().join("\n").includes("Cargo.toml"), { timeout: 20000 });
});

test("文本模式替换栏：预检统计后确认，取消不写盘", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await app.press("id:folder-valise-native");
  await app.waitUntil(
    () => app.texts().join("\n").includes("选中文件夹：valise-native"),
    { timeout: 8000 },
  );

  await app.press("文本");
  await app.type("id:search-input", "valise-native");
  await app.press("id:search-button");
  await app.waitUntil(() => app.shows("id:replace-toggle"), { timeout: 25000 });
  expect(app.shows("id:replace-bar")).toBe(false);

  await app.press("id:replace-toggle");
  await app.waitUntil(() => app.shows("id:replace-bar"), { timeout: 8000 });
  await app.type("id:replace-input", "VALISE");
  await app.press("id:replace-all");
  await app.waitUntil(() => app.texts().join("\n").includes("替换为「VALISE」"), { timeout: 15000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("替换全部");
  expect(texts).toContain("替换为「VALISE」");
  expect(texts).toContain("共 ");
  expect(texts).toContain("处");

  // 取消 = 不执行写盘，替换栏仍在。
  await app.press("id:dialog-cancel");
  await app.waitUntil(() => !app.texts().join("\n").includes("替换为「VALISE」"), { timeout: 8000 });
  expect(app.shows("id:replace-bar")).toBe(true);
});

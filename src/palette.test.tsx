// 标题栏命令面板：聚焦输入框弹出模式 / 命令列表，模式前缀可直接搜索，`>` 过滤并执行命令。
import { expect, test } from "nsh/test";

import { boot, ensureExtBound } from "./test-helpers";

test("聚焦输入框弹出命令面板，点模式写入前缀并切换模式", async () => {
  const app = await boot();

  await app.keyboard.press("ctrl+k");
  await app.waitUntil(() => app.shows("id:command-palette"), { timeout: 8000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("打开设置");
  expect(texts).toContain("查看历史提交");
  // 当前模式（默认变更）带「当前」标记。
  expect(texts).toContain("当前");

  await app.press("id:palette-item-mode-text");
  await app.waitUntil(() => app.value("id:search-input") === "t ", { timeout: 8000 });
  expect(app.shows("id:command-palette")).toBe(false);
  expect(app.accessibility("id:mode-hint")?.label).toBe("rg · 文本内容");
});

test("输入框内用模式前缀直接搜索，无需先切模式", async () => {
  const app = await boot();
  await ensureExtBound(app);

  // 默认在变更模式，直接写 `f 关键词` 提交即按文件名搜索。
  await app.type("id:search-input", "f Cargo");
  await app.press("id:search-button");
  await app.waitUntil(() => app.texts().join("\n").includes("Cargo.toml"), { timeout: 20000 });
  expect(app.accessibility("id:mode-hint")?.label).toBe("fd · 文件名 / 通配符");
});

test("`>` 命令模式：按关键词过滤，回车执行高亮命令", async () => {
  const app = await boot();

  await app.type("id:search-input", ">设置");
  await app.waitUntil(() => app.shows("id:palette-item-cmd-settings"), { timeout: 8000 });
  expect(app.shows("id:palette-item-cmd-refresh")).toBe(false);

  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().join("\n").includes("保存设置"), { timeout: 8000 });
  expect(app.shows("id:command-palette")).toBe(false);
});

test("ctrl+k 聚焦输入框并打开命令面板", async () => {
  const app = await boot();

  await app.keyboard.press("ctrl+k");
  await app.waitUntil(() => app.shows("id:command-palette"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("打开设置");
});

test("命令面板支持方向键切换高亮后回车执行", async () => {
  const app = await boot();
  // 默认停在变更工作区，历史页的次数控件还不可见。
  expect(app.shows("label:最近 30 次")).toBe(false);

  await app.type("id:search-input", ">查看");
  await app.waitUntil(() => app.shows("id:palette-item-cmd-vcs-history"), { timeout: 8000 });
  expect(app.shows("id:palette-item-cmd-vcs-worktree")).toBe(true);

  // 第一条是「查看工作区变更」，方向键下移到「查看历史提交」后回车。
  await app.keyboard.press("down");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.shows("label:最近 30 次"), { timeout: 8000 });
  expect(app.shows("id:command-palette")).toBe(false);
});

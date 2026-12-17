// 右键菜单：用细分隔线分组（不显示分组小标题），并把「打开方式 / 更多复制」等扩展操作收进子菜单。
import { expect, test } from "nsh/test";

import { boot, ensureExtBound, findCargo } from "./test-helpers";

test("结果项右键菜单移除分组小标题，并展开打开方式与更多复制子菜单", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await findCargo(app);

  await app.rightClick("id:result-Cargo.toml");
  await app.waitUntil(() => app.texts().includes("打开方式"), { timeout: 8000 });
  const texts = app.texts();
  // 发送到 Agent 提到菜单最前，优先于其它操作。
  expect(texts.indexOf("发送到 Agent")).toBeGreaterThanOrEqual(0);
  expect(texts.indexOf("发送到 Agent")).toBeLessThan(texts.indexOf("打开"));
  for (const label of [
    "打开",
    "打开方式",
    "更多复制",
    "复制路径",
    "重命名…",
    "删除到回收站…",
    "发送到 Agent",
  ]) {
    expect(texts).toContain(label);
  }
  // 分组小标题已移除，只保留分隔线。
  expect(texts).not.toContain("协作");
  expect(texts).not.toContain("复制");
  expect(texts).not.toContain("文件");

  // 打开方式子菜单：默认程序 / winc / 命令提示符 / 底部终端 / 打开方式… / 属性。
  await app.press("id:menu-open-with");
  await app.waitUntil(() => app.texts().includes("用系统默认程序打开"), { timeout: 8000 });
  const openSub = app.texts();
  expect(openSub).toContain("用 winc 打开");
  expect(openSub).toContain("在命令提示符中打开");
  expect(openSub).toContain("在底部终端打开");
  expect(openSub).toContain("打开方式…");
  expect(openSub).toContain("属性");

  // 关掉菜单后重开，检查更多复制子菜单。
  await app.keyboard.press("escape");
  await app.keyboard.press("escape");
  await app.rightClick("id:result-Cargo.toml");
  await app.waitUntil(() => app.texts().includes("更多复制"), { timeout: 8000 });
  await app.press("id:menu-copy-more");
  await app.waitUntil(() => app.texts().includes("复制文件名"), { timeout: 8000 });
  const copySub = app.texts();
  expect(copySub).toContain("复制带引号路径");
  expect(copySub).toContain("复制所在目录");
  expect(copySub).toContain("复制相对路径");
  expect(copySub).toContain("复制文件（可粘贴到资源管理器）");
  await app.keyboard.press("escape");
  await app.keyboard.press("escape");
});

test("侧栏文件夹与分组菜单不显示分组小标题", async () => {
  const app = await boot();
  await ensureExtBound(app);

  await app.rightClick("id:folder-valise-native");
  await app.waitUntil(() => app.texts().includes("设置别名…"), { timeout: 8000 });
  const folderMenu = app.texts();
  for (const label of [
    "发送到 Agent",
    "打开（资源管理器）",
    "PowerShell 打开",
    "更多复制",
    "打开方式",
    "压缩到 zip",
    "设置别名…",
    "删除到回收站…",
    "从本组移除",
  ]) {
    expect(folderMenu).toContain(label);
  }
  expect(folderMenu).not.toContain("协作");
  expect(folderMenu).not.toContain("管理");
  expect(folderMenu).not.toContain("分组");
  // 文件夹也支持用 winc 打开：打开方式子菜单里必须有这一项。
  await app.press("id:menu-open-with");
  await app.waitUntil(() => app.texts().includes("用 winc 打开"), { timeout: 8000 });
  expect(app.texts()).toContain("用 winc 打开");
  await app.keyboard.press("escape");
  await app.keyboard.press("escape");

  await app.rightClick("id:group-default");
  await app.waitUntil(() => app.texts().includes("手动添加路径…"), { timeout: 8000 });
  const groupMenu = app.texts();
  for (const label of [
    "选择文件夹…",
    "手动添加路径…",
    "复制本组全部路径",
    "重命名分组…",
    "删除分组",
  ]) {
    expect(groupMenu).toContain(label);
  }
  expect(groupMenu).not.toContain("文件夹");
  expect(groupMenu).not.toContain("管理");
  await app.keyboard.press("escape");
});

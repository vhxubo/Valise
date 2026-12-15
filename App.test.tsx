// 冒烟测试：应用能起来，配置加载后主界面与默认分组都在。
import { expect, open, test } from "nsh/test";

test("主界面渲染", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 820 });
  // boot() 是异步的：等配置加载完（左侧出现分组列表头部）再断言。
  await app.waitUntil(() => app.texts().join("\n").includes("个固定文件夹"), { timeout: 10000 });
  await app.waitUntil(() => app.texts().join("\n").includes("默认"), { timeout: 10000 });

  const texts = app.texts().join("\n");
  // 侧栏不再单独展示品牌名与「生效范围 / 文件夹范围」区块。
  expect(texts).not.toContain("生效范围");
  expect(texts).not.toContain("文件夹范围");
  expect(texts).toContain("默认");
  expect(texts).toContain("点击选择，或拖入文件夹");
  // 右侧默认停在「变更工作区」：按钮是「刷新」，第二行有工作区 / 历史切换。
  expect(texts).toContain("刷新");
  expect(texts).toContain("工作区");
  expect(texts).toContain("git / svn · 工作区状态");

  // 「变更」按钮排在模式切换的首位。
  const list = app.texts();
  const iVcs = list.indexOf("变更");
  const iFiles = list.indexOf("文件名");
  const iText = list.indexOf("文本");
  expect(iVcs >= 0 && iVcs < iFiles && iFiles < iText).toBe(true);
});

test("可以切换搜索模式与分组方式", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 820 });
  await app.waitUntil(() => app.texts().join("\n").includes("个固定文件夹"), { timeout: 10000 });
  await app.press("文本");
  expect(app.texts().join("\n")).toContain("rg · 文本内容");
  await app.press("后缀");
  expect(app.texts().join("\n")).toContain("范围：全部组");
  await app.press("文件名");
  expect(app.texts().join("\n")).toContain("fd · 文件名 / 通配符");
  await app.press("变更");
  expect(app.texts().join("\n")).toContain("git / svn · 工作区状态");
});

// 冒烟测试：应用能起来，配置加载后主界面与默认分组都在。
import { expect, open, test } from "nsh/test";

test("主界面渲染", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 820 });
  // boot() 是异步的：等配置加载完（左侧出现分组）再断言。
  await app.waitUntil(() => app.texts().join("\n").includes("生效范围"), { timeout: 10000 });
  await app.waitUntil(() => app.texts().join("\n").includes("默认"), { timeout: 10000 });

  const texts = app.texts().join("\n");
  expect(texts).toContain("FolderQuickTool");
  expect(texts).toContain("默认");
  expect(texts).toContain("搜索");
  expect(texts).toContain("把文件夹拖到这里快速绑定");
});

test("可以切换搜索模式与分组方式", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 820 });
  await app.waitUntil(() => app.texts().join("\n").includes("生效范围"), { timeout: 10000 });
  await app.press("文本");
  expect(app.texts().join("\n")).toContain("rg · 文本内容");
  await app.press("后缀");
  expect(app.texts().join("\n")).toContain("范围：全部组");
  await app.press("文件名");
  expect(app.texts().join("\n")).toContain("fd · 文件名 / 通配符");
});

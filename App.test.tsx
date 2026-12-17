// 冒烟测试：应用能起来，配置加载后主界面与默认分组都在。
import { expect, open, test } from "nsh/test";

test("主界面渲染", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 820 });
  // boot() 是异步的：等配置加载完（左侧出现分组列表头部按钮）再断言。
  await app.waitFor("id:groups-toggle-all", { timeout: 10000 });
  await app.waitUntil(() => app.texts().join("\n").includes("默认"), { timeout: 10000 });

  const texts = app.texts().join("\n");
  // 侧栏不再单独展示品牌名与「生效范围 / 文件夹范围」区块。
  expect(texts).not.toContain("生效范围");
  expect(texts).not.toContain("文件夹范围");
  expect(texts).toContain("默认");
  // 侧栏底部导入入口已移除：加文件夹走分组卡片的「+」或右键菜单。
  expect(texts).not.toContain("点击选择，或拖入文件夹");
  expect(texts).not.toContain("支持多选");
  // 功能入口已图标化：按钮说明走 tooltip / 无障碍名；多余的展示型图标已移除。
  expect(app.accessibility("id:search-button")?.label).toBe("刷新");
  expect(app.accessibility("id:vcs-tab-worktree")?.label).toBe("工作区");
  expect(app.shows("id:mode-hint")).toBe(false);
  expect(app.shows("id:scope-label")).toBe(false);

  // 「变更」图标排在模式切换的首位。
  const xVcs = app.layout("id:mode-vcs")!.x;
  const xFiles = app.layout("id:mode-files")!.x;
  const xText = app.layout("id:mode-text")!.x;
  expect(xVcs < xFiles && xFiles < xText).toBe(true);
});

test("页面缩放快捷键与底部状态栏缩放控件", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 820 });
  await app.waitUntil(() => app.texts().includes("100%") || app.texts().includes("110%"), {
    timeout: 10000,
  });

  // 先归位，避免上一次测试留下的缩放比例影响断言。
  await app.keyboard.press("ctrl+0");
  await app.waitUntil(() => app.texts().includes("100%"), { timeout: 5000 });
  // 缩放控件嵌在底部状态条右端；标题栏不再承担缩放入口。
  const statusBar = app.layout("id:status-bar")!;
  const control = app.layout("id:zoom-control")!;
  expect(control.hidden).toBe(false);
  expect(control.y).toBeGreaterThanOrEqual(statusBar.y - 2);
  expect(control.y + control.height).toBeLessThanOrEqual(statusBar.y + statusBar.height + 2);
  expect(statusBar.x + statusBar.width - control.x - control.width).toBeLessThanOrEqual(12);

  // 内容区仍铺满可用区域；缩放通过主题 token 放大字号/间距，而不是 transform 拉伸。
  const surface = app.layout("id:zoom-surface")!;
  expect(app.layout("id:zoom-content")!.width).toBe(surface.width);
  const baseFont = app.spanStyle("id:group-default >> text:默认").fontSize;
  const baseSidebar = app.layout("id:sidebar")!.width;
  const basePane = app.layout("id:search-pane")!.width;

  await app.keyboard.press("ctrl+plus");
  await app.waitUntil(() => app.texts().includes("110%"), { timeout: 5000 });
  expect(app.layout("id:zoom-content")!.width).toBe(surface.width);
  expect(Math.round(app.spanStyle("id:group-default >> text:默认").fontSize * 10) / 10).toBe(Math.round(baseFont * 1.1 * 10) / 10);
  // 侧栏宽度随缩放变大，右侧区域相应变窄；标题栏不参与缩放。
  expect(app.layout("id:sidebar")!.width).toBeGreaterThan(baseSidebar + 20);
  expect(app.layout("id:search-pane")!.width).toBeLessThan(basePane - 20);
  expect(app.layout("id:app-titlebar")!.height).toBe(32);
  // 标题栏里的模式切换不参与缩放：110% 时仍是 11px。
  expect(app.spanStyle("id:mode-files >> text:▤").fontSize).toBe(11);
  // 控件在状态条内，跟随内容区缩放：110% 时字号也放大到 11px。
  expect(app.spanStyle("id:zoom-reset >> text:110%").fontSize).toBe(11);
  const saved = JSON.parse(app.storage()["valise.ui.v1"] ?? "{}") as { zoom?: number };
  expect(saved.zoom).toBe(1.1);
  await app.keyboard.press("ctrl+minus");
  await app.waitUntil(() => app.texts().includes("100%"), { timeout: 5000 });
  expect(app.layout("id:zoom-content")!.width).toBe(surface.width);
  expect(app.spanStyle("id:group-default >> text:默认").fontSize).toBe(baseFont);
  expect(app.layout("id:sidebar")!.width).toBe(baseSidebar);

  await app.press("id:zoom-in");
  await app.waitUntil(() => app.texts().includes("110%"), { timeout: 5000 });
  expect(Math.round(app.spanStyle("id:group-default >> text:默认").fontSize * 10) / 10).toBe(Math.round(baseFont * 1.1 * 10) / 10);
  await app.press("id:zoom-out");
  await app.waitUntil(() => app.texts().includes("100%"), { timeout: 5000 });
  expect(app.spanStyle("id:group-default >> text:默认").fontSize).toBe(baseFont);

  // 切到文件名模式后，控件同样嵌在那一模式的底部状态条右端。
  await app.press("文件名");
  await app.waitUntil(() => app.shows("id:status-bar-files"), { timeout: 5000 });
  const filesBar = app.layout("id:status-bar-files")!;
  const filesControl = app.layout("id:status-bar-files >> id:zoom-control")!;
  expect(filesControl.hidden).toBe(false);
  expect(filesBar.x + filesBar.width - filesControl.x - filesControl.width).toBeLessThanOrEqual(12);
});

test("可以切换搜索模式与分组方式", async () => {
  const app = await open("./App.tsx", { width: 1280, height: 820 });
  await app.waitFor("id:groups-toggle-all", { timeout: 10000 });
  // 模式说明、选中文件夹展示等纯展示元素已移除。
  expect(app.shows("id:mode-hint")).toBe(false);
  expect(app.shows("id:scope-label")).toBe(false);

  // 模式切换通过分段控件的选中态配色变化验证。
  const activeColor = app.spanStyle("id:mode-vcs >> text:±").color;
  const mutedColor = app.spanStyle("id:mode-text >> text:Aa").color;
  expect(activeColor).not.toBe(mutedColor);

  await app.press("文本");
  await app.waitUntil(() => app.spanStyle("id:mode-text >> text:Aa").color === activeColor, {
    timeout: 5000,
  });
  expect(app.spanStyle("id:mode-files >> text:▤").color).toBe(mutedColor);

  await app.press("后缀");
  await app.press("文件名");
  await app.waitUntil(() => app.spanStyle("id:mode-files >> text:▤").color === activeColor, {
    timeout: 5000,
  });

  await app.press("变更");
  await app.waitUntil(() => app.spanStyle("id:mode-vcs >> text:±").color === activeColor, {
    timeout: 5000,
  });
});

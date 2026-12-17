// 标题栏与侧栏布局：自绘标题栏、侧栏收起/展开、拖动分隔条调整宽度、布局偏好持久化。
import { expect, open, test } from "nsh/test";

import { DESKTOP, EXT_DIR, boot, ensureExtBound, findCargo } from "./test-helpers";

/** 侧栏在布局里可见（未隐藏）。 */
function sidebarShown(app: Awaited<ReturnType<typeof boot>>): boolean {
  const l = app.layout("id:sidebar");
  return !!l && !l.hidden && l.width > 0;
}

test("自绘标题栏提供侧边栏开关，可收起并展开侧边栏", async () => {
  const app = await boot();
  expect(app.shows("id:app-titlebar")).toBe(true);
  expect(app.shows("id:sidebar-toggle")).toBe(true);
  // 标题栏不展示应用标识 / 副标题文案，改为承载侧栏开关与搜索命令区。
  expect(app.texts()).not.toContain("本地文件夹搜索与快捷启动");
  expect(sidebarShown(app)).toBe(true);

  const sidebarBefore = app.layout("id:sidebar")!;
  const paneBefore = app.layout("id:search-pane")!;
  expect(sidebarBefore.width).toBe(272);
  expect(app.accessibility("id:sidebar-toggle")?.label).toBe("收起侧边栏");

  // 点标题栏开关：侧栏收起，主区域吃掉腾出的宽度。
  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => !sidebarShown(app), { timeout: 8000 });
  expect(app.accessibility("id:sidebar-toggle")?.label).toBe("展开侧边栏");
  const paneCollapsed = app.layout("id:search-pane")!;
  expect(paneCollapsed.width).toBeGreaterThan(paneBefore.width + 200);

  // 再点一次：侧栏回到原来的宽度，主区域让回空间。
  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => sidebarShown(app), { timeout: 8000 });
  expect(app.layout("id:sidebar")!.width).toBe(sidebarBefore.width);
  expect(app.layout("id:search-pane")!.width).toBe(paneBefore.width);
});

test("标题栏承载模式切换、搜索框与右侧功能入口", async () => {
  const app = await boot();
  const bar = app.layout("id:app-titlebar")!;
  const toggle = app.layout("id:sidebar-toggle")!;
  const seg = app.layout("id:mode-vcs")!;
  const input = app.layout("id:search-input")!;
  const button = app.layout("id:search-button")!;
  const settings = app.layout("id:titlebar-settings")!;

  // 模式切换、搜索框、搜索按钮与设置都在标题栏的 32px 高度内。
  for (const l of [toggle, seg, input, button, settings]) {
    expect(l.hidden).toBe(false);
    expect(l.y).toBeGreaterThanOrEqual(bar.y - 2);
    expect(l.y + l.height).toBeLessThanOrEqual(bar.y + bar.height + 2);
  }
  // 从左到右依次排开：模式切换已内嵌进搜索胶囊，胶囊定宽居中，两侧空出对称的标题栏空白用于拖动窗口。
  expect(seg.x).toBeGreaterThan(toggle.x + toggle.width - 2);
  expect(input.x).toBeGreaterThan(seg.x + seg.width - 2);
  expect(input.width).toBeGreaterThan(200);
  expect(input.width).toBeLessThanOrEqual(400);
  const capsule = app.layout("id:search-bar")!;
  expect(capsule.width).toBeLessThanOrEqual(440);
  expect(seg.x).toBeGreaterThanOrEqual(capsule.x - 2);
  expect(seg.x + seg.width).toBeLessThanOrEqual(input.x + 2);
  expect(Math.abs(capsule.x + capsule.width / 2 - (bar.x + bar.width / 2))).toBeLessThan(100);
  expect(button.x).toBeGreaterThan(input.x + input.width - 2);
  expect(settings.x).toBeGreaterThan(button.x + button.width - 2);
  expect(settings.x - (button.x + button.width)).toBeGreaterThan(120);

  // 工具状态已移到标题栏右侧，设置入口不再在侧栏底部重复出现。
  expect(app.shows("id:title-tool-fd")).toBe(true);
  expect(app.shows("id:title-tool-rg")).toBe(true);
  expect(app.accessibility("id:titlebar-settings")?.label).toBe("设置");
  // 主区域头部只剩一行上下文工具条，不再重复放模式切换。
  expect(app.count("id:mode-files")).toBe(1);
});

test("拖动侧栏分隔条调整宽度，并限制在最小 / 最大宽度之间", async () => {
  const app = await boot();
  const start = app.layout("id:sidebar")!;
  expect(start.width).toBe(272);

  // 向右拖 80 点：侧栏变宽，主区域变窄。
  await app.drag("label:调整侧边栏宽度", { x: 80 });
  await app.waitUntil(() => (app.layout("id:sidebar")?.width ?? 0) > start.width + 60, {
    timeout: 8000,
  });
  const wider = app.layout("id:sidebar")!;
  expect(wider.width).toBeGreaterThan(start.width + 60);
  expect(wider.width).toBeLessThanOrEqual(520);

  // 往左拖到底：夹到最小宽度 200。
  await app.drag("label:调整侧边栏宽度", { x: -600 });
  await app.waitUntil(() => (app.layout("id:sidebar")?.width ?? 999) <= 200, { timeout: 8000 });
  const narrowest = app.layout("id:sidebar")!;
  expect(narrowest.width).toBe(200);

  // 往右拖到底：夹到最大宽度 520。
  await app.drag("label:调整侧边栏宽度", { x: 800 });
  await app.waitUntil(() => (app.layout("id:sidebar")?.width ?? 0) >= 520, { timeout: 8000 });
  const widest = app.layout("id:sidebar")!;
  expect(widest.width).toBe(520);
});

test("侧栏开关与宽度写入 Storage，并在下次启动时恢复", async () => {
  const app = await open("../App.tsx", {
    ...DESKTOP,
    storage: { "valise.ui.v1": JSON.stringify({ sidebarOpen: false, sidebarWidth: 340 }) },
  });
  await app.waitUntil(
    () => app.accessibility("id:sidebar-toggle")?.label === "展开侧边栏",
    { timeout: 15000 },
  );

  // 启动时恢复为收起态。
  expect(sidebarShown(app)).toBe(false);

  // 展开后使用保存的 340 宽度。
  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => sidebarShown(app), { timeout: 8000 });
  expect(app.layout("id:sidebar")!.width).toBe(340);

  // 收起后写回 Storage：展开态与宽度都保留，下次启动仍是 340。
  await app.press("id:sidebar-toggle");
  await app.waitUntil(() => !sidebarShown(app), { timeout: 8000 });
  await app.waitUntil(() => {
    const raw = app.storage()["valise.ui.v1"];
    return !!raw && raw.includes('"sidebarOpen":false');
  }, { timeout: 8000 });
  expect(JSON.parse(app.storage()["valise.ui.v1"])).toEqual({
    sidebarOpen: false,
    sidebarWidth: 340,
    previewWidth: 520,
    vcsDiffWidth: 520,
    zoom: 1,
    markdownViewMode: "rendered",
  });
});

test("底部状态条提示：变更 / 搜索模式与加载中取消", async () => {
  const app = await boot();
  // 默认变更工作区不自动扫描：显示空态引导与提示，不铺全部变更。
  await app.waitUntil(
    () => app.accessibility("id:status-mode")?.label === "未选择文件夹",
    { timeout: 10000 },
  );
  expect(app.shows("id:vcs-guide")).toBe(true);

  await ensureExtBound(app);
  await findCargo(app);
  expect(app.accessibility("id:status-help")?.label).toBe("操作说明");

  // 宽泛查询触发加载中状态：出现取消图标，点击后立即恢复并提示已取消。
  await app.clear("id:search-input");
  await app.type("id:search-input", "*");
  await app.press("id:search-button");
  await app.waitUntil(() => app.shows("id:status-cancel"), { timeout: 8000 });
  await app.press("id:status-cancel");
  await app.waitUntil(() => app.texts().includes("已取消"), { timeout: 8000 });
  expect(app.accessibility("id:status-help")?.label).toBe("操作说明");
  // 旧请求稍后返回也不能回填结果（仍是取消前的 2 条 Cargo 结果）。
  await app.wait(800);
  expect(app.texts().join("\n")).toContain("2 条结果");
});

test("侧栏文件夹路径默认收起，悬浮该行才露出末两级", async () => {
  const app = await boot();
  await ensureExtBound(app);
  const row = "id:folder-valise-native";
  const fullPath = `${EXT_DIR}\\valise-native`;
  const tail = "…\\ext\\valise-native";

  expect(app.shows(row)).toBe(true);
  expect(app.texts()).not.toContain(fullPath);
  expect(app.texts()).not.toContain(tail);

  await app.hover(row);
  await app.waitUntil(() => app.texts().includes(tail), { timeout: 5000 });
});

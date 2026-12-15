// 标题栏与侧栏布局：自绘标题栏、侧栏收起/展开、拖动分隔条调整宽度、布局偏好持久化。
import { expect, open, test } from "nsh/test";

import { DESKTOP, EXT_DIR, boot, ensureExtBound } from "./test-helpers";

/** 侧栏在布局里可见（未隐藏）。 */
function sidebarShown(app: Awaited<ReturnType<typeof boot>>): boolean {
  const l = app.layout("id:sidebar");
  return !!l && !l.hidden && l.width > 0;
}

test("自绘标题栏提供侧边栏开关，可收起并展开侧边栏", async () => {
  const app = await boot();
  expect(app.shows("id:app-titlebar")).toBe(true);
  expect(app.shows("id:sidebar-toggle")).toBe(true);
  // 标题栏已精简：不再展示应用标识 / 副标题文案，只留侧栏开关。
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
    storage: { "fqt.ui.v1": JSON.stringify({ sidebarOpen: false, sidebarWidth: 340 }) },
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
    const raw = app.storage()["fqt.ui.v1"];
    return !!raw && raw.includes('"sidebarOpen":false');
  }, { timeout: 8000 });
  expect(JSON.parse(app.storage()["fqt.ui.v1"])).toEqual({
    sidebarOpen: false,
    sidebarWidth: 340,
    previewWidth: 520,
    vcsDiffWidth: 520,
  });
});

test("侧栏文件夹路径默认收起，悬浮该行才露出末两级", async () => {
  const app = await boot();
  await ensureExtBound(app);
  const row = "id:folder-folderquicktool-native";
  const fullPath = `${EXT_DIR}\\folderquicktool-native`;
  const tail = "…\\ext\\folderquicktool-native";

  expect(app.shows(row)).toBe(true);
  expect(app.texts()).not.toContain(fullPath);
  expect(app.texts()).not.toContain(tail);

  await app.hover(row);
  await app.waitUntil(() => app.texts().includes(tail), { timeout: 5000 });
});

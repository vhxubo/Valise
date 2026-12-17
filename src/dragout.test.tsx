// 拖出：从文件 / 文件夹行水平拖动，把路径文本写进剪贴板供粘贴到外部程序。
// 竖向拖动交给列表滚动，不触发复制；单击 / 双击 / 右键维持原行为。
import { expect, test } from "nsh/test";

import { isDragOut } from "./store";
import { boot, ensureExtBound, findCargo } from "./test-helpers";

test("isDragOut 只认足够远的水平拖动", () => {
  expect(isDragOut({ cancelled: false, translation: { x: 60, y: 4 } })).toBe(true);
  expect(isDragOut({ cancelled: false, translation: { x: -60, y: -4 } })).toBe(true);
  // 太短 / 竖向为主 / 被取消都不算拖出。
  expect(isDragOut({ cancelled: false, translation: { x: 10, y: 0 } })).toBe(false);
  expect(isDragOut({ cancelled: false, translation: { x: 12, y: 40 } })).toBe(false);
  expect(isDragOut({ cancelled: true, translation: { x: 80, y: 0 } })).toBe(false);
});

test("水平拖动搜索结果行把路径复制到剪贴板", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await findCargo(app);

  // 水平拖 → 路径文本进剪贴板。
  await app.drag("id:result-Cargo.toml", { x: 80, y: 0 });
  await app.waitUntil(() => (app.clipboard() || "").includes("Cargo.toml"), { timeout: 4000 });
  expect((app.clipboard() || "").includes("Cargo.toml")).toBe(true);
});

test("竖向拖动结果行不写剪贴板", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await findCargo(app);
  // 清掉可能的残留，确保断言的是本次行为。
  await app.drag("id:result-Cargo.toml", { x: 80, y: 0 });
  await app.waitUntil(() => (app.clipboard() || "").includes("Cargo.toml"), { timeout: 4000 });
  const afterHorizontal = app.clipboard();

  // 竖向拖动：panActivation 让竖向失败，不会触发拖出，剪贴板保持不变。
  await app.drag("id:result-Cargo.toml", { x: 0, y: 120 });
  expect(app.clipboard()).toBe(afterHorizontal);
});

test("水平拖动侧栏文件夹行把文件夹路径复制到剪贴板", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await app.waitUntil(() => app.shows("id:folder-valise-native"), { timeout: 8000 });

  await app.drag("id:folder-valise-native", { x: 80, y: 0 });
  await app.waitUntil(() => (app.clipboard() || "").includes("valise-native"), { timeout: 4000 });
  expect((app.clipboard() || "").includes("valise-native")).toBe(true);
});

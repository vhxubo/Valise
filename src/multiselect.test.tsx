// 结果列表多选：Ctrl 加选 / Shift 连选，选中多个文件后可一起打开到 winc。
//
// 这里只验证多选状态与入口（计数、按钮、右键菜单首项），不真的点「打开」——
// 那会拉起本机 winc 窗口；winc 的多文件参数拼装由 Rust 单测覆盖。
import { expect, test } from "nsh/test";

import { boot, ensureExtBound, type TestApp } from "./test-helpers";

/** 绑定 ext 并只搜 folderquicktool-native，结果固定为 Cargo.lock / Cargo.toml 两条。 */
async function searchCargo(app: TestApp) {
  await ensureExtBound(app);
  await app.press("文件名");
  await app.press("id:folder-folderquicktool-native");
  await app.waitUntil(
    () => app.texts().join("\n").includes("选中文件夹：folderquicktool-native"),
    { timeout: 8000 },
  );
  await app.type("id:search-input", "Cargo");
  await app.press("id:search-button");
  await app.waitUntil(
    () => {
      const texts = app.texts().join("\n");
      return texts.includes("Cargo.lock") && texts.includes("Cargo.toml");
    },
    { timeout: 20000 },
  );
}

test("Ctrl 多选后出现一起打开的入口与右键菜单项", async () => {
  const app = await boot();
  await searchCargo(app);

  await app.keyboard.down("ctrl");
  await app.press("id:result-Cargo.lock");
  await app.press("id:result-Cargo.toml");
  await app.keyboard.up("ctrl");

  await app.waitUntil(() => app.texts().includes("已选 2 项"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("打开到 winc（2）");

  // 右键已多选中的行：菜单首项变成「打开选中的 2 个文件」。
  await app.rightClick("id:result-Cargo.toml");
  await app.waitUntil(() => app.texts().includes("打开选中的 2 个文件"), { timeout: 8000 });
  await app.keyboard.press("escape");

  // 清空选择：计数与「打开到 winc」按钮一起消失。
  await app.press("id:clear-selected");
  await app.waitUntil(
    () => !app.texts().includes("已选 2 项") && !app.texts().join("\n").includes("打开到 winc（2）"),
    { timeout: 8000 },
  );
});

test("Shift 连选一段，单选时不显示一起打开按钮", async () => {
  const app = await boot();
  await searchCargo(app);

  // 普通点击：只选一行，不显示「打开到 winc」。
  await app.press("id:result-Cargo.lock");
  await app.waitUntil(() => app.texts().includes("已选 1 项"), { timeout: 8000 });
  expect(app.texts().join("\n")).not.toContain("打开到 winc（2）");

  // Shift 连选到另一行：两行都选中。
  await app.keyboard.down("shift");
  await app.press("id:result-Cargo.toml");
  await app.keyboard.up("shift");
  await app.waitUntil(() => app.texts().includes("已选 2 项"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("打开到 winc（2）");
});

test("普通点击多选中的某一行会收拢成单选", async () => {
  const app = await boot();
  await searchCargo(app);

  await app.keyboard.down("ctrl");
  await app.press("id:result-Cargo.lock");
  await app.press("id:result-Cargo.toml");
  await app.keyboard.up("ctrl");
  await app.waitUntil(() => app.texts().includes("已选 2 项"), { timeout: 8000 });

  await app.press("id:result-Cargo.lock");
  await app.waitUntil(() => app.texts().includes("已选 1 项"), { timeout: 8000 });
  expect(app.texts().join("\n")).not.toContain("打开到 winc（2）");
});

// 右键「发送到 Agent」子菜单：侧栏文件夹与搜索结果行都能看到，优先列出 WorkBuddy 与 WorkBuddy AI。
// 不实际点选 Agent 项：那会通过系统协议唤起本机真实的桌面端。
import { expect, test } from "nsh/test";

import { boot, ensureExtBound } from "./test-helpers";

test("文件夹右键菜单提供发送到 Agent 子菜单，优先 WorkBuddy 与 WorkBuddy AI", async () => {
  const app = await boot();
  await ensureExtBound(app);

  await app.rightClick("id:folder-valise-native");
  await app.waitUntil(() => app.texts().includes("发送到 Agent"), { timeout: 8000 });
  // 展开子菜单（只打开二级菜单，不选择具体 Agent，避免唤起真实桌面端）。
  await app.press("id:agent-menu-trigger");
  await app.waitUntil(() => app.texts().join("\n").includes("WorkBuddy AI"), { timeout: 8000 });
  const joined = app.texts().join("\n");
  expect(joined).toContain("发送到 Agent");
  expect(joined).toContain("WorkBuddy");
  expect(joined).toContain("WorkBuddy AI");
  // 优先级：WorkBuddy 在 WorkBuddy AI 之前。
  expect(joined.indexOf("WorkBuddy")).toBeLessThan(joined.indexOf("WorkBuddy AI"));
});

test("设置面板展示全局 Agent 识别结果并支持新增自定义 Agent", async () => {
  const app = await boot();
  await app.press("设置");
  await app.press("id:settings-tab-agents");
  await app.waitUntil(() => app.texts().join("\n").includes("本机识别结果"), { timeout: 8000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("WorkBuddy");
  expect(texts).toContain("Paseo");
  expect(texts).toContain("T3 Code");
  expect(texts).toContain("Orca");
  expect(texts).toContain("Claude Code");
  expect(texts).toContain("Codex");
  expect(texts).toContain("自定义 Agent");

  // 新增自定义 Agent 只改本地表单状态，点取消不写入持久配置。
  await app.press("id:settings-add-agent");
  await app.waitUntil(() => app.texts().join("\n").includes("参数模板"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("新 Agent");
  expect(app.texts().join("\n")).toContain("桌面应用 app");
  await app.press("取消");
});

test("搜索结果行右键菜单同样提供发送到 Agent", async () => {
  const app = await boot();
  await ensureExtBound(app);
  // 切到文件名模式并搜出 Cargo.toml。
  await app.press("文件名");
  await app.type("id:search-input", "Cargo");
  await app.press("id:search-button");
  await app.waitUntil(() => app.texts().join("\n").includes("Cargo.toml"), { timeout: 20000 });

  await app.rightClick("id:result-Cargo.toml");
  await app.waitUntil(() => app.texts().includes("发送到 Agent"), { timeout: 8000 });
  await app.press("id:agent-menu-trigger");
  await app.waitUntil(() => app.texts().join("\n").includes("WorkBuddy AI"), { timeout: 8000 });
  const joined = app.texts().join("\n");
  expect(joined).toContain("发送到 Agent");
  expect(joined).toContain("WorkBuddy");
  expect(joined).toContain("WorkBuddy AI");
});

// 默认变更工作区、设置项，以及所有搜索数据的树状 / 平铺切换。
import { expect, test } from "nsh/test";

import {
  addPathViaMenu,
  boot,
  confirmRepoPickIfAny,
  ensureExtBound,
  type TestApp,
} from "./test-helpers";

const GIT_FIXTURE = "C://Users//92512//Documents//dev//Valise//test-fixtures-vcs//git-demo";

async function bindAndScopeGit(app: TestApp) {
  await addPathViaMenu(app, "default", GIT_FIXTURE);
  await confirmRepoPickIfAny(app);
  await app.waitUntil(() => !app.texts().includes("手动添加文件夹"), { timeout: 12000 });
  await app.waitUntil(() => app.texts().some((t) => t.includes("git-demo")), { timeout: 12000 });
  await app.press("id:folder-git-demo");
  await app.waitUntil(() => app.texts().join("\n").includes("选中文件夹：git-demo"), {
    timeout: 8000,
  });
}

test("设置面板提供默认模式与默认展示方式配置", async () => {
  const app = await boot();
  await app.press("设置");
  await app.waitUntil(() => app.texts().join("\n").includes("默认视图"), { timeout: 8000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("启动时默认模式");
  expect(texts).toContain("变更工作区");
  expect(texts).toContain("结果展示方式");
  expect(texts).toContain("树状");
  expect(texts).toContain("平铺");

  // 只验证控件可点，不保存（避免改动持久配置影响其它用例）。
  await app.press("id:settings-view-tree");
  await app.press("id:settings-view-flat");
  await app.press("取消");
  await app.waitUntil(() => !app.texts().join("\n").includes("默认视图"), { timeout: 8000 });
});

test("设置面板提供终端 shell 配置与探测结果", async () => {
  const app = await boot();
  await app.press("设置");
  await app.press("id:settings-tab-terminal");
  await app.waitUntil(() => app.texts().join("\n").includes("内置终端使用的 Shell"), { timeout: 8000 });

  const texts = app.texts().join("\n");
  expect(texts).toContain("启动方式");
  expect(texts).toContain("自动");
  expect(texts).toContain("PowerShell 7");
  expect(texts).toContain("探测结果");
  expect(texts).toContain("当前选用");

  // 只验证控件可点，不保存（避免改动持久配置影响其它用例）。
  await app.press("id:settings-shell-pwsh7");
  await app.press("id:settings-shell-custom");
  await app.waitUntil(() => app.texts().join("\n").includes("可执行文件完整路径"), { timeout: 8000 });
  await app.press("id:settings-shell-auto");
  await app.press("取消");
  await app.waitUntil(() => !app.texts().join("\n").includes("内置终端使用的 Shell"), { timeout: 8000 });
});

test("搜索结果支持树状与平铺切换", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await app.press("文件名");
  await app.type("id:search-input", "Cargo");
  await app.press("id:search-button");
  await app.waitUntil(() => app.texts().join("\n").includes("Cargo.toml"), { timeout: 20000 });

  // 默认平铺：没有树节点。
  expect(app.shows("id:tree-node-valise-native")).toBe(false);

  await app.press("id:view-tree");
  await app.waitUntil(() => app.shows("id:tree-node-valise-native"), { timeout: 8000 });
  expect(app.shows("id:result-Cargo.toml")).toBe(true);
  expect(app.texts().join("\n")).not.toContain("├─ ");

  // 折叠根节点后文件行隐藏，再「全展开」恢复。
  await app.press("id:tree-node-valise-native");
  await app.waitUntil(() => !app.texts().join("\n").includes("Cargo.toml"), { timeout: 8000 });
  await app.press("全展开");
  await app.waitUntil(() => app.texts().join("\n").includes("Cargo.toml"), { timeout: 8000 });

  // 切回平铺：树节点消失，结果仍在。
  await app.press("id:view-flat");
  await app.waitUntil(() => !app.shows("id:tree-node-valise-native"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("Cargo.toml");
});

test("变更工作区与历史文件列表支持树状切换", async () => {
  const app = await boot();
  await bindAndScopeGit(app);
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });

  await app.press("id:view-tree");
  await app.waitUntil(() => app.shows("id:vcs-row-app.txt"), { timeout: 8000 });

  await app.press("历史");
  await app.waitUntil(() => app.texts().join("\n").includes("second commit"), { timeout: 20000 });
  await app.waitUntil(() => app.shows("id:vcs-tree-docs"), { timeout: 8000 });

  await app.press("id:view-flat");
  await app.waitUntil(() => !app.shows("id:vcs-tree-docs"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("second commit");
});

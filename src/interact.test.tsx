// 交互链路：右键菜单、管理员提权白名单拦截、绑定路径的校验分支。
//
// 拖拽绑定与「手动添加路径」共用同一个 Rust 入口（addFolders），
// 所以这里用弹窗路径覆盖校验逻辑；拖放本身由平台提供 URI 列表，
// 无头环境下 dropFiles 会让 runner 无法退出，故不在测试里驱动。
import { expect, test } from "nsh/test";

import {
  EXT_DIR,
  README_FILE,
  addPathViaMenu,
  boot,
  confirmRepoPickIfAny,
  ensureExtBound,
  findCargo,
} from "./test-helpers";

test("分组提供文件夹选择器入口", async () => {
  const app = await boot();
  // 卡片头部的「+」按钮（点击会打开系统选择文件夹对话框）。
  await app.waitUntil(() => app.shows("id:group-pick-default"), { timeout: 8000 });

  // 右键菜单里也有「选择文件夹…」。不实际点击：会拉起系统模态框，无头宿主关不掉它。
  await app.rightClick("id:group-default");
  await app.waitUntil(() => app.texts().includes("选择文件夹…"), { timeout: 8000 });
  const texts = app.texts();
  expect(texts).toContain("选择文件夹…");
  expect(texts).toContain("手动添加路径…");
});

test("分组支持折叠与展开", async () => {
  const app = await boot();
  await ensureExtBound(app);
  // 折叠默认分组：文件夹行收起，分组标题与计数仍在。
  await app.press("id:group-toggle-default");
  await app.waitUntil(() => !app.texts().some((t) => t.includes("folderquicktool-native")), {
    timeout: 8000,
  });
  expect(app.texts()).toContain("默认");

  // 再点一次展开，文件夹行回来。
  await app.press("id:group-toggle-default");
  await app.waitUntil(() => app.texts().some((t) => t.includes("folderquicktool-native")), {
    timeout: 8000,
  });

  // 顶部「全部折叠」一键收起全部分组，按钮随之变为「全部展开」。
  await app.press("id:groups-toggle-all");
  await app.waitUntil(() => app.texts().includes("全部展开"), { timeout: 8000 });
  expect(app.texts().some((t) => t.includes("folderquicktool-native"))).toBe(false);
  await app.press("id:groups-toggle-all");
  await app.waitUntil(() => app.texts().some((t) => t.includes("folderquicktool-native")), {
    timeout: 8000,
  });
});

test("结果项右键菜单包含基础项", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await findCargo(app);

  await app.rightClick("Cargo.toml");
  await app.waitUntil(() => app.texts().includes("管理员打开（白名单校验）"), { timeout: 8000 });

  // 右键菜单是组件渲染的浮层，直接读屏幕文本（不是原生菜单）。
  const texts = app.texts();
  expect(texts).toContain("打开");
  expect(texts).toContain("PowerShell 打开");
  expect(texts).toContain("管理员打开（白名单校验）");
  expect(texts).toContain("复制路径");
  expect(texts).toContain("打开所在目录");
});

test("管理员打开对 .toml 直接拦截并提示", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await findCargo(app);

  await app.rightClick("Cargo.toml");
  await app.waitUntil(() => app.texts().includes("管理员打开（白名单校验）"), { timeout: 8000 });
  await app.press("管理员打开（白名单校验）");

  await app.waitUntil(() => app.texts().includes("管理员打开被拒绝"), { timeout: 8000 });
  const body = app
    .texts()
    .filter((t) => t.includes("白名单内"))
    .join("\n");
  expect(body).toContain("toml");
  expect(body).toContain(".exe");
});

test("重复添加已绑定的文件夹只提示重复", async () => {
  const app = await boot();
  await ensureExtBound(app);
  const before = (app.texts().find((t) => t.includes("个固定文件夹")) ?? "").split(" 个")[0];

  // 弹窗关掉后可能还留着遮罩，先点一下模式切换把它带走，再右键。
  await app.press("文件名");
  await addPathViaMenu(app, "default", EXT_DIR);
  await confirmRepoPickIfAny(app);
  await app.waitUntil(() => app.texts().join("\n").includes("跳过 1 个重复项"), {
    timeout: 12000,
  });

  // 计数没变，说明没有写入第二份。
  const after = (app.texts().find((t) => t.includes("个固定文件夹")) ?? "").split(" 个")[0];
  expect(after).toBe(before);
});

test("添加文件（非文件夹）给出明确提示", async () => {
  const app = await boot();
  await addPathViaMenu(app, "default", README_FILE);

  await app.waitUntil(() => app.texts().includes("有内容不是有效文件夹"), { timeout: 12000 });
  const body = app.texts().filter((t) => t.includes("README.md")).join("\n");
  expect(body).toContain("README.md");
});

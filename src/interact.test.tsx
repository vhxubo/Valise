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
  SRC_DIR,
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
  await app.waitUntil(() => !app.texts().some((t) => t.includes("valise-native")), {
    timeout: 8000,
  });
  expect(app.texts()).toContain("默认");

  // 再点一次展开，文件夹行回来。
  await app.press("id:group-toggle-default");
  await app.waitUntil(() => app.texts().some((t) => t.includes("valise-native")), {
    timeout: 8000,
  });

  // 顶部「全部折叠」一键收起全部分组，按钮随之变为「全部展开」。
  await app.press("id:groups-toggle-all");
  await app.waitUntil(
    () => app.accessibility("id:groups-toggle-all")?.label === "全部展开",
    { timeout: 8000 },
  );
  expect(app.texts().some((t) => t.includes("valise-native"))).toBe(false);
  await app.press("id:groups-toggle-all");
  await app.waitUntil(() => app.texts().some((t) => t.includes("valise-native")), {
    timeout: 8000,
  });
});

test("分组头部只保留操作按钮：清空选择与全部折叠同一行，无计数和选中提示", async () => {
  const app = await boot();
  expect(app.shows("id:folder-all")).toBe(false);
  expect(app.texts().some((t) => t.includes("个固定文件夹"))).toBe(false);
  expect(app.texts().some((t) => t.includes("仅搜索选中项"))).toBe(false);

  await ensureExtBound(app);
  await app.press("id:folder-valise-native");
  await app.waitUntil(() => app.shows("id:folder-clear-selection"), { timeout: 8000 });
  expect(app.texts().some((t) => t.includes("已选 1 个文件夹"))).toBe(false);

  const clear = app.layout("id:folder-clear-selection")!;
  const toggle = app.layout("id:groups-toggle-all")!;
  expect(Math.abs(clear.y - toggle.y)).toBeLessThanOrEqual(2);
  expect(clear.x).toBeLessThan(toggle.x);

  await app.press("id:folder-clear-selection");
  await app.waitUntil(() => !app.shows("id:folder-clear-selection"), { timeout: 8000 });
});

test("分组头部只留生效开关：整组选中改走 Ctrl + 点击组名", async () => {
  const app = await boot();
  await ensureExtBound(app);
  expect(app.shows("id:group-select-default")).toBe(false);
  expect(app.shows("id:group-active-default")).toBe(true);

  await app.keyboard.down("ctrl");
  await app.press("id:group-toggle-default");
  await app.keyboard.up("ctrl");
  await app.waitUntil(() => app.shows("id:folder-clear-selection"), { timeout: 8000 });
  expect(app.accessibility("id:scope-label")?.label).toMatch(/范围：选中 \d+ 个文件夹/);

  // 普通点击仍是折叠 / 展开，不改选中范围。
  await app.press("id:group-toggle-default");
  await app.waitUntil(() => !app.texts().some((t) => t.includes("valise-native")), {
    timeout: 8000,
  });
  expect(app.shows("id:folder-clear-selection")).toBe(true);
  await app.press("id:group-toggle-default");
  await app.waitUntil(() => app.texts().some((t) => t.includes("valise-native")), {
    timeout: 8000,
  });
});

test("文件夹行用整行高亮表示选中，不再显示复选框", async () => {
  const app = await boot();
  await ensureExtBound(app);
  const row = "id:folder-valise-native";
  const name = "id:folder-valise-native >> text:valise-native";
  const colorBefore = app.spanStyle(name).color;

  await app.press(row);
  await app.waitUntil(() => app.shows("id:folder-clear-selection"), { timeout: 8000 });
  expect(app.spanStyle(name).color).not.toBe(colorBefore);
  expect(app.viewStyle(row)?.backgroundColor).toBeTruthy();

  await app.press("id:folder-clear-selection");
  await app.waitUntil(() => !app.shows("id:folder-clear-selection"), { timeout: 8000 });
  expect(app.spanStyle(name).color).toBe(colorBefore);
});

test("分组与文件夹行首展示对应图标", async () => {
  const app = await boot();
  await ensureExtBound(app);
  expect(app.shows("id:group-icon-default")).toBe(true);
  expect(app.shows("id:folder-icon-valise-native")).toBe(true);

  const icon = app.layout("id:folder-icon-valise-native")!;
  const name = app.layout("id:folder-valise-native >> text:valise-native")!;
  expect(icon.width).toBeGreaterThan(0);
  expect(icon.x).toBeLessThan(name.x);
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

test("结果项右键菜单包含重命名与删除到回收站，且带确认 / 校验", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await findCargo(app);

  await app.rightClick("Cargo.toml");
  await app.waitUntil(() => app.texts().includes("删除到回收站…"), { timeout: 8000 });
  let texts = app.texts();
  expect(texts).toContain("重命名…");
  expect(texts).toContain("删除到回收站…");

  // 点删除：确认框文案含文件名；取消后文件仍在列表里。
  await app.press("删除到回收站…");
  await app.waitUntil(
    () => app.texts().some((t) => t.includes("确定要把「Cargo.toml」移到回收站吗")),
    { timeout: 8000 },
  );
  await app.press("id:dialog-cancel");
  await app.waitUntil(
    () => !app.texts().some((t) => t.includes("移到回收站吗")),
    { timeout: 8000 },
  );
  expect(app.texts().join("\n")).toContain("Cargo.toml");

  // 重命名：弹窗标题 / 初始值 / 非法字符校验（失败 toast，不重开弹窗）。
  await app.rightClick("id:result-Cargo.toml");
  await app.waitUntil(() => app.texts().includes("重命名…"), { timeout: 8000 });
  await app.press("重命名…");
  await app.waitUntil(() => app.shows("id:prompt-input"), { timeout: 8000 });
  expect(app.texts()).toContain("重命名");
  await app.clear("id:prompt-input");
  await app.type("id:prompt-input", "bad:name.txt");
  await app.press("id:prompt-confirm");
  await app.waitUntil(
    () => app.texts().some((t) => t.includes("名称不能包含")),
    { timeout: 8000 },
  );
  expect(app.shows("id:prompt-input")).toBe(false);
  expect(app.texts().join("\n")).toContain("Cargo.toml");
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
  const before = app.count("id:folder-valise-native");

  // 弹窗关掉后可能还留着遮罩，先点一下模式切换把它带走，再右键。
  await app.press("文件名");
  await addPathViaMenu(app, "default", EXT_DIR);
  await confirmRepoPickIfAny(app);
  await app.waitUntil(() => app.texts().join("\n").includes("跳过 1 个重复项"), {
    timeout: 12000,
  });

  // 文件夹行数没变，说明没有写入第二份。
  expect(app.count("id:folder-valise-native")).toBe(before);
});

test("添加文件（非文件夹）给出明确提示", async () => {
  const app = await boot();
  await addPathViaMenu(app, "default", README_FILE);

  await app.waitUntil(() => app.texts().includes("有内容不是有效文件夹"), { timeout: 12000 });
  const body = app.texts().filter((t) => t.includes("README.md")).join("\n");
  expect(body).toContain("README.md");
});

test("侧栏文件夹右键可删除到回收站，取消后保留绑定", async () => {
  const app = await boot();
  await ensureExtBound(app);

  await app.rightClick("id:folder-valise-native");
  await app.waitUntil(() => app.texts().includes("删除到回收站…"), { timeout: 8000 });
  expect(app.texts()).toContain("从本组移除");

  await app.press("删除到回收站…");
  await app.waitUntil(
    () => app.texts().some((t) => t.includes("确定要把「valise-native」移到回收站吗")),
    { timeout: 8000 },
  );
  await app.press("id:dialog-cancel");
  await app.waitUntil(() => app.shows("id:folder-valise-native"), { timeout: 8000 });
});

test("侧边栏底部不再显示导入入口", async () => {
  const app = await boot();
  expect(app.shows("id:bind-zone")).toBe(false);
  expect(app.texts().some((t) => t.includes("点击选择，或拖入文件夹"))).toBe(false);
  expect(app.texts().some((t) => t.includes("支持多选"))).toBe(false);
});

test("文件夹右键菜单包含压缩到 zip，文件结果右键菜单不含", async () => {
  const app = await boot();
  await ensureExtBound(app);

  // 侧栏固定文件夹行：右键菜单有「压缩到 zip」。
  await app.rightClick("id:folder-valise-native");
  await app.waitUntil(() => app.texts().includes("压缩到 zip"), { timeout: 8000 });
  expect(app.texts()).toContain("压缩到 zip");

  // 搜索结果是文件：右键菜单不应出现压缩项（只压缩目录）。
  await app.press("文件名");
  await findCargo(app);
  await app.rightClick("Cargo.toml");
  await app.waitUntil(() => app.texts().includes("管理员打开（白名单校验）"), { timeout: 8000 });
  expect(app.texts()).not.toContain("压缩到 zip");
});

test("组内文件夹可以拖拽排序并落盘", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await addPathViaMenu(app, "default", SRC_DIR);
  await confirmRepoPickIfAny(app);
  await app.waitUntil(() => app.shows("id:folder-src"), { timeout: 12000 });

  const dragHandle = "id:folder-drag-src";
  expect(app.shows(dragHandle)).toBe(true);
  const beforeSrc = app.layout("id:folder-src")!;
  const beforeNative = app.layout("id:folder-valise-native")!;
  // 只有 src 在 valise-native 下面时才需要往上拖；顺序已变（上次测试留下）则反向拖。
  const srcIsBelow = beforeSrc.y > beforeNative.y;
  const dy = srcIsBelow
    ? beforeNative.y - beforeSrc.y - 8
    : beforeNative.y + beforeNative.height + 8 - beforeSrc.y;
  expect(Math.abs(dy)).toBeGreaterThan(4);

  await app.drag(dragHandle, { x: 0, y: dy });
  await app.waitUntil(
    () => {
      const a = app.layout("id:folder-src");
      const b = app.layout("id:folder-valise-native");
      return !!a && !!b && (srcIsBelow ? a.y < b.y : a.y > b.y);
    },
    { timeout: 12000 },
  );

  // 重新起一个应用读配置：顺序确实写盘，而不是只在内存里换了位置。
  const reopened = await boot();
  const a = reopened.layout("id:folder-src");
  const b = reopened.layout("id:folder-valise-native");
  expect(!!a && !!b && (srcIsBelow ? a.y < b.y : a.y > b.y)).toBe(true);
});

test("文件夹别名只在侧栏展示，写入配置后可清除", async () => {
  const app = await boot();
  await ensureExtBound(app);
  const row = "id:folder-valise-native";
  const originalLabel = `${row} >> text:valise-native`;
  const aliasedLabel = `${row} >> text:核心库`;

  // 上次测试若中途失败可能留下别名，先清掉，保证从原名开始。
  await app.rightClick(row);
  await app.waitUntil(() => app.texts().includes("设置别名…"), { timeout: 8000 });
  if (app.texts().includes("清除别名")) {
    await app.press("清除别名");
    await app.waitUntil(() => app.shows(originalLabel), { timeout: 8000 });
    await app.rightClick(row);
    await app.waitUntil(() => app.texts().includes("设置别名…"), { timeout: 8000 });
  }

  await app.press("设置别名…");
  await app.waitUntil(() => app.texts().includes("设置文件夹别名"), { timeout: 8000 });
  await app.type("id:prompt-input", "核心库");
  await app.press("id:prompt-confirm");
  await app.waitUntil(() => app.shows(aliasedLabel), { timeout: 8000 });
  expect(app.shows(originalLabel)).toBe(false);

  // 重开应用：别名确实落盘，而不是只在当前内存里生效。
  const reopened = await boot();
  expect(reopened.shows(aliasedLabel)).toBe(true);

  await reopened.rightClick(row);
  await reopened.waitUntil(() => reopened.texts().includes("清除别名"), { timeout: 8000 });
  await reopened.press("清除别名");
  await reopened.waitUntil(() => reopened.shows(originalLabel), { timeout: 8000 });
  expect(reopened.shows(aliasedLabel)).toBe(false);
});

test("拖拽排序的插入线只出现在所属分组，其它分组不受影响", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await addPathViaMenu(app, "default", SRC_DIR);
  await confirmRepoPickIfAny(app);
  await app.waitUntil(() => app.shows("id:folder-src"), { timeout: 12000 });
  expect(app.count("id:folder-drop-line")).toBe(0);

  // 按住把手跨过多行，让落点指示线出现；拖动期间最多只应有一条线。
  await app.dragAndHold("id:folder-drag-src", { x: 0, y: 60 });
  expect(app.count("id:folder-drop-line")).toBeLessThanOrEqual(1);
  await app.drop();
  await app.waitUntil(() => app.count("id:folder-drop-line") === 0, { timeout: 8000 });
});

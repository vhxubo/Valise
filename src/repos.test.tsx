// 「加入文件夹」的层级仓库发现：层级展示、父级/任一级勾选、排除常见目录。
//
// 仓库发现发生在 Rust 侧（repos.rs 已有 5 个单测覆盖嵌套/排除/git 文件标记等），
// 这里覆盖 UI 链路：加入一个含嵌套 git/svn 仓库的目录 → 弹出层级选择框 →
// 勾选父级/子级 → 绑定并带层级元数据展示。
//
// 夹具目录 `test-fixtures-repos/` 预先放在项目根（api/api/nested 两个 git 仓库、
// legacy 一个 svn 仓库、node_modules/pkg 一个应被排除的假仓库）。无头测试沙箱不允许
// JS 侧写文件系统，所以不在这里现场创建；与既有测试引用 `ext`/`src` 的方式一致。
import { expect, test } from "nsh/test";

import { addPathViaMenu, boot } from "./test-helpers";

const FIXTURE = "C:\\Users\\92512\\Documents\\dev\\FolderQuickTool\\test-fixtures-repos";

async function openRepoPicker(app: Awaited<ReturnType<typeof boot>>) {
  await addPathViaMenu(app, "default", FIXTURE);
  await app.waitUntil(() => app.texts().some((t) => t.includes("发现项目 / 仓库")), {
    timeout: 12000,
  });
}

test("加入文件夹后按层级展示仓库并排除常见目录", async () => {
  const app = await boot();
  await openRepoPicker(app);

  const listed = app.texts().join("\n");
  expect(listed).toContain("api");
  expect(listed).toContain("nested");
  expect(listed).toContain("legacy");
  expect(listed).toContain("GIT");
  expect(listed).toContain("SVN");
  // node_modules 里的假仓库 pkg 被排除：总数只应是 api / nested / legacy 三个。
  expect(listed).toContain("已选 3 / 3");
  expect(listed).not.toContain("pkg");
  // 嵌套仓库带树状连接线（顶层不画线，子级才有）。
  expect(listed).toContain("└─ ");
});

test("取消父级会连带取消其下所有嵌套仓库", async () => {
  const app = await boot();
  await openRepoPicker(app);

  // 默认 3 / 3 全选；点 api（父级）→ 取消 api 与 nested，只剩 legacy。
  await app.press("id:repo-node-api");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已选 1 / 3")), {
    timeout: 8000,
  });
  // 行自身的勾选态也要跟着变（只更新顶部计数是不够的）。
  expect(app.accessibility("id:repo-node-api")?.checked).toBe("false");
  // 再点一次 api → 父级与嵌套仓库一起勾回，恢复 3 / 3。
  await app.press("id:repo-node-api");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已选 3 / 3")), {
    timeout: 8000,
  });
  expect(app.accessibility("id:repo-node-api")?.checked).toBe("true");
  await app.press("取消");
  await app.waitUntil(
    () => !app.texts().some((t) => t.includes("发现项目 / 仓库")),
    { timeout: 8000 },
  );
});

test("绑定选中仓库后左栏按层级展示且不显示仓库类型", async () => {
  const app = await boot();
  await openRepoPicker(app);

  // 取消父级 api（连同 nested），只绑定 legacy（svn）。
  await app.press("id:repo-node-api");
  await app.waitUntil(() => app.texts().some((t) => t.includes("已选 1 / 3")), {
    timeout: 8000,
  });
  await app.press("id:repo-pick-confirm");
  await app.waitUntil(
    () => !app.texts().some((t) => t.includes("发现项目 / 仓库")),
    { timeout: 12000 },
  );
  await app.waitUntil(() => app.texts().some((t) => t.includes("legacy")), { timeout: 12000 });
  const texts = app.texts().join("\n");
  // 配置跨测试运行持久：首次是「已绑定 1 个仓库」，重复运行则是「跳过 1 个重复项」。
  expect(/已绑定 1 个仓库|跳过 1 个重复项/.test(texts)).toBe(true);
  expect(texts).not.toContain("SVN");
});

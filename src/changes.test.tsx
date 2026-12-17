// 变更模式（git / svn）：工作区编辑状态列表 + diff 预览、历史提交改动的文件 + diff。
//
// 夹具 `test-fixtures-vcs/` 是预先建好的真实 git / svn 仓库（已在 .gitignore 中），
// 无头测试沙箱不允许 JS 侧写文件系统，所以不在测试里现场创建。
import { expect, open, test } from "nsh/test";

import {
  addPathViaMenu,
  boot,
  confirmRepoPickIfAny,
  DESKTOP,
  type TestApp,
} from "./test-helpers";

const GIT_FIXTURE = "C:\\Users\\92512\\Documents\\dev\\Valise\\test-fixtures-vcs\\git-demo";
const SVN_FIXTURE = "C:\\Users\\92512\\Documents\\dev\\Valise\\test-fixtures-vcs\\svn-demo";

/** 绑定夹具仓库（仓库层级弹窗默认全选确认），但先不选中文件夹。 */
async function bindOnly(app: TestApp, path: string, folderName: string) {
  await addPathViaMenu(app, "default", path);
  await confirmRepoPickIfAny(app);
  await app.waitUntil(() => !app.texts().includes("手动添加文件夹"), { timeout: 12000 });
  await app.waitUntil(() => app.texts().some((t) => t.includes(folderName)), {
    timeout: 12000,
  });
}

/** 绑定夹具仓库（仓库层级弹窗默认全选确认），并只选中它作为搜索范围。 */
async function bindAndScope(app: TestApp, path: string, folderName: string) {
  await bindOnly(app, path, folderName);
  await app.press(`id:folder-${folderName}`);
  await app.waitUntil(() => app.shows("id:folder-clear-selection"), {
    timeout: 8000,
  });
}

test("变更模式：工作区状态列表、diff 预览与右键菜单", async () => {
  const app = await boot();
  await bindAndScope(app, GIT_FIXTURE, "git-demo");

  await app.press("变更");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });

  const texts = app.texts().join("\n");
  expect(texts).toContain("3 个文件有修改");
  expect(texts).toContain("app.txt");
  expect(texts).toContain("staged.txt");
  expect(texts).toContain("notes.txt");
  // 未跟踪文件的合成 diff 在左侧列表元信息里也有提示。
  expect(texts).toContain("未跟踪");

  // 加载后自动选中第一个变更（app.txt）并展示工作区 diff。
  await app.waitUntil(() => app.texts().join("\n").includes("+line3"), { timeout: 15000 });
  expect(app.shows("id:vcs-open")).toBe(true);

  // 右键未跟踪文件：先选中它并加载合成的新增 diff，菜单里提供打开入口。
  await app.rightClick("id:vcs-row-notes.txt");
  await app.waitUntil(() => app.texts().includes("PowerShell 打开"), { timeout: 8000 });
  await app.waitUntil(() => app.texts().join("\n").includes("+untracked note"), {
    timeout: 15000,
  });
  await app.keyboard.press("escape");
});

test("变更模式：树状视图目录行右键提供压缩到 zip", async () => {
  const app = await boot();
  await bindAndScope(app, GIT_FIXTURE, "git-demo");

  await app.press("变更");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });
  // 历史提交里有 docs/readme.md，切到树状视图后 docs 是目录行。
  await app.press("历史");
  await app.waitUntil(() => app.texts().join("\n").includes("second commit"), { timeout: 20000 });
  await app.press("id:view-tree");
  await app.waitUntil(() => app.shows("id:vcs-tree-docs"), { timeout: 8000 });

  await app.rightClick("id:vcs-tree-docs");
  await app.waitUntil(() => app.texts().includes("压缩到 zip"), { timeout: 8000 });
  const menuTexts = app.texts();
  expect(menuTexts).toContain("压缩到 zip");
  expect(menuTexts).toContain("PowerShell 打开");
  expect(menuTexts).toContain("复制路径");
  await app.keyboard.press("escape");
});

test("变更模式：仓库根目录标题右键支持压缩到 zip 与发送到 Agent", async () => {
  const app = await boot();
  await bindAndScope(app, GIT_FIXTURE, "git-demo");

  await app.press("变更");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });
  await app.rightClick("id:vcs-root-git-demo");
  await app.waitUntil(() => app.texts().includes("压缩到 zip"), { timeout: 8000 });
  const texts = app.texts();
  expect(texts).toContain("压缩到 zip");
  expect(texts).toContain("发送到 Agent");
  expect(texts).toContain("复制路径");
  expect(texts.indexOf("发送到 Agent")).toBeLessThan(texts.indexOf("打开（资源管理器）"));
  await app.keyboard.press("escape");
});

test("变更模式：工作区状态标签默认全选，点击反选筛选列表", async () => {
  const app = await boot();
  await bindAndScope(app, GIT_FIXTURE, "git-demo");

  await app.press("变更");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });
  // 默认全选：三个文件都在，且没有「恢复全选」按钮。
  let texts = app.texts().join("\n");
  expect(texts).toContain("app.txt");
  expect(texts).toContain("staged.txt");
  expect(texts).toContain("notes.txt");
  expect(app.shows("id:vcs-status-reset")).toBe(false);

  // 点击「修改」标签反选：app.txt 从列表消失，自动改选第一个可见文件。
  await app.press("id:vcs-status-M");
  await app.waitUntil(() => !app.texts().join("\n").includes("app.txt"), { timeout: 8000 });
  texts = app.texts().join("\n");
  expect(texts).toContain("staged.txt");
  expect(texts).toContain("notes.txt");
  expect(app.shows("id:vcs-status-reset")).toBe(true);

  // 再点一次恢复显示。
  await app.press("id:vcs-status-M");
  await app.waitUntil(() => app.texts().join("\n").includes("app.txt"), { timeout: 8000 });
  expect(app.shows("id:vcs-status-reset")).toBe(false);

  // 同时反选两个状态后，用「恢复全选」一次恢复。
  await app.press("id:vcs-status-M");
  await app.press("id:vcs-status-?");
  await app.waitUntil(() => !app.texts().join("\n").includes("notes.txt"), { timeout: 8000 });
  await app.press("id:vcs-status-reset");
  await app.waitUntil(
    () => {
      const t = app.texts().join("\n");
      return t.includes("app.txt") && t.includes("staged.txt") && t.includes("notes.txt");
    },
    { timeout: 8000 },
  );
});

test("变更模式：历史提交列表、历史 diff 与折叠", async () => {
  const app = await boot();
  await bindAndScope(app, GIT_FIXTURE, "git-demo");

  await app.press("变更");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });
  await app.press("历史");
  await app.waitUntil(() => app.texts().join("\n").includes("second commit"), { timeout: 20000 });

  const texts = app.texts().join("\n");
  expect(texts).toContain("2 次提交");
  expect(texts).toContain("first commit");
  expect(texts).toContain("new-name.txt");
  expect(texts).toContain("docs");

  // 自动选中最新提交里的第一个文件（app.txt），展示它在那次提交里的 diff。
  await app.waitUntil(() => app.texts().join("\n").includes("+world"), { timeout: 15000 });
  // 历史页只读：不出现暂存类按钮与提交入口。
  expect(app.shows("id:vcs-stage")).toBe(false);
  expect(app.shows("id:vcs-unstage")).toBe(false);
  expect(app.shows("id:vcs-commit")).toBe(false);

  // 点击提交头折叠：该提交下的文件行消失，其它提交仍在。
  await app.press("second commit");
  await app.waitUntil(() => !app.texts().join("\n").includes("new-name.txt"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("first commit");
});

test("变更模式：svn 工作区状态与 diff", async () => {
  const app = await boot();
  await bindAndScope(app, SVN_FIXTURE, "svn-demo");

  await app.press("变更");
  await app.waitUntil(() => app.texts().join("\n").includes("2 个文件有修改"), { timeout: 20000 });

  const texts = app.texts().join("\n");
  expect(texts).toContain("2 个文件有修改");
  expect(texts).toContain("readme.txt");
  expect(texts).toContain("extra.txt");

  // 自动选中第一个（未跟踪的 extra.txt）→ 合成新增 diff。
  await app.waitUntil(() => app.texts().join("\n").includes("+svn untracked"), { timeout: 15000 });
  // 点修改过的 readme.txt → 工作区 diff 显示新增行。
  await app.press("id:vcs-row-readme.txt");
  await app.waitUntil(() => app.texts().join("\n").includes("+svn change"), { timeout: 15000 });

  // svn 无暂存区：右键只有还原与从版本库删除，但支持提交（未纳入版本控制的 extra.txt 不可勾选）。
  await app.rightClick("id:vcs-row-readme.txt");
  await app.waitUntil(() => app.texts().includes("还原更改…"), { timeout: 8000 });
  const menuTexts = app.texts();
  expect(menuTexts).toContain("从版本库删除…");
  expect(menuTexts).toContain("提交更改…");
  expect(menuTexts).not.toContain("暂存");
  expect(menuTexts).not.toContain("取消暂存");
  await app.keyboard.press("escape");

  // 提交入口对 svn 可用：只默认勾选已纳入版本控制的 readme.txt；svn 提交即上传，不显示推送按钮。
  expect(app.shows("id:vcs-push")).toBe(false);
  await app.waitUntil(() => app.accessibility("id:vcs-commit")?.label === "提交(1)", { timeout: 8000 });
  expect(app.accessibility("id:vcs-check-extra.txt")?.disabled).toBe(true);
  expect(app.accessibility("id:vcs-check-extra.txt")?.checked).toBe("false");
  await app.press("id:vcs-commit");
  await app.waitUntil(() => app.shows("id:commit-dialog"), { timeout: 8000 });
  await app.waitUntil(() => app.texts().join("\n").includes("svn-demo"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("已选 1/1");
  // 空说明点提交：行内报错且不实际提交（保护夹具仓库）。
  await app.press("id:commit-confirm");
  await app.waitUntil(() => app.shows("id:commit-error"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("请填写提交说明");
  expect(app.shows("id:commit-dialog")).toBe(true);
  await app.press("id:commit-cancel");
  await app.waitUntil(() => !app.shows("id:commit-dialog"), { timeout: 8000 });
});

test("变更模式：右键工作区入口、暂存 / 取消暂存刷新与丢弃确认", async () => {
  const app = await boot();
  await bindAndScope(app, GIT_FIXTURE, "git-demo");
  await app.press("变更");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });
  // git 仓库提供「推送」入口（不实际点击，避免访问夹具远端）。
  expect(app.shows("id:vcs-push")).toBe(true);
  // 默认勾选全部可提交文件：app.txt / staged.txt / notes.txt 共 3 个。
  await app.waitUntil(() => app.accessibility("id:vcs-commit")?.label === "提交(3)", { timeout: 8000 });
  await app.waitUntil(() => app.texts().join("\n").includes("+line3"), { timeout: 15000 });

  // 右键未暂存修改：出现暂存 / 丢弃更改… / 提交更改…
  await app.rightClick("id:vcs-row-app.txt");
  await app.waitUntil(() => app.texts().includes("丢弃更改…"), { timeout: 8000 });
  let texts = app.texts();
  expect(texts).toContain("暂存");
  expect(texts).toContain("丢弃更改…");
  expect(texts).toContain("提交更改…");
  // 已跟踪的修改文件同样支持删除到回收站（撤销由系统回收站保证）。
  expect(texts).toContain("删除到回收站…");
  // 点丢弃：弹出确认框，文案含文件名；取消后不执行、diff 保持。
  await app.press("丢弃更改…");
  await app.waitUntil(
    () => app.texts().some((t) => t.includes("确定要丢弃「app.txt」")),
    { timeout: 8000 },
  );
  expect(app.shows("id:dialog-cancel")).toBe(true);
  expect(app.shows("id:dialog-confirm")).toBe(true);
  await app.press("id:dialog-cancel");
  await app.waitUntil(
    () => !app.texts().some((t) => t.includes("确定要丢弃「app.txt」")),
    { timeout: 8000 },
  );
  expect(app.texts().join("\n")).toContain("+line3");

  // 用 diff 头部「暂存」：出现「取消暂存」；取消暂存恢复原状态，工作区仍有 +line3。
  await app.press("id:vcs-stage");
  await app.waitUntil(() => app.shows("id:vcs-unstage"), { timeout: 8000 });
  await app.press("id:vcs-unstage");
  await app.waitUntil(() => app.shows("id:vcs-stage"), { timeout: 8000 });
  await app.waitUntil(() => app.texts().join("\n").includes("+line3"), { timeout: 15000 });

  // 多选控制：取消勾选 notes.txt → 提交(2)；清空 → 提交(0)；全选 → 提交(3)。
  await app.press("id:vcs-check-notes.txt");
  await app.waitUntil(() => app.accessibility("id:vcs-commit")?.label === "提交(2)", { timeout: 8000 });
  await app.press("id:vcs-commit-none");
  await app.waitUntil(() => app.accessibility("id:vcs-commit")?.label === "提交(0)", { timeout: 8000 });
  await app.press("id:vcs-commit-all");
  await app.waitUntil(() => app.accessibility("id:vcs-commit")?.label === "提交(3)", { timeout: 8000 });

  // 提交入口：打开提交弹窗（勾选清单 + 提交说明），不实际提交。
  await app.press("id:vcs-commit");
  await app.waitUntil(() => app.shows("id:commit-subject"), { timeout: 8000 });
  expect(app.texts()).toContain("提交更改");
  const dialogTexts = app.texts().join("\n");
  expect(dialogTexts).toContain("git-demo");
  expect(dialogTexts).toContain("已选 3/3");
  expect(dialogTexts).toContain("已勾选 3 个文件");
  // 弹窗内也可多选：取消 app.txt → 已选 2/3。
  await app.press("id:commit-file-app.txt");
  await app.waitUntil(() => app.texts().join("\n").includes("已选 2/3"), { timeout: 8000 });
  // 空说明直接提交 → 行内错误，不调用后端。
  await app.press("id:commit-confirm");
  await app.waitUntil(() => app.shows("id:commit-error"), { timeout: 8000 });
  expect(app.texts().join("\n")).toContain("请填写提交说明");
  await app.press("id:commit-cancel");
  await app.waitUntil(() => !app.shows("id:commit-dialog"), { timeout: 8000 });
});

test("变更模式：diff 预览宽度可拖动调整、限幅并写入布局偏好", async () => {
  const app = await boot();
  await bindAndScope(app, GIT_FIXTURE, "git-demo");
  await app.press("变更");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });
  expect(app.layout("id:vcs-diff-pane")!.width).toBe(520);

  // 向左拖 80：列表让出空间，diff 变宽，并写入 Storage。
  await app.drag("label:调整 diff 宽度", { x: -80 });
  await app.wait(500);
  const wider = app.layout("id:vcs-diff-pane")?.width ?? 0;
  if (wider <= 580) throw new Error(`向左拖 80 后 diff 宽度为 ${wider}`);
  const raw = app.storage()["valise.ui.v1"] ?? "";
  if (!raw.includes('"vcsDiffWidth":')) {
    throw new Error(`拖动后偏好里没有 vcsDiffWidth：${raw}`);
  }
  const saved = JSON.parse(raw) as { vcsDiffWidth?: unknown };
  if (typeof saved.vcsDiffWidth !== "number" || saved.vcsDiffWidth <= 580) {
    throw new Error(`拖动后偏好宽度异常：${raw}`);
  }

  // 向左拖到底：不超过上限 1600（窗口与左侧列表最小宽度会先挡住）。
  await app.drag("label:调整 diff 宽度", { x: -800 });
  await app.wait(500);
  const maxWidth = app.layout("id:vcs-diff-pane")?.width ?? 0;
  if (maxWidth <= wider || maxWidth > 1600) {
    throw new Error(`向左拖到底宽度为 ${maxWidth}，期望在 (${wider}, 1600]`);
  }
  if (maxWidth <= 720) throw new Error(`拖动范围未放开：最大只有 ${maxWidth}`);

  // 向右拖到底：不低于下限 160。
  await app.drag("label:调整 diff 宽度", { x: 1200 });
  await app.wait(500);
  const minWidth = app.layout("id:vcs-diff-pane")?.width ?? 999;
  if (minWidth >= maxWidth || minWidth < 160) {
    throw new Error(`向右拖到底宽度为 ${minWidth}，期望在 [160, ${maxWidth})`);
  }
});

test("启动时从布局偏好恢复 diff 宽度", async () => {
  const app = await open("../App.tsx", {
    ...DESKTOP,
    storage: {
      "valise.ui.v1": JSON.stringify({
        sidebarOpen: true,
        sidebarWidth: 272,
        previewWidth: 520,
        vcsDiffWidth: 620,
      }),
    },
  });
  await bindAndScope(app, GIT_FIXTURE, "git-demo");
  await app.press("变更");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });
  expect(app.layout("id:vcs-diff-pane")!.width).toBe(620);
});

test("变更模式默认不加载全部：空态引导、选中文件夹才展示、范围可清空与显式全部", async () => {
  const app = await boot();
  await bindOnly(app, GIT_FIXTURE, "git-demo");

  // 默认在变更模式且未选文件夹：显示引导，不铺全部变更。
  expect(app.shows("id:vcs-guide")).toBe(true);
  expect(app.shows("id:vcs-show-all")).toBe(true);
  expect(app.texts().join("\n")).not.toContain("个文件有修改");

  // 点击引导里的仓库快捷入口：只加载该文件夹的变更。
  await app.press("id:vcs-guide-folder-git-demo");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });
  expect(app.shows("id:vcs-guide")).toBe(false);
  expect(app.shows("id:folder-clear-selection")).toBe(true);

  // 再次普通点击同一文件夹：不再反选，保持选中与列表。
  await app.press("id:folder-git-demo");
  await app.wait(500);
  expect(app.shows("id:folder-clear-selection")).toBe(true);
  expect(app.texts().join("\n")).toContain("3 个文件有修改");

  // 通过侧栏的「清空选择」清空范围：回到空态引导并清空列表。
  await app.press("id:folder-clear-selection");
  await app.waitUntil(() => app.shows("id:vcs-guide"), { timeout: 8000 });
  expect(app.texts().join("\n")).not.toContain("个文件有修改");

  // 空态引导里的「查看全部变更」显式触发全量加载（本地配置可能绑定了多个仓库，只断言进入列表态）。
  await app.press("id:vcs-show-all");
  await app.waitUntil(() => app.texts().join("\n").includes("个文件有修改"), { timeout: 30000 });
  expect(app.shows("id:vcs-guide")).toBe(false);
  expect(app.shows("id:folder-clear-selection")).toBe(true);
});

test("变更模式：Shift 连选多个文件夹刷新为多个文件夹的变更", async () => {
  const app = await boot();
  await bindOnly(app, GIT_FIXTURE, "git-demo");
  await bindOnly(app, SVN_FIXTURE, "svn-demo");

  await app.press("id:folder-git-demo");
  await app.waitUntil(() => app.texts().join("\n").includes("3 个文件有修改"), { timeout: 20000 });

  // Shift 连选到 svn-demo：范围变为多个文件夹并刷新（旧实现 Shift 分支漏调刷新）。
  await app.keyboard.down("shift");
  await app.press("id:folder-svn-demo");
  await app.keyboard.up("shift");
  await app.waitUntil(() => app.texts().join("\n").includes("readme.txt"), { timeout: 20000 });
  const texts = app.texts().join("\n");
  expect(app.shows("id:folder-clear-selection")).toBe(true);
  expect(app.shows("id:scope-label")).toBe(false);
  expect(texts).toContain("app.txt");
  expect(texts).toContain("readme.txt");
});

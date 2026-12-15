/** 测试公用步骤：起应用、通过「手动添加路径」绑定文件夹、搜出目标文件。 */

import { open } from "nsh/test";

/** 桌面尺寸视口 + Windows 平台（`rightClick` / 拖放需要它）。 */
export const DESKTOP = { width: 1280, height: 820, platform: "windows" as const };

/** 仓库里的 `ext` 目录：文件够少、有 Cargo.toml，适合当搜索目标。 */
export const EXT_DIR = "C:\\Users\\92512\\Documents\\dev\\FolderQuickTool\\ext";
/** 仓库里的 `src` 目录：没有 Cargo.toml，用来验证「只搜选中的文件夹」。 */
export const SRC_DIR = "C:\\Users\\92512\\Documents\\dev\\FolderQuickTool\\src";
export const README_FILE = "C:\\Users\\92512\\Documents\\dev\\FolderQuickTool\\README.md";

export type TestApp = Awaited<ReturnType<typeof open>>;

/** 起应用并等配置读完（分组卡片渲染出来）。路径按本模块所在目录解析。 */
export async function boot(): Promise<TestApp> {
  const app = await open("../App.tsx", DESKTOP);
  // 分组列表头部（「分组 · N 个固定文件夹」）只在配置读完后才渲染；不能拿头部计数当信号（配置到达前是 0）。
  await app.waitUntil(
    () => app.texts().includes("分组") && app.texts().some((t) => t.includes("个固定文件夹")),
    { timeout: 15000 },
  );
  return app;
}

/**
 * 右键打开分组卡片菜单。
 * 无头宿主上「刚关掉一个 Dialog 就右键」偶尔会落在上一帧的浮层上，
 * 所以这里重试几次而不是一次性断言。
 */
async function openGroupMenu(app: TestApp, groupId: string) {
  for (let i = 0; i < 5; i += 1) {
    await app.rightClick(`id:group-${groupId}`);
    const opened = await app
      .waitUntil(() => app.texts().includes("手动添加路径…"), { timeout: 1200 })
      .then(() => true)
      .catch(() => false);
    if (opened) return;
  }
  throw new Error("右键菜单没有打开");
}

/** 打开分组卡片的右键菜单，选「手动添加路径…」并提交 `path`。 */
export async function addPathViaMenu(app: TestApp, groupId: string, path: string) {
  await openGroupMenu(app, groupId);
  await app.press("手动添加路径…");
  await app.waitUntil(() => app.texts().includes("手动添加文件夹"), { timeout: 8000 });
  await app.type("id:prompt-input", path);
  await app.press("id:prompt-confirm");
}

/**
 * 如果提交路径后弹出了「发现项目 / 仓库」层级选择框，就按默认全选确认。
 *
 * 加入的目录里只要识别出项目 / 仓库就会先弹这个框（层级是自动收敛的，
 * 这里只是让用户决定绑哪几项）；没弹则什么都不做。
 */
export async function confirmRepoPickIfAny(app: TestApp): Promise<boolean> {
  const appeared = await app
    .waitUntil(() => app.texts().some((t) => t.includes("发现项目 / 仓库")), { timeout: 2500 })
    .then(() => true)
    .catch(() => false);
  if (!appeared) return false;
  await app.press("id:repo-pick-confirm");
  await app.waitUntil(() => !app.texts().some((t) => t.includes("发现项目 / 仓库")), {
    timeout: 12000,
  });
  return true;
}

/**
 * 保证仓库里的 `ext` 目录已被绑定（重复绑定会被去重，重复调用安全）。
 *
 * `ext` 下面只有一个 Cargo crate，所以绑定的是识别出来的 `folderquicktool-native`
 * 这个项目节点，而不是 `ext` 本身 —— 这正是「自动收敛层级」的预期结果。
 */
export async function ensureExtBound(app: TestApp) {
  await addPathViaMenu(app, "default", EXT_DIR);
  await confirmRepoPickIfAny(app);
  // 等弹窗关掉、文件夹行渲染出来，否则紧接着的右键会落在遮罩上。
  await app.waitUntil(() => !app.texts().includes("手动添加文件夹"), { timeout: 12000 });
  await app.waitUntil(() => app.texts().some((t) => t.includes("folderquicktool-native")), {
    timeout: 12000,
  });
}

/** 搜出 Cargo.toml。 */
export async function findCargo(app: TestApp) {
  // 默认停在「变更工作区」，搜文件名前先切到文件名模式。
  await app.press("文件名");
  await app.type("id:search-input", "Cargo");
  await app.press("id:search-button");
  await app.waitUntil(() => app.texts().join("\n").includes("Cargo.toml"), { timeout: 20000 });
}

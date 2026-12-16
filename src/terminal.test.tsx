// 底部真实终端：与文件夹绑定、ConPTY 交互输入、多标签复用与尺寸持久化。
import { expect, open, test } from "nsh/test";

import { DESKTOP, boot } from "./test-helpers";

const FOLDER = "C:\\Users\\92512\\Documents\\dev\\Valise\\ext\\valise-native";

test("从文件夹入口打开绑定该文件夹的真实终端，支持输入、退格与历史", async () => {
  const app = await boot();
  await app.press("文件名");
  expect(app.shows("id:terminal-panel")).toBe(false);
  // 不再有标题栏顶部开关。
  expect(app.shows("id:powershell-toggle")).toBe(false);

  // 悬浮文件夹行出现终端快捷按钮，点击后底部打开绑定该文件夹的标签。
  await app.hover("id:folder-valise-native");
  await app.waitUntil(() => app.shows("id:folder-terminal-valise-native"), { timeout: 5000 });
  await app.press("id:folder-terminal-valise-native");
  await app.waitUntil(() => app.shows("id:terminal-panel"), { timeout: 8000 });
  await app.waitUntil(() => app.texts().includes("valise-native"), { timeout: 5000 });
  // 真实 PowerShell 提示符出现（工作目录即绑定文件夹）。
  await app.waitUntil(
    () => app.texts().some((t) => t.startsWith("PS ") && t.includes("valise-native>")),
    { timeout: 15000 },
  );
  await app.waitUntil(() => !app.shows("id:ps-status"), { timeout: 15000 });

  // 真实逐键输入 + 退格修正 + 回车执行。
  await app.type("id:ps-capture", "echo abx");
  await app.keyboard.press("backspace");
  await app.type("id:ps-capture", "c");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("abc"), { timeout: 12000 });

  // 上方向键调用历史命令再次执行。
  await app.keyboard.press("up");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().filter((t) => t === "abc").length >= 2, { timeout: 12000 });

  // pwd 输出绑定文件夹路径。
  await app.type("id:ps-capture", "pwd");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes(FOLDER), { timeout: 12000 });

  // 回车清空捕获层后仍可用退格修正输入。
  await app.type("id:ps-capture", "echo xq");
  await app.keyboard.press("backspace");
  await app.type("id:ps-capture", "y");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("xy"), { timeout: 12000 });
});

test("中文输入后光标内联在文本末尾，前面不留空白", async () => {
  const app = await boot();
  await app.press("文件名");
  await app.hover("id:folder-valise-native");
  await app.press("id:folder-terminal-valise-native");
  await app.waitUntil(() => app.shows("id:terminal-panel"), { timeout: 8000 });
  await app.waitUntil(() => !app.shows("id:ps-status"), { timeout: 15000 });

  await app.type("id:ps-capture", "中文测试");
  await app.waitUntil(() => app.texts().some((t) => t.includes("中文测试")), { timeout: 12000 });
  await app.waitUntil(() => app.shows("id:ps-cursor"), { timeout: 5000 });

  const cursor = app.layout("id:ps-cursor")!;
  const prev = app.layout("id:ps-cursor-prev")!;
  // 光标左边缘应紧贴前一段文本右边缘，不能因中文宽度换算多出空白。
  expect(cursor.x).toBeGreaterThan(0);
  expect(Math.abs(cursor.x - (prev.x + prev.width))).toBeLessThan(1.5);
});

test("多标签与文件夹一一对应：切换独立、重复打开复用、关闭与收起", async () => {
  const app = await boot();
  await app.press("文件名");

  // 右键菜单「在底部终端打开」打开第一个标签。
  await app.rightClick("id:folder-valise-native");
  await app.waitUntil(() => app.texts().includes("在底部终端打开"), { timeout: 8000 });
  await app.press("在底部终端打开");
  await app.waitUntil(() => app.shows("id:terminal-tab-ps-1"), { timeout: 8000 });
  await app.waitUntil(() => !app.shows("id:ps-status"), { timeout: 15000 });
  await app.type("id:ps-capture", "echo one");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("one"), { timeout: 12000 });

  // 第二个文件夹打开第二个标签，输出互不串台。
  await app.hover("id:folder-git-demo");
  await app.waitUntil(() => app.shows("id:folder-terminal-git-demo"), { timeout: 5000 });
  await app.press("id:folder-terminal-git-demo");
  await app.waitUntil(() => app.shows("id:terminal-tab-ps-2"), { timeout: 8000 });
  await app.waitUntil(() => !app.shows("id:ps-status"), { timeout: 15000 });
  await app.waitUntil(
    () => app.texts().some((t) => t.startsWith("PS ") && t.includes("git-demo>")),
    { timeout: 12000 },
  );
  expect(app.texts()).not.toContain("one");
  await app.type("id:ps-capture", "echo two");
  await app.keyboard.press("enter");
  await app.waitUntil(() => app.texts().includes("two"), { timeout: 12000 });

  // 切回第一个标签：仍只有它自己的输出。
  await app.press("id:terminal-tab-ps-1");
  await app.waitUntil(() => app.texts().includes("one"), { timeout: 8000 });
  expect(app.texts()).not.toContain("two");

  // 再次从同一文件夹打开：复用已有标签，不新建第三个。
  await app.rightClick("id:folder-valise-native");
  await app.waitUntil(() => app.texts().includes("在底部终端打开"), { timeout: 8000 });
  await app.press("在底部终端打开");
  await app.waitUntil(() => app.shows("id:terminal-tab-ps-1"), { timeout: 5000 });
  expect(app.shows("id:terminal-tab-ps-3")).toBe(false);
  expect(app.texts()).toContain("one");

  // 关掉一个标签面板保留；关掉最后一个自动收起。
  await app.press("label:关闭 git-demo");
  await app.waitUntil(() => !app.shows("id:terminal-tab-ps-2"), { timeout: 8000 });
  expect(app.shows("id:terminal-panel")).toBe(true);
  await app.press("label:关闭 valise-native");
  await app.waitUntil(() => !app.shows("id:terminal-panel"), { timeout: 8000 });
});

test("终端高度写入 Storage 并在启动后恢复，收起后可从文件夹重新展开", async () => {
  const app = await open("../App.tsx", {
    ...DESKTOP,
    storage: {
      "valise.pspanel.v1": JSON.stringify({ height: 340 }),
    },
  });
  await app.waitFor("id:groups-toggle-all", { timeout: 15000 });
  await app.press("文件名");

  // 终端不随启动自动展开（必须从文件夹进入）。
  expect(app.shows("id:terminal-panel")).toBe(false);
  await app.hover("id:folder-valise-native");
  await app.waitUntil(() => app.shows("id:folder-terminal-valise-native"), { timeout: 5000 });
  await app.press("id:folder-terminal-valise-native");
  await app.waitUntil(() => app.shows("id:terminal-panel"), { timeout: 8000 });
  const panel = app.layout("id:terminal-panel")!;
  expect(panel.height).toBeGreaterThan(300);
  expect(panel.height).toBeLessThan(400);

  // 收起面板后标签保留；再次从同一文件夹进入会重新展开且复用标签。
  await app.press("id:ps-collapse");
  await app.waitUntil(() => !app.shows("id:terminal-panel"), { timeout: 8000 });
  await app.hover("id:folder-valise-native");
  await app.waitUntil(() => app.shows("id:folder-terminal-valise-native"), { timeout: 5000 });
  await app.press("id:folder-terminal-valise-native");
  await app.waitUntil(() => app.shows("id:terminal-panel"), { timeout: 8000 });
  expect(app.shows("id:terminal-tab-ps-1")).toBe(true);
  expect(app.shows("id:terminal-tab-ps-2")).toBe(false);

  // 拖动分隔条调整高度后写回 Storage 的 height。
  const before = app.layout("id:terminal-panel")!.height;
  await app.drag("label:调整 PowerShell 面板高度", { y: -70 });
  await app.waitUntil(() => (app.layout("id:terminal-panel")?.height ?? 0) > before + 40, {
    timeout: 8000,
  });
  await app.waitUntil(() => {
    const raw = app.storage()["valise.pspanel.v1"];
    if (!raw) return false;
    return (JSON.parse(raw) as { height?: number }).height! > 380;
  }, { timeout: 8000 });
});

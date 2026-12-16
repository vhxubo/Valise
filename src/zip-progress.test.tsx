// 压缩进度弹窗：直接驱动 zipProgress 信号，验证扫描 / 压缩阶段的文案与进度条。
import { expect, open, test } from "nsh/test";

import { DESKTOP } from "./test-helpers";

async function openEntry() {
  const app = await open("./zip-progress.test-entry.tsx", DESKTOP);
  await app.waitFor("id:set-zip", { timeout: 8000 });
  return app;
}

test("压缩进度弹窗展示进度条、计数与当前文件，清空后收起", async () => {
  const app = await openEntry();
  await app.press("id:set-zip");
  await app.waitUntil(() => app.shows("id:zip-progress"), { timeout: 8000 });

  expect(app.texts()).toContain("压缩到 zip");
  expect(app.texts()).toContain("正在压缩 2 / 4 个文件");
  expect(app.texts()).toContain("sub/b.txt");
  expect(app.shows("id:zip-progress-track")).toBe(true);

  await app.press("id:clear");
  await app.waitUntil(() => !app.shows("id:zip-progress"), { timeout: 8000 });
});

test("扫描阶段显示不确定态文案", async () => {
  const app = await openEntry();
  await app.press("id:set-scan");
  await app.waitUntil(() => app.shows("id:zip-progress"), { timeout: 8000 });
  expect(app.texts()).toContain("正在扫描文件…");
});

test("轮询重复进度后数值仍能就地更新，不重建弹窗", async () => {
  const app = await openEntry();
  await app.press("id:set-zip");
  await app.waitUntil(() => app.shows("id:zip-progress"), { timeout: 8000 });

  await app.press("id:poll-zip");
  await app.waitUntil(() => app.texts().includes("正在压缩 3 / 4 个文件"), { timeout: 8000 });
  expect(app.texts()).toContain("sub/c.txt");
  expect(app.shows("id:zip-progress")).toBe(true);
});

// 右键「远程地址」子菜单：从本地路径解析出仓库 / 文件的远程浏览地址，
// 支持复制仓库地址、复制文件 / 文件夹地址、在浏览器中打开。
// 不实际点「在浏览器中打开」：那会唤起本机真实浏览器。
import { expect, test } from "nsh/test";

import { boot, ensureExtBound, findCargo } from "./test-helpers";

test("搜索结果行可复制仓库地址与文件远程地址", async () => {
  const app = await boot();
  await ensureExtBound(app);
  await findCargo(app);

  await app.rightClick("id:result-Cargo.toml");
  await app.waitUntil(() => app.texts().includes("远程地址"), { timeout: 8000 });
  await app.press("id:remote-menu-trigger");
  // 当前仓库 origin 为 github.com/vhxubo/Valise，解析出可用项。
  await app.waitUntil(() => app.texts().includes("复制仓库地址"), { timeout: 8000 });
  const texts = app.texts().join("\n");
  expect(texts).toContain("复制仓库地址");
  expect(texts).toContain("复制文件地址");
  expect(texts).toContain("在浏览器中打开");

  // 复制仓库地址：得到仓库主页 https 链接（去掉 .git）。
  await app.press("id:remote-copy-repo");
  await app.waitUntil(() => (app.clipboard() || "").includes("github.com/vhxubo/Valise"), {
    timeout: 4000,
  });
  const repo = app.clipboard() || "";
  expect(repo.startsWith("https://")).toBe(true);
  expect(repo.endsWith(".git")).toBe(false);

  // 复制文件地址：同样指向 github.com，且是 blob 链接、带 Cargo.toml。
  await app.rightClick("id:result-Cargo.toml");
  await app.waitUntil(() => app.texts().includes("远程地址"), { timeout: 8000 });
  await app.press("id:remote-menu-trigger");
  await app.waitUntil(() => app.texts().includes("复制文件地址"), { timeout: 8000 });
  await app.press("id:remote-copy-file");
  await app.waitUntil(() => (app.clipboard() || "").includes("github.com/vhxubo/Valise"), {
    timeout: 4000,
  });
  const file = app.clipboard() || "";
  expect(file).toContain("/blob/");
  expect(file).toContain("Cargo.toml");
});

test("侧栏文件夹右键可复制文件夹远程地址（tree 链接）", async () => {
  const app = await boot();
  await ensureExtBound(app);

  await app.rightClick("id:folder-valise-native");
  await app.waitUntil(() => app.texts().includes("远程地址"), { timeout: 8000 });
  await app.press("id:remote-menu-trigger");
  await app.waitUntil(() => app.texts().includes("复制文件夹地址"), { timeout: 8000 });
  await app.press("id:remote-copy-file");
  await app.waitUntil(() => (app.clipboard() || "").includes("github.com/vhxubo/Valise"), {
    timeout: 4000,
  });
  const dir = app.clipboard() || "";
  expect(dir).toContain("/tree/");
});

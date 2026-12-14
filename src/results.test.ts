// 分组聚合的纯函数测试：`nsh test` 会跑它。
import { expect, test } from "nsh/test";

import { buildSections, fromTextHits, type Row } from "./results";

const hits = [
  {
    path: "C:\\work\\api\\src\\main.rs",
    name: "main.rs",
    relativeDir: "src",
    groupId: "g1",
    groupName: "工作项目",
    rootPath: "C:\\work\\api",
    rootName: "api",
    ext: "rs",
    line: 12,
    column: 5,
    text: "fn main() {",
  },
  {
    path: "C:\\work\\api\\src\\main.rs",
    name: "main.rs",
    relativeDir: "src",
    groupId: "g1",
    groupName: "工作项目",
    rootPath: "C:\\work\\api",
    rootName: "api",
    ext: "rs",
    line: 30,
    column: 1,
    text: "let x = 1;",
  },
  {
    path: "C:\\scripts\\deploy.ps1",
    name: "deploy.ps1",
    relativeDir: "",
    groupId: "g2",
    groupName: "脚本工具",
    rootPath: "C:\\scripts",
    rootName: "scripts",
    ext: "ps1",
    line: 3,
    column: 2,
    text: "Write-Host 'go'",
  },
];

function rows(): Row[] {
  return fromTextHits(hits);
}

test("按固定文件夹聚合", () => {
  const sections = buildSections("root", rows());
  expect(sections.length).toBe(2);
  const api = sections.find((s) => s.title === "api");
  expect(!!api).toBe(true);
  expect(api!.count).toBe(2);
  expect(api!.subtitle).toBe("工作项目");
});

test("按后缀聚合", () => {
  const sections = buildSections("ext", rows());
  expect(sections.length).toBe(2);
  expect(sections[0].title).toBe(".rs");
  expect(sections[0].count).toBe(2);
});

test("按单个文件聚合多条匹配行", () => {
  const sections = buildSections("file", rows());
  expect(sections.length).toBe(2);
  const main = sections.find((s) => s.title === "main.rs");
  expect(!!main).toBe(true);
  expect(main!.rows.length).toBe(2);
  expect(main!.rows[0].line).toBe(12);
  expect(main!.rows[1].line).toBe(30);
});

// 树状前缀：`├─` / `└─` / `│` 的拼装（左栏与层级选择框共用）。
import { expect, test } from "nsh/test";

import {
  extOf,
  fileNameOf,
  parentPath,
  pathTail,
  pathTailParts,
  relativePathUnder,
  treePrefixes,
  validateFileName,
  zipTimeStamp,
} from "./ui";

test("顶层不画连接线", () => {
  const items = [
    { d: 0, n: "a" },
    { d: 0, n: "b" },
  ];
  expect(treePrefixes(items, (i) => i.d)).toEqual(["", ""]);
});

test("子级按同级顺序用 ├─ / └─", () => {
  // a
  // ├─ a1
  // └─ a2
  // b
  const items = [
    { d: 0, n: "a" },
    { d: 1, n: "a1" },
    { d: 1, n: "a2" },
    { d: 0, n: "b" },
  ];
  expect(treePrefixes(items, (i) => i.d)).toEqual(["", "├─ ", "└─ ", ""]);
});

test("父级不是最后一个时子级延续竖线", () => {
  // a
  // ├─ a1
  // │  ├─ x
  // │  └─ y
  // └─ a2
  const items = [
    { d: 0, n: "a" },
    { d: 1, n: "a1" },
    { d: 2, n: "x" },
    { d: 2, n: "y" },
    { d: 1, n: "a2" },
  ];
  expect(treePrefixes(items, (i) => i.d)).toEqual(["", "├─ ", "│  ├─ ", "│  └─ ", "└─ "]);
});

test("最后一个父级的子级不再画竖线", () => {
  // a
  // └─ a1
  //    └─ x
  const items = [
    { d: 0, n: "a" },
    { d: 1, n: "a1" },
    { d: 2, n: "x" },
  ];
  expect(treePrefixes(items, (i) => i.d)).toEqual(["", "└─ ", "   └─ "]);
});

test("空列表返回空数组", () => {
  expect(treePrefixes([], () => 0)).toEqual([]);
});

test("pathTail 只留末两级目录，盘符不算一级", () => {
  expect(pathTail("C:\\Users\\me\\dev\\repo\\src", 2)).toBe("…\\repo\\src");
  expect(pathTail("D:\\only\\two", 2)).toBe("D:\\only\\two");
  expect(pathTail("C:/a/b/c")).toBe("…\\b\\c");
});

test("pathTailParts 结果行路径优先保留末两级，前面用 … 省略", () => {
  expect(pathTailParts(["工作项目", "api", "src\\components"])).toBe("… / api / src\\components");
  expect(pathTailParts(["工作项目", "api", ""])).toBe("工作项目 / api");
  expect(pathTailParts(["脚本工具", "scripts"])).toBe("脚本工具 / scripts");
  expect(pathTailParts(["组", "根", "a", "b"], 3)).toBe("… / 根 / a / b");
  expect(pathTailParts(["组", "根", "a"], 2, " | ")).toBe("… | 根 | a");
});

test("文件名 / 后缀 / 上级目录辅助函数", () => {
  expect(fileNameOf("C:\\a\\b\\note.txt")).toBe("note.txt");
  expect(fileNameOf("C:/a/b/")).toBe("b");
  expect(extOf("C:\\a\\B.TS")).toBe("ts");
  expect(extOf("C:\\a\\.gitignore")).toBe("");
  expect(extOf("C:\\a\\noext")).toBe("");
  expect(parentPath("C:\\a\\b\\c.txt")).toBe("C:\\a\\b");
  expect(parentPath("C:\\a")).toBe("C:\\");
  expect(parentPath("C:\\")).toBeNull();
});

test("relativePathUnder 截出根目录内的相对路径，越界原样返回", () => {
  expect(relativePathUnder("C:\\work\\root\\src\\a.ts", "C:\\work\\root")).toBe("src\\a.ts");
  expect(relativePathUnder("c:/WORK/root/a.ts", "C:\\work\\root\\")).toBe("a.ts");
  expect(relativePathUnder("D:\\other\\a.ts", "C:\\work\\root")).toBe("D:\\other\\a.ts");
  expect(relativePathUnder("C:\\work\\root", "")).toBe("");
});

test("重命名输入校验：空、非法字符、点目录", () => {
  expect(validateFileName("")).toBeTruthy();
  expect(validateFileName("   ")).toBeTruthy();
  expect(validateFileName(".")).toBeTruthy();
  expect(validateFileName("..")).toBeTruthy();
  for (const bad of ["a/b", "a\\b", "a:b", "a*b", "a?b", 'a"b', "a<b", "a>b", "a|b"]) {
    expect(validateFileName(bad)).toBeTruthy();
  }
  expect(validateFileName("report.txt")).toBeNull();
  expect(validateFileName(" 中文 名称.md ")).toBeNull();
});

test("压缩包时间戳精确到分钟，且无非法文件名字符", () => {
  expect(zipTimeStamp(new Date(2026, 11, 16, 9, 5))).toBe("2026-12-16_0905");
  expect(zipTimeStamp(new Date(2026, 0, 2, 14, 38))).toBe("2026-01-02_1438");
  const stamp = zipTimeStamp(new Date(2026, 11, 16, 9, 5));
  expect(validateFileName(`truck_${stamp}.zip`)).toBeNull();
});

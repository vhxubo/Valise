// 树状前缀：`├─` / `└─` / `│` 的拼装（左栏与层级选择框共用）。
import { expect, test } from "nsh/test";

import { pathTail, treePrefixes } from "./ui";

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

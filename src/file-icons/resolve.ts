/** 文件名 → 图标键的解析：与 VSCode 图标主题的匹配顺序一致，精确文件名优先，其次按「从长到短」的后缀组合匹配扩展名。 */

import { FILE_EXTS, FILE_NAMES, LIGHT_EXTS, LIGHT_NAMES } from "./iconMap";

export type IconScheme = "light" | "dark";

/** 解析文件名对应的图标键；匹配不到时回落到通用 `file` 图标。 */
export function fileIconKey(fileName: string, scheme: IconScheme = "dark"): string {
  const lower = fileName.toLowerCase();
  const light = scheme === "light";
  const byName = (light ? LIGHT_NAMES[lower] : undefined) ?? FILE_NAMES[lower];
  if (byName) return byName;
  const parts = lower.split(".");
  // 从最长的后缀组合开始试：app.spec.ts → "spec.ts" → "ts"
  for (let i = 1; i < parts.length; i++) {
    const ext = parts.slice(i).join(".");
    const byExt = (light ? LIGHT_EXTS[ext] : undefined) ?? FILE_EXTS[ext];
    if (byExt) return byExt;
  }
  return "file";
}

/** 文件夹图标键：根目录用 folder-root，其余目录区分展开 / 收起态。 */
export function folderIconKey(kind: "root" | "dir", expanded: boolean): string {
  if (kind === "root") return expanded ? "folder-root-open" : "folder-root";
  return expanded ? "folder-open" : "folder";
}

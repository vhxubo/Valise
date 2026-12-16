/** 文件类型图标：按文件名解析 Material Icon Theme 图标，浅色主题自动切到 `_light` 变体。 */

import { Image, colorScheme } from "nsh";

import { ICON_ASSETS } from "../file-icons/iconAssets";
import groupIcon from "../file-icons/icons/group.svg";
import { zoom } from "../store";
import { fileIconKey, folderIconKey } from "../file-icons/resolve";

function assetFor(key: string) {
  return ICON_ASSETS[key] ?? ICON_ASSETS.file;
}

/** 文件图标；`name` 用 accessor，行数据变化（选中、切换结果）时跟着刷新。 */
export function FileIcon(props: { name: () => string; size?: number }) {
  const src = () => assetFor(fileIconKey(props.name(), colorScheme()));
  const base = props.size ?? 22;
  return (
    <Image
      src={src()}
      style={{ width: base * zoom(), height: base * zoom(), objectFit: "contain" }}
    />
  );
}

/** 分组图标：侧栏分组行的行首，用叠放的两个文件夹表示一组固定文件夹。 */
export function GroupIcon(props: { size?: number; testID?: string }) {
  const base = props.size ?? 15;
  return (
    <Image
      testID={props.testID}
      src={groupIcon}
      style={{ width: base * zoom(), height: base * zoom(), objectFit: "contain" }}
    />
  );
}

/** 文件夹图标：树状视图的根 / 目录行，展开与收起用不同图标。 */
export function FolderIcon(props: {
  kind: "root" | "dir";
  expanded: () => boolean;
  size?: number;
  testID?: string;
}) {
  const src = () => assetFor(folderIconKey(props.kind, props.expanded()));
  const base = props.size ?? 15;
  return (
    <Image
      testID={props.testID}
      src={src()}
      style={{ width: base * zoom(), height: base * zoom(), objectFit: "contain" }}
    />
  );
}

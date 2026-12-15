# 文件类型图标大全（Material Icon Theme）

`index.html` 是一个**离线单文件**图标画廊：不依赖网络、不依赖任何资源目录，双击即可在浏览器打开。
它把 [Material Icon Theme](https://github.com/PKief/vscode-material-icon-theme)（MIT）的全部图标和文件名映射内嵌进了页面。

## 内容规模（v5.41.0）

| 项目 | 数量 |
| --- | --- |
| 图标总数 | 1261 |
| 文件类型图标 | 599 |
| 文件夹图标 | 578（含展开态，独立文件夹图标 289 个） |
| 备用 / 浅色变体 | 84 |
| 扩展名映射 | 1393 |
| 特殊文件名映射 | 2158（如 `Dockerfile`、`package.json`、`.eslintrc`） |
| 文件夹名映射 | 4694 |
| 语言 ID 映射 | 200 |

## 页面功能

- **三个视图**：`文件类型`（按 16 个分类分组：文档、表格与演示、图片与设计、音频、视频、编程语言、前端与模板、脚本与终端、数据与配置、数据库、压缩与镜像、字体、可执行与系统、3D 与图形、工具与框架、其他）、`文件夹`（悬停卡片预览展开态）、`全部图标`（按 文件 / 文件夹 / 变体 筛选）。
- **搜索**：输入扩展名（`xlsx`、`psd`）、特殊文件名（`Dockerfile`、`package.json`）、图标名（`rust`）或中文（`压缩`、`图片`、`测试`）实时过滤并按命中强度排序；支持 `/` 聚焦、`Esc` 清空。
- **详情弹窗**：点击任意卡片查看大图、分类、全部扩展名 / 特殊文件名 / 语言 ID / 文件夹名；标签可点击复制，支持复制图标名、复制 SVG 源码、下载 SVG。
- **主题**：浅色 / 深色一键切换并记忆在 localStorage，默认跟随系统。

## 数据来源与许可

- 图标与映射来自 npm 包 `material-icon-theme@5.41.0`（`dist/material-icons.json` + `icons/*.svg`）。
- 许可证：MIT，见 `LICENSE-Material-Icon-Theme.txt`（Copyright (c) 2025 Material Extensions）。

## 接入 FolderQuickTool 的提示

`material-icon-theme` 包内已给出完整映射，可直接复用到搜索结果列表：

- `dist/material-icons.json`：`fileNames`（精确文件名，优先级高）→ `fileExtensions`（扩展名，可含复合后缀如 `spec.ts`、`d.ts`）→ `file`（兜底图标）；值为 `iconDefinitions` 的键，对应 `icons/<key>.svg`。
- 图标为 16×16 / 24×24 / 32×32 等多种 `viewBox` 的彩色 SVG，浅色主题变体以 `_light` 结尾（`light.fileExtensions` 中列出）。

## 候选图标库对比

| 库 | 规模 | 许可 | 说明 |
| --- | --- | --- | --- |
| **Material Icon Theme**（已选用） | 1261 图标 / 1393 扩展名 / 2158 文件名 | MIT | 覆盖面最广、文件名级映射最细，SVG 直接可用 |
| vscode-icons | 1804 图标（Iconify 集） | MIT | 数量更多，但多为 32×32 单色/扁平风格，映射需另取 `vscode-icons-js` |
| Catppuccin Icons | 659 图标（Iconify 集） | MIT | 风格统一柔和，但以常见类型为主 |
| Devicon | 657 个条目 / 1314 个版本 | MIT | 仅编程语言 / 工具 logo，不含普通文件类型 |

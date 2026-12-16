# 变更单：操作入口与弹窗增强（右键菜单 / 预览与 diff 头部 / 底部状态条 / 对话框）

- 日期：2026-12-16
- 状态：草案，待评审
- 范围：`src/components/*`、`src/store.ts`、`ext/valise-native/src/*`
- 约束：**不改现有鼠标操作流程与布局层级**；不新增侧栏、面板、标签页、命令面板；键盘仅作叠加
- 基线：`4d8d520 feat: add persisted page zoom controls`

---

## 0. 改动总览

| 编号 | 区域 | 目标 | 主要文件 | 新增弹窗形态 | 后端改动 | 风险 |
|---|---|---|---|---|---|---|
| A | 右键菜单 | 文件操作 + VCS 写操作入口 | `Results.tsx` `VcsPane.tsx` | 无（复用） | rename / trash / stage / unstage / discard / commit | 中：涉及写操作与确认 |
| B | 预览与 diff 头部 | 目录上下级导航、diff 上下文按钮、提交入口 | `FilePreview.tsx` `VcsPane.tsx` `preview.rs` | 无 | `FilePreview.entries` | 中：布局空间 |
| C | 底部状态条 | 搜索可取消、快捷键提示 | `Results.tsx` `VcsPane.tsx` `store.ts` `sysproc.rs` | 无 | 取消标志 / 子进程 kill | 低 |
| D | 对话框 | 确认框、提交消息、重命名输入 | `Dialogs.tsx` `store.ts` | **`askConfirm`（扩展 DialogState）** | 同 A | 低 |

**明确不做**：命令面板、独立文件管理器、多标签、暂存区面板、多行提交编辑器（阶段二再议）。

---

## A. 右键菜单

### A1 文件结果行（`Results.tsx` → `ResultRow` 的 `ContextMenu`）

位置：现有「复制路径」之后、「自定义菜单」之前。样式沿用 `POPUP` / `ITEM`（`text-[12px]`）。

| 菜单项 | 可见范围 | 点击行为 | 后端命令 | 成功后 |
|---|---|---|---|---|
| `重命名…` | 文件名、文本模式的所有行 | `askText(name, 所在目录, 当前文件名, submit, "重命名")` | `rename_path(path, new_name)` | 刷新当前结果；若预览正是该文件则同步更新路径/名称 |
| `删除到回收站…` | 同上 | `askConfirm("删除到回收站", 含文件名的确认文案, "删除", destroy)` | `delete_to_trash(path)` | 刷新当前结果；若预览该文件则关闭预览 |

- 不新增「新建 / 复制 / 移动」到结果行菜单，避免过长。
- 删除类菜单项文字用 `text-destructive`；`删除到回收站` 走系统回收站，不做永久删除。

### A2 变更行（`VcsPane.tsx` → `ChangeRow`）

位置：仅在 `worktree` 标签页，放在「打开」之前作为首要操作；`history` 标签页保持只读，末尾仅加 `复制提交 ID`。

可见性由新增纯函数 `vcsRowMenu(change, repoKind)` 决定，便于单测：

| 状态（git） | 新增菜单项 | 后端 |
|---|---|---|
| 有未暂存改动（`worktree_status` 非空） | `暂存` | `vcs_stage` |
| 有已暂存改动（`index_status` 非空） | `取消暂存` | `vcs_unstage` |
| 已跟踪且可丢弃 | `丢弃更改…`（确认框，destructive） | `vcs_discard` |
| 未跟踪 `?` | `删除文件…`（走回收站确认） | `delete_to_trash` |

| 状态（svn） | 新增菜单项 | 后端 |
|---|---|---|
| 未纳入版本控制 | `添加到版本库` | `vcs_stage`（svn add） |
| 已修改 / 已添加 | `还原更改…`（确认框） | `vcs_discard`（svn revert） |
| 已纳入版本控制 | `从版本库删除…`（确认框） | `vcs_discard`（svn delete） |

- **svn 无暂存区**：不显示 `暂存` / `取消暂存`。
- 一个文件可同时有暂存与未暂存改动（porcelain `MM`），两项都可出现，顺序：暂存 → 取消暂存 → 丢弃。
- 任一项成功后调用 `loadVcs()`，自动选中下一个可见变更；失败 `alert("操作失败", stderr)`。

### A3 前置模型改动

`VcsChange` 当前只有归一化单字符 `status`，无法区分已暂存 / 未暂存。需在 `model.rs` 增字段并在 `parse_git_status_z` 中保留 `XY` 两位：

- `index_status: String`（X，暂存区状态，svn 为空）
- `worktree_status: String`（Y，工作区状态，svn 为空）

`staged` 判定：`index_status` 非空且非 `?`/` `；`unstaged`：`worktree_status` 非空且非 ` `。

---

## B. 预览与 diff 头部

### B1 目录预览（`FilePreview.tsx` + `preview.rs`）

- 后端：`FilePreview` 新增 `entries: Vec<DirEntry>`；`DirEntry { name, path, is_dir, size, modified, ext }`。仅 `kind = "directory"` 时填充，条目上限 500，排序：目录优先 → 名称不区分大小写。
- 头部：
  - 目录模式最左加 `上级` 按钮（样式同现有「所在目录」）；文件模式不渲染。
  - 现有 `打开` 保留（资源管理器打开当前目录）。
  - 路径行即为当前目录完整路径（已有 `preview-path`）。
  - 类型胶囊文案：`文件夹 · N 项`。
- 主体：目录占位改为紧凑列表（24px 图标行，对齐 `ResultRow` 视觉）：
  - 单击文件 → 就地替换为文件预览（与「单击结果 → 右侧预览」一致）
  - 单击目录 → 进入该目录并刷新列表
  - 双击 → 系统打开
  - 头部保持现有「打开 / 所在目录 / 复制路径」对应当前目录/文件。
- 不新增文件操作按钮到目录预览头部，文件操作继续走右键菜单（A1）。

### B2 图片缩放与整页缩放解耦

- `ZoomSurface`（`4d8d520`）已包住整个主区域并监听 `Ctrl+滚轮`。
- 预览主体为图片时，`Ctrl+滚轮` 只缩放图片（图片容器内阻止冒泡/置消费标志）；其余区域仍走整页缩放。
- 图片模式头部显示缩放百分比胶囊（复用现有 Pill）。

### B3 Diff 头部（`VcsPane.tsx` → `DiffPanel` 文件头）

位置：现有「打开 / 所在目录 / 复制路径」之前，**最多两个**，由 A2 的 `vcsRowMenu` 同源决定：

| 按钮 | 可见条件 | 样式 | 点击 |
|---|---|---|---|
| `暂存` | git 且有未暂存改动 | 主色（同「打开」） | `vcs_stage` |
| `取消暂存` | git 且有已暂存改动 | 描边（同「所在目录」） | `vcs_unstage` |
| `丢弃` | 已跟踪且可丢弃 | 描边 + destructive hover | `askConfirm` → `vcs_discard` |

- 执行中：按钮文案变 `暂存中…` 等并禁用；成功后刷新列表与 diff；失败 toast。
- svn 与 history 标签页不加任何按钮，默认 520px 宽度下不得挤占 `+N -N` 统计。

### B4 提交入口（元信息栏）

- 位置：`VcsView` 元信息栏右侧（「筛选：xxx」胶囊之后、命令预览之前）。
- 新增 `提交…` 按钮（主色小按钮，10px），带已暂存数量徽标 `提交(3)`；数量为 0 时置灰并 tooltip「先暂存要提交的文件」。
- 仅 git 工作区显示；svn 不显示（svn 提交语义不同，后续单独设计）。
- 点击 → D3 提交消息弹窗。

---

## C. 底部状态条

### C1 搜索结果底部（`Results.tsx`）

- 空闲提示改为：`单击预览 · 双击打开 · Ctrl/Shift 多选 · ↑↓ 选择 · Enter 打开 · 右键更多`；完整说明放 `tooltip`。
- 加载中：
  - 左侧圆点 `bg-warning`，文案 `正在搜索…`。
  - 右侧提示位置替换为文字按钮 `取消`（`text-primary text-[10px]`），点击后恢复提示并 `toast("已取消")`。

### C2 变更模式底部（`VcsPane.tsx`）

- 加载中文案已有 `正在读取版本库…`，仅在右侧补 `取消` 文字按钮，行为同上。
- 空闲提示改为：`单击查看 diff · 双击打开 · ↑↓ 选择 · Enter 打开 · 右键更多`。

### C3 取消实现（分两步，先小后大）

1. **阶段一（本单范围）**：`store.ts` 增加 `searchSeq`；`runSearch` 入口与 `cancelSearch()` 都递增序号，`await` 返回后序号不匹配则丢弃结果；VCS 复用已有 `vcsRequestSeq`。子进程无法立即终止，但界面即时恢复且旧结果不回填。
2. **阶段二（可选）**：`sysproc.rs` 增加带取消标志/子进程句柄的 `run_cancellable`，在根目录循环间检查取消；Windows 下用 `Child::kill` 终止 `fd` / `rg`。

---

## D. 对话框

### D1 新增 `askConfirm`（扩展现有 `DialogState`）

现有 `dialog` 只有单个「知道了」按钮，扩展为可选确认形态，不新建弹窗组件：

```ts
interface DialogState {
  title: string;
  body: string;
  tone: "info" | "error" | "warning";   // 新增 warning
  confirmLabel?: string;                 // 给定时渲染双按钮
  onConfirm?: () => void;
}
```

- 有 `onConfirm` 时 `CARD` 底部渲染 `取消`（描边）+ `confirmLabel`（`bg-destructive` 当 `tone === "warning"`）。
- Esc / 点遮罩 / 取消 = 不做任何事；不自动聚焦确认键。
- 复用场景：丢弃更改、删除到回收站、svn 还原/删除、取消暂存批量操作（后续）。

### D2 重命名输入

直接复用 `askText`（已有 `prompt-input` / `prompt-confirm`）：

- 标题 `重命名`，label 为所在目录，初始值为当前文件名，确认键 `重命名`。
- 提交校验：非空、不含 `\ / : * ? " < > |`、不含路径分隔符；同名视为无变化直接关闭。
- 失败 `toast` 展示原因，弹窗已关闭不重开。

### D3 提交消息

阶段一复用 `askText` 单行输入：

- 标题 `提交更改`；label 展示仓库名 + 已暂存文件数（如 `Valise：已暂存 3 个文件`）。
- 输入为 commit subject；确认键 `提交`。
- 后端 `vcs_commit(repo_kind, repo_root, message)` → `git commit -m` / 不涉及 svn。
- 成功：`toast("已提交 <short id>")` + `loadVcs()`；失败：`alert("提交失败", stderr 首行 + 详情)`。
- 阶段二再评估多行 body（取决于 nsh 是否有可用多行输入控件）。

### D4 其他复用

| 场景 | 复用组件 | 说明 |
|---|---|---|
| 分支切换 | `askPick` / `PickerBox` | 选项 label=分支名，hint=`当前` 或最近提交时间；阶段二 |
| 操作失败 | `alert` | 现有单按钮消息框 |
| 轻量成功提示 | `toast` | 现有 notice，4200ms |

---

## E. 后端接口清单（新增）

统一 `#[module] impl Valise` 中 `pub async fn` + `off(...)` 包装；参数走 serde 校验，错误返回中文可读文案。

| 命令 | 入参 | 行为要点 |
|---|---|---|
| `rename_path` | `path, new_name` | 同目录改名；非法字符/已存在拒绝；返回新路径 |
| `delete_to_trash` | `path` | Windows `SHFileOperationW` / `IFileOperation` 进回收站 |
| `vcs_stage` | `repo_kind, repo_root, path` | git `add -- path`；svn `add -- path` |
| `vcs_unstage` | `repo_kind, repo_root, path` | git `restore --staged -- path`（兼容旧版可退回 `reset HEAD -- path`） |
| `vcs_discard` | `repo_kind, repo_root, path, old_path?` | git `restore --worktree -- path`（未跟踪不在此处理）；svn `revert -- path` / `delete` |
| `vcs_commit` | `repo_kind, repo_root, message` | git `commit -m`；前置检查暂存区非空 |
| `vcs_branches` / `vcs_checkout` | `repo_kind, repo_root[, branch]` | 阶段二；`rev-parse --abbrev-ref HEAD` / `checkout` |

通用要求：

- 所有路径参数用 `--` 或 `-c core.quotepath=false` 等避免选项注入；中文路径保持 UTF-8。
- 命令失败时返回 stderr 摘要，前端统一 `alert`；成功返回更新后的最小结果或空。
- 不对超过绑定根目录范围的路径做写操作（复用 `rel_under` 语义校验）。

---

## F. 测试与验收

### F1 自动化测试

| 类型 | 文件 | 覆盖点 |
|---|---|---|
| Rust 单测 | `vcs.rs` | `parse_git_status_z` 保留 XY；staged/unstaged 判定；丢弃/暂存参数拼装（用测试仓库） |
| Rust 单测 | `paths.rs` | 重命名非法字符、同名、存在性校验 |
| 前端纯函数 | `vcs.test.ts` | `vcsRowMenu` 各状态组合（git/svn、MM、未跟踪、已删除） |
| UI 测试 | `interact.test.tsx` / `changes.test.tsx` | 右键出现新菜单项；暂存后列表刷新；丢弃需确认 |
| UI 测试 | `preview.test.tsx` | 目录预览 `上级` / 列表单击预览 / 双击打开 |
| UI 测试 | `layout.test.tsx` | 底部状态条新文案；加载中出现 `取消`，点击后恢复 |

新增 testID 约定：`vcs-stage`、`vcs-unstage`、`vcs-discard`、`vcs-commit`、`dir-up`、`dialog-cancel`、`dialog-confirm`、`status-cancel`。

### F2 手工验收清单

- [ ] 文件名 / 文本模式右键重命名、删除到回收站，确认框文案含文件名，取消无副作用
- [ ] 删除文件后右侧预览自动关闭；重命名后结果行与预览标题同步
- [ ] git 工作区：未暂存显示「暂存」，点击后状态徽标变化；已暂存显示「取消暂存」
- [ ] `MM` 文件同时显示「暂存」「取消暂存」，操作其一不影响另一部分（以 `git status` 核对）
- [ ] 丢弃 / 还原必须二次确认，确认后 diff 区刷新且文件内容恢复
- [ ] svn 仓库不出现暂存类入口，添加/还原可用
- [ ] 已暂存 >0 时「提交(N)」可点，提交后历史页出现新提交，工作区列表清空已暂存项
- [ ] 目录预览可进入子目录、返回上级、单击文件预览、双击系统打开
- [ ] 图片预览 `Ctrl+滚轮` 只缩放图片，不触发整页缩放；页面其他区域整页缩放正常
- [ ] 搜索进行中点「取消」立即恢复可操作，旧结果不回填
- [ ] 默认 940px 最小窗口宽度下，diff 头部按钮不挤出「打开 / 所在目录 / 复制路径」

---

## G. 分阶段落地建议

| 批次 | 内容 | 说明 |
|---|---|---|
| 1 | D1 `askConfirm` + A1 重命名/删除 + B1 目录预览 | 风险最低，独立可用 |
| 2 | A3 模型 XY + A2 工作区菜单 + B3 diff 头部 + B4/D3 提交 | 写操作主体，依赖模型改动 |
| 3 | B2 图片缩放解耦 + C 取消与状态条 + 分支切换 | 体验完善 |

## H. 已知风险

- **写操作不可逆**：丢弃/删除必须走确认框，且先不做批量丢弃。
- **svn 语义差异**：无暂存区，提交直接作用于工作副本；菜单与按钮按仓库类型分支，禁止把 git 逻辑套到 svn。
- **重命名已跟踪文件**：纯文件系统改名在 git 中显示为「删除 + 未跟踪」，后续可改用 `git mv` / `svn rename` 优化（不在本单范围）。
- **头部空间**：默认预览宽度 520px，新增按钮只在上下文存在时渲染，标签控制 2–4 字。
- **取消粒度**：阶段一仅丢弃结果，子进程仍跑完后退出；阶段二再实现真 kill。

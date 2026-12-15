# FolderQuickTool

仅面向 **Windows** 的本地文件夹搜索与快捷启动桌面工具。UI 用 `nsh`（Native Shell）的组件体系写 TSX，
渲染成 Win32 原生控件；配置、`fd` / `rg` 调用、进程控制全部在 Rust 里实现，通过 Bridge 层暴露给 UI。

```
┌──────────────────────────────────────────────────────────────┐
│ UI 层（TSX，nsh 原生渲染）                                     │
│  App.tsx · src/components/* · src/store.ts · src/results.ts   │
│  nsh/base 的 Dialog / ContextMenu / MenuItem / Input / Button  │
└───────────────────────────┬──────────────────────────────────┘
                            │  Bridge：import { Fqt } from "folderquicktool-native"
                            │  全部是 async fn → Promise，跑在后台线程
┌───────────────────────────┴──────────────────────────────────┐
│ Rust 层（ext/folderquicktool-native）                          │
│  lib.rs    #[native_module] + #[module] Fqt —— 唯一对外门面      │
│  config.rs 配置读写 / 分组维护 / 根目录收集                      │
│  search.rs fd（文件名）· rg（文本）调用与结果解析                 │
│  repos.rs  加入文件夹时自动识别项目/仓库并收敛成层级树（无需设层级）
│  vcs.rs    git / svn 工作区状态、历史提交文件列表、单文件 diff     │
│  preview.rs 单文件预览：文本解码与截断、图片 data URL、二进制识别   │
│  shell.rs  打开 · PowerShell · 提权 · 资源管理器 · 剪贴板        │
│  menu.rs   自定义右键菜单占位符替换与执行                        │
│  paths.rs  路径规范化 / 去重 / 后缀 / glob 构造                  │
│  tools.rs  fd.exe / rg.exe 定位与版本探测                       │
│  sysproc.rs 子进程封装（无窗 / 开窗 / 原样命令行）               │
└──────────────────────────────────────────────────────────────┘
```

## 目录

```
FolderQuickTool/
├─ App.tsx                        应用外壳：Window（隐藏系统标题栏）+ 自绘标题栏 + 可拖宽左右分栏 + 弹层
├─ App.test.tsx                   首屏冒烟 + 模式/分组方式切换
├─ nsh.json                       应用元信息与 nshm 依赖
├─ src/
│  ├─ store.ts                    全部 UI 状态（signals）与动作（调 Bridge）
│  ├─ results.ts                  结果分组聚合（纯函数，可单测）
│  ├─ vcs.ts                      变更模式纯函数：筛选 / 分组 / diff 行分类与统计
│  ├─ ui.ts                       类名拼接 / 字节 / 耗时格式化 / 树状前缀
│  ├─ ui.test.ts                  树状前缀（├─ / └─ / │）单测
│  ├─ results.test.ts             分组逻辑测试
│  ├─ vcs.test.ts                 变更模式纯函数测试
│  ├─ test-helpers.ts             UI 测试公用步骤（起应用、绑定路径、搜索）
│  ├─ search.test.tsx             fd / rg 结果渲染
│  ├─ changes.test.tsx            变更模式：工作区状态、历史提交、diff 预览
│  ├─ repos.test.tsx              仓库层级发现：层级展示、父级/任一级勾选、绑定
│  ├─ interact.test.tsx           右键菜单、提权拦截、绑定校验
│  ├─ layout.test.tsx             标题栏、侧栏收起 / 展开、分隔条拖宽与布局偏好持久化
│  ├─ multiselect.test.tsx        结果多选（Ctrl / Shift）与「打开到 winc」入口
│  ├─ preview.test.tsx            单击结果后的右侧文件预览（文本 / 图片 / 二进制 / 空文件 / 命中行）
│  └─ components/
│     ├─ AppTitleBar.tsx          自绘标题栏（nsh/base TitleBar）：仅侧栏开关，无应用标识文案
│     ├─ Sidebar.tsx              生效范围、分组卡片、拖入 / 选择器绑定、绑定区、仓库层级展示
│     ├─ Results.tsx              搜索栏、元信息、分组折叠结果列表、右键菜单、右侧预览分栏
│     ├─ FilePreview.tsx          右侧文件预览：只读代码视图 / 图片 / 二进制等占位说明
│     ├─ VcsPane.tsx              变更模式：工作区 / 历史列表 + diff 预览与打开
│     ├─ Dialogs.tsx              消息框 / 单行输入 / 选项列表 / 仓库层级选择 / 轻提示
│     └─ Settings.tsx             工具路径、搜索参数、管理员白名单、自定义菜单
└─ ext/folderquicktool-native/
   ├─ Cargo.toml
   └─ src/{lib,model,config,paths,search,repos,vcs,shell,menu,picker,preview,tools,sysproc}.rs
```

## 职责边界

| 层 | 负责 | 不负责 |
|---|---|---|
| UI（TSX） | 布局、分组折叠、拖拽悬停反馈、右键菜单呈现、弹层文案 | 任何文件系统访问、子进程、配置落盘 |
| Bridge（`Fqt`） | 参数/返回值类型（`JsObject` 生成 TS 声明）、错误转成可读消息 | 业务规则以外的逻辑 |
| Rust 业务 | 路径规范化、去重、配置读写、fd/rg 参数拼装与结果解析、提权白名单 | 界面状态 |
| 进程控制（`sysproc`） | 无窗执行 / 开窗执行 / 原样命令行、捕获 stdout/stderr、命令行预览 | 参数语义 |

## 功能对照

| 需求 | 实现位置 |
|---|---|
| 配置持久化 `%LOCALAPPDATA%\FolderQuickTool\config.json` | `config::app_dir` / `load` / `save`（原子写：先 `.tmp` 再 rename） |
| 分组管理与按组检索 | `Config.groups` + `activeGroups`；`collect_roots` 只收集生效分组的固定文件夹 |
| 文件夹选中/多选后只搜选中项 | UI `selectedFolderIds`（单击选中 / Ctrl 多选 / Shift 连选）→ `Fqt.searchFiles/searchText` 的 `folderIds` 参数 → `config::collect_selected_roots`；未选中时回退到按生效分组搜索 |
| 拖入绑定（规范化 / 去重 / 校验 / 立即落盘） | UI `onFileDrop` → `Fqt.addFolders` → `config::add_folders` |
| 分组通过系统文件夹选择器加入（不用拖拽 / 手输路径） | 分组卡片头部「+」、空分组占位、右键「选择文件夹…」、底部绑定区 → `store::pickFoldersInto` → `Fqt.pickFolders` → `picker::pick_folders`（Windows 原生 `IFileOpenDialog` + `FOS_PICKFOLDERS \| FOS_ALLOWMULTISELECT`，取消返回 `cancelled`）；选中后同样走 `bindPaths` → `discoverRepos` / `addFolders` |
| 加入文件夹时自动识别项目 / 仓库并收敛层级（一直到最底层嵌套仓库，无需用户设层级） | 绑定入口先走 `Fqt.discoverRepos` → `repos::discover`：按「版本库 → 工作区清单 → 项目清单」三档判据识别节点，普通目录被掀掉（子节点上提、路径留在 `rel`），组织成层级树（`RepoNode`），带访问数/深度/数量上限；未识别出任何节点则回退为直接绑定该文件夹 |
| 层级展示 + 选择父级或任一级搜索 | `Dialogs.tsx` 的 `RepoPickBox` 按 `depth` 画树（`├─`/`└─` 前缀 + 可折叠），勾选父级连带其下所有嵌套项、可单独取消任一级 → `Fqt.addRepos` 带 `repoKind/reason/depth/parentRel` 落盘；左栏 `FolderRow` 同样按树前缀展示 |
| 父子同时绑定时不重复搜索 | `config::drop_nested_roots`：根目录里被其它根包含的项直接去掉（父级已经覆盖子级） |
| 拖拽悬停视觉反馈 | `dragGroup` / `dragBind` 信号驱动边框与提示文案 |
| 左侧栏分组折叠 / 展开 | `store::collapsedGroups`（纯界面态，不落盘）；`GroupCard` 头部箭头点击折叠、右键菜单「折叠 / 展开分组」、列表头部「全部折叠 / 全部展开」 |
| 侧栏精简：品牌名 / 独立「生效范围」「文件夹范围」区块移除 | 侧栏顶部只剩分组列表头部（计数 + 全部生效 + 全部折叠）；分组生效开关（● / ○）并入每个分组名左侧点击切换（`group-active-<id>`，右键菜单「加入 / 移出生效范围」）；fd / rg 状态胶囊移到侧栏底栏；选中文件夹时仅在列表头部下方出现上下文提示条（已选 N 个 · 清空选择） |
| 侧栏紧凑化（同屏展示更多文件夹） | 侧栏宽 272px；`FolderRow` 改为单行（复选框 + 名称 + 悬浮才露出的末两级路径，溢出时 tooltip 给完整路径，不展示 CARGO/SVN/NPM 等仓库类型徽标），行高约 24px；分组卡片 `p-1` / 圆角 `rounded-lg`、头部 `py-[3px]`、计数徽标与「+」按钮收紧；卡片间距 `gap-1`；绑定区压成单行（提示收进 tooltip）；底栏 `py-1` |
| 自绘标题栏（nsh `TitleBar`）与侧栏收起 / 拖宽 | `Window` 设 `titleBar: { style: "hidden", height: 32 }`（与 `AppTitleBar` 导出的 `TITLEBAR_HEIGHT` 一致），`AppTitleBar` 用 `nsh/base` 的 `TitleBar` 画紧凑标题栏（拖动窗口、双击最大化、自动给系统窗口按钮让位，仅保留侧栏开关、不展示应用标识 / 副标题文案，自身不写左右内边距）；左侧 `sidebar-toggle` 切换 `store::sidebarOpen`。下方 `ResizablePanelGroup` + `ResizablePanel` 承载侧栏（`size={sidebarWidth()}`、`minSize={200}`、`maxSize={520}`、`fixed`、`visible={sidebarOpen()}`），拖动分隔条（`handleAccessibilityLabel="调整侧边栏宽度"`）经 `onResize → setSidebarWidth` 限幅写入；`sidebarOpen` / `sidebarWidth` 通过 `nsh` 的 `Storage`（键 `fqt.ui.v1`）跨启动恢复 |
| 跳过重型目录 | `fd -E <dir>`、`rg -g '!**/<dir>/**'`（可在设置里改列表） |
| `fd` 搜文件名（子串 / 通配符） | `search::search_files`，`paths::glob_pattern` |
| `rg` 搜文本（路径 / 分组 / 行号 / 行内容） | `search::search_text`，解析 `rg --json` |
| 扩展名白名单 + 文件大小上限 | `rg -g '*.ext'` … 与 `rg --max-filesize NM` |
| 结果按文件夹 / 后缀 / 文件分组折叠 | `results::buildSections` + `SectionView` |
| 单击结果右侧展示文件预览（文本 / 图片 / 二进制），分隔条可拖宽窄 | UI `store::previewRow` → `Fqt.previewFile` → `preview::preview`；`FilePreviewPane` 用只读 `Editor` 显示文本（行号 / 语法高亮 / 命中行标记 / 搜索词高亮），小图片转 `data:` URL 用 `Image` 显示，其它类型给占位说明；请求序号丢弃过期响应，`×` 可收起预览；`ResizablePanelGroup` + `store::previewWidth`（160–1600px，`fqt.ui.v1` 持久化；实际能拖到的上限还受窗口大小与左侧列表最小宽度约束）控制宽度 |
| 打开文件（双击结果 / 右键「打开」）：默认用 winc，可切回系统默认程序 | `shell::open_path` 按 `settings.open_with` 分流；winc 走 `winc.exe -n <文件>`（每次新窗口，详见下一节），默认程序走 `ShellExecuteW` 的 `open` 动词；winc 路径由 `tools::locate_winc` 探测（显式配置 → PATH → `%LOCALAPPDATA%\Programs\winc`） |
| 结果多选后一起打开到 winc（Ctrl 加选 / Shift 连选；双击选中项、右键「打开选中的 N 个文件」或工具条「打开到 winc（N）」） | UI `selectedKeys`（`selectRow` / `openRow` / `openSelectedRows`）→ `Fqt.openPaths` → `shell::open_paths`：所有文件放进同一条 `winc.exe -n "<p1>" "<p2>" …`（沿用已有窗口时 `--launcher`），由 winc 一次打开成多个标签；文本模式同一文件多行按路径去重 |
| 用 winc 打开时每次都是全新窗口（不带上次的标签） | `shell::open_files_with_winc`：`-n` 另起进程（避免进程间转发成标签）+ `winc::disable_session_restore` 把 winc 配置里的 `editor.restoreFolder` 关掉（避免新进程恢复旧标签）；设置里可切回「沿用已有窗口」 |
| 打开文件夹（双击左侧固定文件夹） | `shell::open_path` 中目录一律走 `ShellExecuteW`（资源管理器），不受打开程序设置影响 |
| PowerShell 打开（工作目录 = 文件所在目录） | `shell::open_in_powershell`（`sysproc::spawn_window`） |
| 管理员打开（后缀白名单拦截） | `shell::open_elevated` |
| 自定义右键菜单（占位符 + 过滤 + 执行方式） | `menu::expand` / `menu::run` |
| 右键菜单：打开 / PowerShell / 管理员 / 所在目录 / 复制路径 | `Results.tsx`、`Sidebar.tsx` 内联的 `ContextMenu` |
| 变更模式：工作区编辑状态（哪些文件有未提交的修改） | `VcsPane.tsx` 工作区页 → `Fqt.vcsStatus` → `vcs::worktree_status`（`git status --porcelain=v1 -z -uall` / `svn status --xml .`），状态码归一成 `M/A/D/R/C/?/U/!` |
| 变更模式：工作区状态标签反选筛选（修改 / 新增 / 未跟踪 / 缺失…） | `store::vcsExcludedStatuses`（默认空 = 全选）；元信息栏状态标签可点击反选（`vcs-status-<状态码>`），再点恢复；`vcs::filterChanges` / `buildChangeSections` 按排除列表过滤（与关键词筛选叠加，树状视图同步生效），当前选中文件被隐藏时自动改选第一个可见项；「恢复全选」一次清空 |
| 变更模式：最近提交改动了哪些文件 | `VcsPane.tsx` 历史页（最近 10 / 30 / 100 次、提交卡片可折叠、输入框按路径 / 提交说明 / 作者筛选）→ `Fqt.vcsHistory` → `vcs::history`（`git log --name-status` / `svn log -v --xml -r HEAD:1`） |
| 变更模式：查看 diff 并打开文件 | `VcsPane.tsx` DiffPanel → `Fqt.vcsDiff` → `vcs::diff`（`git diff HEAD` / `git show` / `svn diff -c`；未跟踪文件合成新增 diff）；「打开」/ 双击 / 右键菜单复用 `openPath` 等既有动作，支持 `+N -M` 统计、二进制提示、过长截断 |
| 默认进入「变更工作区」且「变更」按钮在首位 | `store.mode` 默认 `vcs`、`vcsTab` 默认 `worktree`；`Results.tsx` 模式分段按「变更 / 文件名 / 文本」排列；启动时按设置 `defaultMode` 初始化并自动读取一次工作区状态（无根目录时静默跳过） |
| 所有搜索数据支持树状 / 平铺切换 | 工具条「展示：树状 / 平铺」→ `viewMode`；文件名 / 文本结果走 `results::buildSearchTree`（根目录 → 子目录 → 文件 → 文本命中行），变更工作区与历史文件列表走 `vcs::buildChangeTree`（section / 提交卡片为根，目录可折叠）；「全展开 / 全收起」同时作用于树节点 |
| 设置里配置默认模式与默认展示方式 | `Settings.defaultMode`（`vcs` / `files` / `text`）、`Settings.defaultView`（`flat` / `tree`）；设置 → 搜索 → 默认视图，保存后立即生效并作为下次启动默认值 |

## 文件夹选择器（系统原生对话框）

除拖入与「手动添加路径…」外，分组卡片头部有「+」按钮、空分组占位可点、右键菜单有「选择文件夹…」，
底部绑定区也可点击 —— 都会弹 Windows 原生「选择文件夹」对话框（`picker.rs`，`IFileOpenDialog` +
`FOS_PICKFOLDERS | FOS_ALLOWMULTISELECT`，可多选），选中后仍走 `bindPaths`（先 `discoverRepos` 识别仓库层级，
没有仓库就直接绑定）。实现上注意两点：

- 对话框必须跑在 STA 线程：Bridge 的 `blocking` 后台线程里自己 `CoInitializeEx(COINIT_APARTMENTTHREADED)`，
  结束成对 `CoUninitialize`；用户取消时 `Show` 返回 `ERROR_CANCELLED`（`0x800704C7`），按 `cancelled: true` 的空结果处理；
- 不引 `windows` crate，vtable 下标按 SDK `shobjidl_core.h` 手工声明（`Show`=3、`SetOptions`=9、`GetOptions`=10、
  `SetFolder`=12、`SetTitle`=17、`GetResults`=27；`IShellItemArray::GetCount/GetItemAt`=7/8、`IShellItem::GetDisplayName`=5），
  Rust 单测只验证 COM 创建与选项读写，不调用 `Show`（模态框会卡住无头测试）。

## 加入文件夹时怎么自动识别层级

只看 `.git` / `.svn` 不够：大量目录不是版本库（拷来的代码、内网无 VCS 的项目、monorepo 里
的子包），而版本库里又常有一堆子目录会误判。所以 `repos.rs` 用三档判据 + 一套收敛规则。

**判据（从强到弱）**

| 档位 | 命中条件 | 徽标 |
|---|---|---|
| 版本库 | `.git`（目录或 worktree / submodule 的 `.git` 文件）、`.svn`、`.hg`、`.bzr` | `git` / `svn` / `hg` / `bzr` |
| 工作区 | `pnpm-workspace.yaml`、`lerna.json`、`nx.json`、`turbo.json`、`rush.json`、`go.work`、`settings.gradle(.kts)`、`*.sln`、`*.code-workspace`、`Cargo.toml` 的 `[workspace] + members`、`package.json` 的 `"workspaces"` | `ws` |
| 项目清单 | `package.json`、`Cargo.toml`、`go.mod`、`pyproject.toml`、`pom.xml`、`build.gradle`、`composer.json`、`Gemfile`、`CMakeLists.txt`、`*.csproj`、`Makefile` …… | `npm` / `cargo` / `go` / `maven` … |

**层级自动收敛（不用你设「识别到第几层」）**

1. 普通目录不成为节点：它的子节点上提到父级，原路径保留在副标题里（`apps/api`）。
   于是 `src/main/java/com/x` 这种链不会撑出一串空层。
2. 进入一个「非工作区的项目」后，不再按清单识别它的子目录 —— 否则仓库里随便一个
   `Makefile`、`package.json` 都会变成节点；只继续找**嵌套版本库**（submodule 等）。
3. 工作区里的项目照常识别，所以 monorepo 的 `packages/a`、`apps/web` 会自然成为子节点。
4. 节点 `depth` = 保留下来节点之间的嵌套层数，与磁盘深度无关。

结果是：拖 `D:\work`（本身不是项目）得到若干顶层项目；拖 `D:\work\api`（本身是仓库）
得到 api 及其内部嵌套仓库；两者都不需要额外配置。

**同一批文件不会被搜两遍**：父级和子级会一起绑定（左栏要展示成树），但
`config::drop_nested_roots` 在搜索前把被父级包含的根去掉，只保留最外层。

## 用 winc 打开时为什么是全新窗口

`winc <文件>` 默认会把路径交给**已在运行**的 winc 窗口，作为新标签插进去；即便另起进程，
winc 启动时还会按 `editor.restoreFolder` 恢复上次的标签。两层叠在一起，标签就越攒越多。
所以「每次全新」= 两件事同时做（`shell::open_files_with_winc` + `winc` 模块）：

1. `winc.exe -n "<文件>" …` —— `-n`（`--new-instance`）另起进程，得到独立窗口；
   注意它必须**不带** `--launcher`：launcher 会直接转发给现有窗口，`-n` 会被忽略。
   多选时所有路径跟在后面，同一条命令一次打开成多个标签（`winc [options] [files or folders ...]`）。
2. 打开前把 `%APPDATA%\winc\config.json` 的 `editor.restoreFolder` 置为 `false`
   （`winc::ensure_fresh_config`，只改这一个键、原子写回、坏 JSON 时不动原文件），
   否则新进程会把上次的文件标签一起恢复出来。

设置 → 搜索 → 打开程序 → 窗口：切到「沿用已有窗口」即退回旧行为
（`--launcher` 转发、不改 winc 配置）。

多选操作：Ctrl 点击加选 / 取消，Shift 点击按当前展示顺序连选；选中多个文件后
结果元信息栏出现「已选 N 项」与「打开到 winc（N）」按钮（打开程序不是 winc 时
文案为「打开选中项」）。此时双击任一选中项或右键「打开选中的 N 个文件」都会把
整组文件一起打开；普通点击某一行会收拢成单选（紧接着双击仍按原多选打开）。

## 单击结果：右侧文件预览

文件名 / 文本模式下**单击结果行**（或右键未选中的行）会在右侧展开预览面板（默认 520px，可拖动分隔条调整），双击仍然是打开文件：

- **文本文件**：只读代码视图（编辑器自带行号与语法高亮，按后缀识别语言），换行统一为 `\n`；文本搜索命中行会加底色并滚动到视野中部，搜索词同步高亮。头部给出文件名、完整路径、行数、大小、修改时间与「打开 / 所在目录 / 复制路径」，右上角 `×` 收起预览。
- **图片**：`png / jpg / jpeg / gif / bmp / webp / ico` 且不超过 4MB 时，由 Rust 转成 `data:` URL 直接在面板里等比显示（头部展示解码后的像素尺寸）；更大的图片只提示打开文件查看。
- **其它**：二进制（前缀含 NUL）、空文件、文件夹、不存在 / 无权限的文件都返回对应的 `kind` 与中文提示，展示占位说明；不会再弹错误框。

读取在 Rust 后台线程完成（`preview.rs`）：文本最多读 256KB / 2000 行，超出在底部提示截断；UTF-8 BOM、UTF-16 BOM 与系统 ANSI 代码页（中文系统 GBK）都会解码，UTF-8 截断在半个多字节字符上时丢掉不完整尾部。快速连续点不同文件时，UI 用请求序号丢弃先发出的过期响应；重新搜索、切模式、Ctrl 取消选中当前行或点 `×` 都会收起预览。

**宽度可拖**：结果列表与预览之间用 `ResizablePanelGroup` 放了一条可拖分隔条（无障碍标签「调整预览宽度」）。向左拖加宽预览、向右拖收窄，边界放宽到 160–1600px（`store.ts` 的 `previewWidth` / `setPreviewWidth`），实际能拖多宽还取决于窗口大小与左侧列表的最小宽度；宽度与侧栏开关 / 宽度一起写进 `Storage` 的 `fqt.ui.v1`，下次启动恢复；预览隐藏时分隔条随面板一起消失，列表占满。

## 变更模式（git / svn）：工作区状态、历史改动与 diff

顶部分段切到「变更」后，主区域变成左列表 + 右 diff 预览；第二行可切换两个子页：

- **工作区**：当前未提交的修改（`git status --porcelain=v1 -z -uall` / `svn status --xml .`），
  按仓库分组列出 `M 修改 / A 新增 / D 删除 / R 重命名 / ? 未跟踪 / U 冲突 …`，元信息栏按状态计数；
- **历史**：最近 10 / 30 / 100 次提交（`git log --name-status` / `svn log -v --xml -r HEAD:1`），
  每条提交是一张可折叠的卡片，列出它改动的文件（重命名显示 `旧路径 → 新路径`），新的在前。

输入框在变更模式下是**列表筛选词**（输入即筛选）：工作区按文件路径过滤；历史按提交说明 / 作者 /
提交号 / 文件路径过滤（命中提交信息时保留整条提交，否则只留匹配的文件）。点「刷新」或回车重新读取。

**diff 预览**：加载后自动选中第一个文件，右侧立即显示它的 diff（等宽字体、增行绿底、删行红底、
hunk 蓝字、头部元信息灰字），文件头给出 `+N -M` 统计与「打开 / 所在目录 / 复制路径」；
单击任意文件行切换预览，双击或右键「打开」用设置里的程序打开文件，右键菜单与搜索结果一致
（PowerShell / 管理员 / 所在目录 / 复制路径 / 自定义菜单）。历史文件头还会带所属提交的
作者、时间与说明。

**diff 宽度可拖**：变更列表与 diff 预览之间也是一条 `ResizablePanelGroup` 分隔条（无障碍标签
「调整 diff 宽度」），向左拖加宽 diff、向右拖收窄，边界同样放宽到 160–1600px（`store.ts` 的
`vcsDiffWidth` / `setVcsDiffWidth`，实际受窗口与列表最小宽度约束）。它和文件预览宽度各自独立记忆，但一起写进 `Storage`
的 `fqt.ui.v1`，下次启动恢复。

**范围与仓库根**：`vcs::detect_repo` 从绑定目录向上找最近的 `.git` / `.svn`，命令统一以版本库根为
基准执行，再把路径过滤 / 裁剪到绑定根目录之下——只绑了仓库子目录（如 `src`）时，状态、历史、diff
都只覆盖该子目录，与文件名 / 文本搜索的范围语义一致。切换文件夹选择 / 生效分组时自动刷新。

**各命令的约定（实测踩过的点）**

| 场景 | 做法 |
|---|---|
| git 状态输出 | `--porcelain=v1 -z` 在子目录里也会列出整个仓库的改动，必须按绑定根前缀过滤；`R`/`C` 在 `-z` 里是两条 NUL 记录（`R  new\0old\0`）；`core.quotepath=false` 避免中文路径被转义 |
| git 工作区 diff | `git diff HEAD -- <path>` 一次覆盖暂存区 + 工作区；空仓库没有 HEAD 时退回 `--cached` + 工作区两份拼接 |
| 未跟踪文件 diff | git / svn 都没有 diff 输出，直接读文件合成一份「新增文件」diff（前 512 KB / 2000 行，二进制按 NUL 判断） |
| svn 状态 / 日志路径 | `svn status --xml .` 在绑定目录下跑，条目是相对路径；`svn log` 默认只到 BASE，必须 `-r HEAD:1`，改动路径是仓库根相对的 `/trunk/...`，用 `svn info --xml` 的 `relative-url`（`^/trunk`）换回工作副本路径 |
| svn 历史 diff | `svn diff -c N <WC 路径>` 对已删除 / 改名的旧路径也能用；失败再退回 `^/<仓库根相对路径>`；所有 svn 命令带 `--non-interactive` 防卡住 |
| svn 输出编码 | svn 在 Windows 上把路径 / 提示按系统 ANSI 代码页（中文系统 GBK）写到管道，diff 正文却是文件原始字节（通常 UTF-8）。输出按行解码：合法 UTF-8 原样保留，非法行用 `MultiByteToWideChar(CP_ACP)` 转 Unicode——中文路径的 `Index:` / `---` / `+++` 头不再乱码，GBK 源文件也能正常显示 |
| 空提交 | 只动目录（如建 `trunk`）、合并提交等在 `--name-status` 里没有文件条目，直接略过，避免干扰「找改过的文件」 |
| 上限 | 单次提交最多列 200 个文件，单份 diff 最多 4000 行 / 400 KB，超出标 `truncated` 并在界面上提示 |

`git` / `svn` 命令需在 PATH 中；未安装时对应仓库会以告警形式显示在元信息栏（不影响另一个 VCS）。

## 配置示例

```json
{
  "version": 1,
  "groups": [
    {
      "id": "default",
      "name": "默认",
      "folders": [
        { "id": "f1", "name": "api", "path": "C:\\work\\api", "addedAt": 1765000000 }
      ]
    },
    { "id": "g2", "name": "脚本工具", "folders": [] }
  ],
  "activeGroups": ["default", "g2"],
  "settings": {
    "fdPath": "",
    "rgPath": "",
    "wincPath": "",
    "openWith": "winc",
    "wincFresh": true,
    "excludeDirs": [".git", "node_modules", "target"],
    "maxFileSizeMb": 2,
    "textExtensions": ["txt", "md", "ps1", "rs", "ts"],
    "adminExtensions": ["exe", "ps1", "bat", "cmd", "msi"],
    "maxResults": 500,
    "maxMatchesPerFile": 5,
    "respectIgnore": false,
    "followSymlinks": false,
    "defaultMode": "vcs",
    "defaultView": "flat"
  },
  "menus": [
    {
      "id": "m-vscode",
      "label": "用 VS Code 打开",
      "target": "file",
      "extensions": [],
      "template": "code --reuse-window -g \"{file}:{line}\"",
      "mode": "shell",
      "enabled": true
    }
  ]
}
```

## 自定义菜单占位符

| 占位符 | 含义 |
|---|---|
| `{file}` / `{file_q}` | 文件绝对路径 / 已按 PowerShell 单引号转义 |
| `{dir}` / `{dir_q}` | 所在目录 / 已转义 |
| `{name}` | 文件名（含后缀） |
| `{ext}` | 小写后缀（不含点） |
| `{group}` / `{folder}` | 所属分组名 / 固定文件夹展示名 |
| `{line}` | 文本搜索命中的行号（文件名搜索为 0） |

`mode`：`powershell`（`-NoExit` 开窗执行）、`elevated`（UAC 提权）、`shell`（`cmd /C` 静默执行并回显输出）。

## 开发

```sh
nsh run      # 开发运行（Win32 窗口，热更新 TSX）
nsh check    # cargo check + tsc 类型检查
nsh test     # Rust 单测 + 无头 UI 测试
nsh build    # 打包 TSX 与 Rust 字节码
nsh package --target windows -o dist   # 可分发程序：dist/FolderQuickTool.zip
```

> **nsh 版本必须 ≥ 0.8.0。** 0.7.x 的 Windows 后端把 OLE 拖放目标只注册在「隐藏的宿主窗口」上
> （`RegisterDragDrop(surface.hwnd())`），而窗口模型 v2 里 `<Window>` 是另一个真实 HWND，
> 所以拖文件夹进来既不亮高亮也不会触发 `onFileDrop`——表现为「拖拽绑定完全没反应」。
> 0.8.0 起 `file_drop.rs` 会遍历 `app_window::ids(surface)`，把 drop target 也注册到应用自有窗口上。
> 升级命令：`nsh update`（若 github.com 拉不动，可手动下 `nsh-windows-x86_64.zip` 覆盖 `%LOCALAPPDATA%\nsh`）。
> 升级后扩展 crate 的 `nsh-core` 依赖也要跟着提到同版本。

**单文件版**：`nsh package` 产出的是 `FolderQuickTool.exe` + 同级 `nsh/` 目录。要一个不依赖外部目录的 exe，
临时改写 `.nsh/rust/windows-app/main.rs`：用 `include_bytes!` 嵌入 `dist/FolderQuickTool/nsh/{bundle.nshc,app.json}`，
启动时落到 `%LOCALAPPDATA%\FolderQuickTool\single\nsh` 并 `set_var("NSH_APP_DIR", …)`，再调 `nsh_windows_app::main()`；
然后 `CARGO_TARGET_DIR=<项目>/target cargo build --release`，产物拷成 `dist/FolderQuickTool-single.exe`，最后把 `main.rs` 还原。

当前 `nsh test . -j 1` 共 112 个用例：Rust 侧覆盖路径规范化 / glob 构造 / 配置去重 / 按文件夹 id 精确收集根目录 /
父子根去重 / fd 与 rg 实跑 / PowerShell 转义 / explorer 的 `/select,` 参数格式 / 多文件打开去重与 winc 多文件参数拼装 / 系统选择文件夹对话框的 COM 创建与选项写入 / 项目层级发现
（嵌套、排除、git 文件标记、纯清单项目、monorepo 工作区、仓库内子目录不误判、普通目录链收敛），
以及 `vcs` 模块（git status 重命名/未跟踪解析、svn status/log XML 解析、路径映射、svn 输出按行解码
（中文路径 diff 头不乱码）、临时 git / svn 仓库实跑工作区状态 / 历史 / diff / 子目录收敛），
以及 `preview` 模块（UTF-8 / UTF-16 / 截断解码、行数与字节上限、二进制 / 空文件 / 缺失 / 目录识别、base64 向量与图片 data URL），
TSX 侧覆盖首屏渲染、模式与分组方式切换、结果分组段、右键菜单、提权白名单拦截、重复绑定与非文件夹拒绝、
选中文件夹后只搜选中项、层级选择弹窗（树状展示、父级连带取消、绑定后层级徽标）、分组卡片 / 右键菜单的文件夹选择器入口、分组折叠与全部折叠 / 展开、结果多选
（Ctrl 加选 / Shift 连选 / 普通点击收拢 / 右键菜单首项与「打开到 winc（N）」入口），单击结果的右侧文件预览
（`preview.test.tsx`：文本 / 图片切换、二进制与空文件占位、文本命中行号、Ctrl 取消选中收起、拖动改宽与限幅、`Storage` 恢复宽度），以及变更模式
（工作区状态列表与 diff、未跟踪文件合成 diff、右键菜单、历史提交列表与折叠、svn 工作区状态与 diff、
`changes.test.tsx` 里 diff 宽度拖动改宽 / 限幅 / 写入与恢复），以及默认变更工作区、设置项与搜索 / 变更列表的树状 / 平铺切换，
还有标题栏与侧栏布局（`layout.test.tsx`：自绘标题栏与侧栏开关、拖动分隔条调整宽度及 200–520 限幅、`Storage` 布局偏好的写入与下次启动恢复）。

仓库层级发现相关 UI 用例引用项目根的 `test-fixtures-repos/` 夹具（api + 嵌套 api/nested 两个 git 仓库、
legacy 一个 svn 仓库、node_modules 下一个应被排除的假仓库）。变更模式 UI 用例引用 `test-fixtures-vcs/`
（`git-demo` 两次提交 + 修改/暂存新增/未跟踪，`svn-demo` 一个真实 svn 工作副本 + 修改/未跟踪，
`svn-repo` 是它的本地 file:// 仓库）。预览模式 UI 用例引用 `test-fixtures-preview/`
（几行中文文本 `sample.txt`、1×1 的 `sample.png`、含 NUL 的 `blob.bin`、空文件 `empty.txt`）。
这三个目录都已在 `.gitignore` 中，
只需在磁盘上预先建好即可；无头测试沙箱不允许 JS 侧写文件系统，故不在测试里现场创建。

UI 测试自己通过「手动添加路径」把 `ext` 目录绑进默认组，不依赖手工预置的配置，
重复执行也安全（第二次绑定会被去重）。注意 `ext` 下只有一个 Cargo crate，自动识别后绑定的
是 `folderquicktool-native` 这个项目节点而不是 `ext` 本身，所以 `test-helpers.ts` 里
`ensureExtBound` 会顺手确认弹出的层级选择框（`confirmRepoPickIfAny`）。写这类测试时有几个坑：

- `open(entry)` 的默认视口是 **390×844**（手机尺寸），桌面布局会被裁切。必须显式给
  `{ width: 1280, height: 820 }`；要驱动 `rightClick` 还要加 `platform: "windows"`（否则按「手机没有鼠标」拒绝）。
- `open()` 的路径按**调用它的模块**所在目录解析，所以公用步骤放在 `src/test-helpers.ts` 里，
  入口要写成 `../App.tsx`。
- 判断「配置读完了」不能用头部计数（配置到达前它就是 0），要等分组 chip（`● 默认`）出现。
- `ContextMenu` / `Dialog` 是组件渲染的浮层，不是原生菜单/系统对话框，断言用 `app.texts()`，
  `app.menu()` 和 `app.dialogs()` 在这里永远是空的。
- 无头宿主上 `dropFiles` 会让 runner 无法退出（Windows 已知问题），拖放链路因此不在测试里驱动。

依赖：`fd` 与 `rg` 需在 PATH 中，或在「设置」里指定绝对路径；变更模式另需 `git` / `svn` 在 PATH 中
（没有对应命令时只是该仓库给出告警，不影响文件名 / 文本搜索）。

```powershell
winget install sharkdp.fd
winget install BurntSushi.ripgrep.MSVC
```

## Windows 实战注意事项

**1. `fd` / `rg` 的定位与参数传递**

- 定位顺序：设置里的显式路径 → `PATH` → `%USERPROFILE%\scoop\shims` → `%LOCALAPPDATA%\Microsoft\WinGet\Links`
  → `%USERPROFILE%\.cargo\bin` → `ProgramData\chocolatey\bin`（`tools::candidates`）。
- 一律 `Command::arg` 逐参数传递，绝不拼命令行字符串；含空格的路径由 Windows 的参数编码负责，不用自己加引号。
- 用户输入的模式放在 `--` 之后，避免以 `-` 开头的关键词被当成开关。
- **`-E` 在 fd 与 rg 里不是一个东西**：fd 的 `-E` 是排除 glob，rg 的 `-E` 是编码；rg 的排除要用
  `-g '!**/node_modules/**'`。
- `fd --max-results` 需要较新的 fd；老版本会报 `unexpected argument`。实现上另有一层「每根上限 + 全局截断」兜底，
  所以即使该参数失效也不会失控。

**2. 子进程的三种启动方式（别用错）**

- `sysproc::run`：要读输出的（`fd` / `rg` / 一次性命令）→ `stdin(null) / stdout(piped) / stderr(piped)` + `output()`。
- `sysproc::spawn_window`：**要开窗给用户用的**（`powershell -NoExit`）。不带 `CREATE_NO_WINDOW`
  （带了会得到一个「创建了但永不显示」的控制台：进程活着、窗口不出现，界面却提示已打开），
  也不重定向 stdio（stdin 指向 NUL 时交互式 PowerShell 读到 EOF 立刻退出）。
  父进程是 GUI、没有控制台，子进程由系统分配新控制台窗口——这才是用户看到的那个 PowerShell。
  GUI 程序（`winc.exe`）也走它：只要不 `wait()`，子进程独立存活，UI 不会被卡住。
- `sysproc::spawn_raw`：命令行**自己解析**的程序（`explorer.exe`）。`Command::arg` 会按 Windows
  规则整体加引号 + 把内部 `"` 转义成 `\"`，explorer 不认这套，`/select,"路径"` 会被当成无效项丢掉，
  于是打开的是「此电脑 / 文档」而不是目标位置。必须 `raw_arg` 原样透传。
- 所有**不显示窗口**的子进程统一走 `sysproc::hide_console` → `CommandExt::creation_flags(0x0800_0000)`。

**3. 路径与命令转义**

- PowerShell 单引号字符串里 `'` 写成 `''`（`shell::ps_quote`）；用 `-LiteralPath` 让 `[` `]` `*` 不被当通配符。
- 不拼双引号字符串，避免 `$变量` 插值；需要开窗执行时用 `-Command`，需要嵌套提权时用
  `-EncodedCommand`（UTF-16LE + Base64，`shell::base64_utf16le`），彻底绕开多层引号。
- 界面上展示的「实际命令」只用于排查，不作为执行路径。

**4. UAC 提权的工作目录**

- `Start-Process -Verb RunAs` 走 `ShellExecuteEx`，提权后的进程工作目录常常落到 `System32`。
- 因此内层脚本第一句永远是 `Set-Location -LiteralPath '<目录>'`；`.exe` 再额外带 `-WorkingDirectory` 双保险。
- 用户取消 UAC 时外层 PowerShell 非零退出，捕获后提示「已取消管理员授权（UAC）」。

**5. UIPI 与拖放**

- 高完整性级别（提权）的窗口收不到中完整性级别（普通 Explorer）的拖放，UIPI 会拦掉 `WM_DROPFILES` / `IDropTarget`。
- 所以本工具**必须以普通权限运行**，「管理员打开」只对单次动作提权；反过来，从提权进程里往普通进程拖也不行。
- 无头测试里 `dropFiles` 虽然能触发 `onFileDrop`，但会让 runner 无法退出（Windows 无头宿主的已知问题）。
  所以拖拽链路只在 `onFileDrop → bindPaths` 这一层保持极薄，校验逻辑统一放在 Rust 的 `addFolders`，
  测试改走「手动添加路径」弹窗覆盖同一条校验路径。

**6. 大目录与大文件的性能控制**

- 每个固定文件夹一个 `fd` / `rg` 子进程并行，单个巨型目录不会串行拖慢整体。
- 先砍掉最贵的部分：`rg --max-filesize 2M` + 扩展名白名单 `-g '*.ext'`，二进制与超大文件不进入扫描。
- `rg --max-count` 限制每个文件的匹配行，`fd --max-results` / 全局上限限制结果量。
- 命中行超过 400 字符先裁剪再送 UI（压缩的 js、单行日志不会撑爆列表）。
- 默认不跟随符号链接 / junction，避免目录环；`respectIgnore` 默认关闭，结果可预期（`--no-ignore`）。

**7. `ContextMenu` 与 `Dialog` 的时序**

- 在 `MenuItem.onSelect` 里**直接**弹 `Dialog`（本项目的「手动添加路径…」「重命名…」）会打断菜单的关闭流程：
  菜单停在打开态，之后右键同一个触发器就没有反应了。正确做法是把动作存进一个 signal，等 `onClose` 再执行。
- 右键菜单不要加整屏 `backdropClass`：既不符合桌面习惯，遮罩在退出动画期间还会吞掉紧随其后的点击。
- 组件体只跑一次（fine-grained），`config()` 这类异步信号必须在 **JSX 表达式里**读；
  提前算成 `const x = cfg()...` 会永远停在挂载时的值。
- **「条件挂载 + 常量 `open`」是弹窗动画重播的根源**：本项目写的是
  `{repoPick() ? <RepoPickBox/> : null}` + `<Dialog open>`。这个条件一旦因为状态对象换了引用
  而重新求值，整个组件连同 `Dialog` 都会被销毁重建，`animation`（默认 `slide`）于是重播一遍 ——
  表现为「每点一下复选框，窗口就弹一下」。所以**弹窗打开期间会变的状态不能住在触发挂载的那个信号里**：
  勾选态（`repoChecked`）、展开态（`repoExpanded`）都与 `repoPick` 分开，`repoPick` 只在开/关时变。
  同理，行内的勾选态要在 JSX 里现读（`isChecked(node.id)`），提前取成 `const checked = ...` 会定格；
  而为了让它能重绘去重建整个列表，又会把动画带回来。
  验证方法：`nsh test --trace` 里同一个 `ViewProps { id: ... }` 的 id 保持不变，就说明没有重挂载。

**8. 其它**

- 配置写入用「写 `.tmp` → `rename`」原子替换，避免断电留下半个 JSON。
- 拖入的路径可能是 `C:\a b`、`"C:\a b"`、`file:///C:/a%20b`、`/c/a/b`，先规范化再 `is_dir` 校验。
- Windows 路径大小写不敏感：去重与比较用 `eq_ignore_ascii_case`，展示仍保留原始大小写。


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
├─ App.tsx                        应用外壳：Window + 左右分栏 + 弹层
├─ App.test.tsx                   首屏冒烟 + 模式/分组方式切换
├─ nsh.json                       应用元信息与 nshm 依赖
├─ src/
│  ├─ store.ts                    全部 UI 状态（signals）与动作（调 Bridge）
│  ├─ results.ts                  结果分组聚合（纯函数，可单测）
│  ├─ ui.ts                       类名拼接 / 字节 / 耗时格式化 / 树状前缀
│  ├─ ui.test.ts                  树状前缀（├─ / └─ / │）单测
│  ├─ results.test.ts             分组逻辑测试
│  ├─ test-helpers.ts             UI 测试公用步骤（起应用、绑定路径、搜索）
│  ├─ search.test.tsx             fd / rg 结果渲染
│  ├─ repos.test.tsx              仓库层级发现：层级展示、父级/任一级勾选、绑定
│  ├─ interact.test.tsx           右键菜单、提权拦截、绑定校验
│  └─ multiselect.test.tsx        结果多选（Ctrl / Shift）与「打开到 winc」入口
│  └─ components/
│     ├─ Sidebar.tsx              生效范围、分组卡片、拖入绑定、绑定区、仓库层级展示
│     ├─ Results.tsx              搜索栏、元信息、分组折叠结果列表、右键菜单
│     ├─ Dialogs.tsx              消息框 / 单行输入 / 选项列表 / 仓库层级选择 / 轻提示
│     └─ Settings.tsx             工具路径、搜索参数、管理员白名单、自定义菜单
└─ ext/folderquicktool-native/
   ├─ Cargo.toml
   └─ src/{lib,model,config,paths,search,repos,shell,menu,tools,sysproc}.rs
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
| 加入文件夹时自动识别项目 / 仓库并收敛层级（一直到最底层嵌套仓库，无需用户设层级） | 绑定入口先走 `Fqt.discoverRepos` → `repos::discover`：按「版本库 → 工作区清单 → 项目清单」三档判据识别节点，普通目录被掀掉（子节点上提、路径留在 `rel`），组织成层级树（`RepoNode`），带访问数/深度/数量上限；未识别出任何节点则回退为直接绑定该文件夹 |
| 层级展示 + 选择父级或任一级搜索 | `Dialogs.tsx` 的 `RepoPickBox` 按 `depth` 画树（`├─`/`└─` 前缀 + 可折叠），勾选父级连带其下所有嵌套项、可单独取消任一级 → `Fqt.addRepos` 带 `repoKind/reason/depth/parentRel` 落盘；左栏 `FolderRow` 同样按树前缀展示 |
| 父子同时绑定时不重复搜索 | `config::drop_nested_roots`：根目录里被其它根包含的项直接去掉（父级已经覆盖子级） |
| 拖拽悬停视觉反馈 | `dragGroup` / `dragBind` 信号驱动边框与提示文案 |
| 跳过重型目录 | `fd -E <dir>`、`rg -g '!**/<dir>/**'`（可在设置里改列表） |
| `fd` 搜文件名（子串 / 通配符） | `search::search_files`，`paths::glob_pattern` |
| `rg` 搜文本（路径 / 分组 / 行号 / 行内容） | `search::search_text`，解析 `rg --json` |
| 扩展名白名单 + 文件大小上限 | `rg -g '*.ext'` … 与 `rg --max-filesize NM` |
| 结果按文件夹 / 后缀 / 文件分组折叠 | `results::buildSections` + `SectionView` |
| 打开文件（双击结果 / 右键「打开」）：默认用 winc，可切回系统默认程序 | `shell::open_path` 按 `settings.open_with` 分流；winc 走 `winc.exe -n <文件>`（每次新窗口，详见下一节），默认程序走 `ShellExecuteW` 的 `open` 动词；winc 路径由 `tools::locate_winc` 探测（显式配置 → PATH → `%LOCALAPPDATA%\Programs\winc`） |
| 结果多选后一起打开到 winc（Ctrl 加选 / Shift 连选；双击选中项、右键「打开选中的 N 个文件」或工具条「打开到 winc（N）」） | UI `selectedKeys`（`selectRow` / `openRow` / `openSelectedRows`）→ `Fqt.openPaths` → `shell::open_paths`：所有文件放进同一条 `winc.exe -n "<p1>" "<p2>" …`（沿用已有窗口时 `--launcher`），由 winc 一次打开成多个标签；文本模式同一文件多行按路径去重 |
| 用 winc 打开时每次都是全新窗口（不带上次的标签） | `shell::open_files_with_winc`：`-n` 另起进程（避免进程间转发成标签）+ `winc::disable_session_restore` 把 winc 配置里的 `editor.restoreFolder` 关掉（避免新进程恢复旧标签）；设置里可切回「沿用已有窗口」 |
| 打开文件夹（双击左侧固定文件夹） | `shell::open_path` 中目录一律走 `ShellExecuteW`（资源管理器），不受打开程序设置影响 |
| PowerShell 打开（工作目录 = 文件所在目录） | `shell::open_in_powershell`（`sysproc::spawn_window`） |
| 管理员打开（后缀白名单拦截） | `shell::open_elevated` |
| 自定义右键菜单（占位符 + 过滤 + 执行方式） | `menu::expand` / `menu::run` |
| 右键菜单：打开 / PowerShell / 管理员 / 所在目录 / 复制路径 | `Results.tsx`、`Sidebar.tsx` 内联的 `ContextMenu` |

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
    "followSymlinks": false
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

当前 `nsh test . -j 1` 共 65 个用例：Rust 侧覆盖路径规范化 / glob 构造 / 配置去重 / 按文件夹 id 精确收集根目录 /
父子根去重 / fd 与 rg 实跑 / PowerShell 转义 / explorer 的 `/select,` 参数格式 / 多文件打开去重与 winc 多文件参数拼装 / 项目层级发现
（嵌套、排除、git 文件标记、纯清单项目、monorepo 工作区、仓库内子目录不误判、普通目录链收敛），
TSX 侧覆盖首屏渲染、模式与分组方式切换、结果分组段、右键菜单、提权白名单拦截、重复绑定与非文件夹拒绝、
选中文件夹后只搜选中项、层级选择弹窗（树状展示、父级连带取消、绑定后层级徽标）、结果多选
（Ctrl 加选 / Shift 连选 / 普通点击收拢 / 右键菜单首项与「打开到 winc（N）」入口）。

仓库层级发现相关 UI 用例引用项目根的 `test-fixtures-repos/` 夹具（api + 嵌套 api/nested 两个 git 仓库、
legacy 一个 svn 仓库、node_modules 下一个应被排除的假仓库）。该目录已在 `.gitignore` 中，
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

依赖：`fd` 与 `rg` 需在 PATH 中，或在「设置」里指定绝对路径。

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


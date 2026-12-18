# Valise

仅面向 **Windows** 的本地项目搜索、预览与变更浏览桌面工具，把多个项目文件夹收进分组，一搜即达。
内置底部真实终端（Windows ConPTY）：从左侧文件夹的右键菜单或悬浮按钮打开，一个文件夹对应一个标签，支持完整交互输入、颜色与多标签复用。默认使用本机最新版的 PowerShell 7（`pwsh.exe`），找不到时依次退回 Windows PowerShell 与 cmd；可在「设置 → 终端」里固定某一种，或指定自定义可执行文件。
文本模式（`rg`）支持批量替换：搜索后在结果工具条点「替换」展开替换栏，先预检统计命中文件与次数，确认后按字面量替换当前搜索范围内的所有匹配文件（保留 UTF-8 BOM 与换行风格，跳过非 UTF-8 文件并提示）。
侧栏文件夹行、搜索结果行、目录浏览条目与变更行都支持**水平拖出**：按住并横向拖动即可把路径文本写入系统剪贴板（多选时整组路径每行一条），到资源管理器、终端或聊天窗口等外部程序里粘贴即可；竖向拖动仍是滚动 / 排序，单击、双击、右键不变。
右侧文本预览支持**独立的文本查找**：`Ctrl+F` 或头部查找按钮展开查找栏，只作用于当前文件、与标题栏的全局搜索互不影响；支持区分大小写、全词、正则，回车 / `Shift+Enter` 在命中间跳转，`Esc` 收起。Markdown 渲染视图会在查找时自动切到源码。
UI 用 `nsh`（Native Shell）的 TSX 组件体系渲染成 Win32 原生控件，搜索与配置由 Rust 后端提供。

## 搜索命令面板

标题栏搜索框同时是命令面板，模式切换内嵌在输入框左侧，也可以直接在输入框里用前缀指定：

- `f ` 文件名（fd）、`t ` 文本（rg）、`v ` 变更（git / svn），也支持 `f:` / `t:` / `v:`；回车按目标模式搜索，无需先切模式。
- `>` 进入命令列表（打开设置、刷新当前列表、切换侧边栏、分组 / 视图切换、变更页切换、清空搜索等），↑↓ 选择、回车执行。
- 空输入聚焦时列出模式与常用命令；`Ctrl+K` 聚焦并全选输入框；`Esc` 关闭面板。
- 文件名 / 文本模式下选中侧边栏文件夹且未搜索时，默认按修改时间从新到旧列出最近修改的文件（排除 `.gitignore` / `.ignore` / svn 忽略项与排除目录）。

## 安装

Valise 免安装，解压即用：

- **常规版**：解压 `dist/Valise.zip`，运行其中的 `Valise.exe`（需与同级 `nsh/` 目录在一起）。
- **单文件版**：直接运行 `Valise-single.exe`，不依赖外部目录。
- 也可从源码自行构建，见下方「开发」。

依赖 `fd` 与 `rg`（搜索文件名 / 文本必需），变更模式另需 `git` / `svn`；这些程序需在 PATH 中，或在应用「设置」里指定绝对路径。

```powershell
winget install sharkdp.fd
winget install BurntSushi.ripgrep.MSVC
```

配置保存在 `%LOCALAPPDATA%\Valise\config.json`。

## 发布与自动更新

发布由 GitHub Actions（`.github/workflows/release.yml`）完成，使用 `gh` 把产物上传到 GitHub Release：

1. 在 `nsh.json` 递增 `version`（semver）与 `build`。
2. 提交后打同名 tag：`git tag v<version> && git push origin v<version>`。
3. 工作流校验 tag 与 `nsh.json` 版本一致，执行 `nsh check` / `nsh build --release` / `nsh package --target windows`，生成 `latest.json`，然后创建或更新同 tag 的 Release。

Release 附件：

- `Valise.zip`：常规版（解压即用）。
- `Valise-<version>-windows-x86_64.zip`：自更新包，由 `latest.json` 引用。
- `latest.json`：更新清单。
- `Valise-setup.exe` / `Valise-single.exe`：构建产出时附带。

客户端启动时静默检查更新；也可在「设置」里点「检查更新」。发现新版本时由 NSH 内置提示询问，用户可选择跳过、稍后提醒、后台下载并在退出时安装，或立即安装并重启。

> 自动更新读取 `https://github.com/vhxubo/Valise/releases/latest/download/latest.json`，要求仓库公开，且发布不能是草稿或预发布。私有仓库下更新检查会失败（不打断使用）。

## 托盘与后台运行

- 关闭主窗口只隐藏到系统托盘，进程继续在后台运行；终端会话、搜索状态与配置都保留。
- 单击托盘图标显示主窗口；右键菜单提供「显示主窗口」「隐藏到托盘」「退出 Valise」。真正退出请用托盘菜单的「退出」。
- 应用图标使用 `assets/valise-icons/valise-512x512.png`，由 `nsh.json` 的 `icon.windows` 指定：打包时嵌入 `Valise.exe`（资源管理器、任务栏、窗口）并写入 `nsh/icon.ico`（通知）。
- 托盘图标使用同目录的 `valise-mono.svg`：单色 SVG 模板，颜色随 Windows 任务栏文字色在明暗主题间切换。
- 已启用单实例：再次启动 Valise 会唤回已有窗口，不会开第二个进程。

## 版本提交

变更模式（工作区页）支持同时面向 **git** 与 **svn** 仓库创建提交：

- 每条变更行带勾选框控制是否纳入本次提交（默认勾选全部可提交文件），工具条提供全选 / 清空与「提交(N)」入口，右键变更行也有「提交更改…」。
- 提交弹窗按仓库列出变更清单，可继续多选 / 按仓库全选，并填写提交说明（必填）与详细说明（可选）。
- git：提交时自动暂存所选文件（含未跟踪 / 删除 / 重命名），只提交所选路径，未选中的暂存改动保留；未勾选文件时按暂存区提交。
- svn：无暂存区，直接把所选文件作为 `svn commit` 目标；未纳入版本控制的 `?` 文件不可勾选，需先「添加到版本库」。
- 选中跨多个仓库时按仓库依次使用同一条提交说明提交，成功提示新提交短 id / 修订号（如 `r12`）。
- 提交后推送：**svn** 的 `svn commit` 本身就会直接上传到中央仓库，没有单独的 push 步骤；**git** 提交只保存在本地，工作区页工具条提供「推送」按钮（`git push`），当前分支没有上游但有 `origin` 远端时自动 `git push -u origin <分支>`，失败会弹窗展示 git 错误。

## 远程地址

侧栏文件夹、搜索结果行、目录浏览条目与变更行的右键菜单都带「远程地址」子菜单。当该项所在目录处于带远端的 git / svn 仓库中时，可：

- **复制仓库地址**：仓库主页的 https 链接（git 自动把 `git@host:owner/repo.git` / `ssh://` / `git://` 规范化为 `https://host/owner/repo`，去掉 `.git` 后缀）。
- **复制文件 / 文件夹地址**：指向当前项的浏览链接。git 按当前分支拼出 `blob`（文件）/ `tree`（文件夹）路径，适配 GitHub、GitLab（`/-/blob`）、Bitbucket（`/src`）等；svn 直接取 `svn info` 的仓库 URL。
- **在浏览器中打开**：用系统默认浏览器打开该项的远程地址。

只读远端 URL，不会访问网络；不在仓库中或没有远端时只显示原因提示。展开子菜单时按需解析并短期缓存，不影响列表加载速度。

## 发送到 Agent

侧栏文件夹、搜索结果行、目录浏览条目与变更行的右键菜单都带「发送到 Agent」子菜单，自动识别本机可用 Agent：

- **桌面端任务深链**：首批接入 **WorkBuddy** 与 **WorkBuddy AI**（按此顺序），选中的文件 / 文件夹以附件形式加入 Agent 的新任务输入框，同时把所在目录 / 文件夹预填为工作目录；加入后不会自动发送消息，等待用户在 Agent 里输入指示词。需要对应桌面端已安装并启动过一次（已注册 `workbuddy://` / `workbuddy-ai://` 协议）。
- **桌面 Agent 应用**：自动识别本机安装的 **Paseo**、**T3 Code**、**Orca**（`%LOCALAPPDATA%\Programs` 下的安装目录或已注册的 `t3code://` / `orca://` 协议），选中后以选中项所在目录（单项文件夹、文件父目录或多选公共父目录）作为项目打开：Paseo 用 `--open-project` 打开项目；T3 Code 通过应用自带的 `t3` CLI（`t3 app <目录>`）在桌面端打开项目；Orca 先确保应用运行，再注册 Git 仓库 / 文件夹工作区，并把选中的文件作为标签页打开（最后聚焦）。不支持把磁盘根目录或跨盘项目作为同一项目发送。
- **全局命令行 Agent 识别**：自动探测 `PATH` 以及 npm / pnpm / Yarn / bun / scoop / cargo / winget / Chocolatey / Python Scripts / `%LOCALAPPDATA%\Programs` 等全局位置，支持 Claude Code、Codex、CodeBuddy Code、DeepSeek Harness、Gemini CLI、Qwen Code、OpenCode、GitHub Copilot CLI、Cursor Agent、Aider、Amp、Goose、Crush、Cline、Factory Droid、Kiro CLI、iFlow CLI、Kilo Code、Codebuff、Continue CLI、OpenHands、Auggie、Plandex 等常见 Agent CLI。选中后在**底部内置终端**里以公共工作目录直接启动，并把选中路径作为初始提示（`{prompt}`）或文件参数（`{paths}`）传入；子菜单只列出已探测到的命令行 Agent。
- **Node 版本自动适配**：npm 安装的 Agent 在启动前会读取其 `engines.node` 要求，自动从本机已安装的 Node 中挑选兼容版本（支持 mise / fnm / nvm-windows / Volta / asdf / 系统安装 / PATH）；遇到 mise 等版本管理器的 shim 时会直接定位到提供该命令的 Node 版本目录，普通全局 shim 则把兼容 Node 前置到本次终端会话的 `PATH`。只对本次启动生效，不修改全局版本配置；本机没有满足要求的 Node 时会明确提示所需版本与可用版本。
- **自定义 Agent**：在「设置 → Agent」里可查看全局识别结果、重新检测，并新增任意自定义 Agent：`cli` 类型填写命令与参数模板（支持 `{paths}` `{prompt}` `{cwd}`），`app` 类型直接启动桌面应用（同样支持参数模板，不占用终端标签），`url` 类型填写 URL 模板（支持 `{blocks}` `{cwd}` `{paths}` `{path}`），同样会出现在右键子菜单。
- 多选搜索结果或文件夹后右键可一次交给整组；不存在的路径会被拒绝并提示。

## 发送到 FolderZipReplacer

搜索结果行、目录浏览条目、右侧预览头部与变更行的右键菜单，对 `.zip` 文件额外提供「发送到 FolderZipReplacer」：

- 把选中的压缩包直接传入 **FolderZipReplacer** 的「替换压缩包」区（待发送 zip），无需再手动拖入或选择；之后在 FolderZipReplacer 里选择本机目标文件夹或局域网远端文件夹即可执行替换。
- FolderZipReplacer 已在运行时，新调用会把 zip 转交给已有窗口并置前，不会重复开窗或重复提权；首次启动仍由 FolderZipReplacer 自行请求管理员权限。
- FolderZipReplacer 默认按 `PATH` 与 `%USERPROFILE%\Documents\dev\FolderZipReplacer\FolderZipReplacer.exe` 自动探测，也可在「设置 → 打开程序」里手动指定可执行文件路径。

## 开发

```sh
nsh run      # 开发运行（Win32 窗口，热更新 TSX）
nsh check    # cargo check + tsc 类型检查
nsh test     # Rust 单测 + 无头 UI 测试
nsh build    # 打包 TSX 与 Rust 字节码
```

> **nsh 版本必须 ≥ 0.8.0。** 低版本在窗口模型 v2 下会把 OLE 拖放目标只注册到隐藏宿主窗口，导致拖拽绑定完全没反应。
> 升级：`nsh update`（拉不动时手动下载 `nsh-windows-x86_64.zip` 覆盖 `%LOCALAPPDATA%\nsh`），并同步提升扩展 crate 的 `nsh-core` 依赖。

运行所需依赖见上方「安装」。

## 本地打包

在项目根目录依次执行：

```sh
nsh check                                                              # 类型检查（可选）
nsh build --release                                                    # 打包 TSX 与 Rust 字节码（压缩 + 去调试信息）
nsh package --target windows -o dist --app-version 0.2.0 --build 2     # 生成可分发产物
```

- `--app-version` / `--build` 需与 `nsh.json` 的 `version` / `build` 保持一致。
- `nsh package` 从预构建 runtime 打包，不重新编译 Rust；首次构建 release runner 约需 15 分钟，后续增量很快。
- Windows 安装包由 `nsh package` 自动调用 [Inno Setup 6](https://jrsoftware.org/isinfo.php) 的 `ISCC.exe` 编译 `dist/Valise.iss` 生成。需本机已安装（默认 `%LOCALAPPDATA%\Programs\Inno Setup 6\ISCC.exe`）；未安装时只产出目录与 zip，不含 `setup.exe`。

产物（均在 `dist/`）：

| 文件 | 说明 |
|---|---|
| `Valise-setup.exe` | 图形安装程序（Inno Setup） |
| `Valise.zip` | 解压即用（含 `Valise.exe` 与同级 `nsh/`） |
| `Valise-<version>-windows-x86_64.zip` | 自更新包，供 `latest.json` 引用 |
| `Valise/Valise.exe` | 已嵌入应用图标的运行时 |
| `Valise/nsh/icon.ico` | 托盘通知图标 |
| `Valise.iss` | Inno Setup 脚本（可手动 `ISCC.exe Valise.iss` 重新编译安装包） |
| `.nsh-updater.json` | 本地更新元数据 |

仅做验证、不需要安装包时可省掉 `--app-version` / `--build`：

```sh
nsh package --target windows -o dist
```

发布到 GitHub Release 的完整流程（含 `nsh update-manifest` 与 `gh release` 上传）见上方「发布与自动更新」及 `.github/workflows/release.yml`。

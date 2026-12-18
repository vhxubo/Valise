//! 跨 Bridge 传递的数据模型。
//!
//! 这些结构同时被 serde（`config.json`）和 `JsObject`（TSX 侧类型）使用：
//! Rust 字段是 snake_case，`serde` 与 `JsObject` 都按 camelCase 出现在 JSON / TS 里。

use nsh_core::prelude::*;
use serde::{Deserialize, Serialize};

/// 一个被固定的文件夹。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct FolderEntry {
    /// 稳定 id（配置里唯一）。
    pub id: String,
    /// 展示名，可重命名，默认取文件夹名。
    pub name: String,
    /// 侧栏展示用的别名（可为空）。空时侧栏回退到 `name`，其它界面始终用 `name`。
    #[serde(default)]
    pub alias: String,
    /// 规范化后的绝对路径。
    pub path: String,
    /// 绑定时间（Unix 秒）。
    #[serde(default)]
    pub added_at: u64,
    /// 该路径此刻是否存在（每次读取配置时刷新，不落盘）。
    #[serde(default, skip)]
    pub exists: bool,
    /// 仓库类型 / 项目类型徽标：`git` / `svn` / `ws` / `npm` / `cargo` … 空（普通文件夹）。
    #[serde(default)]
    pub repo_kind: String,
    /// 识别依据（`git 仓库` / `package.json` / `工作区：pnpm-workspace.yaml`），展示用。
    #[serde(default)]
    pub reason: String,
    /// 相对被发现根节点的层级深度（0 = 用户加入的那个文件夹）。
    #[serde(default)]
    pub depth: u32,
    /// 服务端父节点的相对展示路径（空 = 顶层）。仅用于层级展示。
    #[serde(default)]
    pub parent_rel: String,
}

/// 一次「加入文件夹」时发现的一个项目 / 仓库节点（层级树的一个节点）。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct RepoNode {
    /// 树内临时 id（稳定，按路径生成，用于勾选态）。
    pub id: String,
    /// 目录名（展示用）。
    pub name: String,
    /// 徽标文案：`git` / `svn` / `ws` / `npm` / `cargo` …
    pub kind: String,
    /// 识别依据（展示在副标题，说明「为什么这里被认成一个项目」）。
    pub reason: String,
    /// 仓库根目录的绝对路径。
    pub path: String,
    /// 相对本次加入的根路径（如 `apps/api`，根为 `.`）。
    pub rel: String,
    /// 层级深度（0 = 本次加入的文件夹本身即仓库）。
    pub depth: u32,
    /// 子节点（更深一层的嵌套仓库）。
    pub children: Vec<RepoNode>,
}

/// 一次「加入文件夹」的仓库发现结果。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct RepoDiscovery {
    /// 按输入顺序排列的发现树。
    pub trees: Vec<RepoNode>,
    /// 实际发现的仓库节点总数。
    pub repo_count: usize,
    /// 不是有效目录、无法扫描的输入路径。
    pub invalid: Vec<String>,
    /// 扫描时跳过（排除）的目录数量。
    pub skipped: usize,
    /// 是否因触达深度 / 数量上限而提前停止。
    pub truncated: bool,
}

/// 分组：一组固定文件夹。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct Group {
    /// 稳定 id。
    pub id: String,
    /// 分组名。
    pub name: String,
    /// 组内文件夹，按展示顺序。
    pub folders: Vec<FolderEntry>,
}

/// 搜索与打开的全局设置。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// `fd.exe` 的显式路径，空则自动检测。
    pub fd_path: String,
    /// `rg.exe` 的显式路径，空则自动检测。
    pub rg_path: String,
    /// `winc.exe` 的显式路径，空则自动探测标准安装位置 / PATH。
    pub winc_path: String,
    /// `FolderZipReplacer.exe` 的显式路径，空则自动探测 PATH / `%USERPROFILE%\Documents\dev\FolderZipReplacer`。
    pub folder_zip_replacer_path: String,
    /// 双击 / 右键「打开」文件用谁：`winc` = 用 winc.exe，`default` = 系统关联程序。
    pub open_with: String,
    /// 用 winc 打开时是否每次都给一个全新窗口（`-n` 新进程 + 关掉 winc 的标签恢复）。
    /// `false` 时退回旧行为：把文件作为新标签交给已在运行的窗口。
    pub winc_fresh: bool,
    /// 递归时跳过的目录名（`fd -E` / `rg -g '!…'`）。
    pub exclude_dirs: Vec<String>,
    /// `rg --max-filesize` 的上限，单位 MB。
    pub max_file_size_mb: u32,
    /// 允许「管理员打开」的后缀白名单（不带点）。
    pub admin_extensions: Vec<String>,
    /// 单次搜索的结果上限。
    pub max_results: u32,
    /// 单个文件最多取多少条匹配行。
    pub max_matches_per_file: u32,
    /// 是否遵守 `.gitignore` 等忽略文件（默认否，结果更可预期）。
    pub respect_ignore: bool,
    /// 是否跟随符号链接 / junction。
    pub follow_symlinks: bool,
    /// 启动时默认打开的模式：`vcs`（变更工作区）/ `files`（文件名）/ `text`（文本）。
    pub default_mode: String,
    /// 结果列表默认展示方式：`flat`（平铺）/ `tree`（树状）。
    pub default_view: String,
    /// 内置终端使用的 shell：`auto` = 按 PowerShell 7 → PowerShell → cmd 顺序自动探测；
    /// `pwsh7` / `powershell` / `cmd` = 强制指定；`custom` = 用 `terminal_shell_path`。
    /// 指定的 shell 找不到时按上面的顺序回退，不会让终端打不开。
    pub terminal_shell: String,
    /// `terminal_shell = "custom"` 时的可执行文件完整路径（留空则回退自动探测）。
    pub terminal_shell_path: String,
}

fn strings(items: &[&str]) -> Vec<String> {
    items.iter().map(|s| s.to_string()).collect()
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            fd_path: String::new(),
            rg_path: String::new(),
            winc_path: String::new(),
            folder_zip_replacer_path: String::new(),
            open_with: "winc".into(),
            winc_fresh: true,
            exclude_dirs: vec![
                ".git".into(),
                "node_modules".into(),
                "target".into(),
                ".svn".into(),
                ".hg".into(),
                "dist".into(),
                "build".into(),
                ".next".into(),
                ".venv".into(),
                "__pycache__".into(),
            ],
            max_file_size_mb: 2,
            admin_extensions: strings(&["exe", "ps1", "bat", "cmd", "msi"]),
            max_results: 500,
            max_matches_per_file: 5,
            respect_ignore: false,
            follow_symlinks: false,
            default_mode: "vcs".into(),
            default_view: "flat".into(),
            terminal_shell: "auto".into(),
            terminal_shell_path: String::new(),
        }
    }
}

/// 一条自定义右键菜单项。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomMenu {
    /// 稳定 id。
    pub id: String,
    /// 菜单上显示的名字。
    pub label: String,
    /// 适用对象：`file`（搜索结果项）、`folder`（固定文件夹项）、`group`（分组项）。
    pub target: String,
    /// 生效后缀白名单，空表示不限（仅 `file` 有意义）。
    pub extensions: Vec<String>,
    /// 命令模板，支持 `{file}` `{file_q}` `{dir}` `{dir_q}` `{name}` `{ext}` `{group}` `{folder}` `{line}`。
    pub template: String,
    /// 执行方式：`powershell`（普通窗口）、`elevated`（UAC 提权）、`shell`（cmd，静默）。
    pub mode: String,
    /// 是否启用。
    pub enabled: bool,
}

impl Default for CustomMenu {
    fn default() -> Self {
        CustomMenu {
            id: String::new(),
            label: String::new(),
            target: "file".into(),
            extensions: Vec::new(),
            template: String::new(),
            mode: "powershell".into(),
            enabled: true,
        }
    }
}

/// 一个可接收选中文件 / 文件夹的 Agent（右键「发送到 Agent」）。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct AgentInfo {
    /// 稳定 id：内置为 `workbuddy` / `workbuddy-ai` / `claude-code` …；自定义为 `custom:<id>`。
    pub id: String,
    /// 菜单展示名。
    pub name: String,
    /// 调用方式：`protocol`（任务深链）/ `cli`（命令行 Agent，在底部终端启动）/ `app`（桌面 Agent 应用）/ `url`（自定义 URL 模板）。
    pub kind: String,
    /// 调起用的 URL 协议（`workbuddy` / `workbuddy-ai`；cli 为空）。
    pub scheme: String,
    /// 解析到的可执行文件 / 命令（cli），其余为空。
    pub command: String,
    /// 本机是否可用（协议已注册 / 可执行文件找到 / 自定义模板有效）。
    pub installed: bool,
    /// 状态说明（安装位置、命令路径或未检测到的提示）。
    pub detail: String,
    /// 是否来自配置里的自定义 Agent。
    pub custom: bool,
}

/// 自定义 Agent：把选中文件 / 文件夹交给任意通用 Agent 调用。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct CustomAgent {
    /// 配置内唯一 id（列表里以 `custom:<id>` 暴露）。
    pub id: String,
    /// 菜单展示名。
    pub name: String,
    /// 调用方式：`cli`（在底部终端启动命令行 Agent）、`app`（直接启动桌面应用）或 `url`（URL 模板交给系统协议打开）。
    pub kind: String,
    /// cli：可执行文件名或完整路径；app：应用可执行文件；url：URL 模板（支持 `{blocks}` `{cwd}` `{paths}` `{path}`）。
    pub command: String,
    /// cli / app 参数模板（支持 `{paths}` `{prompt}` `{cwd}`，按空白拆分，引号内保留整体）。
    pub args: String,
    /// 是否启用。
    pub enabled: bool,
}

impl Default for CustomAgent {
    fn default() -> Self {
        CustomAgent {
            id: String::new(),
            name: String::new(),
            kind: "cli".into(),
            command: String::new(),
            args: "{prompt}".into(),
            enabled: true,
        }
    }
}

/// 「发送到 Agent」的执行结果：要么已唤起桌面端（`url`），要么已在底部终端启动会话（`terminal`）。
#[derive(Debug, Clone, JsObject)]
pub struct AgentLaunch {
    /// 是否成功。
    pub ok: bool,
    /// 给用户看的说明。
    pub message: String,
    /// 实际执行的命令 / URL（展示用）。
    pub command: String,
    /// `url`（已唤起桌面端/自定义模板）、`terminal`（底部终端会话）或 `desktop`（已交给桌面应用）。
    pub mode: String,
    /// 终端标签标题（terminal 模式）。
    pub title: String,
    /// 终端工作目录（terminal 模式）。
    pub cwd: String,
    /// 已创建的终端会话 id（terminal 模式非空）。
    pub terminal_id: String,
    /// 初始列数。
    pub cols: u32,
    /// 初始行数。
    pub rows: u32,
    /// 终端标签上的程序名（如 `Claude Code`）。
    pub shell_name: String,
}

/// 应用配置，落盘在 `%LOCALAPPDATA%\Valise\config.json`。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase", default)]
pub struct Config {
    /// 配置结构版本。
    pub version: u32,
    /// 所有分组，至少有一个「默认」组。
    pub groups: Vec<Group>,
    /// 当前生效（参与搜索）的分组 id。
    pub active_groups: Vec<String>,
    /// 搜索与打开设置。
    pub settings: Settings,
    /// 自定义右键菜单。
    pub menus: Vec<CustomMenu>,
    /// 自定义 Agent（右键「发送到 Agent」里追加）。
    pub agents: Vec<CustomAgent>,
}

impl Default for Config {
    fn default() -> Self {
        Config {
            version: 1,
            groups: vec![Group {
                id: "default".into(),
                name: "默认".into(),
                folders: Vec::new(),
            }],
            active_groups: vec!["default".into()],
            settings: Settings::default(),
            menus: default_menus(),
            agents: Vec::new(),
        }
    }
}

fn default_menus() -> Vec<CustomMenu> {
    vec![
        CustomMenu {
            id: "m-vscode".into(),
            label: "用 VS Code 打开".into(),
            target: "file".into(),
            extensions: Vec::new(),
            template: "code --reuse-window -g \"{file}:{line}\"".into(),
            mode: "shell".into(),
            enabled: false,
        },
        CustomMenu {
            id: "m-notepad".into(),
            label: "用记事本打开".into(),
            target: "file".into(),
            extensions: vec!["txt".into(), "log".into(), "md".into(), "json".into()],
            template: "notepad.exe \"{file}\"".into(),
            mode: "shell".into(),
            enabled: true,
        },
    ]
}

/// 系统「选择文件夹」对话框的结果。
#[derive(Debug, Clone, JsObject)]
pub struct FolderPickResult {
    /// 用户是否取消了对话框（取消时 `paths` 为空）。
    pub cancelled: bool,
    /// 选中的文件夹绝对路径（已规范化、按 Windows 规则去重）。
    pub paths: Vec<String>,
}

/// 拖入绑定的结果：成功的、重复的、无效的。
#[derive(Debug, Clone, JsObject)]
pub struct AddOutcome {
    /// 绑定后的完整配置。
    pub config: Config,
    /// 新加入的路径。
    pub added: Vec<String>,
    /// 已在组内（或已存在于目标组）而跳过的路径。
    pub duplicates: Vec<String>,
    /// 不是有效目录 / 无法规范化而拒绝的路径。
    pub invalid: Vec<String>,
    /// 本次绑定到的分组名。
    pub group_name: String,
}

/// 一个工具的检测结果。
#[derive(Debug, Clone, JsObject)]
pub struct ToolInfo {
    /// 工具名（`fd` / `rg`）。
    pub name: String,
    /// 解析到的可执行文件路径，未找到为空。
    pub path: String,
    /// `--version` 的第一行。
    pub version: String,
    /// 是否可用。
    pub available: bool,
    /// 未安装时的安装/配置提示。
    pub hint: String,
}

/// 内置终端 shell 的探测 / 选择结果（设置面板展示用）。
#[derive(Debug, Clone, JsObject)]
pub struct ShellInfo {
    /// 展示名：`PowerShell 7` / `Windows PowerShell` / `命令提示符` / 自定义程序名。
    pub name: String,
    /// 可执行文件绝对路径，未找到为空。
    pub path: String,
    /// 版本文本（PowerShell 7 为 `7.6.11` 这样），未知为空。
    pub version: String,
    /// 是否可用。
    pub available: bool,
    /// 补充说明（来源 / 未找到原因 / 回退说明）。
    pub note: String,
}

/// 工具链与环境状态。
#[derive(Debug, Clone, JsObject)]
pub struct ToolStatus {
    /// fd 的检测结果。
    pub fd: ToolInfo,
    /// rg 的检测结果。
    pub rg: ToolInfo,
    /// winc 的检测结果。
    pub winc: ToolInfo,
    /// FolderZipReplacer 的检测结果（右键 .zip → 发送到 FolderZipReplacer）。
    pub folder_zip_replacer: ToolInfo,
    /// 本地探测到的最新版 PowerShell 7（与当前配置无关，仅用于展示）。
    pub pwsh7: ShellInfo,
    /// 按当前配置最终选用的内置终端 shell。
    pub shell: ShellInfo,
    /// 配置文件绝对路径。
    pub config_path: String,
    /// 配置文件所在目录。
    pub config_dir: String,
}

/// 参与搜索的一个根目录（固定文件夹 + 它所属的分组）。
#[derive(Debug, Clone, JsObject)]
pub struct RootInfo {
    /// 所属分组 id。
    pub group_id: String,
    /// 所属分组名。
    pub group_name: String,
    /// 固定文件夹的展示名。
    pub folder_name: String,
    /// 固定文件夹的绝对路径。
    pub path: String,
}

/// 一条文件名搜索结果。
#[derive(Debug, Clone, JsObject)]
pub struct FileHit {
    /// 文件绝对路径。
    pub path: String,
    /// 文件名。
    pub name: String,
    /// 相对根目录的父目录（展示用）。
    pub relative_dir: String,
    /// 所属分组 id。
    pub group_id: String,
    /// 所属分组名。
    pub group_name: String,
    /// 命中的固定文件夹路径。
    pub root_path: String,
    /// 固定文件夹展示名。
    pub root_name: String,
    /// 小写后缀（不带点）。
    pub ext: String,
    /// 字节数。
    pub size: u64,
    /// 修改时间（Unix 秒）。
    pub modified: u64,
}

/// 一条文本搜索结果。
#[derive(Debug, Clone, JsObject)]
pub struct TextHit {
    /// 文件绝对路径。
    pub path: String,
    /// 文件名。
    pub name: String,
    /// 相对根目录的父目录（展示用）。
    pub relative_dir: String,
    /// 所属分组 id。
    pub group_id: String,
    /// 所属分组名。
    pub group_name: String,
    /// 命中的固定文件夹路径。
    pub root_path: String,
    /// 固定文件夹展示名。
    pub root_name: String,
    /// 小写后缀（不带点）。
    pub ext: String,
    /// 行号（从 1 开始）。
    pub line: u32,
    /// 列号（从 1 开始）。
    pub column: u32,
    /// 匹配行内容（已裁掉过长前缀）。
    pub text: String,
}

/// 文件名搜索的结果集。
#[derive(Debug, Clone, JsObject)]
pub struct FileSearchResult {
    /// 命中项。
    pub hits: Vec<FileHit>,
    /// 本次实际搜索的根目录。
    pub roots: Vec<RootInfo>,
    /// 耗时（毫秒）。
    pub elapsed_ms: u64,
    /// 是否因结果上限被截断。
    pub truncated: bool,
    /// 运行期的非致命告警（某个根目录不存在等）。
    pub warnings: Vec<String>,
    /// 实际执行的命令行（便于排查）。
    pub command: String,
    /// 本次查询词。
    pub query: String,
}

/// 文本搜索的结果集。
#[derive(Debug, Clone, JsObject)]
pub struct TextSearchResult {
    /// 命中项。
    pub hits: Vec<TextHit>,
    /// 本次实际搜索的根目录。
    pub roots: Vec<RootInfo>,
    /// 耗时（毫秒）。
    pub elapsed_ms: u64,
    /// 是否因结果上限被截断。
    pub truncated: bool,
    /// 运行期的非致命告警。
    pub warnings: Vec<String>,
    /// 实际执行的命令行。
    pub command: String,
    /// 本次查询词。
    pub query: String,
    /// 因超过大小上限被跳过的文件数。
    pub skipped_large: u32,
}

/// 单个文件的文本替换统计。
#[derive(Debug, Clone, JsObject)]
pub struct ReplaceFileHit {
    /// 文件绝对路径。
    pub path: String,
    /// 文件名。
    pub name: String,
    /// 该文件中的命中次数。
    pub count: u32,
}

/// 文本替换结果；`dry_run` 为 true 时只统计不写盘。
#[derive(Debug, Clone, JsObject)]
pub struct ReplaceResult {
    /// 是否为预检（未修改任何文件）。
    pub dry_run: bool,
    /// 实际被修改的文件数（预检时恒为 0）。
    pub files_changed: u32,
    /// 替换的总处数（预检时为预计替换数）。
    pub replacements: u32,
    /// 命中文件与各自次数（按路径排序）。
    pub files: Vec<ReplaceFileHit>,
    /// 运行期的非致命告警（跳过非 UTF-8 / 读写失败等）。
    pub warnings: Vec<String>,
    /// 耗时（毫秒）。
    pub elapsed_ms: u64,
}

/// 一次「打开 / 执行」的结果。
#[derive(Debug, Clone, JsObject)]
pub struct ActionOutcome {
    /// 是否成功。
    pub ok: bool,
    /// 给用户看的说明。
    pub message: String,
    /// 实际执行的命令（PowerShell 脚本或命令行）。
    pub command: String,
}

/// 本次变更扫描涉及的一个版本库（绑定的根目录 + 实际版本库根）。
#[derive(Debug, Clone, JsObject)]
pub struct VcsRepoInfo {
    /// `git` / `svn`。
    pub kind: String,
    /// 绑定的固定文件夹路径。
    pub root_path: String,
    /// 版本库根目录（git 顶层 / svn 工作副本根）。
    pub repo_root: String,
    /// 所属分组 id。
    pub group_id: String,
    /// 所属分组名。
    pub group_name: String,
    /// 固定文件夹展示名。
    pub root_name: String,
}

/// 一个本地路径解析出的远程仓库浏览地址。
/// 由 `remote_link` 填充：git 用 remote URL + 分支拼出平台链接；svn 直接用 `svn info` 的 URL。
#[derive(Debug, Clone, Serialize, Deserialize, JsObject)]
#[serde(rename_all = "camelCase")]
pub struct RemoteLinkInfo {
    /// 是否成功解析出远程地址（失败时其余字段为空，`message` 给出原因）。
    pub available: bool,
    /// 仓库主页的浏览地址（`https://host/owner/repo` / svn 仓库根 URL）。
    pub repo_url: String,
    /// 该文件 / 文件夹对应的远程地址（git: blob / tree 链接；svn: 该项 URL）。
    pub target_url: String,
    /// 当前分支（git）；svn 为空。
    pub branch: String,
    /// 平台标识：`github` / `gitlab` / `bitbucket` / `generic` / `svn`。
    pub provider: String,
    /// 原始远端地址（`git remote get-url` 的结果；svn 为该项 URL）。
    pub raw_remote: String,
    /// 不可用时的原因 / 提示。
    pub message: String,
}

/// 一条文件变更（工作区状态里的一个文件，或某次提交 / 修订改动的一个文件）。
#[derive(Debug, Clone, JsObject)]
pub struct VcsChange {
    /// 文件绝对路径（按绑定的根目录拼出；已删除的文件同样给出原路径）。
    pub path: String,
    /// 文件名。
    pub name: String,
    /// 相对绑定根目录的展示路径（反斜杠分隔）。
    pub relative_path: String,
    /// 重命名 / 复制前的相对路径（没有为空）。
    pub old_relative_path: String,
    /// 重命名 / 复制前的绝对路径（没有为空，供 diff 取旧路径）。
    pub old_path: String,
    /// 小写后缀（不带点）。
    pub ext: String,
    /// 归一化状态码：`M` 修改 / `A` 新增 / `D` 删除 / `R` 重命名 / `C` 复制 /
    /// `?` 未跟踪 / `U` 冲突 / `!` 缺失 …
    pub status: String,
    /// 状态中文说明（修改 / 新增 / 删除 / 重命名 / 未跟踪 / 冲突 …）。
    pub status_text: String,
    /// git 暂存区状态位（porcelain `XY` 的 X，`?` / 空格原样保留；svn 为空串）。
    pub index_status: String,
    /// git 工作区状态位（porcelain `XY` 的 Y，`?` / 空格原样保留；svn 为空串）。
    pub worktree_status: String,
    /// 所属分组 id。
    pub group_id: String,
    /// 所属分组名。
    pub group_name: String,
    /// 命中的固定文件夹路径。
    pub root_path: String,
    /// 固定文件夹展示名。
    pub root_name: String,
    /// `git` / `svn`。
    pub repo_kind: String,
    /// 版本库根目录。
    pub repo_root: String,
    /// 所属提交 / 修订号（工作区变更为空串）。
    pub commit_id: String,
}

/// 工作区编辑状态（`git status` / `svn status`）的结果集。
#[derive(Debug, Clone, JsObject)]
pub struct VcsStatusResult {
    /// 有改动的文件。
    pub changes: Vec<VcsChange>,
    /// 本次扫描到的版本库。
    pub repos: Vec<VcsRepoInfo>,
    /// 耗时（毫秒）。
    pub elapsed_ms: u64,
    /// 非致命告警（非版本库目录、命令失败等）。
    pub warnings: Vec<String>,
    /// 实际执行的命令行（便于排查）。
    pub command: String,
}

/// 一条提交（git commit / svn revision）及其改动的文件。
#[derive(Debug, Clone, JsObject)]
pub struct VcsCommit {
    /// 完整 hash（git）或修订号（svn）。
    pub id: String,
    /// 短 hash 或修订号（展示用）。
    pub short_id: String,
    /// 作者。
    pub author: String,
    /// 提交时间（Unix 秒）。
    pub timestamp: i64,
    /// 提交说明（git 取标题行，svn 取完整消息）。
    pub message: String,
    /// 该次提交改动的文件。
    pub files: Vec<VcsChange>,
}

/// 历史修改记录的结果集。
#[derive(Debug, Clone, JsObject)]
pub struct VcsHistoryResult {
    /// 提交列表（新的在前）。
    pub commits: Vec<VcsCommit>,
    /// 本次扫描到的版本库。
    pub repos: Vec<VcsRepoInfo>,
    /// 耗时（毫秒）。
    pub elapsed_ms: u64,
    /// 非致命告警。
    pub warnings: Vec<String>,
    /// 实际执行的命令行。
    pub command: String,
    /// 是否因单次提交的文件数上限被截断。
    pub truncated: bool,
}

/// 目录预览里的一个条目。
#[derive(Debug, Clone, JsObject)]
pub struct DirEntry {
    /// 文件名 / 目录名。
    pub name: String,
    /// 绝对路径。
    pub path: String,
    /// 是否为目录。
    pub is_dir: bool,
    /// 字节数（目录为 0）。
    pub size: u64,
    /// 修改时间（Unix 秒）。
    pub modified: u64,
    /// 小写后缀（不带点；目录为空串）。
    pub ext: String,
}

/// 单个文件的预览结果（单击搜索结果后右侧展示）。
#[derive(Debug, Clone, JsObject)]
pub struct FilePreview {
    /// 文件绝对路径。
    pub path: String,
    /// 文件名。
    pub name: String,
    /// 小写后缀（不带点）。
    pub ext: String,
    /// 字节数。
    pub size: u64,
    /// 修改时间（Unix 秒）。
    pub modified: u64,
    /// 预览类型：`text` 文本 / `image` 图片 / `binary` 二进制 / `empty` 空文件 /
    /// `missing` 不存在或无法读取 / `directory` 文件夹。
    pub kind: String,
    /// 编辑器语言提示（后缀或文件名）。
    pub language: String,
    /// 文本内容（仅 `kind = "text"` 时有值，换行已统一为 `\n`）。
    pub text: String,
    /// 文本是否因字节数 / 行数上限被截断。
    pub truncated: bool,
    /// `text` 里显示的行数。
    pub lines: u32,
    /// 图片的 `data:` URL（仅 `kind = "image"` 且未超过大小上限时有值）。
    pub data_url: String,
    /// 补充说明（空文件 / 二进制 / 截断 / 读取失败原因）。
    pub message: String,
    /// 目录预览的条目列表（仅 `kind = "directory"` 时有值，最多 500 项：目录优先、按名称不区分大小写排序）。
    pub entries: Vec<DirEntry>,
}

/// 单个文件的 diff 结果。
#[derive(Debug, Clone, JsObject)]
pub struct VcsDiffResult {
    /// unified diff 文本（已裁掉过长内容）。
    pub text: String,
    /// 是否为二进制文件（无法以文本 diff 展示）。
    pub binary: bool,
    /// 是否没有任何差异（例如仅属性变化、重命名未改内容等）。
    pub empty: bool,
    /// 是否因过长被截断。
    pub truncated: bool,
    /// 补充说明（空 diff 的原因、错误提示等）。
    pub message: String,
    /// 实际执行的命令行。
    pub command: String,
}

/// 打开终端会话的结果：会话 id 与实际初始工作目录、初始网格尺寸。
#[derive(Debug, Clone, JsObject)]
pub struct TerminalOpen {
    /// 会话 id（后续写入 / 读取 / 调整尺寸 / 关闭都带上它）。
    pub id: String,
    /// 实际使用的工作目录（传入路径不存在时会回退）。
    pub cwd: String,
    /// 初始列数。
    pub cols: u32,
    /// 初始行数。
    pub rows: u32,
    /// 实际启动的 shell 展示名（如 `PowerShell 7`）。
    pub shell_name: String,
}

/// 终端屏幕上一段同一样式的文本。
#[derive(Debug, Clone, JsObject)]
pub struct TerminalRun {
    /// 文本内容。
    pub text: String,
    /// 前景色（CSS 十六进制颜色）。
    pub fg: String,
    /// 背景色（CSS 十六进制颜色）。
    pub bg: String,
    /// 是否加粗。
    pub bold: bool,
    /// 是否斜体。
    pub italic: bool,
    /// 是否带下划线。
    pub underline: bool,
}

/// 终端屏幕的一行：按样式切成若干片段。
#[derive(Debug, Clone, JsObject)]
pub struct TerminalLine {
    /// 该行的样式片段（空行没有片段）。
    pub runs: Vec<TerminalRun>,
}

/// 一次目录压缩的实时进度（UI 轮询读取）。
#[derive(Debug, Clone, JsObject)]
pub struct ZipProgress {
    /// 本次任务的标识；与当前任务不符时 UI 应忽略。
    pub job_id: String,
    /// 阶段：`scan`（扫描中）/ `zip`（压缩中）/ `done`（成功）/ `error`（失败）。
    pub phase: String,
    /// 已写入的文件数。
    pub done: u32,
    /// 文件总数（扫描完成前为 0）。
    pub total: u32,
    /// 当前正在写入的文件名（相对目录）。
    pub current: String,
    /// 结束时的提示（进行中为空）。
    pub message: String,
    /// 是否成功结束（进行中为 false）。
    pub ok: bool,
}

/// 一次轮询读到的终端屏幕快照。
#[derive(Debug, Clone, JsObject)]
pub struct TerminalSnapshot {
    /// 屏幕版本号；`since` 与之相同时 `lines` 为空。
    pub version: u64,
    /// 列数。
    pub cols: u32,
    /// 行数。
    pub rows: u32,
    /// 光标所在列（从 0 开始，按终端单元格计：宽字符占两格）。
    pub cursor_x: u32,
    /// 光标所在行（从 0 开始）。
    pub cursor_y: u32,
    /// 光标在其所在行的显示字符下标（从 0 开始；宽字符只算一个字符，
    /// 光标落在宽字符续格时归到它的首字符）。TSX 据此把光标画进文本流，
    /// 不再用「列号 × 固定字宽」绝对定位，避免中文光标前出现空白。
    pub cursor_char: u32,
    /// 光标是否显示。
    pub cursor_visible: bool,
    /// 整屏各行（仅在版本变化时返回）。
    pub lines: Vec<TerminalLine>,
    /// 终端进程是否仍在运行。
    pub alive: bool,
}

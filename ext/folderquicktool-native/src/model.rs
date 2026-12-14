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
    /// 双击 / 右键「打开」文件用谁：`winc` = 用 winc.exe，`default` = 系统关联程序。
    pub open_with: String,
    /// 用 winc 打开时是否每次都给一个全新窗口（`-n` 新进程 + 关掉 winc 的标签恢复）。
    /// `false` 时退回旧行为：把文件作为新标签交给已在运行的窗口。
    pub winc_fresh: bool,
    /// 递归时跳过的目录名（`fd -E` / `rg -g '!…'`）。
    pub exclude_dirs: Vec<String>,
    /// `rg --max-filesize` 的上限，单位 MB。
    pub max_file_size_mb: u32,
    /// 文本搜索的文件后缀白名单（不带点）。
    pub text_extensions: Vec<String>,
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
            text_extensions: strings(&[
                "txt", "md", "markdown", "log", "json", "jsonc", "yaml", "yml", "toml", "ini",
                "cfg", "conf", "xml", "csv", "tsv", "rs", "ts", "tsx", "js", "jsx", "mjs", "cjs",
                "py", "go", "java", "kt", "c", "h", "cc", "cpp", "hpp", "cs", "php", "rb", "sh",
                "bash", "ps1", "psm1", "bat", "cmd", "sql", "html", "htm", "css", "scss", "vue",
                "svelte", "gradle", "properties", "dockerfile", "gitignore", "env",
            ]),
            admin_extensions: strings(&["exe", "ps1", "bat", "cmd", "msi"]),
            max_results: 500,
            max_matches_per_file: 5,
            respect_ignore: false,
            follow_symlinks: false,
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

/// 应用配置，落盘在 `%LOCALAPPDATA%\FolderQuickTool\config.json`。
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

/// 工具链与环境状态。
#[derive(Debug, Clone, JsObject)]
pub struct ToolStatus {
    /// fd 的检测结果。
    pub fd: ToolInfo,
    /// rg 的检测结果。
    pub rg: ToolInfo,
    /// winc 的检测结果。
    pub winc: ToolInfo,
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

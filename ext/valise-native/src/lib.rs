//! Valise 的 Rust 侧：Bridge 层 + 本地系统 / 搜索实现。
//!
//! 分层：
//! * `model`   —— 跨 Bridge 的数据模型（serde + JsObject）；
//! * `config`  —— `%LOCALAPPDATA%\Valise\config.json` 的读写与分组维护；
//! * `paths`   —— 拖入路径的规范化、去重、后缀处理；
//! * `search`  —— `fd`（文件名）与 `rg`（文本）的调用与结果解析；
//! * `repos`   —— 加入文件夹时递归发现 git / svn 仓库（含嵌套）并按层级组织；
//! * `preview` —— 单文件预览：文本解码 / 截断、图片 data URL、二进制与缺失状态；
//! * `vcs`     —— git / svn 的工作区状态、最近提交改动的文件列表与单文件 diff；
//! * `shell`   —— PowerShell 打开 / 管理员提权 / 打开所在目录 / 复制路径；
//! * `archive` —— 目录压缩为 zip（包内不套目录名）；
//! * `agents`  —— 右键「发送到 Agent」：全局探测本机桌面 / 命令行 Agent，并支持自定义 Agent；
//! * `node_runtime` —— 命令行 Agent 的 Node 版本解析：定位兼容的 Node 运行时（mise / fnm / nvm / Volta …）；
//! * `menu`    —— 自定义右键菜单的占位符替换与执行；
//! * `sysproc` —— 子进程封装（隐藏控制台窗口、捕获输出）；
//! * `tools`   —— `fd.exe` / `rg.exe` 的定位与版本探测；
//! * `winc`    —— 让 winc 每次打开都是全新窗口（新进程 + 关掉标签恢复）。
//!
//! 对外只有 `Valise` 一个模块，TSX 通过 `Valise.*` 调用；所有耗时操作都跑在
//! `blocking` 的后台线程上，不阻塞 UI 线程。

use nsh_core::prelude::*;

mod agents;
mod archive;
mod config;
mod menu;
mod model;
mod node_runtime;
mod paths;
mod picker;
mod preview;
mod remote;
mod replace;
mod repos;
mod search;
mod shell;
mod sysproc;
mod terminal;
mod tools;
mod vcs;
mod winc;

pub use model::*;

/// 把本 crate 的导出注册进 TSX（`import { Valise } from "valise-native"`）。
#[native_module("valise-native")]
fn native(registry: &mut Registry) {
    registry.module::<Valise>();
}

/// Valise 的 Bridge 层。
#[module]
pub struct Valise;

/// 按搜索范围收集根目录：优先选中文件夹，否则取生效分组；为空时报可读错误。
fn scoped_roots(
    cfg: &Config,
    group_ids: &[String],
    folder_ids: &[String],
) -> Result<Vec<RootInfo>, String> {
    let roots = if folder_ids.is_empty() {
        config::collect_roots(cfg, group_ids)
    } else {
        config::collect_selected_roots(cfg, folder_ids)
    };
    if roots.is_empty() {
        return Err("当前搜索范围内还没有固定文件夹，先拖入一个文件夹试试。".into());
    }
    Ok(roots)
}

/// 把同步的阻塞逻辑放到后台线程跑，再把 `JoinError` 折成给用户看的消息。
async fn off<T, F>(f: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    match blocking(f).await {
        Ok(result) => result,
        Err(err) => Err(format!("后台任务失败：{err}")),
    }
}

#[module]
impl Valise {
    /// 读取配置（不存在时创建默认配置并落盘）。
    pub async fn load_config() -> Result<Config, String> {
        off(config::load).await
    }

    /// 绑定一批路径到指定分组：规范化、校验目录、全局去重，成功后立即落盘。
    pub async fn add_folders(
        raw_paths: Vec<String>,
        group_id: String,
    ) -> Result<AddOutcome, String> {
        off(move || config::add_folders(raw_paths, &group_id)).await
    }

    /// 扫描一批路径，递归发现其中的 git / svn 仓库（含最底层嵌套仓库）。
    /// 不写配置，只返回层级树供 UI 展示并让用户选择要绑定哪几级。
    pub async fn discover_repos(raw_paths: Vec<String>) -> Result<RepoDiscovery, String> {
        off(move || {
            let cfg = config::load()?;
            Ok(repos::discover(raw_paths, &cfg.settings.exclude_dirs))
        })
        .await
    }

    /// 把选中的仓库节点绑定到指定分组（保留 git/svn 类型与层级元数据）。
    pub async fn add_repos(
        nodes: Vec<RepoNode>,
        group_id: String,
    ) -> Result<AddOutcome, String> {
        off(move || config::add_repos(nodes, &group_id)).await
    }

    /// 打开系统「选择文件夹」对话框（Windows 原生、支持多选），返回选中的绝对路径；
    /// 取消时 `cancelled = true`、`paths` 为空。`initial_dir` 为空或不存在时用系统默认位置。
    pub async fn pick_folders(initial_dir: String) -> Result<FolderPickResult, String> {
        off(move || picker::pick_folders(&initial_dir, "选择文件夹")).await
    }

    /// 删除一个固定文件夹。
    pub async fn remove_folder(folder_id: String) -> Result<Config, String> {
        off(move || config::remove_folder(&folder_id)).await
    }

    /// 重命名固定文件夹的展示名。
    pub async fn rename_folder(folder_id: String, name: String) -> Result<Config, String> {
        off(move || config::rename_folder(&folder_id, &name)).await
    }

    /// 设置固定文件夹的侧栏别名（空字符串清除）。
    pub async fn set_folder_alias(folder_id: String, alias: String) -> Result<Config, String> {
        off(move || config::set_folder_alias(&folder_id, &alias)).await
    }

    /// 把固定文件夹移动到另一个分组。
    pub async fn move_folder(folder_id: String, group_id: String) -> Result<Config, String> {
        off(move || config::move_folder(&folder_id, &group_id)).await
    }

    /// 调整一个分组内固定文件夹的展示顺序（`folder_ids` 为该组全部 id 的新顺序）。
    pub async fn reorder_folders(group_id: String, folder_ids: Vec<String>) -> Result<Config, String> {
        off(move || config::reorder_folders(&group_id, folder_ids)).await
    }

    /// 新建分组。
    pub async fn create_group(name: String) -> Result<Config, String> {
        off(move || config::create_group(&name)).await
    }

    /// 重命名分组。
    pub async fn rename_group(group_id: String, name: String) -> Result<Config, String> {
        off(move || config::rename_group(&group_id, &name)).await
    }

    /// 删除分组（组内固定文件夹一并移除）。
    pub async fn delete_group(group_id: String) -> Result<Config, String> {
        off(move || config::delete_group(&group_id)).await
    }

    /// 设置生效分组（传空数组表示全部组）。
    pub async fn set_active_groups(group_ids: Vec<String>) -> Result<Config, String> {
        off(move || config::set_active_groups(group_ids)).await
    }

    /// 覆盖写入搜索 / 打开设置。
    pub async fn update_settings(settings: Settings) -> Result<Config, String> {
        off(move || config::update_settings(settings)).await
    }

    /// 覆盖写入自定义右键菜单。
    pub async fn save_menus(menus: Vec<CustomMenu>) -> Result<Config, String> {
        off(move || config::save_menus(menus)).await
    }

    /// 检测 `fd` / `rg` 是否可用，以及配置文件的真实位置。
    pub async fn detect_tools() -> Result<ToolStatus, String> {
        off(|| {
            let cfg = config::load()?;
            Ok(tools::detect(&cfg.settings))
        })
        .await
    }

    /// 文件名搜索（`fd`）。`folder_ids` 非空时只搜这些选中的固定文件夹，
    /// 否则按 `group_ids`（生效分组）搜。
    pub async fn search_files(
        query: String,
        group_ids: Vec<String>,
        folder_ids: Vec<String>,
    ) -> Result<FileSearchResult, String> {
        off(move || {
            let cfg = config::load()?;
            let roots = if folder_ids.is_empty() {
                config::collect_roots(&cfg, &group_ids)
            } else {
                config::collect_selected_roots(&cfg, &folder_ids)
            };
            if roots.is_empty() {
                return Err("当前搜索范围内还没有固定文件夹，先拖入一个文件夹试试。".into());
            }
            search::search_files(&cfg.settings, &roots, &query)
        })
        .await
    }

    /// 列出范围内最近修改的文件（按修改时间从新到旧，最多 `limit` 条）。
    /// 始终排除 ignore 文件（.gitignore / .ignore / svn 忽略项）与 `exclude_dirs`。
    /// `folder_ids` 非空时只看这些选中的固定文件夹，否则按 `group_ids`（生效分组）。
    pub async fn recent_files(
        group_ids: Vec<String>,
        folder_ids: Vec<String>,
        limit: u32,
    ) -> Result<FileSearchResult, String> {
        off(move || {
            let cfg = config::load()?;
            let roots = if folder_ids.is_empty() {
                config::collect_roots(&cfg, &group_ids)
            } else {
                config::collect_selected_roots(&cfg, &folder_ids)
            };
            if roots.is_empty() {
                return Err("当前搜索范围内还没有固定文件夹，先拖入一个文件夹试试。".into());
            }
            search::recent_files(&cfg.settings, &roots, limit)
        })
        .await
    }

    /// 文本内容搜索（`rg`），返回文件路径、分组、行号与匹配行。
    /// `folder_ids` 非空时只搜这些选中的固定文件夹。
    pub async fn search_text(
        query: String,
        group_ids: Vec<String>,
        folder_ids: Vec<String>,
    ) -> Result<TextSearchResult, String> {
        off(move || {
            let cfg = config::load()?;
            let roots = if folder_ids.is_empty() {
                config::collect_roots(&cfg, &group_ids)
            } else {
                config::collect_selected_roots(&cfg, &folder_ids)
            };
            if roots.is_empty() {
                return Err("当前搜索范围内还没有固定文件夹，先拖入一个文件夹试试。".into());
            }
            search::search_text(&cfg.settings, &roots, &query)
        })
        .await
    }

    /// 在当前搜索范围内按字面量把 `query` 替换为 `replacement`；`dry_run = true`
    /// 只统计命中文件与次数、不写盘。过滤规则与文本搜索（rg）一致。
    pub async fn replace_text(
        query: String,
        replacement: String,
        group_ids: Vec<String>,
        folder_ids: Vec<String>,
        dry_run: bool,
    ) -> Result<ReplaceResult, String> {
        off(move || {
            let cfg = config::load()?;
            let roots = scoped_roots(&cfg, &group_ids, &folder_ids)?;
            replace::replace_text(&cfg.settings, &roots, &query, &replacement, dry_run)
        })
        .await
    }

    /// 读取单个文件的预览内容（单击搜索结果时调用）：文本截断后返回正文，小图转 data URL，
    /// 二进制 / 空文件 / 不存在返回对应状态与提示，不抛错。
    pub async fn preview_file(path: String) -> Result<FilePreview, String> {
        off(move || Ok(preview::preview(&path))).await
    }

    /// 读取工作区编辑状态（`git status` / `svn status`）：哪些文件有未提交的修改。
    /// `folder_ids` 非空时只扫描这些选中的固定文件夹，否则按 `group_ids`（生效分组）。
    pub async fn vcs_status(
        group_ids: Vec<String>,
        folder_ids: Vec<String>,
    ) -> Result<VcsStatusResult, String> {
        off(move || {
            let cfg = config::load()?;
            let roots = scoped_roots(&cfg, &group_ids, &folder_ids)?;
            Ok(vcs::worktree_status(&roots))
        })
        .await
    }

    /// 读取最近若干次提交 / 修订改动了哪些文件（新的在前）。
    /// `limit` 为最多取多少条提交（1..=200）。
    pub async fn vcs_history(
        group_ids: Vec<String>,
        folder_ids: Vec<String>,
        limit: u32,
    ) -> Result<VcsHistoryResult, String> {
        off(move || {
            let cfg = config::load()?;
            let roots = scoped_roots(&cfg, &group_ids, &folder_ids)?;
            Ok(vcs::history(&roots, limit))
        })
        .await
    }

    /// 取单个文件的 diff：`scope = "worktree"` 看工作区改动，`scope = "commit"`
    /// 看某次提交（`commit_id`）里的改动；未跟踪文件会合成一份新增 diff。
    pub async fn vcs_diff(
        repo_kind: String,
        repo_root: String,
        path: String,
        scope: String,
        commit_id: String,
        old_path: String,
    ) -> Result<VcsDiffResult, String> {
        off(move || vcs::diff(&repo_kind, &repo_root, &path, &scope, &commit_id, &old_path)).await
    }

    /// 同目录重命名文件 / 文件夹：非法字符、已存在、越界路径会被拒绝；返回新绝对路径。
    pub async fn rename_path(path: String, new_name: String) -> Result<String, String> {
        off(move || paths::rename_path(&path, &new_name)).await
    }

    /// 把文件 / 文件夹移到系统回收站（Windows `SHFileOperationW`，可撤销）。
    pub async fn delete_to_trash(path: String) -> Result<ActionOutcome, String> {
        off(move || shell::delete_to_trash(&path)).await
    }

    /// 把目录内容压缩成 zip，zip 放在目录同级；包内是目录里的内容，不套一层目录名。
    /// `zip_name` 为纯文件名（由 UI 按本地时间拼好），同名冲突时后端自动加序号；
    /// `job_id` 用于 UI 轮询进度。
    pub async fn zip_directory(
        path: String,
        zip_name: String,
        job_id: String,
    ) -> Result<ActionOutcome, String> {
        off(move || archive::zip_directory(&path, &zip_name, &job_id)).await
    }

    /// 读取一次压缩进度。UI 轮询时传入发起时的 `job_id`，不匹配则返回空进度。
    pub async fn zip_progress(job_id: String) -> Result<ZipProgress, String> {
        Ok(archive::progress(&job_id))
    }

    /// 暂存 / 添加到版本库：git `add`；svn `add`。
    pub async fn vcs_stage(
        repo_kind: String,
        repo_root: String,
        path: String,
    ) -> Result<ActionOutcome, String> {
        off(move || vcs::stage(&repo_kind, &repo_root, &path)).await
    }

    /// 取消暂存（仅 git）：`restore --staged`，旧版退回 `reset HEAD`。
    pub async fn vcs_unstage(
        repo_kind: String,
        repo_root: String,
        path: String,
    ) -> Result<ActionOutcome, String> {
        off(move || vcs::unstage(&repo_kind, &repo_root, &path)).await
    }

    /// 丢弃更改 / 还原 / 从版本库删除：git `restore --worktree`；svn `revert` 或 `delete`。
    pub async fn vcs_discard(
        repo_kind: String,
        repo_root: String,
        path: String,
        old_path: String,
        action: String,
    ) -> Result<ActionOutcome, String> {
        off(move || vcs::discard(&repo_kind, &repo_root, &path, &old_path, &action)).await
    }

    /// 提交选定文件（`paths` 非空）或 git 暂存区（`paths` 为空），支持 git 与 svn；
    /// 返回短提交 id（git）或 `r<修订号>`（svn）。
    pub async fn vcs_commit(
        repo_kind: String,
        repo_root: String,
        message: String,
        paths: Vec<String>,
    ) -> Result<String, String> {
        off(move || vcs::commit(&repo_kind, &repo_root, &message, &paths)).await
    }

    /// 把本地提交推送到远端（仅 git；svn 提交即上传，调用会返回提示）。
    pub async fn vcs_push(
        repo_kind: String,
        repo_root: String,
    ) -> Result<ActionOutcome, String> {
        off(move || vcs::push(&repo_kind, &repo_root)).await
    }

    /// 把一个本地文件 / 文件夹路径解析为远程仓库浏览地址：仓库主页 + 该项的
    /// blob / tree（git）或 URL（svn）链接，供「复制远程地址 / 浏览器打开」使用。
    /// 不在仓库中或没有远端时返回 `available = false` 并带原因。
    pub async fn remote_link(path: String, is_dir: bool) -> Result<RemoteLinkInfo, String> {
        off(move || Ok(remote::remote_link(&path, is_dir))).await
    }

    /// 用系统默认浏览器打开一个 URL（https / http 等协议）。
    pub async fn open_url(url: String) -> Result<ActionOutcome, String> {
        off(move || match shell::open_url(&url) {
            Ok(()) => Ok(ActionOutcome {
                ok: true,
                message: format!("已在浏览器中打开：{url}"),
                command: format!("ShellExecute(open) {url}"),
            }),
            Err(e) => Ok(ActionOutcome {
                ok: false,
                message: e,
                command: format!("ShellExecute(open) {url}"),
            }),
        })
        .await
    }

    /// 按配置打开文件（winc / 系统默认程序），文件夹交给资源管理器。
    pub async fn open_path(path: String) -> Result<ActionOutcome, String> {
        off(move || {
            let cfg = config::load()?;
            shell::open_path(&cfg.settings, &path)
        })
        .await
    }

    /// 一次打开多个路径（结果列表多选）：winc 走同一条命令一次打开成多个标签
    /// （新窗口 / 已有窗口由 `wincFresh` 决定），默认程序逐个打开；目录交给资源管理器。
    pub async fn open_paths(paths: Vec<String>) -> Result<ActionOutcome, String> {
        off(move || {
            let cfg = config::load()?;
            shell::open_paths(&cfg.settings, &paths)
        })
        .await
    }

    /// 在 PowerShell 中打开（工作目录设为文件所在目录）。
    pub async fn open_in_powershell(path: String) -> Result<ActionOutcome, String> {
        off(move || shell::open_in_powershell(&path)).await
    }

    /// 以管理员身份打开（仅可执行 / 脚本后缀，白名单外直接拦截）。
    pub async fn open_elevated(path: String) -> Result<ActionOutcome, String> {
        off(move || {
            let cfg = config::load()?;
            shell::open_elevated(&cfg.settings, &path)
        })
        .await
    }

    /// 强制用系统默认关联程序打开（忽略「打开程序」设置；文件夹交给资源管理器）。
    pub async fn open_with_default(path: String) -> Result<ActionOutcome, String> {
        off(move || shell::open_with_default(&path)).await
    }

    /// 强制用 winc 打开（忽略「打开程序」设置；文件和文件夹都交给 winc）。
    pub async fn open_with_winc(path: String) -> Result<ActionOutcome, String> {
        off(move || {
            let cfg = config::load()?;
            shell::open_with_winc(&cfg.settings, &path)
        })
        .await
    }

    /// 用 FolderZipReplacer 打开选中的 .zip：把压缩包传入它的「替换压缩包」区（待发送 zip）。
    pub async fn open_in_folder_zip_replacer(path: String) -> Result<ActionOutcome, String> {
        off(move || {
            let cfg = config::load()?;
            shell::open_in_folder_zip_replacer(&cfg.settings, &path)
        })
        .await
    }

    /// 在独立的命令提示符窗口打开路径所在目录（文件取父目录）。
    pub async fn open_in_cmd(path: String) -> Result<ActionOutcome, String> {
        off(move || shell::open_in_cmd(&path)).await
    }

    /// 打开系统「打开方式」选择对话框（仅文件）。
    pub async fn open_with_dialog(path: String) -> Result<ActionOutcome, String> {
        off(move || shell::open_with_dialog(&path)).await
    }

    /// 打开文件 / 文件夹的系统「属性」对话框。
    pub async fn show_properties(path: String) -> Result<ActionOutcome, String> {
        off(move || shell::show_properties(&path)).await
    }

    /// 把一批文件 / 文件夹放入系统剪贴板（`CF_HDROP`，可直接粘贴到资源管理器）。
    pub async fn copy_files_to_clipboard(paths: Vec<String>) -> Result<ActionOutcome, String> {
        off(move || shell::copy_files_to_clipboard(&paths)).await
    }

    /// 打开所在目录（文件则选中它）。
    pub async fn reveal(path: String) -> Result<ActionOutcome, String> {
        off(move || shell::reveal(&path)).await
    }

    /// 复制路径到剪贴板。
    pub async fn copy_path(path: String) -> Result<ActionOutcome, String> {
        off(move || shell::copy_path(&path)).await
    }

    /// 打开一个内置真实终端会话（每个底部标签一个），以文件夹路径为工作目录。
    /// 具体用哪个 shell 由「设置 → 终端」决定：默认按 PowerShell 7 → PowerShell → cmd 自动探测。
    pub async fn terminal_open(cwd: String, cols: u32, rows: u32) -> Result<TerminalOpen, String> {
        off(move || {
            let cfg = config::load()?;
            let shell = tools::terminal_shell(&cfg.settings);
            terminal::open(&cwd, cols, rows, &shell)
        })
        .await
    }

    /// 往终端输入管道写入原始输入（键盘转成的字节 / 控制序列）。
    pub async fn terminal_write(id: String, data: String) -> Result<(), String> {
        terminal::write(&id, &data)
    }

    /// 同步伪控制台与屏幕模拟器的尺寸。
    pub async fn terminal_resize(id: String, cols: u32, rows: u32) -> Result<(), String> {
        terminal::resize(&id, cols, rows)
    }

    /// 轮询读取终端屏幕快照：`since` 与当前版本相同时只回报状态。
    pub async fn terminal_read(id: String, since: u64) -> Result<TerminalSnapshot, String> {
        terminal::read(&id, since)
    }

    /// 关闭指定会话并结束其进程树。
    pub async fn terminal_close(id: String) -> Result<(), String> {
        off(move || terminal::close(&id)).await
    }

    /// 列出右键「发送到 Agent」可用的 Agent：WorkBuddy / WorkBuddy AI、全局探测到的命令行
    /// Agent 以及配置里的自定义 Agent（含本机是否可用）。
    pub async fn list_agents() -> Result<Vec<AgentInfo>, String> {
        off(|| Ok(agents::list())).await
    }

    /// 覆盖写入自定义 Agent 列表。
    pub async fn save_agents(agents: Vec<CustomAgent>) -> Result<Config, String> {
        off(move || config::save_agents(agents)).await
    }

    /// 把选中的文件 / 文件夹交给指定 Agent：WorkBuddy 等走深链，Paseo / T3 Code / Orca 等桌面应用
    /// 交给各自客户端入口，命令行 Agent 在底部终端启动。
    pub async fn send_to_agent(
        agent_id: String,
        paths: Vec<String>,
    ) -> Result<AgentLaunch, String> {
        off(move || agents::send(&agent_id, &paths)).await
    }

    /// 执行一条自定义右键菜单项。
    pub async fn run_menu(
        menu_id: String,
        target_kind: String,
        path: String,
        group_name: String,
        folder_name: String,
        line: u32,
    ) -> Result<ActionOutcome, String> {
        off(move || {
            let cfg = config::load()?;
            let menu = cfg
                .menus
                .iter()
                .find(|m| m.id == menu_id)
                .ok_or_else(|| "找不到该自定义菜单".to_string())?;
            let target = menu::Target {
                kind: target_kind,
                path,
                group_name,
                folder_name,
                line,
            };
            menu::run(&cfg.settings, menu, &target)
        })
        .await
    }
}

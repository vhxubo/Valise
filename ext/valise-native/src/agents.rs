//! 右键「发送到 Agent」：把选中的文件 / 文件夹交给本机任意可用 Agent。
//!
//! 三类调用方式：
//! * 桌面端任务深链（`protocol`）：WorkBuddy（`workbuddy://`）与 WorkBuddy AI（`workbuddy-ai://`），
//!   共用 `{scheme}://task?action=start&promptContentBlocks=<JSON>&cwd=<目录>`，
//!   `promptContentBlocks` 是 `resource_link` 内容块数组（`mentionType` 为 `file` / `folder`），
//!   渲染端调用 `conversations.prepareInput` 放进新会话输入框，等用户输入指示词；
//! * 命令行 Agent（`cli`）：全局探测本机 PATH、npm / pnpm / bun / scoop / cargo / winget /
//!   Python Scripts / `%LOCALAPPDATA%\Programs` 等位置里的常见 Agent CLI，在底部内置终端里
//!   以公共工作目录直接启动，并把选中路径作为初始提示（`{prompt}`）或文件参数（`{paths}`）传入；
//! * 自定义 Agent（`custom`）：配置里可添加任意 `cli` 命令模板或 `url` 深链模板。

use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};

use serde_json::{json, Value};

use crate::config;
use crate::model::*;
use crate::node_runtime;
use crate::paths;
use crate::shell;
use crate::sysproc;
use crate::terminal;

/// 一次最多加入多少项（与 WorkBuddy 渲染端 `promptContentBlocks` 的上限一致）。
pub const MAX_ATTACHMENTS: usize = 50;
/// 深链长度保护：Windows 协议拉起最终走命令行，过长会被截断。
const MAX_URL_LEN: usize = 12_000;
/// 自定义 Agent 在列表 / 调用时使用的 id 前缀，避免与内置 id 冲突。
const CUSTOM_PREFIX: &str = "custom:";

/// 内置 Agent 的调用定义。
enum LaunchDef {
    /// 桌面端任务深链。
    Protocol {
        scheme: &'static str,
        /// `%LOCALAPPDATA%\Programs` 下的默认安装目录名。
        install_dir: &'static str,
        /// 安装目录里的启动器 exe。
        exe_name: &'static str,
    },
    /// 命令行 Agent（在底部终端启动）。
    Cli {
        /// 可执行文件名（按顺序探测，支持别名）。
        commands: &'static [&'static str],
        /// 参数模板：`{prompt}` 单条初始提示、`{paths}` 展开成多个路径参数、`{cwd}` 工作目录。
        args: &'static [&'static str],
        /// 未检测到时的安装提示。
        hint: &'static str,
    },
}

struct AgentDef {
    id: &'static str,
    name: &'static str,
    launch: LaunchDef,
}

const fn cli(
    id: &'static str,
    name: &'static str,
    commands: &'static [&'static str],
    args: &'static [&'static str],
    hint: &'static str,
) -> AgentDef {
    AgentDef {
        id,
        name,
        launch: LaunchDef::Cli {
            commands,
            args,
            hint,
        },
    }
}

/// 内置 Agent 目录。顺序即右键子菜单顺序：WorkBuddy → WorkBuddy AI → 已安装的命令行 Agent
/// （未安装的排在后面，仅在设置里展示）。
const BUILTIN_AGENTS: &[AgentDef] = &[
    AgentDef {
        id: "workbuddy",
        name: "WorkBuddy",
        launch: LaunchDef::Protocol {
            scheme: "workbuddy",
            install_dir: "WorkBuddy",
            exe_name: "WorkBuddy.exe",
        },
    },
    AgentDef {
        id: "workbuddy-ai",
        name: "WorkBuddy AI",
        launch: LaunchDef::Protocol {
            scheme: "workbuddy-ai",
            install_dir: "WorkBuddyAI",
            exe_name: "WorkBuddyAI.exe",
        },
    },
    cli(
        "claude-code",
        "Claude Code",
        &["claude"],
        &["{prompt}"],
        "可运行 npm install -g @anthropic-ai/claude-code 安装",
    ),
    cli(
        "codex",
        "Codex",
        &["codex"],
        &["{prompt}"],
        "可运行 npm install -g @openai/codex 安装",
    ),
    cli(
        "gemini-cli",
        "Gemini CLI",
        &["gemini"],
        &["-i", "{prompt}"],
        "可运行 npm install -g @google/gemini-cli 安装",
    ),
    cli(
        "qwen-code",
        "Qwen Code",
        &["qwen"],
        &["-i", "{prompt}"],
        "可运行 npm install -g @qwen-code/qwen-code 安装",
    ),
    cli(
        "opencode",
        "OpenCode",
        &["opencode"],
        &[],
        "可运行 npm install -g opencode-ai 安装",
    ),
    cli(
        "github-copilot",
        "GitHub Copilot CLI",
        &["copilot"],
        &[],
        "可运行 npm install -g @github/copilot 安装",
    ),
    cli(
        "cursor-agent",
        "Cursor Agent",
        &["cursor-agent"],
        &["{prompt}"],
        "可安装 Cursor CLI（cursor-agent）后重试",
    ),
    cli(
        "aider",
        "Aider",
        &["aider"],
        &["{paths}"],
        "可运行 pip install aider-chat 安装",
    ),
    cli(
        "amp",
        "Amp",
        &["amp"],
        &["{prompt}"],
        "可运行 npm install -g @sourcegraph/amp 安装",
    ),
    cli(
        "goose",
        "Goose",
        &["goose"],
        &["session"],
        "可安装 Goose CLI 后重试",
    ),
    cli(
        "crush",
        "Crush",
        &["crush"],
        &[],
        "可运行 npm install -g @charmland/crush 安装",
    ),
    cli(
        "cline",
        "Cline",
        &["cline"],
        &[],
        "可运行 npm install -g cline 安装",
    ),
    cli(
        "droid",
        "Factory Droid",
        &["droid"],
        &[],
        "可安装 Factory Droid CLI 后重试",
    ),
    cli(
        "kiro-cli",
        "Kiro CLI",
        &["kiro-cli"],
        &["chat"],
        "可安装 Kiro CLI 后重试",
    ),
    cli(
        "iflow",
        "iFlow CLI",
        &["iflow"],
        &["-i", "{prompt}"],
        "可运行 npm install -g @iflow-ai/iflow-cli 安装",
    ),
    cli(
        "kilocode",
        "Kilo Code",
        &["kilocode"],
        &[],
        "可运行 npm install -g @kilocode/cli 安装",
    ),
    cli(
        "codebuff",
        "Codebuff",
        &["codebuff"],
        &["{prompt}"],
        "可运行 npm install -g codebuff 安装",
    ),
    cli(
        "continue-cli",
        "Continue CLI",
        &["cn"],
        &[],
        "可运行 npm install -g @continuedev/cli 安装",
    ),
    cli(
        "openhands",
        "OpenHands",
        &["openhands"],
        &[],
        "可安装 OpenHands CLI 后重试",
    ),
    cli(
        "auggie",
        "Auggie",
        &["auggie"],
        &["{prompt}"],
        "可运行 npm install -g @augmentcode/auggie 安装",
    ),
    cli(
        "plandex",
        "Plandex",
        &["plandex"],
        &[],
        "可安装 Plandex 后重试",
    ),
];

/// 一个待加入 Agent 的路径。
#[derive(Debug, Clone)]
pub struct AgentPath {
    pub path: String,
    pub is_dir: bool,
}

fn find_def(id: &str) -> Option<&'static AgentDef> {
    BUILTIN_AGENTS.iter().find(|a| a.id == id)
}

/// 列出内置 Agent 与配置里的自定义 Agent（含本机是否可用）。
///
/// 顺序：WorkBuddy → WorkBuddy AI → 已安装的命令行 Agent → 未安装的命令行 Agent → 自定义 Agent。
pub fn list() -> Vec<AgentInfo> {
    let cfg = config::load().unwrap_or_default();
    list_with(&cfg)
}

fn list_with(cfg: &Config) -> Vec<AgentInfo> {
    let detector = Detector::new();
    let node_installs = node_runtime::find_node_installs();
    let mut out: Vec<AgentInfo> = Vec::new();
    let mut cli_installed: Vec<AgentInfo> = Vec::new();
    let mut cli_missing: Vec<AgentInfo> = Vec::new();
    for def in BUILTIN_AGENTS {
        match &def.launch {
            LaunchDef::Protocol {
                scheme,
                install_dir,
                exe_name,
            } => out.push(info_for_protocol(
                def.id, def.name, scheme, install_dir, exe_name,
            )),
            LaunchDef::Cli { commands, hint, .. } => {
                let info = info_for_cli(
                    &detector,
                    &node_installs,
                    def.id,
                    def.name,
                    commands,
                    hint,
                );
                if info.installed {
                    cli_installed.push(info);
                } else {
                    cli_missing.push(info);
                }
            }
        }
    }
    out.extend(cli_installed);
    out.extend(cli_missing);
    for c in &cfg.agents {
        out.push(info_for_custom(&detector, &node_installs, c));
    }
    out
}

fn info_for_protocol(
    id: &str,
    name: &str,
    scheme: &str,
    install_dir: &str,
    exe_name: &str,
) -> AgentInfo {
    let exe = installed_exe(install_dir, exe_name);
    let registered = protocol_registered(scheme);
    let installed = exe.is_some() || registered;
    let detail = if let Some(path) = &exe {
        path.clone()
    } else if registered {
        format!("已注册 {scheme}:// 协议")
    } else {
        format!("未检测到 {name} 桌面端")
    };
    AgentInfo {
        id: id.into(),
        name: name.into(),
        kind: "protocol".into(),
        scheme: scheme.into(),
        command: String::new(),
        installed,
        detail,
        custom: false,
    }
}

fn info_for_cli(
    detector: &Detector,
    node_installs: &[node_runtime::NodeInstall],
    id: &str,
    name: &str,
    commands: &[&str],
    hint: &str,
) -> AgentInfo {
    let resolved = commands.iter().find_map(|c| detector.resolve(c));
    let installed = resolved.is_some();
    let mut command = resolved.clone().unwrap_or_default();
    let detail = match &resolved {
        Some(path) => {
            let target = node_runtime::resolve_launch_with(path, node_installs);
            command = target.program.clone();
            if target.node_version.is_empty() {
                target.program
            } else {
                format!("{} · Node {}", target.program, target.node_version)
            }
        }
        None => format!("未检测到 {} 命令（{hint}）", commands.join(" / ")),
    };
    AgentInfo {
        id: id.into(),
        name: name.into(),
        kind: "cli".into(),
        scheme: String::new(),
        command,
        installed,
        detail,
        custom: false,
    }
}

fn info_for_custom(
    detector: &Detector,
    node_installs: &[node_runtime::NodeInstall],
    c: &CustomAgent,
) -> AgentInfo {
    let id = format!("{CUSTOM_PREFIX}{}", c.id);
    let kind = normalize_kind(&c.kind);
    if !c.enabled {
        return AgentInfo {
            id,
            name: c.name.clone(),
            kind: kind.into(),
            scheme: String::new(),
            command: c.command.clone(),
            installed: false,
            detail: "已停用".into(),
            custom: true,
        };
    }
    if kind == "url" {
        let template = c.command.trim();
        let scheme = template
            .split("://")
            .next()
            .filter(|_| template.contains("://"))
            .unwrap_or("")
            .to_string();
        return AgentInfo {
            id,
            name: c.name.clone(),
            kind: "url".into(),
            scheme: scheme.clone(),
            command: template.to_string(),
            installed: !template.is_empty(),
            detail: if template.is_empty() {
                "URL 模板为空".into()
            } else if scheme.is_empty() {
                "自定义 URL 模板".into()
            } else {
                format!("自定义 URL 模板（{scheme}://…）")
            },
            custom: true,
        };
    }
    let resolved = detector.resolve(&c.command);
    let installed = resolved.is_some();
    let mut command = resolved.clone().unwrap_or_default();
    let detail = match &resolved {
        Some(path) => {
            let target = node_runtime::resolve_launch_with(path, node_installs);
            command = target.program.clone();
            if target.node_version.is_empty() {
                target.program
            } else {
                format!("{} · Node {}", target.program, target.node_version)
            }
        }
        None => format!("未找到命令：{}", c.command),
    };
    AgentInfo {
        id,
        name: c.name.clone(),
        kind: "cli".into(),
        scheme: String::new(),
        command,
        installed,
        detail,
        custom: true,
    }
}

fn normalize_kind(kind: &str) -> &'static str {
    if kind.trim().eq_ignore_ascii_case("url") {
        "url"
    } else {
        "cli"
    }
}

/// 默认安装目录下的启动器路径（存在才返回）。
fn installed_exe(install_dir: &str, exe_name: &str) -> Option<String> {
    let base = std::env::var_os("LOCALAPPDATA")?;
    let exe = PathBuf::from(base)
        .join("Programs")
        .join(install_dir)
        .join(exe_name);
    exe.is_file().then(|| exe.to_string_lossy().to_string())
}

/// 当前用户 / 系统是否注册了某个 URL 协议（`HKCR\<scheme>` 的物理位置）。
#[cfg(windows)]
fn protocol_registered(scheme: &str) -> bool {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RegCloseKey, RegOpenKeyExW,
    };

    let sub = format!("Software\\Classes\\{scheme}");
    let wide: Vec<u16> = OsStr::new(&sub)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let mut key: HKEY = std::ptr::null_mut();
        let rc = unsafe { RegOpenKeyExW(root, wide.as_ptr(), 0, KEY_READ, &mut key) };
        if rc == 0 {
            unsafe {
                RegCloseKey(key);
            }
            return true;
        }
    }
    false
}

#[cfg(not(windows))]
fn protocol_registered(_scheme: &str) -> bool {
    false
}

/// 全局命令探测器：汇总 PATH 与常见全局安装目录，按 PATHEXT 解析可执行文件。
struct Detector {
    dirs: Vec<PathBuf>,
    exts: Vec<String>,
}

impl Detector {
    fn new() -> Self {
        let mut dirs: Vec<PathBuf> = Vec::new();
        if let Some(path) = env::var_os("PATH") {
            for dir in env::split_paths(&path) {
                push_dir(&mut dirs, dir);
            }
        }
        if let Some(appdata) = env::var_os("APPDATA") {
            let base = PathBuf::from(appdata);
            push_dir(&mut dirs, base.join("npm"));
            push_dir(&mut dirs, base.join("Yarn").join("bin"));
            push_dir(&mut dirs, base.join("Python").join("Scripts"));
            push_python_scripts(&mut dirs, &base.join("Python"));
        }
        if let Some(local) = env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local);
            push_dir(&mut dirs, base.join("pnpm"));
            push_dir(&mut dirs, base.join("Yarn").join("bin"));
            push_dir(&mut dirs, base.join("Microsoft").join("WinGet").join("Links"));
            push_dir(&mut dirs, base.join("Microsoft").join("WindowsApps"));
            push_dir(&mut dirs, base.join("Programs").join("uv").join("bin"));
            push_python_scripts(&mut dirs, &base.join("Programs").join("Python"));
            // `%LOCALAPPDATA%\Programs` 下安装的桌面 / 命令行程序目录及其 bin 子目录。
            if let Ok(entries) = fs::read_dir(base.join("Programs")) {
                for entry in entries.flatten() {
                    let dir = entry.path();
                    if dir.is_dir() {
                        push_dir(&mut dirs, dir.join("bin"));
                        push_dir(&mut dirs, dir);
                    }
                }
            }
        }
        if let Some(home) = env::var_os("USERPROFILE") {
            let base = PathBuf::from(home);
            push_dir(&mut dirs, base.join(".local").join("bin"));
            push_dir(&mut dirs, base.join(".bun").join("bin"));
            push_dir(&mut dirs, base.join(".cargo").join("bin"));
            push_dir(&mut dirs, base.join("scoop").join("shims"));
            push_dir(&mut dirs, base.join(".plandex").join("bin"));
            push_dir(&mut dirs, base.join(".opencode").join("bin"));
            push_dir(&mut dirs, base.join(".kiro").join("bin"));
            push_dir(&mut dirs, base.join(".factory").join("bin"));
        }
        if let Some(pd) = env::var_os("ProgramData") {
            push_dir(&mut dirs, PathBuf::from(pd).join("chocolatey").join("bin"));
        }
        // 各 Node 版本管理器里安装的全局 Agent（即使当前激活的 Node 版本没装）。
        for dir in node_runtime::node_install_dirs() {
            push_dir(&mut dirs, dir.join("bin"));
            push_dir(&mut dirs, dir);
        }
        Detector {
            dirs,
            exts: path_exts(),
        }
    }

    /// 解析命令：显式路径直接校验；裸命令按全局目录顺序 + PATHEXT 查找。
    fn resolve(&self, command: &str) -> Option<String> {
        let cmd = command.trim().trim_matches('"');
        if cmd.is_empty() {
            return None;
        }
        let path = Path::new(cmd);
        if cmd.contains('\\') || cmd.contains('/') || cmd.contains(':') || path.is_absolute() {
            return find_executable(path, &self.exts);
        }
        for dir in &self.dirs {
            if let Some(found) = find_executable(&dir.join(cmd), &self.exts) {
                return Some(found);
            }
        }
        None
    }
}

/// 解析一个命令名（供测试与外部复用）。
#[cfg(test)]
fn resolve_command(command: &str) -> Option<String> {
    Detector::new().resolve(command)
}

fn push_dir(dirs: &mut Vec<PathBuf>, dir: PathBuf) {
    if dir.as_os_str().is_empty() {
        return;
    }
    let key = dir.to_string_lossy().to_ascii_lowercase();
    if dirs
        .iter()
        .any(|d| d.to_string_lossy().to_ascii_lowercase() == key)
    {
        return;
    }
    dirs.push(dir);
}

/// 扫描 Python 安装目录下的 `Scripts`（pip / uv 安装的 `aider` 等命令行工具）。
fn push_python_scripts(dirs: &mut Vec<PathBuf>, root: &Path) {
    if let Ok(entries) = fs::read_dir(root) {
        for entry in entries.flatten() {
            let dir = entry.path();
            if dir.is_dir() {
                push_dir(dirs, dir.join("Scripts"));
            }
        }
    }
}

fn path_exts() -> Vec<String> {
    let mut exts: Vec<String> = Vec::new();
    if let Ok(value) = env::var("PATHEXT") {
        for part in value.split(';') {
            let part = part.trim();
            if !part.is_empty() && !exts.iter().any(|e| e.eq_ignore_ascii_case(part)) {
                exts.push(part.to_string());
            }
        }
    }
    if exts.is_empty() {
        exts = [".COM", ".EXE", ".BAT", ".CMD"]
            .iter()
            .map(|s| s.to_string())
            .collect();
    }
    if !exts.iter().any(|e| e.eq_ignore_ascii_case(".PS1")) {
        exts.push(".PS1".into());
    }
    exts
}

fn find_executable(base: &Path, exts: &[String]) -> Option<String> {
    if base.extension().is_some() {
        return base.is_file().then(|| base.to_string_lossy().to_string());
    }
    for ext in exts {
        let mut name = base.as_os_str().to_os_string();
        name.push(ext);
        let candidate = PathBuf::from(name);
        if candidate.is_file() {
            return Some(candidate.to_string_lossy().to_string());
        }
    }
    base.is_file().then(|| base.to_string_lossy().to_string())
}

/// 把选中的文件 / 文件夹交给指定 Agent：桌面端走深链，命令行 Agent 在底部终端启动。
pub fn send(agent_id: &str, raw_paths: &[String]) -> Result<AgentLaunch, String> {
    let cfg = config::load().unwrap_or_default();
    let builtin = find_def(agent_id);
    let custom = agent_id
        .strip_prefix(CUSTOM_PREFIX)
        .and_then(|id| cfg.agents.iter().find(|a| a.id == id));
    if builtin.is_none() && custom.is_none() {
        return Err(format!("未知的 Agent：{agent_id}"));
    }
    let cleaned = clean_paths(raw_paths)?;
    let items: Vec<AgentPath> = cleaned
        .into_iter()
        .map(|path| AgentPath {
            is_dir: Path::new(&path).is_dir(),
            path,
        })
        .collect();

    if let Some(def) = builtin {
        return match &def.launch {
            LaunchDef::Protocol {
                scheme,
                install_dir,
                exe_name,
            } => {
                let info = info_for_protocol(def.id, def.name, scheme, install_dir, exe_name);
                if !info.installed {
                    return Err(format!(
                        "未检测到 {}。请先安装 {} 桌面端并启动一次。",
                        def.name, def.name
                    ));
                }
                let url = build_task_url(scheme, &items);
                if url.len() > MAX_URL_LEN {
                    return Err(format!(
                        "选中的项目过多或路径过长（深链 {} 字符），请减少选择后分批加入。",
                        url.len()
                    ));
                }
                launch_protocol(def.name, scheme, install_dir, exe_name, &url)?;
                let message = count_message(def.name, &items, "加入");
                Ok(url_launch(url, message))
            }
            LaunchDef::Cli {
                commands,
                args,
                hint,
            } => {
                let detector = Detector::new();
                let raw_program = commands
                    .iter()
                    .find_map(|c| detector.resolve(c))
                    .ok_or_else(|| format!("未检测到 {} 命令。{hint}", def.name))?;
                let target = node_runtime::resolve_launch(&raw_program);
                if !target.satisfied {
                    return Err(format!(
                        "{} 无法启动：{}。请安装或切换到满足要求的 Node 版本后重试。",
                        def.name, target.note
                    ));
                }
                let template: Vec<String> = args.iter().map(|s| s.to_string()).collect();
                launch_cli(
                    def.name,
                    &target.program,
                    &template,
                    &items,
                    target.path_prefix.as_deref(),
                )
            }
        };
    }
    send_custom(custom.expect("custom agent checked above"), &items)
}

fn send_custom(c: &CustomAgent, items: &[AgentPath]) -> Result<AgentLaunch, String> {
    if !c.enabled {
        return Err(format!("{} 已停用。", c.name));
    }
    if normalize_kind(&c.kind) == "url" {
        let url = build_custom_url(&c.command, items);
        if url.trim().is_empty() {
            return Err(format!("{} 的 URL 模板为空。", c.name));
        }
        if url.len() > MAX_URL_LEN {
            return Err(format!(
                "选中的项目过多或路径过长（URL {} 字符），请减少选择后分批加入。",
                url.len()
            ));
        }
        shell::open_url(&url).map_err(|e| format!("打开 {} 失败：{e}", c.name))?;
        return Ok(url_launch(url, format!("已发送到 {}", c.name)));
    }
    let detector = Detector::new();
    let raw_program = detector
        .resolve(&c.command)
        .ok_or_else(|| format!("未找到 {} 的命令：{}", c.name, c.command))?;
    let target = node_runtime::resolve_launch(&raw_program);
    if !target.satisfied {
        return Err(format!(
            "{} 无法启动：{}。请安装或切换到满足要求的 Node 版本后重试。",
            c.name, target.note
        ));
    }
    let template = split_template(&c.args);
    launch_cli(
        &c.name,
        &target.program,
        &template,
        items,
        target.path_prefix.as_deref(),
    )
}

fn launch_protocol(
    name: &str,
    scheme: &str,
    install_dir: &str,
    exe_name: &str,
    url: &str,
) -> Result<(), String> {
    let mut first_err: Option<String> = None;
    if protocol_registered(scheme) {
        match shell::open_url(url) {
            Ok(()) => return Ok(()),
            Err(err) => first_err = Some(err),
        }
    }
    if let Some(exe) = installed_exe(install_dir, exe_name) {
        sysproc::spawn_detached(&exe, &[url.to_string()])
            .map_err(|e| format!("启动 {name} 失败：{e}"))?;
        return Ok(());
    }
    Err(first_err.unwrap_or_else(|| {
        format!("无法唤起 {name}。请确认 {name} 桌面端已安装并启动过一次。")
    }))
}

fn url_launch(command: String, message: String) -> AgentLaunch {
    AgentLaunch {
        ok: true,
        message,
        command,
        mode: "url".into(),
        title: String::new(),
        cwd: String::new(),
        terminal_id: String::new(),
        cols: 0,
        rows: 0,
        shell_name: String::new(),
    }
}

fn count_message(name: &str, items: &[AgentPath], verb: &str) -> String {
    if items.len() == 1 {
        format!(
            "已把「{}」{verb} {name}，请输入指示词",
            paths::name_of(&items[0].path)
        )
    } else {
        format!("已把 {} 项{verb} {name}，请输入指示词", items.len())
    }
}

/// 命令行 Agent：在底部内置终端里以公共工作目录直接启动程序，并带上选中路径。
fn launch_cli(
    name: &str,
    program: &str,
    template: &[String],
    items: &[AgentPath],
    path_prefix: Option<&str>,
) -> Result<AgentLaunch, String> {
    let cwd = common_cwd(items).unwrap_or_else(|| {
        let first = &items[0];
        if first.is_dir {
            first.path.clone()
        } else {
            paths::parent_of(&first.path)
        }
    });
    let args = expand_args(template, items, &cwd);
    let opened = terminal::open_program(&cwd, 120, 30, program, &args, name, path_prefix)?;
    let count = items.len();
    let message = if count == 1 {
        format!(
            "已在底部终端启动 {}（{}）",
            name,
            paths::name_of(&items[0].path)
        )
    } else {
        format!("已在底部终端启动 {}（{count} 项）", name)
    };
    Ok(AgentLaunch {
        ok: true,
        message,
        command: display_command(program, &args),
        mode: "terminal".into(),
        title: name.to_string(),
        cwd: opened.cwd,
        terminal_id: opened.id,
        cols: opened.cols,
        rows: opened.rows,
        shell_name: opened.shell_name,
    })
}

/// 把参数模板拆成 token：空白分隔，单 / 双引号内保留整体。
fn split_template(template: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut chars = template.chars().peekable();
    while let Some(ch) = chars.next() {
        match quote {
            Some(q) => {
                if ch == q {
                    quote = None;
                } else if ch == '\\' && matches!(chars.peek(), Some('"') | Some('\'')) {
                    cur.push(chars.next().unwrap_or(ch));
                } else {
                    cur.push(ch);
                }
            }
            None => {
                if ch == '"' || ch == '\'' {
                    quote = Some(ch);
                } else if ch.is_whitespace() {
                    if !cur.is_empty() {
                        out.push(std::mem::take(&mut cur));
                    }
                } else {
                    cur.push(ch);
                }
            }
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// 初始提示：把选中路径包成一条单参数消息，避免多参数提示词被某些 CLI 当成多个位置参数。
fn prompt_for(items: &[AgentPath]) -> String {
    let quoted: Vec<String> = items
        .iter()
        .map(|i| format!("\"{}\"", i.path))
        .collect();
    format!("请查看以下文件：{}", quoted.join(" "))
}

/// 展开参数模板：`{paths}` 展开成多个路径参数；`{prompt}` / `{cwd}` 替换为对应文本。
fn expand_args<S: AsRef<str>>(template: &[S], items: &[AgentPath], cwd: &str) -> Vec<String> {
    let prompt = prompt_for(items);
    let all_paths = items
        .iter()
        .map(|i| i.path.as_str())
        .collect::<Vec<_>>()
        .join(" ");
    let mut out: Vec<String> = Vec::new();
    for raw in template {
        let token = raw.as_ref();
        if token == "{paths}" {
            out.extend(items.iter().map(|i| i.path.clone()));
            continue;
        }
        if token == "{prompt}" {
            out.push(prompt.clone());
            continue;
        }
        if token.contains('{') {
            let mut text = token.replace("{paths}", &all_paths);
            text = text.replace("{prompt}", &prompt);
            text = text.replace("{cwd}", cwd);
            out.push(text);
        } else {
            out.push(token.to_string());
        }
    }
    out
}

fn display_command(program: &str, args: &[String]) -> String {
    let mut out = if program.contains(' ') {
        format!("\"{program}\"")
    } else {
        program.to_string()
    };
    for arg in args {
        out.push(' ');
        if arg.is_empty() || arg.chars().any(|c| c.is_whitespace() || c == '"') {
            out.push('"');
            out.push_str(&arg.replace('"', "\\\""));
            out.push('"');
        } else {
            out.push_str(arg);
        }
    }
    out
}

/// 自定义 URL 模板：`{blocks}` 内容块 JSON（URL 编码）、`{cwd}`、`{paths}`（逗号分隔，逐项编码）、`{path}`。
fn build_custom_url(template: &str, items: &[AgentPath]) -> String {
    let blocks: Vec<Value> = items.iter().map(block_for).collect();
    let blocks_json = serde_json::to_string(&blocks).unwrap_or_else(|_| "[]".into());
    let cwd = common_cwd(items).unwrap_or_default();
    let paths_encoded = items
        .iter()
        .map(|i| percent_encode(&i.path))
        .collect::<Vec<_>>()
        .join(",");
    let first_path = items
        .first()
        .map(|i| percent_encode(&i.path))
        .unwrap_or_default();
    template
        .replace("{blocks}", &percent_encode(&blocks_json))
        .replace("{cwd}", &percent_encode(&cwd))
        .replace("{paths}", &paths_encoded)
        .replace("{path}", &first_path)
}

/// 去空白、去重（Windows 路径不区分大小写）、校验存在与数量上限。
fn clean_paths(raw: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for p in raw {
        let p = p.trim();
        if p.is_empty() {
            continue;
        }
        if out.iter().any(|seen| seen.eq_ignore_ascii_case(p)) {
            continue;
        }
        out.push(p.to_string());
    }
    if out.is_empty() {
        return Err("没有要加入 Agent 的文件或文件夹。".into());
    }
    if out.len() > MAX_ATTACHMENTS {
        return Err(format!("一次最多加入 {MAX_ATTACHMENTS} 项到 Agent。"));
    }
    for p in &out {
        if !Path::new(p).exists() {
            return Err(format!("路径不存在：{p}"));
        }
    }
    Ok(out)
}

/// 生成任务深链 URL。
pub fn build_task_url(scheme: &str, items: &[AgentPath]) -> String {
    let blocks: Vec<Value> = items.iter().map(block_for).collect();
    let blocks_json = serde_json::to_string(&blocks).unwrap_or_else(|_| "[]".into());
    let mut url = format!(
        "{scheme}://task?action=start&promptContentBlocks={}",
        percent_encode(&blocks_json)
    );
    if let Some(cwd) = common_cwd(items) {
        url.push_str("&cwd=");
        url.push_str(&percent_encode(&cwd));
    }
    url
}

/// 单个路径 -> WorkBuddy 输入框可识别的 `resource_link` 内容块。
fn block_for(item: &AgentPath) -> Value {
    let name = paths::name_of(&item.path);
    let uri = file_uri(&item.path, item.is_dir);
    let meta_path = slash_path(&item.path);
    if item.is_dir {
        json!({
            "type": "resource_link",
            "uri": uri,
            "name": &name,
            "title": &name,
            "_meta": {
                "displayAsContext": false,
                "displayAsPhrase": true,
                "icon": "folder",
                "mentionType": "folder",
                "type": "folder",
                "filePath": &meta_path,
                "fileName": &name,
                "filename": &name,
                "displayText": &name
            }
        })
    } else {
        let ext = paths::ext_of(&item.path);
        json!({
            "type": "resource_link",
            "uri": uri,
            "name": &name,
            "title": &name,
            "_meta": {
                "displayAsContext": false,
                "displayAsPhrase": true,
                "icon": "file",
                "iconKind": "default",
                "extension": ext,
                "mentionType": "file",
                "type": "file",
                "filePath": &meta_path,
                "fileName": &name,
                "filename": &name,
                "displayText": &name
            }
        })
    }
}

/// 统一成 `/` 分隔、盘符大写的展示 / 匹配路径（去掉末尾 `/`，盘符根目录除外）。
fn slash_path(path: &str) -> String {
    let mut s = path.trim().replace('\\', "/");
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_lowercase() {
        let upper = (bytes[0] as char).to_ascii_uppercase();
        s.replace_range(0..1, &upper.to_string());
    }
    if s.len() > 3 {
        while s.ends_with('/') {
            s.pop();
        }
    }
    s
}

/// 文件 / 文件夹 -> `file:///…` URI（空格、中文等按 URL 段编码；目录带末尾 `/`）。
fn file_uri(path: &str, is_dir: bool) -> String {
    let s = slash_path(path);
    let mut out = if let Some(rest) = s.strip_prefix("//") {
        // UNC：\\server\share\a -> file://server/share/a
        let mut parts = rest.split('/').filter(|p| !p.is_empty());
        let host = parts.next().unwrap_or("");
        let encoded: Vec<String> = parts.map(percent_encode).collect();
        format!("file://{host}/{}", encoded.join("/"))
    } else {
        let bytes = s.as_bytes();
        if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
            let drive = &s[..2];
            let rest = s[2..].trim_start_matches('/');
            let encoded: Vec<String> = rest
                .split('/')
                .filter(|p| !p.is_empty())
                .map(percent_encode)
                .collect();
            if encoded.is_empty() {
                format!("file:///{drive}/")
            } else {
                format!("file:///{drive}/{}", encoded.join("/"))
            }
        } else if s.starts_with('/') {
            let encoded: Vec<String> = s
                .trim_start_matches('/')
                .split('/')
                .filter(|p| !p.is_empty())
                .map(percent_encode)
                .collect();
            format!("file:///{}", encoded.join("/"))
        } else {
            format!("file:///{}", percent_encode(&s))
        }
    };
    if is_dir && !out.ends_with('/') {
        out.push('/');
    }
    out
}

/// 选中项共用的工作目录：单项文件夹=该文件夹；否则取各项所在目录的最近公共祖先。
fn common_cwd(items: &[AgentPath]) -> Option<String> {
    let first_item = items.first()?;
    if items.len() == 1 {
        let dir = if first_item.is_dir {
            first_item.path.clone()
        } else {
            paths::parent_of(&first_item.path)
        };
        if dir.is_empty() || is_unsafe_cwd(&dir) {
            return None;
        }
        return Some(dir);
    }
    let anchors: Vec<PathBuf> = items
        .iter()
        .map(|item| {
            let p = PathBuf::from(&item.path);
            if item.is_dir {
                p
            } else {
                p.parent().map(Path::to_path_buf).unwrap_or(p)
            }
        })
        .collect();
    let first = anchors.first()?;
    let mut common: Vec<Component> = first.components().collect();
    for anchor in anchors.iter().skip(1) {
        let comps: Vec<Component> = anchor.components().collect();
        let n = common
            .iter()
            .zip(comps.iter())
            .take_while(|(a, b)| {
                a.as_os_str()
                    .to_string_lossy()
                    .to_lowercase()
                    == b.as_os_str().to_string_lossy().to_lowercase()
            })
            .count();
        common.truncate(n);
    }
    if common.is_empty() {
        return None;
    }
    let mut pb = PathBuf::new();
    for c in common {
        pb.push(c.as_os_str());
    }
    let out = pb.to_string_lossy().to_string();
    if out.is_empty() || is_unsafe_cwd(&out) {
        return None;
    }
    Some(out)
}

/// UNC / 设备路径会被 WorkBuddy 的深链校验忽略（`\\wsl$` / `\\wsl.localhost` 例外）。
fn is_unsafe_cwd(path: &str) -> bool {
    let n = path.trim().replace('/', "\\");
    if !n.starts_with("\\\\") {
        return false;
    }
    let lower = n.to_lowercase();
    !(lower.starts_with("\\\\wsl$\\") || lower.starts_with("\\\\wsl.localhost\\"))
}

/// URL 查询参数 / 路径段编码：只保留 RFC 3986 unreserved，其余按 UTF-8 字节 `%XX`。
fn percent_encode(s: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(s.len() * 3);
    for &b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => {
                out.push('%');
                out.push(HEX[(b >> 4) as usize] as char);
                out.push(HEX[(b & 0x0f) as usize] as char);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn query_param(url: &str, key: &str) -> Option<String> {
        let query = url.split_once('?')?.1;
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=')
                && k == key
            {
                return Some(v.to_string());
            }
        }
        None
    }

    #[test]
    fn percent_encodes_reserved_and_utf8() {
        assert_eq!(percent_encode("a b/张三.ts"), "a%20b%2F%E5%BC%A0%E4%B8%89.ts");
    }

    #[test]
    fn file_uri_handles_drive_and_folder_slash() {
        assert_eq!(
            file_uri(r"C:\Users\张三\a b.ts", false),
            "file:///C:/Users/%E5%BC%A0%E4%B8%89/a%20b.ts"
        );
        assert_eq!(file_uri(r"d:\proj\dir", true), "file:///D:/proj/dir/");
        assert_eq!(file_uri(r"D:\", true), "file:///D:/");
    }

    #[test]
    fn builds_task_url_with_file_and_folder_blocks() {
        let items = vec![
            AgentPath {
                path: r"C:\work\demo\a.ts".into(),
                is_dir: false,
            },
            AgentPath {
                path: r"C:\work\demo\sub".into(),
                is_dir: true,
            },
        ];
        let url = build_task_url("workbuddy", &items);
        assert!(
            url.starts_with("workbuddy://task?action=start&promptContentBlocks="),
            "{url}"
        );
        assert_eq!(query_param(&url, "action").as_deref(), Some("start"));
        let blocks_raw = query_param(&url, "promptContentBlocks").expect("blocks param");
        let decoded = paths::percent_decode(&blocks_raw);
        let blocks: Vec<Value> = serde_json::from_str(&decoded).expect("valid json");
        assert_eq!(blocks.len(), 2);

        assert_eq!(blocks[0]["type"], "resource_link");
        assert_eq!(blocks[0]["uri"], "file:///C:/work/demo/a.ts");
        assert_eq!(blocks[0]["name"], "a.ts");
        assert_eq!(blocks[0]["_meta"]["mentionType"], "file");
        assert_eq!(blocks[0]["_meta"]["icon"], "file");
        assert_eq!(blocks[0]["_meta"]["extension"], "ts");
        assert_eq!(blocks[0]["_meta"]["filePath"], "C:/work/demo/a.ts");
        assert_eq!(blocks[0]["_meta"]["displayText"], "a.ts");

        assert_eq!(blocks[1]["uri"], "file:///C:/work/demo/sub/");
        assert_eq!(blocks[1]["name"], "sub");
        assert_eq!(blocks[1]["_meta"]["mentionType"], "folder");
        assert_eq!(blocks[1]["_meta"]["icon"], "folder");
        assert_eq!(blocks[1]["_meta"]["filePath"], "C:/work/demo/sub");

        let cwd = paths::percent_decode(&query_param(&url, "cwd").expect("cwd param"));
        assert_eq!(cwd.to_lowercase(), r"c:\work\demo");
    }

    #[test]
    fn workbuddy_ai_uses_its_own_scheme() {
        let items = vec![AgentPath {
            path: r"C:\work\demo\a.ts".into(),
            is_dir: false,
        }];
        let url = build_task_url("workbuddy-ai", &items);
        assert!(url.starts_with("workbuddy-ai://task?action=start&"), "{url}");
        let cwd = paths::percent_decode(&query_param(&url, "cwd").expect("cwd param"));
        assert_eq!(cwd.to_lowercase(), r"c:\work\demo");
    }

    #[test]
    fn cwd_prefers_single_folder_and_common_parent() {
        let folder = vec![AgentPath {
            path: r"D:\proj\app".into(),
            is_dir: true,
        }];
        assert_eq!(common_cwd(&folder).as_deref(), Some(r"D:\proj\app"));

        let single_file = vec![AgentPath {
            path: r"D:\proj\app\a.ts".into(),
            is_dir: false,
        }];
        assert_eq!(common_cwd(&single_file).as_deref(), Some(r"D:\proj\app"));

        let siblings = vec![
            AgentPath {
                path: r"D:\proj\app\src\a.ts".into(),
                is_dir: false,
            },
            AgentPath {
                path: r"D:\proj\app\docs".into(),
                is_dir: true,
            },
        ];
        assert_eq!(
            common_cwd(&siblings).map(|p| p.to_lowercase()).as_deref(),
            Some(r"d:\proj\app")
        );

        let other_drive = vec![
            AgentPath {
                path: r"C:\a\a.ts".into(),
                is_dir: false,
            },
            AgentPath {
                path: r"D:\b\b.ts".into(),
                is_dir: false,
            },
        ];
        assert_eq!(common_cwd(&other_drive), None);
    }

    #[test]
    fn builtin_agents_put_workbuddy_first_and_cover_cli_agents() {
        let list = list_with(&Config::default());
        assert_eq!(list[0].id, "workbuddy");
        assert_eq!(list[0].name, "WorkBuddy");
        assert_eq!(list[0].scheme, "workbuddy");
        assert_eq!(list[0].kind, "protocol");
        assert_eq!(list[1].id, "workbuddy-ai");
        assert_eq!(list[1].name, "WorkBuddy AI");
        assert_eq!(list[1].scheme, "workbuddy-ai");
        assert_eq!(list[1].kind, "protocol");
        // 目录覆盖常见通用 Agent CLI（未安装也会列出，只是 installed=false）。
        for id in ["claude-code", "codex", "gemini-cli", "opencode", "cursor-agent", "aider"] {
            let item = list.iter().find(|a| a.id == id).unwrap_or_else(|| panic!("缺少 {id}"));
            assert_eq!(item.kind, "cli", "{id}");
        }
        // 已安装的 CLI 排在未安装的之前（同组内保持目录顺序）。
        let first_missing = list.iter().position(|a| a.kind == "cli" && !a.installed);
        if let Some(idx) = first_missing {
            assert!(
                list[idx..]
                    .iter()
                    .all(|a| a.kind != "cli" || !a.installed),
                "已安装项应排在未安装项之前"
            );
        }
    }

    #[test]
    fn detector_resolves_commands_globally_and_handles_spaces() {
        let base = std::env::temp_dir().join(format!(
            "valise-agent-detect-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let bin = base.join("bin dir");
        std::fs::create_dir_all(&bin).unwrap();
        let cmd = bin.join("claude.cmd");
        std::fs::write(&cmd, "@echo off\r\n").unwrap();
        let detector = Detector {
            dirs: vec![bin.clone()],
            exts: vec![".EXE".into(), ".CMD".into()],
        };
        assert_eq!(
            detector.resolve("claude").map(|p| p.to_lowercase()),
            Some(cmd.to_string_lossy().to_string().to_lowercase())
        );
        assert!(detector.resolve("not-installed-agent").is_none());
        // 显式带引号的完整路径也能解析（含空格目录）。
        let quoted = format!("\"{}\"", cmd.to_string_lossy());
        assert_eq!(
            detector.resolve(&quoted).map(|p| p.to_lowercase()),
            Some(cmd.to_string_lossy().to_string().to_lowercase())
        );
        let _ = std::fs::remove_dir_all(&base);
        let _ = resolve_command("definitely-not-a-real-agent-command-valise");
    }

    #[test]
    fn split_template_respects_quotes() {
        assert_eq!(
            split_template("--flag \"a b\" 'c d'"),
            vec!["--flag", "a b", "c d"]
        );
        assert_eq!(split_template("  "), Vec::<String>::new());
        assert_eq!(split_template("{prompt}"), vec!["{prompt}"]);
    }

    #[test]
    fn expand_args_supports_prompt_paths_and_cwd() {
        let items = vec![
            AgentPath {
                path: r"C:\work\demo\a.ts".into(),
                is_dir: false,
            },
            AgentPath {
                path: r"C:\work\demo\b c.ts".into(),
                is_dir: false,
            },
        ];
        let paths = expand_args(&["{paths}"], &items, r"C:\work\demo");
        assert_eq!(paths, vec![r"C:\work\demo\a.ts", r"C:\work\demo\b c.ts"]);

        let prompt = expand_args(&["-i", "{prompt}"], &items, r"C:\work\demo");
        assert_eq!(prompt.len(), 2);
        assert_eq!(prompt[0], "-i");
        assert!(prompt[1].starts_with("请查看以下文件："));
        assert!(prompt[1].contains(r#""C:\work\demo\a.ts""#));
        assert!(prompt[1].contains(r#""C:\work\demo\b c.ts""#));

        let cwd = expand_args(&["--cwd={cwd}"], &items, r"C:\work\demo");
        assert_eq!(cwd, vec![r"--cwd=C:\work\demo"]);
    }

    #[test]
    fn custom_agents_are_listed_with_kind_and_status() {
        let mut cfg = Config::default();
        cfg.agents.push(CustomAgent {
            id: "mine".into(),
            name: "My Agent".into(),
            kind: "url".into(),
            command: "myagent://new?blocks={blocks}&cwd={cwd}".into(),
            args: String::new(),
            enabled: true,
        });
        cfg.agents.push(CustomAgent {
            id: "off".into(),
            name: "Disabled".into(),
            kind: "cli".into(),
            command: "claude".into(),
            args: "{prompt}".into(),
            enabled: false,
        });
        let list = list_with(&cfg);
        let mine = list.iter().find(|a| a.id == "custom:mine").expect("自定义 url agent");
        assert_eq!(mine.kind, "url");
        assert!(mine.custom);
        assert!(mine.installed);
        assert_eq!(mine.scheme, "myagent");
        let off = list.iter().find(|a| a.id == "custom:off").expect("自定义 cli agent");
        assert!(!off.installed);
        assert_eq!(off.detail, "已停用");
    }

    #[test]
    fn custom_url_template_replaces_blocks_and_cwd() {
        let items = vec![AgentPath {
            path: r"C:\work\demo\a.ts".into(),
            is_dir: false,
        }];
        let url = build_custom_url(
            "myagent://task?blocks={blocks}&cwd={cwd}&path={path}",
            &items,
        );
        assert!(url.starts_with("myagent://task?blocks="), "{url}");
        let blocks_raw = query_param(&url, "blocks").expect("blocks param");
        let decoded = paths::percent_decode(&blocks_raw);
        let blocks: Vec<Value> = serde_json::from_str(&decoded).expect("valid json");
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0]["name"], "a.ts");
        let cwd = paths::percent_decode(&query_param(&url, "cwd").expect("cwd param"));
        assert_eq!(cwd.to_lowercase(), r"c:\work\demo");
        assert_eq!(
            paths::percent_decode(&query_param(&url, "path").expect("path param")),
            r"C:\work\demo\a.ts"
        );
    }

    #[test]
    fn send_custom_cli_launches_in_embedded_terminal() {
        let base = std::env::temp_dir().join(format!(
            "valise-agent-send-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&base).unwrap();
        let shim = base.join("fake-agent.cmd");
        std::fs::write(&shim, "@echo off\r\necho launched %~1\r\n").unwrap();
        let file = base.join("a b.ts");
        std::fs::write(&file, "x").unwrap();
        let custom = CustomAgent {
            id: "fake".into(),
            name: "Fake Agent".into(),
            kind: "cli".into(),
            command: shim.to_string_lossy().to_string(),
            args: "{paths}".into(),
            enabled: true,
        };
        let items = vec![AgentPath {
            path: file.to_string_lossy().to_string(),
            is_dir: false,
        }];
        let launch = send_custom(&custom, &items).expect("启动自定义命令行 Agent");
        assert_eq!(launch.mode, "terminal");
        assert_eq!(launch.title, "Fake Agent");
        assert!(launch.terminal_id.starts_with("ps-"), "{}", launch.terminal_id);
        assert_eq!(launch.cwd.to_lowercase(), base.to_string_lossy().to_lowercase());
        assert!(launch.command.contains("fake-agent.cmd"), "{}", launch.command);
        let _ = terminal::close(&launch.terminal_id);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn rejects_unknown_agent_and_missing_paths() {
        let err = send("nope", &[]).unwrap_err();
        assert!(err.contains("未知的 Agent"), "{err}");
        let err = send("custom:missing", &[]).unwrap_err();
        assert!(err.contains("未知的 Agent"), "{err}");
        let err = send("workbuddy", &["   ".into()]).unwrap_err();
        // 未安装环境会先报未检测到；已安装环境会报没有要加入的项。
        assert!(err.contains("未检测到") || err.contains("没有要加入"), "{err}");
    }

    #[test]
    fn clean_paths_dedupes_and_validates() {
        let dir = std::env::temp_dir().to_string_lossy().to_string();
        let items = clean_paths(&[dir.clone(), "  ".into(), dir.to_uppercase()]).unwrap();
        assert_eq!(items.len(), 1);
        let err = clean_paths(&[r"C:\definitely-not-exists-valise-agent\x".into()]).unwrap_err();
        assert!(err.contains("路径不存在"), "{err}");
        let many: Vec<String> = (0..=MAX_ATTACHMENTS).map(|i| format!("p{i}")).collect();
        let err = clean_paths(&many).unwrap_err();
        assert!(err.contains("最多"), "{err}");
    }
}

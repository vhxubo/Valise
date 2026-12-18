//! `fd.exe` / `rg.exe` 与内置终端 shell 的定位与探测。
//!
//! 工具顺序：配置里的显式路径 → `PATH` → 常见安装位置（scoop / winget / cargo）。
//! 终端 shell 顺序：本地最新版 PowerShell 7 → Windows PowerShell → cmd，
//! 用户可在设置里强制指定某一个（含自定义路径），找不到时回退到上面的顺序。

use std::path::{Path, PathBuf};
use std::process::Command;

use crate::model::*;
use crate::sysproc;

/// 一个工具在磁盘上的位置。
#[derive(Debug, Clone)]
pub struct Tool {
    pub path: String,
}

fn candidates(exe: &str) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Ok(path) = std::env::var("PATH") {
        for part in path.split(';') {
            let part = part.trim();
            if !part.is_empty() {
                dirs.push(PathBuf::from(part));
            }
        }
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        let home = PathBuf::from(home);
        dirs.push(home.join("scoop").join("shims"));
        dirs.push(home.join(".cargo").join("bin"));
        dirs.push(home.join(".local").join("bin"));
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        dirs.push(local.join("Microsoft").join("WinGet").join("Links"));
        dirs.push(local.join("Microsoft").join("WindowsApps"));
    }
    if let Ok(pf) = std::env::var("ProgramData") {
        dirs.push(PathBuf::from(pf).join("chocolatey").join("bin"));
    }
    dirs.into_iter()
        .map(|d| d.join(exe))
        .filter(|p| p.is_file())
        .collect()
}

/// 解析工具位置：显式配置优先，其次自动检测。
pub fn locate(exe: &str, configured: &str) -> Option<Tool> {
    let configured = configured.trim();
    if !configured.is_empty() {
        let p = PathBuf::from(configured);
        let p = if p.is_dir() { p.join(exe) } else { p };
        if p.is_file() {
            return Some(Tool {
                path: p.to_string_lossy().to_string(),
            });
        }
    }
    candidates(exe)
        .into_iter()
        .next()
        .map(|p| Tool { path: p.to_string_lossy().to_string() })
}

/// `--version` 的第一行。
fn version_of(tool: &Tool) -> String {
    let mut cmd = Command::new(&tool.path);
    cmd.arg("--version");
    sysproc::hide_console(&mut cmd);
    match cmd.output() {
        Ok(out) => {
            let text = if out.stdout.is_empty() {
                String::from_utf8_lossy(&out.stderr).to_string()
            } else {
                String::from_utf8_lossy(&out.stdout).to_string()
            };
            text.lines().next().unwrap_or("").trim().to_string()
        }
        Err(_) => String::new(),
    }
}

fn info(name: &str, tool: Option<Tool>, hint: String) -> ToolInfo {
    match tool {
        Some(t) => ToolInfo {
            name: name.to_string(),
            version: version_of(&t),
            path: t.path,
            available: true,
            hint: String::new(),
        },
        None => ToolInfo {
            name: name.to_string(),
            path: String::new(),
            version: String::new(),
            available: false,
            hint,
        },
    }
}

const FD_HINT: &str = "未找到 fd.exe。请任选一种方式安装：\n  winget install sharkdp.fd\n  scoop install fd\n或在「设置」里手动指定 fd.exe 的完整路径。";
const RG_HINT: &str = "未找到 rg.exe。请任选一种方式安装：\n  winget install BurntSushi.ripgrep.MSVC\n  scoop install ripgrep\n或在「设置」里手动指定 rg.exe 的完整路径。";
const WINC_HINT: &str = "未找到 winc.exe。请在「设置 → 打开程序」里手动指定 winc.exe 的完整路径（通常在 %LOCALAPPDATA%\\Programs\\winc\\winc.exe）。";
const FOLDER_ZIP_REPLACER_HINT: &str = "未找到 FolderZipReplacer.exe。请在「设置 → 打开程序」里手动指定 FolderZipReplacer.exe 的完整路径。";

/// 定位 FolderZipReplacer.exe：显式配置优先，再找 PATH，最后补上开发目录默认位置
/// `%USERPROFILE%\Documents\dev\FolderZipReplacer\FolderZipReplacer.exe`。
pub fn locate_folder_zip_replacer(configured: &str) -> Option<Tool> {
    if let Some(t) = locate("FolderZipReplacer.exe", configured) {
        return Some(t);
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        let p = PathBuf::from(home)
            .join("Documents")
            .join("dev")
            .join("FolderZipReplacer")
            .join("FolderZipReplacer.exe");
        if p.is_file() {
            return Some(Tool {
                path: p.to_string_lossy().to_string(),
            });
        }
    }
    None
}

/// 未找到 FolderZipReplacer.exe 时的提示。
pub fn folder_zip_replacer_hint() -> &'static str {
    FOLDER_ZIP_REPLACER_HINT
}

/// 定位 winc.exe：显式配置优先，再找 PATH / scoop / cargo / WindowsApps，
/// 最后补上 winc 安装器默认的用户级位置 `%LOCALAPPDATA%\Programs\winc`。
pub fn locate_winc(configured: &str) -> Option<Tool> {
    if let Some(t) = locate("winc.exe", configured) {
        return Some(t);
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let p = PathBuf::from(local)
            .join("Programs")
            .join("winc")
            .join("winc.exe");
        if p.is_file() {
            return Some(Tool {
                path: p.to_string_lossy().to_string(),
            });
        }
    }
    None
}

// ---- 内置终端 shell -----------------------------------------------------

/// 一个可直接交给 ConPTY `CreateProcessW` 的 shell 定义。
#[derive(Debug, Clone)]
pub struct ShellLaunch {
    /// 可执行文件绝对路径。
    pub exe: String,
    /// 启动参数（PowerShell 关 logo + 放行脚本；cmd 关回显）。
    pub args: Vec<String>,
    /// 展示名（设置面板 / 终端标签用）。
    pub name: String,
    /// 版本文本，未知为空。
    pub version: String,
    /// 来源说明：自动探测 / 用户指定 / 回退原因。
    pub note: String,
}

/// 探测到的一个 PowerShell 7。
#[derive(Debug, Clone)]
struct PwshCandidate {
    path: String,
    version: (u32, u32, u32),
    version_text: String,
}

/// 把 `7.6.11` / `7.4.6-preview.1` 这样的版本文本取前三个数字段，便于比较大小。
fn version_tuple(text: &str) -> (u32, u32, u32) {
    let main = text.split(['-', '+']).next().unwrap_or(text);
    let mut it = main.split('.');
    let mut next = || {
        it.next()
            .map(str::trim)
            .and_then(|s| s.parse::<u32>().ok())
            .unwrap_or(0)
    };
    (next(), next(), next())
}

/// 枚举本机所有可能的 pwsh.exe：PATH + 标准安装位置 + 常见包管理器布局。
fn pwsh_candidates() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(path) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path) {
            if !dir.as_os_str().is_empty() {
                dirs.push(dir);
            }
        }
    }
    // PowerShell 7 的 MSI / winget 默认装到 <ProgramFiles>\PowerShell\<版本>\。
    for key in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Ok(root) = std::env::var(key) {
            dirs.extend(sub_dirs(&PathBuf::from(root).join("PowerShell")));
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        let local = PathBuf::from(local);
        dirs.extend(sub_dirs(&local.join("Programs").join("PowerShell")));
        dirs.push(local.join("Programs").join("PowerShell").join("7"));
        dirs.push(local.join("scoop").join("apps").join("powershell").join("current"));
    }
    if let Ok(pd) = std::env::var("ProgramData") {
        let pd = PathBuf::from(pd);
        dirs.push(pd.join("chocolatey").join("bin"));
        dirs.extend(sub_dirs(&pd.join("chocolatey").join("lib").join("powershell")));
    }

    // 同一个 exe 可能同时出现在 PATH 和安装目录，按绝对路径去重（Windows 不区分大小写）。
    let mut seen = std::collections::HashSet::new();
    let mut out = Vec::new();
    for dir in dirs {
        let p = dir.join("pwsh.exe");
        if !p.is_file() {
            continue;
        }
        let key = p.to_string_lossy().to_ascii_lowercase();
        if seen.insert(key) {
            out.push(p);
        }
    }
    out
}

fn sub_dirs(base: &Path) -> Vec<PathBuf> {
    std::fs::read_dir(base)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| p.is_dir())
                .collect()
        })
        .unwrap_or_default()
}

/// 跑一次 `pwsh -Command $PSVersionTable.PSVersion.ToString()` 拿到真实版本号。
fn version_of_pwsh(path: &Path) -> Option<PwshCandidate> {
    let mut cmd = Command::new(path);
    cmd.arg("-NoLogo")
        .arg("-NoProfile")
        .arg("-NonInteractive")
        .arg("-Command")
        .arg("$PSVersionTable.PSVersion.ToString()");
    sysproc::hide_console(&mut cmd);
    let out = cmd.output().ok()?;
    let bytes = if out.stdout.is_empty() {
        &out.stderr
    } else {
        &out.stdout
    };
    let text = String::from_utf8_lossy(bytes);
    let version = text.lines().map(str::trim).find(|line| {
        !line.is_empty() && line.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false)
    })?;
    Some(PwshCandidate {
        path: path.to_string_lossy().to_string(),
        version: version_tuple(version),
        version_text: version.to_string(),
    })
}

/// 找出本机版本号最高的 PowerShell 7；没有则 None。
fn find_pwsh7() -> Option<PwshCandidate> {
    pwsh_candidates()
        .into_iter()
        .filter_map(|p| version_of_pwsh(&p))
        .max_by(|a, b| a.version.cmp(&b.version).then(a.path.cmp(&b.path)))
}

/// Windows PowerShell 5.1：优先 System32，其次 PATH。
fn powershell_exe() -> Option<String> {
    if let Ok(root) = std::env::var("SystemRoot") {
        let p = PathBuf::from(root)
            .join("System32")
            .join("WindowsPowerShell")
            .join("v1.0")
            .join("powershell.exe");
        if p.is_file() {
            return Some(p.to_string_lossy().to_string());
        }
    }
    locate("powershell.exe", "").map(|t| t.path)
}

/// 返回可用的最新版 PowerShell，优先 PowerShell 7，缺失时回退 Windows PowerShell。
pub fn preferred_powershell_exe() -> String {
    find_pwsh7()
        .map(|candidate| candidate.path)
        .or_else(powershell_exe)
        .unwrap_or_else(|| "powershell.exe".into())
}

const PS_ARGS: [&str; 3] = ["-NoLogo", "-ExecutionPolicy", "Bypass"];

fn pwsh_launch(c: &PwshCandidate, note: String) -> ShellLaunch {
    ShellLaunch {
        exe: c.path.clone(),
        args: PS_ARGS.iter().map(|s| s.to_string()).collect(),
        name: "PowerShell 7".into(),
        version: c.version_text.clone(),
        note,
    }
}

fn powershell_launch() -> Option<ShellLaunch> {
    powershell_exe().map(|exe| ShellLaunch {
        exe,
        args: PS_ARGS.iter().map(|s| s.to_string()).collect(),
        name: "Windows PowerShell".into(),
        version: String::new(),
        note: "自动探测".into(),
    })
}

fn cmd_launch() -> ShellLaunch {
    let exe = std::env::var("SystemRoot")
        .ok()
        .map(|root| PathBuf::from(root).join("System32").join("cmd.exe"))
        .filter(|p| p.is_file())
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|| "cmd.exe".into());
    ShellLaunch {
        exe,
        args: vec!["/Q".into()],
        name: "命令提示符".into(),
        version: String::new(),
        note: "自动回退".into(),
    }
}

/// 按给定 pwsh 探测结果选 shell：pwsh7 → powershell → cmd。
fn auto_shell_from(pwsh: Option<PwshCandidate>) -> ShellLaunch {
    if let Some(p) = pwsh {
        return pwsh_launch(&p, "自动探测：本机最新版 PowerShell 7".into());
    }
    if let Some(s) = powershell_launch() {
        return s;
    }
    cmd_launch()
}

fn auto_shell() -> ShellLaunch {
    auto_shell_from(find_pwsh7())
}

/// 按用户配置解析内置终端最终要启动的 shell。
///
/// `auto` 走 pwsh7 → powershell → cmd；指定项找不到时同样按这个顺序回退，
/// 确保设置里写错路径也不会让终端打不开。
pub fn terminal_shell(settings: &Settings) -> ShellLaunch {
    let mode = settings.terminal_shell.trim().to_ascii_lowercase();
    match mode.as_str() {
        "cmd" => {
            let mut s = cmd_launch();
            s.note = "用户在设置里指定".into();
            s
        }
        "powershell" => match find_pwsh7() {
            Some(p) => pwsh_launch(&p, "用户在设置里指定 PowerShell，优先使用最新版".into()),
            None => match powershell_launch() {
                Some(mut s) => {
                    s.note = "未找到 PowerShell 7，已回退到 Windows PowerShell".into();
                    s
                }
                None => {
                    let mut s = cmd_launch();
                    s.note = "未找到 PowerShell，已回退到命令提示符".into();
                    s
                }
            },
        },
        "pwsh7" => match find_pwsh7() {
            Some(p) => pwsh_launch(&p, "用户在设置里指定 PowerShell 7".into()),
            None => {
                let mut s = auto_shell_from(None);
                s.note = "未找到 PowerShell 7，已按默认顺序回退".into();
                s
            }
        },
        "custom" => {
            let raw = settings.terminal_shell_path.trim();
            let path = PathBuf::from(raw);
            if !raw.is_empty() && path.is_file() {
                let name = path
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_else(|| "自定义程序".into());
                // 按文件名猜测参数风格：PowerShell 用 -NoLogo，cmd 用 /Q，其余原样启动。
                let args = match name.to_ascii_lowercase().as_str() {
                    "pwsh" | "powershell" => PS_ARGS.iter().map(|s| s.to_string()).collect(),
                    "cmd" => vec!["/Q".into()],
                    _ => Vec::new(),
                };
                ShellLaunch {
                    exe: path.to_string_lossy().to_string(),
                    args,
                    name,
                    version: String::new(),
                    note: "用户在设置里指定".into(),
                }
            } else {
                let mut s = auto_shell();
                s.note = "自定义路径为空或不存在，已回退自动探测".into();
                s
            }
        }
        _ => auto_shell(),
    }
}

fn launch_info(launch: &ShellLaunch) -> ShellInfo {
    ShellInfo {
        name: launch.name.clone(),
        path: launch.exe.clone(),
        version: launch.version.clone(),
        available: true,
        note: launch.note.clone(),
    }
}

fn pwsh7_info(pwsh: Option<&PwshCandidate>) -> ShellInfo {
    match pwsh {
        Some(c) => ShellInfo {
            name: "PowerShell 7".into(),
            path: c.path.clone(),
            version: c.version_text.clone(),
            available: true,
            note: "本机探测到的最新版 pwsh.exe".into(),
        },
        None => ShellInfo {
            name: "PowerShell 7".into(),
            path: String::new(),
            version: String::new(),
            available: false,
            note: "未找到 pwsh.exe：可运行 winget install Microsoft.PowerShell 安装，或在设置里指定路径".into(),
        },
    }
}

/// 检测工具、终端 shell 与环境路径。
pub fn detect(settings: &Settings) -> ToolStatus {
    let fd = locate("fd.exe", &settings.fd_path);
    let rg = locate("rg.exe", &settings.rg_path);
    let winc = locate_winc(&settings.winc_path);
    let folder_zip_replacer = locate_folder_zip_replacer(&settings.folder_zip_replacer_path);
    // 只探测一次 pwsh，展示与「当前选用」共用同一份结果，避免重复起进程。
    let pwsh = find_pwsh7();
    let shell = terminal_shell(settings);
    ToolStatus {
        fd: info("fd", fd, FD_HINT.to_string()),
        rg: info("rg", rg, RG_HINT.to_string()),
        winc: info("winc", winc, WINC_HINT.to_string()),
        folder_zip_replacer: info(
            "FolderZipReplacer",
            folder_zip_replacer,
            FOLDER_ZIP_REPLACER_HINT.to_string(),
        ),
        pwsh7: pwsh7_info(pwsh.as_ref()),
        shell: launch_info(&shell),
        config_path: crate::config::config_path().to_string_lossy().to_string(),
        config_dir: crate::config::app_dir().to_string_lossy().to_string(),
    }
}

/// 搜索前解析 rg；没有就给出安装/配置提示。
pub fn require_rg(settings: &Settings) -> Result<Tool, String> {
    locate("rg.exe", &settings.rg_path).ok_or_else(|| RG_HINT.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_tuple_takes_numeric_parts_and_ignores_prerelease() {
        assert_eq!(version_tuple("7.6.11"), (7, 6, 11));
        assert_eq!(version_tuple("7.5.0-preview.2"), (7, 5, 0));
        assert_eq!(version_tuple("10.0.1+abc"), (10, 0, 1));
        assert_eq!(version_tuple("unknown"), (0, 0, 0));
    }

    /// 自动模式在没装 pwsh7 的机器上也不能为空：一定是三种内置 shell 之一。
    #[test]
    fn auto_shell_always_resolves_to_a_builtin_shell() {
        let s = Settings::default();
        let launch = terminal_shell(&s);
        assert!(!launch.exe.is_empty());
        assert!(["PowerShell 7", "Windows PowerShell", "命令提示符"]
            .contains(&launch.name.as_str()));
    }

    #[test]
    fn cmd_mode_selects_cmd_without_probing() {
        let mut s = Settings::default();
        s.terminal_shell = "cmd".into();
        let launch = terminal_shell(&s);
        assert!(launch.exe.to_ascii_lowercase().ends_with("cmd.exe"));
        assert_eq!(launch.name, "命令提示符");
        assert!(launch.args.iter().any(|a| a == "/Q"));
        assert!(launch.note.contains("指定"));
    }

    #[test]
    fn custom_mode_uses_configured_executable() {
        let exe = std::env::current_exe().unwrap();
        let mut s = Settings::default();
        s.terminal_shell = "custom".into();
        s.terminal_shell_path = exe.to_string_lossy().to_string();
        let launch = terminal_shell(&s);
        assert_eq!(launch.exe, s.terminal_shell_path);
        assert!(launch.note.contains("指定"));
    }

    #[test]
    fn custom_mode_falls_back_when_path_missing() {
        let mut s = Settings::default();
        s.terminal_shell = "custom".into();
        s.terminal_shell_path = "C:\\definitely-missing\\shell.exe".into();
        let launch = terminal_shell(&s);
        assert!(launch.note.contains("回退"), "note = {}", launch.note);
        assert!(!launch.exe.is_empty());
    }

    /// 指定的 pwsh7 找不到时不能报错，必须回退到 powershell / cmd。
    #[test]
    fn pwsh7_mode_falls_back_when_not_installed() {
        let mut s = Settings::default();
        s.terminal_shell = "pwsh7".into();
        let launch = terminal_shell(&s);
        assert!(!launch.exe.is_empty());
        if find_pwsh7().is_none() {
            assert!(launch.note.contains("回退"), "note = {}", launch.note);
        }
    }

    #[test]
    fn powershell_mode_prefers_the_highest_installed_pwsh_version() {
        let mut settings = Settings::default();
        settings.terminal_shell = "powershell".into();
        let launch = terminal_shell(&settings);
        if let Some(latest) = find_pwsh7() {
            assert_eq!(launch.exe, latest.path);
            assert_eq!(launch.version, latest.version_text);
        } else {
            assert_eq!(launch.name, "Windows PowerShell");
        }
    }
}

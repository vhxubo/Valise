//! `fd.exe` / `rg.exe` 的定位与探测。
//!
//! 顺序：配置里的显式路径 → `PATH` → 常见安装位置（scoop / winget / cargo）。

use std::path::PathBuf;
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

/// 检测工具与环境路径。
pub fn detect(settings: &Settings) -> ToolStatus {
    let fd = locate("fd.exe", &settings.fd_path);
    let rg = locate("rg.exe", &settings.rg_path);
    let winc = locate_winc(&settings.winc_path);
    ToolStatus {
        fd: info("fd", fd, FD_HINT.to_string()),
        rg: info("rg", rg, RG_HINT.to_string()),
        winc: info("winc", winc, WINC_HINT.to_string()),
        config_path: crate::config::config_path().to_string_lossy().to_string(),
        config_dir: crate::config::app_dir().to_string_lossy().to_string(),
    }
}

/// 搜索前解析 rg；没有就给出安装/配置提示。
pub fn require_rg(settings: &Settings) -> Result<Tool, String> {
    locate("rg.exe", &settings.rg_path).ok_or_else(|| RG_HINT.to_string())
}

//! 自定义右键菜单：占位符替换与执行。

use crate::model::*;
use crate::paths;
use crate::shell;
use crate::sysproc;

/// 右键点击的目标。
#[derive(Debug, Clone)]
pub struct Target {
    /// `file` / `folder` / `group`。
    pub kind: String,
    /// 文件路径、文件夹路径；分组项传组内第一个文件夹（可能为空）。
    pub path: String,
    /// 所属分组名。
    pub group_name: String,
    /// 固定文件夹展示名。
    pub folder_name: String,
    /// 文本搜索命中的行号（文件名搜索为 0）。
    pub line: u32,
}

/// 替换模板里的占位符。
pub fn expand(template: &str, target: &Target) -> String {
    let dir = if target.path.is_empty() {
        String::new()
    } else {
        shell::working_dir(&target.path)
    };
    let mut out = template.to_string();
    let pairs: [(&str, String); 9] = [
        ("{file_q}", shell::ps_quote(&target.path)),
        ("{file}", target.path.clone()),
        ("{dir_q}", shell::ps_quote(&dir)),
        ("{dir}", dir),
        ("{name}", paths::name_of(&target.path)),
        ("{ext}", paths::ext_of(&target.path)),
        ("{group}", target.group_name.clone()),
        ("{folder}", target.folder_name.clone()),
        ("{line}", target.line.to_string()),
    ];
    for (key, value) in pairs {
        out = out.replace(key, &value);
    }
    out
}

/// 执行一条自定义菜单项。
pub fn run(
    settings: &Settings,
    menu: &CustomMenu,
    target: &Target,
) -> Result<ActionOutcome, String> {
    if !menu.enabled {
        return Err(format!("菜单「{}」已停用", menu.label));
    }
    if menu.target != target.kind {
        return Err(format!(
            "菜单「{}」只适用于 {} 对象",
            menu.label,
            match menu.target.as_str() {
                "folder" => "固定文件夹",
                "group" => "分组",
                _ => "文件",
            }
        ));
    }
    // 后缀过滤（仅文件有意义）。
    if target.kind == "file" && !menu.extensions.is_empty() {
        let ext = paths::ext_of(&target.path);
        let ok = menu
            .extensions
            .iter()
            .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
            .any(|e| e == ext);
        if !ok {
            return Err(format!(
                "菜单「{}」不适用于 .{ext} 文件（限定：{}）",
                menu.label,
                menu.extensions.join(" / ")
            ));
        }
    }
    // 提权路径同样受后缀白名单约束。
    if menu.mode == "elevated" && target.kind == "file" {
        let ext = paths::ext_of(&target.path);
        let allowed = settings
            .admin_extensions
            .iter()
            .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
            .any(|e| e == ext);
        if !allowed {
            return Err(format!(
                "菜单「{}」要求提权，但 .{ext} 不在管理员后缀白名单内，已拦截。",
                menu.label
            ));
        }
    }

    let command = expand(&menu.template, target);
    let dir = if target.path.is_empty() {
        String::new()
    } else {
        shell::working_dir(&target.path)
    };

    match menu.mode.as_str() {
        "shell" => {
            let args = vec!["/C".to_string(), command.clone()];
            let out = sysproc::run("cmd.exe", &args)
                .map_err(|e| format!("执行失败：{e}"))?;
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
            if !out.status.success() && !stderr.is_empty() {
                return Err(format!("命令返回错误：{stderr}"));
            }
            Ok(ActionOutcome {
                ok: true,
                message: if stdout.is_empty() {
                    format!("已执行：{}", menu.label)
                } else {
                    format!("{}：{stdout}", menu.label)
                },
                command,
            })
        }
        "elevated" => {
            let exe = crate::tools::preferred_powershell_exe();
            let inner = if dir.is_empty() {
                command.clone()
            } else {
                format!("Set-Location -LiteralPath {}; {}", shell::ps_quote(&dir), command)
            };
            let outer = format!(
                "Start-Process -FilePath {} -Verb RunAs -ArgumentList @('-NoExit','-ExecutionPolicy','Bypass','-EncodedCommand','{}')",
                shell::ps_quote(&exe),
                shell::base64_utf16le(&inner)
            );
            let args = vec![
                "-NoProfile".to_string(),
                "-NonInteractive".to_string(),
                "-Command".to_string(),
                outer.clone(),
            ];
            let out = sysproc::run(&exe, &args)
                .map_err(|e| format!("提权启动失败：{e}"))?;
            if !out.status.success() {
                return Err(format!(
                    "提权失败：{}",
                    String::from_utf8_lossy(&out.stderr).trim()
                ));
            }
            Ok(ActionOutcome {
                ok: true,
                message: format!("已以管理员身份执行：{}", menu.label),
                command: inner,
            })
        }
        _ => {
            let exe = crate::tools::preferred_powershell_exe();
            let script = if dir.is_empty() {
                command.clone()
            } else {
                format!("Set-Location -LiteralPath {}; {}", shell::ps_quote(&dir), command)
            };
            let args = vec![
                "-NoExit".to_string(),
                "-ExecutionPolicy".to_string(),
                "Bypass".to_string(),
                "-Command".to_string(),
                script.clone(),
            ];
            sysproc::spawn_window(&exe, &args)
                .map_err(|e| format!("启动 PowerShell 失败：{e}"))?;
            Ok(ActionOutcome {
                ok: true,
                message: format!("已在 PowerShell 中执行：{}", menu.label),
                command: script,
            })
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn join(parts: &[&str]) -> String {
        parts.join(&std::path::MAIN_SEPARATOR.to_string())
    }

    fn target() -> Target {
        Target {
            kind: "file".into(),
            path: join(&["C:", "work dir", "a.ps1"]),
            group_name: "脚本工具".into(),
            folder_name: "scripts".into(),
            line: 7,
        }
    }

    #[test]
    fn expands_placeholders() {
        let t = target();
        let file = join(&["C:", "work dir", "a.ps1"]);
        let dir = join(&["C:", "work dir"]);
        let got = expand("code -g \"{file}:{line}\" # {name} {ext} {group} {folder} {dir}", &t);
        assert!(got.contains(&format!("code -g \"{file}:7\"")), "{got}");
        assert!(got.contains("a.ps1 ps1 脚本工具 scripts"), "{got}");
        assert!(got.contains(&dir), "{got}");
    }

    #[test]
    fn expands_quoted_variants() {
        let t = target();
        let file = join(&["C:", "work dir", "a.ps1"]);
        let dir = join(&["C:", "work dir"]);
        let got = expand("{file_q}|{dir_q}", &t);
        assert_eq!(got, format!("'{file}'|'{dir}'"));
    }
}

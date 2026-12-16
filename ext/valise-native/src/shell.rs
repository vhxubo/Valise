//! 打开与提权：winc / 默认程序打开、PowerShell 打开、管理员打开、打开所在目录、复制路径。
//!
//! 关键点：
//! * 路径一律进 `-LiteralPath`，单引号按 PowerShell 规则写成 `''`；
//! * 需要提权时用 `Start-Process -Verb RunAs`，并把真正的脚本用
//!   `-EncodedCommand`（UTF-16LE + Base64）传进去，彻底绕开多层引号地狱；
//! * 提权进程的工作目录不可靠，所以脚本里先 `Set-Location`；
//! * 要开窗的（PowerShell）走 `sysproc::spawn_window`，要 explorer 解析的
//!   （`/select,`）走 `sysproc::spawn_raw`——两者用错任何一个都会「提示成功但没反应」。

use std::path::Path;

use crate::model::*;
use crate::paths;
use crate::sysproc;

/// PowerShell 单引号字符串字面量。
pub fn ps_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

/// 文件所在目录（文件给父目录，目录给它自己）。
pub fn working_dir(path: &str) -> String {
    if paths::is_dir(path) {
        path.to_string()
    } else {
        paths::parent_of(path)
    }
}

/// 是否是需要「进去跑」的脚本。
fn is_script(ext: &str) -> bool {
    matches!(ext, "ps1" | "psm1")
}

/// 打开一个路径：等价于只传一个元素的 `open_paths`。
pub fn open_path(settings: &Settings, path: &str) -> Result<ActionOutcome, String> {
    open_paths(settings, &[path.to_string()])
}

/// 一次打开多个路径（结果列表多选）。
///
/// * 目录始终交给资源管理器（不受「打开程序」设置影响）；
/// * 文件：`open_with == "winc"` 时**所有文件放进同一条 winc 命令**，
///   由 winc 一次打开成多个标签（`winc_fresh` 决定是新窗口还是交给已有窗口）；
///   其它值（如 `default`）逐个交给系统关联程序。
/// * 路径先去空、按 Windows 规则（大小写不敏感）去重，避免文本搜索同一文件多行时重复打开。
pub fn open_paths(settings: &Settings, raw_paths: &[String]) -> Result<ActionOutcome, String> {
    let paths = dedupe_open_paths(raw_paths);
    if paths.is_empty() {
        return Err("没有要打开的文件。".into());
    }
    for p in &paths {
        if !Path::new(p).exists() {
            return Err(format!("路径不存在：{p}"));
        }
    }

    let dirs: Vec<&String> = paths.iter().filter(|p| paths::is_dir(p)).collect();
    let files: Vec<String> = paths
        .iter()
        .filter(|p| !paths::is_dir(p))
        .cloned()
        .collect();

    // 目录一律交给资源管理器，不受「打开程序」设置影响。
    let mut commands: Vec<String> = Vec::new();
    for d in &dirs {
        shell_execute(d)?;
        commands.push(format!("start \"\" \"{d}\""));
    }

    let file_message = if files.is_empty() {
        None
    } else if settings.open_with.trim().eq_ignore_ascii_case("winc") {
        let outcome = open_files_with_winc(settings, &files)?;
        commands.push(outcome.command);
        Some(outcome.message)
    } else {
        for f in &files {
            shell_execute(f)?;
        }
        let quoted = files
            .iter()
            .map(|f| format!("\"{f}\""))
            .collect::<Vec<_>>()
            .join(" ");
        commands.push(format!("start \"\" {quoted}"));
        Some(if files.len() == 1 {
            format!("已用默认程序打开：{}", paths::name_of(&files[0]))
        } else {
            format!("已用默认程序打开 {} 个文件", files.len())
        })
    };

    let dir_message = if dirs.is_empty() {
        None
    } else if dirs.len() == 1 {
        Some(format!("已打开文件夹：{}", paths::name_of(dirs[0])))
    } else {
        Some(format!("已打开 {} 个文件夹", dirs.len()))
    };

    let message = match (dir_message, file_message) {
        (Some(a), Some(b)) => format!("{a}；{b}"),
        (Some(a), None) => a,
        (None, Some(b)) => b,
        (None, None) => "没有要打开的文件。".to_string(),
    };
    Ok(ActionOutcome {
        ok: true,
        message,
        command: commands.join(" && "),
    })
}

/// 打开前整理路径：去空白、丢空串、按大小写不敏感去重（保留首次出现的写法）。
fn dedupe_open_paths(raw: &[String]) -> Vec<String> {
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
    out
}

/// winc 的启动参数：`fresh` 时 `-n`（另起进程 + 关掉标签恢复），否则 `--launcher`
/// 把文件交给已在运行的窗口；所有文件跟在后面，由同一条命令一次打开成多个标签。
fn winc_open_args(fresh: bool, files: &[String]) -> Vec<String> {
    let mut args: Vec<String> = Vec::with_capacity(files.len() + 1);
    args.push(if fresh { "-n" } else { "--launcher" }.to_string());
    args.extend(files.iter().cloned());
    args
}

/// 用 winc.exe 打开一个或多个文件（同一条命令、同一个窗口）。
///
/// * `settings.winc_fresh`（默认开）：`winc.exe -n "<p1>" "<p2>" …`——`-n` 另起一个进程，
///   得到的是新窗口而不是往已有窗口里插标签；再配合 `winc::disable_session_restore`
///   把 winc 的「启动时恢复上次标签」关掉，窗口里就只有这次选中的文件。
/// * 关掉时退回旧行为：`winc.exe --launcher "<p1>" "<p2>" …`，交给已在运行的窗口。
///
/// 两种方式都不等待子进程（`spawn_window` 只负责启动），UI 不会被 winc 卡住。
fn open_files_with_winc(settings: &Settings, files: &[String]) -> Result<ActionOutcome, String> {
    let tool = crate::tools::locate_winc(&settings.winc_path).ok_or_else(|| {
        "找不到 winc.exe。请在「设置 → 打开程序」里指定 winc.exe 的完整路径。".to_string()
    })?;
    if settings.winc_fresh {
        // 改不动 winc 配置（权限 / 配置损坏）也要照常打开，最多是窗口里带回旧标签。
        let _ = crate::winc::disable_session_restore();
    }
    let args = winc_open_args(settings.winc_fresh, files);
    sysproc::spawn_window(&tool.path, &args)
        .map_err(|e| format!("启动 winc 失败：{e}"))?;
    let message = if files.len() == 1 {
        format!("已用 winc 打开：{}", paths::name_of(&files[0]))
    } else {
        format!("已用 winc 打开 {} 个文件", files.len())
    };
    Ok(ActionOutcome {
        ok: true,
        message,
        command: sysproc::preview(&tool.path, &args),
    })
}

/// 普通 PowerShell 打开：`-NoExit -Command "Set-Location -LiteralPath '…'; …"`。
pub fn open_in_powershell(path: &str) -> Result<ActionOutcome, String> {
    if !Path::new(path).exists() {
        return Err(format!("路径不存在：{path}"));
    }
    let dir = working_dir(path);
    let ext = paths::ext_of(path);
    let mut script = format!("Set-Location -LiteralPath {}", ps_quote(&dir));
    if !paths::is_dir(path) && is_script(&ext) {
        script.push_str(&format!("; & {}", ps_quote(path)));
    }
    let args = vec![
        "-NoExit".to_string(),
        "-ExecutionPolicy".to_string(),
        "Bypass".to_string(),
        "-Command".to_string(),
        script.clone(),
    ];
    sysproc::spawn_window("powershell.exe", &args)
        .map_err(|e| format!("启动 PowerShell 失败：{e}"))?;
    Ok(ActionOutcome {
        ok: true,
        message: format!("已在 PowerShell 中打开：{dir}"),
        command: format!(
            "powershell.exe -NoExit -ExecutionPolicy Bypass -Command \"{}\"",
            script.replace('"', "\\\"")
        ),
    })
}

/// 管理员打开：先过后缀白名单，再 `Start-Process -Verb RunAs`。
pub fn open_elevated(settings: &Settings, path: &str) -> Result<ActionOutcome, String> {
    if paths::is_dir(path) {
        return Err("「管理员打开」只对可执行文件 / 脚本生效，文件夹无需提权。".into());
    }
    if !Path::new(path).exists() {
        return Err(format!("路径不存在：{path}"));
    }
    let ext = paths::ext_of(path);
    let allowed: Vec<String> = settings
        .admin_extensions
        .iter()
        .map(|e| e.trim().trim_start_matches('.').to_ascii_lowercase())
        .filter(|e| !e.is_empty())
        .collect();
    if !allowed.iter().any(|e| *e == ext) {
        let list = allowed
            .iter()
            .map(|e| format!(".{e}"))
            .collect::<Vec<_>>()
            .join(" / ");
        return Err(format!(
            "「{}」是 .{ext} 文件，不在「管理员打开」的白名单内（当前允许：{list}）。\n\
             这类文件没有提权执行的意义，已拦截。可在「设置 → 管理员后缀白名单」中调整。",
            paths::name_of(path)
        ));
    }

    let dir = working_dir(path);
    let outer = if is_script(&ext) {
        let inner = format!(
            "Set-Location -LiteralPath {}; & {}",
            ps_quote(&dir),
            ps_quote(path)
        );
        format!(
            "Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList @('-NoExit','-ExecutionPolicy','Bypass','-EncodedCommand','{}')",
            base64_utf16le(&inner)
        )
    } else {
        format!(
            "Start-Process -FilePath {} -WorkingDirectory {} -Verb RunAs",
            ps_quote(path),
            ps_quote(&dir)
        )
    };

    let args = vec![
        "-NoProfile".to_string(),
        "-NonInteractive".to_string(),
        "-Command".to_string(),
        outer.clone(),
    ];
    let out = sysproc::run("powershell.exe", &args)
        .map_err(|e| format!("启动提权进程失败：{e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr);
        let err = err.trim();
        if err.contains("canceled") || err.contains("取消") {
            return Err("已取消管理员授权（UAC）。".into());
        }
        return Err(format!("提权失败：{err}"));
    }
    Ok(ActionOutcome {
        ok: true,
        message: format!("已以管理员身份启动：{}", paths::name_of(path)),
        command: outer,
    })
}

/// explorer.exe 的命令行参数：文件用 `/select,"路径"` 选中它，目录直接给 `"路径"`。
pub fn explorer_arg(path: &str) -> String {
    if paths::is_dir(path) {
        format!("\"{path}\"")
    } else {
        format!("/select,\"{path}\"")
    }
}

/// 在资源管理器中定位（文件选中，目录打开）。
///
/// 参数必须**原样**交给 explorer：它不用标准 `CommandLineToArgvW` 解析命令行，
/// `Command::arg` 那套「整体再加一层引号 + 内部 `\"` 转义」会让它把参数
/// 当成无效项忽略掉，于是打开的是「此电脑 / 文档」这种默认位置——这就是
/// 「打开所在目录的地址不对」的根因。
pub fn reveal(path: &str) -> Result<ActionOutcome, String> {
    if !Path::new(path).exists() {
        return Err(format!("路径不存在：{path}"));
    }
    let arg = explorer_arg(path);
    sysproc::spawn_raw("explorer.exe", &arg)
        .map_err(|e| format!("打开资源管理器失败：{e}"))?;
    Ok(ActionOutcome {
        ok: true,
        message: if paths::is_dir(path) {
            format!("已在资源管理器中打开：{}", paths::name_of(path))
        } else {
            format!("已定位到：{}", paths::name_of(path))
        },
        command: format!("explorer.exe {arg}"),
    })
}

/// 复制路径到剪贴板。
pub fn copy_path(path: &str) -> Result<ActionOutcome, String> {
    let args = vec![
        "-NoProfile".to_string(),
        "-NonInteractive".to_string(),
        "-Command".to_string(),
        format!("Set-Clipboard -Value {}", ps_quote(path)),
    ];
    let out = sysproc::run("powershell.exe", &args)
        .map_err(|e| format!("写入剪贴板失败：{e}"))?;
    if !out.status.success() {
        return Err(format!(
            "写入剪贴板失败：{}",
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(ActionOutcome {
        ok: true,
        message: "路径已复制".into(),
        command: "Set-Clipboard".into(),
    })
}

/// 把文件或目录移到系统回收站（Windows `SHFileOperationW` + `FOF_ALLOWUNDO`）。
pub fn delete_to_trash(path: &str) -> Result<ActionOutcome, String> {
    let p = Path::new(path);
    if path.trim().is_empty() || !p.exists() {
        return Err(format!("路径不存在：{path}"));
    }
    if p.file_name().is_none() {
        return Err("不能删除根目录。".into());
    }
    #[cfg(windows)]
    {
        win_trash::recycle(path)?;
        Ok(ActionOutcome {
            ok: true,
            message: format!("已移到回收站：{}", paths::name_of(path)),
            command: format!("SHFileOperation(DELETE, FOF_ALLOWUNDO) {path}"),
        })
    }
    #[cfg(not(windows))]
    {
        Err("删除到回收站只支持 Windows。".into())
    }
}

/// UTF-16LE + Base64，`powershell -EncodedCommand` 需要的格式。
pub fn base64_utf16le(s: &str) -> String {
    let mut bytes = Vec::with_capacity(s.len() * 2);
    for unit in s.encode_utf16() {
        bytes.push((unit & 0xff) as u8);
        bytes.push((unit >> 8) as u8);
    }
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = *chunk.get(1).unwrap_or(&0) as u32;
        let b2 = *chunk.get(2).unwrap_or(&0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[(n >> 18) as usize & 63] as char);
        out.push(TABLE[(n >> 12) as usize & 63] as char);
        out.push(if chunk.len() > 1 {
            TABLE[(n >> 6) as usize & 63] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[n as usize & 63] as char
        } else {
            '='
        });
    }
    out
}

/// 交给 shell 用默认关联打开（ShellExecuteW `open`）。
#[cfg(windows)]
fn shell_execute(path: &str) -> Result<(), String> {
    win_open::open(path)
}

#[cfg(not(windows))]
fn shell_execute(_path: &str) -> Result<(), String> {
    Err("「打开」目前只支持 Windows。".into())
}

/// 用系统协议处理程序打开 URL（例如 `workbuddy://task?...`）。
pub fn open_url(url: &str) -> Result<(), String> {
    if url.trim().is_empty() {
        return Err("链接为空。".into());
    }
    #[cfg(windows)]
    {
        match win_open::execute(url) {
            Ok(()) => Ok(()),
            Err(31 | 1155) => Err(
                "系统没有为这个协议注册处理程序。请确认 Agent 桌面端已安装并启动过一次。".into(),
            ),
            Err(n) => Err(format!("系统拒绝打开协议链接（ShellExecute 返回 {n}）。")),
        }
    }
    #[cfg(not(windows))]
    {
        Err("目前只支持 Windows。".into())
    }
}

#[cfg(windows)]
mod win_open {
    //! 最小的 ShellExecuteW 绑定：只用来「用默认程序打开一个路径」。
    //! 不引 `windows` / `windows-sys` 依赖，免得为一个函数拖进整包生成代码。

    use std::ffi::{c_void, OsStr};
    use std::os::windows::ffi::OsStrExt;

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteW(
            hwnd: *mut c_void,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> *mut c_void;
    }

    /// `SW_SHOWNORMAL`：普通显示（最小化 / 隐藏都会让用户以为没打开）。
    const SW_SHOWNORMAL: i32 = 1;
    /// ShellExecuteW 的返回值 ≤ 32 都是错误码。
    const OK_THRESHOLD: isize = 32;

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    /// 原样执行 ShellExecuteW `open`：成功返回 `Ok(())`，失败返回返回值（≤ 32 的错误码）。
    pub fn execute(target: &str) -> Result<(), isize> {
        let op = wide("open");
        let file = wide(target);
        let ret = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        } as isize;
        if ret > OK_THRESHOLD {
            Ok(())
        } else {
            Err(ret)
        }
    }

    pub fn open(path: &str) -> Result<(), String> {
        execute(path).map_err(|ret| match ret {
            2 => "找不到该文件（错误 2），可能刚被移动或删除。".to_string(),
            3 => "找不到能打开它的程序（错误 3），该后缀可能没有文件关联。".to_string(),
            5 => "系统拒绝访问（错误 5），检查文件权限。".to_string(),
            31 => "该后缀没有关联任何程序（错误 31），请先在系统里设置默认应用。".to_string(),
            n => format!("系统拒绝打开（ShellExecute 返回 {n}）。"),
        })
    }
}

#[cfg(windows)]
mod win_trash {
    //! 最小的 SHFileOperationW 绑定：只用来把文件移入系统回收站（可撤销）。

    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    struct ShFileOpStructW {
        hwnd: *mut c_void,
        w_func: u32,
        p_from: *const u16,
        p_to: *const u16,
        f_flags: u16,
        f_any_operations_aborted: i32,
        h_name_mappings: *mut c_void,
        lpsz_progress_title: *const u16,
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHFileOperationW(op: *mut ShFileOpStructW) -> i32;
    }

    const FO_DELETE: u32 = 3;
    const FOF_SILENT: u16 = 0x0004;
    const FOF_NOCONFIRMATION: u16 = 0x0010;
    const FOF_ALLOWUNDO: u16 = 0x0040;
    const FOF_NOERRORUI: u16 = 0x0400;

    pub fn recycle(path: &str) -> Result<(), String> {
        // pFrom 必须以双 NUL 结尾。
        let mut from: Vec<u16> = std::ffi::OsStr::new(path)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        from.push(0);
        let mut op = ShFileOpStructW {
            hwnd: std::ptr::null_mut(),
            w_func: FO_DELETE,
            p_from: from.as_ptr(),
            p_to: std::ptr::null(),
            f_flags: FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI,
            f_any_operations_aborted: 0,
            h_name_mappings: std::ptr::null_mut(),
            lpsz_progress_title: std::ptr::null(),
        };
        let ret = unsafe { SHFileOperationW(&mut op) };
        if ret != 0 {
            return Err(format!("移到回收站失败（SHFileOperation 返回 {ret}）"));
        }
        if op.f_any_operations_aborted != 0 {
            return Err("已取消移到回收站。".into());
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_single_quotes() {
        assert_eq!(ps_quote(r"C:/a b"), r"'C:/a b'");
        assert_eq!(ps_quote("it's"), "'it''s'");
    }

    #[test]
    fn base64_matches_known_value() {
        // "abc" in UTF-16LE is 61 00 62 00 63 00 -> YQBiAGMA
        assert_eq!(base64_utf16le("abc"), "YQBiAGMA");
        assert_eq!(base64_utf16le(""), "");
    }

    #[test]
    fn working_dir_of_file_is_parent() {
        assert_eq!(working_dir(r"C:/work/a.txt"), r"C:/work");
    }

    /// 多选打开：所有文件放在同一条 winc 命令里（新窗口 `-n` / 已有窗口 `--launcher`）。
    #[test]
    fn winc_args_put_all_files_in_one_command() {
        let files = vec![
            r"C:\work\a.txt".to_string(),
            r"C:\work\b.txt".to_string(),
        ];
        assert_eq!(
            winc_open_args(true, &files),
            vec![
                "-n".to_string(),
                r"C:\work\a.txt".to_string(),
                r"C:\work\b.txt".to_string(),
            ]
        );
        assert_eq!(
            winc_open_args(false, &files),
            vec![
                "--launcher".to_string(),
                r"C:\work\a.txt".to_string(),
                r"C:\work\b.txt".to_string(),
            ]
        );
    }

    #[test]
    fn dedupes_open_paths_case_insensitively() {
        let raw = vec![
            r"C:\work\a.txt".to_string(),
            r"  c:\WORK\A.TXT  ".to_string(),
            String::new(),
            r"C:\work\b.txt".to_string(),
        ];
        assert_eq!(
            dedupe_open_paths(&raw),
            vec![r"C:\work\a.txt".to_string(), r"C:\work\b.txt".to_string()]
        );
    }

    #[test]
    fn open_paths_rejects_empty_and_missing() {
        let settings = Settings::default();
        assert!(open_paths(&settings, &[]).is_err());
        assert!(open_paths(&settings, &["   ".to_string()]).is_err());

        let missing = std::env::temp_dir()
            .join("valise-definitely-missing-file-xyz.txt")
            .to_string_lossy()
            .to_string();
        let err = open_paths(&settings, &[missing]).unwrap_err();
        assert!(err.contains("路径不存在"), "unexpected error: {err}");
    }

    /// explorer 只认 `/select,"路径"` 这一种写法：多一层引号或 `\"` 转义就会
    /// 退回默认目录（这就是「打开所在目录地址不对」）。所以这里锁死格式。
    #[test]
    fn delete_to_trash_rejects_missing_and_empty() {
        assert!(delete_to_trash("").is_err());
        let missing = std::env::temp_dir()
            .join("valise-definitely-missing-trash-target-xyz")
            .to_string_lossy()
            .to_string();
        assert!(delete_to_trash(&missing).is_err());
    }

    #[test]
    fn explorer_arg_selects_files_and_opens_dirs() {
        let dir = std::env::temp_dir();
        let dir_s = dir.to_string_lossy().to_string();
        assert_eq!(explorer_arg(&dir_s), format!("\"{dir_s}\""));

        let file = dir.join("valise-explorer-arg.txt");
        std::fs::write(&file, b"x").unwrap();
        let file_s = file.to_string_lossy().to_string();
        assert_eq!(explorer_arg(&file_s), format!("/select,\"{file_s}\""));
        let _ = std::fs::remove_file(&file);
    }
}

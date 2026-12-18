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

/// 统一成 Windows 反斜杠路径。
///
/// `fd --absolute-path` / `rg --json` 在 Windows 上会输出正斜杠或混合分隔符
/// （`C:/Users/...`）。直接交给外部程序会出问题：winc 把 `C:/...` 当成 URL，
/// 静默卡住不弹窗；explorer 的 `/select,` 也会失效。调用外部程序前一律先过这里。
pub fn native_path(path: &str) -> String {
    path.replace('/', "\\")
}

/// 文件所在目录（文件给父目录，目录给它自己）。
pub fn working_dir(path: &str) -> String {
    let path = native_path(path);
    if paths::is_dir(&path) {
        path
    } else {
        paths::parent_of(&path)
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
        let p = native_path(p);
        if out.iter().any(|seen| seen.eq_ignore_ascii_case(&p)) {
            continue;
        }
        out.push(p);
    }
    out
}

/// winc 的启动参数：`fresh` 时 `-n`（另起进程 + 关掉标签恢复），否则 `--launcher`
/// 把文件交给已在运行的窗口；所有文件跟在后面，由同一条命令一次打开成多个标签。
fn winc_open_args(fresh: bool, files: &[String]) -> Vec<String> {
    let mut args: Vec<String> = Vec::with_capacity(files.len() + 1);
    args.push(if fresh { "-n" } else { "--launcher" }.to_string());
    args.extend(files.iter().map(|f| native_path(f)));
    args
}

/// 用 winc.exe 打开一个或多个文件 / 文件夹（同一条命令、同一个窗口）。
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
    let path = native_path(path);
    let path = path.as_str();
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
    let exe = crate::tools::preferred_powershell_exe();
    sysproc::spawn_window(&exe, &args)
        .map_err(|e| format!("启动 PowerShell 失败：{e}"))?;
    Ok(ActionOutcome {
        ok: true,
        message: format!("已在 PowerShell 中打开：{dir}"),
        command: format!(
            "{} -NoExit -ExecutionPolicy Bypass -Command \"{}\"",
            exe,
            script.replace('"', "\\\"")
        ),
    })
}

/// 强制用系统默认关联程序打开（忽略「打开程序」设置；文件夹仍交给资源管理器）。
pub fn open_with_default(path: &str) -> Result<ActionOutcome, String> {
    let path = native_path(path);
    let path = path.as_str();
    if !Path::new(path).exists() {
        return Err(format!("路径不存在：{path}"));
    }
    if paths::is_dir(path) {
        return reveal(path);
    }
    shell_execute(path)?;
    Ok(ActionOutcome {
        ok: true,
        message: format!("已用系统默认程序打开：{}", paths::name_of(path)),
        command: format!("ShellExecute(open) {path}"),
    })
}

/// 强制用 winc 打开（忽略「打开程序」设置；文件与文件夹都交给 winc）。
pub fn open_with_winc(settings: &Settings, path: &str) -> Result<ActionOutcome, String> {
    let path = native_path(path);
    if !Path::new(&path).exists() {
        return Err(format!("路径不存在：{path}"));
    }
    open_files_with_winc(settings, &[path])
}

/// FolderZipReplacer 的启动参数：把选中的 zip 作为唯一位置参数传入，
/// 由它填进「替换压缩包」区（待发送 zip）。
fn folder_zip_replacer_args(zip: &str) -> Vec<String> {
    vec![native_path(zip)]
}

/// 用 FolderZipReplacer 打开选中的 `.zip`：把压缩包直接传入它的「待发送 zip」区，
/// 之后可在 FolderZipReplacer 里选目标文件夹（本机或局域网远端）执行替换。
/// 仅接受已存在的 `.zip` 文件；FolderZipReplacer.exe 按配置或自动探测定位。
pub fn open_in_folder_zip_replacer(settings: &Settings, path: &str) -> Result<ActionOutcome, String> {
    let zip = native_path(path.trim());
    if zip.is_empty() {
        return Err("没有选中压缩包。".into());
    }
    if !Path::new(&zip).is_file() {
        return Err(format!("压缩包不存在：{zip}"));
    }
    let ext = paths::ext_of(&zip);
    if ext != "zip" {
        return Err(format!(
            "FolderZipReplacer 仅支持 .zip 压缩包（当前文件后缀：{}）",
            if ext.is_empty() { "无" } else { ext.as_str() }
        ));
    }
    let tool = crate::tools::locate_folder_zip_replacer(&settings.folder_zip_replacer_path)
        .ok_or_else(|| crate::tools::folder_zip_replacer_hint().to_string())?;
    let args = folder_zip_replacer_args(&zip);
    let dir = paths::parent_of(&tool.path);
    sysproc::spawn_window_in(&tool.path, &args, &dir)
        .map_err(|e| format!("启动 FolderZipReplacer 失败：{e}"))?;
    Ok(ActionOutcome {
        ok: true,
        message: format!("已发送到 FolderZipReplacer：{}", paths::name_of(&zip)),
        command: format!("\"{}\" \"{zip}\"", tool.path),
    })
}

/// 在独立的命令提示符窗口打开路径所在目录（文件取父目录）。
pub fn open_in_cmd(path: &str) -> Result<ActionOutcome, String> {
    let path = native_path(path);
    let path = path.as_str();
    if !Path::new(path).exists() {
        return Err(format!("路径不存在：{path}"));
    }
    let dir = working_dir(path);
    sysproc::spawn_window_in("cmd.exe", &["/K".to_string()], &dir)
        .map_err(|e| format!("启动命令提示符失败：{e}"))?;
    Ok(ActionOutcome {
        ok: true,
        message: format!("已在命令提示符中打开：{dir}"),
        command: format!("cmd.exe /K (cwd: {dir})"),
    })
}

/// 打开系统「打开方式」选择对话框（Windows `ShellExecute(openas)`）。
pub fn open_with_dialog(path: &str) -> Result<ActionOutcome, String> {
    let path = native_path(path);
    let path = path.as_str();
    if !Path::new(path).exists() {
        return Err(format!("路径不存在：{path}"));
    }
    if paths::is_dir(path) {
        return Err("「打开方式」仅适用于文件。".into());
    }
    #[cfg(windows)]
    {
        win_open::execute_verb(path, "openas").map_err(|ret| match ret {
            2 => "找不到该文件（错误 2）。".to_string(),
            31 => "该后缀没有关联程序，无法打开「打开方式」。".to_string(),
            n => format!("打开「打开方式」失败（ShellExecute 返回 {n}）。"),
        })?;
        Ok(ActionOutcome {
            ok: true,
            message: format!("已打开「打开方式」：{}", paths::name_of(path)),
            command: format!("ShellExecute(openas) {path}"),
        })
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("「打开方式」只支持 Windows。".into())
    }
}

/// 打开文件 / 文件夹的系统「属性」对话框。
pub fn show_properties(path: &str) -> Result<ActionOutcome, String> {
    let path = native_path(path);
    let path = path.as_str();
    if !Path::new(path).exists() {
        return Err(format!("路径不存在：{path}"));
    }
    #[cfg(windows)]
    {
        win_shell::properties(path)?;
        Ok(ActionOutcome {
            ok: true,
            message: format!("已打开属性：{}", paths::name_of(path)),
            command: format!("ShellExecuteEx(properties) {path}"),
        })
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        Err("「属性」对话框只支持 Windows。".into())
    }
}

/// 把一批文件 / 文件夹放入系统剪贴板（`CF_HDROP`，可直接粘贴到资源管理器）。
pub fn copy_files_to_clipboard(raw_paths: &[String]) -> Result<ActionOutcome, String> {
    let paths: Vec<String> = raw_paths
        .iter()
        .map(|p| native_path(p.trim()))
        .filter(|p| !p.is_empty())
        .collect();
    if paths.is_empty() {
        return Err("没有要复制的文件。".into());
    }
    for p in &paths {
        if !Path::new(p).exists() {
            return Err(format!("路径不存在：{p}"));
        }
    }
    #[cfg(windows)]
    {
        win_clipboard::set_file_drop(&paths)?;
        Ok(ActionOutcome {
            ok: true,
            message: if paths.len() == 1 {
                format!("已复制文件：{}", paths::name_of(&paths[0]))
            } else {
                format!("已复制 {} 个文件", paths.len())
            },
            command: format!("SetClipboardData(CF_HDROP) x{}", paths.len()),
        })
    }
    #[cfg(not(windows))]
    {
        let _ = paths;
        Err("复制文件到剪贴板只支持 Windows。".into())
    }
}

/// 管理员打开：先过后缀白名单，再 `Start-Process -Verb RunAs`。
pub fn open_elevated(settings: &Settings, path: &str) -> Result<ActionOutcome, String> {
    let path = native_path(path);
    let path = path.as_str();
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
            "Start-Process -FilePath {} -Verb RunAs -ArgumentList @('-NoExit','-ExecutionPolicy','Bypass','-EncodedCommand','{}')",
            ps_quote(&crate::tools::preferred_powershell_exe()),
            base64_utf16le(&inner),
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
    let out = sysproc::run(&crate::tools::preferred_powershell_exe(), &args)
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
    let path = native_path(path);
    let path = path.as_str();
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
    let out = sysproc::run(&crate::tools::preferred_powershell_exe(), &args)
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
    let path = native_path(path);
    let path = path.as_str();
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
        execute_verb(target, "open")
    }

    /// 用指定 verb 执行 ShellExecuteW（`open` / `openas` 等）。
    pub fn execute_verb(target: &str, verb: &str) -> Result<(), isize> {
        let op = wide(verb);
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
mod win_shell {
    //! ShellExecuteExW「properties」：打开系统属性对话框（不引 windows crate）。

    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    struct ShellExecuteInfoW {
        cb_size: u32,
        f_mask: u32,
        hwnd: *mut c_void,
        lp_verb: *const u16,
        lp_file: *const u16,
        lp_parameters: *const u16,
        lp_directory: *const u16,
        n_show: i32,
        h_inst_app: *mut c_void,
        lp_id_list: *mut c_void,
        lp_class: *const u16,
        hkey_class: *mut c_void,
        dw_hot_key: u32,
        h_icon_or_monitor: *mut c_void,
        h_process: *mut c_void,
    }

    #[link(name = "shell32")]
    unsafe extern "system" {
        fn ShellExecuteExW(info: *mut ShellExecuteInfoW) -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetLastError() -> u32;
    }

    const SEE_MASK_INVOKEIDLIST: u32 = 0x0000_000C;
    const SW_SHOWNORMAL: i32 = 1;

    fn wide(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    pub fn properties(path: &str) -> Result<(), String> {
        let verb = wide("properties");
        let file = wide(path);
        let mut info = ShellExecuteInfoW {
            cb_size: std::mem::size_of::<ShellExecuteInfoW>() as u32,
            f_mask: SEE_MASK_INVOKEIDLIST,
            hwnd: std::ptr::null_mut(),
            lp_verb: verb.as_ptr(),
            lp_file: file.as_ptr(),
            lp_parameters: std::ptr::null(),
            lp_directory: std::ptr::null(),
            n_show: SW_SHOWNORMAL,
            h_inst_app: std::ptr::null_mut(),
            lp_id_list: std::ptr::null_mut(),
            lp_class: std::ptr::null(),
            hkey_class: std::ptr::null_mut(),
            dw_hot_key: 0,
            h_icon_or_monitor: std::ptr::null_mut(),
            h_process: std::ptr::null_mut(),
        };
        let ok = unsafe { ShellExecuteExW(&mut info) };
        if ok == 0 {
            let err = unsafe { GetLastError() };
            return Err(format!("打开属性对话框失败（错误 {err}）。"));
        }
        Ok(())
    }
}

#[cfg(windows)]
mod win_clipboard {
    //! 系统剪贴板 `CF_HDROP`：复制文件 / 文件夹，让它能直接粘贴到资源管理器。

    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;

    #[repr(C)]
    struct DropFiles {
        p_files: u32,
        pt_x: i32,
        pt_y: i32,
        f_nc: i32,
        f_wide: i32,
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        fn OpenClipboard(hwnd: *mut c_void) -> i32;
        fn EmptyClipboard() -> i32;
        fn SetClipboardData(format: u32, mem: *mut c_void) -> *mut c_void;
        fn CloseClipboard() -> i32;
    }
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GlobalAlloc(flags: u32, bytes: usize) -> *mut c_void;
        fn GlobalLock(mem: *mut c_void) -> *mut c_void;
        fn GlobalUnlock(mem: *mut c_void) -> i32;
        fn GlobalFree(mem: *mut c_void) -> *mut c_void;
        fn GetLastError() -> u32;
    }

    const CF_HDROP: u32 = 15;
    /// GMEM_MOVEABLE | GMEM_ZEROINIT
    const GHND: u32 = 0x0042;

    pub fn set_file_drop(paths: &[String]) -> Result<(), String> {
        if paths.is_empty() {
            return Err("没有要复制的文件。".into());
        }
        let mut wide_paths: Vec<u16> = Vec::new();
        for p in paths {
            wide_paths.extend(std::ffi::OsStr::new(p).encode_wide());
            wide_paths.push(0);
        }
        wide_paths.push(0); // 列表以双 NUL 结尾
        let header = std::mem::size_of::<DropFiles>();
        let total = header + wide_paths.len() * 2;
        unsafe {
            // 剪贴板可能被别的程序短暂占用，重试几次。
            let mut opened = false;
            for _ in 0..8 {
                if OpenClipboard(std::ptr::null_mut()) != 0 {
                    opened = true;
                    break;
                }
                std::thread::sleep(std::time::Duration::from_millis(15));
            }
            if !opened {
                return Err(format!("无法打开剪贴板（错误 {}）。", GetLastError()));
            }
            let _ = EmptyClipboard();
            let mem = GlobalAlloc(GHND, total);
            if mem.is_null() {
                CloseClipboard();
                return Err("分配剪贴板内存失败。".into());
            }
            let raw = GlobalLock(mem);
            if raw.is_null() {
                GlobalFree(mem);
                CloseClipboard();
                return Err("锁定剪贴板内存失败。".into());
            }
            let ptr = raw as *mut u8;
            let df = DropFiles {
                p_files: header as u32,
                pt_x: 0,
                pt_y: 0,
                f_nc: 0,
                f_wide: 1,
            };
            std::ptr::write_unaligned(ptr as *mut DropFiles, df);
            let dst = ptr.add(header) as *mut u16;
            std::ptr::copy_nonoverlapping(wide_paths.as_ptr(), dst, wide_paths.len());
            GlobalUnlock(mem);
            let result = SetClipboardData(CF_HDROP, mem);
            CloseClipboard();
            if result.is_null() {
                GlobalFree(mem);
                return Err(format!("写入剪贴板失败（错误 {}）。", GetLastError()));
            }
        }
        Ok(())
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
        assert_eq!(working_dir(r"C:/work/a.txt"), r"C:\work");
    }

    #[test]
    fn native_path_converts_forward_slashes() {
        assert_eq!(native_path("C:/work/a.txt"), r"C:\work\a.txt");
        assert_eq!(native_path(r"C:\work\a.txt"), r"C:\work\a.txt");
        assert_eq!(native_path("//server/share/a"), r"\\server\share\a");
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
        // 搜索结果路径可能是正斜杠 / 混合分隔符：交给 winc 前必须统一成反斜杠，
        // 否则 winc 把 `C:/...` 当 URL，静默卡住不弹窗。
        let mixed = vec![
            "C:/Users/me/project/a.ts".to_string(),
            r"C:/Users/me/project\b.ts".to_string(),
        ];
        assert_eq!(
            winc_open_args(true, &mixed),
            vec![
                "-n".to_string(),
                r"C:\Users\me\project\a.ts".to_string(),
                r"C:\Users\me\project\b.ts".to_string(),
            ]
        );
    }

    #[test]
    fn dedupes_open_paths_case_insensitively() {
        let raw = vec![
            r"C:\work\a.txt".to_string(),
            r"  c:\WORK\A.TXT  ".to_string(),
            String::new(),
            "C:/work/b.txt".to_string(),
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

    #[test]
    fn new_shell_actions_reject_missing_and_invalid_inputs() {
        let missing = std::env::temp_dir()
            .join("valise-definitely-missing-extra-xyz.txt")
            .to_string_lossy()
            .to_string();
        assert!(open_with_default(&missing).is_err());
        assert!(open_with_winc(&Settings::default(), &missing).is_err());
        assert!(open_in_cmd(&missing).is_err());
        assert!(open_with_dialog(&missing).is_err());
        assert!(show_properties(&missing).is_err());
        assert!(copy_files_to_clipboard(&[]).is_err());
        assert!(copy_files_to_clipboard(&["  ".into()]).is_err());
        assert!(copy_files_to_clipboard(&[missing]).is_err());

        let dir = std::env::temp_dir().to_string_lossy().to_string();
        let err = open_with_dialog(&dir).unwrap_err();
        assert!(err.contains("仅适用于文件"), "unexpected error: {err}");
    }

    /// FolderZipReplacer 只接受位置参数形式的 zip 路径（正斜杠先统一成反斜杠）。
    #[test]
    fn folder_zip_replacer_args_pass_selected_zip() {
        assert_eq!(
            folder_zip_replacer_args("C:/pkg/app.zip"),
            vec![r"C:\pkg\app.zip".to_string()]
        );
        assert_eq!(
            folder_zip_replacer_args(r"C:\pkg\app.zip"),
            vec![r"C:\pkg\app.zip".to_string()]
        );
    }

    /// 非 .zip / 不存在的路径在启动 FolderZipReplacer 前就被拦下。
    #[test]
    fn open_in_folder_zip_replacer_rejects_invalid_inputs() {
        let settings = Settings::default();
        let err = open_in_folder_zip_replacer(&settings, "").unwrap_err();
        assert!(err.contains("没有选中"), "unexpected error: {err}");

        let missing = std::env::temp_dir()
            .join("valise-definitely-missing-pkg.zip")
            .to_string_lossy()
            .to_string();
        let err = open_in_folder_zip_replacer(&settings, &missing).unwrap_err();
        assert!(err.contains("压缩包不存在"), "unexpected error: {err}");

        let txt = std::env::temp_dir().join("valise-fzr-not-a-zip.txt");
        std::fs::write(&txt, b"x").unwrap();
        let txt_s = txt.to_string_lossy().to_string();
        let err = open_in_folder_zip_replacer(&settings, &txt_s).unwrap_err();
        assert!(err.contains(".zip"), "unexpected error: {err}");
        let _ = std::fs::remove_file(&txt);
    }
}

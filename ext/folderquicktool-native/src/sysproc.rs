//! 子进程封装：按用途分成三种启动方式。
//!
//! * `run`：**不能有窗口**的（`fd` / `rg` / 一次性命令），要读输出。
//!   Windows 上从 GUI 进程拉起控制台程序会闪一个黑框，用 `CREATE_NO_WINDOW`
//!   （0x0800_0000）就能完全避免。
//! * `spawn_window`：**就是要开一个窗口给用户用**的（`powershell -NoExit`）。
//!   这类绝不能带 `CREATE_NO_WINDOW`——那会给它一个创建好但永不显示的控制台，
//!   进程活着、窗口不出现，用户只看到界面上「已打开」的提示；
//!   也不能重定向 stdin——stdin 指向 NUL 时交互式 PowerShell 读到 EOF 会立刻退出。
//! * `spawn_raw`：命令行**自己解析**的程序（`explorer.exe`）。按 Windows 规则
//!   重新加引号 + `\"` 转义会让它解析错，必须原样透传。

use std::process::{Command, Output, Stdio};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// 让这个子进程不创建控制台窗口（Windows）。
pub fn hide_console(cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(windows))]
    {
        let _ = cmd;
    }
}

/// 运行并等待，捕获 stdout / stderr，无窗口。
pub fn run(program: &str, args: &[String]) -> std::io::Result<Output> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);
    cmd.output()
}

/// 在指定工作目录下运行并等待（`svn status/log/diff` 依赖当前目录决定输出路径的基准）。
pub fn run_in(cwd: &str, program: &str, args: &[String]) -> std::io::Result<Output> {
    let mut cmd = Command::new(program);
    cmd.current_dir(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    hide_console(&mut cmd);
    cmd.output()
}

/// 启动一个自带窗口的控制台程序（`powershell -NoExit`），不等待。
///
/// 不设 `creation_flags`（否则窗口被隐藏），也不碰 stdio（继承即可，
/// 让子进程拿到自己那块新控制台的输入输出）。父进程是 GUI，没有控制台，
/// 子进程会由系统分配一个新的控制台窗口——这才是用户看到的那个 PowerShell。
pub fn spawn_window(program: &str, args: &[String]) -> std::io::Result<()> {
    Command::new(program).args(args).spawn().map(|_| ())
}

/// 用**原样命令行**启动，不等待（`explorer.exe` 这类自己解析命令行的程序）。
pub fn spawn_raw(program: &str, raw: &str) -> std::io::Result<()> {
    let mut cmd = Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.raw_arg(raw);
    }
    #[cfg(not(windows))]
    cmd.arg(raw);
    cmd.spawn().map(|_| ())
}

/// 一行命令的可读形式，用于在界面上展示「实际执行了什么」。
pub fn preview(program: &str, args: &[String]) -> String {
    let mut out = String::new();
    out.push_str(&quote_arg(program));
    for a in args {
        out.push(' ');
        out.push_str(&quote_arg(a));
    }
    out
}

fn quote_arg(s: &str) -> String {
    if s.is_empty() {
        return "\"\"".into();
    }
    if s.chars().any(|c| c.is_whitespace() || c == '"') {
        format!("\"{}\"", s.replace('"', "\\\""))
    } else {
        s.to_string()
    }
}

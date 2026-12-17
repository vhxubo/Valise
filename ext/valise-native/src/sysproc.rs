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
use std::time::{Duration, Instant};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;
#[cfg(windows)]
const CREATE_NEW_CONSOLE: u32 = 0x0000_0010;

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

/// 运行并等待，带超时（桌面 Agent 启动器可能等待应用就绪）；超时会结束子进程并返回 `TimedOut`。
pub fn run_timeout(
    program: &str,
    args: &[String],
    cwd: Option<&str>,
    timeout: Duration,
) -> std::io::Result<Output> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    hide_console(&mut cmd);
    let mut child = cmd.spawn()?;
    let deadline = Instant::now() + timeout;
    loop {
        if child.try_wait()?.is_some() {
            return child.wait_with_output();
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                format!("等待命令超过 {} 秒", timeout.as_secs()),
            ));
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

/// 启动一个自带窗口的控制台程序（`powershell -NoExit`），不等待。
///
/// 不设 `CREATE_NO_WINDOW`（否则窗口被隐藏），也不碰 stdio（继承即可，
/// 让子进程拿到自己那块新控制台的输入输出）。强制 `CREATE_NEW_CONSOLE`：
/// 父进程（或开发时从终端里启动的 `nsh run`）自己挂着控制台时，子进程默认会
/// 继承父控制台而不是开新窗口——用户只看到「已打开」提示、看不到 PowerShell 窗口。
/// 显式分配新控制台后，无论 Valise 怎么启动都能弹出独立的 PowerShell 终端窗口。
pub fn spawn_window(program: &str, args: &[String]) -> std::io::Result<()> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NEW_CONSOLE);
    }
    cmd.spawn().map(|_| ())
}

/// 同 `spawn_window`，但指定子进程工作目录（cmd.exe 直接落在目标文件夹）。
pub fn spawn_window_in(program: &str, args: &[String], cwd: &str) -> std::io::Result<()> {
    let mut cmd = Command::new(program);
    cmd.args(args).current_dir(cwd);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NEW_CONSOLE);
    }
    cmd.spawn().map(|_| ())
}

/// 启动一个 GUI 程序并立即返回（不等待、不分配控制台、不继承标准流）。
/// 用于把 URL 作为参数交给 Agent 桌面端启动器。
pub fn spawn_detached(program: &str, args: &[String]) -> std::io::Result<()> {
    spawn_detached_env(program, args, None, &[])
}

/// 同 `spawn_detached`，但指定工作目录（桌面 Agent 应用按 cwd 识别项目时使用）。
pub fn spawn_detached_in(program: &str, args: &[String], cwd: &str) -> std::io::Result<()> {
    spawn_detached_env(program, args, Some(cwd), &[])
}

/// 同 `spawn_detached`，可附带工作目录与环境变量（如 T3 Code 的 Electron-as-Node 入口）。
pub fn spawn_detached_env(
    program: &str,
    args: &[String],
    cwd: Option<&str>,
    envs: &[(&str, &str)],
) -> std::io::Result<()> {
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    if let Some(dir) = cwd {
        if !dir.is_empty() {
            cmd.current_dir(dir);
        }
    }
    for (key, value) in envs {
        cmd.env(key, value);
    }
    cmd.spawn().map(|_| ())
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

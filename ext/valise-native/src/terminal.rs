//! 内置真实终端：每个标签绑定一个文件夹，通过 Windows ConPTY 启动真正的 shell。
//!
//! 默认按 PowerShell 7 → Windows PowerShell → cmd 的顺序选用本机可用的 shell，
//! 用户可在设置里强制指定；具体探测逻辑在 `tools`。
//!
//! * ConPTY（`CreatePseudoConsole`）负责伪控制台：真实 shell / PSReadLine / 任意交互程序都在里面运行；
//! * 输出字节流在这里用 `vte` 解析成屏幕网格（光标移动、清屏、SGR 颜色、备用屏等），
//!   轮询时只回传渲染好的行与样式片段，TSX 按行绘制；
//! * 键盘输入由 TSX 翻译成终端字节序列，经输入管道原样送给 ConPTY。

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex, Weak};

use unicode_width::UnicodeWidthChar;
use vte::{Params, Parser, Perform};

use crate::model::*;

/// 按 Windows 命令行规则给单个参数加引号（必要时转义引号前的反斜杠）。
fn quote_win_arg(arg: &str) -> String {
    if arg.is_empty() {
        return "\"\"".into();
    }
    if !arg.chars().any(|c| c.is_whitespace() || c == '"') {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    let mut backslashes = 0usize;
    for ch in arg.chars() {
        match ch {
            '\\' => {
                backslashes += 1;
                out.push('\\');
            }
            '"' => {
                out.push_str(&"\\".repeat(backslashes + 1));
                out.push('"');
                backslashes = 0;
            }
            _ => {
                backslashes = 0;
                out.push(ch);
            }
        }
    }
    out.push_str(&"\\".repeat(backslashes));
    out.push('"');
    out
}

#[cfg(windows)]
mod conpty {
    use std::ffi::{c_void, OsStr};
    use std::mem::size_of;
    use std::os::windows::ffi::OsStrExt;
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, HANDLE};
    use windows_sys::Win32::Storage::FileSystem::{ReadFile, WriteFile};
    use windows_sys::Win32::System::Console::{
        ClosePseudoConsole, CreatePseudoConsole, ResizePseudoConsole, COORD, HPCON,
    };
    use windows_sys::Win32::System::Pipes::CreatePipe;
    use windows_sys::Win32::System::Threading::{
        CreateProcessW, DeleteProcThreadAttributeList, InitializeProcThreadAttributeList,
        TerminateProcess, UpdateProcThreadAttribute, EXTENDED_STARTUPINFO_PRESENT,
        LPPROC_THREAD_ATTRIBUTE_LIST, PROCESS_INFORMATION, PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE,
        STARTF_USESTDHANDLES, STARTUPINFOEXW,
    };

    pub struct Spawned {
        pub hpc: isize,
        pub input_write: isize,
        pub output_read: isize,
        pub process: isize,
        pub pid: u32,
    }

    fn wide(s: &str) -> Vec<u16> {
        OsStr::new(s).encode_wide().chain(std::iter::once(0)).collect()
    }

    /// 把「当前进程环境 + 覆盖项」拼成 CreateProcessW 需要的 UTF-16 双空结尾环境块。
    fn env_block(overrides: &[(String, String)]) -> Vec<u16> {
        use std::collections::BTreeMap;

        let mut map: BTreeMap<String, (String, String)> = BTreeMap::new();
        for (k, v) in std::env::vars_os() {
            let key = k.to_string_lossy().to_string();
            let val = v.to_string_lossy().to_string();
            map.insert(key.to_ascii_uppercase(), (key, val));
        }
        for (k, v) in overrides {
            map.insert(k.to_ascii_uppercase(), (k.clone(), v.clone()));
        }
        let mut out: Vec<u16> = Vec::new();
        for (_, (k, v)) in map {
            out.extend(format!("{k}={v}").encode_utf16());
            out.push(0);
        }
        out.push(0);
        out
    }

    pub fn spawn(
        cwd: &str,
        cols: usize,
        rows: usize,
        exe: &str,
        args: &[String],
        env: Option<&[(String, String)]>,
    ) -> Result<Spawned, String> {
        // 可执行文件加引号，参数按 Windows 规则逐个转义（路径含空格也能正确传入）。
        let mut cmdline = format!("\"{exe}\"");
        for arg in args {
            cmdline.push(' ');
            cmdline.push_str(&super::quote_win_arg(arg));
        }
        spawn_line(cwd, cols, rows, &cmdline, env)
    }

    /// 用完整命令行启动（`cmd /s /c` 这类需要自己控制引号语义的调用方使用）。
    /// `env` 非空时用「当前环境 + 覆盖项」构造环境块传给子进程（例如前置 PATH 切换 Node 版本）。
    pub fn spawn_line(
        cwd: &str,
        cols: usize,
        rows: usize,
        cmdline: &str,
        env: Option<&[(String, String)]>,
    ) -> Result<Spawned, String> {
        let env_w = env.map(env_block);
        unsafe {
            let mut in_read: HANDLE = null_mut();
            let mut in_write: HANDLE = null_mut();
            let mut out_read: HANDLE = null_mut();
            let mut out_write: HANDLE = null_mut();
            if CreatePipe(&mut in_read, &mut in_write, null(), 0) == 0 {
                return Err(format!("创建输入管道失败（错误 {}）", GetLastError()));
            }
            if CreatePipe(&mut out_read, &mut out_write, null(), 0) == 0 {
                CloseHandle(in_read);
                CloseHandle(in_write);
                return Err(format!("创建输出管道失败（错误 {}）", GetLastError()));
            }

            let mut hpc: HPCON = 0;
            let size = COORD {
                X: cols as i16,
                Y: rows as i16,
            };
            let hr = CreatePseudoConsole(size, in_read, out_write, 0, &mut hpc);
            if hr < 0 {
                CloseHandle(in_read);
                CloseHandle(in_write);
                CloseHandle(out_read);
                CloseHandle(out_write);
                return Err(format!("CreatePseudoConsole 失败（0x{:08X}）", hr as u32));
            }
            // 伪控制台已持有管道另一端的副本，父进程关掉多余句柄。
            CloseHandle(in_read);
            CloseHandle(out_write);

            let mut attr_size: usize = 0;
            InitializeProcThreadAttributeList(null_mut(), 1, 0, &mut attr_size);
            let mut attr_buf: Vec<u8> = vec![0; attr_size];
            let attr_list = attr_buf.as_mut_ptr() as LPPROC_THREAD_ATTRIBUTE_LIST;
            if InitializeProcThreadAttributeList(attr_list, 1, 0, &mut attr_size) == 0 {
                let err = GetLastError();
                ClosePseudoConsole(hpc);
                CloseHandle(in_write);
                CloseHandle(out_read);
                return Err(format!("初始化进程属性失败（错误 {err}）"));
            }
            if UpdateProcThreadAttribute(
                attr_list,
                0,
                PROC_THREAD_ATTRIBUTE_PSEUDOCONSOLE as usize,
                hpc as *const c_void,
                size_of::<HPCON>(),
                null_mut(),
                null(),
            ) == 0
            {
                let err = GetLastError();
                DeleteProcThreadAttributeList(attr_list);
                ClosePseudoConsole(hpc);
                CloseHandle(in_write);
                CloseHandle(out_read);
                return Err(format!("绑定伪控制台属性失败（错误 {err}）"));
            }

            let mut si: STARTUPINFOEXW = std::mem::zeroed();
            si.StartupInfo.cb = size_of::<STARTUPINFOEXW>() as u32;
            // 不给子进程继承父进程的标准句柄：所有输入输出都交给伪控制台。
            si.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
            si.StartupInfo.hStdInput = null_mut();
            si.StartupInfo.hStdOutput = null_mut();
            si.StartupInfo.hStdError = null_mut();
            si.lpAttributeList = attr_list;

            let mut cmd_w = wide(cmdline);
            let cwd_w = wide(cwd);
            let env_ptr = env_w
                .as_ref()
                .map(|b| b.as_ptr() as *const c_void)
                .unwrap_or(null());
            let mut flags = EXTENDED_STARTUPINFO_PRESENT;
            if env_w.is_some() {
                flags |= 0x0000_0400; // CREATE_UNICODE_ENVIRONMENT
            }

            let mut pi: PROCESS_INFORMATION = std::mem::zeroed();
            let ok = CreateProcessW(
                null(),
                cmd_w.as_mut_ptr(),
                null(),
                null(),
                0,
                flags,
                env_ptr,
                cwd_w.as_ptr(),
                &si.StartupInfo,
                &mut pi,
            );
            DeleteProcThreadAttributeList(attr_list);
            if ok == 0 {
                let err = GetLastError();
                ClosePseudoConsole(hpc);
                CloseHandle(in_write);
                CloseHandle(out_read);
                return Err(format!("启动终端失败（错误 {err}）"));
            }
            CloseHandle(pi.hThread);

            Ok(Spawned {
                hpc,
                input_write: in_write as isize,
                output_read: out_read as isize,
                process: pi.hProcess as isize,
                pid: pi.dwProcessId,
            })
        }
    }

    pub fn write(handle: isize, bytes: &[u8]) -> Result<(), String> {
        unsafe {
            let mut offset = 0usize;
            while offset < bytes.len() {
                let mut written: u32 = 0;
                let chunk = &bytes[offset..];
                let ok = WriteFile(
                    handle as HANDLE,
                    chunk.as_ptr(),
                    chunk.len() as u32,
                    &mut written,
                    null_mut(),
                );
                if ok == 0 || written == 0 {
                    return Err(format!("写入终端失败（错误 {}）", GetLastError()));
                }
                offset += written as usize;
            }
            Ok(())
        }
    }

    pub fn read_chunk(handle: isize, buf: &mut [u8]) -> usize {
        unsafe {
            let mut n: u32 = 0;
            let ok = ReadFile(
                handle as HANDLE,
                buf.as_mut_ptr(),
                buf.len() as u32,
                &mut n,
                null_mut(),
            );
            if ok == 0 {
                0
            } else {
                n as usize
            }
        }
    }

    pub fn resize(hpc: isize, cols: usize, rows: usize) -> Result<(), String> {
        unsafe {
            let hr = ResizePseudoConsole(
                hpc as HPCON,
                COORD {
                    X: cols as i16,
                    Y: rows as i16,
                },
            );
            if hr < 0 {
                Err(format!("调整终端尺寸失败（0x{:08X}）", hr as u32))
            } else {
                Ok(())
            }
        }
    }

    pub fn close_handle(handle: isize) {
        unsafe {
            CloseHandle(handle as HANDLE);
        }
    }

    pub fn terminate_process(process: isize) {
        unsafe {
            TerminateProcess(process as HANDLE, 1);
        }
    }

    pub fn close_pseudo(hpc: isize) {
        unsafe {
            ClosePseudoConsole(hpc as HPCON);
        }
    }
}

// ---- 屏幕模拟器 ----------------------------------------------------------

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Color {
    Default,
    Indexed(u8),
    Rgb(u8, u8, u8),
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Style {
    fg: Color,
    bg: Color,
    bold: bool,
    dim: bool,
    italic: bool,
    underline: bool,
    inverse: bool,
}

impl Default for Style {
    fn default() -> Self {
        Style {
            fg: Color::Default,
            bg: Color::Default,
            bold: false,
            dim: false,
            italic: false,
            underline: false,
            inverse: false,
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct Cell {
    ch: char,
    style: Style,
    continuation: bool,
}

impl Cell {
    fn blank(style: Style) -> Self {
        Cell {
            ch: ' ',
            style: Style {
                fg: Color::Default,
                bg: style.bg,
                ..Style::default()
            },
            continuation: false,
        }
    }
}

const PALETTE: [&str; 16] = [
    "#0c0c0c", "#c50f1f", "#13a10e", "#c19c00", "#0037da", "#881798", "#3a96dd", "#cccccc",
    "#767676", "#e74856", "#16c60c", "#f9f1a5", "#3b78ff", "#b4009e", "#61d6d6", "#f2f2f2",
];

fn color_hex(color: Color, default: &str) -> String {
    match color {
        Color::Default => default.to_string(),
        Color::Indexed(i) => {
            if i < 16 {
                PALETTE[i as usize].to_string()
            } else if i < 232 {
                let n = (i as usize) - 16;
                let levels = [0u8, 95, 135, 175, 215, 255];
                let r = levels[n / 36];
                let g = levels[(n / 6) % 6];
                let b = levels[n % 6];
                format!("#{r:02x}{g:02x}{b:02x}")
            } else {
                let v = 8 + (i as usize - 232) * 10;
                let v = v.min(255) as u8;
                format!("#{v:02x}{v:02x}{v:02x}")
            }
        }
        Color::Rgb(r, g, b) => format!("#{r:02x}{g:02x}{b:02x}"),
    }
}

struct Emulator {
    cols: usize,
    rows: usize,
    grid: Vec<Cell>,
    cursor_x: usize,
    cursor_y: usize,
    saved_x: usize,
    saved_y: usize,
    style: Style,
    cursor_visible: bool,
    wrap_pending: bool,
    scroll_top: usize,
    scroll_bottom: usize,
    alt: bool,
    saved_screen: Option<(Vec<Cell>, usize, usize)>,
}

impl Emulator {
    fn new(cols: usize, rows: usize) -> Self {
        let cols = cols.max(2);
        let rows = rows.max(1);
        Emulator {
            cols,
            rows,
            grid: vec![Cell::blank(Style::default()); cols * rows],
            cursor_x: 0,
            cursor_y: 0,
            saved_x: 0,
            saved_y: 0,
            style: Style::default(),
            cursor_visible: true,
            wrap_pending: false,
            scroll_top: 0,
            scroll_bottom: rows - 1,
            alt: false,
            saved_screen: None,
        }
    }

    fn blank_cell(&self) -> Cell {
        Cell::blank(self.style)
    }

    fn idx(&self, x: usize, y: usize) -> usize {
        y * self.cols + x
    }

    fn blank_grid(&self) -> Vec<Cell> {
        vec![Cell::blank(Style::default()); self.cols * self.rows]
    }

    fn resize(&mut self, cols: usize, rows: usize) {
        let cols = cols.max(2);
        let rows = rows.max(1);
        if cols == self.cols && rows == self.rows {
            return;
        }
        let mut next = vec![Cell::blank(Style::default()); cols * rows];
        let copy_cols = self.cols.min(cols);
        let copy_rows = self.rows.min(rows);
        for y in 0..copy_rows {
            for x in 0..copy_cols {
                next[y * cols + x] = self.grid[y * self.cols + x];
            }
        }
        self.cols = cols;
        self.rows = rows;
        self.grid = next;
        self.cursor_x = self.cursor_x.min(cols - 1);
        self.cursor_y = self.cursor_y.min(rows - 1);
        self.scroll_top = 0;
        self.scroll_bottom = rows - 1;
        self.wrap_pending = false;
    }

    fn move_to(&mut self, x: usize, y: usize) {
        self.cursor_x = x.min(self.cols - 1);
        self.cursor_y = y.min(self.rows - 1);
        self.wrap_pending = false;
    }

    fn scroll_up(&mut self, n: usize) {
        let n = n.min(self.scroll_bottom - self.scroll_top + 1);
        if n == 0 {
            return;
        }
        let cols = self.cols;
        for y in self.scroll_top..=self.scroll_bottom - n {
            let src = y + n;
            for x in 0..cols {
                self.grid[y * cols + x] = self.grid[src * cols + x];
            }
        }
        let blank = self.blank_cell();
        for y in (self.scroll_bottom + 1 - n)..=self.scroll_bottom {
            for x in 0..self.cols {
                self.grid[y * cols + x] = blank;
            }
        }
    }

    fn scroll_down(&mut self, n: usize) {
        let n = n.min(self.scroll_bottom - self.scroll_top + 1);
        if n == 0 {
            return;
        }
        let cols = self.cols;
        for y in ((self.scroll_top + n)..=self.scroll_bottom).rev() {
            let src = y - n;
            for x in 0..cols {
                self.grid[y * cols + x] = self.grid[src * cols + x];
            }
        }
        let blank = self.blank_cell();
        for y in self.scroll_top..self.scroll_top + n {
            for x in 0..self.cols {
                self.grid[y * cols + x] = blank;
            }
        }
    }

    fn line_feed(&mut self) {
        self.wrap_pending = false;
        if self.cursor_y == self.scroll_bottom {
            self.scroll_up(1);
        } else if self.cursor_y + 1 < self.rows {
            self.cursor_y += 1;
        }
    }

    fn reverse_index(&mut self) {
        self.wrap_pending = false;
        if self.cursor_y == self.scroll_top {
            self.scroll_down(1);
        } else if self.cursor_y > 0 {
            self.cursor_y -= 1;
        }
    }

    fn put_char(&mut self, c: char) {
        let width = UnicodeWidthChar::width(c).unwrap_or(1);
        if width == 0 {
            return;
        }
        if self.wrap_pending {
            self.wrap_pending = false;
            self.cursor_x = 0;
            self.line_feed();
        }
        if width > 1 && self.cursor_x + width > self.cols {
            self.cursor_x = 0;
            self.line_feed();
        }
        let style = self.style;
        let x = self.cursor_x;
        let y = self.cursor_y;
        let i = self.idx(x, y);
        self.grid[i] = Cell {
            ch: c,
            style,
            continuation: false,
        };
        if width == 2 && x + 1 < self.cols {
            let j = self.idx(x + 1, y);
            self.grid[j] = Cell {
                ch: ' ',
                style,
                continuation: true,
            };
        }
        let next = x + width;
        if next >= self.cols {
            self.cursor_x = self.cols - 1;
            self.wrap_pending = true;
        } else {
            self.cursor_x = next;
        }
    }

    fn erase_cells(&mut self, x0: usize, x1_exclusive: usize, y: usize) {
        let blank = self.blank_cell();
        let end = x1_exclusive.min(self.cols);
        for x in x0..end {
            let i = self.idx(x, y);
            self.grid[i] = blank;
        }
    }

    fn erase_line(&mut self, mode: usize) {
        let y = self.cursor_y;
        match mode {
            0 => {
                self.erase_cells(self.cursor_x, self.cols, y);
            }
            1 => {
                self.erase_cells(0, self.cursor_x + 1, y);
            }
            _ => {
                self.erase_cells(0, self.cols, y);
            }
        }
    }

    fn erase_display(&mut self, mode: usize) {
        let y = self.cursor_y;
        match mode {
            0 => {
                self.erase_cells(self.cursor_x, self.cols, y);
                let blank = self.blank_cell();
                for yy in (y + 1)..self.rows {
                    for x in 0..self.cols {
                        let i = self.idx(x, yy);
                        self.grid[i] = blank;
                    }
                }
            }
            1 => {
                self.erase_cells(0, self.cursor_x + 1, y);
                let blank = self.blank_cell();
                for yy in 0..y {
                    for x in 0..self.cols {
                        let i = self.idx(x, yy);
                        self.grid[i] = blank;
                    }
                }
            }
            _ => {
                let blank = self.blank_cell();
                for i in 0..self.grid.len() {
                    self.grid[i] = blank;
                }
            }
        }
    }

    fn insert_chars(&mut self, n: usize) {
        let n = n.min(self.cols - self.cursor_x);
        let y = self.cursor_y;
        let x = self.cursor_x;
        for cx in ((x + n)..self.cols).rev() {
            let dst = self.idx(cx, y);
            let src = self.idx(cx - n, y);
            self.grid[dst] = self.grid[src];
        }
        self.erase_cells(x, x + n, y);
    }

    fn delete_chars(&mut self, n: usize) {
        let n = n.min(self.cols - self.cursor_x);
        let y = self.cursor_y;
        let x = self.cursor_x;
        for cx in x..(self.cols - n) {
            let dst = self.idx(cx, y);
            let src = self.idx(cx + n, y);
            self.grid[dst] = self.grid[src];
        }
        self.erase_cells(self.cols - n, self.cols, y);
    }

    fn insert_lines(&mut self, n: usize) {
        let y = self.cursor_y;
        if y < self.scroll_top || y > self.scroll_bottom {
            return;
        }
        let n = n.min(self.scroll_bottom - y + 1);
        for yy in ((y + n)..=self.scroll_bottom).rev() {
            for x in 0..self.cols {
                let dst = self.idx(x, yy);
                let src = self.idx(x, yy - n);
                self.grid[dst] = self.grid[src];
            }
        }
        let blank = self.blank_cell();
        for yy in y..(y + n).min(self.scroll_bottom + 1) {
            for x in 0..self.cols {
                let i = self.idx(x, yy);
                self.grid[i] = blank;
            }
        }
    }

    fn delete_lines(&mut self, n: usize) {
        let y = self.cursor_y;
        if y < self.scroll_top || y > self.scroll_bottom {
            return;
        }
        let n = n.min(self.scroll_bottom - y + 1);
        for yy in y..=(self.scroll_bottom - n) {
            for x in 0..self.cols {
                let dst = self.idx(x, yy);
                let src = self.idx(x, yy + n);
                self.grid[dst] = self.grid[src];
            }
        }
        let blank = self.blank_cell();
        for yy in (self.scroll_bottom + 1 - n)..=self.scroll_bottom {
            for x in 0..self.cols {
                let i = self.idx(x, yy);
                self.grid[i] = blank;
            }
        }
    }

    fn enter_alt(&mut self) {
        if self.alt {
            return;
        }
        let blank = self.blank_grid();
        let old = std::mem::replace(&mut self.grid, blank);
        self.saved_screen = Some((old, self.cursor_x, self.cursor_y));
        self.alt = true;
        self.cursor_x = 0;
        self.cursor_y = 0;
        self.wrap_pending = false;
    }

    fn leave_alt(&mut self) {
        if !self.alt {
            return;
        }
        self.alt = false;
        if let Some((grid, x, y)) = self.saved_screen.take() {
            if grid.len() == self.cols * self.rows {
                self.grid = grid;
                self.cursor_x = x.min(self.cols - 1);
                self.cursor_y = y.min(self.rows - 1);
            }
        }
        self.wrap_pending = false;
    }

    fn reset(&mut self) {
        self.grid = self.blank_grid();
        self.cursor_x = 0;
        self.cursor_y = 0;
        self.scroll_top = 0;
        self.scroll_bottom = self.rows - 1;
        self.style = Style::default();
        self.cursor_visible = true;
        self.wrap_pending = false;
        self.alt = false;
        self.saved_screen = None;
    }

    fn apply_sgr(&mut self, params: &Params) {
        let flat: Vec<u16> = params.iter().flat_map(|p| p.iter().copied()).collect();
        if flat.is_empty() {
            self.style = Style::default();
            return;
        }
        let mut i = 0usize;
        while i < flat.len() {
            let code = flat[i];
            match code {
                0 => self.style = Style::default(),
                1 => self.style.bold = true,
                2 => self.style.dim = true,
                3 => self.style.italic = true,
                4 => self.style.underline = true,
                7 => self.style.inverse = true,
                22 => {
                    self.style.bold = false;
                    self.style.dim = false;
                }
                23 => self.style.italic = false,
                24 => self.style.underline = false,
                27 => self.style.inverse = false,
                30..=37 => self.style.fg = Color::Indexed((code - 30) as u8),
                39 => self.style.fg = Color::Default,
                40..=47 => self.style.bg = Color::Indexed((code - 40) as u8),
                49 => self.style.bg = Color::Default,
                90..=97 => self.style.fg = Color::Indexed((code - 90 + 8) as u8),
                100..=107 => self.style.bg = Color::Indexed((code - 100 + 8) as u8),
                38 | 48 => {
                    let is_fg = code == 38;
                    if i + 1 < flat.len() {
                        match flat[i + 1] {
                            5 if i + 2 < flat.len() => {
                                let c = Color::Indexed(flat[i + 2].min(255) as u8);
                                if is_fg {
                                    self.style.fg = c;
                                } else {
                                    self.style.bg = c;
                                }
                                i += 2;
                            }
                            2 if i + 4 < flat.len() => {
                                let c = Color::Rgb(
                                    flat[i + 2].min(255) as u8,
                                    flat[i + 3].min(255) as u8,
                                    flat[i + 4].min(255) as u8,
                                );
                                if is_fg {
                                    self.style.fg = c;
                                } else {
                                    self.style.bg = c;
                                }
                                i += 4;
                            }
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
            i += 1;
        }
    }

    fn handle_csi(&mut self, params: &Params, intermediates: &[u8], action: char) {
        let private = intermediates.contains(&b'?');
        let p1 = |default: usize| num_param(params, 0, default);
        let p2 = |default: usize| num_param(params, 1, default);
        if private {
            match action {
                'h' | 'l' => {
                    let enable = action == 'h';
                    for group in params.iter() {
                        let code = group.first().copied().unwrap_or(0);
                        match code {
                            25 => self.cursor_visible = enable,
                            47 | 1047 | 1049 => {
                                if enable {
                                    if code == 1049 {
                                        self.saved_x = self.cursor_x;
                                        self.saved_y = self.cursor_y;
                                    }
                                    self.enter_alt();
                                } else {
                                    self.leave_alt();
                                    if code == 1049 {
                                        self.move_to(self.saved_x, self.saved_y);
                                    }
                                }
                            }
                            1048 => {
                                if enable {
                                    self.saved_x = self.cursor_x;
                                    self.saved_y = self.cursor_y;
                                } else {
                                    self.move_to(self.saved_x, self.saved_y);
                                }
                            }
                            _ => {}
                        }
                    }
                }
                _ => {}
            }
            return;
        }
        match action {
            'A' => {
                let n = p1(1);
                self.cursor_y = self.cursor_y.saturating_sub(n);
                self.wrap_pending = false;
            }
            'B' => {
                let n = p1(1);
                self.cursor_y = (self.cursor_y + n).min(self.rows - 1);
                self.wrap_pending = false;
            }
            'C' => {
                let n = p1(1);
                self.cursor_x = (self.cursor_x + n).min(self.cols - 1);
                self.wrap_pending = false;
            }
            'D' => {
                let n = p1(1);
                self.cursor_x = self.cursor_x.saturating_sub(n);
                self.wrap_pending = false;
            }
            'E' => {
                let n = p1(1);
                self.cursor_y = (self.cursor_y + n).min(self.rows - 1);
                self.cursor_x = 0;
                self.wrap_pending = false;
            }
            'F' => {
                let n = p1(1);
                self.cursor_y = self.cursor_y.saturating_sub(n);
                self.cursor_x = 0;
                self.wrap_pending = false;
            }
            'G' | '`' => {
                let n = p1(1);
                self.cursor_x = (n - 1).min(self.cols - 1);
                self.wrap_pending = false;
            }
            'd' => {
                let n = p1(1);
                self.cursor_y = (n - 1).min(self.rows - 1);
                self.wrap_pending = false;
            }
            'H' | 'f' => {
                let row = p1(1).saturating_sub(1).min(self.rows - 1);
                let col = p2(1).saturating_sub(1).min(self.cols - 1);
                self.move_to(col, row);
            }
            'J' => self.erase_display(get_param(params, 0).unwrap_or(0)),
            'K' => self.erase_line(get_param(params, 0).unwrap_or(0)),
            'L' => self.insert_lines(p1(1)),
            'M' => self.delete_lines(p1(1)),
            'P' => self.delete_chars(p1(1)),
            '@' => self.insert_chars(p1(1)),
            'X' => {
                let n = p1(1);
                self.erase_cells(self.cursor_x, self.cursor_x + n, self.cursor_y);
            }
            'S' => self.scroll_up(p1(1)),
            'T' => self.scroll_down(p1(1)),
            'm' => self.apply_sgr(params),
            'r' => {
                let top = p1(1).saturating_sub(1).min(self.rows - 1);
                let bottom = match get_param(params, 1) {
                    Some(0) | None => self.rows - 1,
                    Some(v) => v.saturating_sub(1).min(self.rows - 1),
                };
                if top < bottom {
                    self.scroll_top = top;
                    self.scroll_bottom = bottom;
                    self.move_to(0, 0);
                }
            }
            's' => {
                self.saved_x = self.cursor_x;
                self.saved_y = self.cursor_y;
            }
            'u' => self.move_to(self.saved_x, self.saved_y),
            _ => {}
        }
    }

    /// 光标所在行的显示字符下标。`cursor_x` 按单元格计（宽字符占两格），
    /// 而快照里的文本每行一个显示字符；这里把单元格列换算成字符下标。
    /// 光标落在宽字符的续格时归到它的首字符，落在行尾空白区时返回「最后一个字符之后」。
    fn cursor_char_index(&self) -> u32 {
        let y = self.cursor_y.min(self.rows - 1);
        let x = self.cursor_x.min(self.cols - 1);
        let mut count = 0usize;
        for cx in 0..=x {
            if !self.grid[self.idx(cx, y)].continuation {
                count += 1;
            }
        }
        count.saturating_sub(1) as u32
    }

    fn snapshot(&self) -> Vec<TerminalLine> {
        let mut lines = Vec::with_capacity(self.rows);
        for y in 0..self.rows {
            let mut last: Option<usize> = None;
            for x in 0..self.cols {
                let cell = self.grid[self.idx(x, y)];
                if cell.continuation {
                    continue;
                }
                if cell.ch != ' ' || cell.style != Style::default() {
                    last = Some(x);
                }
            }
            let Some(end) = last else {
                lines.push(TerminalLine { runs: Vec::new() });
                continue;
            };
            let mut runs: Vec<TerminalRun> = Vec::new();
            let mut cur_key: Option<(String, String, bool, bool, bool)> = None;
            let mut cur_text = String::new();
            for x in 0..=end {
                let cell = self.grid[self.idx(x, y)];
                if cell.continuation {
                    continue;
                }
                let (fg, bg) = resolve_colors(cell.style);
                let key = (
                    fg,
                    bg,
                    cell.style.bold,
                    cell.style.italic,
                    cell.style.underline,
                );
                if cur_key.as_ref() != Some(&key) {
                    if let Some((old_fg, old_bg, old_bold, old_italic, old_underline)) =
                        cur_key.take()
                    {
                        if !cur_text.is_empty() {
                            runs.push(TerminalRun {
                                text: std::mem::take(&mut cur_text),
                                fg: old_fg,
                                bg: old_bg,
                                bold: old_bold,
                                italic: old_italic,
                                underline: old_underline,
                            });
                        }
                    }
                    cur_key = Some(key);
                }
                cur_text.push(cell.ch);
            }
            if let Some((fg, bg, bold, italic, underline)) = cur_key {
                if !cur_text.is_empty() {
                    runs.push(TerminalRun {
                        text: cur_text,
                        fg,
                        bg,
                        bold,
                        italic,
                        underline,
                    });
                }
            }
            lines.push(TerminalLine { runs });
        }
        lines
    }
}

fn resolve_colors(style: Style) -> (String, String) {
    let (fg, bg) = if style.inverse {
        (style.bg, style.fg)
    } else {
        (style.fg, style.bg)
    };
    let fg_hex = color_hex(fg, if style.dim { "#8a8a8a" } else { "#cccccc" });
    let bg_hex = color_hex(bg, "#0c0c0c");
    (fg_hex, bg_hex)
}

fn get_param(params: &Params, idx: usize) -> Option<usize> {
    params
        .iter()
        .nth(idx)
        .map(|group| group.first().copied().unwrap_or(0) as usize)
}

fn num_param(params: &Params, idx: usize, default: usize) -> usize {
    match get_param(params, idx) {
        Some(0) | None => default,
        Some(v) => v,
    }
}

impl Perform for Emulator {
    fn print(&mut self, c: char) {
        self.put_char(c);
    }

    fn execute(&mut self, byte: u8) {
        match byte {
            0x08 => {
                if self.cursor_x > 0 {
                    self.cursor_x -= 1;
                }
                self.wrap_pending = false;
            }
            0x09 => {
                let next = ((self.cursor_x / 8) + 1) * 8;
                self.cursor_x = next.min(self.cols - 1);
                self.wrap_pending = false;
            }
            0x0A | 0x0B | 0x0C => self.line_feed(),
            0x0D => {
                self.cursor_x = 0;
                self.wrap_pending = false;
            }
            _ => {}
        }
    }

    fn csi_dispatch(
        &mut self,
        params: &Params,
        intermediates: &[u8],
        ignore: bool,
        action: char,
    ) {
        if ignore {
            return;
        }
        self.handle_csi(params, intermediates, action);
    }

    fn esc_dispatch(&mut self, intermediates: &[u8], ignore: bool, byte: u8) {
        if ignore || !intermediates.is_empty() {
            return;
        }
        match byte {
            b'7' => {
                self.saved_x = self.cursor_x;
                self.saved_y = self.cursor_y;
            }
            b'8' => self.move_to(self.saved_x, self.saved_y),
            b'D' => self.line_feed(),
            b'E' => {
                self.cursor_x = 0;
                self.line_feed();
            }
            b'M' => self.reverse_index(),
            b'c' => self.reset(),
            _ => {}
        }
    }
}

// ---- 会话管理 ------------------------------------------------------------

struct TerminalState {
    emu: Emulator,
    version: u64,
    alive: bool,
}

struct Handles {
    hpc: Mutex<Option<isize>>,
    input: Mutex<Option<isize>>,
    process: Mutex<Option<isize>>,
    write_lock: Mutex<()>,
}

struct Session {
    pid: u32,
    handles: Handles,
    state: Mutex<TerminalState>,
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Arc<Session>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT_ID: AtomicU64 = AtomicU64::new(1);

fn get_session(id: &str) -> Result<Arc<Session>, String> {
    SESSIONS
        .lock()
        .map_err(|_| "终端会话表不可用".to_string())?
        .get(id)
        .cloned()
        .ok_or_else(|| "终端会话不存在或已关闭".to_string())
}

fn resolve_cwd(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.is_empty() && Path::new(trimmed).is_dir() {
        return trimmed.to_string();
    }
    if let Ok(home) = std::env::var("USERPROFILE") {
        if Path::new(&home).is_dir() {
            return home;
        }
    }
    std::env::current_dir()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| "C:\\".to_string())
}

fn clamp_cols(cols: u32) -> usize {
    cols.clamp(20, 400) as usize
}

fn clamp_rows(rows: u32) -> usize {
    rows.clamp(5, 200) as usize
}

/// 启动一个真实 shell 会话（ConPTY），工作目录为传入的文件夹。
pub fn open(
    cwd: &str,
    cols: u32,
    rows: u32,
    shell: &crate::tools::ShellLaunch,
) -> Result<TerminalOpen, String> {
    let cwd = resolve_cwd(cwd);
    let cols = clamp_cols(cols);
    let rows = clamp_rows(rows);

    #[cfg(windows)]
    {
        let spawned = conpty::spawn(&cwd, cols, rows, &shell.exe, &shell.args, None)?;
        register_session(cwd, cols, rows, shell.name.clone(), spawned)
    }

    #[cfg(not(windows))]
    {
        let _ = (cwd, cols, rows, shell);
        Err("内置终端目前只支持 Windows。".into())
    }
}

/// 在 ConPTY 里直接运行一个程序（命令行 Agent）：工作目录为传入文件夹，程序退出后会话结束。
/// `path_prefix` 非空时前置到子进程的 `PATH`（用于按 Agent 要求切换 Node 运行时，只影响本次会话）。
pub fn open_program(
    cwd: &str,
    cols: u32,
    rows: u32,
    program: &str,
    args: &[String],
    label: &str,
    path_prefix: Option<&str>,
) -> Result<TerminalOpen, String> {
    let cwd = resolve_cwd(cwd);
    let cols = clamp_cols(cols);
    let rows = clamp_rows(rows);

    #[cfg(windows)]
    {
        let overrides: Vec<(String, String)> = match path_prefix {
            Some(prefix) if !prefix.trim().is_empty() => {
                let current = std::env::var("PATH")
                    .or_else(|_| std::env::var("Path"))
                    .unwrap_or_default();
                let next = if current.trim().is_empty() {
                    prefix.trim().to_string()
                } else {
                    format!("{};{}", prefix.trim(), current)
                };
                vec![("PATH".to_string(), next)]
            }
            _ => Vec::new(),
        };
        let env = if overrides.is_empty() {
            None
        } else {
            Some(overrides.as_slice())
        };
        let spawned = spawn_program(&cwd, cols, rows, program, args, env)?;
        register_session(cwd, cols, rows, label.to_string(), spawned)
    }

    #[cfg(not(windows))]
    {
        let _ = (cwd, cols, rows, program, args, label, path_prefix);
        Err("内置终端目前只支持 Windows。".into())
    }
}

/// `.cmd` / `.bat` 走 `cmd /d /s /c`，`.ps1` 走 Windows PowerShell，其余直接创建进程。
#[cfg(windows)]
fn spawn_program(
    cwd: &str,
    cols: usize,
    rows: usize,
    program: &str,
    args: &[String],
    env: Option<&[(String, String)]>,
) -> Result<conpty::Spawned, String> {
    let ext = Path::new(program)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match ext.as_str() {
        "cmd" | "bat" => {
            let comspec = std::env::var("SystemRoot")
                .ok()
                .map(|r| PathBuf::from(r).join("System32").join("cmd.exe"))
                .filter(|p| p.is_file())
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| "cmd.exe".into());
            let mut raw = format!("\"{program}\"");
            for arg in args {
                raw.push(' ');
                raw.push_str(&quote_win_arg(arg));
            }
            // `cmd /s /c` 会把最外层引号剥掉：再包一层引号才能把整串当成命令解析。
            let line = format!("\"{comspec}\" /d /s /c \"{raw}\"");
            conpty::spawn_line(cwd, cols, rows, &line, env)
        }
        "ps1" => {
            let powershell = std::env::var("SystemRoot")
                .ok()
                .map(|r| {
                    PathBuf::from(r)
                        .join("System32")
                        .join("WindowsPowerShell")
                        .join("v1.0")
                        .join("powershell.exe")
                })
                .filter(|p| p.is_file())
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| "powershell.exe".into());
            let mut full = vec![
                "-NoLogo".to_string(),
                "-NoProfile".to_string(),
                "-ExecutionPolicy".to_string(),
                "Bypass".to_string(),
                "-File".to_string(),
                program.to_string(),
            ];
            full.extend(args.iter().cloned());
            conpty::spawn(cwd, cols, rows, &powershell, &full, env)
        }
        _ => conpty::spawn(cwd, cols, rows, program, args, env),
    }
}

#[cfg(windows)]
fn register_session(
    cwd: String,
    cols: usize,
    rows: usize,
    shell_name: String,
    spawned: conpty::Spawned,
) -> Result<TerminalOpen, String> {
    let id = format!("ps-{}", NEXT_ID.fetch_add(1, Ordering::Relaxed));
    let output_read = spawned.output_read;
    let session = Arc::new(Session {
        pid: spawned.pid,
        handles: Handles {
            hpc: Mutex::new(Some(spawned.hpc)),
            input: Mutex::new(Some(spawned.input_write)),
            process: Mutex::new(Some(spawned.process)),
            write_lock: Mutex::new(()),
        },
        state: Mutex::new(TerminalState {
            emu: Emulator::new(cols, rows),
            version: 1,
            alive: true,
        }),
    });
    SESSIONS
        .lock()
        .map_err(|_| "终端会话表不可用".to_string())?
        .insert(id.clone(), session.clone());
    spawn_reader(output_read, Arc::downgrade(&session));
    Ok(TerminalOpen {
        id,
        cwd,
        cols: cols as u32,
        rows: rows as u32,
        shell_name,
    })
}

#[cfg(windows)]
fn spawn_reader(output_read: isize, weak: Weak<Session>) {
    std::thread::spawn(move || {
        let mut parser = Parser::new();
        let mut buf = [0u8; 4096];
        loop {
            let n = conpty::read_chunk(output_read, &mut buf);
            if n == 0 {
                break;
            }
            if let Some(session) = weak.upgrade() {
                if let Ok(mut state) = session.state.lock() {
                    parser.advance(&mut state.emu, &buf[..n]);
                    state.version = state.version.wrapping_add(1);
                }
            }
        }
        if let Some(session) = weak.upgrade() {
            if let Ok(mut state) = session.state.lock() {
                state.alive = false;
                state.version = state.version.wrapping_add(1);
            }
        }
        conpty::close_handle(output_read);
    });
}

/// 往终端输入管道写原始字节（键盘输入转成的 UTF-8 / 控制序列）。
pub fn write(id: &str, data: &str) -> Result<(), String> {
    if data.is_empty() {
        return Ok(());
    }
    let session = get_session(id)?;
    let _guard = session
        .handles
        .write_lock
        .lock()
        .map_err(|_| "终端输入不可用".to_string())?;
    let handle = session
        .handles
        .input
        .lock()
        .map_err(|_| "终端输入不可用".to_string())?
        .ok_or_else(|| "终端输入已关闭。".to_string())?;
    #[cfg(windows)]
    {
        conpty::write(handle, data.as_bytes())
    }
    #[cfg(not(windows))]
    {
        let _ = handle;
        Err("内置终端目前只支持 Windows。".into())
    }
}

/// 同步伪控制台与屏幕模拟器的尺寸（列 / 行）。
pub fn resize(id: &str, cols: u32, rows: u32) -> Result<(), String> {
    let cols = clamp_cols(cols);
    let rows = clamp_rows(rows);
    let session = get_session(id)?;
    let mut state = session.state.lock().map_err(|_| "终端状态不可用".to_string())?;
    if state.emu.cols == cols && state.emu.rows == rows {
        return Ok(());
    }
    #[cfg(windows)]
    if let Some(hpc) = session
        .handles
        .hpc
        .lock()
        .map_err(|_| "终端句柄不可用".to_string())?
        .as_ref()
    {
        let _ = conpty::resize(*hpc, cols, rows);
    }
    state.emu.resize(cols, rows);
    state.version = state.version.wrapping_add(1);
    Ok(())
}

/// 读取当前屏幕快照：`since` 等于当前版本时只回报状态（`lines` 为空）。
pub fn read(id: &str, since: u64) -> Result<TerminalSnapshot, String> {
    let session = get_session(id)?;
    let state = session.state.lock().map_err(|_| "终端状态不可用".to_string())?;
    let emu = &state.emu;
    let lines = if since != state.version {
        emu.snapshot()
    } else {
        Vec::new()
    };
    Ok(TerminalSnapshot {
        version: state.version,
        cols: emu.cols as u32,
        rows: emu.rows as u32,
        cursor_x: emu.cursor_x as u32,
        cursor_y: emu.cursor_y as u32,
        cursor_char: emu.cursor_char_index(),
        cursor_visible: emu.cursor_visible,
        lines,
        alive: state.alive,
    })
}

/// 关闭会话：结束 shell 进程树并释放伪控制台与管道。
pub fn close(id: &str) -> Result<(), String> {
    let session = SESSIONS
        .lock()
        .map_err(|_| "终端会话表不可用".to_string())?
        .remove(id);
    let Some(session) = session else {
        return Ok(());
    };
    if let Ok(mut state) = session.state.lock() {
        state.alive = false;
        state.version = state.version.wrapping_add(1);
    }
    let process = session.handles.process.lock().ok().and_then(|mut g| g.take());
    let hpc = session.handles.hpc.lock().ok().and_then(|mut g| g.take());
    let input = session.handles.input.lock().ok().and_then(|mut g| g.take());
    #[cfg(windows)]
    {
        if let Some(p) = process {
            conpty::terminate_process(p);
        }
        if let Some(h) = input {
            conpty::close_handle(h);
        }
        if let Some(h) = hpc {
            conpty::close_pseudo(h);
        }
        if let Some(p) = process {
            conpty::close_handle(p);
        }
        let _ = session.pid;
    }
    #[cfg(not(windows))]
    {
        let _ = (process, hpc, input, session.pid);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn feed(emu: &mut Emulator, bytes: &[u8]) {
        let mut parser = Parser::new();
        parser.advance(emu, bytes);
    }

    fn line_text(line: &TerminalLine) -> String {
        line.runs.iter().map(|r| r.text.as_str()).collect()
    }

    #[test]
    fn prints_text_and_tracks_cursor() {
        let mut emu = Emulator::new(20, 4);
        feed(&mut emu, b"hello");
        assert_eq!(emu.cursor_x, 5);
        assert_eq!(emu.cursor_y, 0);
        let snap = emu.snapshot();
        assert_eq!(line_text(&snap[0]), "hello");
    }

    #[test]
    fn handles_crlf_and_scroll() {
        let mut emu = Emulator::new(10, 2);
        feed(&mut emu, b"one\r\ntwo\r\nthree");
        let snap = emu.snapshot();
        assert_eq!(line_text(&snap[0]), "two");
        assert_eq!(line_text(&snap[1]), "three");
        assert_eq!(emu.cursor_y, 1);
    }

    #[test]
    fn parses_sgr_colors_and_reset() {
        let mut emu = Emulator::new(20, 2);
        feed(&mut emu, b"\x1b[31mred\x1b[0m plain");
        let snap = emu.snapshot();
        assert_eq!(line_text(&snap[0]), "red plain");
        assert_eq!(snap[0].runs[0].fg, "#c50f1f");
        assert_eq!(snap[0].runs[1].fg, "#cccccc");
    }

    #[test]
    fn clears_screen_and_moves_cursor() {
        let mut emu = Emulator::new(20, 3);
        feed(&mut emu, b"line1\r\nline2");
        feed(&mut emu, b"\x1b[2J\x1b[H\x1b[32mok");
        let snap = emu.snapshot();
        assert_eq!(line_text(&snap[0]), "ok");
        assert_eq!(line_text(&snap[1]), "");
        assert_eq!(snap[0].runs[0].bg, "#0c0c0c");
    }

    #[test]
    fn wide_char_occupies_two_cells() {
        let mut emu = Emulator::new(10, 2);
        feed(&mut emu, "中文".as_bytes());
        assert_eq!(emu.cursor_x, 4);
        assert_eq!(line_text(&emu.snapshot()[0]), "中文");
    }

    #[test]
    fn cursor_char_index_skips_wide_char_continuations() {
        let mut emu = Emulator::new(12, 2);
        feed(&mut emu, "中文ab".as_bytes());
        // 中(0-1) 文(2-3) a(4) b(5)，光标停在空白格 6，即第 4 个字符之后。
        assert_eq!(emu.cursor_x, 6);
        assert_eq!(emu.cursor_char_index(), 4);

        // 0 基列 1 = 「中」的续格，归入首字符（下标 0）。
        feed(&mut emu, b"\x1b[2G");
        assert_eq!(emu.cursor_x, 1);
        assert_eq!(emu.cursor_char_index(), 0);

        // 0 基列 2 = 「文」的首格（下标 1）。
        feed(&mut emu, b"\x1b[3G");
        assert_eq!(emu.cursor_x, 2);
        assert_eq!(emu.cursor_char_index(), 1);

        // 0 基列 4 = 'a'（下标 2）。
        feed(&mut emu, b"\x1b[5G");
        assert_eq!(emu.cursor_char_index(), 2);
    }

    #[test]
    fn cursor_char_index_handles_empty_line() {
        let mut emu = Emulator::new(12, 2);
        assert_eq!(emu.cursor_char_index(), 0);
        // 空白格同样按单元格计，前端据此补空格把光标放到目标列。
        feed(&mut emu, b"\x1b[6G");
        assert_eq!(emu.cursor_x, 5);
        assert_eq!(emu.cursor_char_index(), 5);
    }

    #[test]
    fn alt_screen_restores_primary() {
        let mut emu = Emulator::new(10, 2);
        feed(&mut emu, b"main");
        feed(&mut emu, b"\x1b[?1049h\ralt");
        assert_eq!(line_text(&emu.snapshot()[0]), "alt");
        feed(&mut emu, b"\x1b[?1049l");
        assert_eq!(line_text(&emu.snapshot()[0]), "main");
    }

    #[test]
    fn real_terminal_runs_command() {
        let shell = crate::tools::terminal_shell(&Settings::default());
        let opened = match open("", 80, 24, &shell) {
            Ok(o) => o,
            Err(e) => panic!("无法打开 ConPTY 会话：{e}"),
        };
        assert_eq!(opened.shell_name, shell.name);
        let id = opened.id.clone();
        let mut collected = String::new();
        let mut since = 0u64;
        // PowerShell 7 的冷启动明显慢于 5.1：必须等提示符真的出现再送命令，
        // 否则 PSReadLine 还没接管输入，写进去的字节会被吞掉。
        let mut ready = false;
        for _ in 0..150 {
            std::thread::sleep(std::time::Duration::from_millis(100));
            let snap = read(&id, since).unwrap();
            if snap.version != since {
                since = snap.version;
                collected = snap.lines.iter().map(line_text).collect::<Vec<_>>().join("\n");
            }
            if collected.contains('>') {
                ready = true;
                break;
            }
        }
        assert!(ready, "shell prompt never appeared: {collected:?}");
        write(&id, "Write-Output ('pty-' + 'ok')\r").unwrap();
        let mut ok = false;
        for _ in 0..100 {
            std::thread::sleep(std::time::Duration::from_millis(80));
            let snap = read(&id, since).unwrap();
            if snap.version != since {
                since = snap.version;
                collected = snap.lines.iter().map(line_text).collect::<Vec<_>>().join("\n");
            }
            assert!(snap.alive || collected.contains("pty-ok"));
            if collected.contains("pty-ok") {
                ok = true;
                break;
            }
        }
        assert!(ok, "terminal output was: {collected:?}");
        resize(&id, 100, 30).unwrap();
        close(&id).unwrap();
        assert!(read(&id, 0).is_err());
    }

    #[test]
    fn open_program_runs_cmd_shim_with_spaced_args() {
        let base = std::env::temp_dir().join(format!(
            "valise-agent-term-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let bin = base.join("bin dir");
        std::fs::create_dir_all(&bin).unwrap();
        let shim = bin.join("fake agent.cmd");
        std::fs::write(&shim, "@echo off\r\necho shim-ok %~1\r\n").unwrap();

        let opened = match open_program(
            &base.to_string_lossy(),
            80,
            24,
            &shim.to_string_lossy(),
            &[r"C:\a b\x.ts".into()],
            "Fake Agent",
            None,
        ) {
            Ok(o) => o,
            Err(e) => panic!("无法在终端启动程序：{e}"),
        };
        assert_eq!(opened.shell_name, "Fake Agent");
        let id = opened.id.clone();
        let mut collected = String::new();
        let mut since = 0u64;
        let mut ok = false;
        for _ in 0..100 {
            std::thread::sleep(std::time::Duration::from_millis(80));
            let snap = read(&id, since).unwrap();
            if snap.version != since {
                since = snap.version;
                collected = snap
                    .lines
                    .iter()
                    .map(line_text)
                    .collect::<Vec<_>>()
                    .join("\n");
            }
            if collected.contains("shim-ok") && collected.contains(r"C:\a b\x.ts") {
                ok = true;
                break;
            }
        }
        assert!(ok, "agent shim output was: {collected:?}");
        close(&id).unwrap();
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn open_program_prepends_path_for_child_process() {
        let base = std::env::temp_dir().join(format!(
            "valise-agent-env-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&base).unwrap();
        let shim = base.join("dump-path.cmd");
        std::fs::write(&shim, "@echo off\r\necho %PATH% > \"%~dp0out.txt\"\r\n").unwrap();
        let out_file = base.join("out.txt");

        let opened = match open_program(
            &base.to_string_lossy(),
            80,
            24,
            &shim.to_string_lossy(),
            &[],
            "Path Test",
            Some(r"C:\valise-fake-node-dir"),
        ) {
            Ok(o) => o,
            Err(e) => panic!("无法在终端启动程序：{e}"),
        };
        let id = opened.id.clone();
        let mut ok = false;
        let mut last = String::new();
        for _ in 0..100 {
            std::thread::sleep(std::time::Duration::from_millis(50));
            if let Ok(bytes) = std::fs::read(&out_file) {
                last = String::from_utf8_lossy(&bytes).to_string();
                if last.to_lowercase().starts_with(r"c:\valise-fake-node-dir;") {
                    ok = true;
                    break;
                }
            }
        }
        close(&id).unwrap();
        let _ = std::fs::remove_dir_all(&base);
        assert!(ok, "child PATH was: {:?}", &last[..last.len().min(120)]);
    }
}

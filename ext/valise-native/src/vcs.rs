//! 版本库（git / svn）支持：工作区编辑状态、最近提交改动的文件列表、单文件 diff。
//!
//! ## 范围与根目录
//!
//! 绑定根目录不一定是版本库根（比如只绑了仓库里的 `src`）：`detect_repo` 会向上找
//! `.git` / `.svn` 得到真正的版本库根，命令统一以版本库根为基准执行，再把输出里的
//! 路径过滤 / 裁剪到绑定根目录之下。于是「范围」与文件名 / 文本搜索保持一致。
//!
//! ## 各命令的约定（实测踩过的点）
//!
//! * `git status --porcelain=v1 -z` 在子目录里也会列出**整个仓库**的改动，路径是相对
//!   版本库根的，所以必须自己按绑定根目录的前缀过滤；
//! * 重命名 / 复制在 `-z` 输出里是两条以 NUL 分隔的记录（`R  new\0old\0`）；
//! * `git diff HEAD -- <path>` 一次覆盖暂存区 + 工作区；空仓库没有 HEAD，退回
//!   `--cached` + 工作区两份；未跟踪文件没有 diff，直接读文件合成一份「新增」diff；
//! * `svn status --xml .` 在 `cwd = 绑定根目录` 下跑，条目路径是相对该目录的；
//! * `svn log` 对工作副本默认只看到 BASE 版本，必须显式 `-r HEAD:1`；
//!   改动路径是相对**仓库根**的（`/trunk/...`），要结合 `svn info --xml` 的
//!   `relative-url`（`^/trunk`）换回工作副本里的绝对路径；
//! * `svn diff -c N <WC 路径>` 对已删除 / 已重命名的旧路径也能用；失败时退回
//!   `^/<仓库根相对路径>`（注意 Rust 直接传参，不会被 shell 改写）；
//! * svn 一律带 `--non-interactive`，避免缺凭据时卡住后台线程。

use std::fs;
use std::path::Path;
use std::process::Output;
use std::time::Instant;

use crate::model::*;
use crate::paths;
use crate::sysproc;

/// 单次提交最多列出多少个文件。
const MAX_FILES_PER_COMMIT: usize = 200;
/// 单份 diff 最多保留的行数 / 字节数。
const MAX_DIFF_LINES: usize = 4000;
const MAX_DIFF_BYTES: usize = 400_000;
/// 未跟踪文件合成 diff 时最多读取的字节数 / 行数。
const MAX_UNTRACKED_BYTES: u64 = 512 * 1024;
const MAX_UNTRACKED_LINES: usize = 2000;

// ---- 仓库识别与路径工具 ----------------------------------------------------

#[derive(Debug, Clone)]
struct Repo {
    /// `git` / `svn`。
    kind: String,
    /// 版本库根目录（git 顶层 / svn 工作副本根）。
    repo_root: String,
}

/// 从 `root` 向上找最近的 `.git` / `.svn`（绑定的是仓库子目录时也能识别）。
fn detect_repo(root: &str) -> Option<Repo> {
    let mut cur = Path::new(root);
    loop {
        if cur.join(".git").exists() {
            return Some(Repo {
                kind: "git".into(),
                repo_root: cur.to_string_lossy().to_string(),
            });
        }
        if cur.join(".svn").exists() {
            return Some(Repo {
                kind: "svn".into(),
                repo_root: cur.to_string_lossy().to_string(),
            });
        }
        cur = cur.parent()?;
    }
}

fn repo_info(repo: &Repo, root: &RootInfo) -> VcsRepoInfo {
    VcsRepoInfo {
        kind: repo.kind.clone(),
        root_path: root.path.clone(),
        repo_root: repo.repo_root.clone(),
        group_id: root.group_id.clone(),
        group_name: root.group_name.clone(),
        root_name: root.folder_name.clone(),
    }
}

/// `path` 相对 `base` 的路径（正斜杠形式）；不在其下返回 `None`，相等返回空串。
/// Windows 路径大小写不敏感，比较时忽略 ASCII 大小写。
fn rel_to_base(path: &str, base: &str) -> Option<String> {
    let p = path.replace('/', "\\");
    let b = base.replace('/', "\\");
    let p = p.trim_end_matches('\\');
    let b = b.trim_end_matches('\\');
    if p.eq_ignore_ascii_case(b) {
        return Some(String::new());
    }
    let with = format!("{b}\\");
    let head = p.get(..with.len())?;
    if !head.eq_ignore_ascii_case(&with) {
        return None;
    }
    Some(p[with.len()..].replace('\\', "/"))
}

/// 把相对路径拼到根目录后面，返回反斜杠分隔的绝对路径。
fn join_abs(root: &str, rel: &str) -> String {
    let r = root.replace('/', "\\");
    let r = r.trim_end_matches('\\');
    let rel = rel.replace('/', "\\");
    let rel = rel.trim_start_matches('\\');
    if rel.is_empty() {
        r.to_string()
    } else {
        format!("{r}\\{rel}")
    }
}

/// 若 `abs` 在 `bound` 之下，返回相对 `bound` 的路径（反斜杠形式，不返回空串）。
fn rel_under(abs: &str, bound: &str) -> Option<String> {
    let a = abs.replace('/', "\\");
    let b = bound.replace('/', "\\");
    let b = b.trim_end_matches('\\');
    if b.is_empty() {
        let rest = a.trim_start_matches('\\');
        return if rest.is_empty() { None } else { Some(rest.to_string()) };
    }
    let with = format!("{b}\\");
    let head = a.get(..with.len())?;
    if !head.eq_ignore_ascii_case(&with) {
        return None;
    }
    let rest = &a[with.len()..];
    if rest.is_empty() {
        None
    } else {
        Some(rest.to_string())
    }
}

/// 把版本库根相对路径裁剪成绑定根目录相对路径：`prefix` 为空表示绑定根即版本库根。
fn scope_pair(path: &str, old: &str, prefix: &str) -> Option<(String, String)> {
    if prefix.is_empty() {
        return Some((path.to_string(), old.to_string()));
    }
    let head = path.get(..prefix.len())?;
    if !head.eq_ignore_ascii_case(prefix) {
        return None;
    }
    let new_rel = path[prefix.len()..].to_string();
    let old_rel = if old.is_empty() {
        String::new()
    } else {
        match old.get(..prefix.len()) {
            Some(h) if h.eq_ignore_ascii_case(prefix) => old[prefix.len()..].to_string(),
            _ => String::new(),
        }
    };
    Some((new_rel, old_rel))
}

#[allow(clippy::too_many_arguments)]
fn make_change(
    repo: &Repo,
    root: &RootInfo,
    rel_bound: &str,
    old_bound: &str,
    status: &str,
    status_text: &str,
    commit_id: &str,
) -> VcsChange {
    let rel_display = rel_bound.replace('/', "\\");
    let abs = join_abs(&root.path, &rel_display);
    let old_display = old_bound.replace('/', "\\");
    let old_abs = if old_display.is_empty() {
        String::new()
    } else {
        join_abs(&root.path, &old_display)
    };
    VcsChange {
        name: paths::name_of(&abs),
        ext: paths::ext_of(&abs),
        path: abs,
        relative_path: rel_display,
        old_relative_path: old_display,
        old_path: old_abs,
        status: status.to_string(),
        status_text: status_text.to_string(),
        index_status: String::new(),
        worktree_status: String::new(),
        group_id: root.group_id.clone(),
        group_name: root.group_name.clone(),
        root_path: root.path.clone(),
        root_name: root.folder_name.clone(),
        repo_kind: repo.kind.clone(),
        repo_root: repo.repo_root.clone(),
        commit_id: commit_id.to_string(),
    }
}

// ---- 子进程封装 ------------------------------------------------------------

fn run_cmd(cwd: Option<&str>, program: &str, args: &[String]) -> Result<Output, String> {
    let res = match cwd {
        Some(dir) => sysproc::run_in(dir, program, args),
        None => sysproc::run(program, args),
    };
    res.map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            format!("未找到 {program} 命令（请确认已安装并在 PATH 中）")
        } else {
            format!("无法执行 {program}：{e}")
        }
    })
}

fn s(v: &str) -> String {
    v.to_string()
}

fn git_args(repo_root: &str, rest: &[String]) -> Vec<String> {
    let mut args: Vec<String> = vec![
        s("-C"),
        repo_root.to_string(),
        s("-c"),
        s("core.quotepath=false"),
    ];
    args.extend(rest.iter().cloned());
    args
}

fn svn_args(rest: &[String]) -> Vec<String> {
    let mut args: Vec<String> = vec![s("--non-interactive")];
    args.extend(rest.iter().cloned());
    args
}

/// 解码子进程的文本输出。
///
/// svn 在 Windows 上把**路径 / 提示**按系统 ANSI 代码页（中文系统是 GBK）写进管道，
/// 而 diff 正文是文件原始字节（通常是 UTF-8）；直接 `from_utf8_lossy` 会把头部路径
/// 里的中文变成 `�`。这里按行判断：整段是合法 UTF-8 就原样返回；否则合法 UTF-8 的行
/// 保持不动，不合法的行按系统 ANSI 代码页转成 Unicode（GBK 编码的源文件也能正常显示）。
fn decode_console_bytes(bytes: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(bytes) {
        return text.to_string();
    }
    let mut out = String::with_capacity(bytes.len());
    for (i, line) in bytes.split(|b| *b == b'\n').enumerate() {
        if i > 0 {
            out.push('\n');
        }
        match std::str::from_utf8(line) {
            Ok(text) => out.push_str(text),
            Err(_) => out.push_str(&decode_native(line)),
        }
    }
    out
}

#[cfg(windows)]
#[link(name = "kernel32")]
unsafe extern "system" {
    fn MultiByteToWideChar(
        code_page: u32,
        flags: u32,
        multi_byte: *const i8,
        multi_byte_len: i32,
        wide: *mut u16,
        wide_len: i32,
    ) -> i32;
}

/// 按系统 ANSI 代码页（`CP_ACP` = 0）把字节转成字符串。
#[cfg(windows)]
fn decode_native(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    let len = unsafe {
        MultiByteToWideChar(
            0,
            0,
            bytes.as_ptr() as *const i8,
            bytes.len() as i32,
            std::ptr::null_mut(),
            0,
        )
    };
    if len <= 0 {
        return String::from_utf8_lossy(bytes).to_string();
    }
    let mut buf: Vec<u16> = vec![0; len as usize];
    let got = unsafe {
        MultiByteToWideChar(
            0,
            0,
            bytes.as_ptr() as *const i8,
            bytes.len() as i32,
            buf.as_mut_ptr(),
            len,
        )
    };
    if got <= 0 {
        return String::from_utf8_lossy(bytes).to_string();
    }
    String::from_utf16_lossy(&buf[..got as usize])
}

#[cfg(not(windows))]
fn decode_native(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).to_string()
}

fn first_line(bytes: &[u8]) -> String {
    let text = decode_console_bytes(bytes);
    let line = text
        .lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty())
        .unwrap_or("")
        .to_string();
    truncate_chars(&line, 240)
}

fn truncate_chars(text: &str, max: usize) -> String {
    if text.chars().count() <= max {
        text.to_string()
    } else {
        let head: String = text.chars().take(max).collect();
        format!("{head}…")
    }
}

// ---- git：工作区状态 -------------------------------------------------------

struct GitStatusEntry {
    /// 相对版本库根的路径（正斜杠）。
    path: String,
    old_path: String,
    status: String,
    status_text: String,
    /// porcelain `XY` 的 X（暂存区状态，空格 / `?` 原样保留）。
    index_status: String,
    /// porcelain `XY` 的 Y（工作区状态，空格 / `?` 原样保留）。
    worktree_status: String,
}

/// 解析 `git status --porcelain=v1 -z` 输出。
fn parse_git_status_z(out: &str) -> Vec<GitStatusEntry> {
    let parts: Vec<&str> = out.split('\0').collect();
    let mut entries = Vec::new();
    let mut i = 0;
    while i < parts.len() {
        let rec = parts[i];
        i += 1;
        let b = rec.as_bytes();
        if b.len() < 4 || b[2] != b' ' {
            continue;
        }
        let x = b[0] as char;
        let y = b[1] as char;
        let path = rec[3..].to_string();
        let mut old = String::new();
        // 重命名 / 复制：旧路径是紧随其后的一条 NUL 记录。
        if x == 'R' || x == 'C' {
            if i < parts.len() {
                old = parts[i].to_string();
                i += 1;
            }
        }
        let (status, status_text) = git_status_label(x, y);
        entries.push(GitStatusEntry {
            path,
            old_path: old,
            status,
            status_text,
            index_status: x.to_string(),
            worktree_status: y.to_string(),
        });
    }
    entries
}

fn git_status_label(x: char, y: char) -> (String, String) {
    if x == '?' && y == '?' {
        return (s("?"), s("未跟踪"));
    }
    if x == 'U'
        || y == 'U'
        || (x == 'A' && y == 'A')
        || (x == 'D' && y == 'D')
    {
        return (s("U"), s("冲突"));
    }
    if x == 'R' || y == 'R' {
        return (s("R"), s("重命名"));
    }
    if x == 'C' || y == 'C' {
        return (s("C"), s("复制"));
    }
    if x == 'A' || y == 'A' {
        return (s("A"), s("新增"));
    }
    if x == 'D' || y == 'D' {
        return (s("D"), s("删除"));
    }
    (s("M"), s("修改"))
}

fn git_status_for_root(
    repo: &Repo,
    root: &RootInfo,
    warnings: &mut Vec<String>,
    commands: &mut Vec<String>,
) -> Vec<VcsChange> {
    let Some(rel) = rel_to_base(&root.path, &repo.repo_root) else {
        warnings.push(format!("{}：路径不在版本库根目录下", root.folder_name));
        return Vec::new();
    };
    let pathspec = if rel.is_empty() { s(".") } else { rel.clone() };
    let args = git_args(
        &repo.repo_root,
        &[
            s("status"),
            s("--porcelain=v1"),
            s("-z"),
            s("-uall"),
            s("--"),
            pathspec,
        ],
    );
    commands.push(sysproc::preview("git", &args));
    let out = match run_cmd(None, "git", &args) {
        Ok(o) => o,
        Err(e) => {
            warnings.push(format!("{}：{e}", root.folder_name));
            return Vec::new();
        }
    };
    if !out.status.success() {
        warnings.push(format!(
            "{}：git status 失败（{}）",
            root.folder_name,
            first_line(&out.stderr)
        ));
        return Vec::new();
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let prefix = if rel.is_empty() {
        String::new()
    } else {
        format!("{rel}/")
    };
    let mut changes = Vec::new();
    for e in parse_git_status_z(&stdout) {
        let Some((new_rel, old_rel)) = scope_pair(&e.path, &e.old_path, &prefix) else {
            continue;
        };
        let mut change = make_change(
            repo,
            root,
            &new_rel,
            &old_rel,
            &e.status,
            &e.status_text,
            "",
        );
        change.index_status = e.index_status.clone();
        change.worktree_status = e.worktree_status.clone();
        changes.push(change);
    }
    changes
}

// ---- git：历史提交 ---------------------------------------------------------

fn history_status_label(letter: char) -> (String, String) {
    match letter {
        'A' => (s("A"), s("新增")),
        'D' => (s("D"), s("删除")),
        'R' => (s("R"), s("重命名")),
        'C' => (s("C"), s("复制")),
        _ => (s("M"), s("修改")),
    }
}

fn git_history_for_root(
    repo: &Repo,
    root: &RootInfo,
    limit: usize,
    warnings: &mut Vec<String>,
    commands: &mut Vec<String>,
    truncated: &mut bool,
) -> Vec<VcsCommit> {
    let Some(rel) = rel_to_base(&root.path, &repo.repo_root) else {
        warnings.push(format!("{}：路径不在版本库根目录下", root.folder_name));
        return Vec::new();
    };
    let pathspec = if rel.is_empty() { s(".") } else { rel.clone() };
    let args = git_args(
        &repo.repo_root,
        &[
            s("log"),
            s("-n"),
            limit.to_string(),
            s("--name-status"),
            s("--pretty=format:%x1e%H%x1f%h%x1f%an%x1f%at%x1f%s"),
            s("--"),
            pathspec,
        ],
    );
    commands.push(sysproc::preview("git", &args));
    let out = match run_cmd(None, "git", &args) {
        Ok(o) => o,
        Err(e) => {
            warnings.push(format!("{}：{e}", root.folder_name));
            return Vec::new();
        }
    };
    if !out.status.success() {
        warnings.push(format!(
            "{}：git log 失败（{}）",
            root.folder_name,
            first_line(&out.stderr)
        ));
        return Vec::new();
    }
    let stdout = String::from_utf8_lossy(&out.stdout);
    let prefix = if rel.is_empty() {
        String::new()
    } else {
        format!("{rel}/")
    };
    let mut commits: Vec<VcsCommit> = Vec::new();
    let mut current: Option<VcsCommit> = None;
    let mut file_count = 0usize;
    for raw in stdout.split('\n') {
        let line = raw.trim_end_matches('\r');
        if let Some(rest) = line.strip_prefix('\x1e') {
            if let Some(c) = current.take() {
                commits.push(c);
            }
            let fields: Vec<&str> = rest.splitn(5, '\x1f').collect();
            if fields.len() < 5 {
                current = None;
                continue;
            }
            current = Some(VcsCommit {
                id: fields[0].to_string(),
                short_id: fields[1].to_string(),
                author: fields[2].to_string(),
                timestamp: fields[3].trim().parse::<i64>().unwrap_or(0),
                message: fields[4].to_string(),
                files: Vec::new(),
            });
            file_count = 0;
            continue;
        }
        if line.trim().is_empty() {
            continue;
        }
        let Some(commit) = current.as_mut() else {
            continue;
        };
        let parts: Vec<&str> = line.split('\t').collect();
        if parts.len() < 2 {
            continue;
        }
        let letter = parts[0].trim().chars().next().unwrap_or('M');
        let (new_raw, old_raw) = if letter == 'R' || letter == 'C' {
            if parts.len() < 3 {
                continue;
            }
            (parts[2].to_string(), parts[1].to_string())
        } else {
            (parts[1].to_string(), String::new())
        };
        let Some((new_rel, old_rel)) = scope_pair(&new_raw, &old_raw, &prefix) else {
            continue;
        };
        if file_count >= MAX_FILES_PER_COMMIT {
            *truncated = true;
            continue;
        }
        let (status, status_text) = history_status_label(letter);
        let cid = commit.id.clone();
        commit.files.push(make_change(
            repo,
            root,
            &new_rel,
            &old_rel,
            &status,
            &status_text,
            &cid,
        ));
        file_count += 1;
    }
    if let Some(c) = current.take() {
        commits.push(c);
    }
    // 只改目录 / 合并提交等在 --name-status 里没有文件条目的记录对「找改动过的文件」没用，略过。
    commits.retain(|c| !c.files.is_empty());
    commits
}

// ---- svn：工作区状态 -------------------------------------------------------

fn svn_status_label(item: &str) -> Option<(String, String)> {
    match item {
        "modified" => Some((s("M"), s("修改"))),
        "added" => Some((s("A"), s("新增"))),
        "deleted" => Some((s("D"), s("删除"))),
        "missing" => Some((s("!"), s("缺失"))),
        "replaced" => Some((s("R"), s("替换"))),
        "conflicted" => Some((s("U"), s("冲突"))),
        "unversioned" => Some((s("?"), s("未跟踪"))),
        "obstructed" => Some((s("O"), s("阻塞"))),
        "merged" => Some((s("G"), s("合并"))),
        "incomplete" => Some((s("I"), s("不完整"))),
        _ => None,
    }
}

fn svn_status_for_root(
    repo: &Repo,
    root: &RootInfo,
    warnings: &mut Vec<String>,
    commands: &mut Vec<String>,
) -> Vec<VcsChange> {
    let args = svn_args(&[s("status"), s("--xml"), s(".")]);
    commands.push(sysproc::preview("svn", &args));
    let out = match run_cmd(Some(&root.path), "svn", &args) {
        Ok(o) => o,
        Err(e) => {
            warnings.push(format!("{}：{e}", root.folder_name));
            return Vec::new();
        }
    };
    if !out.status.success() {
        warnings.push(format!(
            "{}：svn status 失败（{}）",
            root.folder_name,
            first_line(&out.stderr)
        ));
        return Vec::new();
    }
    let xml = String::from_utf8_lossy(&out.stdout);
    let mut changes = Vec::new();
    for (rel, item) in parse_svn_status_xml(&xml).unwrap_or_default() {
        let Some((status, status_text)) = svn_status_label(&item) else {
            continue;
        };
        let rel = rel
            .strip_prefix(".\\")
            .or_else(|| rel.strip_prefix("./"))
            .unwrap_or(rel.as_str())
            .to_string();
        if rel.is_empty() {
            continue;
        }
        changes.push(make_change(
            repo, root, &rel, "", &status, &status_text, "",
        ));
    }
    changes
}

/// 列出 `root` 所在 svn 工作副本里被 svn 忽略的路径（绝对路径）。
/// 不在 svn 工作副本内、svn 不可用或命令失败时返回空列表。
pub(crate) fn svn_ignored_entries(root: &str) -> Vec<String> {
    let Some(repo) = detect_repo(root) else {
        return Vec::new();
    };
    if repo.kind != "svn" {
        return Vec::new();
    }
    let args = svn_args(&[s("status"), s("--xml"), s("--no-ignore"), s(".")]);
    let Ok(out) = run_cmd(Some(root), "svn", &args) else {
        return Vec::new();
    };
    if !out.status.success() {
        return Vec::new();
    }
    let xml = String::from_utf8_lossy(&out.stdout);
    let mut ignored = Vec::new();
    for (rel, item) in parse_svn_status_xml(&xml).unwrap_or_default() {
        if item != "ignored" {
            continue;
        }
        let rel = rel
            .strip_prefix(".\\")
            .or_else(|| rel.strip_prefix("./"))
            .unwrap_or(rel.as_str());
        if rel.is_empty() {
            continue;
        }
        let abs = if Path::new(rel).is_absolute() {
            rel.to_string()
        } else {
            join_abs(root, rel)
        };
        ignored.push(abs);
    }
    ignored
}

// ---- svn：历史修订 ---------------------------------------------------------

struct SvnLogEntry {
    rev: String,
    author: String,
    date: String,
    message: String,
    /// `(action, 仓库根相对路径, kind)`。
    paths: Vec<(String, String, String)>,
}

/// 工作副本根相对仓库根的路径前缀（`relative-url` 的 `^/trunk` → `trunk`）。
fn svn_wc_prefix(repo_root: &str) -> Option<String> {
    let args = svn_args(&[s("info"), s("--xml"), s(".")]);
    let out = run_cmd(Some(repo_root), "svn", &args).ok()?;
    if !out.status.success() {
        return None;
    }
    let xml = String::from_utf8_lossy(&out.stdout);
    let raw = element_text(&xml, "relative-url")?;
    let decoded = paths::percent_decode(raw.trim());
    let prefix = decoded
        .trim()
        .strip_prefix("^/")
        .unwrap_or(decoded.trim())
        .trim_matches('/')
        .to_string();
    Some(prefix)
}

fn svn_history_for_root(
    repo: &Repo,
    root: &RootInfo,
    limit: usize,
    warnings: &mut Vec<String>,
    commands: &mut Vec<String>,
    truncated: &mut bool,
) -> Vec<VcsCommit> {
    let wc_prefix = svn_wc_prefix(&repo.repo_root).unwrap_or_default();
    let args = svn_args(&[
        s("log"),
        s("-l"),
        limit.to_string(),
        s("-v"),
        s("--xml"),
        s("-r"),
        s("HEAD:1"),
        s("."),
    ]);
    commands.push(sysproc::preview("svn", &args));
    let out = match run_cmd(Some(&root.path), "svn", &args) {
        Ok(o) => o,
        Err(e) => {
            warnings.push(format!("{}：{e}", root.folder_name));
            return Vec::new();
        }
    };
    if !out.status.success() {
        warnings.push(format!(
            "{}：svn log 失败（{}）",
            root.folder_name,
            first_line(&out.stderr)
        ));
        return Vec::new();
    }
    let xml = String::from_utf8_lossy(&out.stdout);
    let mut commits = Vec::new();
    for entry in parse_svn_log(&xml) {
        let mut files = Vec::new();
        for (action, path, kind) in &entry.paths {
            if kind.eq_ignore_ascii_case("dir") {
                continue;
            }
            let Some(rel_bound) = map_svn_log_path(path, &wc_prefix, &repo.repo_root, &root.path)
            else {
                continue;
            };
            if files.len() >= MAX_FILES_PER_COMMIT {
                *truncated = true;
                continue;
            }
            let (status, status_text) = match action.as_str() {
                "A" => (s("A"), s("新增")),
                "D" => (s("D"), s("删除")),
                "R" => (s("R"), s("替换")),
                _ => (s("M"), s("修改")),
            };
            files.push(make_change(
                repo,
                root,
                &rel_bound,
                "",
                &status,
                &status_text,
                &entry.rev,
            ));
        }
        if files.is_empty() {
            // 只动目录（例如建 trunk）或改动都在绑定范围之外的修订不展示。
            continue;
        }
        commits.push(VcsCommit {
            id: entry.rev.clone(),
            short_id: entry.rev.clone(),
            author: entry.author.clone(),
            timestamp: parse_iso_utc(&entry.date),
            message: entry.message.clone(),
            files,
        });
    }
    commits
}

/// `svn log -v` 里的仓库根相对路径（`/trunk/a.txt`）→ 绑定根目录相对路径。
fn map_svn_log_path(
    changed: &str,
    wc_prefix: &str,
    repo_root: &str,
    bound_root: &str,
) -> Option<String> {
    let p = changed.trim_start_matches('/');
    let rel_wc = if wc_prefix.is_empty() {
        p
    } else {
        let with = format!("{wc_prefix}/");
        p.strip_prefix(&with)?
    };
    if rel_wc.is_empty() {
        return None;
    }
    let abs = join_abs(repo_root, rel_wc);
    rel_under(&abs, bound_root)
}

// ---- 公开入口：工作区状态 / 历史 -------------------------------------------

pub fn worktree_status(roots: &[RootInfo]) -> VcsStatusResult {
    let started = Instant::now();
    let mut changes: Vec<VcsChange> = Vec::new();
    let mut repos: Vec<VcsRepoInfo> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut commands: Vec<String> = Vec::new();
    for root in roots {
        if !paths::is_dir(&root.path) {
            warnings.push(format!("跳过不存在的文件夹：{}", root.path));
            continue;
        }
        let Some(repo) = detect_repo(&root.path) else {
            warnings.push(format!(
                "{}：不是 git / svn 仓库（或不在工作副本内）",
                root.folder_name
            ));
            continue;
        };
        repos.push(repo_info(&repo, root));
        let list = if repo.kind == "git" {
            git_status_for_root(&repo, root, &mut warnings, &mut commands)
        } else {
            svn_status_for_root(&repo, root, &mut warnings, &mut commands)
        };
        changes.extend(list);
    }
    VcsStatusResult {
        changes,
        repos,
        elapsed_ms: started.elapsed().as_millis() as u64,
        warnings,
        command: commands.join(" && "),
    }
}

pub fn history(roots: &[RootInfo], limit: u32) -> VcsHistoryResult {
    let started = Instant::now();
    let limit = limit.clamp(1, 200) as usize;
    let mut commits: Vec<VcsCommit> = Vec::new();
    let mut repos: Vec<VcsRepoInfo> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut commands: Vec<String> = Vec::new();
    let mut truncated = false;
    for root in roots {
        if !paths::is_dir(&root.path) {
            warnings.push(format!("跳过不存在的文件夹：{}", root.path));
            continue;
        }
        let Some(repo) = detect_repo(&root.path) else {
            warnings.push(format!(
                "{}：不是 git / svn 仓库（或不在工作副本内）",
                root.folder_name
            ));
            continue;
        };
        repos.push(repo_info(&repo, root));
        let list = if repo.kind == "git" {
            git_history_for_root(
                &repo,
                root,
                limit,
                &mut warnings,
                &mut commands,
                &mut truncated,
            )
        } else {
            svn_history_for_root(
                &repo,
                root,
                limit,
                &mut warnings,
                &mut commands,
                &mut truncated,
            )
        };
        commits.extend(list);
    }
    // 多个仓库按时间倒序合并（时间相同保持各自原顺序）。
    commits.sort_by(|a, b| b.timestamp.cmp(&a.timestamp));
    VcsHistoryResult {
        commits,
        repos,
        elapsed_ms: started.elapsed().as_millis() as u64,
        warnings,
        command: commands.join(" && "),
        truncated,
    }
}

// ---- diff ------------------------------------------------------------------

fn empty_result(command: String, message: String) -> VcsDiffResult {
    VcsDiffResult {
        text: String::new(),
        binary: false,
        empty: true,
        truncated: false,
        message,
        command,
    }
}

/// 统一收尾：识别二进制、空 diff、过长截断。
fn finalize_diff(text: String, command: String) -> VcsDiffResult {
    let binary = text.contains("Binary files ")
        || text.contains("GIT binary patch")
        || text.contains("Cannot display:");
    if binary {
        return VcsDiffResult {
            text,
            binary: true,
            empty: false,
            truncated: false,
            message: "二进制文件，无法以文本形式显示 diff".into(),
            command,
        };
    }
    let is_empty = text.trim().is_empty();
    let (cut, truncated) = truncate_diff(&text);
    VcsDiffResult {
        text: cut,
        binary: false,
        empty: is_empty,
        truncated,
        message: if is_empty {
            "没有可显示的差异".into()
        } else {
            String::new()
        },
        command,
    }
}

fn truncate_diff(text: &str) -> (String, bool) {
    if text.len() <= MAX_DIFF_BYTES && text.lines().count() <= MAX_DIFF_LINES {
        return (text.to_string(), false);
    }
    let mut out = String::new();
    let mut lines = 0usize;
    for line in text.split_inclusive('\n') {
        if lines >= MAX_DIFF_LINES || out.len() + line.len() > MAX_DIFF_BYTES {
            return (out, true);
        }
        out.push_str(line);
        lines += 1;
    }
    (out, false)
}

/// 给未纳入版本控制的文件合成一份「新增文件」diff。
fn synth_new_file_diff(path_abs: &str, rel_slash: &str, command: String) -> VcsDiffResult {
    let meta = format!(
        "diff --git a/{0} b/{0}\nnew file mode 100644\n--- /dev/null\n+++ b/{0}\n",
        rel_slash
    );
    let bytes = match fs::read(path_abs) {
        Ok(b) => b,
        Err(e) => return empty_result(command, format!("读取文件失败：{e}")),
    };
    if bytes.iter().take(8192).any(|b| *b == 0) {
        return VcsDiffResult {
            text: meta,
            binary: true,
            empty: false,
            truncated: false,
            message: "二进制文件，无法以文本形式显示 diff".into(),
            command,
        };
    }
    let read_truncated = bytes.len() as u64 > MAX_UNTRACKED_BYTES;
    let slice = if read_truncated {
        &bytes[..MAX_UNTRACKED_BYTES as usize]
    } else {
        &bytes[..]
    };
    let content = decode_console_bytes(slice);
    let total_lines = content.lines().count();
    let mut body: Vec<String> = Vec::new();
    for line in content.lines() {
        if body.len() >= MAX_UNTRACKED_LINES {
            break;
        }
        body.push(format!("+{}", line.trim_end_matches('\r')));
    }
    let truncated = read_truncated || total_lines > body.len();
    let mut out = meta;
    if !body.is_empty() {
        out.push_str(&format!("@@ -0,0 +1,{} @@\n", body.len()));
        for line in &body {
            out.push_str(line);
            out.push('\n');
        }
    }
    VcsDiffResult {
        text: out,
        binary: false,
        empty: false,
        truncated,
        message: String::new(),
        command,
    }
}

fn is_git_untracked(repo_root: &str, rel: &str) -> bool {
    let args = git_args(
        repo_root,
        &[s("ls-files"), s("--error-unmatch"), s("--"), rel.to_string()],
    );
    match run_cmd(None, "git", &args) {
        Ok(o) => !o.status.success(),
        Err(_) => false,
    }
}

fn git_diff(
    repo_root: &str,
    path_abs: &str,
    scope: &str,
    commit_id: &str,
    old_path: &str,
) -> Result<VcsDiffResult, String> {
    let Some(rel) = rel_to_base(path_abs, repo_root) else {
        return Err("文件不在版本库根目录下。".into());
    };
    if rel.is_empty() {
        return Err("目标是版本库根目录，不是文件。".into());
    }
    if scope == "commit" {
        let rev = commit_id.trim();
        if rev.is_empty() {
            return Err("缺少提交 id。".into());
        }
        let mut rest = vec![
            s("show"),
            s("--no-color"),
            s("--no-ext-diff"),
            s("--format="),
            s("--patch"),
            s("--find-renames"),
            rev.to_string(),
            s("--"),
            rel.clone(),
        ];
        if !old_path.trim().is_empty() {
            if let Some(old_rel) = rel_to_base(old_path, repo_root) {
                if !old_rel.is_empty() && !old_rel.eq_ignore_ascii_case(&rel) {
                    rest.push(old_rel);
                }
            }
        }
        let args = git_args(repo_root, &rest);
        let cmd = sysproc::preview("git", &args);
        let out = run_cmd(None, "git", &args)?;
        if !out.status.success() {
            return Ok(empty_result(
                cmd,
                format!("git show 失败：{}", first_line(&out.stderr)),
            ));
        }
        let text = String::from_utf8_lossy(&out.stdout).to_string();
        return Ok(finalize_diff(text, cmd));
    }

    // 工作区：git diff HEAD 同时覆盖暂存区与工作区。
    let build = |extra: &[String]| -> Vec<String> {
        let mut rest = vec![s("diff"), s("--no-color"), s("--no-ext-diff")];
        rest.extend(extra.iter().cloned());
        rest.push(s("--"));
        rest.push(rel.clone());
        git_args(repo_root, &rest)
    };
    let head_args = build(&[s("HEAD")]);
    let cmd = sysproc::preview("git", &head_args);
    let head_out = run_cmd(None, "git", &head_args)?;
    let mut text = String::new();
    if head_out.status.success() {
        text = String::from_utf8_lossy(&head_out.stdout).to_string();
    } else {
        // 空仓库还没有 HEAD：分别取暂存区与工作区。
        let staged_args = build(&[s("--cached")]);
        if let Ok(o) = run_cmd(None, "git", &staged_args) {
            if o.status.success() {
                text.push_str(&String::from_utf8_lossy(&o.stdout));
            }
        }
        let unstaged_args = build(&[]);
        if let Ok(o) = run_cmd(None, "git", &unstaged_args) {
            if o.status.success() {
                let part = String::from_utf8_lossy(&o.stdout);
                if !part.trim().is_empty() {
                    if !text.is_empty() {
                        text.push('\n');
                    }
                    text.push_str(&part);
                }
            }
        }
    }
    if !text.trim().is_empty() {
        return Ok(finalize_diff(text, cmd));
    }
    if Path::new(path_abs).is_file() && is_git_untracked(repo_root, &rel) {
        return Ok(synth_new_file_diff(path_abs, &rel, cmd));
    }
    Ok(empty_result(
        cmd,
        "没有可显示的差异（文件未修改，或只有权限 / 换行等非文本变化）".into(),
    ))
}

fn is_svn_unversioned(repo_root: &str, path_abs: &str) -> bool {
    let args = svn_args(&[s("status"), s("--xml"), path_abs.to_string()]);
    if let Ok(o) = run_cmd(Some(repo_root), "svn", &args) {
        if o.status.success() {
            let xml = String::from_utf8_lossy(&o.stdout);
            if let Some(list) = parse_svn_status_xml(&xml) {
                if let Some((_, item)) = list.first() {
                    return item == "unversioned";
                }
            }
        }
    }
    false
}

fn svn_diff(
    repo_root: &str,
    path_abs: &str,
    scope: &str,
    commit_id: &str,
    _old_path: &str,
) -> Result<VcsDiffResult, String> {
    if scope == "commit" {
        let rev = commit_id.trim();
        if rev.is_empty() {
            return Err("缺少修订号。".into());
        }
        let args = svn_args(&[
            s("diff"),
            s("-c"),
            rev.to_string(),
            s("--"),
            path_abs.to_string(),
        ]);
        let cmd = sysproc::preview("svn", &args);
        let out = run_cmd(Some(repo_root), "svn", &args)?;
        let text = decode_console_bytes(&out.stdout);
        if out.status.success() && !text.trim().is_empty() {
            return Ok(finalize_diff(text, cmd));
        }
        // 回退：用 ^/ 仓库根相对路径（文件在工作副本里已删除 / 重命名时）。
        if let Some(rel_wc) = rel_to_base(path_abs, repo_root) {
            if !rel_wc.is_empty() {
                let wc_prefix = svn_wc_prefix(repo_root).unwrap_or_default();
                let repo_rel = if wc_prefix.is_empty() {
                    rel_wc
                } else {
                    format!("{wc_prefix}/{rel_wc}")
                };
                let caret = format!("^/{repo_rel}");
                let args2 = svn_args(&[
                    s("diff"),
                    s("-c"),
                    rev.to_string(),
                    s("--"),
                    caret,
                ]);
                let out2 = run_cmd(Some(repo_root), "svn", &args2)?;
                if out2.status.success() && !out2.stdout.is_empty() {
                    let text2 = decode_console_bytes(&out2.stdout);
                    return Ok(finalize_diff(text2, sysproc::preview("svn", &args2)));
                }
            }
        }
        if !out.status.success() {
            return Ok(empty_result(
                cmd,
                format!("svn diff 失败：{}", first_line(&out.stderr)),
            ));
        }
        return Ok(empty_result(cmd, "没有可显示的差异".into()));
    }

    // 工作区
    let args = svn_args(&[s("diff"), s("--"), path_abs.to_string()]);
    let cmd = sysproc::preview("svn", &args);
    let out = run_cmd(Some(repo_root), "svn", &args)?;
    let text = decode_console_bytes(&out.stdout);
    if out.status.success() && !text.trim().is_empty() {
        return Ok(finalize_diff(text, cmd));
    }
    // 未纳入版本控制的文件 `svn diff` 会报错（E155010）或没有输出：直接合成一份新增 diff。
    if Path::new(path_abs).is_file() && is_svn_unversioned(repo_root, path_abs) {
        if let Some(rel_wc) = rel_to_base(path_abs, repo_root) {
            if !rel_wc.is_empty() {
                return Ok(synth_new_file_diff(path_abs, &rel_wc, cmd));
            }
        }
    }
    if !out.status.success() {
        return Ok(empty_result(
            cmd,
            format!("svn diff 失败：{}", first_line(&out.stderr)),
        ));
    }
    Ok(empty_result(cmd, "没有可显示的差异".into()))
}

pub fn diff(
    repo_kind: &str,
    repo_root: &str,
    path: &str,
    scope: &str,
    commit_id: &str,
    old_path: &str,
) -> Result<VcsDiffResult, String> {
    let kind = repo_kind.trim().to_ascii_lowercase();
    if kind == "svn" {
        return svn_diff(repo_root, path, scope, commit_id, old_path);
    }
    if kind == "git" {
        return git_diff(repo_root, path, scope, commit_id, old_path);
    }
    if Path::new(repo_root).join(".svn").exists() {
        svn_diff(repo_root, path, scope, commit_id, old_path)
    } else {
        git_diff(repo_root, path, scope, commit_id, old_path)
    }
}

// ---- 工作区写操作（暂存 / 取消暂存 / 丢弃 / 提交） -------------------------

fn effective_kind(repo_kind: &str, repo_root: &str) -> String {
    let k = repo_kind.trim().to_ascii_lowercase();
    if k == "svn" || k == "git" {
        return k;
    }
    if Path::new(repo_root).join(".svn").exists() {
        "svn".into()
    } else {
        "git".into()
    }
}

/// 子进程失败时的可读说明（优先 stderr，其次 stdout；过长截断）。
fn failure_detail(out: &Output) -> String {
    let mut text = decode_console_bytes(&out.stderr).trim().to_string();
    if text.is_empty() {
        text = decode_console_bytes(&out.stdout).trim().to_string();
    }
    if text.is_empty() {
        return match out.status.code() {
            Some(code) => format!("命令失败（退出码 {code}）"),
            None => "命令失败".into(),
        };
    }
    truncate_chars(&text, 800)
}

/// 写操作前的路径范围校验：必须在版本库根目录之下且不是根目录本身。
fn ensure_repo_rel(repo_root: &str, path: &str) -> Result<String, String> {
    let rel = rel_to_base(path, repo_root)
        .ok_or_else(|| "路径不在版本库根目录下，已拒绝写操作。".to_string())?;
    if rel.is_empty() {
        return Err("目标是版本库根目录，不能作为文件操作。".into());
    }
    Ok(rel)
}

/// 暂存 / 添加到版本库：git `add`；svn `add`。
pub fn stage(repo_kind: &str, repo_root: &str, path: &str) -> Result<ActionOutcome, String> {
    let kind = effective_kind(repo_kind, repo_root);
    ensure_repo_rel(repo_root, path)?;
    if kind == "svn" {
        let args = svn_args(&[s("add"), s("--"), path.to_string()]);
        let cmd = sysproc::preview("svn", &args);
        let out = run_cmd(Some(repo_root), "svn", &args)?;
        if !out.status.success() {
            return Err(format!("svn add 失败：{}", failure_detail(&out)));
        }
        return Ok(ActionOutcome {
            ok: true,
            message: format!("已添加到版本库：{}", paths::name_of(path)),
            command: cmd,
        });
    }
    let rel = ensure_repo_rel(repo_root, path)?;
    let args = git_args(repo_root, &[s("add"), s("--"), rel]);
    let cmd = sysproc::preview("git", &args);
    let out = run_cmd(None, "git", &args)?;
    if !out.status.success() {
        return Err(format!("git add 失败：{}", failure_detail(&out)));
    }
    Ok(ActionOutcome {
        ok: true,
        message: format!("已暂存：{}", paths::name_of(path)),
        command: cmd,
    })
}

/// 取消暂存（仅 git）：优先 `restore --staged`，旧版 git 退回 `reset HEAD`。
pub fn unstage(repo_kind: &str, repo_root: &str, path: &str) -> Result<ActionOutcome, String> {
    let kind = effective_kind(repo_kind, repo_root);
    if kind == "svn" {
        return Err("svn 没有暂存区，无法取消暂存。".into());
    }
    let rel = ensure_repo_rel(repo_root, path)?;
    let args = git_args(
        repo_root,
        &[s("restore"), s("--staged"), s("--"), rel.clone()],
    );
    let cmd = sysproc::preview("git", &args);
    let out = run_cmd(None, "git", &args)?;
    if out.status.success() {
        return Ok(ActionOutcome {
            ok: true,
            message: format!("已取消暂存：{}", paths::name_of(path)),
            command: cmd,
        });
    }
    let fallback = git_args(repo_root, &[s("reset"), s("HEAD"), s("--"), rel]);
    let cmd2 = sysproc::preview("git", &fallback);
    let out2 = run_cmd(None, "git", &fallback)?;
    if !out2.status.success() {
        return Err(format!(
            "git 取消暂存失败：{}",
            failure_detail(&out2)
        ));
    }
    Ok(ActionOutcome {
        ok: true,
        message: format!("已取消暂存：{}", paths::name_of(path)),
        command: cmd2,
    })
}

/// 丢弃更改 / 还原 / 从版本库删除。
/// git：`restore --worktree -- path`（未跟踪文件不在此处理）；
/// svn：`action == "delete"` 走 `svn delete`，否则 `svn revert`。
pub fn discard(
    repo_kind: &str,
    repo_root: &str,
    path: &str,
    old_path: &str,
    action: &str,
) -> Result<ActionOutcome, String> {
    let kind = effective_kind(repo_kind, repo_root);
    ensure_repo_rel(repo_root, path)?;
    if kind == "svn" {
        let is_delete = action.trim().eq_ignore_ascii_case("delete");
        let verb = if is_delete { "delete" } else { "revert" };
        let args = svn_args(&[s(verb), s("--"), path.to_string()]);
        let cmd = sysproc::preview("svn", &args);
        let out = run_cmd(Some(repo_root), "svn", &args)?;
        if !out.status.success() {
            return Err(format!("svn {verb} 失败：{}", failure_detail(&out)));
        }
        return Ok(ActionOutcome {
            ok: true,
            message: if is_delete {
                format!("已从版本库删除：{}", paths::name_of(path))
            } else {
                format!("已还原更改：{}", paths::name_of(path))
            },
            command: cmd,
        });
    }
    let rel = ensure_repo_rel(repo_root, path)?;
    let mut paths = vec![rel];
    if !old_path.trim().is_empty() {
        if let Some(old_rel) = rel_to_base(old_path, repo_root) {
            if !old_rel.is_empty()
                && !paths
                    .iter()
                    .any(|p| p.eq_ignore_ascii_case(&old_rel))
            {
                paths.push(old_rel);
            }
        }
    }
    let mut rest = vec![s("restore"), s("--worktree"), s("--")];
    rest.extend(paths);
    let args = git_args(repo_root, &rest);
    let cmd = sysproc::preview("git", &args);
    let out = run_cmd(None, "git", &args)?;
    if !out.status.success() {
        return Err(format!("git restore 失败：{}", failure_detail(&out)));
    }
    Ok(ActionOutcome {
        ok: true,
        message: format!("已丢弃更改：{}", paths::name_of(path)),
        command: cmd,
    })
}

/// 取文本里最后一段连续数字（用于从 `svn commit` 输出里取修订号）。
fn last_number(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut best: Option<String> = None;
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_digit() {
            let start = i;
            while i < bytes.len() && bytes[i].is_ascii_digit() {
                i += 1;
            }
            best = Some(text[start..i].to_string());
        } else {
            i += 1;
        }
    }
    best
}

/// 提交选定文件（`paths` 非空）或 git 暂存区（`paths` 为空）。
///
/// * git：先把选定路径（含未跟踪 / 删除）`add -A` 暂存，再 `commit -m msg -- <paths>` 只提交
///   这些路径；未选中的已暂存改动留在暂存区。`paths` 为空时按暂存区整体提交。
/// * svn：没有暂存区，直接把选定路径作为提交目标（未纳入版本控制的 `?` 文件会由 svn 报错）。
///
/// 返回短提交 id（git）或 `r<修订号>`（svn）。
pub fn commit(
    repo_kind: &str,
    repo_root: &str,
    message: &str,
    paths: &[String],
) -> Result<String, String> {
    let kind = effective_kind(repo_kind, repo_root);
    let msg = message.trim();
    if msg.is_empty() {
        return Err("提交说明不能为空。".into());
    }
    if !Path::new(repo_root).is_dir() {
        return Err(format!("版本库目录不存在：{repo_root}"));
    }
    // 校验并去重选定路径：相对 repo_root 的路径（正斜杠）用于 git，原始绝对路径用于 svn。
    let mut rels: Vec<String> = Vec::new();
    let mut abs_paths: Vec<String> = Vec::new();
    for raw in paths {
        let p = raw.trim();
        if p.is_empty() {
            continue;
        }
        let rel = ensure_repo_rel(repo_root, p)?;
        if rels.iter().any(|x| x.eq_ignore_ascii_case(&rel)) {
            continue;
        }
        rels.push(rel);
        abs_paths.push(p.to_string());
    }
    if kind == "svn" {
        if abs_paths.is_empty() {
            return Err("请先选择要提交的文件。".into());
        }
        // svn.exe 在 Windows 上可能按系统 ANSI 代码页解释命令行参数，中文 / 多行说明直接走
        // `-m` 会因编码不匹配报 E125005（svn:log 不是 UTF-8）；改用 UTF-8 临时文件 + `-F`。
        let msg_path = std::env::temp_dir().join(format!(
            "valise-svn-msg-{}-{}.txt",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::write(&msg_path, msg.as_bytes())
            .map_err(|e| format!("写入提交说明临时文件失败：{e}"))?;
        let mut rest = vec![
            s("commit"),
            s("-F"),
            msg_path.to_string_lossy().to_string(),
            s("--encoding"),
            s("UTF-8"),
            s("--"),
        ];
        rest.extend(abs_paths);
        let args = svn_args(&rest);
        let res = run_cmd(Some(repo_root), "svn", &args);
        let _ = fs::remove_file(&msg_path);
        let out = res?;
        if !out.status.success() {
            return Err(format!("svn commit 失败：{}", failure_detail(&out)));
        }
        let stdout = decode_console_bytes(&out.stdout);
        return Ok(match last_number(&stdout) {
            Some(n) => format!("r{n}"),
            None => "HEAD".into(),
        });
    }
    if !rels.is_empty() {
        // 选中的未跟踪文件 / 删除也要能直接提交：先按路径暂存，不影响未选中的文件。
        let mut add_rest = vec![s("add"), s("-A"), s("--")];
        add_rest.extend(rels.iter().cloned());
        let add_args = git_args(repo_root, &add_rest);
        let out = run_cmd(None, "git", &add_args)?;
        if !out.status.success() {
            return Err(format!("git add 失败：{}", failure_detail(&out)));
        }
    } else {
        let check_args = git_args(repo_root, &[s("diff"), s("--cached"), s("--quiet"), s("--")]);
        let check = run_cmd(None, "git", &check_args)?;
        if check.status.success() {
            return Err("没有可提交的更改，请先勾选要提交的文件或暂存更改。".into());
        }
        if check.status.code() != Some(1) {
            return Err(format!("检查暂存区失败：{}", failure_detail(&check)));
        }
    }
    let mut rest = vec![s("commit"), s("-m"), msg.to_string()];
    if !rels.is_empty() {
        rest.push(s("--"));
        rest.extend(rels);
    }
    let args = git_args(repo_root, &rest);
    let out = run_cmd(None, "git", &args)?;
    if !out.status.success() {
        return Err(failure_detail(&out));
    }
    let rev_args = git_args(repo_root, &[s("rev-parse"), s("--short"), s("HEAD")]);
    let short = match run_cmd(None, "git", &rev_args) {
        Ok(o) if o.status.success() => decode_console_bytes(&o.stdout).trim().to_string(),
        _ => String::new(),
    };
    Ok(if short.is_empty() { "HEAD".into() } else { short })
}

/// 运行 git 子进程并禁用终端凭据提示（图形环境下避免卡在不可见的 stdin 上）。
fn run_git_quiet_env(args: &[String]) -> Result<Output, String> {
    let mut cmd = std::process::Command::new("git");
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0");
    sysproc::hide_console(&mut cmd);
    cmd.output().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            "未找到 git 命令（请确认已安装并在 PATH 中）".to_string()
        } else {
            format!("无法执行 git：{e}")
        }
    })
}

/// 把本地提交推送到远端（仅 git）。
///
/// * svn：`svn commit` 本身就会直接上传到中央仓库，没有单独的 push 步骤，返回明确提示。
/// * git：优先 `git push` 推送到已配置的上游分支；当前分支没有上游时，若存在 `origin`
///   远端则自动 `git push -u origin <branch>`。禁用终端凭据提示避免后台线程卡死。
pub fn push(repo_kind: &str, repo_root: &str) -> Result<ActionOutcome, String> {
    let kind = effective_kind(repo_kind, repo_root);
    if kind == "svn" {
        return Err("svn 提交会直接上传到远程仓库，无需单独推送。".into());
    }
    if !Path::new(repo_root).is_dir() {
        return Err(format!("版本库目录不存在：{repo_root}"));
    }
    let up_args = git_args(
        repo_root,
        &[
            s("rev-parse"),
            s("--abbrev-ref"),
            s("--symbolic-full-name"),
            s("@{u}"),
        ],
    );
    let up = run_cmd(None, "git", &up_args)?;
    let mut rest = vec![s("push")];
    let mut new_branch = String::new();
    if !up.status.success() {
        let cur_args = git_args(repo_root, &[s("rev-parse"), s("--abbrev-ref"), s("HEAD")]);
        let cur = run_cmd(None, "git", &cur_args)?;
        let branch = decode_console_bytes(&cur.stdout).trim().to_string();
        if !cur.status.success() || branch.is_empty() || branch == "HEAD" {
            return Err("当前不在任何分支上，无法推送。".into());
        }
        let rem_args = git_args(repo_root, &[s("remote")]);
        let rem = run_cmd(None, "git", &rem_args)?;
        let remotes = decode_console_bytes(&rem.stdout);
        if !rem.status.success() || !remotes.lines().any(|l| l.trim() == "origin") {
            return Err("当前分支没有配置上游分支，且仓库没有 origin 远端可以推送。".into());
        }
        rest.push(s("-u"));
        rest.push(s("origin"));
        rest.push(branch.clone());
        new_branch = branch;
    }
    let args = git_args(repo_root, &rest);
    let command = sysproc::preview("git", &args);
    let out = run_git_quiet_env(&args)?;
    if !out.status.success() {
        return Err(format!("git push 失败：{}", failure_detail(&out)));
    }
    let detail = first_line(&out.stderr);
    let message = if !new_branch.is_empty() {
        format!("已推送并设置上游：origin/{new_branch}")
    } else if detail.is_empty() {
        "已推送".into()
    } else {
        format!("已推送：{detail}")
    };
    Ok(ActionOutcome {
        ok: true,
        message,
        command,
    })
}

// ---- 轻量 XML 解析（svn --xml 输出） ---------------------------------------

fn xml_unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        if s.as_bytes()[i] == b'&' {
            if let Some(semi) = s[i..].find(';') {
                let ent = &s[i + 1..i + semi];
                let named = match ent {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    _ => None,
                };
                let numeric = if named.is_none() {
                    if let Some(hex) = ent.strip_prefix("#x").or_else(|| ent.strip_prefix("#X")) {
                        u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
                    } else if let Some(dec) = ent.strip_prefix('#') {
                        dec.parse::<u32>().ok().and_then(char::from_u32)
                    } else {
                        None
                    }
                } else {
                    None
                };
                if let Some(ch) = named.or(numeric) {
                    out.push(ch);
                    i += semi + 1;
                    continue;
                }
            }
        }
        let ch = s[i..].chars().next().unwrap();
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// 从一个标签文本（`<entry path="...">`）里取属性值。
fn parse_attr(tag: &str, name: &str) -> Option<String> {
    let mut from = 0;
    while let Some(pos) = tag[from..].find(name) {
        let abs = from + pos;
        let before_ok = abs == 0 || tag.as_bytes()[abs - 1].is_ascii_whitespace();
        from = abs + name.len();
        if !before_ok {
            continue;
        }
        let rest = tag[from..].trim_start();
        let Some(after_eq) = rest.strip_prefix('=') else {
            continue;
        };
        let after_eq = after_eq.trim_start();
        let Some(quote) = after_eq.chars().next().filter(|c| *c == '"' || *c == '\'') else {
            continue;
        };
        let body = &after_eq[1..];
        if let Some(end) = body.find(quote) {
            return Some(xml_unescape(&body[..end]));
        }
    }
    None
}

fn element_text(block: &str, tag: &str) -> Option<String> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let start = block.find(&open)? + open.len();
    let end = block[start..].find(&close)? + start;
    Some(xml_unescape(&block[start..end]))
}

/// 解析 `svn status --xml` → `[(条目路径, wc-status item)]`。
fn parse_svn_status_xml(xml: &str) -> Option<Vec<(String, String)>> {
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(rel) = xml[pos..].find("<entry") {
        let start = pos + rel;
        let tag_end = start + xml[start..].find('>')?;
        let tag = &xml[start..=tag_end];
        let path = parse_attr(tag, "path")?;
        let ws_start = tag_end + xml[tag_end..].find("<wc-status")?;
        let ws_end = ws_start + xml[ws_start..].find('>')?;
        let item = parse_attr(&xml[ws_start..=ws_end], "item").unwrap_or_default();
        out.push((path, item));
        pos = ws_end + 1;
    }
    Some(out)
}

/// 解析 `svn log -v --xml`。
fn parse_svn_log(xml: &str) -> Vec<SvnLogEntry> {
    let mut out = Vec::new();
    let mut pos = 0;
    while let Some(rel) = xml[pos..].find("<logentry") {
        let start = pos + rel;
        let Some(tag_end_rel) = xml[start..].find('>') else {
            break;
        };
        let tag_end = start + tag_end_rel;
        let rev = parse_attr(&xml[start..=tag_end], "revision").unwrap_or_default();
        let Some(end_rel) = xml[tag_end..].find("</logentry>") else {
            break;
        };
        let block = &xml[tag_end + 1..tag_end + end_rel];
        let author = element_text(block, "author").unwrap_or_default();
        let date = element_text(block, "date").unwrap_or_default();
        let message = element_text(block, "msg").unwrap_or_default();
        let mut paths = Vec::new();
        let mut ppos = 0;
        while let Some(prel) = block[ppos..].find("<path") {
            let pstart = ppos + prel;
            let next = block[pstart + 5..].chars().next();
            if !matches!(next, Some(' ') | Some('\n') | Some('\r') | Some('\t') | Some('>')) {
                ppos = pstart + 5;
                continue;
            }
            let Some(ptag_end_rel) = block[pstart..].find('>') else {
                break;
            };
            let ptag_end = pstart + ptag_end_rel;
            let ptag = &block[pstart..=ptag_end];
            let action = parse_attr(ptag, "action").unwrap_or_default();
            let kind = parse_attr(ptag, "kind").unwrap_or_default();
            let Some(close_rel) = block[ptag_end..].find("</path>") else {
                break;
            };
            let text = xml_unescape(&block[ptag_end + 1..ptag_end + close_rel]);
            paths.push((action, text, kind));
            ppos = ptag_end + close_rel + "</path>".len();
        }
        out.push(SvnLogEntry {
            rev,
            author,
            date,
            message: message.trim().to_string(),
            paths,
        });
        pos = tag_end + end_rel + "</logentry>".len();
    }
    out
}

/// 解析 svn 的 ISO UTC 时间（`2026-12-15T05:09:35.376100Z`）为 Unix 秒。
fn parse_iso_utc(s: &str) -> i64 {
    let b = s.as_bytes();
    if b.len() < 19 {
        return 0;
    }
    let num = |a: usize, z: usize| -> i64 {
        std::str::from_utf8(&b[a..z])
            .ok()
            .and_then(|x| x.parse::<i64>().ok())
            .unwrap_or(0)
    };
    let (y, mo, d) = (num(0, 4), num(5, 7), num(8, 10));
    let (h, mi, se) = (num(11, 13), num(14, 16), num(17, 19));
    if y == 0 {
        return 0;
    }
    days_from_civil(y, mo, d) * 86400 + h * 3600 + mi * 60 + se
}

fn days_from_civil(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let mp = (m + 9) % 12;
    let doy = (153 * mp + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + doe - 719468
}

// ---- 测试 ------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::RootInfo;
    use std::path::PathBuf;

    fn root_of(path: &str) -> RootInfo {
        RootInfo {
            group_id: "g".into(),
            group_name: "测试组".into(),
            folder_name: "沙箱".into(),
            path: path.to_string(),
        }
    }

    #[test]
    fn git_status_z_parses_rename_and_untracked() {
        let out = " M a.txt\0A  e.txt\0RM a2.txt\0a.txt\0?? c.txt\0";
        let entries = parse_git_status_z(out);
        assert_eq!(entries.len(), 4);
        assert_eq!((entries[0].status.as_str(), entries[0].path.as_str()), ("M", "a.txt"));
        assert_eq!((entries[1].status.as_str(), entries[1].path.as_str()), ("A", "e.txt"));
        assert_eq!(entries[2].status, "R");
        assert_eq!(entries[2].path, "a2.txt");
        assert_eq!(entries[2].old_path, "a.txt");
        assert_eq!(entries[3].status, "?");
        assert_eq!(entries[3].status_text, "未跟踪");
        // XY 两位原样保留，用于区分暂存 / 未暂存
        assert_eq!((entries[0].index_status.as_str(), entries[0].worktree_status.as_str()), (" ", "M"));
        assert_eq!((entries[1].index_status.as_str(), entries[1].worktree_status.as_str()), ("A", " "));
        assert_eq!((entries[2].index_status.as_str(), entries[2].worktree_status.as_str()), ("R", "M"));
        assert_eq!((entries[3].index_status.as_str(), entries[3].worktree_status.as_str()), ("?", "?"));
    }

    #[test]
    fn git_status_labels_cover_conflict_and_worktree_only() {
        assert_eq!(git_status_label('U', 'U').0, "U");
        assert_eq!(git_status_label(' ', 'M').0, "M");
        assert_eq!(git_status_label(' ', 'D').0, "D");
        assert_eq!(git_status_label('A', 'M').0, "A");
        assert_eq!(git_status_label('?', '?').0, "?");
    }

    #[test]
    fn rel_helpers_are_case_insensitive() {
        assert_eq!(rel_to_base("C:\\Work\\Repo\\src", "c:/work/repo").as_deref(), Some("src"));
        assert_eq!(rel_to_base("C:\\Work\\Repo", "C:\\Work\\Repo").as_deref(), Some(""));
        assert!(rel_to_base("C:\\Other", "C:\\Work\\Repo").is_none());
        assert_eq!(
            rel_under("C:\\Work\\Repo\\src\\a.rs", "c:\\work\\repo\\src").as_deref(),
            Some("a.rs")
        );
        assert_eq!(join_abs("C:\\Work\\Repo\\", "/src/a.rs"), "C:\\Work\\Repo\\src\\a.rs");
    }

    #[test]
    fn scope_pair_strips_subdir_prefix() {
        let (p, o) = scope_pair("src/a.rs", "src/b.rs", "src/").unwrap();
        assert_eq!((p.as_str(), o.as_str()), ("a.rs", "b.rs"));
        assert!(scope_pair("other/a.rs", "", "src/").is_none());
        let (p, o) = scope_pair("a.rs", "", "").unwrap();
        assert_eq!((p.as_str(), o.as_str()), ("a.rs", ""));
    }

    #[test]
    fn svn_status_xml_parses_items() {
        let xml = r#"<?xml version="1.0"?>
<status>
<target path=".">
<entry path="a &amp; b.txt">
<wc-status item="modified" revision="2" props="none"></wc-status>
</entry>
<entry
   path="sub\c.txt">
<wc-status
   props="none"
   item="added">
</wc-status>
</entry>
<entry path="untracked.txt"><wc-status item="unversioned"></wc-status></entry>
</target></status>"#;
        let list = parse_svn_status_xml(xml).unwrap();
        assert_eq!(list.len(), 3);
        assert_eq!(list[0], ("a & b.txt".to_string(), "modified".to_string()));
        assert_eq!(list[1].0, "sub\\c.txt");
        assert_eq!(list[1].1, "added");
        assert_eq!(svn_status_label(&list[2].1).unwrap().0, "?");
        assert!(svn_status_label("normal").is_none());
    }

    #[test]
    fn svn_log_xml_parses_entries_and_paths() {
        let xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<log>
<logentry
   revision="5">
<author>alice</author>
<date>2026-12-15T05:09:35.376100Z</date>
<paths>
<path
   text-mods="false"
   kind="file"
   action="D"
   prop-mods="false">/trunk/sub dir/b.txt</path>
<path
   action="A"
   kind="file">/trunk/sub dir/b2.txt</path>
<path action="M" kind="dir">/trunk/sub dir</path>
</paths>
<msg>rename b &amp; tidy</msg>
</logentry>
<logentry revision="4">
<author>bob</author>
<date>2026-12-15T05:09:34.000000Z</date>
<paths><path action="M" kind="file">/trunk/a.txt</path></paths>
<msg>second</msg>
</logentry>
</log>"#;
        let entries = parse_svn_log(xml);
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].rev, "5");
        assert_eq!(entries[0].author, "alice");
        assert_eq!(entries[0].message, "rename b & tidy");
        assert_eq!(entries[0].paths.len(), 3);
        assert_eq!(entries[0].paths[0].0, "D");
        assert_eq!(entries[0].paths[0].1, "/trunk/sub dir/b.txt");
        assert_eq!(entries[0].paths[0].2, "file");
        assert_eq!(entries[1].rev, "4");
        assert_eq!(entries[1].author, "bob");
        assert_eq!(parse_iso_utc(&entries[0].date), 1797311375);
        assert!(parse_iso_utc(&entries[1].date) > 0);
    }

    #[test]
    fn iso_time_to_unix() {
        // 1970-01-01T00:00:00Z = 0；2026-12-15T05:09:35Z 与 `date -d` 对齐。
        assert_eq!(parse_iso_utc("1970-01-01T00:00:00.000000Z"), 0);
        assert_eq!(parse_iso_utc("2026-12-15T05:09:35.376100Z"), 1797311375);
        assert_eq!(parse_iso_utc("bad"), 0);
    }

    #[test]
    fn svn_log_path_maps_through_wc_prefix() {
        assert_eq!(
            map_svn_log_path("/trunk/sub/a.txt", "trunk", "C:\\wc", "C:\\wc").as_deref(),
            Some("sub\\a.txt")
        );
        assert_eq!(
            map_svn_log_path("/trunk/sub/a.txt", "trunk", "C:\\wc", "C:\\wc\\sub").as_deref(),
            Some("a.txt")
        );
        // 兄弟路径被过滤掉
        assert!(map_svn_log_path("/trunk/other/a.txt", "trunk", "C:\\wc", "C:\\wc\\sub").is_none());
        // 仓库根即工作副本根
        assert_eq!(
            map_svn_log_path("/a.txt", "", "C:\\wc", "C:\\wc").as_deref(),
            Some("a.txt")
        );
    }

    #[test]
    fn diff_truncation_and_line_classification_helpers() {
        let (cut, truncated) = truncate_diff("+a\n+b\n");
        assert_eq!(cut, "+a\n+b\n");
        assert!(!truncated);
    }

    /// 在临时目录建一个 git 仓库：两次提交 + 工作区修改 / 暂存新增 / 未跟踪文件。
    fn git_sandbox(tag: &str) -> Option<(PathBuf, impl FnOnce())> {
        let base = std::env::temp_dir().join(format!(
            "valise-vcs-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        fs::create_dir_all(base.join("sub")).ok()?;
        let git = |args: &[&str]| -> bool {
            std::process::Command::new("git")
                .arg("-C")
                .arg(&base)
                .args([
                    "-c",
                    "user.name=tester",
                    "-c",
                    "user.email=t@example.com",
                    "-c",
                    "commit.gpgsign=false",
                ])
                .args(args)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        };
        if !git(&["init", "-q"]) {
            let _ = fs::remove_dir_all(&base);
            return None;
        }
        fs::write(base.join("a.txt"), "line1\n").ok()?;
        fs::write(base.join("sub").join("b.txt"), "b1\n").ok()?;
        if !git(&["add", "."]) || !git(&["commit", "-qm", "first commit"]) {
            let _ = fs::remove_dir_all(&base);
            return None;
        }
        fs::write(base.join("a.txt"), "line1\nline2\n").ok()?;
        if !git(&["add", "a.txt"]) || !git(&["commit", "-qm", "second change"]) {
            let _ = fs::remove_dir_all(&base);
            return None;
        }
        // 工作区：修改 a.txt、暂存新增 e.txt、未跟踪 c.txt
        fs::write(base.join("a.txt"), "line1\nline2\nline3\n").ok()?;
        fs::write(base.join("e.txt"), "staged new\n").ok()?;
        let _ = git(&["add", "e.txt"]);
        fs::write(base.join("c.txt"), "untracked line\n").ok()?;
        let root = base.clone();
        Some((base, move || {
            let _ = fs::remove_dir_all(root);
        }))
    }

    #[test]
    fn git_worktree_status_history_and_diff() {
        let Some((dir, done)) = git_sandbox("git") else {
            eprintln!("跳过：本机没有可用的 git");
            return;
        };
        let root_path = dir.to_string_lossy().to_string();
        let roots = vec![root_of(&root_path)];

        // 工作区状态
        let st = worktree_status(&roots);
        let map: std::collections::HashMap<String, (String, String)> = st
            .changes
            .iter()
            .map(|c| (c.relative_path.clone(), (c.status.clone(), c.name.clone())))
            .collect();
        assert_eq!(st.repos.len(), 1);
        assert_eq!(st.repos[0].kind, "git");
        assert_eq!(map.get("a.txt"), Some(&("M".to_string(), "a.txt".to_string())));
        assert_eq!(map.get("e.txt"), Some(&("A".to_string(), "e.txt".to_string())));
        assert_eq!(map.get("c.txt"), Some(&("?".to_string(), "c.txt".to_string())));
        assert!(!map.contains_key("sub\\b.txt"), "{map:?}");

        // 历史：两条提交，新的在前
        let hist = history(&roots, 10);
        assert_eq!(hist.commits.len(), 2);
        assert_eq!(hist.commits[0].message, "second change");
        assert_eq!(hist.commits[0].files.len(), 1);
        assert_eq!(hist.commits[0].files[0].relative_path, "a.txt");
        assert_eq!(hist.commits[0].files[0].status, "M");
        assert_eq!(hist.commits[1].message, "first commit");
        assert_eq!(hist.commits[1].files.len(), 2);

        // 工作区 diff（修改）
        let a = dir.join("a.txt").to_string_lossy().to_string();
        let d = diff("git", &root_path, &a, "worktree", "", "").unwrap();
        assert!(!d.empty && !d.binary, "{}", d.message);
        assert!(d.text.contains("+line3"), "{}", d.text);

        // 工作区 diff（暂存新增）
        let e = dir.join("e.txt").to_string_lossy().to_string();
        let d = diff("git", &root_path, &e, "worktree", "", "").unwrap();
        assert!(d.text.contains("+staged new"), "{}", d.text);

        // 工作区 diff（未跟踪：合成新增 diff）
        let c = dir.join("c.txt").to_string_lossy().to_string();
        let d = diff("git", &root_path, &c, "worktree", "", "").unwrap();
        assert!(d.text.contains("+untracked line"), "{}", d.text);
        assert!(d.text.contains("new file mode"), "{}", d.text);

        // 历史 diff：取最新提交
        let head = hist.commits[0].id.clone();
        let d = diff("git", &root_path, &a, "commit", &head, "").unwrap();
        assert!(d.text.contains("+line2"), "{}", d.text);

        // 只绑定子目录时，状态 / 历史 / diff 都收敛在子目录下
        let sub = dir.join("sub").to_string_lossy().to_string();
        let sub_roots = vec![root_of(&sub)];
        let sub_st = worktree_status(&sub_roots);
        assert!(sub_st.changes.is_empty(), "{:?}", sub_st.changes);
        let sub_hist = history(&sub_roots, 10);
        assert_eq!(sub_hist.commits.len(), 1);
        assert_eq!(sub_hist.commits[0].files[0].relative_path, "b.txt");

        done();
    }

    #[test]
    fn git_write_operations_stage_unstage_discard_and_commit() {
        let Some((dir, done)) = git_sandbox("ops") else {
            eprintln!("跳过：本机没有可用的 git");
            return;
        };
        let root = dir.to_string_lossy().to_string();
        let roots = vec![root_of(&root)];

        // 初始：a.txt 未暂存修改、e.txt 已暂存新增、c.txt 未跟踪
        let st = worktree_status(&roots);
        let a = dir.join("a.txt").to_string_lossy().to_string();
        let c = dir.join("c.txt").to_string_lossy().to_string();
        let info = st
            .changes
            .iter()
            .map(|x| (x.relative_path.clone(), (x.index_status.clone(), x.worktree_status.clone())))
            .collect::<std::collections::HashMap<_, _>>();
        assert_eq!(info.get("a.txt"), Some(&(" ".to_string(), "M".to_string())));
        assert_eq!(info.get("e.txt"), Some(&("A".to_string(), " ".to_string())));
        assert_eq!(info.get("c.txt"), Some(&("?".to_string(), "?".to_string())));

        // svn 无暂存区
        assert!(unstage("svn", &root, &a).is_err());

        // 暂存未跟踪文件 → 变成已暂存新增；再取消暂存 → 回到未跟踪
        stage("git", &root, &c).unwrap();
        let st = worktree_status(&roots);
        let row = st.changes.iter().find(|x| x.relative_path == "c.txt").unwrap();
        assert_eq!((row.index_status.as_str(), row.worktree_status.as_str()), ("A", " "));
        unstage("git", &root, &c).unwrap();
        let st = worktree_status(&roots);
        let row = st.changes.iter().find(|x| x.relative_path == "c.txt").unwrap();
        assert_eq!((row.index_status.as_str(), row.worktree_status.as_str()), ("?", "?"));

        // 越界路径被拒绝
        let outside = std::env::temp_dir().join("valise-outside-file.txt");
        assert!(stage("git", &root, &outside.to_string_lossy()).is_err());

        // 丢弃已跟踪文件的工作区修改 → 内容恢复
        assert!(fs::read_to_string(&a).unwrap().contains("line3"));
        discard("git", &root, &a, "", "revert").unwrap();
        let restored = fs::read_to_string(&a).unwrap();
        assert_eq!(restored, "line1\nline2\n");

        // 未跟踪文件不能走丢弃
        assert!(discard("git", &root, &c, "", "revert").is_err());

        // 提交前暂存区里还有 e.txt（之前的 sandbox add）
        let staged_check = commit("git", &root, "ops commit", &[]).unwrap();
        assert!(!staged_check.is_empty());
        let hist = history(&roots, 10);
        assert_eq!(hist.commits[0].message, "ops commit");

        // 没有已暂存内容时提交失败
        let err = commit("git", &root, "nothing", &[]).unwrap_err();
        assert!(err.contains("可提交"), "{err}");
        assert!(commit("svn", &root, "x", &[]).is_err());

        done();
    }

    fn run_tool(cwd: &Path, program: &str, args: &[&str]) -> bool {
        std::process::Command::new(program)
            .current_dir(cwd)
            .args(args)
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }

    #[test]
    fn svn_worktree_status_history_and_diff() {
        let base = std::env::temp_dir().join(format!(
            "valise-vcs-svn-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        let repo = base.join("repo");
        let wc = base.join("wc");
        if fs::create_dir_all(&base).is_err() || !run_tool(&base, "svnadmin", &["create", "repo"]) {
            eprintln!("跳过：本机没有可用的 svnadmin");
            let _ = fs::remove_dir_all(&base);
            return;
        }
        let url = format!("file:///{}", repo.to_string_lossy().replace('\\', "/"));
        let trunk = format!("{url}/trunk");
        if !run_tool(&base, "svn", &["--non-interactive", "mkdir", "-m", "mk trunk", &trunk])
            || !run_tool(&base, "svn", &["--non-interactive", "co", &trunk, "wc"])
        {
            eprintln!("跳过：svn 无法创建 / 检出本地仓库");
            let _ = fs::remove_dir_all(&base);
            return;
        }
        fs::create_dir_all(wc.join("sub")).unwrap();
        fs::create_dir_all(wc.join("中文目录")).unwrap();
        fs::write(wc.join("a.txt"), "hello\n").unwrap();
        fs::write(wc.join("sub").join("b.txt"), "b\n").unwrap();
        fs::write(wc.join("中文目录").join("中文文件.txt"), "第一行\n").unwrap();
        assert!(run_tool(
            &wc,
            "svn",
            &["--non-interactive", "add", "a.txt", "sub", "中文目录"]
        ));
        // 有些机器的 svn 自动属性会把新文件标成 octet-stream，显式标成文本才能出文本 diff。
        assert!(run_tool(
            &wc,
            "svn",
            &[
                "--non-interactive",
                "propset",
                "svn:mime-type",
                "text/plain",
                "中文目录/中文文件.txt"
            ]
        ));
        assert!(run_tool(&wc, "svn", &["--non-interactive", "commit", "-m", "first commit"]));

        // 工作区：修改 a.txt，新增（已 add）sub/c.txt，未跟踪 u.txt，中文路径文件被修改
        fs::write(wc.join("a.txt"), "hello\nworld\n").unwrap();
        fs::write(wc.join("sub").join("c.txt"), "added\n").unwrap();
        assert!(run_tool(&wc, "svn", &["--non-interactive", "add", "sub/c.txt"]));
        fs::write(wc.join("u.txt"), "untracked\n").unwrap();
        fs::write(wc.join("中文目录").join("中文文件.txt"), "第一行\n第二行改动\n").unwrap();

        let root_path = wc.to_string_lossy().to_string();
        let roots = vec![root_of(&root_path)];

        let st = worktree_status(&roots);
        assert_eq!(st.repos.len(), 1, "{:?}", st.warnings);
        assert_eq!(st.repos[0].kind, "svn");
        let map: std::collections::HashMap<String, String> = st
            .changes
            .iter()
            .map(|c| (c.relative_path.clone(), c.status.clone()))
            .collect();
        assert_eq!(map.get("a.txt").map(String::as_str), Some("M"), "{map:?}");
        assert_eq!(map.get("sub\\c.txt").map(String::as_str), Some("A"), "{map:?}");
        assert_eq!(map.get("u.txt").map(String::as_str), Some("?"), "{map:?}");
        assert_eq!(
            map.get("中文目录\\中文文件.txt").map(String::as_str),
            Some("M"),
            "{map:?}"
        );

        let hist = history(&roots, 10);
        assert_eq!(hist.commits.len(), 1, "{:?}", hist.warnings);
        assert_eq!(hist.commits[0].message, "first commit");
        assert!(hist.commits[0].timestamp > 0);
        let names: Vec<&str> = hist.commits[0]
            .files
            .iter()
            .map(|f| f.relative_path.as_str())
            .collect();
        assert!(names.contains(&"a.txt"), "{names:?}");
        assert!(names.contains(&"sub\\b.txt"), "{names:?}");
        assert!(names.contains(&"中文目录\\中文文件.txt"), "{names:?}");

        // 工作区 diff：修改 / 已 add 的新增 / 未跟踪（合成）
        let a = wc.join("a.txt").to_string_lossy().to_string();
        let d = diff("svn", &root_path, &a, "worktree", "", "").unwrap();
        assert!(d.text.contains("+world"), "{}", d.text);
        let c = wc.join("sub").join("c.txt").to_string_lossy().to_string();
        let d = diff("svn", &root_path, &c, "worktree", "", "").unwrap();
        assert!(d.text.contains("+added"), "{}", d.text);
        let u = wc.join("u.txt").to_string_lossy().to_string();
        let d = diff("svn", &root_path, &u, "worktree", "", "").unwrap();
        assert!(d.text.contains("+untracked"), "{}", d.text);
        assert!(d.text.contains("new file mode"), "{}", d.text);

        // 中文路径的 diff 头不能乱码：svn 的头部路径按系统 ANSI 代码页输出，
        // 正文是文件原始字节（UTF-8），两者要各自正确解码。
        let zh = wc
            .join("中文目录")
            .join("中文文件.txt")
            .to_string_lossy()
            .to_string();
        let d = diff("svn", &root_path, &zh, "worktree", "", "").unwrap();
        assert!(d.text.contains("中文文件.txt"), "{}", d.text);
        assert!(d.text.contains("+第二行改动"), "{}", d.text);
        assert!(!d.text.contains('\u{FFFD}'), "diff 中出现乱码替换符：{}", d.text);

        // 历史 diff：修订 2（first commit 在 mk trunk 之后）
        let rev = hist.commits[0].id.clone();
        let d = diff("svn", &root_path, &a, "commit", &rev, "").unwrap();
        assert!(d.text.contains("+hello"), "{}", d.text);
        let d = diff("svn", &root_path, &zh, "commit", &rev, "").unwrap();
        assert!(d.text.contains("中文文件.txt"), "{}", d.text);
        assert!(d.text.contains("+第一行"), "{}", d.text);
        assert!(!d.text.contains('\u{FFFD}'), "历史 diff 乱码：{}", d.text);

        // 写操作：svn 无暂存区；revert 还原修改；delete 标记删除后可再 revert 回来；add 未纳入版本控制的文件。
        assert!(unstage("svn", &root_path, &a).is_err());
        discard("svn", &root_path, &a, "", "revert").unwrap();
        assert_eq!(fs::read_to_string(&a).unwrap(), "hello\n");
        let b = wc.join("sub").join("b.txt").to_string_lossy().to_string();
        discard("svn", &root_path, &b, "", "delete").unwrap();
        let st2 = worktree_status(&roots);
        assert!(
            st2.changes
                .iter()
                .any(|c| c.relative_path == "sub\\b.txt" && c.status == "D"),
            "{:?}",
            st2.changes.iter().map(|c| (&c.relative_path, &c.status)).collect::<Vec<_>>()
        );
        discard("svn", &root_path, &b, "", "revert").unwrap();
        assert!(Path::new(&b).exists());
        stage("svn", &root_path, &u).unwrap();
        let st3 = worktree_status(&roots);
        assert!(
            st3.changes
                .iter()
                .any(|c| c.relative_path == "u.txt" && c.status == "A"),
            "{:?}",
            st3.changes.iter().map(|c| (&c.relative_path, &c.status)).collect::<Vec<_>>()
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn git_commit_selected_files_only() {
        let Some((dir, done)) = git_sandbox("commit-sel") else {
            eprintln!("跳过：本机没有可用的 git");
            return;
        };
        let root = dir.to_string_lossy().to_string();
        let roots = vec![root_of(&root)];
        let a = dir.join("a.txt").to_string_lossy().to_string();
        let c = dir.join("c.txt").to_string_lossy().to_string();

        // 空提交说明 / 越界路径被拒绝
        assert!(commit("git", &root, "  ", &[a.clone()]).is_err());
        let outside = std::env::temp_dir().join("valise-outside-commit.txt");
        assert!(commit("git", &root, "x", &[outside.to_string_lossy().to_string()]).is_err());

        // 只勾选 a.txt（已跟踪修改）与 c.txt（未跟踪）：两者自动暂存并提交，e.txt 的暂存改动保留。
        let id = commit("git", &root, "selected only\n\nbody line", &[a.clone(), c.clone()]).unwrap();
        assert!(!id.is_empty());
        let hist = history(&roots, 10);
        assert_eq!(hist.commits[0].message, "selected only");
        let mut names: Vec<String> = hist.commits[0]
            .files
            .iter()
            .map(|f| f.relative_path.clone())
            .collect();
        names.sort();
        assert_eq!(names, vec!["a.txt".to_string(), "c.txt".to_string()]);

        let st = worktree_status(&roots);
        let rem: Vec<(&str, &str)> = st
            .changes
            .iter()
            .map(|x| (x.relative_path.as_str(), x.status.as_str()))
            .collect();
        assert_eq!(rem, vec![("e.txt", "A")]);

        // 未勾选任何文件时按暂存区提交：e.txt 仍在暂存区，会被提交
        let staged_id = commit("git", &root, "staged only", &[]).unwrap();
        assert!(!staged_id.is_empty());
        let hist2 = history(&roots, 10);
        assert_eq!(hist2.commits[0].message, "staged only");
        assert_eq!(hist2.commits[0].files.len(), 1);
        assert_eq!(hist2.commits[0].files[0].relative_path, "e.txt");
        // 暂存区已空时提交失败
        let err = commit("git", &root, "after", &[]).unwrap_err();
        assert!(err.contains("可提交"), "{err}");

        done();
    }

    #[test]
    fn svn_commit_selected_files_only() {
        let base = std::env::temp_dir().join(format!(
            "valise-vcs-svn-commit-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        let repo = base.join("repo");
        let wc = base.join("wc");
        if fs::create_dir_all(&base).is_err() || !run_tool(&base, "svnadmin", &["create", "repo"]) {
            eprintln!("跳过：本机没有可用的 svnadmin");
            let _ = fs::remove_dir_all(&base);
            return;
        }
        let url = format!("file:///{}", repo.to_string_lossy().replace('\\', "/"));
        let trunk = format!("{url}/trunk");
        if !run_tool(&base, "svn", &["--non-interactive", "mkdir", "-m", "mk trunk", &trunk])
            || !run_tool(&base, "svn", &["--non-interactive", "co", &trunk, "wc"])
        {
            eprintln!("跳过：svn 无法创建 / 检出本地仓库");
            let _ = fs::remove_dir_all(&base);
            return;
        }
        fs::write(wc.join("a.txt"), "a1\n").unwrap();
        fs::write(wc.join("b.txt"), "b1\n").unwrap();
        assert!(run_tool(&wc, "svn", &["--non-interactive", "add", "a.txt", "b.txt"]));
        assert!(run_tool(&wc, "svn", &["--non-interactive", "commit", "-m", "first commit"]));

        // 工作区：修改 a.txt / b.txt，新增已 add 的 c.txt，未纳入版本控制的 u.txt
        fs::write(wc.join("a.txt"), "a1\na2\n").unwrap();
        fs::write(wc.join("b.txt"), "b1\nb2\n").unwrap();
        fs::write(wc.join("c.txt"), "c1\n").unwrap();
        assert!(run_tool(&wc, "svn", &["--non-interactive", "add", "c.txt"]));
        fs::write(wc.join("u.txt"), "u1\n").unwrap();

        let root = wc.to_string_lossy().to_string();
        let roots = vec![root_of(&root)];
        let a = wc.join("a.txt").to_string_lossy().to_string();
        let b = wc.join("b.txt").to_string_lossy().to_string();
        let u = wc.join("u.txt").to_string_lossy().to_string();

        // svn 提交必须指定文件；没有暂存区概念
        assert!(commit("svn", &root, "x", &[]).is_err());
        // 未纳入版本控制的文件不能直接提交
        assert!(commit("svn", &root, "u", &[u.clone()]).is_err());

        // 只提交 a.txt：返回 r<修订号>，b.txt / c.txt 仍留在工作区未提交；
        // 提交说明含中文与多行正文，验证不会因 Windows 命令行编码触发 E125005。
        let id = commit("svn", &root, "只提交 a.txt\n\n中文说明 detail", &[a.clone()]).unwrap();
        assert!(id.starts_with('r') && id[1..].chars().all(|c| c.is_ascii_digit()), "{id}");
        let st = worktree_status(&roots);
        let rem: Vec<(&str, &str)> = st
            .changes
            .iter()
            .map(|x| (x.relative_path.as_str(), x.status.as_str()))
            .collect();
        assert!(!rem.iter().any(|(p, _)| *p == "a.txt"), "{rem:?}");
        assert!(rem.contains(&("b.txt", "M")), "{rem:?}");
        assert!(rem.contains(&("c.txt", "A")), "{rem:?}");

        let hist = history(&roots, 10);
        assert!(hist.commits[0].message.starts_with("只提交 a.txt"), "{:?}", hist.commits[0].message);
        assert!(hist.commits[0].message.contains("中文说明"), "{:?}", hist.commits[0].message);
        assert!(hist.commits[0].message.contains("detail"), "{:?}", hist.commits[0].message);
        let names: Vec<&str> = hist.commits[0]
            .files
            .iter()
            .map(|f| f.relative_path.as_str())
            .collect();
        assert_eq!(names, vec!["a.txt"]);

        // 再把剩余两个文件一起提交
        let c = wc.join("c.txt").to_string_lossy().to_string();
        let id2 = commit("svn", &root, "rest", &[b.clone(), c.clone()]).unwrap();
        assert!(id2.starts_with('r'), "{id2}");
        let st2 = worktree_status(&roots);
        assert!(!st2.changes.iter().any(|x| x.relative_path == "b.txt" || x.relative_path == "c.txt"));

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn git_push_pushes_to_remote_and_svn_has_no_push() {
        let base = std::env::temp_dir().join(format!(
            "valise-vcs-push-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        let remote = base.join("remote.git");
        let work = base.join("work");
        let git = |cwd: &Path, args: &[&str]| -> bool {
            std::process::Command::new("git")
                .arg("-C")
                .arg(cwd)
                .args(["-c", "user.name=tester", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
                .args(args)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        };
        if fs::create_dir_all(&work).is_err()
            || !std::process::Command::new("git")
                .args(["init", "--bare", "-q"])
                .arg(&remote)
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
            || !std::process::Command::new("git")
                .args(["init", "-q"])
                .arg(&work)
                .status()
                .map(|s| s.success())
                .unwrap_or(false)
        {
            eprintln!("跳过：本机没有可用的 git");
            let _ = fs::remove_dir_all(&base);
            return;
        }
        fs::write(work.join("a.txt"), "hello\n").unwrap();
        assert!(git(&work, &["add", "."]));
        assert!(git(&work, &["commit", "-qm", "first"]));
        assert!(git(&work, &["remote", "add", "origin", &remote.to_string_lossy()]));

        let root = work.to_string_lossy().to_string();
        // svn 没有单独 push：明确提示
        let err = push("svn", &root).unwrap_err();
        assert!(err.contains("无需单独推送"), "{err}");

        // 无上游分支时自动 push -u origin <branch>
        let out = push("git", &root).unwrap();
        assert!(out.ok && out.message.contains("已推送"), "{}", out.message);
        let branch = std::process::Command::new("git")
            .args(["-C", &root, "rev-parse", "--abbrev-ref", "HEAD"])
            .output()
            .unwrap();
        let branch = String::from_utf8_lossy(&branch.stdout).trim().to_string();
        let local = std::process::Command::new("git")
            .args(["-C", &root, "rev-parse", "HEAD"])
            .output()
            .unwrap();
        let remote_head = std::process::Command::new("git")
            .args(["--git-dir", &remote.to_string_lossy(), "rev-parse", &format!("refs/heads/{branch}")])
            .output()
            .unwrap();
        assert!(remote_head.status.success());
        assert_eq!(
            String::from_utf8_lossy(&local.stdout).trim(),
            String::from_utf8_lossy(&remote_head.stdout).trim()
        );
        // 再次推送（已有上游且无新提交）也应成功
        let again = push("git", &root).unwrap();
        assert!(again.ok, "{}", again.message);

        // 没有上游且没有 origin 远端时报错
        let orphan = base.join("orphan");
        fs::create_dir_all(&orphan).unwrap();
        assert!(std::process::Command::new("git").args(["init", "-q"]).arg(&orphan).status().unwrap().success());
        fs::write(orphan.join("x.txt"), "x\n").unwrap();
        assert!(git(&orphan, &["add", "."]));
        assert!(git(&orphan, &["commit", "-qm", "x"]));
        let err = push("git", &orphan.to_string_lossy()).unwrap_err();
        assert!(err.contains("origin"), "{err}");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn console_decode_keeps_utf8_and_falls_back_per_line() {
        // 合法 UTF-8 原样返回（含多字节中文）。
        let utf8 = "+++ b/src/中文.txt\n+中文内容\n".as_bytes();
        assert_eq!(decode_console_bytes(utf8), "+++ b/src/中文.txt\n+中文内容\n");
        // 混合输出：UTF-8 行保持不动，非法 UTF-8 行（GBK 等系统代码页）走本地代码页解码，
        // 至少不会 panic、也不会把整段内容一起弄坏。
        let mixed = b"Index: C:/x/\xD6\xD0\xCE\xC4/a.txt\n+ok\n";
        let decoded = decode_console_bytes(mixed);
        assert!(decoded.contains("Index: C:/x/"), "{decoded}");
        assert!(decoded.ends_with("+ok\n"), "{decoded}");
        assert!(!decoded.contains('\u{FFFD}') || cfg!(not(windows)));
    }

    #[test]
    fn non_repo_root_reports_warning() {
        let dir = std::env::temp_dir().join(format!("valise-vcs-plain-{}", std::process::id()));
        let _ = fs::create_dir_all(&dir);
        // 临时目录的祖先里一般不会有 .git；若恰好有则跳过断言。
        if detect_repo(&dir.to_string_lossy()).is_none() {
            let res = worktree_status(&[root_of(&dir.to_string_lossy())]);
            assert!(res.changes.is_empty());
            assert!(res.repos.is_empty());
            assert_eq!(res.warnings.len(), 1);
            assert!(res.warnings[0].contains("不是 git / svn 仓库"));
        }
        let _ = fs::remove_dir_all(&dir);
    }
}

//! 搜索实现：文件名走 `fd`，文本内容走 `rg`。
//!
//! 每个固定文件夹起一个子进程并行跑，命中后回填所属分组，
//! 最后统一排序并截断到上限。`fd.exe` 缺失时退回内置遍历（见 `fallback_all`）。

use std::collections::HashMap;
use std::path::Path;
use std::time::Instant;

use crate::model::*;
use crate::paths;
use crate::sysproc;
use crate::tools;

/// 文件名搜索：优先 `fd`，找不到 `fd.exe` 时退回内置遍历。
pub fn search_files(
    settings: &Settings,
    roots: &[RootInfo],
    query: &str,
) -> Result<FileSearchResult, String> {
    let started = Instant::now();
    let pattern = paths::glob_pattern(query);
    let mut warnings = Vec::new();

    let valid: Vec<RootInfo> = roots
        .iter()
        .filter(|r| {
            if paths::is_dir(&r.path) {
                true
            } else {
                warnings.push(format!("跳过不存在的文件夹：{}", r.path));
                false
            }
        })
        .cloned()
        .collect();
    if valid.is_empty() {
        return Err("当前生效分组下没有可搜索的文件夹，请先绑定文件夹。".into());
    }

    let (mut hits, mut truncated, command) = match tools::locate("fd.exe", &settings.fd_path) {
        Some(fd) => {
            let (hits, truncated) = fd_all(settings, &valid, &pattern, &mut warnings);
            let sample = base_fd_args(settings, &pattern, &valid[0].path);
            (hits, truncated, sysproc::preview(&fd.path, &sample))
        }
        None => {
            warnings.push(
                "未找到 fd.exe，已使用内置遍历回退（较慢，也不解析 .gitignore）。安装 fd 可显著提速。"
                    .into(),
            );
            let (hits, truncated) = fallback_all(settings, &valid, &pattern, &mut warnings);
            (hits, truncated, "内置遍历回退（fd.exe 未找到）".to_string())
        }
    };

    hits.sort_by(|a, b| {
        (a.group_name.as_str(), a.root_name.as_str(), a.path.as_str()).cmp(&(
            b.group_name.as_str(),
            b.root_name.as_str(),
            b.path.as_str(),
        ))
    });
    let cap = settings.max_results as usize;
    if hits.len() > cap {
        hits.truncate(cap);
        truncated = true;
    }

    Ok(FileSearchResult {
        hits,
        roots: valid,
        elapsed_ms: started.elapsed().as_millis() as u64,
        truncated,
        warnings,
        command,
        query: query.to_string(),
    })
}

/// 每个根目录一个 `fd` 子进程，并行跑完再合并。
fn fd_all(
    settings: &Settings,
    roots: &[RootInfo],
    pattern: &str,
    warnings: &mut Vec<String>,
) -> (Vec<FileHit>, bool) {
    let Some(fd) = tools::locate("fd.exe", &settings.fd_path) else {
        return (Vec::new(), false);
    };
    let mut jobs = Vec::new();
    for root in roots {
        let args = base_fd_args(settings, pattern, &root.path);
        let exe = fd.path.clone();
        let root = root.clone();
        let handle = std::thread::spawn(move || {
            sysproc::run(&exe, &args)
                .map(|o| o.stdout)
                .map_err(|e| e.to_string())
        });
        jobs.push((root, handle));
    }

    let per_root = settings.max_results.max(1) as usize;
    let mut hits = Vec::new();
    let mut truncated = false;
    for (root, handle) in jobs {
        let stdout = match handle.join() {
            Ok(Ok(bytes)) => String::from_utf8_lossy(&bytes).to_string(),
            Ok(Err(e)) => {
                warnings.push(format!("{}：fd 调用失败（{e}）", root.folder_name));
                continue;
            }
            Err(_) => {
                warnings.push(format!("{}：fd 线程异常结束", root.folder_name));
                continue;
            }
        };
        let mut count = 0usize;
        for line in stdout.lines() {
            let line = line.trim();
            if line.is_empty() {
                continue;
            }
            if count >= per_root {
                truncated = true;
                break;
            }
            count += 1;
            hits.push(make_file_hit(line, &root));
        }
    }
    (hits, truncated)
}

/// 没有 `fd` 时的回退：自己递归遍历，按文件名做 glob 匹配。
fn fallback_all(
    settings: &Settings,
    roots: &[RootInfo],
    pattern: &str,
    warnings: &mut Vec<String>,
) -> (Vec<FileHit>, bool) {
    let per_root = settings.max_results.max(1) as usize;
    let mut hits = Vec::new();
    let mut truncated = false;
    for root in roots {
        let (paths, more) = walk_files(settings, &root.path, pattern, per_root);
        if more {
            truncated = true;
        }
        for p in paths {
            hits.push(make_file_hit(&p, root));
        }
        if hits.len() >= settings.max_results as usize {
            truncated = true;
            break;
        }
    }
    if hits.is_empty() && !truncated {
        warnings.push("内置遍历没有命中（检查排除目录设置或关键词）。".into());
    }
    (hits, truncated)
}

/// 递归遍历 `root`，返回匹配 `pattern` 的文件绝对路径；第二个值表示是否因上限提前停止。
pub fn walk_files(
    settings: &Settings,
    root: &str,
    pattern: &str,
    limit: usize,
) -> (Vec<String>, bool) {
    let mut out = Vec::new();
    let mut stack = vec![std::path::PathBuf::from(root)];
    let excludes: Vec<String> = settings
        .exclude_dirs
        .iter()
        .map(|d| d.trim().to_ascii_lowercase())
        .filter(|d| !d.is_empty())
        .collect();

    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if ft.is_dir() {
                if excludes.iter().any(|e| *e == name.to_ascii_lowercase()) {
                    continue;
                }
                if !settings.follow_symlinks && is_link(&path) {
                    continue;
                }
                stack.push(path);
            } else if ft.is_file() {
                if glob_match(pattern, &name) {
                    out.push(path.to_string_lossy().to_string());
                    if out.len() >= limit {
                        return (out, true);
                    }
                }
            }
        }
    }
    (out, false)
}

fn is_link(path: &Path) -> bool {
    std::fs::symlink_metadata(path)
        .map(|m| m.file_type().is_symlink())
        .unwrap_or(false)
}

/// 文件名 glob 匹配：支持 `*`、`?`、`[abc]`、`[a-z]`、`[!a]`，`\` 转义；Windows 下不区分大小写。
pub fn glob_match(pattern: &str, name: &str) -> bool {
    let p: Vec<char> = pattern.to_lowercase().chars().collect();
    let s: Vec<char> = name.to_lowercase().chars().collect();
    match_at(&p, 0, &s, 0)
}

fn match_at(p: &[char], mut pi: usize, s: &[char], mut si: usize) -> bool {
    while pi < p.len() {
        match p[pi] {
            '*' => {
                while pi + 1 < p.len() && p[pi + 1] == '*' {
                    pi += 1;
                }
                if pi + 1 == p.len() {
                    return true;
                }
                for k in si..=s.len() {
                    if match_at(p, pi + 1, s, k) {
                        return true;
                    }
                }
                return false;
            }
            '?' => {
                if si >= s.len() {
                    return false;
                }
                pi += 1;
                si += 1;
            }
            '\\' if pi + 1 < p.len() => {
                if si >= s.len() || s[si] != p[pi + 1] {
                    return false;
                }
                pi += 2;
                si += 1;
            }
            '[' => {
                let mut j = pi + 1;
                let mut negate = false;
                if j < p.len() && (p[j] == '!' || p[j] == '^') {
                    negate = true;
                    j += 1;
                }
                let start = j;
                while j < p.len() && p[j] != ']' {
                    j += 1;
                }
                if j >= p.len() {
                    // 未闭合：按字面量处理。
                    if si >= s.len() || s[si] != '[' {
                        return false;
                    }
                    pi += 1;
                    si += 1;
                    continue;
                }
                if si >= s.len() {
                    return false;
                }
                let c = s[si];
                let mut hit = false;
                let mut k = start;
                while k < j {
                    if k + 2 < j && p[k + 1] == '-' {
                        if c >= p[k] && c <= p[k + 2] {
                            hit = true;
                        }
                        k += 3;
                    } else {
                        if p[k] == c {
                            hit = true;
                        }
                        k += 1;
                    }
                }
                if hit == negate {
                    return false;
                }
                pi = j + 1;
                si += 1;
            }
            c => {
                if si >= s.len() || s[si] != c {
                    return false;
                }
                pi += 1;
                si += 1;
            }
        }
    }
    si == s.len()
}

fn base_fd_args(settings: &Settings, pattern: &str, root: &str) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "--glob".into(),
        "--absolute-path".into(),
        "--type".into(),
        "f".into(),
        "--color".into(),
        "never".into(),
        "--max-results".into(),
        settings.max_results.max(1).to_string(),
    ];
    if !settings.respect_ignore {
        args.push("--no-ignore".into());
        args.push("--no-ignore-vcs".into());
    }
    if settings.follow_symlinks {
        args.push("--follow".into());
    }
    for dir in &settings.exclude_dirs {
        let dir = dir.trim();
        if !dir.is_empty() {
            args.push("-E".into());
            args.push(dir.to_string());
        }
    }
    args.push("--".into());
    args.push(pattern.to_string());
    args.push(root.to_string());
    args
}

fn make_file_hit(path: &str, root: &RootInfo) -> FileHit {
    let meta = std::fs::metadata(path).ok();
    let size = meta.as_ref().map(|m| m.len()).unwrap_or(0);
    let modified = meta
        .as_ref()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    FileHit {
        path: path.to_string(),
        name: paths::name_of(path),
        relative_dir: paths::relative_dir(path, &root.path),
        group_id: root.group_id.clone(),
        group_name: root.group_name.clone(),
        root_path: root.path.clone(),
        root_name: root.folder_name.clone(),
        ext: paths::ext_of(path),
        size,
        modified,
    }
}

/// 文本内容搜索（rg）。
pub fn search_text(
    settings: &Settings,
    roots: &[RootInfo],
    query: &str,
) -> Result<TextSearchResult, String> {
    let rg = tools::require_rg(settings)?;
    let started = Instant::now();
    let mut warnings = Vec::new();

    let mut jobs = Vec::new();
    for root in roots {
        if !paths::is_dir(&root.path) {
            warnings.push(format!("跳过不存在的文件夹：{}", root.path));
            continue;
        }
        let args = base_rg_args(settings, query, &root.path);
        let exe = rg.path.clone();
        let root = root.clone();
        let handle = std::thread::spawn(move || sysproc::run(&exe, &args).map(|o| o.stdout));
        jobs.push((root, handle));
    }

    if jobs.is_empty() {
        return Err("当前生效分组下没有可搜索的文件夹，请先绑定文件夹。".into());
    }

    let mut hits: Vec<TextHit> = Vec::new();
    let mut truncated = false;
    let cap = settings.max_results as usize;

    for (root, handle) in jobs {
        let stdout = match handle.join() {
            Ok(Ok(bytes)) => String::from_utf8_lossy(&bytes).to_string(),
            Ok(Err(e)) => {
                warnings.push(format!("{}：rg 调用失败（{e}）", root.folder_name));
                continue;
            }
            Err(_) => {
                warnings.push(format!("{}：rg 线程异常结束", root.folder_name));
                continue;
            }
        };
        let mut per_file: HashMap<String, u32> = HashMap::new();
        for line in stdout.lines() {
            if hits.len() >= cap {
                truncated = true;
                break;
            }
            let Some(hit) = parse_rg_match(line, &root, settings, &mut per_file) else {
                continue;
            };
            hits.push(hit);
        }
        if hits.len() >= cap {
            truncated = true;
        }
    }

    hits.sort_by(|a, b| {
        (a.group_name.as_str(), a.root_name.as_str(), a.path.as_str(), a.line)
            .cmp(&(b.group_name.as_str(), b.root_name.as_str(), b.path.as_str(), b.line))
    });

    let sample = base_rg_args(settings, query, &roots[0].path);
    Ok(TextSearchResult {
        hits,
        roots: roots.to_vec(),
        elapsed_ms: started.elapsed().as_millis() as u64,
        truncated,
        warnings,
        command: sysproc::preview(&rg.path, &sample),
        query: query.to_string(),
        skipped_large: 0,
    })
}

/// 列出在范围内包含字面量 `query` 的文件路径（同一套忽略 / 排除 / 大小规则），
/// 供文本替换复用。返回 `(文件列表, 告警)`，路径已去重排序。
pub fn list_match_files(
    settings: &Settings,
    roots: &[RootInfo],
    query: &str,
) -> Result<(Vec<String>, Vec<String>), String> {
    let rg = tools::require_rg(settings)?;
    let mut warnings = Vec::new();
    let mut jobs = Vec::new();
    for root in roots {
        if !paths::is_dir(&root.path) {
            warnings.push(format!("跳过不存在的文件夹：{}", root.path));
            continue;
        }
        let args = base_rg_list_args(settings, query, &root.path);
        let exe = rg.path.clone();
        let root = root.clone();
        let handle = std::thread::spawn(move || sysproc::run(&exe, &args).map(|o| o.stdout));
        jobs.push((root, handle));
    }
    if jobs.is_empty() {
        return Err("当前搜索范围内没有可搜索的文件夹，请先绑定文件夹。".into());
    }

    let mut seen = std::collections::HashSet::new();
    let mut files = Vec::new();
    for (root, handle) in jobs {
        match handle.join() {
            Ok(Ok(bytes)) => {
                for line in String::from_utf8_lossy(&bytes).lines() {
                    let path = line.trim_end_matches(['\r', '\n']);
                    if path.is_empty() {
                        continue;
                    }
                    if seen.insert(path.to_ascii_lowercase()) {
                        files.push(path.to_string());
                    }
                }
            }
            Ok(Err(e)) => warnings.push(format!("{}：rg 调用失败（{e}）", root.folder_name)),
            Err(_) => warnings.push(format!("{}：rg 线程异常结束", root.folder_name)),
        }
    }
    files.sort();
    Ok((files, warnings))
}

fn base_rg_list_args(settings: &Settings, query: &str, root: &str) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "--files-with-matches".into(),
        "--no-messages".into(),
        "--color".into(),
        "never".into(),
        "--fixed-strings".into(),
        "--max-filesize".into(),
        format!("{}M", settings.max_file_size_mb.max(1)),
    ];
    if !settings.respect_ignore {
        args.push("--no-ignore".into());
        args.push("--no-ignore-vcs".into());
    }
    if settings.follow_symlinks {
        args.push("--follow".into());
    }
    for dir in &settings.exclude_dirs {
        let dir = dir.trim();
        if !dir.is_empty() {
            args.push("-g".into());
            args.push(format!("!**/{dir}/**"));
        }
    }
    args.push("--".into());
    args.push(query.to_string());
    args.push(root.to_string());
    args
}

fn base_rg_args(settings: &Settings, query: &str, root: &str) -> Vec<String> {
    let mut args: Vec<String> = vec![
        "--json".into(),
        "--no-messages".into(),
        "--color".into(),
        "never".into(),
        // 按字面量匹配：用户搜的是内容片段，不是正则。
        "--fixed-strings".into(),
        "--max-filesize".into(),
        format!("{}M", settings.max_file_size_mb.max(1)),
        "--max-count".into(),
        settings.max_matches_per_file.max(1).to_string(),
    ];
    if !settings.respect_ignore {
        args.push("--no-ignore".into());
        args.push("--no-ignore-vcs".into());
    }
    if settings.follow_symlinks {
        args.push("--follow".into());
    }
    for dir in &settings.exclude_dirs {
        let dir = dir.trim();
        if !dir.is_empty() {
            args.push("-g".into());
            args.push(format!("!**/{dir}/**"));
        }
    }
    args.push("--".into());
    args.push(query.to_string());
    args.push(root.to_string());
    args
}

/// 解析 `rg --json` 的一条 `match` 事件。
fn parse_rg_match(
    line: &str,
    root: &RootInfo,
    settings: &Settings,
    per_file: &mut HashMap<String, u32>,
) -> Option<TextHit> {
    let v: serde_json::Value = serde_json::from_str(line).ok()?;
    if v.get("type")?.as_str()? != "match" {
        return None;
    }
    let data = v.get("data")?;
    let path = data.get("path")?.get("text")?.as_str()?.to_string();
    let line_no = data.get("line_number")?.as_u64()? as u32;
    let text = data
        .get("lines")
        .and_then(|l| l.get("text"))
        .and_then(|t| t.as_str())
        .unwrap_or("")
        .trim_end_matches(['\r', '\n'])
        .to_string();
    let column = data
        .get("submatches")
        .and_then(|s| s.get(0))
        .and_then(|m| m.get("start"))
        .and_then(|s| s.as_u64())
        .map(|s| s as u32 + 1)
        .unwrap_or(1);

    // 每个文件最多保留 N 条（rg 的 --max-count 已限一次，这里再兜一层）。
    let entry = per_file.entry(path.clone()).or_insert(0);
    if *entry >= settings.max_matches_per_file.max(1) {
        return None;
    }
    *entry += 1;

    Some(TextHit {
        name: paths::name_of(&path),
        relative_dir: paths::relative_dir(&path, &root.path),
        group_id: root.group_id.clone(),
        group_name: root.group_name.clone(),
        root_path: root.path.clone(),
        root_name: root.folder_name.clone(),
        ext: paths::ext_of(&path),
        path,
        line: line_no,
        column,
        text: clip_line(&text, column as usize),
    })
}

/// 超长行只留命中附近的一段，避免一行动辄几万字符撑爆列表。
fn clip_line(text: &str, column: usize) -> String {
    const MAX: usize = 400;
    if text.chars().count() <= MAX {
        return text.to_string();
    }
    let chars: Vec<char> = text.chars().collect();
    let center = column.saturating_sub(1).min(chars.len().saturating_sub(1));
    let start = center.saturating_sub(MAX / 3);
    let end = (start + MAX).min(chars.len());
    let mut out = String::new();
    if start > 0 {
        out.push('…');
    }
    out.extend(&chars[start..end]);
    if end < chars.len() {
        out.push('…');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{RootInfo, Settings};
    use std::fs;
    use std::path::PathBuf;

    /// 建一个临时目录，返回 (根目录, 清理器)。
    fn sandbox(tag: &str) -> (PathBuf, impl FnOnce()) {
        let base = std::env::temp_dir().join(format!(
            "valise-test-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        fs::create_dir_all(base.join("sub")).unwrap();
        fs::create_dir_all(base.join("node_modules").join("pkg")).unwrap();
        fs::write(base.join("app_config.txt"), "alpha\nneedle in a haystack\n").unwrap();
        fs::write(base.join("readme.md"), "nothing here\n").unwrap();
        fs::write(base.join("sub").join("app.log"), "needle again\n").unwrap();
        fs::write(
            base.join("node_modules").join("pkg").join("app_heavy.js"),
            "needle hidden\n",
        )
        .unwrap();
        let root = base.clone();
        (base, move || {
            let _ = fs::remove_dir_all(root);
        })
    }

    fn roots(path: &PathBuf) -> Vec<RootInfo> {
        vec![RootInfo {
            group_id: "g".into(),
            group_name: "测试组".into(),
            folder_name: "沙箱".into(),
            path: path.to_string_lossy().to_string(),
        }]
    }

    #[test]
    fn fd_finds_substring_and_skips_excluded_dirs() {
        let (dir, done) = sandbox("fd");
        let settings = Settings::default();
        let out = search_files(&settings, &roots(&dir), "app").expect("fd 可用");
        let names: Vec<String> = out.hits.iter().map(|h| h.name.clone()).collect();
        assert!(names.contains(&"app_config.txt".to_string()), "{names:?}");
        assert!(names.contains(&"app.log".to_string()), "{names:?}");
        assert!(
            !names.contains(&"app_heavy.js".to_string()),
            "node_modules 应被跳过：{names:?}"
        );
        assert!(!names.contains(&"readme.md".to_string()));
        assert_eq!(out.hits[0].group_name, "测试组");
        done();
    }

    #[test]
    fn fd_supports_wildcards() {
        let (dir, done) = sandbox("glob");
        let settings = Settings::default();
        let out = search_files(&settings, &roots(&dir), "*.md").expect("fd 可用");
        let names: Vec<String> = out.hits.iter().map(|h| h.name.clone()).collect();
        assert_eq!(names, vec!["readme.md".to_string()]);
        done();
    }

    #[test]
    fn rg_returns_line_numbers_and_skips_excluded_dirs() {
        let (dir, done) = sandbox("rg");
        let settings = Settings::default();
        let out = search_text(&settings, &roots(&dir), "needle").expect("rg 可用");
        let files: Vec<String> = out.hits.iter().map(|h| h.name.clone()).collect();
        assert!(files.contains(&"app_config.txt".to_string()), "{files:?}");
        assert!(files.contains(&"app.log".to_string()), "{files:?}");
        assert!(
            !files.contains(&"app_heavy.js".to_string()),
            "node_modules 应被跳过：{files:?}"
        );
        let hit = out
            .hits
            .iter()
            .find(|h| h.name == "app_config.txt")
            .expect("命中 app_config.txt");
        assert_eq!(hit.line, 2);
        assert!(hit.text.contains("needle in a haystack"));
        done();
    }

    #[test]
    fn missing_root_is_a_warning_not_an_error() {
        let settings = Settings::default();
        let fake = vec![RootInfo {
            group_id: "g".into(),
            group_name: "测试组".into(),
            folder_name: "不存在".into(),
            path: std::env::temp_dir()
                .join("valise-no-such-dir-12345")
                .to_string_lossy()
                .to_string(),
        }];
        assert!(search_files(&settings, &fake, "x").is_err());
    }
}

#[cfg(test)]
mod glob_tests {
    use super::*;

    #[test]
    fn matches_wildcards() {
        assert!(glob_match("*app*", "app_config.txt"));
        assert!(glob_match("*.ps1", "deploy.PS1"));
        assert!(!glob_match("*.ps1", "deploy.psm1"));
        assert!(glob_match("log?txt", "log.txt"));
        assert!(glob_match("[abc]*", "beta.md"));
        assert!(!glob_match("[!abc]*", "beta.md"));
        assert!(glob_match("a\\*b", "a*b"));
        assert!(glob_match("*", "anything"));
    }

    #[test]
    fn walk_skips_excluded_dirs() {
        let base = std::env::temp_dir().join(format!(
            "valise-walk-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(base.join("keep")).unwrap();
        std::fs::create_dir_all(base.join("node_modules")).unwrap();
        std::fs::write(base.join("keep").join("hit.txt"), "x").unwrap();
        std::fs::write(base.join("node_modules").join("hit.txt"), "x").unwrap();
        let settings = Settings::default();
        let (found, _) = walk_files(&settings, &base.to_string_lossy(), "*hit*", 100);
        assert_eq!(found.len(), 1, "{found:?}");
        assert!(found[0].contains("keep"));
        let _ = std::fs::remove_dir_all(&base);
    }
}

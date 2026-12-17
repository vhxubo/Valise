//! 命令行 Agent 的 Node 运行时解析。
//!
//! 很多通用 Agent（Claude Code / Codex / Gemini CLI …）是通过 npm 安装的 Node 程序，
//! 调用时依赖一个满足其 `engines.node` 的 Node。本机默认的 `node` 可能是旧版本
//! （例如版本管理器把全局默认固定在旧版本），直接启动就会报 Node 版本不兼容。
//!
//! 这里提供通用的按次解析（不改用户的全局版本配置）：
//! * 收集本机所有 Node 安装：mise / fnm / nvm-windows / Volta / asdf / 系统安装 / PATH；
//! * 从 Agent 的 `.cmd` / `.ps1` 启动脚本或 `node_modules` 的 `package.json` 读取 `engines.node`；
//! * 版本管理器 shim（如 `mise\shims\claude.exe`）直接定位到「提供该命令」的 Node 版本目录里的具体可执行文件；
//! * 普通 npm 全局 shim 则选一个满足 `engines.node` 的 Node，并把它的目录前置到子进程 `PATH`；
//! * 本机所有 Node 都不满足要求时给出明确错误，而不是让 Agent 自己报晦涩的版本错误。

use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use crate::sysproc;

/// 一个本机可用的 Node 安装。
#[derive(Debug, Clone)]
pub struct NodeInstall {
    pub version: (u32, u32, u32),
    pub version_text: String,
    pub dir: PathBuf,
}

/// 一次 Agent 启动的运行时解析结果。
#[derive(Debug, Clone)]
pub struct LaunchTarget {
    /// 最终启动的可执行文件（可能从版本管理器 shim 解析为具体 `.cmd` / `.exe`）。
    pub program: String,
    /// 需要前置到子进程 `PATH` 的 Node 安装目录。
    pub path_prefix: Option<String>,
    /// 选中的 Node 版本（未知为空）。
    pub node_version: String,
    /// Agent 声明的 `engines.node`（未知为空）。
    pub requirement: String,
    /// 是否有满足要求的 Node 版本；没有时调用方应给出明确提示。
    pub satisfied: bool,
    /// 解析说明（调试 / 错误提示用）。
    pub note: String,
}

/// 收集本机所有 Node 安装（按版本从高到低排序）。
pub fn find_node_installs() -> Vec<NodeInstall> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        let base = PathBuf::from(local);
        scan_children(&mut dirs, &base.join("mise").join("installs").join("node"));
        scan_fnm(&mut dirs, &base.join("fnm").join("node-versions"));
        scan_children(
            &mut dirs,
            &base.join("Volta").join("tools").join("image").join("node"),
        );
    }
    if let Some(appdata) = env::var_os("APPDATA") {
        let base = PathBuf::from(appdata);
        scan_children(&mut dirs, &base.join("nvm"));
        scan_fnm(&mut dirs, &base.join("fnm").join("node-versions"));
    }
    if let Some(home) = env::var_os("USERPROFILE") {
        let base = PathBuf::from(home);
        scan_children(
            &mut dirs,
            &base
                .join(".local")
                .join("share")
                .join("mise")
                .join("installs")
                .join("node"),
        );
        scan_children(
            &mut dirs,
            &base.join(".volta").join("tools").join("image").join("node"),
        );
        scan_children_bin(&mut dirs, &base.join(".asdf").join("installs").join("nodejs"));
    }
    if let Ok(nvm_home) = env::var("NVM_HOME") {
        scan_children(&mut dirs, Path::new(&nvm_home));
    }
    if let Ok(volta_home) = env::var("VOLTA_HOME") {
        scan_children(
            &mut dirs,
            &Path::new(&volta_home)
                .join("tools")
                .join("image")
                .join("node"),
        );
    }
    for key in ["ProgramFiles", "ProgramFiles(x86)"] {
        if let Some(root) = env::var_os(key) {
            let dir = PathBuf::from(root).join("nodejs");
            if dir.join("node.exe").is_file() {
                dirs.push(dir);
            }
        }
    }
    if let Some(path) = env::var_os("PATH") {
        for dir in env::split_paths(&path) {
            if dir.join("node.exe").is_file() {
                dirs.push(dir);
            }
        }
    }

    let mut installs: Vec<NodeInstall> = Vec::new();
    let mut seen: Vec<String> = Vec::new();
    for raw_dir in dirs {
        // 版本管理器的 shim 目录里也可能有 node.exe（mise / volta 的转发器），不是真正的运行时。
        if is_shim_dir(&raw_dir) {
            continue;
        }
        // 解析符号链接 / 目录别名（例如 mise 的 `26 -> 26.13.1`、nvm 的 nodejs 链接）。
        let dir = strip_extended(&fs::canonicalize(&raw_dir).unwrap_or(raw_dir));
        let node_exe = dir.join("node.exe");
        if !node_exe.is_file() {
            continue;
        }
        let key = node_exe.to_string_lossy().to_ascii_lowercase();
        if seen.iter().any(|s| s == &key) {
            continue;
        }
        let Some((version, version_text)) =
            version_from_path(&dir).or_else(|| probe_node_version(&node_exe))
        else {
            continue;
        };
        seen.push(key);
        installs.push(NodeInstall {
            version,
            version_text,
            dir,
        });
    }
    installs.sort_by(|a, b| {
        b.version
            .cmp(&a.version)
            .then_with(|| b.version_text.cmp(&a.version_text))
    });
    installs
}

/// 所有 Node 安装目录（供全局命令探测复用）。
pub fn node_install_dirs() -> Vec<PathBuf> {
    find_node_installs().into_iter().map(|i| i.dir).collect()
}

fn strip_extended(path: &Path) -> PathBuf {
    let s = path.to_string_lossy();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return PathBuf::from(format!(r"\\{rest}"));
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return PathBuf::from(rest);
    }
    path.to_path_buf()
}

/// 版本管理器的 shim / 转发器目录（其中的 `node.exe` 不是真正的 Node 运行时）。
fn is_shim_dir(dir: &Path) -> bool {
    let lower = dir
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    lower.ends_with("\\mise\\shims")
        || lower.ends_with("\\volta\\bin")
        || lower.ends_with("\\.volta\\bin")
        || lower.contains("\\mise\\shims\\")
        || lower.contains("\\volta\\bin\\")
        || lower.contains("\\.volta\\bin\\")
}

fn scan_children(dirs: &mut Vec<PathBuf>, root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if dir.is_dir() && dir.join("node.exe").is_file() {
            dirs.push(dir);
        }
    }
}

fn scan_children_bin(dirs: &mut Vec<PathBuf>, root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let dir = entry.path();
        if dir.is_dir() && dir.join("bin").join("node.exe").is_file() {
            dirs.push(dir.join("bin"));
        }
    }
}

/// fnm：`node-versions\<version>\installation\node.exe`。
fn scan_fnm(dirs: &mut Vec<PathBuf>, root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let dir = entry.path().join("installation");
        if dir.join("node.exe").is_file() {
            dirs.push(dir);
        }
    }
}

fn version_from_path(dir: &Path) -> Option<((u32, u32, u32), String)> {
    for comp in dir.components().rev() {
        let text = comp.as_os_str().to_string_lossy();
        if let Some(v) = parse_version_component(&text) {
            return Some(v);
        }
    }
    None
}

fn parse_version_component(raw: &str) -> Option<((u32, u32, u32), String)> {
    let t = raw.trim().trim_start_matches(['v', 'V']);
    if !t.chars().next().map(|c| c.is_ascii_digit()).unwrap_or(false) {
        return None;
    }
    let mut nums = [0u32; 3];
    let mut precision = 0usize;
    for (i, part) in t.split('.').take(3).enumerate() {
        let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            break;
        }
        nums[i] = digits.parse().ok()?;
        precision += 1;
    }
    if precision == 0 {
        return None;
    }
    Some((
        (nums[0], nums[1], nums[2]),
        format!("{}.{}.{}", nums[0], nums[1], nums[2]),
    ))
}

/// 目录名里没有版本号（例如 `C:\Program Files\nodejs`）时，执行 `node --version` 探测。
fn probe_node_version(node_exe: &Path) -> Option<((u32, u32, u32), String)> {
    let mut cmd = Command::new(node_exe);
    cmd.arg("--version");
    sysproc::hide_console(&mut cmd);
    let out = cmd.output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    let v = text.trim_start_matches(['v', 'V']);
    let mut it = v.split('.');
    let major: u32 = it.next()?.trim().parse().ok()?;
    let minor: u32 = it
        .next()
        .map(|s| s.trim().parse().unwrap_or(0))
        .unwrap_or(0);
    let patch: u32 = it
        .next()
        .map(|s| {
            s.trim()
                .chars()
                .take_while(|c| c.is_ascii_digit())
                .collect::<String>()
                .parse()
                .unwrap_or(0)
        })
        .unwrap_or(0);
    Some(((major, minor, patch), format!("{major}.{minor}.{patch}")))
}

/// 解析一次 Agent 启动：必要时切换到兼容的 Node 运行时（仅对本次子进程生效）。
pub fn resolve_launch(program: &str) -> LaunchTarget {
    let installs = find_node_installs();
    resolve_launch_with(program, &installs)
}

fn plain_target(program: &str) -> LaunchTarget {
    LaunchTarget {
        program: program.to_string(),
        path_prefix: None,
        node_version: String::new(),
        requirement: String::new(),
        satisfied: true,
        note: String::new(),
    }
}

/// 用预先收集好的 Node 安装列表解析（批量探测时避免重复扫描磁盘）。
pub fn resolve_launch_with(program: &str, installs: &[NodeInstall]) -> LaunchTarget {
    let path = Path::new(program);
    let stem = path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default()
        .trim()
        .to_string();
    let mut target = plain_target(program);
    if stem.is_empty() {
        return target;
    }
    let stem_lower = stem.to_ascii_lowercase();

    // 1. 程序已经位于某个 Node 安装目录（或它的 bin 子目录）：直接用该版本。
    if let Some(inst) = installs.iter().find(|i| {
        same_dir(path.parent(), &i.dir) || same_dir(path.parent(), &i.dir.join("bin"))
    }) {
        target.path_prefix = Some(inst.dir.to_string_lossy().to_string());
        target.node_version = inst.version_text.clone();
        if let Some(req) = find_node_requirement(path, &stem_lower) {
            target.requirement = req.clone();
            if version_matches(inst.version, &req) {
                return target;
            }
            // 该目录的 Node 不满足要求：尝试另一个同样提供该命令的版本。
            match pick_candidate(installs, &stem_lower, Some(&req)) {
                PickResult::Found(cand) => {
                    target.program = cand.path.to_string_lossy().to_string();
                    target.path_prefix = Some(cand.install.dir.to_string_lossy().to_string());
                    target.node_version = cand.install.version_text.clone();
                    target.requirement = cand.requirement.unwrap_or(req);
                    return target;
                }
                PickResult::Unsatisfied(Some(cand)) => {
                    target.program = cand.path.to_string_lossy().to_string();
                    target.path_prefix = Some(cand.install.dir.to_string_lossy().to_string());
                    target.node_version = cand.install.version_text.clone();
                    target.satisfied = false;
                    target.note = format!(
                        "需要 Node {req}，本机满足该命令的版本为 {}",
                        cand.install.version_text
                    );
                    return target;
                }
                PickResult::Unsatisfied(None) => {
                    target.satisfied = false;
                    target.note = format!("需要 Node {req}，当前为 {}", inst.version_text);
                    return target;
                }
            }
        }
        return target;
    }

    // 2. 版本管理器 shim：直接定位到提供该命令的 Node 版本目录里的具体可执行文件。
    if is_version_manager_shim(path) {
        match pick_candidate(installs, &stem_lower, None) {
            PickResult::Found(cand) => {
                target.program = cand.path.to_string_lossy().to_string();
                target.path_prefix = Some(cand.install.dir.to_string_lossy().to_string());
                target.node_version = cand.install.version_text.clone();
                if let Some(req) = cand.requirement {
                    target.requirement = req;
                }
                target.note = format!(
                    "已从版本管理器 shim 解析到 Node {} 中的 {}",
                    cand.install.version_text,
                    paths_name(&cand.path)
                );
                return target;
            }
            PickResult::Unsatisfied(Some(cand)) => {
                target.program = cand.path.to_string_lossy().to_string();
                target.path_prefix = Some(cand.install.dir.to_string_lossy().to_string());
                target.node_version = cand.install.version_text.clone();
                if let Some(req) = cand.requirement.clone() {
                    target.requirement = req.clone();
                    target.note = format!(
                        "需要 Node {req}，本机提供该命令的版本为 {}",
                        cand.install.version_text
                    );
                }
                target.satisfied = false;
                return target;
            }
            PickResult::Unsatisfied(None) => return target,
        }
    }

    // 3. 普通 npm 全局 shim：按 engines.node 选一个满足要求的 Node 并前置到 PATH。
    if let Some(req) = find_node_requirement(path, &stem_lower) {
        target.requirement = req.clone();
        if let Some(inst) = installs.iter().find(|i| version_matches(i.version, &req)) {
            target.path_prefix = Some(inst.dir.to_string_lossy().to_string());
            target.node_version = inst.version_text.clone();
            target.note = format!("按 engines.node（{req}）选用 Node {}", inst.version_text);
        } else {
            target.satisfied = false;
            let available = installs
                .iter()
                .map(|i| i.version_text.as_str())
                .collect::<Vec<_>>()
                .join(" / ");
            target.note = if available.is_empty() {
                format!("需要 Node {req}，但本机未发现可用的 Node 安装")
            } else {
                format!("需要 Node {req}，本机可用版本：{available}")
            };
        }
    }
    target
}

struct Candidate {
    path: PathBuf,
    install: NodeInstall,
    requirement: Option<String>,
}

enum PickResult {
    /// 找到满足 engines.node（若已知）的候选。
    Found(Candidate),
    /// 有候选但都不满足版本要求（附带第一个候选，便于给出更准确的错误信息）。
    Unsatisfied(Option<Candidate>),
}

/// 在 Node 安装目录里找提供 `<stem>` 命令的具体可执行文件，并按版本要求过滤。
fn pick_candidate(installs: &[NodeInstall], stem: &str, required: Option<&str>) -> PickResult {
    let mut fallback: Option<Candidate> = None;
    for inst in installs {
        let Some(cand_path) = command_in_node_dir(&inst.dir, stem) else {
            continue;
        };
        let cand_req = find_node_requirement(&cand_path, stem);
        let effective = required.map(|s| s.to_string()).or_else(|| cand_req.clone());
        let ok = effective
            .as_deref()
            .map(|r| version_matches(inst.version, r))
            .unwrap_or(true);
        let candidate = Candidate {
            path: cand_path,
            install: inst.clone(),
            requirement: cand_req,
        };
        if ok {
            return PickResult::Found(candidate);
        }
        if fallback.is_none() {
            fallback = Some(candidate);
        }
    }
    PickResult::Unsatisfied(fallback)
}

fn command_in_node_dir(dir: &Path, stem: &str) -> Option<PathBuf> {
    let mut dirs = vec![dir.to_path_buf(), dir.join("bin")];
    dirs.push(dir.join("node_modules").join(".bin"));
    for d in dirs {
        for ext in [".exe", ".cmd", ".bat", ".ps1"] {
            let p = d.join(format!("{stem}{ext}"));
            if p.is_file() {
                return Some(p);
            }
        }
    }
    None
}

fn same_dir(a: Option<&Path>, b: &Path) -> bool {
    let Some(a) = a else { return false };
    let na = fs::canonicalize(a).unwrap_or_else(|_| a.to_path_buf());
    let nb = fs::canonicalize(b).unwrap_or_else(|_| b.to_path_buf());
    na.to_string_lossy().eq_ignore_ascii_case(&nb.to_string_lossy())
}

fn is_version_manager_shim(path: &Path) -> bool {
    let lower = path
        .to_string_lossy()
        .replace('/', "\\")
        .to_ascii_lowercase();
    if lower.contains("\\mise\\shims\\")
        || lower.contains("\\fnm\\aliases\\")
        || lower.contains("\\volta\\bin\\")
        || lower.contains("\\.volta\\bin\\")
    {
        return true;
    }
    let parent = path
        .parent()
        .and_then(|p| p.file_name())
        .map(|n| n.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    parent == "shims"
        && (lower.contains("\\mise\\")
            || lower.contains("\\fnm\\")
            || lower.contains("\\nvm\\")
            || lower.contains("\\volta\\")
            || lower.contains("\\.volta\\"))
}

fn paths_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string_lossy().to_string())
}

// ---- package.json / engines.node 解析 -----------------------------------

fn find_node_requirement(program: &Path, stem: &str) -> Option<String> {
    if let Some(req) = requirement_from_script(program) {
        return Some(req);
    }
    let dir = program.parent()?;
    if let Some(req) = requirement_from_node_modules(dir, stem) {
        return Some(req);
    }
    if let Some(parent) = dir.parent() {
        if let Some(req) = requirement_from_node_modules(parent, stem) {
            return Some(req);
        }
    }
    if let Some(pkg) = package_dir_from_target(program) {
        if let Some(req) = read_pkg_engines(&pkg) {
            return Some(req);
        }
    }
    None
}

fn read_pkg_engines(pkg_dir: &Path) -> Option<String> {
    let text = fs::read_to_string(pkg_dir.join("package.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let req = value.get("engines")?.get("node")?.as_str()?.trim();
    (!req.is_empty()).then(|| req.to_string())
}

fn package_dir_from_target(target: &Path) -> Option<PathBuf> {
    let mut cur = if target.is_dir() {
        target.to_path_buf()
    } else {
        target.parent()?.to_path_buf()
    };
    for _ in 0..6 {
        if cur.join("package.json").is_file() {
            return Some(cur);
        }
        cur = cur.parent()?.to_path_buf();
    }
    None
}

/// 从 `.cmd` / `.bat` / `.ps1` 启动脚本里找出 `node_modules\...` 目标并向上读 package.json。
fn requirement_from_script(program: &Path) -> Option<String> {
    let ext = program
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    if !matches!(ext.as_str(), "cmd" | "bat" | "ps1") {
        return None;
    }
    let text = fs::read_to_string(program).ok()?;
    let dir = program.parent()?;
    for raw in script_tokens(&text) {
        if !raw.to_ascii_lowercase().contains("node_modules") {
            continue;
        }
        let expanded = expand_token(&raw, dir);
        if let Some(pkg) = package_dir_from_target(&expanded) {
            if let Some(req) = read_pkg_engines(&pkg) {
                return Some(req);
            }
        }
    }
    None
}

fn script_tokens(text: &str) -> Vec<String> {
    let mut out = Vec::new();
    for part in text.split(['"', '\'', '\n', '\r', '\t']) {
        for word in part.split_whitespace() {
            let trimmed = word.trim_matches(|c| matches!(c, ')' | ';' | ','));
            if !trimmed.is_empty() {
                out.push(trimmed.to_string());
            }
        }
    }
    out
}

/// 展开启动脚本里的 `%dp0%` / `%~dp0` / `$PSScriptRoot` 与 `%VAR%`，并拼成绝对路径。
fn expand_token(raw: &str, dir: &Path) -> PathBuf {
    let mut s = raw.trim().to_string();
    let lower = s.to_ascii_lowercase();
    for prefix in ["%~dp0", "%dp0%", "$psscriptroot", "${psscriptroot}"] {
        if lower.starts_with(prefix) {
            let rest = &s[prefix.len()..];
            s = format!("{}{}", dir.to_string_lossy(), rest);
            break;
        }
    }
    let chars: Vec<char> = s.chars().collect();
    let mut expanded = String::new();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '%' {
            if let Some(end_rel) = chars[i + 1..].iter().position(|c| *c == '%') {
                let name: String = chars[i + 1..i + 1 + end_rel].iter().collect();
                if !name.is_empty() {
                    if let Ok(val) = env::var(&name) {
                        expanded.push_str(&val);
                        i += end_rel + 2;
                        continue;
                    }
                }
            }
        }
        expanded.push(chars[i]);
        i += 1;
    }
    let normalized = expanded.replace('/', "\\");
    let p = PathBuf::from(&normalized);
    if p.is_absolute() || normalized.starts_with("\\\\") {
        p
    } else {
        dir.join(normalized.trim_start_matches(".\\"))
    }
}

fn requirement_from_node_modules(dir: &Path, stem: &str) -> Option<String> {
    let entries = fs::read_dir(dir.join("node_modules")).ok()?;
    for entry in entries.flatten() {
        let pkg_dir = entry.path();
        if !pkg_dir.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('@') {
            if let Ok(scoped) = fs::read_dir(&pkg_dir) {
                for sub in scoped.flatten() {
                    if let Some(req) = match_pkg_bin(&sub.path(), stem) {
                        return Some(req);
                    }
                }
            }
        } else if let Some(req) = match_pkg_bin(&pkg_dir, stem) {
            return Some(req);
        }
    }
    None
}

fn match_pkg_bin(pkg_dir: &Path, stem: &str) -> Option<String> {
    let text = fs::read_to_string(pkg_dir.join("package.json")).ok()?;
    let value: serde_json::Value = serde_json::from_str(&text).ok()?;
    let matched = match value.get("bin") {
        Some(serde_json::Value::String(_)) => {
            let name = value.get("name").and_then(|n| n.as_str()).unwrap_or("");
            let short = name.rsplit('/').next().unwrap_or(name);
            short.eq_ignore_ascii_case(stem)
        }
        Some(serde_json::Value::Object(map)) => {
            map.keys().any(|k| k.eq_ignore_ascii_case(stem))
        }
        _ => false,
    };
    if !matched {
        return None;
    }
    let req = value.get("engines")?.get("node")?.as_str()?.trim();
    (!req.is_empty()).then(|| req.to_string())
}

// ---- semver 范围匹配（覆盖 engines.node 常见写法） -----------------------

/// 解析版本：返回 (major, minor, patch, 有效段数)。支持 `v` 前缀、`x` / `*` 通配与预发布后缀。
fn parse_version(text: &str) -> Option<(u32, u32, u32, usize)> {
    let t = text.trim().trim_start_matches(['v', 'V']);
    if t.is_empty() || t == "*" || t.eq_ignore_ascii_case("x") {
        return Some((0, 0, 0, 0));
    }
    let mut nums = [0u32; 3];
    let mut precision = 0usize;
    for (i, part) in t.split(['.', '-', '+']).take(3).enumerate() {
        let part = part.trim();
        if part.is_empty() || part.eq_ignore_ascii_case("x") || part == "*" {
            break;
        }
        let digits: String = part.chars().take_while(|c| c.is_ascii_digit()).collect();
        if digits.is_empty() {
            break;
        }
        nums[i] = digits.parse().ok()?;
        precision += 1;
    }
    if precision == 0 {
        return None;
    }
    Some((nums[0], nums[1], nums[2], precision))
}

/// `engines.node` 范围匹配：支持 `||`、空白分隔的 AND、`>= > <= < = ^ ~` 与连字符范围。
pub fn version_matches(version: (u32, u32, u32), range: &str) -> bool {
    let range = range.trim();
    if range.is_empty() {
        return true;
    }
    range
        .split("||")
        .any(|group| match_group(version, group.trim()))
}

fn match_group(version: (u32, u32, u32), group: &str) -> bool {
    let group = group.replace(',', " ");
    let group = group.trim();
    if group.is_empty() || group == "*" {
        return true;
    }
    if let Some((lo, hi)) = group.split_once(" - ") {
        return match_token(version, &format!(">={}", lo.trim()))
            && match_hyphen_upper(version, hi.trim());
    }
    group
        .split_whitespace()
        .all(|token| match_token(version, token))
}

fn match_hyphen_upper(version: (u32, u32, u32), upper: &str) -> bool {
    let Some((major, minor, patch, precision)) = parse_version(upper) else {
        return true;
    };
    match precision {
        0 => true,
        1 => version < (major + 1, 0, 0),
        2 => version < (major, minor + 1, 0),
        _ => version <= (major, minor, patch),
    }
}

fn match_token(version: (u32, u32, u32), token: &str) -> bool {
    let token = token.trim();
    if token.is_empty() || token == "*" {
        return true;
    }
    let (op, rest) = if let Some(r) = token.strip_prefix(">=") {
        (">=", r)
    } else if let Some(r) = token.strip_prefix("<=") {
        ("<=", r)
    } else if let Some(r) = token.strip_prefix('>') {
        (">", r)
    } else if let Some(r) = token.strip_prefix('<') {
        ("<", r)
    } else if let Some(r) = token.strip_prefix('=') {
        ("=", r)
    } else if let Some(r) = token.strip_prefix('^') {
        ("^", r)
    } else if let Some(r) = token.strip_prefix('~') {
        ("~", r)
    } else {
        ("=", token)
    };
    let rest = rest.trim().trim_start_matches("node:").trim();
    let Some((major, minor, patch, precision)) = parse_version(rest) else {
        // 无法识别的写法不拦截，避免误伤。
        return true;
    };
    if precision == 0 {
        return true;
    }
    match op {
        ">=" => version >= (major, minor, patch),
        ">" => {
            if precision == 1 {
                version >= (major + 1, 0, 0)
            } else {
                version > (major, minor, patch)
            }
        }
        "<" => version < (major, minor, patch),
        "<=" => {
            if precision == 1 {
                version < (major + 1, 0, 0)
            } else if precision == 2 {
                version < (major, minor + 1, 0)
            } else {
                version <= (major, minor, patch)
            }
        }
        "=" => match precision {
            1 => version.0 == major,
            2 => version.0 == major && version.1 == minor,
            _ => version == (major, minor, patch),
        },
        "^" => {
            let upper = if major > 0 {
                (major + 1, 0, 0)
            } else if precision >= 3 && minor == 0 {
                (0, 0, patch + 1)
            } else if precision >= 2 {
                (0, minor + 1, 0)
            } else {
                (1, 0, 0)
            };
            version >= (major, minor, patch) && version < upper
        }
        "~" => {
            let upper = if precision == 1 {
                (major + 1, 0, 0)
            } else {
                (major, minor + 1, 0)
            };
            version >= (major, minor, patch) && version < upper
        }
        _ => true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = env::temp_dir().join(format!(
            "valise-node-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_cmd_agent(dir: &Path, stem: &str, engines: &str) -> PathBuf {
        let pkg = dir
            .join("node_modules")
            .join("@test")
            .join(format!("{stem}-cli"));
        fs::create_dir_all(pkg.join("bin")).unwrap();
        fs::write(
            pkg.join("package.json"),
            format!(
                "{{\"name\":\"@test/{stem}-cli\",\"bin\":{{\"{stem}\":\"bin/{stem}.js\"}},\"engines\":{{\"node\":\"{engines}\"}}}}"
            ),
        )
        .unwrap();
        let cmd = dir.join(format!("{stem}.cmd"));
        fs::write(
            &cmd,
            format!(
                "@ECHO off\r\n\"%dp0%\\node.exe\" \"%dp0%\\node_modules\\@test\\{stem}-cli\\bin\\{stem}.js\" %*\r\n"
            ),
        )
        .unwrap();
        cmd
    }

    fn install(version: (u32, u32, u32), dir: PathBuf) -> NodeInstall {
        fs::write(dir.join("node.exe"), "").unwrap();
        NodeInstall {
            version,
            version_text: format!("{}.{}.{}", version.0, version.1, version.2),
            dir,
        }
    }

    #[test]
    fn parses_versions_and_matches_common_ranges() {
        assert_eq!(parse_version("v22.23.4-6"), Some((22, 23, 4, 3)));
        assert_eq!(parse_version("26"), Some((26, 0, 0, 1)));
        assert_eq!(parse_version("22.x"), Some((22, 0, 0, 1)));
        assert_eq!(parse_version("nodejs"), None);

        assert!(version_matches((22, 23, 4), ">=22.0.0"));
        assert!(!version_matches((14, 21, 3), ">=22.0.0"));
        assert!(version_matches((16, 20, 2), ">=16"));
        assert!(!version_matches((14, 21, 3), ">=16"));
        assert!(version_matches((20, 12, 0), "^20.11.0 || >=22.0.0"));
        assert!(!version_matches((21, 0, 0), "^20.11.0 || >=22.0.0"));
        assert!(version_matches((22, 0, 0), "^20.11.0 || >=22.0.0"));
        assert!(version_matches((20, 9, 0), ">=18 <21"));
        assert!(!version_matches((21, 0, 0), ">=18 <21"));
        assert!(version_matches((22, 1, 0), "22.x"));
        assert!(!version_matches((23, 1, 0), "22.x"));
        assert!(version_matches((18, 5, 0), "18 - 20"));
        assert!(!version_matches((21, 0, 0), "18 - 20"));
        assert!(version_matches((22, 0, 0), "*"));
    }

    #[test]
    fn mise_shim_resolves_to_node_version_that_provides_agent() {
        let base = temp_dir("shim");
        let node26 = base.join("node").join("26.13.1");
        fs::create_dir_all(&node26).unwrap();
        let cmd = write_cmd_agent(&node26, "claude", ">=22.0.0");
        let node16 = base.join("node").join("16.20.2");
        fs::create_dir_all(&node16).unwrap();
        let installs = vec![install((26, 13, 1), node26.clone()), install((16, 20, 2), node16)];

        let shim_dir = base.join("mise").join("shims");
        fs::create_dir_all(&shim_dir).unwrap();
        let shim = shim_dir.join("claude.exe");
        fs::write(&shim, "").unwrap();

        let target = resolve_launch_with(&shim.to_string_lossy(), &installs);
        assert!(target.satisfied, "{}", target.note);
        assert_eq!(
            target.program.to_lowercase(),
            cmd.to_string_lossy().to_lowercase()
        );
        assert_eq!(target.node_version, "26.13.1");
        assert_eq!(
            target.path_prefix.as_deref().map(|s| s.to_lowercase()),
            Some(node26.to_string_lossy().to_lowercase())
        );
        assert_eq!(target.requirement, ">=22.0.0");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn plain_npm_shim_gets_compatible_node_prepended() {
        let base = temp_dir("npm");
        let npm = base.join("npm");
        fs::create_dir_all(&npm).unwrap();
        let cmd = write_cmd_agent(&npm, "claude", ">=22.0.0");
        let node26 = base.join("node").join("26.13.1");
        fs::create_dir_all(&node26).unwrap();
        let node16 = base.join("node").join("16.20.2");
        fs::create_dir_all(&node16).unwrap();
        let installs = vec![install((26, 13, 1), node26.clone()), install((16, 20, 2), node16)];

        let target = resolve_launch_with(&cmd.to_string_lossy(), &installs);
        assert!(target.satisfied, "{}", target.note);
        assert_eq!(target.program.to_lowercase(), cmd.to_string_lossy().to_lowercase());
        assert_eq!(
            target.path_prefix.as_deref().map(|s| s.to_lowercase()),
            Some(node26.to_string_lossy().to_lowercase())
        );
        assert_eq!(target.node_version, "26.13.1");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn reports_unsatisfied_when_no_node_matches_requirement() {
        let base = temp_dir("unsat");
        let npm = base.join("npm");
        fs::create_dir_all(&npm).unwrap();
        let cmd = write_cmd_agent(&npm, "claude", ">=22.0.0");
        let node16 = base.join("node").join("16.20.2");
        fs::create_dir_all(&node16).unwrap();
        let installs = vec![install((16, 20, 2), node16)];

        let target = resolve_launch_with(&cmd.to_string_lossy(), &installs);
        assert!(!target.satisfied);
        assert!(target.note.contains(">=22.0.0"), "{}", target.note);
        assert!(target.note.contains("16.20.2"), "{}", target.note);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn non_node_program_is_left_untouched() {
        let target = resolve_launch_with(r"C:\tools\my-agent.exe", &[]);
        assert!(target.satisfied);
        assert_eq!(target.program, r"C:\tools\my-agent.exe");
        assert!(target.path_prefix.is_none());
        assert!(target.node_version.is_empty());
    }
}

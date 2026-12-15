//! 自动层级发现：加入一个文件夹时，用多种信号判断「哪些子目录是一个项目 / 仓库的根」，
//! 并自动收敛成一棵层级树 —— **不需要用户指定识别到第几层**。
//!
//! ## 判据（按强度从高到低）
//!
//! 1. **版本库标记**：`.git`（目录或 worktree / submodule 的 `.git` 文件）、`.svn`、`.hg`、`.bzr`；
//! 2. **工作区清单**：`pnpm-workspace.yaml` / `lerna.json` / `nx.json` / `turbo.json` / `rush.json`
//!    / `go.work` / `settings.gradle` / `*.sln` / `*.code-workspace`，以及 `Cargo.toml` 的
//!    `[workspace]` 与 `package.json` 的 `"workspaces"` —— 这类目录是「一堆项目的容器」，
//!    允许继续向下识别；
//! 3. **项目清单**：`package.json` / `Cargo.toml` / `go.mod` / `pyproject.toml` / `pom.xml` /
//!    `build.gradle` / `composer.json` / `Gemfile` / `CMakeLists.txt` / `*.csproj` ……
//!
//! ## 自动层级（关键）
//!
//! * 普通目录（三个判据都不命中）**不成为节点**：它的子节点直接上提到父级，
//!   只在 `rel` 里保留原路径（`apps/api`）。这样 `src/main/java/com/x` 这类链不会撑出噪音层；
//! * 一旦进入一个「非工作区的项目」，就不再按清单识别它的子目录（否则 `repo/src` 里
//!   随便一个 `Makefile` 都会变成节点），只继续找**嵌套版本库**；
//! * 工作区里的项目照常识别，因此 monorepo 的 `packages/a`、`apps/web` 会自然成为子节点；
//! * 最终 `depth` = 保留下来的节点之间的嵌套层数，与磁盘深度无关。
//!
//! 于是：拖 `D:\work`（本身不是项目）得到若干顶层项目；拖 `D:\work\api`（是 git 仓库）
//! 得到 api 及其内部嵌套仓库。全程无需配置层级。
//!
//! ## 边界
//!
//! * 遍历跳过 VCS 内部目录与常见重型目录（`node_modules` / `target` …），设置里还能追加；
//! * 不跟随符号链接 / junction，避免目录环；用访问数 + 路径深度 + 节点数三重上限兜底。

use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};

use crate::model::{RepoDiscovery, RepoNode};
use crate::paths;

/// 无论设置如何都跳过：VCS 内部目录 + 常见构建/缓存目录。
/// 这些目录里即使藏着 `.git` 也不应被发现（例如 node_modules 里的依赖包）。
const MANDATORY_EXCLUDES: &[&str] = &[
    ".git", ".svn", ".hg", ".bzr", "node_modules", "target", "dist", "build", "out", "bin",
    "obj", ".next", ".nuxt", "__pycache__", ".venv", "venv", "vendor", "coverage", ".idea",
    ".vscode", ".gradle", ".cache",
];

/// 项目清单：`(匹配用小写文件名, 展示名, 徽标)`，顺序即优先级（决定徽标取哪个技术栈）。
const MANIFESTS: &[(&str, &str, &str)] = &[
    ("package.json", "package.json", "npm"),
    ("cargo.toml", "Cargo.toml", "cargo"),
    ("go.mod", "go.mod", "go"),
    ("pyproject.toml", "pyproject.toml", "py"),
    ("setup.py", "setup.py", "py"),
    ("pom.xml", "pom.xml", "maven"),
    ("build.gradle", "build.gradle", "gradle"),
    ("build.gradle.kts", "build.gradle.kts", "gradle"),
    ("composer.json", "composer.json", "php"),
    ("gemfile", "Gemfile", "ruby"),
    ("mix.exs", "mix.exs", "elixir"),
    ("pubspec.yaml", "pubspec.yaml", "dart"),
    ("cmakelists.txt", "CMakeLists.txt", "cmake"),
    ("deno.json", "deno.json", "deno"),
    ("package.swift", "Package.swift", "swift"),
    ("makefile", "Makefile", "make"),
    ("requirements.txt", "requirements.txt", "py"),
];

/// 后缀型清单：`(后缀, 徽标)`。
const SUFFIX_MANIFESTS: &[(&str, &str)] = &[
    ("sln", "sln"),
    ("csproj", "csproj"),
    ("fsproj", "fsproj"),
    ("vcxproj", "csproj"),
    ("vbproj", "csproj"),
];

/// 工作区清单文件名（命中即视为「项目容器」）。
const WORKSPACE_FILES: &[&str] = &[
    "pnpm-workspace.yaml",
    "lerna.json",
    "nx.json",
    "turbo.json",
    "rush.json",
    "go.work",
    "settings.gradle",
    "settings.gradle.kts",
];

/// 扫描上限：仓库节点数 / 目录访问数 / 路径深度 / 节点嵌套深度。
const MAX_REPOS: usize = 600;
const MAX_VISITS: usize = 20_000;
const MAX_SCAN_DEPTH: usize = 12;
const MAX_REPO_DEPTH: u32 = 20;

/// 判断清单内容时最多读这么多字节（避免把大文件整个读进来）。
const READ_LIMIT: u64 = 64 * 1024;

/// 一个目录的原始扫描结果。
struct Raw {
    path: String,
    name: String,
    rel: String,
    /// 徽标文案（`git` / `svn` / `ws` / `npm` …），空串表示普通目录、不作为节点。
    kind: String,
    /// 判据说明（展示在副标题里，让用户知道「为什么这里被认成项目」）。
    reason: String,
    children: Vec<Raw>,
}

struct Ctx<'a> {
    excludes: &'a HashSet<String>,
    visits: usize,
    repos: usize,
    skipped: usize,
    truncated: bool,
}

/// 发现入口。对 `raw_paths` 逐个规范化、校验目录后扫描，结果按顺序合并。
pub fn discover(raw_paths: Vec<String>, exclude_dirs: &[String]) -> RepoDiscovery {
    let excludes = build_excludes(exclude_dirs);
    let mut cx = Ctx {
        excludes: &excludes,
        visits: 0,
        repos: 0,
        skipped: 0,
        truncated: false,
    };
    let mut trees = Vec::new();
    let mut invalid = Vec::new();
    let mut count = 0usize;

    for raw in raw_paths {
        let Some(path) = paths::normalize(&raw) else {
            invalid.push(raw);
            continue;
        };
        if !paths::is_dir(&path) {
            invalid.push(raw);
            continue;
        }
        let tree = walk(Path::new(&path), ".", false, false, &mut cx);
        trees.extend(prune(tree, 0, &mut count));
    }

    RepoDiscovery {
        repo_count: count,
        trees,
        invalid,
        skipped: cx.skipped,
        truncated: cx.truncated,
    }
}

fn build_excludes(extra: &[String]) -> HashSet<String> {
    let mut set: HashSet<String> = MANDATORY_EXCLUDES
        .iter()
        .map(|s| s.to_ascii_lowercase())
        .collect();
    for s in extra {
        let s = s.trim().to_ascii_lowercase();
        if !s.is_empty() {
            set.insert(s);
        }
    }
    set
}

/// 递归扫描一个目录，返回原始树（含普通目录，稍后由 [`prune`] 收敛）。
///
/// `inside_vcs`：祖先里已经有版本库；`inside_ws`：祖先里已经有工作区。
/// 两者共同决定当前目录还允不允许按「项目清单」识别。
fn walk(dir: &Path, rel: &str, inside_vcs: bool, inside_ws: bool, cx: &mut Ctx) -> Raw {
    let path = path_string(dir);
    let mut raw = Raw {
        name: paths::name_of(&path),
        path,
        rel: rel.to_string(),
        kind: String::new(),
        reason: String::new(),
        children: Vec::new(),
    };

    if cx.truncated {
        return raw;
    }
    cx.visits += 1;
    if cx.visits > MAX_VISITS {
        cx.truncated = true;
        return raw;
    }

    let (dirs, files) = scan_dir(dir, cx);

    let vcs = vcs_kind(dir);
    // 已经在版本库里：不再按清单识别（避免 repo/src 里的 Makefile 变成节点），
    // 除非祖先里出现过工作区清单 —— monorepo 的成员目录需要继续识别。
    let allow_manifest = !inside_vcs || inside_ws;
    let workspace = if allow_manifest {
        workspace_evidence(dir, &files)
    } else {
        None
    };
    let manifest = if allow_manifest { first_manifest(&files) } else { None };

    if !vcs.is_empty() {
        raw.kind = vcs.to_string();
        raw.reason = match &workspace {
            Some(w) => format!("{vcs} 仓库 · 工作区 {w}"),
            None => format!("{vcs} 仓库"),
        };
    } else if let Some(evidence) = workspace.clone() {
        raw.kind = "ws".to_string();
        raw.reason = format!("工作区：{evidence}");
    } else if let Some((file, label)) = manifest {
        raw.kind = label.to_string();
        raw.reason = file;
    }

    if !raw.kind.is_empty() {
        if cx.repos >= MAX_REPOS {
            cx.truncated = true;
            return Raw {
                kind: String::new(),
                ..raw
            };
        }
        cx.repos += 1;
    }

    // 路径太深就不再往下（防止误扫盘根时炸开）。
    let here_depth = if rel == "." {
        0
    } else {
        rel.split('/').count()
    };
    if here_depth >= MAX_SCAN_DEPTH {
        if !dirs.is_empty() {
            cx.truncated = true;
        }
        return raw;
    }

    let child_vcs = inside_vcs || is_vcs(&raw.kind);
    let child_ws = inside_ws || workspace.is_some();
    for sub in dirs {
        let name = paths::name_of(&sub.to_string_lossy());
        let child_rel = if rel == "." {
            name
        } else {
            format!("{rel}/{name}")
        };
        let child = walk(&sub, &child_rel, child_vcs, child_ws, cx);
        raw.children.push(child);
        if cx.truncated {
            break;
        }
    }
    raw
}

fn is_vcs(kind: &str) -> bool {
    matches!(kind, "git" | "svn" | "hg" | "bzr")
}

/// 把原始树收敛成节点树：普通目录被「掀掉」，子节点上提（`rel` 已带完整相对路径）。
fn prune(raw: Raw, depth: u32, count: &mut usize) -> Vec<RepoNode> {
    let kept = !raw.kind.is_empty();
    let child_depth = if kept { depth + 1 } else { depth };
    let mut kids = Vec::new();
    for child in raw.children {
        kids.extend(prune(child, child_depth, count));
    }
    if !kept || depth > MAX_REPO_DEPTH {
        return kids;
    }
    *count += 1;
    vec![RepoNode {
        id: raw.path.clone(),
        name: raw.name,
        kind: raw.kind,
        reason: raw.reason,
        path: raw.path,
        rel: raw.rel,
        depth,
        children: kids,
    }]
}

/// 列出子目录与文件名（小写）。跳过排除项、符号链接 / junction、无法读取的项。
fn scan_dir(dir: &Path, cx: &mut Ctx) -> (Vec<PathBuf>, Vec<String>) {
    let mut dirs = Vec::new();
    let mut files = Vec::new();
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return (dirs, files),
    };
    for entry in entries.flatten() {
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        // 不跟随符号链接 / junction（Windows 上它们也算 symlink），避免目录环。
        if ft.is_symlink() {
            cx.skipped += 1;
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let lower = name.to_ascii_lowercase();
        if ft.is_dir() {
            if cx.excludes.contains(&lower) {
                cx.skipped += 1;
                continue;
            }
            dirs.push(entry.path());
        } else if ft.is_file() {
            files.push(lower);
        }
    }
    dirs.sort_by(|a, b| {
        let a = a.file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
        let b = b.file_name().unwrap_or_default().to_string_lossy().to_ascii_lowercase();
        a.cmp(&b)
    });
    files.sort();
    (dirs, files)
}

/// 目录是否为版本库根。`.git` 可能是文件（worktree / submodule）。
fn vcs_kind(dir: &Path) -> &'static str {
    if dir.join(".git").exists() {
        "git"
    } else if dir.join(".svn").is_dir() {
        "svn"
    } else if dir.join(".hg").is_dir() {
        "hg"
    } else if dir.join(".bzr").is_dir() {
        "bzr"
    } else {
        ""
    }
}

/// 命中的第一个项目清单：`(判据展示名, 徽标)`。
fn first_manifest(files: &[String]) -> Option<(String, &'static str)> {
    for (name, display, label) in MANIFESTS {
        if files.iter().any(|f| f == name) {
            return Some(((*display).to_string(), label));
        }
    }
    for f in files {
        let Some((stem, ext)) = f.rsplit_once('.') else {
            continue;
        };
        if stem.is_empty() {
            continue;
        }
        if let Some((_, label)) = SUFFIX_MANIFESTS.iter().find(|(e, _)| *e == ext) {
            // 后缀型清单（`*.sln` / `*.csproj`）没有固定展示名，直接用真实文件名。
            return Some((f.clone(), label));
        }
    }
    None
}

/// 是否是「一堆项目的容器」。命中则返回判据说明。
fn workspace_evidence(dir: &Path, files: &[String]) -> Option<String> {
    for name in WORKSPACE_FILES {
        if files.iter().any(|f| f == name) {
            return Some((*name).to_string());
        }
    }
    if let Some(f) = files
        .iter()
        .find(|f| f.ends_with(".sln") || f.ends_with(".code-workspace"))
    {
        return Some(f.clone());
    }
    // 只有 `[workspace]` 而没有 `members` 的 Cargo.toml 很常见（用来声明「不属于父工作区」），
    // 那不是容器，别把它当成 monorepo 根。
    if files.iter().any(|f| f == "cargo.toml") {
        let manifest = dir.join("Cargo.toml");
        if file_contains(&manifest, "[workspace]") && file_contains(&manifest, "members") {
            return Some("Cargo.toml · [workspace]".to_string());
        }
    }
    if files.iter().any(|f| f == "package.json")
        && file_contains(&dir.join("package.json"), "\"workspaces\"")
    {
        return Some("package.json · workspaces".to_string());
    }
    None
}

/// 只读文件开头一小段，判断是否包含某个标记。
fn file_contains(path: &Path, needle: &str) -> bool {
    let Ok(mut f) = fs::File::open(path) else {
        return false;
    };
    let mut buf = Vec::new();
    if f.by_ref().take(READ_LIMIT).read_to_end(&mut buf).is_err() {
        return false;
    }
    String::from_utf8_lossy(&buf).contains(needle)
}

fn path_string(path: &Path) -> String {
    path.to_string_lossy().to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "valise-repos-{tag}-{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let _ = fs::create_dir_all(&p);
        p
    }

    fn mkdir(p: &Path) -> PathBuf {
        fs::create_dir_all(p).unwrap();
        p.to_path_buf()
    }

    fn git(p: &Path) -> PathBuf {
        let d = mkdir(p);
        mkdir(&d.join(".git"));
        d
    }

    fn svn(p: &Path) -> PathBuf {
        let d = mkdir(p);
        mkdir(&d.join(".svn"));
        d
    }

    fn with_file(p: &Path, name: &str, body: &str) -> PathBuf {
        let d = mkdir(p);
        fs::write(d.join(name), body).unwrap();
        d
    }

    fn s(p: &Path) -> String {
        p.to_string_lossy().to_string()
    }

    #[test]
    fn discovers_nested_repos_hierarchically_and_skips_excluded() {
        let root = base("nested");
        // root/plain/api (git) -> api/nested (git, 最底层)
        let api = git(&root.join("plain").join("api"));
        let nested = git(&api.join("nested"));
        // 另一个 svn 仓库
        let legacy = svn(&root.join("legacy"));
        // node_modules 里的假仓库，必须被跳过
        let fake = git(&root.join("node_modules").join("pkg"));
        // 普通空目录，不产生节点
        mkdir(&root.join("docs"));

        let out = discover(vec![s(&root)], &[]);

        assert_eq!(out.repo_count, 3, "应发现 api / nested / legacy，排除 node_modules 里的假仓库");
        assert_eq!(out.invalid.len(), 0);
        assert!(out.skipped >= 1, "node_modules 应计入跳过数");
        assert_eq!(out.trees.len(), 2, "两个顶层仓库：api 与 legacy");

        let api_node = out.trees.iter().find(|n| n.path == s(&api)).expect("api 在树里");
        assert_eq!(api_node.kind, "git");
        assert_eq!(api_node.depth, 0);
        assert_eq!(api_node.rel, "plain/api", "中间普通目录被掀掉，路径保留在 rel");
        assert_eq!(api_node.children.len(), 1, "api 下挂一个嵌套仓库");
        assert_eq!(api_node.children[0].path, s(&nested));
        assert_eq!(api_node.children[0].depth, 1, "嵌套仓库 depth 加一");
        assert!(!out.trees.iter().any(|n| n.path == s(&fake)));
        assert!(out.trees.iter().any(|n| n.path == s(&legacy) && n.kind == "svn"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn root_itself_is_repo_wrapped_as_depth_zero() {
        let root = git(&base("rootrepo"));
        let nested = git(&root.join("sub").join("module"));

        let out = discover(vec![s(&root)], &[]);

        assert_eq!(out.repo_count, 2);
        assert_eq!(out.trees.len(), 1);
        assert_eq!(out.trees[0].path, s(&root));
        assert_eq!(out.trees[0].rel, ".");
        assert_eq!(out.trees[0].depth, 0);
        assert_eq!(out.trees[0].children[0].path, s(&nested));
        assert_eq!(out.trees[0].children[0].rel, "sub/module");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn git_file_marker_counts_as_repo() {
        let root = base("gitfile");
        let repo = mkdir(&root.join("worktree"));
        fs::write(repo.join(".git"), "gitdir: ../.git/worktrees/worktree\n").unwrap();

        let out = discover(vec![s(&root)], &[]);
        assert_eq!(out.repo_count, 1);
        assert_eq!(out.trees[0].kind, "git");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn custom_excludes_apply_on_top_of_mandatory() {
        let root = base("exclude");
        let keep = git(&root.join("keep"));
        let hidden = git(&root.join("secret"));
        // 用户额外排除 secret。
        let out = discover(vec![s(&root)], &["secret".to_string()]);

        assert_eq!(out.repo_count, 1);
        assert_eq!(out.trees[0].path, s(&keep));
        assert!(!out.trees.iter().any(|n| n.path == s(&hidden)));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn invalid_paths_are_reported_not_panicked() {
        let out = discover(
            vec!["".to_string(), "C:\\__valise_no_such_dir__\\x".to_string()],
            &[],
        );
        assert_eq!(out.trees.len(), 0);
        assert_eq!(out.invalid.len(), 2);
        assert!(!out.truncated);
    }

    #[test]
    fn manifest_without_vcs_is_detected() {
        let root = base("manifest");
        let web = with_file(&root.join("apps").join("web"), "package.json", "{}");
        let api = with_file(&root.join("apps").join("api"), "Cargo.toml", "[package]\nname=\"api\"\n");
        mkdir(&root.join("apps").join("notes")); // 无清单，不成为节点

        let out = discover(vec![s(&root)], &[]);

        assert_eq!(out.repo_count, 2, "两个项目清单目录");
        assert_eq!(out.trees.len(), 2, "apps 是普通容器，被掀掉后两个项目成为顶层");
        let web_node = out.trees.iter().find(|n| n.path == s(&web)).unwrap();
        assert_eq!(web_node.kind, "npm");
        assert_eq!(web_node.rel, "apps/web");
        assert_eq!(web_node.depth, 0, "被掀掉的容器不计入层级");
        assert!(out.trees.iter().any(|n| n.path == s(&api) && n.kind == "cargo"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn plain_subdirs_inside_a_repo_do_not_become_nodes() {
        let root = base("noise");
        let repo = git(&root.join("api"));
        // 仓库内部的清单文件只是子目录，不该另立节点
        with_file(&repo.join("src"), "Makefile", "all:\n");
        with_file(&repo.join("tools"), "package.json", "{}");

        let out = discover(vec![s(&root)], &[]);

        assert_eq!(out.repo_count, 1, "只有 api 本身是节点");
        assert_eq!(out.trees.len(), 1);
        assert_eq!(out.trees[0].path, s(&repo));
        assert!(out.trees[0].children.is_empty());

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn monorepo_workspace_keeps_member_projects() {
        let root = git(&base("mono"));
        fs::write(root.join("pnpm-workspace.yaml"), "packages:\n  - packages/*\n").unwrap();
        let a = with_file(&root.join("packages").join("a"), "package.json", "{}");
        let b = with_file(&root.join("packages").join("b"), "package.json", "{}");

        let out = discover(vec![s(&root)], &[]);

        assert_eq!(out.repo_count, 3, "根仓库 + 两个成员");
        assert_eq!(out.trees.len(), 1);
        assert_eq!(out.trees[0].kind, "git", "有 .git 时徽标仍是 git");
        let kids: Vec<&str> = out.trees[0].children.iter().map(|n| n.path.as_str()).collect();
        assert!(kids.contains(&s(&a).as_str()), "{kids:?}");
        assert!(kids.contains(&s(&b).as_str()), "{kids:?}");
        assert_eq!(out.trees[0].children[0].depth, 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn unary_plain_chain_collapses_into_rel() {
        let root = base("chain");
        let deep = git(&root.join("a").join("b").join("c").join("repo"));

        let out = discover(vec![s(&root)], &[]);

        assert_eq!(out.repo_count, 1);
        assert_eq!(out.trees.len(), 1);
        assert_eq!(out.trees[0].path, s(&deep));
        assert_eq!(out.trees[0].rel, "a/b/c/repo");
        assert_eq!(out.trees[0].depth, 0, "整条普通目录链只算一层");

        let _ = fs::remove_dir_all(&root);
    }
}

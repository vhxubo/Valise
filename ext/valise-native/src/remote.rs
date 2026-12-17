//! 远程仓库地址解析：把一个本地文件 / 文件夹路径映射到它的远端浏览地址。
//!
//! * git：读取仓库的 `remote`（优先 origin），把 `git@host:owner/repo.git` /
//!   `ssh://…` / `git://…` 规范化成 `https://…`，再取当前分支拼出托管平台的
//!   `blob` / `tree` 链接；
//! * svn：`svn info --show-item url` 直接给出该项的仓库 URL（本身就是浏览地址），
//!   `repos-root-url` 给出仓库根。
//!
//! 解析出的 `RemoteLinkInfo` 供前端「复制仓库地址 / 复制文件地址 / 浏览器打开」使用。

use std::path::Path;

use crate::model::*;
use crate::sysproc;

/// 从路径向上找最近的 `.git` / `.svn`，返回 `(kind, repo_root)`。
/// `path` 可以是文件也可以是可不存在的路径（改名 / 删除的变更行）。
fn detect_repo(path: &str) -> Option<(String, String)> {
    let p = Path::new(path);
    let is_file = match std::fs::metadata(p) {
        Ok(m) => m.is_file(),
        // 路径不存在（如已删除的变更行）：用后缀启发式把它当文件。
        Err(_) => p.extension().is_some(),
    };
    let mut cur = if is_file { p.parent().unwrap_or(p) } else { p };
    loop {
        if cur.join(".git").exists() {
            return Some(("git".into(), cur.to_string_lossy().to_string()));
        }
        if cur.join(".svn").exists() {
            return Some(("svn".into(), cur.to_string_lossy().to_string()));
        }
        cur = cur.parent()?;
    }
}

fn run(program: &str, args: &[String]) -> Result<String, String> {
    let out = sysproc::run(program, args)
        .map_err(|e| format!("无法执行 {program}：{e}"))?;
    if !out.status.success() {
        let err = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if err.is_empty() {
            format!("{program} 命令执行失败")
        } else {
            err
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn git(root: &str, rest: &[&str]) -> Result<String, String> {
    let mut args = vec![
        "-C".to_string(),
        root.to_string(),
        "-c".to_string(),
        "core.quotepath=false".to_string(),
    ];
    args.extend(rest.iter().map(|s| s.to_string()));
    run("git", &args)
}

/// 取远端 URL：优先 `origin`，否则取第一个远端。
fn git_remote_url(root: &str) -> Result<String, String> {
    if let Ok(url) = git(root, &["remote", "get-url", "origin"]) {
        if !url.trim().is_empty() {
            return Ok(url.trim().to_string());
        }
    }
    let remotes = git(root, &["remote"])?;
    let first = remotes
        .lines()
        .map(str::trim)
        .find(|s| !s.is_empty())
        .ok_or_else(|| "当前仓库没有配置远端（remote）".to_string())?;
    git(root, &["remote", "get-url", first]).map(|s| s.trim().to_string())
}

/// 把各种 git 远端写法规范化为浏览器可访问的 https 地址，去掉 `.git` 后缀与末尾斜杠。
/// 无法识别的写法原样返回（trim + 去 `.git`），交给托管平台自己处理。
pub fn normalize_remote(raw: &str) -> String {
    let mut s = raw.trim().trim_end_matches('/').to_string();
    if s.ends_with(".git") {
        s.truncate(s.len() - 4);
    }

    // scp 风格：git@github.com:owner/repo
    if let Some(rest) = s.strip_prefix("git@") {
        if let Some((host, path)) = rest.split_once(':') {
            return format!("https://{host}/{path}");
        }
    }
    // ssh 风格：ssh://git@github.com/owner/repo
    if let Some(rest) = s.strip_prefix("ssh://") {
        let rest = rest
            .split_once('@')
            .map(|(_, tail)| tail)
            .unwrap_or(rest);
        return format!("https://{rest}");
    }
    // git 协议：git://github.com/owner/repo
    if let Some(rest) = s.strip_prefix("git://") {
        return format!("https://{rest}");
    }
    // http(s) 原样保留。
    s
}

/// `path` 相对 `base` 的路径（正斜杠形式）；不在其下返回空串，相等返回空串。
fn rel_to_base(path: &str, base: &str) -> String {
    let p = path.replace('/', "\\");
    let b = base.replace('/', "\\");
    let p = p.trim_end_matches('\\');
    let b = b.trim_end_matches('\\');
    if p.eq_ignore_ascii_case(b) {
        return String::new();
    }
    let with = format!("{b}\\");
    match p.get(..with.len()) {
        Some(head) if head.eq_ignore_ascii_case(&with) => p[with.len()..].replace('\\', "/"),
        _ => String::new(),
    }
}

/// 按托管平台拼出文件 / 文件夹的浏览链接。参考各平台 URL 规则：
/// * GitHub / Gitea / 自建：`/-` 之前用 `/blob/<ref>/<path>` 与 `/tree/<ref>/<path>`；
/// * GitLab：`<repo>/-/blob/<ref>/<path>`；
/// * Bitbucket：`<repo>/src/<ref>/<path>`（文件与目录同路径）。
fn platform_link(repo_url: &str, branch: &str, rel: &str, is_dir: bool, provider: &str) -> String {
    if rel.is_empty() {
        return repo_url.to_string();
    }
    let ref_part = if branch.is_empty() { "HEAD" } else { branch };
    match provider {
        "gitlab" => format!(
            "{repo_url}/-/tree/{ref_part}/{rel}"
        )
        .replace("/-/tree/", if is_dir { "/-/tree/" } else { "/-/blob/" }),
        "bitbucket" => format!("{repo_url}/src/{ref_part}/{rel}"),
        _ => format!(
            "{repo_url}/{kind}/{ref_part}/{rel}",
            kind = if is_dir { "tree" } else { "blob" }
        ),
    }
}

fn provider_of(url: &str) -> &'static str {
    let lower = url.to_ascii_lowercase();
    if lower.contains("github.com") || lower.contains("gitee.com") {
        "github"
    } else if lower.contains("gitlab") {
        "gitlab"
    } else if lower.contains("bitbucket") {
        "bitbucket"
    } else {
        "generic"
    }
}

fn unavailable(message: String) -> RemoteLinkInfo {
    RemoteLinkInfo {
        available: false,
        repo_url: String::new(),
        target_url: String::new(),
        branch: String::new(),
        provider: String::new(),
        raw_remote: String::new(),
        message,
    }
}

/// 把一个本地路径解析为远程仓库浏览地址；任何失败都返回 `available = false` 的结果。
pub fn remote_link(path: &str, is_dir: bool) -> RemoteLinkInfo {
    let target = path.trim();
    if target.is_empty() {
        return RemoteLinkInfo {
            available: false,
            message: "路径为空".into(),
            ..unavailable(String::new())
        };
    }

    let Some((kind, repo_root)) = detect_repo(target) else {
        return unavailable("当前路径不在 git / svn 仓库中，无法获取远程地址。".into());
    };

    if kind == "svn" {
        let item_url = match run(
            "svn",
            &[
                "--non-interactive".into(),
                "info".into(),
                "--show-item".into(),
                "url".into(),
                target.to_string(),
            ],
        ) {
            Ok(u) if !u.trim().is_empty() => u.trim().to_string(),
            Ok(_) => return unavailable("svn 未返回该路径的仓库 URL。".into()),
            Err(e) => return unavailable(format!("读取 svn 远程地址失败：{e}")),
        };
        let root_url = run(
            "svn",
            &[
                "--non-interactive".into(),
                "info".into(),
                "--show-item".into(),
                "repos-root-url".into(),
                target.to_string(),
            ],
        )
        .unwrap_or_default();
        return RemoteLinkInfo {
            available: true,
            repo_url: root_url.trim().to_string(),
            target_url: item_url.clone(),
            branch: String::new(),
            provider: "svn".into(),
            raw_remote: item_url,
            message: String::new(),
        };
    }

    // ---- git ----
    let raw = match git_remote_url(&repo_root) {
        Ok(u) => u,
        Err(e) => return unavailable(format!("读取 git 远端地址失败：{e}")),
    };
    let repo_url = normalize_remote(&raw);
    if repo_url.is_empty() {
        return unavailable("远端地址不是可识别的 http(s) / ssh 链接，无法生成浏览地址。".into());
    }
    let branch = git(&repo_root, &["rev-parse", "--abbrev-ref", "HEAD"])
        .ok()
        .filter(|b| !b.is_empty() && b != "HEAD")
        .or_else(|| git(&repo_root, &["rev-parse", "--short", "HEAD"]).ok())
        .unwrap_or_default();
    let rel = rel_to_base(target, &repo_root);
    let provider = provider_of(&repo_url).to_string();
    let target_url = platform_link(&repo_url, &branch, &rel, is_dir, &provider);

    RemoteLinkInfo {
        available: true,
        repo_url: repo_url.clone(),
        target_url,
        branch,
        provider,
        raw_remote: raw,
        message: format!("来自远端 {repo_url}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalize_remote_covers_common_git_schemes() {
        assert_eq!(
            normalize_remote("git@github.com:vhxubo/Valise.git"),
            "https://github.com/vhxubo/Valise"
        );
        assert_eq!(
            normalize_remote("ssh://git@gitlab.com/group/proj.git"),
            "https://gitlab.com/group/proj"
        );
        assert_eq!(
            normalize_remote("git://github.com/vhxubo/Valise.git"),
            "https://github.com/vhxubo/Valise"
        );
        assert_eq!(
            normalize_remote("https://github.com/vhxubo/Valise.git"),
            "https://github.com/vhxubo/Valise"
        );
        assert_eq!(
            normalize_remote("  https://example.com/a/b.git/  "),
            "https://example.com/a/b"
        );
    }

    #[test]
    fn platform_links_match_host_rules() {
        assert_eq!(
            platform_link("https://github.com/o/r", "main", "src/a.rs", false, "github"),
            "https://github.com/o/r/blob/main/src/a.rs"
        );
        assert_eq!(
            platform_link("https://github.com/o/r", "main", "src", true, "github"),
            "https://github.com/o/r/tree/main/src"
        );
        assert_eq!(
            platform_link("https://gitlab.com/o/r", "dev", "src", true, "gitlab"),
            "https://gitlab.com/o/r/-/tree/dev/src"
        );
        assert_eq!(
            platform_link("https://gitlab.com/o/r", "dev", "a.rs", false, "gitlab"),
            "https://gitlab.com/o/r/-/blob/dev/a.rs"
        );
        assert_eq!(
            platform_link("https://bitbucket.org/o/r", "main", "a.rs", false, "bitbucket"),
            "https://bitbucket.org/o/r/src/main/a.rs"
        );
        // 仓库根：文件地址退回仓库主页。
        assert_eq!(
            platform_link("https://github.com/o/r", "main", "", false, "github"),
            "https://github.com/o/r"
        );
    }

    #[test]
    fn provider_detection_and_rel_path() {
        assert_eq!(provider_of("https://github.com/o/r"), "github");
        assert_eq!(provider_of("https://gitlab.example.com/o/r"), "gitlab");
        assert_eq!(provider_of("https://bitbucket.org/o/r"), "bitbucket");
        assert_eq!(provider_of("https://git.internal/o/r"), "generic");
        assert_eq!(
            rel_to_base("C:\\Work\\Repo\\src\\a.rs", "c:/work/repo"),
            "src/a.rs"
        );
        assert_eq!(rel_to_base("C:\\Work\\Repo", "C:\\Work\\Repo"), "");
    }

    #[test]
    fn remote_link_on_valise_repo_resolves_origin() {
        // 本仓库自身带 origin（https://github.com/vhxubo/Valise.git），可直接验证端到端解析。
        let manifest = concat!(env!("CARGO_MANIFEST_DIR"), "/Cargo.toml");
        let info = remote_link(manifest, false);
        if !info.available {
            eprintln!("跳过：测试环境无法解析仓库远端 — {}", info.message);
            return;
        }
        assert!(info.repo_url.contains("github.com"), "{:?}", info);
        assert!(!info.branch.is_empty());
        assert!(info.target_url.contains("/blob/"), "{:?}", info);
        assert!(info.target_url.ends_with("Cargo.toml"), "{:?}", info);
    }
}

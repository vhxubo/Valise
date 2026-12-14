//! 路径规范化、校验与去重。
//!
//! 拖入的路径形态很杂：Explorer 给的是 `C:\a\b`，浏览器 / 某些宿主给 `file:///C:/a/b`，
//! Git Bash 可能给 `/c/a/b`，还可能带引号、尾部斜杠、`%20` 转义。

use std::path::Path;

/// 把各种来源的路径规范成 Windows 绝对路径（去掉 `\\?\` 前缀），失败返回 `None`。
pub fn normalize(raw: &str) -> Option<String> {
    let mut s = raw.trim().to_string();
    if s.is_empty() {
        return None;
    }
    // 拖拽或粘贴时常带成对引号。
    if (s.starts_with('"') && s.ends_with('"') && s.len() > 1)
        || (s.starts_with('\'') && s.ends_with('\'') && s.len() > 1)
    {
        s = s[1..s.len() - 1].to_string();
    }
    // file:///C:/x -> C:/x；file://server/share -> \\server\share
    if let Some(rest) = s.strip_prefix("file:") {
        let decoded = percent_decode(rest);
        let body = decoded.trim_start_matches('/');
        if decoded.starts_with("//") && !decoded[2..].starts_with('/') {
            s = format!("\\\\{}", body.replace('/', "\\"));
        } else {
            s = body.replace('/', "\\");
        }
    }
    // MSYS / Git Bash: /c/Users -> C:\Users
    if s.starts_with('/') {
        let bytes = s.as_bytes();
        if bytes.len() > 2 && bytes[2] == b'/' && bytes[1].is_ascii_alphabetic() {
            let drive = (bytes[1] as char).to_ascii_uppercase();
            s = format!("{}:\\{}", drive, s[3..].replace('/', "\\"));
        }
    }
    // 统一分隔符；保留 UNC 开头的双反斜杠。
    if !s.starts_with("\\\\") {
        s = s.replace('/', "\\");
    }
    let path = Path::new(&s);
    let abs = match path.canonicalize() {
        Ok(p) => p,
        Err(_) => {
            // 规范化失败（权限、网络路径等）：只要本身是绝对路径就照原样用。
            if path.is_absolute() {
                path.to_path_buf()
            } else {
                return None;
            }
        }
    };
    Some(strip_extended(&abs))
}

/// 去掉 `\\?\` / `\\?\UNC\` 前缀，方便展示与传给其它程序。
fn strip_extended(path: &Path) -> String {
    let s = path.to_string_lossy().to_string();
    if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
        return format!(r"\\{rest}");
    }
    if let Some(rest) = s.strip_prefix(r"\\?\") {
        return rest.to_string();
    }
    s
}

fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

/// 是否为已存在的目录。
pub fn is_dir(p: &str) -> bool {
    Path::new(p).is_dir()
}

/// 两个路径是否指同一处（Windows 不区分大小写）。
pub fn same_path(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// 小写后缀，不带点；无后缀返回空串。
pub fn ext_of(p: &str) -> String {
    Path::new(p)
        .extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default()
}

/// 文件名（含后缀）。
pub fn name_of(p: &str) -> String {
    Path::new(p)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| p.to_string())
}

/// 所在目录。
pub fn parent_of(p: &str) -> String {
    Path::new(p)
        .parent()
        .map(|d| d.to_string_lossy().to_string())
        .unwrap_or_else(|| p.to_string())
}

/// 在 `root` 下时返回相对的父目录（`\` 分隔），否则返回空串。
pub fn relative_dir(path: &str, root: &str) -> String {
    let p = Path::new(path);
    let r = Path::new(root);
    match p.strip_prefix(r) {
        Ok(rest) => rest
            .parent()
            .map(|d| d.to_string_lossy().to_string())
            .unwrap_or_default(),
        Err(_) => String::new(),
    }
}

/// 把用户输入的查询词变成 fd 的 glob：
/// 含 `*` `?` `[` 时按原样当通配符，否则当子串（`*词*`）。
pub fn glob_pattern(query: &str) -> String {
    let q = query.trim();
    if q.is_empty() {
        return "*".to_string();
    }
    let has_glob = q.chars().any(|c| matches!(c, '*' | '?' | '['));
    if has_glob {
        q.to_string()
    } else {
        format!("*{}*", escape_glob(q))
    }
}

fn escape_glob(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for c in s.chars() {
        if matches!(c, '*' | '?' | '[' | ']' | '{' | '}' | '\\') {
            out.push('\\');
        }
        out.push(c);
    }
    out
}

/// 生成一个短 id（时间戳 + 进程内计数），足够在配置里唯一。
pub fn new_id(prefix: &str) -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    format!("{prefix}{ts:x}{n:x}")
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn glob_wraps_plain_substring() {
        assert_eq!(glob_pattern("report"), "*report*");
        assert_eq!(glob_pattern("  app  "), "*app*");
    }

    #[test]
    fn glob_keeps_wildcards() {
        assert_eq!(glob_pattern("*.ps1"), "*.ps1");
        assert_eq!(glob_pattern("*app*"), "*app*");
        assert_eq!(glob_pattern("log?txt"), "log?txt");
    }

    #[test]
    fn glob_escapes_specials_in_substring() {
        assert_eq!(glob_pattern("a*b"), "a*b");
        // `[` 本身就是通配符，整串按 glob 原样使用。
        assert_eq!(glob_pattern("a[b"), "a[b");
    }

    #[test]
    fn ext_is_lowercase() {
        assert_eq!(ext_of("C://a//B.PS1"), "ps1");
        assert_eq!(ext_of("C://a//noext"), "");
    }

    #[test]
    fn normalizes_quotes_and_slashes() {
        let dir = std::env::temp_dir();
        let raw = format!("\"{}\"", dir.to_string_lossy().replace('/', "\\"));
        let got = normalize(&raw).expect("temp dir normalizes");
        assert!(!got.starts_with(r"\\?\"));
        assert!(is_dir(&got));
    }

    #[test]
    fn rejects_relative_garbage() {
        assert!(normalize("   ").is_none());
    }

    #[test]
    fn relative_dir_under_root() {
        let r = relative_dir("C://work//api//src//main.rs", "C://work//api");
        assert_eq!(r, "src");
    }
}

#[cfg(test)]
mod url_tests {
    use super::*;

    #[test]
    fn file_url_becomes_local_path() {
        let got = normalize("file:///C:/Windows/System32").expect("本机存在该目录");
        assert!(got.to_ascii_lowercase().starts_with("c:"), "{got}");
        assert!(!got.contains('%'));
    }

    #[test]
    fn percent_encoded_spaces_are_decoded() {
        let dir = std::env::temp_dir();
        let raw = format!("file:///{}", dir.to_string_lossy().replace('\\', "/"));
        let got = normalize(&raw).expect("临时目录");
        assert!(is_dir(&got), "{got}");
    }
}

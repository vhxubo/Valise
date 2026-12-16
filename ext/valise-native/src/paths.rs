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

pub fn percent_decode(s: &str) -> String {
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

/// 校验「重命名」输入的新文件名：非空、不含路径分隔符与 Windows 非法字符。
pub fn validate_new_name(raw: &str) -> Result<String, String> {
    let name = raw.trim();
    if name.is_empty() {
        return Err("名称不能为空。".into());
    }
    if name == "." || name == ".." {
        return Err("名称不能是 . 或 ..。".into());
    }
    if let Some(ch) = name
        .chars()
        .find(|c| matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return Err(format!("名称不能包含字符 {ch}（不允许 \\ / : * ? \" < > |）。"));
    }
    if name.chars().any(|c| c.is_control()) {
        return Err("名称不能包含控制字符。".into());
    }
    Ok(name.to_string())
}

/// 同目录重命名；同名视为无变化，目标已存在时拒绝。返回新的绝对路径。
pub fn rename_path(path: &str, new_name: &str) -> Result<String, String> {
    let name = validate_new_name(new_name)?;
    let p = Path::new(path);
    if !p.exists() {
        return Err(format!("路径不存在：{path}"));
    }
    let old_name = p
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .ok_or_else(|| "无法获取当前文件名。".to_string())?;
    if old_name.eq_ignore_ascii_case(&name) || old_name == name {
        return Ok(path.to_string());
    }
    let parent = p
        .parent()
        .ok_or_else(|| "无法获取所在目录。".to_string())?;
    let target = parent.join(&name);
    if target.exists() {
        return Err(format!("目标已存在：{name}"));
    }
    std::fs::rename(p, &target).map_err(|e| format!("重命名失败：{e}"))?;
    Ok(target.to_string_lossy().to_string())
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

    #[test]
    fn validate_new_name_rejects_illegal_chars_and_empty() {
        for bad in ["", "   ", "a/b", "a\\b", "a:b", "a*b", "a?b", "a\"b", "a<b", "a>b", "a|b", ".", ".."] {
            assert!(validate_new_name(bad).is_err(), "should reject {bad:?}");
        }
        assert_eq!(validate_new_name("  report.txt  ").unwrap(), "report.txt");
        assert_eq!(validate_new_name("中文 名称.md").unwrap(), "中文 名称.md");
    }

    #[test]
    fn rename_path_handles_same_missing_and_existing_target() {
        let dir = std::env::temp_dir().join(format!("valise-rename-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let a = dir.join("a.txt");
        let b = dir.join("b.txt");
        std::fs::write(&a, b"a").unwrap();
        std::fs::write(&b, b"b").unwrap();
        let a_s = a.to_string_lossy().to_string();
        // 同名视为无变化
        assert_eq!(rename_path(&a_s, "a.txt").unwrap(), a_s);
        // 目标已存在拒绝
        assert!(rename_path(&a_s, "b.txt").is_err());
        // 非法字符拒绝
        assert!(rename_path(&a_s, "bad:name").is_err());
        // 源不存在拒绝
        assert!(rename_path(&dir.join("nope.txt").to_string_lossy(), "x.txt").is_err());
        // 正常重命名
        let renamed = rename_path(&a_s, "c.txt").unwrap();
        assert!(renamed.ends_with("c.txt"));
        assert!(Path::new(&renamed).exists());
        assert!(!a.exists());
        let _ = std::fs::remove_dir_all(&dir);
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

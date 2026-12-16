//! 右键「发送到 Agent」：把选中的文件 / 文件夹作为附件块加入桌面 Agent 的新任务输入框，
//! 由用户继续输入指示词，不自动发送。
//!
//! 当前接入（按优先级）：
//! * WorkBuddy（`workbuddy://`）
//! * WorkBuddy AI（`workbuddy-ai://`）
//!
//! 两者共用同一套任务深链：
//! `{scheme}://task?action=start&promptContentBlocks=<JSON>&cwd=<目录>`
//! 其中 `promptContentBlocks` 是 `resource_link` 内容块数组（`mentionType` 为 `file` / `folder`），
//! 渲染端会调用 `conversations.prepareInput` 把它们放进新会话输入框；`cwd` 预填工作目录。

use std::path::{Component, Path, PathBuf};

use serde_json::{json, Value};

use crate::model::*;
use crate::paths;
use crate::shell;
use crate::sysproc;

/// 一次最多加入多少项（与 WorkBuddy 渲染端 `promptContentBlocks` 的上限一致）。
pub const MAX_ATTACHMENTS: usize = 50;
/// 深链长度保护：Windows 协议拉起最终走命令行，过长会被截断。
const MAX_URL_LEN: usize = 12_000;

/// 内置 Agent 定义。顺序即右键子菜单顺序（WorkBuddy → WorkBuddy AI）。
struct AgentDef {
    id: &'static str,
    name: &'static str,
    scheme: &'static str,
    /// `%LOCALAPPDATA%\Programs` 下的默认安装目录名。
    install_dir: &'static str,
    /// 安装目录里的启动器 exe。
    exe_name: &'static str,
}

const BUILTIN_AGENTS: &[AgentDef] = &[
    AgentDef {
        id: "workbuddy",
        name: "WorkBuddy",
        scheme: "workbuddy",
        install_dir: "WorkBuddy",
        exe_name: "WorkBuddy.exe",
    },
    AgentDef {
        id: "workbuddy-ai",
        name: "WorkBuddy AI",
        scheme: "workbuddy-ai",
        install_dir: "WorkBuddyAI",
        exe_name: "WorkBuddyAI.exe",
    },
];

/// 一个待加入 Agent 的路径。
#[derive(Debug, Clone)]
pub struct AgentPath {
    pub path: String,
    pub is_dir: bool,
}

fn find_def(id: &str) -> Option<&'static AgentDef> {
    BUILTIN_AGENTS.iter().find(|a| a.id == id)
}

/// 列出内置 Agent（含本机是否可用）。
pub fn list() -> Vec<AgentInfo> {
    BUILTIN_AGENTS.iter().map(info_for).collect()
}

fn info_for(def: &AgentDef) -> AgentInfo {
    let exe = installed_exe(def);
    let registered = protocol_registered(def.scheme);
    let installed = exe.is_some() || registered;
    let detail = if let Some(path) = &exe {
        path.clone()
    } else if registered {
        format!("已注册 {}:// 协议", def.scheme)
    } else {
        format!("未检测到 {} 桌面端", def.name)
    };
    AgentInfo {
        id: def.id.into(),
        name: def.name.into(),
        scheme: def.scheme.into(),
        installed,
        detail,
    }
}

/// 默认安装目录下的启动器路径（存在才返回）。
fn installed_exe(def: &AgentDef) -> Option<String> {
    let base = std::env::var_os("LOCALAPPDATA")?;
    let exe = PathBuf::from(base)
        .join("Programs")
        .join(def.install_dir)
        .join(def.exe_name);
    exe.is_file().then(|| exe.to_string_lossy().to_string())
}

/// 当前用户 / 系统是否注册了某个 URL 协议（`HKCR\<scheme>` 的物理位置）。
#[cfg(windows)]
fn protocol_registered(scheme: &str) -> bool {
    use std::ffi::OsStr;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, RegCloseKey, RegOpenKeyExW,
    };

    let sub = format!("Software\\Classes\\{scheme}");
    let wide: Vec<u16> = OsStr::new(&sub)
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    for root in [HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE] {
        let mut key: HKEY = std::ptr::null_mut();
        let rc = unsafe { RegOpenKeyExW(root, wide.as_ptr(), 0, KEY_READ, &mut key) };
        if rc == 0 {
            unsafe {
                RegCloseKey(key);
            }
            return true;
        }
    }
    false
}

#[cfg(not(windows))]
fn protocol_registered(_scheme: &str) -> bool {
    false
}

/// 把选中的文件 / 文件夹加入指定 Agent 的输入框，并等待用户输入指示词。
pub fn send(agent_id: &str, raw_paths: &[String]) -> Result<ActionOutcome, String> {
    let def = find_def(agent_id).ok_or_else(|| format!("未知的 Agent：{agent_id}"))?;
    let info = info_for(def);
    if !info.installed {
        return Err(format!(
            "未检测到 {}。请先安装 {} 桌面端并启动一次。",
            def.name, def.name
        ));
    }
    let cleaned = clean_paths(raw_paths)?;
    let items: Vec<AgentPath> = cleaned
        .into_iter()
        .map(|path| AgentPath {
            is_dir: Path::new(&path).is_dir(),
            path,
        })
        .collect();
    let url = build_task_url(def.scheme, &items);
    if url.len() > MAX_URL_LEN {
        return Err(format!(
            "选中的项目过多或路径过长（深链 {} 字符），请减少选择后分批加入。",
            url.len()
        ));
    }
    launch(def, &url)?;
    let count = items.len();
    let message = if count == 1 {
        format!(
            "已把「{}」加入 {}，请输入指示词",
            paths::name_of(&items[0].path),
            def.name
        )
    } else {
        format!("已把 {count} 项加入 {}，请输入指示词", def.name)
    };
    Ok(ActionOutcome {
        ok: true,
        message,
        command: url,
    })
}

fn launch(def: &AgentDef, url: &str) -> Result<(), String> {
    let mut first_err: Option<String> = None;
    if protocol_registered(def.scheme) {
        match shell::open_url(url) {
            Ok(()) => return Ok(()),
            Err(err) => first_err = Some(err),
        }
    }
    if let Some(exe) = installed_exe(def) {
        sysproc::spawn_detached(&exe, &[url.to_string()])
            .map_err(|e| format!("启动 {} 失败：{e}", def.name))?;
        return Ok(());
    }
    Err(first_err.unwrap_or_else(|| {
        format!(
            "无法唤起 {}。请确认 {} 桌面端已安装并启动过一次。",
            def.name, def.name
        )
    }))
}

/// 去空白、去重（Windows 路径不区分大小写）、校验存在与数量上限。
fn clean_paths(raw: &[String]) -> Result<Vec<String>, String> {
    let mut out: Vec<String> = Vec::new();
    for p in raw {
        let p = p.trim();
        if p.is_empty() {
            continue;
        }
        if out.iter().any(|seen| seen.eq_ignore_ascii_case(p)) {
            continue;
        }
        out.push(p.to_string());
    }
    if out.is_empty() {
        return Err("没有要加入 Agent 的文件或文件夹。".into());
    }
    if out.len() > MAX_ATTACHMENTS {
        return Err(format!("一次最多加入 {MAX_ATTACHMENTS} 项到 Agent。"));
    }
    for p in &out {
        if !Path::new(p).exists() {
            return Err(format!("路径不存在：{p}"));
        }
    }
    Ok(out)
}

/// 生成任务深链 URL。
pub fn build_task_url(scheme: &str, items: &[AgentPath]) -> String {
    let blocks: Vec<Value> = items.iter().map(block_for).collect();
    let blocks_json = serde_json::to_string(&blocks).unwrap_or_else(|_| "[]".into());
    let mut url = format!(
        "{scheme}://task?action=start&promptContentBlocks={}",
        percent_encode(&blocks_json)
    );
    if let Some(cwd) = common_cwd(items) {
        url.push_str("&cwd=");
        url.push_str(&percent_encode(&cwd));
    }
    url
}

/// 单个路径 -> WorkBuddy 输入框可识别的 `resource_link` 内容块。
fn block_for(item: &AgentPath) -> Value {
    let name = paths::name_of(&item.path);
    let uri = file_uri(&item.path, item.is_dir);
    let meta_path = slash_path(&item.path);
    if item.is_dir {
        json!({
            "type": "resource_link",
            "uri": uri,
            "name": &name,
            "title": &name,
            "_meta": {
                "displayAsContext": false,
                "displayAsPhrase": true,
                "icon": "folder",
                "mentionType": "folder",
                "type": "folder",
                "filePath": &meta_path,
                "fileName": &name,
                "filename": &name,
                "displayText": &name
            }
        })
    } else {
        let ext = paths::ext_of(&item.path);
        json!({
            "type": "resource_link",
            "uri": uri,
            "name": &name,
            "title": &name,
            "_meta": {
                "displayAsContext": false,
                "displayAsPhrase": true,
                "icon": "file",
                "iconKind": "default",
                "extension": ext,
                "mentionType": "file",
                "type": "file",
                "filePath": &meta_path,
                "fileName": &name,
                "filename": &name,
                "displayText": &name
            }
        })
    }
}

/// 统一成 `/` 分隔、盘符大写的展示 / 匹配路径（去掉末尾 `/`，盘符根目录除外）。
fn slash_path(path: &str) -> String {
    let mut s = path.trim().replace('\\', "/");
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_lowercase() {
        let upper = (bytes[0] as char).to_ascii_uppercase();
        s.replace_range(0..1, &upper.to_string());
    }
    if s.len() > 3 {
        while s.ends_with('/') {
            s.pop();
        }
    }
    s
}

/// 文件 / 文件夹 -> `file:///…` URI（空格、中文等按 URL 段编码；目录带末尾 `/`）。
fn file_uri(path: &str, is_dir: bool) -> String {
    let s = slash_path(path);
    let mut out = if let Some(rest) = s.strip_prefix("//") {
        // UNC：\\server\share\a -> file://server/share/a
        let mut parts = rest.split('/').filter(|p| !p.is_empty());
        let host = parts.next().unwrap_or("");
        let encoded: Vec<String> = parts.map(percent_encode).collect();
        format!("file://{host}/{}", encoded.join("/"))
    } else {
        let bytes = s.as_bytes();
        if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
            let drive = &s[..2];
            let rest = s[2..].trim_start_matches('/');
            let encoded: Vec<String> = rest
                .split('/')
                .filter(|p| !p.is_empty())
                .map(percent_encode)
                .collect();
            if encoded.is_empty() {
                format!("file:///{drive}/")
            } else {
                format!("file:///{drive}/{}", encoded.join("/"))
            }
        } else if s.starts_with('/') {
            let encoded: Vec<String> = s
                .trim_start_matches('/')
                .split('/')
                .filter(|p| !p.is_empty())
                .map(percent_encode)
                .collect();
            format!("file:///{}", encoded.join("/"))
        } else {
            format!("file:///{}", percent_encode(&s))
        }
    };
    if is_dir && !out.ends_with('/') {
        out.push('/');
    }
    out
}

/// 选中项共用的工作目录：单项文件夹=该文件夹；否则取各项所在目录的最近公共祖先。
fn common_cwd(items: &[AgentPath]) -> Option<String> {
    let first_item = items.first()?;
    if items.len() == 1 {
        let dir = if first_item.is_dir {
            first_item.path.clone()
        } else {
            paths::parent_of(&first_item.path)
        };
        if dir.is_empty() || is_unsafe_cwd(&dir) {
            return None;
        }
        return Some(dir);
    }
    let anchors: Vec<PathBuf> = items
        .iter()
        .map(|item| {
            let p = PathBuf::from(&item.path);
            if item.is_dir {
                p
            } else {
                p.parent().map(Path::to_path_buf).unwrap_or(p)
            }
        })
        .collect();
    let first = anchors.first()?;
    let mut common: Vec<Component> = first.components().collect();
    for anchor in anchors.iter().skip(1) {
        let comps: Vec<Component> = anchor.components().collect();
        let n = common
            .iter()
            .zip(comps.iter())
            .take_while(|(a, b)| {
                a.as_os_str()
                    .to_string_lossy()
                    .to_lowercase()
                    == b.as_os_str().to_string_lossy().to_lowercase()
            })
            .count();
        common.truncate(n);
    }
    if common.is_empty() {
        return None;
    }
    let mut pb = PathBuf::new();
    for c in common {
        pb.push(c.as_os_str());
    }
    let out = pb.to_string_lossy().to_string();
    if out.is_empty() || is_unsafe_cwd(&out) {
        return None;
    }
    Some(out)
}

/// UNC / 设备路径会被 WorkBuddy 的深链校验忽略（`\\wsl$` / `\\wsl.localhost` 例外）。
fn is_unsafe_cwd(path: &str) -> bool {
    let n = path.trim().replace('/', "\\");
    if !n.starts_with("\\\\") {
        return false;
    }
    let lower = n.to_lowercase();
    !(lower.starts_with("\\\\wsl$\\") || lower.starts_with("\\\\wsl.localhost\\"))
}

/// URL 查询参数 / 路径段编码：只保留 RFC 3986 unreserved，其余按 UTF-8 字节 `%XX`。
fn percent_encode(s: &str) -> String {
    const HEX: &[u8; 16] = b"0123456789ABCDEF";
    let mut out = String::with_capacity(s.len() * 3);
    for &b in s.as_bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => {
                out.push('%');
                out.push(HEX[(b >> 4) as usize] as char);
                out.push(HEX[(b & 0x0f) as usize] as char);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn query_param(url: &str, key: &str) -> Option<String> {
        let query = url.split_once('?')?.1;
        for pair in query.split('&') {
            if let Some((k, v)) = pair.split_once('=')
                && k == key
            {
                return Some(v.to_string());
            }
        }
        None
    }

    #[test]
    fn percent_encodes_reserved_and_utf8() {
        assert_eq!(percent_encode("a b/张三.ts"), "a%20b%2F%E5%BC%A0%E4%B8%89.ts");
    }

    #[test]
    fn file_uri_handles_drive_and_folder_slash() {
        assert_eq!(
            file_uri(r"C:\Users\张三\a b.ts", false),
            "file:///C:/Users/%E5%BC%A0%E4%B8%89/a%20b.ts"
        );
        assert_eq!(file_uri(r"d:\proj\dir", true), "file:///D:/proj/dir/");
        assert_eq!(file_uri(r"D:\", true), "file:///D:/");
    }

    #[test]
    fn builds_task_url_with_file_and_folder_blocks() {
        let items = vec![
            AgentPath {
                path: r"C:\work\demo\a.ts".into(),
                is_dir: false,
            },
            AgentPath {
                path: r"C:\work\demo\sub".into(),
                is_dir: true,
            },
        ];
        let url = build_task_url("workbuddy", &items);
        assert!(
            url.starts_with("workbuddy://task?action=start&promptContentBlocks="),
            "{url}"
        );
        assert_eq!(query_param(&url, "action").as_deref(), Some("start"));
        let blocks_raw = query_param(&url, "promptContentBlocks").expect("blocks param");
        let decoded = paths::percent_decode(&blocks_raw);
        let blocks: Vec<Value> = serde_json::from_str(&decoded).expect("valid json");
        assert_eq!(blocks.len(), 2);

        assert_eq!(blocks[0]["type"], "resource_link");
        assert_eq!(blocks[0]["uri"], "file:///C:/work/demo/a.ts");
        assert_eq!(blocks[0]["name"], "a.ts");
        assert_eq!(blocks[0]["_meta"]["mentionType"], "file");
        assert_eq!(blocks[0]["_meta"]["icon"], "file");
        assert_eq!(blocks[0]["_meta"]["extension"], "ts");
        assert_eq!(blocks[0]["_meta"]["filePath"], "C:/work/demo/a.ts");
        assert_eq!(blocks[0]["_meta"]["displayText"], "a.ts");

        assert_eq!(blocks[1]["uri"], "file:///C:/work/demo/sub/");
        assert_eq!(blocks[1]["name"], "sub");
        assert_eq!(blocks[1]["_meta"]["mentionType"], "folder");
        assert_eq!(blocks[1]["_meta"]["icon"], "folder");
        assert_eq!(blocks[1]["_meta"]["filePath"], "C:/work/demo/sub");

        let cwd = paths::percent_decode(&query_param(&url, "cwd").expect("cwd param"));
        assert_eq!(cwd.to_lowercase(), r"c:\work\demo");
    }

    #[test]
    fn workbuddy_ai_uses_its_own_scheme() {
        let items = vec![AgentPath {
            path: r"C:\work\demo\a.ts".into(),
            is_dir: false,
        }];
        let url = build_task_url("workbuddy-ai", &items);
        assert!(url.starts_with("workbuddy-ai://task?action=start&"), "{url}");
        let cwd = paths::percent_decode(&query_param(&url, "cwd").expect("cwd param"));
        assert_eq!(cwd.to_lowercase(), r"c:\work\demo");
    }

    #[test]
    fn cwd_prefers_single_folder_and_common_parent() {
        let folder = vec![AgentPath {
            path: r"D:\proj\app".into(),
            is_dir: true,
        }];
        assert_eq!(common_cwd(&folder).as_deref(), Some(r"D:\proj\app"));

        let single_file = vec![AgentPath {
            path: r"D:\proj\app\a.ts".into(),
            is_dir: false,
        }];
        assert_eq!(common_cwd(&single_file).as_deref(), Some(r"D:\proj\app"));

        let siblings = vec![
            AgentPath {
                path: r"D:\proj\app\src\a.ts".into(),
                is_dir: false,
            },
            AgentPath {
                path: r"D:\proj\app\docs".into(),
                is_dir: true,
            },
        ];
        assert_eq!(
            common_cwd(&siblings).map(|p| p.to_lowercase()).as_deref(),
            Some(r"d:\proj\app")
        );

        let other_drive = vec![
            AgentPath {
                path: r"C:\a\a.ts".into(),
                is_dir: false,
            },
            AgentPath {
                path: r"D:\b\b.ts".into(),
                is_dir: false,
            },
        ];
        assert_eq!(common_cwd(&other_drive), None);
    }

    #[test]
    fn builtin_agents_put_workbuddy_first() {
        let list = list();
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].id, "workbuddy");
        assert_eq!(list[0].name, "WorkBuddy");
        assert_eq!(list[0].scheme, "workbuddy");
        assert_eq!(list[1].id, "workbuddy-ai");
        assert_eq!(list[1].name, "WorkBuddy AI");
        assert_eq!(list[1].scheme, "workbuddy-ai");
    }

    #[test]
    fn rejects_unknown_agent_and_missing_paths() {
        let err = send("nope", &[]).unwrap_err();
        assert!(err.contains("未知的 Agent"), "{err}");
        let err = send("workbuddy", &["   ".into()]).unwrap_err();
        // 未安装环境会先报未检测到；已安装环境会报没有要加入的项。
        assert!(err.contains("未检测到") || err.contains("没有要加入"), "{err}");
    }

    #[test]
    fn clean_paths_dedupes_and_validates() {
        let dir = std::env::temp_dir().to_string_lossy().to_string();
        let items = clean_paths(&[dir.clone(), "  ".into(), dir.to_uppercase()]).unwrap();
        assert_eq!(items.len(), 1);
        let err = clean_paths(&[r"C:\definitely-not-exists-valise-agent\x".into()]).unwrap_err();
        assert!(err.contains("路径不存在"), "{err}");
        let many: Vec<String> = (0..=MAX_ATTACHMENTS).map(|i| format!("p{i}")).collect();
        let err = clean_paths(&many).unwrap_err();
        assert!(err.contains("最多"), "{err}");
    }
}

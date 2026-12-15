//! winc 的「每次打开都是全新窗口」支持。
//!
//! 从本工具打开一个文件时，标签会越攒越多，原因有两层：
//!
//! 1. **进程间转发**：winc 已经在跑时，`winc <文件>` 只是把路径交给现有窗口，
//!    作为新标签插进去。加 `-n`（`--new-instance`）才会另起进程、得到新窗口。
//! 2. **会话恢复**：新进程启动时，如果 winc 配置里的 `editor.restoreFolder` 为真
//!    （默认就是真，「启动时重新打开上次的文件夹 / 文件及其标签」），它会把上次的
//!    标签一起恢复出来——于是「新窗口」里照样是旧标签 + 新文件。
//!
//! 所以「全新窗口」= `-n` + 把 `editor.restoreFolder` 关掉。后者只能改 winc 自己的
//! 用户配置 `%APPDATA%\winc\config.json`：这里只动这一个键，其它键原样保留，
//! 且原子写回；配置内容坏掉时宁可放弃修改，也不覆盖用户的设置。

use std::fs;
use std::path::{Path, PathBuf};

use serde_json::{Value, json};

/// winc 的用户配置文件：`%APPDATA%\winc\config.json`。
pub fn config_path() -> Option<PathBuf> {
    let base = std::env::var("APPDATA")
        .ok()
        .filter(|s| !s.trim().is_empty())?;
    Some(PathBuf::from(base).join("winc").join("config.json"))
}

/// 打开前调用：确保 winc 启动时不恢复上次的标签。
///
/// 返回 `Ok(true)` 表示这次真的改了配置；`Ok(false)` 表示本来就是关的。
/// 出错（找不到 APPDATA、配置是坏的 JSON、没权限写）只影响「窗口里会不会带回旧标签」，
/// 调用方应当忽略错误照常打开。
pub fn disable_session_restore() -> Result<bool, String> {
    let path = config_path().ok_or_else(|| "找不到 %APPDATA%，无法定位 winc 配置".to_string())?;
    ensure_fresh_config(&path)
}

/// 把指定配置文件里的 `editor.restoreFolder` 置为 `false`（幂等）。
///
/// 文件不存在时新建一份只含这个键的最小配置——winc 读配置时会与默认值合并，
/// 少写其它键不影响主题、字体等用户设置。
pub fn ensure_fresh_config(path: &Path) -> Result<bool, String> {
    let mut root: Value = if path.exists() {
        let text = fs::read_to_string(path).map_err(|e| format!("读取 winc 配置失败：{e}"))?;
        if text.trim().is_empty() {
            json!({})
        } else {
            serde_json::from_str(&text).map_err(|e| format!("winc 配置不是合法 JSON，跳过修改：{e}"))?
        }
    } else {
        json!({})
    };

    let obj = root
        .as_object_mut()
        .ok_or_else(|| "winc 配置根节点不是对象，跳过修改".to_string())?;
    let editor = obj.entry("editor").or_insert_with(|| json!({}));
    let editor = editor
        .as_object_mut()
        .ok_or_else(|| "winc 配置的 editor 字段不是对象，跳过修改".to_string())?;

    if editor.get("restoreFolder").and_then(Value::as_bool) == Some(false) {
        return Ok(false);
    }
    editor.insert("restoreFolder".into(), json!(false));

    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir).map_err(|e| format!("创建 winc 配置目录失败：{e}"))?;
    }
    let text = serde_json::to_string_pretty(&root).map_err(|e| format!("序列化 winc 配置失败：{e}"))?;
    let tmp = path.with_extension("json.valise-tmp");
    fs::write(&tmp, text).map_err(|e| format!("写入 winc 配置失败：{e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("保存 winc 配置失败：{e}"))?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("valise-winc-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn creates_minimal_config_when_missing() {
        let dir = temp_dir("missing");
        let path = dir.join("config.json");
        assert_eq!(ensure_fresh_config(&path).unwrap(), true);

        let text = fs::read_to_string(&path).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["editor"]["restoreFolder"], json!(false));
    }

    #[test]
    fn keeps_other_settings_and_is_idempotent() {
        let dir = temp_dir("keep");
        let path = dir.join("config.json");
        fs::write(
            &path,
            r#"{"editor":{"size":16,"restoreFolder":true},"theme":"auto"}"#,
        )
        .unwrap();

        assert_eq!(ensure_fresh_config(&path).unwrap(), true);
        let v: Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v["editor"]["restoreFolder"], json!(false));
        assert_eq!(v["editor"]["size"], json!(16));
        assert_eq!(v["theme"], json!("auto"));

        // 已经是关的：不再写盘，也不算修改。
        assert_eq!(ensure_fresh_config(&path).unwrap(), false);
    }

    #[test]
    fn leaves_broken_config_untouched() {
        let dir = temp_dir("broken");
        let path = dir.join("config.json");
        fs::write(&path, "{ not json").unwrap();
        assert!(ensure_fresh_config(&path).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "{ not json");
    }
}

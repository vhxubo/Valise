//! 文本替换：在当前搜索范围内把字面量 `query` 替换为 `replacement`。
//!
//! 命中文件由 `rg --files-with-matches` 按与文本搜索相同的过滤规则列出，
//! 再逐个按 UTF-8 读取并做字面量替换；保留原有 UTF-8 BOM 与换行风格。
//! 非 UTF-8 / 读写失败的文件跳过并记入告警，不影响其余文件。

use std::fs;
use std::time::Instant;

use crate::model::*;
use crate::paths;
use crate::search;

const UTF8_BOM: &[u8] = &[0xEF, 0xBB, 0xBF];

/// 按字面量替换范围内所有匹配。`dry_run = true` 只统计命中文件与次数，不写盘。
pub fn replace_text(
    settings: &Settings,
    roots: &[RootInfo],
    query: &str,
    replacement: &str,
    dry_run: bool,
) -> Result<ReplaceResult, String> {
    if query.is_empty() {
        return Err("要替换的文本不能为空。".into());
    }
    if query == replacement {
        return Err("替换内容与原内容相同，无需替换。".into());
    }
    let started = Instant::now();
    let (files, mut warnings) = search::list_match_files(settings, roots, query)?;

    let mut hits: Vec<ReplaceFileHit> = Vec::new();
    let mut files_changed = 0u32;
    let mut replacements = 0u32;

    for path in files {
        let name = paths::name_of(&path);
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => {
                warnings.push(format!("读取失败，已跳过 {name}：{e}"));
                continue;
            }
        };
        let (has_bom, body) = if bytes.starts_with(UTF8_BOM) {
            (true, &bytes[UTF8_BOM.len()..])
        } else {
            (false, &bytes[..])
        };
        let Ok(text) = std::str::from_utf8(body) else {
            warnings.push(format!("非 UTF-8 文件，已跳过：{name}"));
            continue;
        };
        let count = text.matches(query).count();
        if count == 0 {
            continue;
        }
        if !dry_run {
            let replaced = text.replace(query, replacement);
            let mut out = Vec::with_capacity(body.len() + replacement.len() * count);
            if has_bom {
                out.extend_from_slice(UTF8_BOM);
            }
            out.extend_from_slice(replaced.as_bytes());
            if let Err(e) = fs::write(&path, &out) {
                warnings.push(format!("写入失败，已跳过 {name}：{e}"));
                continue;
            }
            files_changed += 1;
        }
        replacements += count as u32;
        hits.push(ReplaceFileHit {
            path,
            name,
            count: count as u32,
        });
    }

    Ok(ReplaceResult {
        dry_run,
        files_changed,
        replacements,
        files: hits,
        warnings,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{RootInfo, Settings};
    use std::path::PathBuf;

    fn sandbox(tag: &str) -> (PathBuf, impl FnOnce()) {
        let base = std::env::temp_dir().join(format!(
            "valise-replace-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        fs::create_dir_all(base.join("sub")).unwrap();
        fs::create_dir_all(base.join("node_modules")).unwrap();
        fs::write(
            base.join("a.txt"),
            "needle one, needle two\n第二行 needle\n",
        )
        .unwrap();
        fs::write(base.join("sub").join("b.md"), "only needle here\n").unwrap();
        fs::write(base.join("plain.txt"), "nothing\n").unwrap();
        fs::write(base.join("node_modules").join("dep.js"), "needle hidden\n").unwrap();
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
    fn dry_run_counts_without_writing() {
        let (dir, done) = sandbox("dry");
        let settings = Settings::default();
        let r = replace_text(&settings, &roots(&dir), "needle", "thread", true).expect("rg 可用");
        assert!(r.dry_run);
        assert_eq!(r.files_changed, 0);
        assert_eq!(r.replacements, 4);
        assert_eq!(r.files.len(), 2);
        assert!(r.files.iter().all(|f| f.path.to_lowercase().contains("node_modules") == false));
        assert!(fs::read_to_string(dir.join("a.txt")).unwrap().contains("needle"));
        done();
    }

    #[test]
    fn apply_replaces_literal_text_and_keeps_dir_filters() {
        let (dir, done) = sandbox("apply");
        let settings = Settings::default();
        let r = replace_text(&settings, &roots(&dir), "needle", "线程", false).expect("rg 可用");
        assert!(!r.dry_run);
        assert_eq!(r.files_changed, 2);
        assert_eq!(r.replacements, 4);
        let a = fs::read_to_string(dir.join("a.txt")).unwrap();
        assert_eq!(a, "线程 one, 线程 two\n第二行 线程\n");
        let b = fs::read_to_string(dir.join("sub").join("b.md")).unwrap();
        assert_eq!(b, "only 线程 here\n");
        let hidden = fs::read_to_string(dir.join("node_modules").join("dep.js")).unwrap();
        assert_eq!(hidden, "needle hidden\n");
        done();
    }

    #[test]
    fn empty_replacement_deletes_matches_and_preserves_bom() {
        let (dir, done) = sandbox("delete");
        let mut bytes = UTF8_BOM.to_vec();
        bytes.extend_from_slice(b"abneedlecd\r\n");
        fs::write(dir.join("bom.txt"), &bytes).unwrap();
        let settings = Settings::default();
        let r = replace_text(&settings, &roots(&dir), "needle", "", false).expect("rg 可用");
        // 沙箱里另有 4 处 needle（a.txt 3 处 + sub/b.md 1 处），合计 5 处。
        assert_eq!(r.replacements, 5);
        let out = fs::read(dir.join("bom.txt")).unwrap();
        assert!(out.starts_with(UTF8_BOM));
        assert_eq!(&out[UTF8_BOM.len()..], b"abcd\r\n");
        done();
    }

    #[test]
    fn rejects_empty_query_and_noop_replacement() {
        let (dir, done) = sandbox("reject");
        let settings = Settings::default();
        let rs = roots(&dir);
        assert!(replace_text(&settings, &rs, "", "x", true).is_err());
        assert!(replace_text(&settings, &rs, "needle", "needle", false).is_err());
        done();
    }
}

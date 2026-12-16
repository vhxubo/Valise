//! 单文件预览：单击搜索结果后读取文件内容。
//!
//! * 文本文件：按 UTF-8 / UTF-16 BOM / 系统 ANSI 代码页解码，裁到行数 / 字节上限后交给只读编辑器；
//! * 图片：小图直接转成 `data:` URL（base64）供界面显示，过大的只给提示；
//! * 二进制 / 空文件 / 不存在：返回对应的 `kind` 与提示文案，界面展示占位说明。

use std::fs;
use std::io::Read;
use std::time::UNIX_EPOCH;

use crate::model::*;
use crate::paths;

/// 文本预览最多读取的字节数 / 最多显示的行数。
const MAX_TEXT_BYTES: usize = 256 * 1024;
const MAX_TEXT_LINES: usize = 2000;
/// 图片预览允许的最大字节数（转 base64 后约 1.33 倍）。
const MAX_IMAGE_BYTES: u64 = 4 * 1024 * 1024;
/// 判断二进制时检查的前缀字节数。
const BINARY_SNIFF_BYTES: usize = 8192;
/// 目录预览最多列出的条目数。
const MAX_DIR_ENTRIES: usize = 500;

/// 读取一个文件的预览信息。路径不存在 / 无权限不返回 Err，而是给出 `kind` 与 `message`，
/// 界面统一按占位状态展示。
pub fn preview(path: &str) -> FilePreview {
    let mut out = FilePreview {
        path: path.to_string(),
        name: paths::name_of(path),
        ext: paths::ext_of(path),
        size: 0,
        modified: 0,
        kind: "missing".into(),
        language: String::new(),
        text: String::new(),
        truncated: false,
        lines: 0,
        data_url: String::new(),
        message: String::new(),
        entries: Vec::new(),
    };

    let meta = match fs::metadata(path) {
        Ok(m) => m,
        Err(e) => {
            out.message = if e.kind() == std::io::ErrorKind::NotFound {
                "文件不存在或已被移动".into()
            } else {
                format!("无法读取文件信息：{e}")
            };
            return out;
        }
    };
    if meta.is_dir() {
        out.kind = "directory".into();
        out.message = "这是一个文件夹，无法预览".into();
        out.entries = list_dir_entries(path);
        return out;
    }
    out.size = meta.len();
    out.modified = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0);
    // 编辑器按后缀（或文件名，如 Dockerfile）识别语言。
    out.language = if out.ext.is_empty() {
        out.name.clone()
    } else {
        out.ext.clone()
    };

    if is_image_ext(&out.ext) {
        out.kind = "image".into();
        if out.size > MAX_IMAGE_BYTES {
            out.message = format!(
                "图片较大（{}），已跳过预览，可打开文件查看",
                format_size(out.size)
            );
            return out;
        }
        match fs::read(path) {
            Ok(bytes) => {
                out.data_url = format!(
                    "data:{};base64,{}",
                    image_mime(&out.ext),
                    base64_encode(&bytes)
                );
            }
            Err(e) => {
                out.message = format!("读取图片失败：{e}");
            }
        }
        return out;
    }

    let mut file = match fs::File::open(path) {
        Ok(f) => f,
        Err(e) => {
            out.kind = "missing".into();
            out.message = format!("无法打开文件：{e}");
            return out;
        }
    };
    let mut buf = Vec::new();
    if let Err(e) = file.by_ref().take(MAX_TEXT_BYTES as u64 + 1).read_to_end(&mut buf) {
        out.kind = "missing".into();
        out.message = format!("读取文件失败：{e}");
        return out;
    }
    let cut_by_size = buf.len() > MAX_TEXT_BYTES;
    if cut_by_size {
        buf.truncate(MAX_TEXT_BYTES);
    }

    let utf16 = is_utf16_bom(&buf);
    if !utf16 && looks_binary(&buf) {
        out.kind = "binary".into();
        out.message = "二进制文件，无法以文本形式预览".into();
        return out;
    }
    if buf.is_empty() {
        out.kind = "empty".into();
        out.message = "空文件".into();
        return out;
    }

    let decoded = decode_text(&buf, utf16, cut_by_size);
    let (text, cut_by_lines) = limit_lines(decoded, MAX_TEXT_LINES);
    out.lines = text.lines().count() as u32;
    out.text = text;
    out.truncated = cut_by_size || cut_by_lines;
    out.kind = "text".into();
    if cut_by_lines {
        out.message = format!("文件较长，仅显示前 {MAX_TEXT_LINES} 行");
    } else if cut_by_size {
        out.message = format!(
            "文件较大（{}），仅显示开头部分",
            format_size(out.size)
        );
    }
    out
}

/// 列出目录条目（目录优先 → 名称不区分大小写，最多 500 项）。
fn list_dir_entries(path: &str) -> Vec<DirEntry> {
    let mut entries: Vec<DirEntry> = Vec::new();
    let rd = match fs::read_dir(path) {
        Ok(rd) => rd,
        Err(_) => return entries,
    };
    for item in rd.flatten() {
        let p = item.path();
        let meta = match item.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_dir = meta.is_dir();
        let name = item.file_name().to_string_lossy().to_string();
        let modified = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs())
            .unwrap_or(0);
        entries.push(DirEntry {
            ext: if is_dir {
                String::new()
            } else {
                paths::ext_of(&name)
            },
            name,
            path: p.to_string_lossy().to_string(),
            is_dir,
            size: if is_dir { 0 } else { meta.len() },
            modified,
        });
    }
    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    entries.truncate(MAX_DIR_ENTRIES);
    entries
}

fn is_image_ext(ext: &str) -> bool {
    matches!(
        ext,
        "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp" | "ico"
    )
}

fn image_mime(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "bmp" => "image/bmp",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        _ => "application/octet-stream",
    }
}

fn is_utf16_bom(bytes: &[u8]) -> bool {
    bytes.len() >= 2
        && ((bytes[0] == 0xFF && bytes[1] == 0xFE) || (bytes[0] == 0xFE && bytes[1] == 0xFF))
}

/// 前缀里出现 NUL 就按二进制处理（UTF-16 已由 BOM 提前排除）。
fn looks_binary(bytes: &[u8]) -> bool {
    bytes.iter().take(BINARY_SNIFF_BYTES).any(|b| *b == 0)
}

/// 把原始字节解码成文本，并统一换行符为 `\n`。
fn decode_text(bytes: &[u8], utf16: bool, truncated: bool) -> String {
    if utf16 && bytes.len() >= 2 {
        let le = bytes[0] == 0xFF;
        let body = &bytes[2..];
        let units: Vec<u16> = body
            .chunks_exact(2)
            .map(|c| {
                if le {
                    u16::from_le_bytes([c[0], c[1]])
                } else {
                    u16::from_be_bytes([c[0], c[1]])
                }
            })
            .collect();
        return normalize_newlines(&String::from_utf16_lossy(&units));
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => normalize_newlines(s),
        // 截断恰好落在多字节字符中间：丢掉不完整的尾字节，保留前面合法的 UTF-8。
        Err(e) if truncated && e.error_len().is_none() => {
            let head = &bytes[..e.valid_up_to()];
            normalize_newlines(std::str::from_utf8(head).unwrap_or(""))
        }
        Err(_) => normalize_newlines(&decode_native(bytes, truncated)),
    }
}

fn normalize_newlines(text: &str) -> String {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    text.replace("\r\n", "\n").replace('\r', "\n")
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

/// 按系统 ANSI 代码页（`CP_ACP` = 0）解码非 UTF-8 文本（中文系统上即 GBK）。
#[cfg(windows)]
fn decode_native(bytes: &[u8], truncated: bool) -> String {
    // 截断时末尾可能只剩一个双字节字符的首字节，先去掉避免解出半个替换符。
    let mut bytes = bytes;
    if truncated && bytes.last().is_some_and(|b| *b >= 0x81) {
        bytes = &bytes[..bytes.len() - 1];
    }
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
fn decode_native(bytes: &[u8], _truncated: bool) -> String {
    String::from_utf8_lossy(bytes).to_string()
}

/// 只保留前 `max` 行（保留行尾换行符），返回是否发生了裁剪。
fn limit_lines(text: String, max: usize) -> (String, bool) {
    let mut count = 0usize;
    let mut out = String::new();
    for line in text.split_inclusive('\n') {
        if count >= max {
            return (out, true);
        }
        out.push_str(line);
        count += 1;
    }
    (out, false)
}

fn format_size(n: u64) -> String {
    if n < 1024 {
        format!("{n} B")
    } else if n < 1024 * 1024 {
        format!("{:.1} KB", n as f64 / 1024.0)
    } else if n < 1024 * 1024 * 1024 {
        format!("{:.1} MB", n as f64 / 1024.0 / 1024.0)
    } else {
        format!("{:.2} GB", n as f64 / 1024.0 / 1024.0 / 1024.0)
    }
}

/// 标准 base64（RFC 4648，带 `=` 填充）。
fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static SEQ: AtomicUsize = AtomicUsize::new(0);

    fn temp_dir() -> std::path::PathBuf {
        let n = SEQ.fetch_add(1, Ordering::SeqCst);
        let dir = std::env::temp_dir().join(format!(
            "valise-preview-test-{}-{}",
            std::process::id(),
            n
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn base64_matches_rfc4648_vectors() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"foob"), "Zm9vYg==");
        assert_eq!(base64_encode(b"fooba"), "Zm9vYmE=");
        assert_eq!(base64_encode(b"foobar"), "Zm9vYmFy");
        assert_eq!(base64_encode(&[0, 255, 128]), "AP+A");
    }

    #[test]
    fn directory_preview_lists_entries_dirs_first() {
        let dir = temp_dir();
        fs::create_dir(dir.join("zeta")).unwrap();
        fs::write(dir.join("Beta.txt"), b"x").unwrap();
        fs::write(dir.join("alpha.md"), b"y").unwrap();
        let p = preview(dir.to_str().unwrap());
        assert_eq!(p.kind, "directory");
        let names: Vec<&str> = p.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["zeta", "alpha.md", "Beta.txt"]);
        assert!(p.entries[0].is_dir);
        assert_eq!(p.entries[1].ext, "md");
        assert_eq!(p.entries[2].size, 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn text_preview_normalizes_newlines_and_reports_meta() {
        let dir = temp_dir();
        let file = dir.join("note.txt");
        fs::write(&file, "第一行\r\nsecond line\r\nthird").unwrap();
        let p = preview(file.to_str().unwrap());
        assert_eq!(p.kind, "text");
        assert_eq!(p.name, "note.txt");
        assert_eq!(p.ext, "txt");
        assert_eq!(p.language, "txt");
        assert_eq!(p.text, "第一行\nsecond line\nthird");
        assert_eq!(p.lines, 3);
        assert!(!p.truncated);
        assert_eq!(p.size, 29);
        assert!(p.modified > 0);
        assert!(p.message.is_empty());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn text_preview_truncates_by_lines_and_by_bytes() {
        let dir = temp_dir();
        let long = dir.join("long.txt");
        let body: String = (0..(MAX_TEXT_LINES + 50))
            .map(|i| format!("line {i}\n"))
            .collect();
        fs::write(&long, body).unwrap();
        let p = preview(long.to_str().unwrap());
        assert_eq!(p.kind, "text");
        assert!(p.truncated);
        assert_eq!(p.lines, MAX_TEXT_LINES as u32);
        assert!(p.message.contains("2000"));
        assert!(!p.text.contains(&format!("line {}\n", MAX_TEXT_LINES)));

        let big = dir.join("big.txt");
        fs::write(&big, "a".repeat(MAX_TEXT_BYTES + 10)).unwrap();
        let p = preview(big.to_str().unwrap());
        assert_eq!(p.kind, "text");
        assert!(p.truncated);
        assert_eq!(p.text.len(), MAX_TEXT_BYTES);
        assert!(p.message.contains("较大"));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn utf8_cut_mid_character_drops_partial_tail() {
        // "中" 是 3 字节；只给前 2 字节且标记为截断，应保留前面完整的 "a"，不出现替换符。
        let bytes = [b'a', 0xE4, 0xB8];
        assert_eq!(decode_text(&bytes, false, true), "a");
        // 未截断的非法 UTF-8 走 ANSI 回退，不会 panic。
        let _ = decode_text(&bytes, false, false);
    }

    #[test]
    fn utf16_bom_is_decoded() {
        let mut bytes = vec![0xFF, 0xFE];
        for u in "hi中".encode_utf16() {
            bytes.extend_from_slice(&u.to_le_bytes());
        }
        assert_eq!(decode_text(&bytes, true, false), "hi中");
    }

    #[test]
    fn binary_empty_missing_and_directory_states() {
        let dir = temp_dir();
        let bin = dir.join("data.bin");
        fs::write(&bin, [0u8, 1, 2, 3, 0, 255]).unwrap();
        let p = preview(bin.to_str().unwrap());
        assert_eq!(p.kind, "binary");
        assert!(p.message.contains("二进制"));

        let empty = dir.join("empty.txt");
        fs::write(&empty, b"").unwrap();
        let p = preview(empty.to_str().unwrap());
        assert_eq!(p.kind, "empty");

        let missing = dir.join("nope.txt");
        let p = preview(missing.to_str().unwrap());
        assert_eq!(p.kind, "missing");
        assert!(p.message.contains("不存在"));

        let p = preview(dir.to_str().unwrap());
        assert_eq!(p.kind, "directory");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn image_preview_builds_data_url() {
        let dir = temp_dir();
        let png = dir.join("dot.png");
        fs::write(&png, [0x89, b'P', b'N', b'G', 1, 2, 3]).unwrap();
        let p = preview(png.to_str().unwrap());
        assert_eq!(p.kind, "image");
        assert!(p.data_url.starts_with("data:image/png;base64,"));
        assert_eq!(
            p.data_url.strip_prefix("data:image/png;base64,").unwrap(),
            base64_encode(&[0x89, b'P', b'N', b'G', 1, 2, 3])
        );
        assert_eq!(p.size, 7);
        let _ = fs::remove_dir_all(&dir);
    }
}

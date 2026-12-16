//! 目录压缩：把目录里的所有内容打成 zip，包内不再套一层目录名。
//!
//! 例如压缩 `truck`，zip 里直接是 `a.txt`、`sub/b.txt`，而不是 `truck/a.txt`。
//! 目录条目会补一个结尾 `/` 保留空目录；符号链接跳过，避免目录环。

use std::fs::{self, File};
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

use crate::model::{ActionOutcome, ZipProgress};
use crate::paths;

/// 当前压缩任务的实时进度。压缩跑在后台线程、UI 轮询读取，故用 Mutex 包住。
static PROGRESS: Mutex<ZipProgress> = Mutex::new(ZipProgress {
    job_id: String::new(),
    phase: String::new(),
    done: 0,
    total: 0,
    current: String::new(),
    message: String::new(),
    ok: false,
});

fn set_progress(patch: impl FnOnce(&mut ZipProgress)) {
    if let Ok(mut p) = PROGRESS.lock() {
        patch(&mut p);
    }
}

/// 读取进度。`job_id` 与当前任务不符（或没有任务）时返回 `phase = ""`，UI 据此忽略。
pub fn progress(job_id: &str) -> ZipProgress {
    PROGRESS
        .lock()
        .map(|p| {
            if p.job_id == job_id {
                p.clone()
            } else {
                ZipProgress {
                    job_id: job_id.to_string(),
                    phase: String::new(),
                    done: 0,
                    total: 0,
                    current: String::new(),
                    message: String::new(),
                    ok: false,
                }
            }
        })
        .unwrap_or_else(|e| e.into_inner().clone())
}

/// 递归收集目录内容。`rel_dir` 为 zip 内的相对目录（用 `/` 分隔，空串表示根）。
/// 每项为（zip 内路径, 磁盘绝对路径, 是否目录），目录在前、同名不区分大小写排序。
fn collect(
    root: &Path,
    rel_dir: &str,
    out: &mut Vec<(String, PathBuf, bool)>,
) -> Result<(), String> {
    let fs_path = if rel_dir.is_empty() {
        root.to_path_buf()
    } else {
        root.join(rel_dir)
    };
    let rd = fs::read_dir(&fs_path).map_err(|e| format!("读取目录失败：{e}"))?;
    let mut items: Vec<(String, PathBuf, bool)> = Vec::new();
    for entry in rd.flatten() {
        let ft = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        // 符号链接（含 junction）不跟随，防止目录环和把链接指向的内容打进来。
        if ft.is_symlink() {
            continue;
        }
        items.push((entry.file_name().to_string_lossy().to_string(), entry.path(), ft.is_dir()));
    }
    items.sort_by(|a, b| {
        b.2.cmp(&a.2)
            .then_with(|| a.0.to_lowercase().cmp(&b.0.to_lowercase()))
    });
    for (name, abs, is_dir) in items {
        let rel = if rel_dir.is_empty() {
            name
        } else {
            format!("{rel_dir}/{name}")
        };
        if is_dir {
            out.push((format!("{rel}/"), abs, true));
            collect(root, &rel, out)?;
        } else {
            out.push((rel, abs, false));
        }
    }
    Ok(())
}

/// 把 `dir_path` 的内容压缩成 `zip_name`，zip 放在该目录的同级。
/// `zip_name` 只接受纯文件名；同名已存在时追加 `_2`、`_3` 避免覆盖。
/// `job_id` 用于 UI 轮询进度；压缩中实时更新进度，结束置为 `done` / `error`。
pub fn zip_directory(dir_path: &str, zip_name: &str, job_id: &str) -> Result<ActionOutcome, String> {
    set_progress(|p| {
        p.job_id = job_id.to_string();
        p.phase = "scan".into();
        p.done = 0;
        p.total = 0;
        p.current.clear();
        p.message.clear();
        p.ok = false;
    });
    let result = zip_inner(dir_path, zip_name);
    set_progress(|p| match &result {
        Ok(outcome) => {
            p.phase = "done".into();
            p.done = p.total;
            p.current.clear();
            p.message = outcome.message.clone();
            p.ok = true;
        }
        Err(err) => {
            p.phase = "error".into();
            p.current.clear();
            p.message = err.clone();
            p.ok = false;
        }
    });
    result
}

fn zip_inner(dir_path: &str, zip_name: &str) -> Result<ActionOutcome, String> {
    const BAD: &[char] = &['\\', '/', ':', '*', '?', '"', '<', '>', '|'];
    if zip_name.is_empty() || zip_name.contains(BAD) {
        return Err("压缩包文件名不合法".into());
    }
    if !paths::is_dir(dir_path) {
        return Err(format!("路径不是文件夹或不存在：{dir_path}"));
    }
    let src = Path::new(dir_path);
    let parent = src
        .parent()
        .ok_or_else(|| "无法确定文件夹的上级目录".to_string())?;

    // 同名冲突时加序号，避免覆盖上一次压缩的结果。
    let name_path = Path::new(zip_name);
    let stem = name_path
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "archive".into());
    let ext = name_path
        .extension()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "zip".into());
    let mut target = parent.join(zip_name);
    let mut n = 2u32;
    while target.exists() {
        target = parent.join(format!("{stem}_{n}.{ext}"));
        n += 1;
    }

    let mut entries = Vec::new();
    collect(src, "", &mut entries)?;

    let file = File::create(&target).map_err(|e| format!("创建压缩包失败：{e}"))?;
    let mut zip = ZipWriter::new(io::BufWriter::new(file));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .large_file(true);
    // 总数只算文件（目录条目不计入进度，避免计数跳动）。
    let total = entries.iter().filter(|(_, _, is_dir)| !is_dir).count() as u32;
    set_progress(|p| {
        p.phase = "zip".into();
        p.total = total;
    });
    let mut count = 0usize;
    for (rel, abs, is_dir) in &entries {
        // 若目标 zip 落在本目录内（理论上不会），跳过它自己。
        if abs == &target {
            continue;
        }
        if *is_dir {
            zip.add_directory(rel.as_str(), options)
                .map_err(|e| format!("写入目录条目失败：{e}"))?;
        } else {
            set_progress(|p| p.current = rel.clone());
            zip.start_file(rel.as_str(), options)
                .map_err(|e| format!("写入文件条目失败：{e}"))?;
            let mut f = File::open(abs)
                .map_err(|e| format!("读取文件失败：{}（{e}）", abs.display()))?;
            io::copy(&mut f, &mut zip).map_err(|e| format!("压缩文件失败：{e}"))?;
            count += 1;
            set_progress(|p| p.done = count as u32);
        }
    }
    zip.finish().map_err(|e| format!("完成压缩包失败：{e}"))?;

    let shown = target
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| zip_name.to_string());
    Ok(ActionOutcome {
        ok: true,
        message: format!("已压缩 {count} 个文件到 {shown}"),
        command: format!("zip -r \"{shown}\" \"{}/\".", paths::name_of(dir_path)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    use zip::ZipArchive;

    /// PROGRESS 是进程级单例，测试并行会互相覆盖 job_id，串行化。
    static TEST_LOCK: Mutex<()> = Mutex::new(());
    fn serial() -> std::sync::MutexGuard<'static, ()> {
        TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let p = std::env::temp_dir().join(format!("valise-zip-{tag}-{n}"));
        fs::create_dir_all(p.join("sub/empty")).unwrap();
        fs::write(p.join("a.txt"), b"hello").unwrap();
        fs::write(p.join("sub/b.txt"), b"world").unwrap();
        p
    }

    #[test]
    fn zip_contents_have_no_wrapper_dir() {
        let _guard = serial();
        let root = temp_dir("entries");
        let dir = root.join("truck");
        fs::create_dir_all(dir.join("sub/empty")).unwrap();
        fs::write(dir.join("a.txt"), b"hello").unwrap();
        fs::write(dir.join("sub/b.txt"), b"world").unwrap();
        let zip_path = root.join("truck_2026-12-16_14-38.zip");
        let r = zip_directory(
            dir.to_str().unwrap(),
            zip_path.file_name().unwrap().to_str().unwrap(),
            "job-entries",
        )
        .unwrap();
        assert!(r.ok);
        assert!(r.message.contains("2 个文件"));

        let mut archive = ZipArchive::new(File::open(&zip_path).unwrap()).unwrap();
        let names: Vec<String> = (0..archive.len())
            .map(|i| archive.by_index(i).unwrap().name().unwrap().to_string())
            .collect();
        assert!(names.contains(&"a.txt".to_string()), "{names:?}");
        assert!(names.contains(&"sub/".to_string()), "{names:?}");
        assert!(names.contains(&"sub/b.txt".to_string()), "{names:?}");
        assert!(names.contains(&"sub/empty/".to_string()), "{names:?}");
        assert!(!names.iter().any(|n| n.starts_with("truck/")), "{names:?}");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn name_collision_appends_suffix() {
        let _guard = serial();
        let root = temp_dir("collision");
        let dir = root.join("truck");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.txt"), b"x").unwrap();
        let name = "truck_2026-12-16_14-38.zip";
        let first = zip_directory(dir.to_str().unwrap(), name, "job-1").unwrap();
        let second = zip_directory(dir.to_str().unwrap(), name, "job-2").unwrap();
        assert!(first.message.contains(name));
        assert!(second.message.contains("truck_2026-12-16_14-38_2.zip"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn rejects_bad_name_and_non_dir() {
        let _guard = serial();
        let root = temp_dir("invalid");
        let dir = root.join("truck");
        fs::create_dir_all(&dir).unwrap();
        assert!(zip_directory(dir.to_str().unwrap(), "a/b.zip", "job-bad").is_err());
        assert!(zip_directory(root.join("missing").to_str().unwrap(), "x.zip", "job-missing").is_err());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn progress_reports_done_and_isolates_other_jobs() {
        let _guard = serial();
        let root = temp_dir("progress");
        let dir = root.join("truck");
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("a.txt"), b"x").unwrap();
        fs::write(dir.join("b.txt"), b"y").unwrap();

        zip_directory(dir.to_str().unwrap(), "truck.zip", "job-progress").unwrap();
        let p = progress("job-progress");
        assert_eq!(p.phase, "done");
        assert_eq!(p.done, 2);
        assert_eq!(p.total, 2);
        assert!(p.ok);
        assert!(p.message.contains("2 个文件"));

        // 其它 job_id / 无任务时返回空 phase，UI 据此忽略轮询结果。
        assert_eq!(progress("job-other").phase, "");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn error_marks_progress_failed() {
        let _guard = serial();
        let root = temp_dir("err");
        let err = zip_directory(root.join("missing").to_str().unwrap(), "x.zip", "job-err").unwrap_err();
        let p = progress("job-err");
        assert_eq!(p.phase, "error");
        assert!(!p.ok);
        assert_eq!(p.message, err);
        fs::remove_dir_all(root).unwrap();
    }
}

//! 配置读写与分组结构维护。
//!
//! 落盘位置固定为 `%LOCALAPPDATA%\Valise\config.json`；每次改动都
//! 「读 → 改 → 原子写回 → 返回新配置」，UI 拿到返回值直接刷新，避免两边状态漂移。

use std::fs;
use std::path::{Path, PathBuf};

use crate::model::*;
use crate::paths;

/// 配置目录：`%LOCALAPPDATA%\Valise`。
///
/// 旧名 `FolderQuickTool` 的配置在首次启动时复制过来（旧目录保留，不删不改）。
pub fn app_dir() -> PathBuf {
    let base = std::env::var("LOCALAPPDATA")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    let dir = base.join("Valise");
    migrate_legacy_config(&base, &dir);
    dir
}

/// 把旧名目录下的 `config.json` 复制到新目录（仅当新配置尚不存在）。
/// 先写到带 pid 的临时文件再改名，避免并发启动时读到写了一半的 JSON。
fn migrate_legacy_config(base: &Path, dir: &Path) {
    let new_cfg = dir.join("config.json");
    let old_cfg = base.join("FolderQuickTool").join("config.json");
    if new_cfg.exists() || !old_cfg.is_file() || fs::create_dir_all(dir).is_err() {
        return;
    }
    let tmp = dir.join(format!("config.migrate-{}.tmp", std::process::id()));
    if fs::copy(&old_cfg, &tmp).is_err() {
        return;
    }
    if fs::rename(&tmp, &new_cfg).is_err() || new_cfg.exists() {
        let _ = fs::remove_file(&tmp);
    }
}

/// 配置文件绝对路径。
pub fn config_path() -> PathBuf {
    app_dir().join("config.json")
}

/// 读取配置；不存在时写入一份默认配置。
pub fn load() -> Result<Config, String> {
    load_from(&config_path())
}

/// 原子写入配置（先写临时文件再改名，避免写一半断电留下坏 JSON）。
pub fn save(cfg: &Config) -> Result<(), String> {
    save_to(&config_path(), cfg)
}

/// 从指定文件读取（测试与便携安装用）。
pub fn load_from(path: &Path) -> Result<Config, String> {
    if !path.exists() {
        let mut cfg = Config::default();
        refresh(&mut cfg);
        save_to(path, &cfg)?;
        return Ok(cfg);
    }
    let text = fs::read_to_string(path)
        .map_err(|e| format!("读取配置失败 {}：{e}", path.display()))?;
    let mut cfg: Config = serde_json::from_str(&text)
        .map_err(|e| format!("解析配置失败（{}）：{e}", path.display()))?;
    refresh(&mut cfg);
    Ok(cfg)
}

/// 写入指定文件（同目录下 `.tmp` + rename）。
pub fn save_to(path: &Path, cfg: &Config) -> Result<(), String> {
    let dir = path.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(dir).map_err(|e| format!("创建配置目录失败：{e}"))?;
    let text = serde_json::to_string_pretty(cfg).map_err(|e| format!("序列化配置失败：{e}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, text).map_err(|e| format!("写入配置失败：{e}"))?;
    fs::rename(&tmp, path).map_err(|e| format!("保存配置失败：{e}"))?;
    Ok(())
}

/// 读 → 改 → 存，返回新配置。
fn mutate(f: impl FnOnce(&mut Config) -> Result<(), String>) -> Result<Config, String> {
    let mut cfg = load()?;
    f(&mut cfg)?;
    refresh(&mut cfg);
    save(&cfg)?;
    Ok(cfg)
}

/// 刷新运行期状态：补默认组、清理悬空引用、标记路径是否存在。
pub fn refresh(cfg: &mut Config) {
    if cfg.groups.is_empty() {
        cfg.groups.push(Group {
            id: "default".into(),
            name: "默认".into(),
            folders: Vec::new(),
        });
    }
    for g in &mut cfg.groups {
        if g.id.is_empty() {
            g.id = paths::new_id("g");
        }
        for f in &mut g.folders {
            if f.id.is_empty() {
                f.id = paths::new_id("f");
            }
            if f.name.trim().is_empty() {
                f.name = paths::name_of(&f.path);
            }
            f.exists = paths::is_dir(&f.path);
        }
    }
    // 生效分组：去掉已删除的，空了就回到「全部」语义（全部组）。
    let ids: Vec<String> = cfg.groups.iter().map(|g| g.id.clone()).collect();
    cfg.active_groups.retain(|id| ids.iter().any(|x| x == id));
    if cfg.active_groups.is_empty() {
        cfg.active_groups = ids;
    }
    // 自定义 Agent：补齐 id、规范调用方式与展示名。
    for a in &mut cfg.agents {
        a.id = a.id.trim().to_string();
        if a.id.is_empty() {
            a.id = paths::new_id("a");
        }
        a.name = a.name.trim().to_string();
        a.command = a.command.trim().to_string();
        a.args = a.args.trim().to_string();
        if a.name.is_empty() {
            a.name = if a.command.is_empty() {
                "未命名 Agent".into()
            } else {
                a.command.clone()
            };
        }
        a.kind = if a.kind.trim().eq_ignore_ascii_case("url") {
            "url".into()
        } else if a.kind.trim().eq_ignore_ascii_case("app") {
            "app".into()
        } else {
            "cli".into()
        };
    }
}

/// 绑定一批路径到指定分组（拖入 / 手动添加都走这里）。
pub fn add_folders(raw_paths: Vec<String>, group_id: &str) -> Result<AddOutcome, String> {
    add_folders_at(&config_path(), raw_paths, group_id)
}

/// 同 [`add_folders`]，但读写指定的配置文件（便于测试）。
pub fn add_folders_at(
    path: &Path,
    raw_paths: Vec<String>,
    group_id: &str,
) -> Result<AddOutcome, String> {
    let mut added = Vec::new();
    let mut duplicates = Vec::new();
    let mut invalid = Vec::new();
    let mut cfg = load_from(path)?;
    // 目标分组不存在就退回第一个组。
    let target_index = cfg
        .groups
        .iter()
        .position(|g| g.id == group_id)
        .unwrap_or(0);
    let group_name = cfg.groups[target_index].name.clone();

    for raw in raw_paths {
        let Some(path) = paths::normalize(&raw) else {
            invalid.push(raw);
            continue;
        };
        if !paths::is_dir(&path) {
            invalid.push(raw);
            continue;
        }
        let already = cfg.groups.iter().any(|g| {
            g.folders.iter().any(|f| paths::same_path(&f.path, &path))
        });
        if already {
            duplicates.push(path);
            continue;
        }
        cfg.groups[target_index].folders.push(FolderEntry {
            id: paths::new_id("f"),
            name: paths::name_of(&path),
            alias: String::new(),
            path: path.clone(),
            added_at: now_secs(),
            exists: true,
            repo_kind: String::new(),
            reason: String::new(),
            depth: 0,
            parent_rel: String::new(),
        });
        added.push(path);
    }

    // 新绑定的组默认纳入生效范围。
    let gid = cfg.groups[target_index].id.clone();
    if !cfg.active_groups.iter().any(|x| *x == gid) {
        cfg.active_groups.push(gid);
    }

    refresh(&mut cfg);
    if !added.is_empty() {
        save_to(path, &cfg)?;
    }
    Ok(AddOutcome {
        config: cfg,
        added,
        duplicates,
        invalid,
        group_name,
    })
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 把「加入文件夹」时发现的一批仓库节点绑定到指定分组（保留层级元数据）。
///
/// 与 [`add_folders`] 一样做规范化 / 校验 / 全局去重；额外带上 `repo_kind` / `depth` /
/// `parent_rel`，让左栏能层级展示。路径仍以真实目录为准，节点里带的层级信息不参与校验。
pub fn add_repos(nodes: Vec<RepoNode>, group_id: &str) -> Result<AddOutcome, String> {
    let mut added = Vec::new();
    let mut duplicates = Vec::new();
    let mut invalid = Vec::new();
    let mut cfg = load()?;
    let target_index = cfg
        .groups
        .iter()
        .position(|g| g.id == group_id)
        .unwrap_or(0);
    let group_name = cfg.groups[target_index].name.clone();

    for node in nodes {
        let Some(path) = paths::normalize(&node.path) else {
            invalid.push(node.path);
            continue;
        };
        if !paths::is_dir(&path) {
            invalid.push(node.path);
            continue;
        }
        let already = cfg.groups.iter().any(|g| {
            g.folders.iter().any(|f| paths::same_path(&f.path, &path))
        });
        if already {
            duplicates.push(path);
            continue;
        }
        cfg.groups[target_index].folders.push(FolderEntry {
            id: paths::new_id("f"),
            name: if node.name.trim().is_empty() {
                paths::name_of(&path)
            } else {
                node.name
            },
            alias: String::new(),
            path: path.clone(),
            added_at: now_secs(),
            exists: true,
            repo_kind: node.kind,
            reason: node.reason,
            depth: node.depth,
            parent_rel: node.rel,
        });
        added.push(path);
    }

    let gid = cfg.groups[target_index].id.clone();
    if !cfg.active_groups.iter().any(|x| *x == gid) {
        cfg.active_groups.push(gid);
    }

    refresh(&mut cfg);
    if !added.is_empty() {
        save(&cfg)?;
    }
    Ok(AddOutcome {
        config: cfg,
        added,
        duplicates,
        invalid,
        group_name,
    })
}

/// 删除一个固定文件夹。
pub fn remove_folder(folder_id: &str) -> Result<Config, String> {
    mutate(|cfg| {
        for g in &mut cfg.groups {
            g.folders.retain(|f| f.id != folder_id);
        }
        Ok(())
    })
}

/// 重命名固定文件夹（只改展示名，不动磁盘）。
pub fn rename_folder(folder_id: &str, name: &str) -> Result<Config, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("名称不能为空".into());
    }
    mutate(|cfg| {
        for g in &mut cfg.groups {
            for f in &mut g.folders {
                if f.id == folder_id {
                    f.name = name.to_string();
                }
            }
        }
        Ok(())
    })
}

/// 设置固定文件夹的侧栏别名（传空字符串清除）。只改展示别名，不动原名 / 磁盘。
pub fn set_folder_alias(folder_id: &str, alias: &str) -> Result<Config, String> {
    set_folder_alias_at(&config_path(), folder_id, alias)
}

/// 同 [`set_folder_alias`]，但读写指定的配置文件（便于测试）。
pub fn set_folder_alias_at(
    path: &Path,
    folder_id: &str,
    alias: &str,
) -> Result<Config, String> {
    let alias = alias.trim();
    let mut cfg = load_from(path)?;
    let mut found = false;
    for g in &mut cfg.groups {
        for f in &mut g.folders {
            if f.id == folder_id {
                f.alias = alias.to_string();
                found = true;
            }
        }
    }
    if !found {
        return Err("找不到该文件夹".into());
    }
    refresh(&mut cfg);
    save_to(path, &cfg)?;
    Ok(cfg)
}

/// 把固定文件夹移动到另一个分组。
pub fn move_folder(folder_id: &str, group_id: &str) -> Result<Config, String> {
    mutate(|cfg| {
        let mut moved: Option<FolderEntry> = None;
        for g in &mut cfg.groups {
            if let Some(pos) = g.folders.iter().position(|f| f.id == folder_id) {
                moved = Some(g.folders.remove(pos));
                break;
            }
        }
        let Some(entry) = moved else {
            return Err("找不到该文件夹".into());
        };
        let target = cfg
            .groups
            .iter_mut()
            .find(|g| g.id == group_id)
            .ok_or_else(|| "找不到目标分组".to_string())?;
        let dup = target
            .folders
            .iter()
            .any(|f| paths::same_path(&f.path, &entry.path));
        if dup {
            return Err(format!("「{}」已在该分组中", entry.name));
        }
        target.folders.push(entry);
        Ok(())
    })
}

/// 调整一个分组内固定文件夹的展示顺序。
///
/// `folder_ids` 必须恰好包含该组当前所有文件夹 id（各一次），避免排序接口顺带
/// 增删文件夹；顺序即新的展示顺序，随即落盘。
pub fn reorder_folders(group_id: &str, folder_ids: Vec<String>) -> Result<Config, String> {
    reorder_folders_at(&config_path(), group_id, folder_ids)
}

/// 同 [`reorder_folders`]，但读写指定的配置文件（便于测试）。
pub fn reorder_folders_at(
    path: &Path,
    group_id: &str,
    folder_ids: Vec<String>,
) -> Result<Config, String> {
    let mut cfg = load_from(path)?;
    {
        let group = cfg
            .groups
            .iter_mut()
            .find(|g| g.id == group_id)
            .ok_or_else(|| "找不到该分组".to_string())?;
        if folder_ids.len() != group.folders.len() {
            return Err("文件夹数量不匹配".into());
        }
        let mut seen = std::collections::HashSet::new();
        for id in &folder_ids {
            if !seen.insert(id) {
                return Err("文件夹 id 重复".into());
            }
            if !group.folders.iter().any(|f| &f.id == id) {
                return Err("文件夹不属于该分组".into());
            }
        }
        group.folders.sort_by_key(|f| {
            folder_ids
                .iter()
                .position(|id| id == &f.id)
                .unwrap_or(usize::MAX)
        });
    }
    refresh(&mut cfg);
    save_to(path, &cfg)?;
    Ok(cfg)
}

/// 新建分组。
pub fn create_group(name: &str) -> Result<Config, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("分组名不能为空".into());
    }
    mutate(|cfg| {
        if cfg.groups.iter().any(|g| g.name == name) {
            return Err(format!("分组「{name}」已存在"));
        }
        let id = paths::new_id("g");
        cfg.groups.push(Group {
            id: id.clone(),
            name: name.to_string(),
            folders: Vec::new(),
        });
        cfg.active_groups.push(id);
        Ok(())
    })
}

/// 重命名分组。
pub fn rename_group(group_id: &str, name: &str) -> Result<Config, String> {
    let name = name.trim();
    if name.is_empty() {
        return Err("分组名不能为空".into());
    }
    mutate(|cfg| {
        let g = cfg
            .groups
            .iter_mut()
            .find(|g| g.id == group_id)
            .ok_or_else(|| "找不到该分组".to_string())?;
        g.name = name.to_string();
        Ok(())
    })
}

/// 删除分组（组内文件夹一并移除）。
pub fn delete_group(group_id: &str) -> Result<Config, String> {
    mutate(|cfg| {
        if cfg.groups.len() <= 1 {
            return Err("至少保留一个分组".into());
        }
        cfg.groups.retain(|g| g.id != group_id);
        cfg.active_groups.retain(|id| id != group_id);
        Ok(())
    })
}

/// 设置生效分组（空数组表示全部）。
pub fn set_active_groups(ids: Vec<String>) -> Result<Config, String> {
    mutate(|cfg| {
        let all: Vec<String> = cfg.groups.iter().map(|g| g.id.clone()).collect();
        let mut next: Vec<String> = ids.into_iter().filter(|id| all.contains(id)).collect();
        next.sort();
        next.dedup();
        if next.is_empty() {
            next = all;
        }
        cfg.active_groups = next;
        Ok(())
    })
}

/// 覆盖写入设置。
pub fn update_settings(settings: Settings) -> Result<Config, String> {
    mutate(|cfg| {
        cfg.settings = settings;
        Ok(())
    })
}

/// 覆盖写入自定义菜单。
pub fn save_menus(menus: Vec<CustomMenu>) -> Result<Config, String> {
    mutate(|cfg| {
        for m in &menus {
            if m.label.trim().is_empty() {
                return Err("菜单名称不能为空".into());
            }
            if m.template.trim().is_empty() {
                return Err(format!("菜单「{}」的命令模板不能为空", m.label));
            }
        }
        cfg.menus = menus;
        Ok(())
    })
}

/// 覆盖写入自定义 Agent 列表。
pub fn save_agents(agents: Vec<CustomAgent>) -> Result<Config, String> {
    mutate(|cfg| {
        for a in &agents {
            if a.name.trim().is_empty() {
                return Err("Agent 名称不能为空".into());
            }
            if a.command.trim().is_empty() {
                return Err(format!("Agent「{}」的命令 / URL 模板不能为空", a.name));
            }
        }
        cfg.agents = agents;
        Ok(())
    })
}

/// 去掉被其它根目录包含的根。
///
/// 层级发现会把父级和它下面的嵌套项目一起绑进来（左栏要展示成树），但搜索时
/// 父目录已经覆盖了子目录，两者都当根会让同一批文件被 `fd` / `rg` 命中两遍。
/// 这里按路径前缀收一次，只保留最外层。
fn drop_nested_roots(roots: Vec<RootInfo>) -> Vec<RootInfo> {
    if roots.len() < 2 {
        return roots;
    }
    let lower: Vec<String> = roots.iter().map(|r| r.path.to_ascii_lowercase()).collect();
    roots
        .into_iter()
        .zip(lower.iter())
        .filter(|(_, p)| {
            !lower.iter().any(|other| {
                other != *p && Path::new(p.as_str()).starts_with(Path::new(other.as_str()))
            })
        })
        .map(|(r, _)| r)
        .collect()
}

/// 找出本次搜索要遍历的根目录。
///
/// `group_ids` 为空时用配置里的生效分组；两者都为空则用全部组。
pub fn collect_roots(cfg: &Config, group_ids: &[String]) -> Vec<RootInfo> {
    let wanted: Vec<String> = if group_ids.is_empty() {
        cfg.active_groups.clone()
    } else {
        group_ids.to_vec()
    };
    let use_all = wanted.is_empty();
    let mut roots = Vec::new();
    for g in &cfg.groups {
        if !use_all && !wanted.iter().any(|id| *id == g.id) {
            continue;
        }
        for f in &g.folders {
            roots.push(RootInfo {
                group_id: g.id.clone(),
                group_name: g.name.clone(),
                folder_name: f.name.clone(),
                path: f.path.clone(),
            });
        }
    }
    drop_nested_roots(roots)
}

/// 只收集被选中的固定文件夹（跨分组，按文件夹 id 精确匹配）。
///
/// 选中模式下搜索范围完全由 `folder_ids` 决定：忽略分组的生效状态，
/// 且不把选中文件夹所在的整个分组都搜进来。悬空 id（文件夹已被删除/移动后
/// 仍在旧选择里）会被自然跳过，避免搜到不存在的目录。
pub fn collect_selected_roots(cfg: &Config, folder_ids: &[String]) -> Vec<RootInfo> {
    let mut roots = Vec::new();
    for g in &cfg.groups {
        for f in &g.folders {
            if folder_ids.iter().any(|id| id == &f.id) {
                roots.push(RootInfo {
                    group_id: g.id.clone(),
                    group_name: g.name.clone(),
                    folder_name: f.name.clone(),
                    path: f.path.clone(),
                });
            }
        }
    }
    drop_nested_roots(roots)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn add_folders_dedupes_and_rejects_non_dirs() {
        let base = std::env::temp_dir().join(format!(
            "valise-cfg-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let alpha = base.join("alpha");
        let beta = base.join("beta");
        std::fs::create_dir_all(&alpha).unwrap();
        std::fs::create_dir_all(&beta).unwrap();
        let note = base.join("note.txt");
        std::fs::write(&note, "x").unwrap();

        let cfg = base.join("cfg").join("config.json");
        let s = |p: &PathBuf| p.to_string_lossy().to_string();
        let out = add_folders_at(
            &cfg,
            vec![s(&alpha), s(&alpha), s(&beta), s(&note), s(&base.join("missing"))],
            "default",
        )
        .expect("绑定成功");

        assert_eq!(out.added.len(), 2, "{:?}", out.added);
        assert_eq!(out.duplicates.len(), 1, "{:?}", out.duplicates);
        assert_eq!(out.invalid.len(), 2, "{:?}", out.invalid);
        assert_eq!(out.group_name, "默认");

        // 立即落盘，重新读回结构一致
        let reread = load_from(&cfg).expect("能读回");
        assert_eq!(reread.groups[0].folders.len(), 2);
        assert!(reread.active_groups.contains(&"default".to_string()));

        // 再绑一次：全部是重复
        let again = add_folders_at(&cfg, vec![s(&alpha)], "default").expect("绑定成功");
        assert_eq!(again.added.len(), 0);
        assert_eq!(again.duplicates.len(), 1);

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn default_config_has_default_group() {
        let cfg = Config::default();
        assert_eq!(cfg.groups.len(), 1);
        assert_eq!(cfg.groups[0].name, "默认");
        assert_eq!(cfg.active_groups, vec!["default".to_string()]);
        assert!(cfg.settings.exclude_dirs.iter().any(|d| d == "node_modules"));
    }

    #[test]
    fn folder_alias_persists_and_can_be_cleared() {
        let base = std::env::temp_dir().join(format!(
            "valise-alias-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let dir = base.join("demo");
        std::fs::create_dir_all(&dir).unwrap();
        let cfg_path = base.join("config.json");
        add_folders_at(&cfg_path, vec![dir.to_string_lossy().to_string()], "default")
            .expect("绑定成功");
        let id = load_from(&cfg_path).unwrap().groups[0].folders[0]
            .id
            .clone();

        let cfg = set_folder_alias_at(&cfg_path, &id, "  核心库  ").expect("设置别名成功");
        let folder = &cfg.groups[0].folders[0];
        assert_eq!(folder.alias, "核心库");
        assert_eq!(folder.name, "demo");
        let reread = load_from(&cfg_path).unwrap();
        assert_eq!(reread.groups[0].folders[0].alias, "核心库");

        let cleared = set_folder_alias_at(&cfg_path, &id, "  ").expect("清除别名成功");
        assert_eq!(cleared.groups[0].folders[0].alias, "");
        let reread = load_from(&cfg_path).unwrap();
        assert_eq!(reread.groups[0].folders[0].alias, "");

        assert!(set_folder_alias_at(&cfg_path, "missing", "x").is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn collect_roots_filters_by_group() {
        let mut cfg = Config::default();
        cfg.groups.push(Group {
            id: "g2".into(),
            name: "脚本工具".into(),
            folders: vec![FolderEntry {
                id: "f2".into(),
                name: "scripts".into(),
                alias: String::new(),
                path: std::env::temp_dir().to_string_lossy().to_string(),
                added_at: 0,
                exists: true,
                repo_kind: String::new(),
                reason: String::new(),
                depth: 0,
                parent_rel: String::new(),
            }],
        });
        let only_g2 = collect_roots(&cfg, &["g2".to_string()]);
        assert_eq!(only_g2.len(), 1);
        assert_eq!(only_g2[0].group_name, "脚本工具");
    }

    #[test]
    fn collect_selected_roots_picks_only_chosen_folders_across_groups() {
        let mut cfg = Config::default();
        let fe = |id: &str, name: &str, path: &str| FolderEntry {
            id: id.into(),
            name: name.into(),
            alias: String::new(),
            path: path.into(),
            added_at: 0,
            exists: true,
            repo_kind: String::new(),
            reason: String::new(),
            depth: 0,
            parent_rel: String::new(),
        };
        cfg.groups[0].folders = vec![fe("a", "A", "C:/a"), fe("b", "B", "C:/b")];
        cfg.groups.push(Group {
            id: "g2".into(),
            name: "第二组".into(),
            folders: vec![fe("c", "C", "C:/c")],
        });

        // 跨组选中 a + c；b 与未生效组里的其它文件夹都不会进范围。
        let roots = collect_selected_roots(&cfg, &["a".to_string(), "c".to_string()]);
        assert_eq!(roots.len(), 2);
        assert!(roots.iter().any(|r| r.folder_name == "A" && r.group_name == "默认"));
        assert!(roots.iter().any(|r| r.folder_name == "C" && r.group_name == "第二组"));

        // 悬空 id（已被删除的文件夹）被忽略，不产生根目录。
        let dangling = collect_selected_roots(&cfg, &["a".to_string(), "gone".to_string()]);
        assert_eq!(dangling.len(), 1);
        assert_eq!(dangling[0].folder_name, "A");

        // 空选择返回空，交给调用方回退到按组搜索。
        assert!(collect_selected_roots(&cfg, &[]).is_empty());
    }

    #[test]
    fn nested_roots_are_collapsed_to_the_outermost() {
        let mut cfg = Config::default();
        let fe = |id: &str, name: &str, path: &str| FolderEntry {
            id: id.into(),
            name: name.into(),
            alias: String::new(),
            path: path.into(),
            added_at: 0,
            exists: true,
            repo_kind: "git".into(),
            reason: "git 仓库".into(),
            depth: 0,
            parent_rel: String::new(),
        };
        // 父级 api 与嵌套的 api\nested 同时绑定：搜索时只保留 api。
        cfg.groups[0].folders = vec![
            fe("p", "api", r"C:\work\api"),
            fe("c", "nested", r"C:\work\api\nested"),
            fe("s", "sibling", r"C:\work\api2"),
        ];

        let roots = collect_roots(&cfg, &["default".to_string()]);
        assert_eq!(roots.len(), 2, "{:?}", roots.iter().map(|r| &r.folder_name).collect::<Vec<_>>());
        assert!(roots.iter().any(|r| r.folder_name == "api"));
        // 只是名字前缀相同、并不在目录内的兄弟目录必须保留。
        assert!(roots.iter().any(|r| r.folder_name == "sibling"));
    }

    #[test]
    fn reorder_folders_persists_new_order_and_rejects_bad_input() {
        let base = std::env::temp_dir().join(format!(
            "valise-reorder-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        let dirs: Vec<PathBuf> = ["a", "b", "c"].iter().map(|n| base.join(n)).collect();
        for d in &dirs {
            std::fs::create_dir_all(d).unwrap();
        }
        let cfg_path = base.join("config.json");
        let s = |p: &PathBuf| p.to_string_lossy().to_string();
        add_folders_at(
            &cfg_path,
            dirs.iter().map(s).collect(),
            "default",
        )
        .expect("绑定成功");

        let ids: Vec<String> = load_from(&cfg_path).unwrap().groups[0]
            .folders
            .iter()
            .map(|f| f.id.clone())
            .collect();
        assert_eq!(ids.len(), 3);

        // 新顺序：c → a → b，并立即落盘。
        let wanted = vec![ids[2].clone(), ids[0].clone(), ids[1].clone()];
        let cfg = reorder_folders_at(&cfg_path, "default", wanted.clone()).expect("排序成功");
        let actual: Vec<String> = cfg.groups[0].folders.iter().map(|f| f.id.clone()).collect();
        assert_eq!(actual, wanted);
        let reread: Vec<String> = load_from(&cfg_path).unwrap().groups[0]
            .folders
            .iter()
            .map(|f| f.id.clone())
            .collect();
        assert_eq!(reread, wanted);

        // 数量不符 / 重复 id / 不属于该组的 id 全部拒绝，且不改动配置。
        assert!(reorder_folders_at(&cfg_path, "default", vec![ids[0].clone()]).is_err());
        assert!(reorder_folders_at(
            &cfg_path,
            "default",
            vec![ids[0].clone(), ids[0].clone(), ids[1].clone()]
        )
        .is_err());
        assert!(reorder_folders_at(
            &cfg_path,
            "default",
            vec!["gone".into(), ids[0].clone(), ids[1].clone()]
        )
        .is_err());
        let unchanged: Vec<String> = load_from(&cfg_path).unwrap().groups[0]
            .folders
            .iter()
            .map(|f| f.id.clone())
            .collect();
        assert_eq!(unchanged, wanted);

        let _ = std::fs::remove_dir_all(&base);
    }
}

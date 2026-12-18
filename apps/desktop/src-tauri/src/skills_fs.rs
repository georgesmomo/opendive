//! Skills on disk.
//!
//! - user skills:     `<app config dir>/skills/<id>/SKILL.md` (+ resources)
//! - built-in skills: the repo-root `skills/` folder, bundled as the Tauri
//!   resource `skills/` (in dev builds read straight from the repo).
//!
//! Safety rules (skills are untrusted content):
//! - ids are restricted to `[a-z0-9-]+` (1..64 chars);
//! - relative paths may not be absolute, contain `..`, or go through symlinks;
//! - imports reject zip-slip entries and symlinks, enforce size/count limits,
//!   keep only text files and a short allow-list of inert resource types, and
//!   are written without execute permission. Nothing is ever executed.

use crate::error::{CmdError, CmdResult, blocking};
use serde::Serialize;
use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;
use tauri::State;

pub const SKILL_FILE: &str = "SKILL.md";
pub const MAX_SKILL_MD: usize = 256 * 1024;
pub const MAX_RESOURCE_READ: u64 = 2 * 1024 * 1024;
pub const MAX_FILE: u64 = 5 * 1024 * 1024;
pub const MAX_TOTAL: u64 = 50 * 1024 * 1024;
pub const MAX_FILES: usize = 2000;
pub const MAX_DOWNLOAD: u64 = 50 * 1024 * 1024;
const MAX_DEPTH: usize = 8;

/// Inert binary resources a skill may ship (images, PDFs). Everything else must be UTF-8 text.
const BINARY_RESOURCE_EXT: &[&str] = &["png", "jpg", "jpeg", "gif", "webp", "pdf", "ico", "bmp"];
/// Never stored, even if they happen to be text.
const BLOCKED_EXT: &[&str] = &[
    "exe",
    "dll",
    "so",
    "dylib",
    "bat",
    "cmd",
    "com",
    "ps1",
    "psm1",
    "vbs",
    "vbe",
    "js",
    "mjs",
    "cjs",
    "jse",
    "wsf",
    "wsh",
    "msi",
    "msp",
    "scr",
    "jar",
    "app",
    "sh",
    "bash",
    "zsh",
    "fish",
    "command",
    "py",
    "pyw",
    "rb",
    "pl",
    "php",
    "lnk",
    "desktop",
    "applescript",
    "scpt",
    "reg",
    "hta",
    "cpl",
    "deb",
    "rpm",
    "appimage",
    "dmg",
    "pkg",
];

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SkillFileEntry {
    pub id: String,
    pub path: String,
    pub skill_md: String,
    pub resources: Vec<String>,
    pub source: &'static str,
}

pub struct SkillsFs {
    pub user_dir: PathBuf,
    pub builtin_dir: Option<PathBuf>,
}

pub type SkillsState = Arc<SkillsFs>;

// ───────────────────────────── validation ─────────────────────────────

pub fn validate_id(id: &str) -> CmdResult<()> {
    let ok = !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    if ok {
        Ok(())
    } else {
        Err(CmdError::invalid(format!(
            "invalid skill id {id:?}: use [a-z0-9-], 1..64 chars"
        )))
    }
}

/// Turn any folder name into a valid id (`My Skill_v2` -> `my-skill-v2`).
pub fn sanitize_id(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        let c = c.to_ascii_lowercase();
        if c.is_ascii_lowercase() || c.is_ascii_digit() {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let out: String = out.trim_matches('-').chars().take(64).collect();
    let out = out.trim_end_matches('-').to_string();
    if out.is_empty() { "skill".into() } else { out }
}

/// A safe relative path: only normal components, no `..`, not absolute, no NUL/backslash tricks.
pub fn safe_rel_path(rel: &str) -> CmdResult<PathBuf> {
    let bad = || CmdError::invalid(format!("unsafe relative path {rel:?}"));
    if rel.is_empty()
        || rel.len() > 512
        || rel.contains('\0')
        || rel.contains('\\')
        || rel.contains(':')
    {
        return Err(bad());
    }
    let p = Path::new(rel);
    let mut out = PathBuf::new();
    for c in p.components() {
        match c {
            Component::Normal(s) => out.push(s),
            Component::CurDir => {}
            _ => return Err(bad()),
        }
    }
    if out.as_os_str().is_empty() {
        return Err(bad());
    }
    Ok(out)
}

fn ext_of(p: &Path) -> String {
    p.extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
}

/// Decide whether an imported file is kept. Returns false for blocked or binary non-resource files.
fn keep_file(rel: &Path, bytes: &[u8]) -> bool {
    let ext = ext_of(rel);
    if BLOCKED_EXT.contains(&ext.as_str()) {
        return false;
    }
    if rel
        .components()
        .any(|c| c.as_os_str().to_str().is_some_and(|s| s.starts_with('.')))
    {
        return false; // dotfiles / .git etc.
    }
    if BINARY_RESOURCE_EXT.contains(&ext.as_str()) {
        return true;
    }
    // Text only; refuse shebang scripts whatever their name.
    std::str::from_utf8(bytes).is_ok() && !bytes.starts_with(b"#!")
}

// ───────────────────────────── listing / CRUD ─────────────────────────────

fn list_resources(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    fn walk(base: &Path, dir: &Path, depth: usize, out: &mut Vec<String>) {
        if depth > MAX_DEPTH || out.len() >= MAX_FILES {
            return;
        }
        let Ok(rd) = std::fs::read_dir(dir) else {
            return;
        };
        let mut entries: Vec<_> = rd.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let Ok(ft) = e.file_type() else { continue };
            let p = e.path();
            if ft.is_dir() {
                walk(base, &p, depth + 1, out);
            } else if ft.is_file()
                && let Ok(rel) = p.strip_prefix(base)
            {
                let rel = rel.to_string_lossy().replace('\\', "/");
                if rel != SKILL_FILE {
                    out.push(rel);
                }
            }
        }
    }
    walk(dir, dir, 0, &mut out);
    out
}

fn read_entry(dir: &Path, id: &str, source: &'static str) -> Option<SkillFileEntry> {
    let md_path = dir.join(SKILL_FILE);
    let meta = std::fs::symlink_metadata(&md_path).ok()?;
    if !meta.is_file() || meta.len() as usize > MAX_SKILL_MD {
        return None;
    }
    let skill_md = std::fs::read_to_string(&md_path).ok()?;
    Some(SkillFileEntry {
        id: id.to_string(),
        path: dir.to_string_lossy().into_owned(),
        skill_md,
        resources: list_resources(dir),
        source,
    })
}

fn list_dir(root: &Path, source: &'static str) -> Vec<SkillFileEntry> {
    let Ok(rd) = std::fs::read_dir(root) else {
        return vec![];
    };
    let mut out: Vec<_> = rd
        .flatten()
        .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
        .filter_map(|e| {
            let id = e.file_name().to_str()?.to_string();
            validate_id(&id).ok()?;
            read_entry(&e.path(), &id, source)
        })
        .collect();
    out.sort_by(|a, b| a.id.cmp(&b.id));
    out
}

/// Write a file atomically (temp + rename), never executable.
fn write_file_atomic(path: &Path, bytes: &[u8]) -> CmdResult<()> {
    let dir = path
        .parent()
        .ok_or_else(|| CmdError::internal("no parent dir"))?;
    std::fs::create_dir_all(dir)?;
    let tmp = dir.join(format!(
        ".{}.tmp",
        path.file_name().and_then(|n| n.to_str()).unwrap_or("f")
    ));
    std::fs::write(&tmp, bytes)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o644))?;
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

impl SkillsFs {
    pub fn list(&self) -> Vec<SkillFileEntry> {
        let mut user = list_dir(&self.user_dir, "user");
        if let Some(b) = &self.builtin_dir {
            // A user skill with the same id shadows the built-in one.
            let builtin: Vec<_> = list_dir(b, "builtin")
                .into_iter()
                .filter(|e| !user.iter().any(|u| u.id == e.id))
                .collect();
            user.extend(builtin);
        }
        user
    }

    pub fn write(&self, id: &str, skill_md: &str) -> CmdResult<SkillFileEntry> {
        validate_id(id)?;
        if skill_md.len() > MAX_SKILL_MD {
            return Err(CmdError::invalid(format!(
                "SKILL.md is larger than {} KB",
                MAX_SKILL_MD / 1024
            )));
        }
        let dir = self.user_dir.join(id);
        if std::fs::symlink_metadata(&dir).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(CmdError::invalid("skill folder is a symlink"));
        }
        write_file_atomic(&dir.join(SKILL_FILE), skill_md.as_bytes())?;
        read_entry(&dir, id, "user")
            .ok_or_else(|| CmdError::internal("skill written but unreadable"))
    }

    pub fn delete(&self, id: &str) -> CmdResult<()> {
        validate_id(id)?;
        let dir = self.user_dir.join(id);
        match std::fs::symlink_metadata(&dir) {
            Ok(m) if m.file_type().is_symlink() => std::fs::remove_file(&dir)?,
            Ok(_) => std::fs::remove_dir_all(&dir)?,
            Err(_) => {
                let builtin = self
                    .builtin_dir
                    .as_ref()
                    .is_some_and(|b| b.join(id).join(SKILL_FILE).exists());
                return Err(if builtin {
                    CmdError::invalid(format!(
                        "{id} is a built-in skill and cannot be deleted (disable it instead)"
                    ))
                } else {
                    CmdError::not_found(format!("no user skill {id}"))
                });
            }
        }
        Ok(())
    }

    pub fn read_resource(&self, id: &str, rel: &str) -> CmdResult<String> {
        validate_id(id)?;
        let rel = safe_rel_path(rel)?;
        let roots = std::iter::once(&self.user_dir).chain(self.builtin_dir.iter());
        for root in roots {
            let base = root.join(id);
            if !base.join(SKILL_FILE).exists() {
                continue;
            }
            // Refuse any symlink along the way.
            let mut cur = base.clone();
            for c in rel.components() {
                cur.push(c);
                match std::fs::symlink_metadata(&cur) {
                    Ok(m) if m.file_type().is_symlink() => {
                        return Err(CmdError::invalid("symlinks are not followed"));
                    }
                    Ok(_) => {}
                    Err(_) => {
                        return Err(CmdError::not_found(format!(
                            "{id}/{} not found",
                            rel.display()
                        )));
                    }
                }
            }
            let meta = std::fs::metadata(&cur)?;
            if !meta.is_file() {
                return Err(CmdError::invalid("not a file"));
            }
            if meta.len() > MAX_RESOURCE_READ {
                return Err(CmdError::invalid("resource too large"));
            }
            let bytes = std::fs::read(&cur)?;
            return String::from_utf8(bytes)
                .map_err(|_| CmdError::invalid("resource is not UTF-8 text"));
        }
        Err(CmdError::not_found(format!("no skill {id}")))
    }

    /// Install skills from an in-memory tree (already filtered and size-checked).
    pub fn install_tree(&self, tree: &FileTree) -> CmdResult<Vec<String>> {
        let roots = tree.skill_roots();
        if roots.is_empty() {
            return Err(CmdError::invalid(
                "no SKILL.md found in the imported source",
            ));
        }
        let mut ids = Vec::new();
        for (root, name) in roots {
            let mut id = sanitize_id(&name);
            while ids.contains(&id) {
                id = format!(
                    "{}-{}",
                    id.chars().take(60).collect::<String>(),
                    ids.len() + 1
                );
            }
            let md = tree
                .files
                .get(&root.join(SKILL_FILE))
                .ok_or_else(|| CmdError::internal("missing SKILL.md"))?;
            if md.len() > MAX_SKILL_MD || std::str::from_utf8(md).is_err() {
                return Err(CmdError::invalid(format!(
                    "{name}/SKILL.md is not valid UTF-8 text under 256 KB"
                )));
            }
            // Stage next to the target then swap, so a failed import never leaves half a skill.
            std::fs::create_dir_all(&self.user_dir)?;
            let stage = self
                .user_dir
                .join(format!(".import-{id}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&stage);
            for (path, bytes) in &tree.files {
                if let Ok(rel) = path.strip_prefix(&root) {
                    // Files of a nested skill belong to that skill only.
                    if tree.nested_skill(&root, path) {
                        continue;
                    }
                    write_file_atomic(&stage.join(rel), bytes)?;
                }
            }
            let target = self.user_dir.join(&id);
            if std::fs::symlink_metadata(&target).is_ok() {
                std::fs::remove_dir_all(&target).or_else(|_| std::fs::remove_file(&target))?;
            }
            std::fs::rename(&stage, &target)?;
            ids.push(id);
        }
        Ok(ids)
    }
}

// ───────────────────────────── import sources ─────────────────────────────

/// Files collected from an import source, keyed by safe relative path.
#[derive(Debug, Default)]
pub struct FileTree {
    pub files: BTreeMap<PathBuf, Vec<u8>>,
    /// Name to use for a SKILL.md found at the tree root.
    pub root_name: String,
    pub skipped: Vec<String>,
    total: u64,
}

impl FileTree {
    fn new(root_name: &str) -> Self {
        Self {
            root_name: root_name.to_string(),
            ..Default::default()
        }
    }

    fn add(&mut self, rel: PathBuf, bytes: Vec<u8>) -> CmdResult<()> {
        if self.files.len() >= MAX_FILES {
            return Err(CmdError::invalid(format!("too many files (> {MAX_FILES})")));
        }
        self.total += bytes.len() as u64;
        if self.total > MAX_TOTAL {
            return Err(CmdError::invalid(format!(
                "import is larger than {} MB",
                MAX_TOTAL >> 20
            )));
        }
        if rel.components().count() > MAX_DEPTH + 1 {
            self.skipped.push(rel.to_string_lossy().into_owned());
            return Ok(());
        }
        if keep_file(&rel, &bytes) || rel.file_name().is_some_and(|n| n == SKILL_FILE) {
            self.files.insert(rel, bytes);
        } else {
            self.skipped.push(rel.to_string_lossy().into_owned());
        }
        Ok(())
    }

    /// Directories holding a SKILL.md (outermost only), with a display name.
    pub fn skill_roots(&self) -> Vec<(PathBuf, String)> {
        let mut dirs: Vec<PathBuf> = self
            .files
            .keys()
            .filter(|p| p.file_name().is_some_and(|n| n == SKILL_FILE))
            .map(|p| p.parent().map(Path::to_path_buf).unwrap_or_default())
            .collect();
        dirs.sort();
        let mut out: Vec<PathBuf> = Vec::new();
        for d in dirs {
            if !out.iter().any(|o| d.starts_with(o) && d != *o) {
                out.push(d);
            }
        }
        out.into_iter()
            .map(|d| {
                let name = d
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| self.root_name.clone());
                (d, name)
            })
            .collect()
    }

    /// True when `path` (under `root`) belongs to a deeper folder with its own SKILL.md.
    fn nested_skill(&self, root: &Path, path: &Path) -> bool {
        let mut cur = path.parent();
        while let Some(d) = cur {
            if d == root {
                return false;
            }
            if self.files.contains_key(&d.join(SKILL_FILE)) {
                return true;
            }
            cur = d.parent();
        }
        false
    }

    /// Keep only paths under `prefix` (re-rooted there).
    pub fn subtree(self, prefix: &Path) -> Self {
        let root_name = prefix
            .file_name()
            .and_then(|n| n.to_str())
            .map(str::to_string)
            .unwrap_or(self.root_name.clone());
        let files = self
            .files
            .into_iter()
            .filter_map(|(p, b)| p.strip_prefix(prefix).ok().map(|r| (r.to_path_buf(), b)))
            .filter(|(p, _)| !p.as_os_str().is_empty())
            .collect();
        Self {
            files,
            root_name,
            skipped: self.skipped,
            total: self.total,
        }
    }

    /// Drop the single top-level folder that GitHub archives wrap everything in.
    pub fn strip_single_root(self) -> Self {
        let firsts: std::collections::BTreeSet<_> = self
            .files
            .keys()
            .filter_map(|p| p.components().next().map(|c| c.as_os_str().to_owned()))
            .collect();
        let single_dir = firsts.len() == 1 && self.files.keys().all(|p| p.components().count() > 1);
        if single_dir {
            let first = PathBuf::from(firsts.into_iter().next().unwrap());
            let keep_name = self.root_name.clone();
            let mut t = self.subtree(&first);
            if !keep_name.is_empty() {
                t.root_name = keep_name;
            }
            t
        } else {
            self
        }
    }
}

pub fn tree_from_dir(dir: &Path) -> CmdResult<FileTree> {
    let meta = std::fs::symlink_metadata(dir)?;
    if !meta.is_dir() {
        return Err(CmdError::invalid("not a folder"));
    }
    let name = dir.file_name().and_then(|n| n.to_str()).unwrap_or("skill");
    let mut tree = FileTree::new(name);
    fn walk(base: &Path, dir: &Path, depth: usize, tree: &mut FileTree) -> CmdResult<()> {
        if depth > MAX_DEPTH {
            return Ok(());
        }
        let mut entries: Vec<_> = std::fs::read_dir(dir)?.flatten().collect();
        entries.sort_by_key(|e| e.file_name());
        for e in entries {
            let ft = e.file_type()?; // does not follow symlinks
            let p = e.path();
            let rel = p
                .strip_prefix(base)
                .map_err(|_| CmdError::internal("prefix"))?
                .to_path_buf();
            if ft.is_symlink() {
                tree.skipped.push(rel.to_string_lossy().into_owned());
            } else if ft.is_dir() {
                if !e.file_name().to_string_lossy().starts_with('.') {
                    walk(base, &p, depth + 1, tree)?;
                }
            } else if ft.is_file() {
                let len = e.metadata()?.len();
                if len > MAX_FILE {
                    tree.skipped.push(rel.to_string_lossy().into_owned());
                    continue;
                }
                tree.add(rel, std::fs::read(&p)?)?;
            }
        }
        Ok(())
    }
    walk(dir, dir, 0, &mut tree)?;
    Ok(tree)
}

pub fn tree_from_zip(bytes: &[u8], root_name: &str) -> CmdResult<FileTree> {
    let mut zip = zip::ZipArchive::new(std::io::Cursor::new(bytes))?;
    if zip.len() > MAX_FILES * 4 {
        return Err(CmdError::invalid("zip has too many entries"));
    }
    let mut tree = FileTree::new(root_name);
    for i in 0..zip.len() {
        let mut f = zip.by_index(i)?;
        let raw_name = f.name()?.to_string();
        if f.is_dir() {
            continue;
        }
        // Symlink entries (unix mode S_IFLNK) are never extracted.
        if f.unix_mode().is_some_and(|m| m & 0o170000 == 0o120000) {
            tree.skipped.push(raw_name);
            continue;
        }
        // zip-slip: only names that resolve inside the destination.
        let Some(rel) = f
            .enclosed_name()
            .filter(|_| safe_rel_path(&raw_name).is_ok())
        else {
            return Err(CmdError::invalid(format!(
                "unsafe path in zip: {raw_name:?}"
            )));
        };
        if f.size() > MAX_FILE {
            tree.skipped.push(raw_name);
            continue;
        }
        let mut buf = Vec::with_capacity(f.size() as usize);
        // Do not trust the header size: cap the actual decompressed bytes.
        (&mut f).take(MAX_FILE + 1).read_to_end(&mut buf)?;
        if buf.len() as u64 > MAX_FILE {
            tree.skipped.push(raw_name);
            continue;
        }
        tree.add(rel, buf)?;
    }
    Ok(tree)
}

/// What an `https://` import URL points at.
#[derive(Debug, PartialEq, Eq)]
pub enum RemoteSource {
    /// GitHub repository: archive URL + optional sub folder inside the repo.
    GitHub {
        archive_url: String,
        sub_dir: Option<String>,
        repo: String,
    },
    /// Any other URL: must serve a zip.
    Zip(String),
}

pub fn parse_remote(url: &str) -> CmdResult<RemoteSource> {
    let u = url::Url::parse(url).map_err(|e| CmdError::invalid(format!("bad URL: {e}")))?;
    if u.scheme() != "https" {
        return Err(CmdError::invalid("only https:// URLs can be imported"));
    }
    if u.host_str() == Some("github.com") {
        let segs: Vec<&str> = u
            .path_segments()
            .map(|s| s.filter(|x| !x.is_empty()).collect())
            .unwrap_or_default();
        if segs.len() >= 2 && !segs[1].ends_with(".zip") && (segs.len() == 2 || segs[2] == "tree") {
            let (owner, repo) = (segs[0], segs[1].trim_end_matches(".git"));
            for s in [owner, repo] {
                if !s
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
                {
                    return Err(CmdError::invalid("bad GitHub owner/repo"));
                }
            }
            let (git_ref, sub_dir) = if segs.len() >= 4 {
                let sub = segs[4..].join("/");
                (
                    segs[3].to_string(),
                    if sub.is_empty() { None } else { Some(sub) },
                )
            } else {
                ("HEAD".to_string(), None)
            };
            if let Some(s) = &sub_dir {
                safe_rel_path(s)?;
            }
            return Ok(RemoteSource::GitHub {
                archive_url: format!("https://codeload.github.com/{owner}/{repo}/zip/{git_ref}"),
                sub_dir,
                repo: repo.to_string(),
            });
        }
    }
    Ok(RemoteSource::Zip(url.to_string()))
}

async fn download(url: &str) -> CmdResult<Vec<u8>> {
    use tauri_plugin_http::reqwest;
    let client = reqwest::Client::builder()
        .user_agent(concat!("OpenDive/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(120))
        .redirect(reqwest::redirect::Policy::custom(|a| {
            // Never downgrade to http on redirect.
            if a.url().scheme() != "https" || a.previous().len() > 8 {
                a.stop()
            } else {
                a.follow()
            }
        }))
        .build()
        .map_err(|e| CmdError::new("network", e.to_string()))?;
    let mut resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| CmdError::new("network", e.to_string()))?;
    if !resp.status().is_success() {
        return Err(CmdError::new(
            "network",
            format!("download failed: HTTP {}", resp.status()),
        ));
    }
    if resp.content_length().is_some_and(|l| l > MAX_DOWNLOAD) {
        return Err(CmdError::invalid(format!(
            "download is larger than {} MB",
            MAX_DOWNLOAD >> 20
        )));
    }
    let mut out = Vec::new();
    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| CmdError::new("network", e.to_string()))?
    {
        out.extend_from_slice(&chunk);
        if out.len() as u64 > MAX_DOWNLOAD {
            return Err(CmdError::invalid(format!(
                "download is larger than {} MB",
                MAX_DOWNLOAD >> 20
            )));
        }
    }
    if !out.starts_with(b"PK") {
        return Err(CmdError::invalid("the URL did not return a zip archive"));
    }
    Ok(out)
}

pub async fn import(fs: SkillsState, source: String) -> CmdResult<Vec<String>> {
    let source = source.trim().to_string();
    let tree = if source.starts_with("https://") {
        match parse_remote(&source)? {
            RemoteSource::GitHub {
                archive_url,
                sub_dir,
                repo,
            } => {
                let bytes = download(&archive_url).await?;
                blocking(move || {
                    let mut t = tree_from_zip(&bytes, &repo)?.strip_single_root();
                    if let Some(sub) = sub_dir {
                        t = t.subtree(Path::new(&sub));
                    }
                    Ok(t)
                })
                .await?
            }
            RemoteSource::Zip(url) => {
                let name = url::Url::parse(&url)
                    .ok()
                    .and_then(|u| {
                        u.path_segments()?
                            .next_back()
                            .map(|s| s.trim_end_matches(".zip").to_string())
                    })
                    .unwrap_or_else(|| "skill".into());
                let bytes = download(&url).await?;
                blocking(move || tree_from_zip(&bytes, &name)).await?
            }
        }
    } else if source.starts_with("http://") {
        return Err(CmdError::invalid("only https:// URLs can be imported"));
    } else {
        let path = PathBuf::from(source.strip_prefix("file://").unwrap_or(&source));
        blocking(move || {
            let meta = std::fs::metadata(&path)?;
            if meta.is_dir() {
                tree_from_dir(&path)
            } else if ext_of(&path) == "zip" {
                if meta.len() > MAX_DOWNLOAD {
                    return Err(CmdError::invalid("zip too large"));
                }
                let name = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("skill")
                    .to_string();
                tree_from_zip(&std::fs::read(&path)?, &name)
            } else {
                Err(CmdError::invalid(
                    "import expects a folder, a .zip file or an https:// URL",
                ))
            }
        })
        .await?
    };
    if !tree.skipped.is_empty() {
        log::info!(
            "skills import: skipped {} file(s): {:?}",
            tree.skipped.len(),
            tree.skipped
        );
    }
    blocking(move || fs.install_tree(&tree)).await
}

// ───────────────────────────── commands ─────────────────────────────

#[tauri::command]
pub async fn skills_list(state: State<'_, SkillsState>) -> CmdResult<Vec<SkillFileEntry>> {
    let s = state.inner().clone();
    blocking(move || Ok(s.list())).await
}

#[tauri::command]
pub async fn skills_write(
    state: State<'_, SkillsState>,
    id: String,
    skill_md: String,
) -> CmdResult<SkillFileEntry> {
    let s = state.inner().clone();
    blocking(move || s.write(&id, &skill_md)).await
}

#[tauri::command]
pub async fn skills_delete(state: State<'_, SkillsState>, id: String) -> CmdResult<()> {
    let s = state.inner().clone();
    blocking(move || s.delete(&id)).await
}

#[tauri::command]
pub async fn skills_read_resource(
    state: State<'_, SkillsState>,
    id: String,
    rel_path: String,
) -> CmdResult<String> {
    let s = state.inner().clone();
    blocking(move || s.read_resource(&id, &rel_path)).await
}

#[tauri::command]
pub async fn skills_import(
    state: State<'_, SkillsState>,
    source: String,
) -> CmdResult<Vec<String>> {
    import(state.inner().clone(), source).await
}

#[tauri::command]
pub fn skills_user_dir(state: State<'_, SkillsState>) -> CmdResult<String> {
    std::fs::create_dir_all(&state.user_dir)?;
    Ok(state.user_dir.to_string_lossy().into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn fs_in(d: &Path) -> SkillsFs {
        SkillsFs {
            user_dir: d.join("user"),
            builtin_dir: Some(d.join("builtin")),
        }
    }

    fn make_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let o = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (n, b) in entries {
            w.start_file(*n, o).unwrap();
            w.write_all(b).unwrap();
        }
        w.finish().unwrap().into_inner()
    }

    #[test]
    fn ids_and_paths() {
        assert!(validate_id("draft-email-2").is_ok());
        for bad in ["", "Draft", "a/b", "..", "a_b", "é", &"x".repeat(65)] {
            assert!(validate_id(bad).is_err(), "{bad}");
        }
        assert_eq!(sanitize_id("My Skill_v2!"), "my-skill-v2");
        assert_eq!(sanitize_id("..."), "skill");
        assert!(safe_rel_path("docs/a.md").is_ok());
        for bad in [
            "../x",
            "/etc/passwd",
            "a/../../b",
            "",
            "C:\\x",
            "a\\..\\b",
            "a\0b",
        ] {
            assert!(safe_rel_path(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn crud_and_builtin_shadowing() {
        let d = tempfile::tempdir().unwrap();
        let fs = fs_in(d.path());
        std::fs::create_dir_all(d.path().join("builtin/hello")).unwrap();
        std::fs::write(d.path().join("builtin/hello/SKILL.md"), "builtin").unwrap();
        std::fs::write(d.path().join("builtin/hello/notes.md"), "n").unwrap();
        let l = fs.list();
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].source, "builtin");
        assert_eq!(l[0].resources, vec!["notes.md"]);
        assert_eq!(fs.read_resource("hello", "notes.md").unwrap(), "n");
        assert!(fs.read_resource("hello", "../hello/notes.md").is_err());
        assert!(fs.delete("hello").unwrap_err().message.contains("built-in"));

        let e = fs.write("hello", "mine").unwrap();
        assert_eq!(e.source, "user");
        let l = fs.list();
        assert_eq!(l.len(), 1);
        assert_eq!(l[0].skill_md, "mine");
        fs.delete("hello").unwrap();
        assert_eq!(fs.list()[0].source, "builtin");
        assert!(fs.write("Bad Id", "x").is_err());
    }

    #[cfg(unix)]
    #[test]
    fn read_resource_refuses_symlinks() {
        let d = tempfile::tempdir().unwrap();
        let fs = fs_in(d.path());
        fs.write("s", "x").unwrap();
        std::os::unix::fs::symlink("/etc/hostname", d.path().join("user/s/link.txt")).unwrap();
        assert!(fs.read_resource("s", "link.txt").is_err());
    }

    #[test]
    fn zip_import_filters_and_installs() {
        let d = tempfile::tempdir().unwrap();
        let fs = fs_in(d.path());
        let z = make_zip(&[
            ("pack-main/one/SKILL.md", b"---\nname: one\n---\n"),
            ("pack-main/one/ref/notes.md", b"notes"),
            ("pack-main/one/run.sh", b"#!/bin/sh\nrm -rf /"),
            ("pack-main/one/tool.txt", b"#!/usr/bin/env python"),
            ("pack-main/one/blob.bin", &[0u8, 159, 146, 150]),
            ("pack-main/one/pic.png", &[137u8, 80, 78, 71]),
            ("pack-main/Two Words/SKILL.md", b"two"),
            ("pack-main/README.md", b"readme"),
        ]);
        let tree = tree_from_zip(&z, "pack").unwrap().strip_single_root();
        let mut ids = fs.install_tree(&tree).unwrap();
        ids.sort();
        assert_eq!(ids, vec!["one", "two-words"]);
        let one = fs.list().into_iter().find(|e| e.id == "one").unwrap();
        assert_eq!(one.resources, vec!["pic.png", "ref/notes.md"]);
    }

    #[test]
    fn zip_slip_is_rejected() {
        for evil in ["../evil/SKILL.md", "/abs/SKILL.md", "a/../../SKILL.md"] {
            let z = make_zip(&[(evil, b"x")]);
            assert!(tree_from_zip(&z, "x").is_err(), "{evil}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn zip_symlink_entries_are_skipped() {
        let mut w = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let o = SimpleFileOptions::default();
        w.start_file("s/SKILL.md", o).unwrap();
        w.write_all(b"x").unwrap();
        w.add_symlink("s/passwd", "/etc/passwd", o).unwrap();
        let z = w.finish().unwrap().into_inner();
        let t = tree_from_zip(&z, "s").unwrap();
        assert_eq!(t.files.len(), 1);
        assert_eq!(t.skipped, vec!["s/passwd"]);
    }

    #[test]
    fn zip_with_single_skill_folder_keeps_folder_name() {
        let d = tempfile::tempdir().unwrap();
        let fs = fs_in(d.path());
        let z = make_zip(&[("my-skill/SKILL.md", b"x"), ("my-skill/a.md", b"a")]);
        let t = tree_from_zip(&z, "archive-name").unwrap();
        assert_eq!(fs.install_tree(&t).unwrap(), vec!["my-skill"]);
        // GitHub archives: the wrapper folder is dropped and the repo name used.
        let z = make_zip(&[("repo-main/SKILL.md", b"x")]);
        let t = tree_from_zip(&z, "repo").unwrap().strip_single_root();
        assert_eq!(fs.install_tree(&t).unwrap(), vec!["repo"]);
    }

    #[test]
    fn root_skill_uses_source_name() {
        let d = tempfile::tempdir().unwrap();
        let fs = fs_in(d.path());
        let z = make_zip(&[("SKILL.md", b"root")]);
        let t = tree_from_zip(&z, "My Pack").unwrap().strip_single_root();
        assert_eq!(fs.install_tree(&t).unwrap(), vec!["my-pack"]);
    }

    #[test]
    fn dir_import_skips_symlinks_and_dotfiles() {
        let d = tempfile::tempdir().unwrap();
        let src = d.path().join("src/cool-skill");
        std::fs::create_dir_all(src.join(".git")).unwrap();
        std::fs::write(src.join("SKILL.md"), "cool").unwrap();
        std::fs::write(src.join(".git/config"), "x").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink("/etc/passwd", src.join("p.txt")).unwrap();
        let t = tree_from_dir(&src).unwrap();
        assert_eq!(
            t.files.keys().collect::<Vec<_>>(),
            vec![Path::new("SKILL.md")]
        );
        let fs = fs_in(d.path());
        assert_eq!(fs.install_tree(&t).unwrap(), vec!["cool-skill"]);
    }

    #[test]
    fn github_urls() {
        assert_eq!(
            parse_remote("https://github.com/acme/skills").unwrap(),
            RemoteSource::GitHub {
                archive_url: "https://codeload.github.com/acme/skills/zip/HEAD".into(),
                sub_dir: None,
                repo: "skills".into()
            }
        );
        assert_eq!(
            parse_remote("https://github.com/acme/skills/tree/main/packs/email").unwrap(),
            RemoteSource::GitHub {
                archive_url: "https://codeload.github.com/acme/skills/zip/main".into(),
                sub_dir: Some("packs/email".into()),
                repo: "skills".into()
            }
        );
        assert!(matches!(
            parse_remote("https://example.com/a.zip").unwrap(),
            RemoteSource::Zip(_)
        ));
        assert!(parse_remote("http://example.com/a.zip").is_err());
        // `..` is normalised away by the URL parser, never reaching the sub dir.
        assert!(!matches!(
            parse_remote("https://github.com/acme/skills/tree/main/../../x").unwrap(),
            RemoteSource::GitHub { sub_dir: Some(ref s), .. } if s.contains("..")
        ));
    }
}

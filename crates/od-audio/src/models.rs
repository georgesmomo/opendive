//! Local model catalogue and manager: installed state, resumable verified downloads (HTTP
//! Range + SHA-256 + size), `.tar.bz2` extraction, delete. Nothing is bundled in the installer.
//!
//! Layout under the models dir (injected by the caller, e.g. `<app data>/models`):
//! ```text
//! <dir>/<model-id>/...            installed files (+ `.installed` marker)
//! <dir>/.partial/<model-id>/...   in-progress downloads (resumed on the next attempt)
//! ```

use crate::types::{AudioError, LocalModelStatus, ModelKind, Result};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// How the runtime should load an installed model.
#[derive(Clone, Debug, PartialEq)]
pub enum Engine {
    SileroVad,
    /// Whisper encoder/decoder/tokens, multilingual.
    Whisper,
    /// Supertonic TTS (31 languages, own text front-end, no phonemizer needed).
    Supertonic,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelFile {
    pub url: String,
    pub sha256: String,
    pub size: u64,
    /// Name on disk inside the model dir (single files) – ignored for archives.
    pub name: String,
    /// `.tar.bz2` archive extracted into the model dir (its top-level folder stripped).
    pub archive: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ModelSpec {
    pub id: String,
    pub kind: ModelKind,
    pub label: String,
    pub engine: Engine,
    pub files: Vec<ModelFile>,
}

impl ModelSpec {
    pub fn download_size(&self) -> u64 {
        self.files.iter().map(|f| f.size).sum()
    }
}

fn file(url: &str, sha256: &str, size: u64, name: &str) -> ModelFile {
    ModelFile {
        url: url.into(),
        sha256: sha256.into(),
        size,
        name: name.into(),
        archive: false,
    }
}
fn archive(url: &str, sha256: &str, size: u64) -> ModelFile {
    ModelFile {
        url: url.into(),
        sha256: sha256.into(),
        size,
        name: String::new(),
        archive: true,
    }
}

const GH: &str = "https://github.com/k2-fsa/sherpa-onnx/releases/download";
const HF: &str = "https://huggingface.co/csukuangfj";
const WHISPER_TOKENS_SHA: &str = "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126";

fn whisper(id: &str, label: &str, size: &str, enc: (u64, &str), dec: (u64, &str)) -> ModelSpec {
    let base = format!("{HF}/sherpa-onnx-whisper-{size}/resolve/main");
    ModelSpec {
        id: id.into(),
        kind: ModelKind::Stt,
        label: label.into(),
        engine: Engine::Whisper,
        files: vec![
            file(
                &format!("{base}/{size}-encoder.int8.onnx"),
                enc.1,
                enc.0,
                "encoder.int8.onnx",
            ),
            file(
                &format!("{base}/{size}-decoder.int8.onnx"),
                dec.1,
                dec.0,
                "decoder.int8.onnx",
            ),
            file(
                &format!("{base}/{size}-tokens.txt"),
                WHISPER_TOKENS_SHA,
                816_730,
                "tokens.txt",
            ),
        ],
    }
}

/// The built-in catalogue. Checksums and sizes are pinned (GitHub release digests / Hugging
/// Face LFS oids).
pub fn default_catalog() -> Vec<ModelSpec> {
    vec![
        ModelSpec {
            id: "silero-vad".into(),
            kind: ModelKind::Vad,
            label: "Silero VAD (voice activity detection)".into(),
            engine: Engine::SileroVad,
            files: vec![file(
                &format!("{GH}/asr-models/silero_vad.onnx"),
                "9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6",
                643_854,
                "silero_vad.onnx",
            )],
        },
        whisper(
            "whisper-tiny",
            "Whisper tiny (multilingual, int8) — fastest, least accurate",
            "tiny",
            (
                12_937_772,
                "d24fb083ae3b1041fc24e97971d60e280c9342201fbb67b0ab428a8b4a51a434",
            ),
            (
                89_855_401,
                "d2fece8dd42771f1df975c6c0445770d0c292bf7547c2cae04a6c0cc57540925",
            ),
        ),
        whisper(
            "whisper-base",
            "Whisper base (multilingual, int8) — recommended",
            "base",
            (
                29_120_534,
                "0b8fb1304b6109976038efff5ace81720e00386f3ff6b54ee8c75291ca0a1e11",
            ),
            (
                130_672_026,
                "9759d217388a01b3a4c7c15533201067b48ae819c4daafc8624e64b9409dc02d",
            ),
        ),
        whisper(
            "whisper-small",
            "Whisper small (multilingual, int8) — most accurate, slower",
            "small",
            (
                112_442_483,
                "4cbe7b22fa9026b843b60a68640c747de05bafb1a11b57edc0e66c232d9f33a9",
            ),
            (
                262_226_114,
                "acad50b5c782696e91b55914cc5ab4f756f1532f76e22aa6fc615f39fb69a8ee",
            ),
        ),
        ModelSpec {
            id: "supertonic-3".into(),
            kind: ModelKind::Tts,
            label: "Supertonic 3 (31 languages incl. English & French, 10 voices) — recommended"
                .into(),
            engine: Engine::Supertonic,
            files: vec![archive(
                &format!("{GH}/tts-models/sherpa-onnx-supertonic-3-tts-int8-2026-05-11.tar.bz2"),
                "82fa96f91c4ef8abaae3a14a3f4153facf88bed821d1f7331cec2700f432c427",
                128_774_318,
            )],
        },
    ]
}

/// Default model per kind.
pub const DEFAULT_VAD: &str = "silero-vad";
pub const DEFAULT_STT: &str = "whisper-base";
pub const DEFAULT_TTS: &str = "supertonic-3";

pub type ProgressFn = Arc<dyn Fn(LocalModelStatus) + Send + Sync>;

pub struct ModelManager {
    dir: PathBuf,
    catalog: Vec<ModelSpec>,
    downloading: Mutex<HashSet<String>>,
    progress: Mutex<std::collections::HashMap<String, f64>>,
    on_progress: Mutex<Option<ProgressFn>>,
}

const MARKER: &str = ".installed";

impl ModelManager {
    pub fn new(dir: impl Into<PathBuf>) -> Self {
        Self::with_catalog(dir, default_catalog())
    }

    pub fn with_catalog(dir: impl Into<PathBuf>, catalog: Vec<ModelSpec>) -> Self {
        ModelManager {
            dir: dir.into(),
            catalog,
            downloading: Mutex::new(HashSet::new()),
            progress: Mutex::new(Default::default()),
            on_progress: Mutex::new(None),
        }
    }

    pub fn set_progress_callback(&self, cb: ProgressFn) {
        *self.on_progress.lock().unwrap() = Some(cb);
    }

    pub fn dir(&self) -> &Path {
        &self.dir
    }

    pub fn catalog(&self) -> &[ModelSpec] {
        &self.catalog
    }

    pub fn spec(&self, id: &str) -> Result<&ModelSpec> {
        self.catalog
            .iter()
            .find(|m| m.id == id)
            .ok_or_else(|| AudioError::UnknownModel(id.into()))
    }

    pub fn model_dir(&self, id: &str) -> PathBuf {
        self.dir.join(id)
    }

    pub fn is_installed(&self, id: &str) -> bool {
        self.model_dir(id).join(MARKER).is_file()
    }

    /// Path of an installed model, or `ModelNotInstalled`.
    pub fn require(&self, id: &str) -> Result<PathBuf> {
        self.spec(id)?;
        if self.is_installed(id) {
            Ok(self.model_dir(id))
        } else {
            Err(AudioError::ModelNotInstalled(id.into()))
        }
    }

    fn status_of(&self, m: &ModelSpec) -> LocalModelStatus {
        let progress = self.progress.lock().unwrap().get(&m.id).copied();
        LocalModelStatus {
            id: m.id.clone(),
            kind: m.kind,
            label: m.label.clone(),
            size_mb: (m.download_size() as f64 / 1_000_000.0 * 10.0).round() / 10.0,
            installed: self.is_installed(&m.id),
            progress,
        }
    }

    /// Fast (a few `stat` calls).
    pub fn statuses(&self) -> Vec<LocalModelStatus> {
        self.catalog.iter().map(|m| self.status_of(m)).collect()
    }

    pub fn status(&self, id: &str) -> Result<LocalModelStatus> {
        Ok(self.status_of(self.spec(id)?))
    }

    fn emit(&self, st: LocalModelStatus) {
        let cb = self.on_progress.lock().unwrap().clone();
        if let Some(cb) = cb {
            cb(st);
        }
    }

    /// Removes an installed model and any partial download.
    pub fn delete(&self, id: &str) -> Result<()> {
        self.spec(id)?;
        let d = self.model_dir(id);
        if d.exists() {
            fs::remove_dir_all(&d)?;
        }
        let p = self.dir.join(".partial").join(id);
        if p.exists() {
            fs::remove_dir_all(&p)?;
        }
        Ok(())
    }

    /// Downloads, verifies and installs a model. BLOCKS until done (seconds to minutes);
    /// call it off the UI thread. Emits progress (0..1) through the progress callback, at most
    /// ~5 times per second, then a final status with `installed: true` and no progress.
    /// Interrupted downloads resume where they stopped. Returns immediately if installed.
    pub fn download(&self, id: &str) -> Result<()> {
        let spec = self.spec(id)?.clone();
        if self.is_installed(id) {
            self.emit(self.status_of(&spec));
            return Ok(());
        }
        if !self.downloading.lock().unwrap().insert(id.to_string()) {
            return Err(AudioError::Download(format!(
                "\"{id}\" is already being downloaded"
            )));
        }
        let r = self.download_inner(&spec);
        self.downloading.lock().unwrap().remove(id);
        self.progress.lock().unwrap().remove(id);
        self.emit(self.status_of(&spec));
        r
    }

    fn download_inner(&self, spec: &ModelSpec) -> Result<()> {
        let partial = self.dir.join(".partial").join(&spec.id);
        fs::create_dir_all(&partial)?;
        let total = spec.download_size().max(1);
        let mut done_before = 0u64;
        let mut last_emit = Instant::now() - Duration::from_secs(1);
        let mut local_paths = Vec::new();
        for (i, f) in spec.files.iter().enumerate() {
            let part = partial.join(format!("{i}.part"));
            let mut report = |bytes: u64| {
                let p = ((done_before + bytes) as f64 / total as f64).min(1.0);
                self.progress.lock().unwrap().insert(spec.id.clone(), p);
                if last_emit.elapsed() >= Duration::from_millis(200) {
                    last_emit = Instant::now();
                    self.emit(self.status_of(spec));
                }
            };
            fetch_resumable(&f.url, &part, f.size, &mut report)?;
            verify(&part, f)?;
            done_before += f.size;
            local_paths.push(part);
        }
        // Install into a temp dir, then rename (atomic-ish: never a half-installed model).
        let tmp = self.dir.join(format!(".{}.tmp", spec.id));
        if tmp.exists() {
            fs::remove_dir_all(&tmp)?;
        }
        fs::create_dir_all(&tmp)?;
        for (f, p) in spec.files.iter().zip(&local_paths) {
            if f.archive {
                extract_tar_bz2(p, &tmp)?;
            } else {
                fs::rename(p, tmp.join(&f.name))
                    .or_else(|_| fs::copy(p, tmp.join(&f.name)).map(|_| ()))?;
            }
        }
        let marker = serde_json::json!({
            "id": spec.id,
            "files": spec.files.iter().map(|f| serde_json::json!({ "url": f.url, "sha256": f.sha256, "size": f.size })).collect::<Vec<_>>(),
        });
        fs::write(
            tmp.join(MARKER),
            serde_json::to_vec_pretty(&marker).unwrap_or_default(),
        )?;
        let dest = self.model_dir(&spec.id);
        if dest.exists() {
            fs::remove_dir_all(&dest)?;
        }
        fs::rename(&tmp, &dest)?;
        fs::remove_dir_all(&partial).ok();
        Ok(())
    }
}

fn agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_connect(Some(Duration::from_secs(20)))
        .timeout_recv_body(None)
        .http_status_as_error(false)
        .user_agent("OpenDive-model-downloader")
        .build()
        .into()
}

/// GETs `url` into `part`, resuming from its current length with an HTTP Range request.
fn fetch_resumable(
    url: &str,
    part: &Path,
    expected: u64,
    report: &mut dyn FnMut(u64),
) -> Result<()> {
    let have = fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    if expected > 0 && have == expected {
        report(have);
        return Ok(());
    }
    if expected > 0 && have > expected {
        fs::remove_file(part)?;
        return fetch_resumable(url, part, expected, report);
    }
    let mut req = agent().get(url);
    if have > 0 {
        req = req.header("Range", format!("bytes={have}-"));
    }
    let mut resp = req
        .call()
        .map_err(|e| AudioError::Download(format!("{url}: {e}")))?;
    let status = resp.status().as_u16();
    let (mut out, mut written) = match status {
        206 => (OpenOptions::new().append(true).open(part)?, have),
        200 => (File::create(part)?, 0),
        416 if have > 0 => {
            // Range not satisfiable: our partial file is complete or bogus — restart.
            fs::remove_file(part)?;
            return fetch_resumable(url, part, expected, report);
        }
        s => return Err(AudioError::Download(format!("{url}: HTTP {s}"))),
    };
    let mut body = resp.body_mut().as_reader();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = body.read(&mut buf).map_err(|e| {
            AudioError::Download(format!(
                "{url}: {e} after {written} bytes (retry to resume)"
            ))
        })?;
        if n == 0 {
            break;
        }
        out.write_all(&buf[..n])?;
        written += n as u64;
        report(written);
    }
    out.flush()?;
    if expected > 0 && written != expected {
        return Err(AudioError::Download(format!(
            "{url}: got {written} bytes, expected {expected} (connection interrupted? retry to resume)"
        )));
    }
    Ok(())
}

pub fn sha256_file(p: &Path) -> Result<String> {
    let mut f = File::open(p)?;
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf)?;
        if n == 0 {
            break;
        }
        h.update(&buf[..n]);
    }
    Ok(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn verify(p: &Path, f: &ModelFile) -> Result<()> {
    let len = fs::metadata(p)?.len();
    if f.size > 0 && len != f.size {
        fs::remove_file(p).ok();
        return Err(AudioError::Download(format!(
            "{}: size {len} ≠ expected {}",
            f.url, f.size
        )));
    }
    if !f.sha256.is_empty() {
        let got = sha256_file(p)?;
        if !got.eq_ignore_ascii_case(&f.sha256) {
            fs::remove_file(p).ok();
            return Err(AudioError::Download(format!(
                "{}: checksum mismatch (corrupted download, deleted)",
                f.url
            )));
        }
    }
    Ok(())
}

/// Extracts a `.tar.bz2` into `dest`, stripping a single top-level directory. Rejects entries
/// escaping `dest`.
fn extract_tar_bz2(archive: &Path, dest: &Path) -> Result<()> {
    let dec = bzip2::read::BzDecoder::new(std::io::BufReader::new(File::open(archive)?));
    let mut ar = tar::Archive::new(dec);
    for entry in ar.entries()? {
        let mut entry = entry?;
        let path = entry.path()?.into_owned();
        let mut comps = path
            .components()
            .filter(|c| !matches!(c, std::path::Component::CurDir));
        // strip the top-level folder
        let first = comps.next();
        let rest: PathBuf = comps.collect();
        let rel = if rest.as_os_str().is_empty() {
            match first {
                Some(std::path::Component::Normal(n)) if entry.header().entry_type().is_file() => {
                    PathBuf::from(n)
                }
                _ => continue,
            }
        } else {
            rest
        };
        if rel
            .components()
            .any(|c| !matches!(c, std::path::Component::Normal(_)))
        {
            return Err(AudioError::Download(format!(
                "unsafe path in archive: {}",
                path.display()
            )));
        }
        let out = dest.join(&rel);
        let et = entry.header().entry_type();
        if et.is_dir() {
            fs::create_dir_all(&out)?;
        } else if et.is_file() {
            if let Some(parent) = out.parent() {
                fs::create_dir_all(parent)?;
            }
            let mut f = File::create(&out)?;
            std::io::copy(&mut entry, &mut f)?;
        }
        // symlinks / others are ignored
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::BufRead;
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicUsize, Ordering};

    /// Tiny HTTP/1.1 file server supporting Range; `cut_first` truncates the first full
    /// response after N bytes (simulates a dropped connection).
    struct Server {
        port: u16,
        hits: Arc<Mutex<Vec<String>>>,
    }

    fn serve(files: Vec<(&'static str, Vec<u8>)>, cut_first: Option<usize>) -> Server {
        let l = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        let hits = Arc::new(Mutex::new(Vec::new()));
        let h2 = hits.clone();
        let cuts = Arc::new(AtomicUsize::new(if cut_first.is_some() { 1 } else { 0 }));
        std::thread::spawn(move || {
            for stream in l.incoming() {
                let Ok(mut s) = stream else { continue };
                let mut r = std::io::BufReader::new(s.try_clone().unwrap());
                let mut line = String::new();
                if r.read_line(&mut line).is_err() {
                    continue;
                }
                let path = line.split_whitespace().nth(1).unwrap_or("/").to_string();
                let mut range: Option<u64> = None;
                loop {
                    let mut h = String::new();
                    if r.read_line(&mut h).is_err() || h == "\r\n" || h.is_empty() {
                        break;
                    }
                    let lower = h.to_ascii_lowercase();
                    if let Some(v) = lower.strip_prefix("range: bytes=") {
                        range = v.trim().trim_end_matches('-').parse().ok();
                    }
                }
                h2.lock().unwrap().push(format!("{path} range={range:?}"));
                let Some((_, body)) = files.iter().find(|(p, _)| *p == path) else {
                    let _ = s.write_all(
                        b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                    );
                    continue;
                };
                let start = range.unwrap_or(0) as usize;
                let slice = &body[start.min(body.len())..];
                let head = if range.is_some() {
                    format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nConnection: close\r\n\r\n",
                        slice.len(),
                        start,
                        body.len() - 1,
                        body.len()
                    )
                } else {
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        slice.len()
                    )
                };
                let _ = s.write_all(head.as_bytes());
                if range.is_none() && cuts.load(Ordering::SeqCst) > 0 {
                    cuts.fetch_sub(1, Ordering::SeqCst);
                    let _ = s.write_all(&slice[..cut_first.unwrap().min(slice.len())]);
                    let _ = s.shutdown(std::net::Shutdown::Both);
                    continue;
                }
                let _ = s.write_all(slice);
            }
        });
        Server { port, hits }
    }

    fn sha(b: &[u8]) -> String {
        Sha256::digest(b)
            .iter()
            .map(|x| format!("{x:02x}"))
            .collect()
    }

    fn tmpdir(name: &str) -> PathBuf {
        let base = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(std::env::temp_dir);
        let d = base
            .join(".cache/opendive/test-models")
            .join(format!("{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn make_tar_bz2(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut tar_bytes = Vec::new();
        {
            let mut b = tar::Builder::new(&mut tar_bytes);
            for (name, data) in files {
                let mut h = tar::Header::new_gnu();
                h.set_size(data.len() as u64);
                h.set_mode(0o644);
                h.set_cksum();
                b.append_data(&mut h, format!("model-v1/{name}"), *data)
                    .unwrap();
            }
            b.finish().unwrap();
        }
        let mut enc = bzip2::write::BzEncoder::new(Vec::new(), bzip2::Compression::fast());
        enc.write_all(&tar_bytes).unwrap();
        enc.finish().unwrap()
    }

    fn spec(id: &str, files: Vec<ModelFile>) -> ModelSpec {
        ModelSpec {
            id: id.into(),
            kind: ModelKind::Stt,
            label: id.into(),
            engine: Engine::Whisper,
            files,
        }
    }

    #[test]
    fn download_verify_install_delete() {
        let a: Vec<u8> = (0..300_000u32).map(|i| (i * 7 % 251) as u8).collect();
        let b = b"tokens".to_vec();
        let arch = make_tar_bz2(&[("x.onnx", &a[..1000]), ("sub/y.txt", b"hello")]);
        let srv = serve(
            vec![
                ("/a.bin", a.clone()),
                ("/b.txt", b.clone()),
                ("/m.tar.bz2", arch.clone()),
            ],
            None,
        );
        let url = |p: &str| format!("http://127.0.0.1:{}{p}", srv.port);
        let dir = tmpdir("dl");
        let mm = ModelManager::with_catalog(
            &dir,
            vec![
                spec(
                    "files",
                    vec![
                        file(&url("/a.bin"), &sha(&a), a.len() as u64, "a.bin"),
                        file(&url("/b.txt"), &sha(&b), b.len() as u64, "b.txt"),
                    ],
                ),
                spec(
                    "arch",
                    vec![archive(&url("/m.tar.bz2"), &sha(&arch), arch.len() as u64)],
                ),
            ],
        );
        let events = Arc::new(Mutex::new(Vec::<LocalModelStatus>::new()));
        let ev2 = events.clone();
        mm.set_progress_callback(Arc::new(move |s| ev2.lock().unwrap().push(s)));
        assert!(!mm.status("files").unwrap().installed);
        assert!(matches!(
            mm.require("files"),
            Err(AudioError::ModelNotInstalled(_))
        ));
        mm.download("files").unwrap();
        assert!(mm.status("files").unwrap().installed);
        assert_eq!(fs::read(dir.join("files/a.bin")).unwrap(), a);
        assert_eq!(fs::read(dir.join("files/b.txt")).unwrap(), b);
        let ev = events.lock().unwrap().clone();
        assert!(ev.first().unwrap().progress.is_some());
        let last = ev.last().unwrap();
        assert!(last.installed && last.progress.is_none());
        mm.download("arch").unwrap();
        assert_eq!(fs::read(dir.join("arch/x.onnx")).unwrap(), &a[..1000]);
        assert_eq!(
            fs::read_to_string(dir.join("arch/sub/y.txt")).unwrap(),
            "hello"
        );
        // Already installed: no network.
        let n = srv.hits.lock().unwrap().len();
        mm.download("arch").unwrap();
        assert_eq!(srv.hits.lock().unwrap().len(), n);
        mm.delete("arch").unwrap();
        assert!(!mm.status("arch").unwrap().installed);
        assert!(!dir.join("arch").exists());
        assert!(matches!(
            mm.download("nope"),
            Err(AudioError::UnknownModel(_))
        ));
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn resumes_after_interrupted_download() {
        let a: Vec<u8> = (0..500_000u32).map(|i| (i % 253) as u8).collect();
        let srv = serve(vec![("/a.bin", a.clone())], Some(123_456));
        let dir = tmpdir("resume");
        let mm = ModelManager::with_catalog(
            &dir,
            vec![spec(
                "m",
                vec![file(
                    &format!("http://127.0.0.1:{}/a.bin", srv.port),
                    &sha(&a),
                    a.len() as u64,
                    "a.bin",
                )],
            )],
        );
        let err = mm.download("m").unwrap_err();
        assert!(err.to_string().contains("retry to resume"), "{err}");
        assert_eq!(
            fs::metadata(dir.join(".partial/m/0.part")).unwrap().len(),
            123_456
        );
        mm.download("m").unwrap();
        assert_eq!(fs::read(dir.join("m/a.bin")).unwrap(), a);
        let hits = srv.hits.lock().unwrap().clone();
        assert_eq!(
            hits,
            vec![
                "/a.bin range=None".to_string(),
                "/a.bin range=Some(123456)".to_string()
            ]
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn rejects_corrupted_files() {
        let a = vec![1u8; 10_000];
        let srv = serve(vec![("/a.bin", a.clone())], None);
        let dir = tmpdir("bad");
        let url = format!("http://127.0.0.1:{}/a.bin", srv.port);
        let mm = ModelManager::with_catalog(
            &dir,
            vec![
                spec(
                    "badsum",
                    vec![file(&url, &sha(b"other"), a.len() as u64, "a.bin")],
                ),
                spec("badsize", vec![file(&url, "", 9_999, "a.bin")]),
                spec(
                    "missing",
                    vec![file(
                        &format!("http://127.0.0.1:{}/nope", srv.port),
                        "",
                        1,
                        "a.bin",
                    )],
                ),
            ],
        );
        assert!(
            mm.download("badsum")
                .unwrap_err()
                .to_string()
                .contains("checksum")
        );
        assert!(!mm.is_installed("badsum"));
        assert!(
            !dir.join(".partial/badsum/0.part").exists(),
            "corrupt partial deleted"
        );
        assert!(mm.download("badsize").is_err());
        assert!(
            mm.download("missing")
                .unwrap_err()
                .to_string()
                .contains("404")
        );
        fs::remove_dir_all(&dir).ok();
    }

    #[test]
    fn catalogue_is_sane() {
        let c = default_catalog();
        for id in [DEFAULT_VAD, DEFAULT_STT, DEFAULT_TTS] {
            assert!(c.iter().any(|m| m.id == id));
        }
        for m in &c {
            for f in &m.files {
                assert_eq!(f.sha256.len(), 64, "{}", m.id);
                assert!(f.size > 0 && f.url.starts_with("https://"));
            }
        }
        let st = ModelManager::with_catalog(tmpdir("cat"), c).statuses();
        assert!(st.iter().all(|s| !s.installed && s.size_mb > 0.0));
    }
}

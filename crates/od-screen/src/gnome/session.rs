//! One process-wide Mutter RemoteDesktop + ScreenCast session (shared by od-screen and od-input).
//!
//! Flow (same as gnome-ponytail-daemon / dogtail, no permission dialog for unsandboxed apps):
//! `RemoteDesktop.CreateSession` → `ScreenCast.CreateSession{remote-desktop-session-id}` →
//! `RecordMonitor(<primary connector>, {cursor-mode: metadata})` → `RemoteDesktop.Session.Start`
//! → `PipeWireStreamAdded(node)` → a PipeWire stream (own thread) that keeps the latest frame
//! buffer *held* (zero copy; a capture copies it once) and the cursor position from the
//! `SPA_META_Cursor` metadata.
//!
//! Coordinate space: the recorded (primary) monitor, physical pixels, origin at its top-left —
//! exactly the stream coordinates `NotifyPointerMotionAbsolute` expects.
//!
//! Lifetime: created lazily by [`shared`], kept for the life of the process, re-created
//! transparently after Mutter closes it (screen lock, monitor change, …). GNOME shows its
//! "screen is being shared" indicator while it exists.

use crate::imaging::RawImage;
use crate::{Error, Result};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use zbus::blocking::{Connection, Proxy};
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};

use pipewire as pw;
use pw::spa;

const RD_NAME: &str = "org.gnome.Mutter.RemoteDesktop";
const RD_PATH: &str = "/org/gnome/Mutter/RemoteDesktop";
const RD_SESSION: &str = "org.gnome.Mutter.RemoteDesktop.Session";
const SC_NAME: &str = "org.gnome.Mutter.ScreenCast";
const SC_PATH: &str = "/org/gnome/Mutter/ScreenCast";
const DC_NAME: &str = "org.gnome.Mutter.DisplayConfig";
const DC_PATH: &str = "/org/gnome/Mutter/DisplayConfig";
/// Frames per second requested from Mutter (it only sends frames on damage anyway).
const MAX_FPS: u32 = 15;

fn dbus_err(e: zbus::Error) -> Error {
    Error::Backend(format!("Mutter D-Bus: {e}"))
}

/// True if the session bus has Mutter's RemoteDesktop + ScreenCast services (GNOME Shell).
pub fn mutter_available() -> bool {
    let Ok(conn) = Connection::session() else {
        return false;
    };
    [RD_NAME, SC_NAME].iter().all(|n| {
        conn.call_method(
            Some("org.freedesktop.DBus"),
            "/org/freedesktop/DBus",
            Some("org.freedesktop.DBus"),
            "NameHasOwner",
            &(*n,),
        )
        .ok()
        .and_then(|m| m.body().deserialize::<bool>().ok())
        .unwrap_or(false)
    })
}

/// Primary monitor as seen by Mutter.
#[derive(Debug, Clone)]
pub struct MonitorInfo {
    pub connector: String,
    pub scale: f64,
    /// Logical-layout position/size (informative).
    pub logical: (i32, i32),
}

type MonSpec = (String, String, String, String);
type Mode = (
    String,
    i32,
    i32,
    f64,
    f64,
    Vec<f64>,
    HashMap<String, OwnedValue>,
);
type Monitor = (MonSpec, Vec<Mode>, HashMap<String, OwnedValue>);
type Logical = (
    i32,
    i32,
    f64,
    u32,
    bool,
    Vec<MonSpec>,
    HashMap<String, OwnedValue>,
);

fn primary_monitor(conn: &Connection) -> Result<MonitorInfo> {
    let m = conn
        .call_method(
            Some(DC_NAME),
            DC_PATH,
            Some(DC_NAME),
            "GetCurrentState",
            &(),
        )
        .map_err(dbus_err)?;
    let (_serial, monitors, logical, _props): (
        u32,
        Vec<Monitor>,
        Vec<Logical>,
        HashMap<String, OwnedValue>,
    ) = m
        .body()
        .deserialize()
        .map_err(|e| Error::Backend(format!("GetCurrentState: {e}")))?;
    let lm = logical
        .iter()
        .find(|l| l.4)
        .or(logical.first())
        .ok_or_else(|| Error::Unavailable("Mutter reports no monitor".into()))?;
    let connector =
        lm.5.first()
            .map(|s| s.0.clone())
            .or_else(|| monitors.first().map(|m| m.0.0.clone()))
            .ok_or_else(|| Error::Unavailable("Mutter reports no monitor".into()))?;
    Ok(MonitorInfo {
        connector,
        scale: lm.2,
        logical: (lm.0, lm.1),
    })
}

/// A held PipeWire buffer (only touched under the `Latest` mutex; re-queued by the PW thread).
struct HeldBuf(*mut pw::sys::pw_buffer);
// SAFETY: the pointer is only dereferenced under the `Latest` mutex; the PW thread only
// re-queues / frees it while holding that mutex.
unsafe impl Send for HeldBuf {}

#[derive(Default)]
struct Latest {
    held: Option<HeldBuf>,
    width: u32,
    height: u32,
    /// true: RGBx/RGBA (swap to BGRA); false: BGRx/BGRA
    rgb: bool,
    frames: u64,
    cursor: Option<(i32, i32)>,
    /// buffers carry SPA_META_Cursor (negotiated)
    cursor_meta: bool,
    error: Option<String>,
    stopped: bool,
}

struct Shared {
    latest: Mutex<Latest>,
    cond: Condvar,
}

impl Shared {
    fn lock(&self) -> std::sync::MutexGuard<'_, Latest> {
        self.latest.lock().unwrap_or_else(|e| e.into_inner())
    }
}

pub struct MutterSession {
    conn: Connection,
    rd: OwnedObjectPath,
    stream_path: String,
    pub monitor: MonitorInfo,
    shared: Arc<Shared>,
    closed: Arc<AtomicBool>,
    abs_warm: AtomicBool,
    clip: Arc<Mutex<Option<String>>>,
    clip_enabled: AtomicBool,
    pw_stop: Mutex<Option<pw::channel::Sender<()>>>,
    pw_thread: Mutex<Option<std::thread::JoinHandle<()>>>,
}

static SHARED: Mutex<Option<Arc<MutterSession>>> = Mutex::new(None);

/// The process-wide session, created on first use and re-created if Mutter closed it.
pub fn shared() -> Result<Arc<MutterSession>> {
    let mut g = SHARED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(s) = g.as_ref() {
        if s.alive() {
            return Ok(s.clone());
        }
        log::warn!(
            "od-screen gnome: Mutter session lost ({}), re-creating",
            s.why_dead()
        );
        *g = None;
    }
    let s = Arc::new(MutterSession::create()?);
    *g = Some(s.clone());
    Ok(s)
}

/// Close the shared session now (removes GNOME's sharing indicator). The next use re-creates it.
pub fn close_shared() {
    let s = SHARED.lock().unwrap_or_else(|e| e.into_inner()).take();
    drop(s);
}

/// Forget the session if `s` is the current one (called after a D-Bus error on it).
pub fn invalidate(s: &Arc<MutterSession>) {
    let mut g = SHARED.lock().unwrap_or_else(|e| e.into_inner());
    if g.as_ref().is_some_and(|c| Arc::ptr_eq(c, s)) {
        *g = None;
    }
}

impl MutterSession {
    fn create() -> Result<Self> {
        let t0 = Instant::now();
        let conn =
            Connection::session().map_err(|e| Error::Unavailable(format!("session bus: {e}")))?;
        let monitor = primary_monitor(&conn)?;
        let rd: OwnedObjectPath = conn
            .call_method(Some(RD_NAME), RD_PATH, Some(RD_NAME), "CreateSession", &())
            .map_err(|e| Error::Unavailable(format!("Mutter RemoteDesktop.CreateSession: {e}")))?
            .body()
            .deserialize()
            .map_err(dbus_err)?;
        let rd_proxy = Proxy::new(&conn, RD_NAME, rd.clone(), RD_SESSION).map_err(dbus_err)?;
        let sid: String = rd_proxy.get_property("SessionId").map_err(dbus_err)?;
        let mut props: HashMap<&str, Value> = HashMap::new();
        props.insert("remote-desktop-session-id", Value::from(sid.as_str()));
        let sc: OwnedObjectPath = conn
            .call_method(
                Some(SC_NAME),
                SC_PATH,
                Some(SC_NAME),
                "CreateSession",
                &(props,),
            )
            .map_err(dbus_err)?
            .body()
            .deserialize()
            .map_err(dbus_err)?;
        let mut rprops: HashMap<&str, Value> = HashMap::new();
        rprops.insert("cursor-mode", Value::U32(2)); // metadata: not drawn, position in SPA_META_Cursor
        let stream: OwnedObjectPath = conn
            .call_method(
                Some(SC_NAME),
                sc.as_str(),
                Some("org.gnome.Mutter.ScreenCast.Session"),
                "RecordMonitor",
                &(monitor.connector.as_str(), rprops),
            )
            .map_err(dbus_err)?
            .body()
            .deserialize()
            .map_err(dbus_err)?;
        let stream_proxy = Proxy::new(
            &conn,
            SC_NAME,
            stream.clone(),
            "org.gnome.Mutter.ScreenCast.Stream",
        )
        .map_err(dbus_err)?;
        let mut added = stream_proxy
            .receive_signal("PipeWireStreamAdded")
            .map_err(dbus_err)?;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::Builder::new()
            .name("od-screen-mutter-sig".into())
            .spawn(move || {
                if let Some(m) = added.next() {
                    let _ = tx.send(m.body().deserialize::<u32>().ok());
                }
            })
            .map_err(|e| Error::Backend(format!("spawn: {e}")))?;
        // Mutter closes sessions on screen lock / monitor change: watch for it.
        let closed = Arc::new(AtomicBool::new(false));
        {
            let mut it = rd_proxy.receive_signal("Closed").map_err(dbus_err)?;
            let c = closed.clone();
            std::thread::Builder::new()
                .name("od-screen-mutter-closed".into())
                .spawn(move || {
                    if it.next().is_some() {
                        log::warn!("od-screen gnome: Mutter closed the remote desktop session");
                        c.store(true, Ordering::SeqCst);
                    }
                })
                .map_err(|e| Error::Backend(format!("spawn: {e}")))?;
        }
        conn.call_method(Some(RD_NAME), rd.as_str(), Some(RD_SESSION), "Start", &())
            .map_err(dbus_err)?;
        let node = rx
            .recv_timeout(Duration::from_secs(5))
            .ok()
            .flatten()
            .ok_or_else(|| Error::Backend("Mutter did not announce the PipeWire stream".into()))?;
        let shared = Arc::new(Shared {
            latest: Mutex::new(Latest::default()),
            cond: Condvar::new(),
        });
        let (stop_tx, stop_rx) = pw::channel::channel::<()>();
        let sh = shared.clone();
        let th = std::thread::Builder::new()
            .name("od-screen-pipewire".into())
            .spawn(move || {
                if let Err(e) = pw_main(node, sh.clone(), stop_rx) {
                    sh.lock().error = Some(format!("PipeWire: {e}"));
                }
                let mut l = sh.lock();
                l.stopped = true;
                drop(l);
                sh.cond.notify_all();
            })
            .map_err(|e| Error::Backend(format!("spawn: {e}")))?;
        let s = Self {
            conn,
            rd,
            stream_path: stream.as_str().to_string(),
            monitor,
            shared,
            closed,
            abs_warm: AtomicBool::new(false),
            clip: Arc::new(Mutex::new(None)),
            clip_enabled: AtomicBool::new(false),
            pw_stop: Mutex::new(Some(stop_tx)),
            pw_thread: Mutex::new(Some(th)),
        };
        s.wait_frame(Duration::from_secs(5))?;
        // Mutter creates the virtual pointer/keyboard on the first event and drops events sent
        // while doing so: warm both up with no-op events (1 px relative motion and back, Shift tap).
        for dx in [1.0f64, -1.0] {
            let _ = s.conn.call_method(
                Some(RD_NAME),
                s.rd.as_str(),
                Some(RD_SESSION),
                "NotifyPointerMotionRelative",
                &(dx, 0.0f64),
            );
            std::thread::sleep(Duration::from_millis(50));
        }
        let _ = s.keycode(42, true);
        let _ = s.keycode(42, false);
        std::thread::sleep(Duration::from_millis(150));
        log::info!(
            "od-screen gnome: Mutter session ready in {:?} (monitor {}, node {node}, {}x{})",
            t0.elapsed(),
            s.monitor.connector,
            s.size().0,
            s.size().1
        );
        Ok(s)
    }

    fn wait_frame(&self, timeout: Duration) -> Result<()> {
        let end = Instant::now() + timeout;
        let mut l = self.shared.lock();
        while l.held.is_none() {
            if let Some(e) = &l.error {
                return Err(Error::Backend(e.clone()));
            }
            if l.stopped {
                return Err(Error::Backend("PipeWire stream stopped".into()));
            }
            let now = Instant::now();
            if now >= end {
                return Err(Error::Backend(
                    "no frame from the Mutter screen cast stream".into(),
                ));
            }
            l = self
                .shared
                .cond
                .wait_timeout(l, end - now)
                .unwrap_or_else(|e| e.into_inner())
                .0;
        }
        Ok(())
    }

    pub fn alive(&self) -> bool {
        let l = self.shared.lock();
        !self.closed.load(Ordering::SeqCst) && !l.stopped && l.error.is_none()
    }

    fn why_dead(&self) -> String {
        let l = self.shared.lock();
        if self.closed.load(Ordering::SeqCst) {
            "closed by Mutter".into()
        } else {
            l.error.clone().unwrap_or_else(|| "stream stopped".into())
        }
    }

    /// Stream size (physical px of the recorded monitor).
    pub fn size(&self) -> (u32, u32) {
        let l = self.shared.lock();
        (l.width, l.height)
    }

    /// Number of frames received so far (changes when the screen changes).
    pub fn frame_count(&self) -> u64 {
        self.shared.lock().frames
    }

    /// Last cursor position from the stream metadata (stream coordinates), if Mutter sent one.
    pub fn cursor(&self) -> Option<(i32, i32)> {
        self.shared.lock().cursor
    }

    /// Whether the stream buffers carry cursor metadata at all.
    pub fn cursor_meta_negotiated(&self) -> bool {
        self.shared.lock().cursor_meta
    }

    /// Copy the latest frame as tightly packed BGRA.
    pub fn frame(&self) -> Result<RawImage> {
        let l = self.shared.lock();
        let Some(h) = &l.held else {
            return Err(Error::Backend(
                l.error.clone().unwrap_or_else(|| "no frame yet".into()),
            ));
        };
        let (w, hgt) = (l.width as usize, l.height as usize);
        // SAFETY: the buffer is held (not re-queued) while we hold the mutex.
        unsafe {
            let buf = (*h.0).buffer;
            let d = &*(*buf).datas;
            let chunk = &*d.chunk;
            if d.data.is_null() {
                return Err(Error::Backend("unmapped (DMA-BUF) frame".into()));
            }
            let stride = if chunk.stride > 0 {
                chunk.stride as usize
            } else {
                w * 4
            };
            let base = (d.data as *const u8).add(chunk.offset as usize % d.maxsize.max(1) as usize);
            let avail = d.maxsize as usize - (chunk.offset as usize % d.maxsize.max(1) as usize);
            if stride * (hgt.saturating_sub(1)) + w * 4 > avail {
                return Err(Error::Backend("short frame buffer".into()));
            }
            let mut out = vec![0u8; w * hgt * 4];
            for y in 0..hgt {
                let src = std::slice::from_raw_parts(base.add(y * stride), w * 4);
                out[y * w * 4..(y + 1) * w * 4].copy_from_slice(src);
            }
            if l.rgb {
                for px in out.chunks_exact_mut(4) {
                    px.swap(0, 2);
                }
            }
            Ok(RawImage {
                width: w as u32,
                height: hgt as u32,
                data: out,
            })
        }
    }

    fn rd_call<B: serde::Serialize + zbus::zvariant::DynamicType>(
        &self,
        method: &str,
        body: &B,
    ) -> Result<()> {
        self.conn
            .call_method(
                Some(RD_NAME),
                self.rd.as_str(),
                Some(RD_SESSION),
                method,
                body,
            )
            .map(|_| ())
            .map_err(|e| {
                self.closed.store(true, Ordering::SeqCst); // force re-creation on next use
                dbus_err(e)
            })
    }

    /// Absolute pointer motion in stream coordinates.
    pub fn pointer_motion(&self, x: f64, y: f64) -> Result<()> {
        // Mutter drops the first absolute motion of a session (it sets up the stream-mapped
        // absolute device): send it twice the first time.
        if !self.abs_warm.swap(true, Ordering::SeqCst) {
            self.rd_call(
                "NotifyPointerMotionAbsolute",
                &(self.stream_path.as_str(), x, y),
            )?;
            std::thread::sleep(Duration::from_millis(60));
        }
        self.rd_call(
            "NotifyPointerMotionAbsolute",
            &(self.stream_path.as_str(), x, y),
        )
    }
    /// evdev button code (BTN_LEFT = 0x110, BTN_RIGHT = 0x111, BTN_MIDDLE = 0x112).
    pub fn pointer_button(&self, code: i32, down: bool) -> Result<()> {
        self.rd_call("NotifyPointerButton", &(code, down))
    }
    /// axis 0 = vertical (+ = down), 1 = horizontal (+ = right).
    pub fn pointer_axis_discrete(&self, axis: u32, steps: i32) -> Result<()> {
        self.rd_call("NotifyPointerAxisDiscrete", &(axis, steps))
    }
    pub fn keysym(&self, keysym: u32, down: bool) -> Result<()> {
        self.rd_call("NotifyKeyboardKeysym", &(keysym, down))
    }
    /// evdev keycode.
    pub fn keycode(&self, keycode: u32, down: bool) -> Result<()> {
        self.rd_call("NotifyKeyboardKeycode", &(keycode, down))
    }

    /// Make `text` the clipboard content (served through the RemoteDesktop clipboard API until
    /// replaced by someone else). The caller then sends the paste shortcut.
    pub fn set_clipboard_text(&self, text: &str) -> Result<()> {
        *self.clip.lock().unwrap_or_else(|e| e.into_inner()) = Some(text.to_string());
        if !self.clip_enabled.swap(true, Ordering::SeqCst) {
            let call = |m: &str| -> Result<()> {
                let opts: HashMap<&str, Value> = HashMap::new();
                self.conn
                    .call_method(
                        Some(RD_NAME),
                        self.rd.as_str(),
                        Some(RD_SESSION),
                        m,
                        &(opts,),
                    )
                    .map(|_| ())
                    .map_err(dbus_err)
            };
            let proxy =
                Proxy::new(&self.conn, RD_NAME, self.rd.clone(), RD_SESSION).map_err(dbus_err)?;
            let it = proxy
                .receive_signal("SelectionTransfer")
                .map_err(dbus_err)?;
            let (conn, rd, clip) = (self.conn.clone(), self.rd.clone(), self.clip.clone());
            std::thread::Builder::new()
                .name("od-screen-clipboard".into())
                .spawn(move || {
                    for m in it {
                        let Ok((mime, serial)) = m.body().deserialize::<(String, u32)>() else {
                            continue;
                        };
                        let data = clip
                            .lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .clone()
                            .unwrap_or_default();
                        let r = conn
                            .call_method(
                                Some(RD_NAME),
                                rd.as_str(),
                                Some(RD_SESSION),
                                "SelectionWrite",
                                &(serial,),
                            )
                            .and_then(|m| m.body().deserialize::<zbus::zvariant::OwnedFd>());
                        let ok = match r {
                            Ok(fd) => {
                                use std::io::Write as _;
                                let mut f = std::fs::File::from(std::os::fd::OwnedFd::from(fd));
                                f.write_all(data.as_bytes()).is_ok()
                            }
                            Err(e) => {
                                log::warn!("od-screen gnome: SelectionWrite({mime}): {e}");
                                false
                            }
                        };
                        let _ = conn.call_method(
                            Some(RD_NAME),
                            rd.as_str(),
                            Some(RD_SESSION),
                            "SelectionWriteDone",
                            &(serial, ok),
                        );
                    }
                })
                .map_err(|e| Error::Backend(format!("spawn: {e}")))?;
            call("EnableClipboard")?;
        }
        let mut opts: HashMap<&str, Value> = HashMap::new();
        opts.insert(
            "mime-types",
            Value::from(vec![
                "text/plain;charset=utf-8",
                "text/plain",
                "UTF8_STRING",
                "STRING",
                "TEXT",
            ]),
        );
        self.conn
            .call_method(
                Some(RD_NAME),
                self.rd.as_str(),
                Some(RD_SESSION),
                "SetSelection",
                &(opts,),
            )
            .map(|_| ())
            .map_err(dbus_err)
    }
}

impl Drop for MutterSession {
    fn drop(&mut self) {
        if let Some(tx) = self
            .pw_stop
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = tx.send(());
        }
        if let Some(t) = self
            .pw_thread
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
        {
            let _ = t.join();
        }
        let _ = self.conn.call_method(
            Some(RD_NAME),
            self.rd.as_str(),
            Some(RD_SESSION),
            "Stop",
            &(),
        );
        log::info!("od-screen gnome: Mutter session closed");
    }
}

// ---------------------------------------------------------------- PipeWire thread

fn serialize_pod(v: spa::pod::Value) -> Vec<u8> {
    spa::pod::serialize::PodSerializer::serialize(std::io::Cursor::new(Vec::new()), &v)
        .expect("pod")
        .0
        .into_inner()
}

fn format_pod(with_max_rate: bool) -> Vec<u8> {
    use spa::param::format::{FormatProperties, MediaSubtype, MediaType};
    use spa::param::video::VideoFormat;
    use spa::utils::{Fraction, Rectangle};
    let mut obj = spa::pod::object!(
        spa::utils::SpaTypes::ObjectParamFormat,
        spa::param::ParamType::EnumFormat,
        spa::pod::property!(FormatProperties::MediaType, Id, MediaType::Video),
        spa::pod::property!(FormatProperties::MediaSubtype, Id, MediaSubtype::Raw),
        spa::pod::property!(
            FormatProperties::VideoFormat,
            Choice,
            Enum,
            Id,
            VideoFormat::BGRx,
            VideoFormat::BGRx,
            VideoFormat::BGRA,
            VideoFormat::RGBx,
            VideoFormat::RGBA
        ),
        spa::pod::property!(
            FormatProperties::VideoSize,
            Choice,
            Range,
            Rectangle,
            Rectangle {
                width: 1920,
                height: 1080
            },
            Rectangle {
                width: 1,
                height: 1
            },
            Rectangle {
                width: 16384,
                height: 16384
            }
        ),
        spa::pod::property!(
            FormatProperties::VideoFramerate,
            Choice,
            Range,
            Fraction,
            Fraction { num: 0, denom: 1 },
            Fraction { num: 0, denom: 1 },
            Fraction {
                num: 1000,
                denom: 1
            }
        ),
    );
    if with_max_rate {
        obj.properties.push(spa::pod::property!(
            FormatProperties::VideoMaxFramerate,
            Choice,
            Range,
            Fraction,
            Fraction {
                num: MAX_FPS,
                denom: 1
            },
            Fraction { num: 1, denom: 1 },
            Fraction {
                num: MAX_FPS,
                denom: 1
            }
        ));
    }
    serialize_pod(spa::pod::Value::Object(obj))
}

fn cursor_meta_pod() -> Vec<u8> {
    use spa::sys;
    let sz = |w: usize| {
        (std::mem::size_of::<sys::spa_meta_cursor>()
            + std::mem::size_of::<sys::spa_meta_bitmap>()
            + w * w * 4) as i32
    };
    use spa::utils::{Choice, ChoiceEnum, ChoiceFlags};
    let size = spa::pod::Value::Choice(spa::pod::ChoiceValue::Int(Choice(
        ChoiceFlags::empty(),
        ChoiceEnum::Range {
            default: sz(64),
            min: sz(1),
            max: sz(1024),
        },
    )));
    serialize_pod(spa::pod::Value::Object(spa::pod::Object {
        type_: sys::SPA_TYPE_OBJECT_ParamMeta,
        id: sys::SPA_PARAM_Meta,
        properties: vec![
            spa::pod::Property {
                key: sys::SPA_PARAM_META_type,
                flags: spa::pod::PropertyFlags::empty(),
                value: spa::pod::Value::Id(spa::utils::Id(sys::SPA_META_Cursor)),
            },
            spa::pod::Property {
                key: sys::SPA_PARAM_META_size,
                flags: spa::pod::PropertyFlags::empty(),
                value: size,
            },
        ],
    }))
}

fn pw_main(
    node: u32,
    sh: Arc<Shared>,
    stop: pw::channel::Receiver<()>,
) -> std::result::Result<(), pw::Error> {
    pw::init();
    let ml = pw::main_loop::MainLoopRc::new(None)?;
    let ctx = pw::context::ContextRc::new(&ml, None)?;
    let core = ctx.connect_rc(None)?;
    let _stop = stop.attach(ml.loop_(), {
        let ml = ml.clone();
        move |_| ml.quit()
    });
    let stream = pw::stream::StreamBox::new(
        &core,
        "opendive-screen",
        pw::properties::properties! {
            *pw::keys::MEDIA_TYPE => "Video",
            *pw::keys::MEDIA_CATEGORY => "Capture",
            *pw::keys::MEDIA_ROLE => "Screen",
        },
    )?;
    let sh_state = sh.clone();
    let sh_param = sh.clone();
    let sh_proc = sh.clone();
    let sh_rm = sh.clone();
    let _listener = stream
        .add_local_listener_with_user_data(())
        .state_changed(move |_, _, old, new| {
            log::debug!("od-screen gnome: PipeWire stream {old:?} -> {new:?}");
            if let pw::stream::StreamState::Error(e) = new {
                sh_state.lock().error = Some(format!("PipeWire stream error: {e}"));
                sh_state.cond.notify_all();
            }
        })
        .param_changed(move |stream, _, id, param| {
            let Some(param) = param else { return };
            if id != spa::param::ParamType::Format.as_raw() {
                return;
            }
            let mut info = spa::param::video::VideoInfoRaw::default();
            if info.parse(param).is_err() {
                return;
            }
            {
                let mut l = sh_param.lock();
                l.width = info.size().width;
                l.height = info.size().height;
                l.rgb = matches!(
                    info.format(),
                    spa::param::video::VideoFormat::RGBx | spa::param::video::VideoFormat::RGBA
                );
            }
            log::debug!(
                "od-screen gnome: stream format {:?} {}x{}",
                info.format(),
                info.size().width,
                info.size().height
            );
            let meta = cursor_meta_pod();
            if let Some(p) = spa::pod::Pod::from_bytes(&meta) {
                let _ = stream.update_params(&mut [p]);
            }
        })
        .remove_buffer(move |_, _, b| {
            // renegotiation frees the buffers: never keep a dangling held pointer
            let mut l = sh_rm.lock();
            if l.held.as_ref().is_some_and(|h| h.0 == b) {
                l.held = None;
            }
        })
        .process(move |stream, _| {
            // Drain the queue; keep the newest frame buffer held, re-queue everything else.
            loop {
                // SAFETY: raw buffer API; every dequeued buffer is either re-queued here or
                // stored in `held` (re-queued when replaced, or on shutdown).
                let b = unsafe { stream.dequeue_raw_buffer() };
                if b.is_null() {
                    break;
                }
                unsafe {
                    let buf = (*b).buffer;
                    let cur = spa::sys::spa_buffer_find_meta_data(
                        buf,
                        spa::sys::SPA_META_Cursor,
                        std::mem::size_of::<spa::sys::spa_meta_cursor>(),
                    ) as *const spa::sys::spa_meta_cursor;
                    let mut l = sh_proc.lock();
                    if !cur.is_null() {
                        l.cursor_meta = true;
                        if (*cur).id != 0 {
                            l.cursor = Some(((*cur).position.x, (*cur).position.y));
                        }
                    }
                    let has_frame = (*buf).n_datas > 0 && {
                        let d = &*(*buf).datas;
                        !d.chunk.is_null()
                            && !d.data.is_null()
                            && (*d.chunk).size > 0
                            && ((*d.chunk).flags & spa::sys::SPA_CHUNK_FLAG_CORRUPTED as i32) == 0
                    };
                    if has_frame && l.width > 0 {
                        if let Some(old) = l.held.replace(HeldBuf(b)) {
                            stream.queue_raw_buffer(old.0);
                        }
                        l.frames += 1;
                        drop(l);
                        sh_proc.cond.notify_all();
                    } else {
                        drop(l);
                        stream.queue_raw_buffer(b);
                    }
                }
            }
        })
        .register()?;
    let f1 = format_pod(true);
    let f2 = format_pod(false);
    let mut params = [
        spa::pod::Pod::from_bytes(&f1).expect("pod"),
        spa::pod::Pod::from_bytes(&f2).expect("pod"),
    ];
    stream.connect(
        spa::utils::Direction::Input,
        Some(node),
        pw::stream::StreamFlags::AUTOCONNECT | pw::stream::StreamFlags::MAP_BUFFERS,
        &mut params,
    )?;
    ml.run();
    // shutting down: give the held buffer back before the stream goes away
    let mut l = sh.lock();
    if let Some(h) = l.held.take() {
        unsafe { stream.queue_raw_buffer(h.0) };
    }
    l.stopped = true;
    drop(l);
    let _ = stream.disconnect();
    Ok(())
}

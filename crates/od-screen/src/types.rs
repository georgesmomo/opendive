//! Public data types. They serialize to exactly the JSON shapes of
//! `packages/core/src/contracts/platform.ts` (camelCase, TS unions).

use serde::{Deserialize, Deserializer, Serialize, Serializer};

/// Deserialize any JSON number (the TS side may send `12.6`) as a rounded `i32`.
pub fn de_i32<'de, D: Deserializer<'de>>(d: D) -> Result<i32, D::Error> {
    let v = f64::deserialize(d)?;
    if !v.is_finite() {
        return Err(serde::de::Error::custom("coordinate must be finite"));
    }
    Ok(v.round().clamp(i32::MIN as f64, i32::MAX as f64) as i32)
}

/// Deserialize any non-negative JSON number as a rounded `u32`.
pub fn de_u32<'de, D: Deserializer<'de>>(d: D) -> Result<u32, D::Error> {
    let v = f64::deserialize(d)?;
    if !v.is_finite() || v < 0.0 {
        return Err(serde::de::Error::custom("expected a non-negative number"));
    }
    Ok(v.round().min(u32::MAX as f64) as u32)
}

/// A point in physical pixels of the virtual desktop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub struct Point {
    #[serde(deserialize_with = "de_i32")]
    pub x: i32,
    #[serde(deserialize_with = "de_i32")]
    pub y: i32,
}

impl Point {
    pub const fn new(x: i32, y: i32) -> Self {
        Self { x, y }
    }
}

/// A rectangle in physical pixels of the virtual desktop.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub struct Rect {
    #[serde(deserialize_with = "de_i32")]
    pub x: i32,
    #[serde(deserialize_with = "de_i32")]
    pub y: i32,
    #[serde(deserialize_with = "de_u32")]
    pub width: u32,
    #[serde(deserialize_with = "de_u32")]
    pub height: u32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, width: u32, height: u32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }
    pub fn right(&self) -> i64 {
        self.x as i64 + self.width as i64
    }
    pub fn bottom(&self) -> i64 {
        self.y as i64 + self.height as i64
    }
    pub fn is_empty(&self) -> bool {
        self.width == 0 || self.height == 0
    }
    pub fn contains(&self, p: Point) -> bool {
        (p.x as i64) >= self.x as i64
            && (p.x as i64) < self.right()
            && (p.y as i64) >= self.y as i64
            && (p.y as i64) < self.bottom()
    }
    /// Intersection, `None` when empty.
    pub fn intersect(&self, o: &Rect) -> Option<Rect> {
        let x0 = (self.x as i64).max(o.x as i64);
        let y0 = (self.y as i64).max(o.y as i64);
        let x1 = self.right().min(o.right());
        let y1 = self.bottom().min(o.bottom());
        (x1 > x0 && y1 > y0)
            .then(|| Rect::new(x0 as i32, y0 as i32, (x1 - x0) as u32, (y1 - y0) as u32))
    }
    /// Smallest rect containing both.
    pub fn union(&self, o: &Rect) -> Rect {
        if self.is_empty() {
            return *o;
        }
        if o.is_empty() {
            return *self;
        }
        let x0 = (self.x as i64).min(o.x as i64);
        let y0 = (self.y as i64).min(o.y as i64);
        let x1 = self.right().max(o.right());
        let y1 = self.bottom().max(o.bottom());
        Rect::new(x0 as i32, y0 as i32, (x1 - x0) as u32, (y1 - y0) as u32)
    }
    pub fn center(&self) -> Point {
        Point::new(
            self.x + (self.width / 2) as i32,
            self.y + (self.height / 2) as i32,
        )
    }
}

/// What to capture. JSON: `"active-window" | "primary-screen" | "all-screens" | {"display": n}`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum CaptureTarget {
    ActiveWindow,
    PrimaryScreen,
    AllScreens,
    /// Index into [`crate::Screen::displays`].
    Display(u32),
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum CaptureTargetRepr {
    Named(NamedTarget),
    Display {
        #[serde(deserialize_with = "de_u32")]
        display: u32,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum NamedTarget {
    ActiveWindow,
    PrimaryScreen,
    AllScreens,
}

impl Serialize for CaptureTarget {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let r = match *self {
            CaptureTarget::ActiveWindow => CaptureTargetRepr::Named(NamedTarget::ActiveWindow),
            CaptureTarget::PrimaryScreen => CaptureTargetRepr::Named(NamedTarget::PrimaryScreen),
            CaptureTarget::AllScreens => CaptureTargetRepr::Named(NamedTarget::AllScreens),
            CaptureTarget::Display(display) => CaptureTargetRepr::Display { display },
        };
        r.serialize(s)
    }
}
impl<'de> Deserialize<'de> for CaptureTarget {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        Ok(match CaptureTargetRepr::deserialize(d)? {
            CaptureTargetRepr::Named(NamedTarget::ActiveWindow) => CaptureTarget::ActiveWindow,
            CaptureTargetRepr::Named(NamedTarget::PrimaryScreen) => CaptureTarget::PrimaryScreen,
            CaptureTargetRepr::Named(NamedTarget::AllScreens) => CaptureTarget::AllScreens,
            CaptureTargetRepr::Display { display } => CaptureTarget::Display(display),
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ImageFormat {
    #[default]
    Jpeg,
    Webp,
    Png,
}

impl ImageFormat {
    pub fn mime(self) -> &'static str {
        match self {
            ImageFormat::Jpeg => "image/jpeg",
            ImageFormat::Webp => "image/webp",
            ImageFormat::Png => "image/png",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureOptions {
    pub target: CaptureTarget,
    /// Downscale so the encoded image is at most this wide (never upscale). 0 = no limit.
    #[serde(deserialize_with = "de_u32")]
    pub max_width: u32,
    pub format: ImageFormat,
    /// 1..100, ignored for png.
    #[serde(deserialize_with = "de_u32")]
    pub quality: u32,
    /// Keep OpenDive's own windows out of the picture when the OS allows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hide_self: Option<bool>,
}

impl Default for CaptureOptions {
    fn default() -> Self {
        Self {
            target: CaptureTarget::PrimaryScreen,
            max_width: 1280,
            format: ImageFormat::Jpeg,
            quality: 70,
            hide_self: None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    pub id: String,
    pub title: String,
    /// Executable / app name, lower-case, without extension (e.g. "firefox").
    pub app: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    pub bounds: Rect,
    pub focused: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DisplayInfo {
    pub index: u32,
    pub name: String,
    pub bounds: Rect,
    pub scale_factor: f64,
    pub primary: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub id: String,
    /// Unix epoch milliseconds.
    pub taken_at: u64,
    pub mime: String,
    pub data_base64: String,
    /// Encoded image size in px.
    pub width: u32,
    pub height: u32,
    /// Region of the virtual desktop covered by the image.
    pub screen_rect: Rect,
    /// 0..1 share of pixels that differ from the previous frame captured for the same target (1 for the first).
    pub change_ratio: f32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_window: Option<WindowInfo>,
    /// Coarse luma grid of the captured region (`"32x18:<hex>"`, see `imaging::signature`): lets the
    /// agent tell "same screen as before" from "something changed" without decoding the image.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signature: Option<String>,
}

/// Windows / processes that `hide_self` keeps out of captures (see crate docs for what each OS allows).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Exclusion {
    /// Native window ids, as reported in [`WindowInfo::id`].
    pub window_ids: Vec<String>,
    pub pids: Vec<u32>,
}

impl Exclusion {
    /// Exclude every window of the current process.
    pub fn own_process() -> Self {
        Self {
            window_ids: vec![],
            pids: vec![std::process::id()],
        }
    }
    pub fn is_empty(&self) -> bool {
        self.window_ids.is_empty() && self.pids.is_empty()
    }
    pub fn matches(&self, w: &WindowInfo) -> bool {
        self.window_ids.iter().any(|id| id == &w.id)
            || w.pid.is_some_and(|p| self.pids.contains(&p))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn capture_target_json() {
        for (t, j) in [
            (CaptureTarget::ActiveWindow, json!("active-window")),
            (CaptureTarget::PrimaryScreen, json!("primary-screen")),
            (CaptureTarget::AllScreens, json!("all-screens")),
            (CaptureTarget::Display(2), json!({"display": 2})),
        ] {
            assert_eq!(serde_json::to_value(t).unwrap(), j);
            assert_eq!(serde_json::from_value::<CaptureTarget>(j).unwrap(), t);
        }
        assert!(serde_json::from_value::<CaptureTarget>(json!("screen")).is_err());
    }

    #[test]
    fn capture_options_json() {
        let j = json!({"target": "active-window", "maxWidth": 1280, "format": "jpeg", "quality": 70, "hideSelf": true});
        let o: CaptureOptions = serde_json::from_value(j.clone()).unwrap();
        assert_eq!(o.target, CaptureTarget::ActiveWindow);
        assert_eq!(o.max_width, 1280);
        assert_eq!(o.format, ImageFormat::Jpeg);
        assert_eq!(o.hide_self, Some(true));
        assert_eq!(serde_json::to_value(&o).unwrap(), j);
        let o: CaptureOptions = serde_json::from_value(
            json!({"target": {"display": 1}, "maxWidth": 800.0, "format": "webp", "quality": 50}),
        )
        .unwrap();
        assert_eq!(o.target, CaptureTarget::Display(1));
        assert_eq!(o.hide_self, None);
        assert_eq!(o.max_width, 800);
    }

    #[test]
    fn frame_json() {
        let f = Frame {
            id: "f1".into(),
            taken_at: 1700000000000,
            mime: "image/jpeg".into(),
            data_base64: "AA==".into(),
            width: 1280,
            height: 720,
            screen_rect: Rect::new(0, 0, 1920, 1080),
            change_ratio: 1.0,
            active_window: Some(WindowInfo {
                id: "42".into(),
                title: "xterm".into(),
                app: "xterm".into(),
                pid: Some(7),
                bounds: Rect::new(-10, 20, 300, 200),
                focused: true,
            }),
            signature: None,
        };
        assert_eq!(
            serde_json::to_value(&f).unwrap(),
            json!({
                "id": "f1", "takenAt": 1700000000000u64, "mime": "image/jpeg", "dataBase64": "AA==",
                "width": 1280, "height": 720,
                "screenRect": {"x": 0, "y": 0, "width": 1920, "height": 1080},
                "changeRatio": 1.0,
                "activeWindow": {"id": "42", "title": "xterm", "app": "xterm", "pid": 7,
                    "bounds": {"x": -10, "y": 20, "width": 300, "height": 200}, "focused": true}
            })
        );
        let mut f2 = f.clone();
        f2.active_window = None;
        let v = serde_json::to_value(&f2).unwrap();
        assert!(v.get("activeWindow").is_none());
        assert_eq!(
            serde_json::from_value::<Frame>(serde_json::to_value(&f).unwrap()).unwrap(),
            f
        );
    }

    #[test]
    fn display_json() {
        let d = DisplayInfo {
            index: 0,
            name: "eDP-1".into(),
            bounds: Rect::new(0, 0, 1920, 1080),
            scale_factor: 1.25,
            primary: true,
        };
        assert_eq!(
            serde_json::to_value(&d).unwrap(),
            json!({"index": 0, "name": "eDP-1", "bounds": {"x": 0, "y": 0, "width": 1920, "height": 1080}, "scaleFactor": 1.25, "primary": true})
        );
    }

    #[test]
    fn window_without_pid_and_float_coords() {
        let w: WindowInfo = serde_json::from_value(json!({
            "id": "1", "title": "t", "app": "a", "bounds": {"x": 1.4, "y": -2.6, "width": 10, "height": 20}, "focused": false
        }))
        .unwrap();
        assert_eq!(w.pid, None);
        assert_eq!(w.bounds, Rect::new(1, -3, 10, 20));
        assert!(serde_json::to_value(&w).unwrap().get("pid").is_none());
    }

    #[test]
    fn rect_ops() {
        let a = Rect::new(0, 0, 100, 100);
        let b = Rect::new(50, -20, 100, 50);
        assert_eq!(a.intersect(&b), Some(Rect::new(50, 0, 50, 30)));
        assert_eq!(a.union(&b), Rect::new(0, -20, 150, 120));
        assert_eq!(a.intersect(&Rect::new(100, 0, 5, 5)), None);
        assert!(a.contains(Point::new(99, 0)) && !a.contains(Point::new(100, 0)));
    }
}

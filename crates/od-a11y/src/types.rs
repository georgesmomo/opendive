//! Public data types. They serialize (camelCase) to exactly the JSON shapes of
//! `packages/core/src/contracts/platform.ts` (`A11yOptions`, `A11ySnapshot`,
//! `A11yNode`, `WindowInfo`, `Rect`), so the Tauri layer can return them as-is.

use serde::{Deserialize, Serialize};

/// Physical pixels of the virtual desktop (see [`CoordSpace`] for the Wayland caveat).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
}

impl Rect {
    pub const fn new(x: i32, y: i32, width: i32, height: i32) -> Self {
        Self {
            x,
            y,
            width,
            height,
        }
    }
    pub fn is_empty(&self) -> bool {
        self.width <= 0 || self.height <= 0
    }
    pub fn right(&self) -> i32 {
        self.x.saturating_add(self.width)
    }
    pub fn bottom(&self) -> i32 {
        self.y.saturating_add(self.height)
    }
    pub fn intersects(&self, o: &Rect) -> bool {
        !self.is_empty()
            && !o.is_empty()
            && self.x < o.right()
            && o.x < self.right()
            && self.y < o.bottom()
            && o.y < self.bottom()
    }
    pub fn center(&self) -> (i32, i32) {
        (self.x + self.width / 2, self.y + self.height / 2)
    }
}

/// `WindowInfo` of the contract.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    /// Backend-specific id (`atspi:<bus name><object path>`, `uia:<runtime id>`, `ax:<pid>:<n>`).
    /// It is *not* an X11/HWND/CGWindowID; match windows across crates by `pid` + `title`.
    pub id: String,
    pub title: String,
    /// Executable name, lower-case, without extension.
    pub app: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    pub bounds: Rect,
    pub focused: bool,
}

/// `A11yNode` of the contract.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct A11yNode {
    /// Snapshot-local id ("1", "2", …), in breadth-first order. Stable within one snapshot only.
    pub id: String,
    /// Id of the nearest *kept* ancestor (after `interactiveOnly` filtering).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<String>,
    /// Normalised lower-case role shared across OSes (see [`crate::roles`]).
    pub role: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub bounds: Rect,
    /// Normalised states: focused, focusable, enabled, disabled, checked, mixed, pressed,
    /// selected, selectable, expanded, collapsed, editable, readonly, multiline, required,
    /// invalid, modal, active, busy, visited, haspopup, offscreen.
    pub states: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "kebab-case")]
pub enum A11yScope {
    /// The focused top-level window of the focused application.
    #[default]
    ActiveWindow,
    /// All visible top-level windows.
    Screen,
}

/// Coordinate space of every `bounds` in a snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CoordSpace {
    /// Physical pixels of the virtual desktop (what the contract promises).
    Screen,
    /// Relative to the top-left corner of the node's top-level window (the window's
    /// own surface, in the toolkit's logical pixels). Happens for native Wayland
    /// clients, which do not know where the compositor placed them. Add the window's
    /// screen origin (e.g. from a window capture) to get screen coordinates; see
    /// [`A11ySnapshot::translate`].
    Window,
}

/// `A11yOptions` of the contract (+ one optional Rust-side extension).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct A11yOptions {
    pub scope: A11yScope,
    pub max_nodes: u32,
    /// Keep only actionable / text-bearing nodes that are on screen.
    pub interactive_only: bool,
    /// Extension (not in the TS contract): wall-clock budget for the whole snapshot.
    /// Default [`DEFAULT_TIME_BUDGET_MS`]. When exceeded, the partial result is returned
    /// with `truncated: true`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_budget_ms: Option<u64>,
    /// Additive optional contract field: the window the caller is working in. Read instead of the
    /// active window when that one is unknown or belongs to this process (OpenDive's own panel);
    /// the snapshot's `window.focused` is then false.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<TargetWindow>,
}

/// The window an agent is working in (the last one it acted in or saw focused), matched by
/// backend id, else pid + title, else the largest window of that pid. Only a window that still
/// exists and shows is used.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TargetWindow {
    /// [`WindowInfo::id`] from an earlier snapshot (`atspi:…`); ids of other backends never match.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pid: Option<u32>,
    #[serde(default)]
    pub title: String,
}

/// Default wall-clock budget of a snapshot.
pub const DEFAULT_TIME_BUDGET_MS: u64 = 800;

impl Default for A11yOptions {
    fn default() -> Self {
        Self {
            scope: A11yScope::ActiveWindow,
            max_nodes: 300,
            interactive_only: true,
            time_budget_ms: None,
            target: None,
        }
    }
}

impl A11yOptions {
    pub fn time_budget(&self) -> std::time::Duration {
        std::time::Duration::from_millis(
            self.time_budget_ms
                .unwrap_or(DEFAULT_TIME_BUDGET_MS)
                .max(50),
        )
    }
}

/// Options of [`crate::page_text`] (`PageTextOptions` of the TS contract).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageTextOptions {
    /// Cut the text at this many characters (default 60 000).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_chars: Option<u32>,
    /// Wall-clock budget (default 4 000 ms).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_budget_ms: Option<u64>,
    /// Same rule as [`A11yOptions::target`].
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<TargetWindow>,
}

/// Reading-order text of the document shown in the active window (a web page, a document…), with
/// its links / buttons / fields numbered `[#N …]` so they can be activated with
/// [`crate::activate_item`] (`PageText` of the TS contract).
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageText {
    /// Executable name of the application (e.g. `firefox`).
    pub app: String,
    /// Title of the active window.
    pub title: String,
    /// Address of the document when the application exposes it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    pub text: String,
    /// Number of `[#N]` items in `text`.
    pub items: u32,
    /// True when the text was cut (size, node or time budget).
    pub truncated: bool,
    /// Accessible objects read.
    pub nodes: u32,
    /// False when the window has no document node: `text` is then the text of the whole window.
    pub document: bool,
    /// False when the window read is the caller's target window, not the active one (see
    /// [`PageTextOptions::target`]).
    #[serde(default = "yes")]
    pub focused: bool,
}

fn yes() -> bool {
    true
}

/// `A11ySnapshot` of the contract.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct A11ySnapshot {
    /// Unix epoch, milliseconds.
    pub taken_at: u64,
    /// The active window (scope `active-window`), or the focused one if any (scope `screen`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<WindowInfo>,
    pub nodes: Vec<A11yNode>,
    /// True when the tree was cut: `maxNodes` reached, time budget exhausted, or an app
    /// stopped answering.
    pub truncated: bool,
    /// Coordinate space of the bounds (additive optional contract field; absent = screen).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coords: Option<CoordSpace>,
}

impl A11ySnapshot {
    /// Shift every bound (nodes + window) by `(dx, dy)` and mark the snapshot as screen
    /// coordinates. Use it when `coords == Some(Window)` and the window's screen origin
    /// is known from elsewhere.
    pub fn translate(&mut self, dx: i32, dy: i32) {
        for n in &mut self.nodes {
            n.bounds.x += dx;
            n.bounds.y += dy;
        }
        if let Some(w) = &mut self.window {
            w.bounds.x += dx;
            w.bounds.y += dy;
        }
        self.coords = Some(CoordSpace::Screen);
    }
}

pub(crate) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

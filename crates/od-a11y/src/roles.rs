//! Role / state normalisation tables for every backend.
//!
//! Normalised roles (lower-case, shared across OSes):
//! `window dialog alert button link textbox checkbox radio switch menuitem menu menubar tab
//! tablist combobox list listitem tree treeitem table row cell columnheader rowheader slider
//! spinbutton scrollbar progressbar heading text paragraph image canvas toolbar status
//! tooltip separator document terminal group generic application titlebar`.
//!
//! All tables are plain functions over ids/strings so they are unit-tested on any host.

/// How a normalised role is treated by the `interactiveOnly` filter.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoleClass {
    /// Actionable control: always kept when visible.
    Interactive,
    /// Carries meaningful text: kept when visible and it has a name / value.
    Text,
    /// Layout container: dropped unless focusable/actionable and named.
    Container,
    /// Top-level window / dialog root: always kept.
    Window,
}

pub fn role_class(role: &str) -> RoleClass {
    match role {
        "button" | "link" | "textbox" | "checkbox" | "radio" | "switch" | "menuitem" | "menu"
        | "tab" | "combobox" | "listitem" | "treeitem" | "slider" | "spinbutton" | "terminal"
        | "option" => RoleClass::Interactive,
        "text" | "heading" | "paragraph" | "image" | "alert" | "status" | "tooltip"
        | "progressbar" | "cell" | "columnheader" | "rowheader" | "document" | "titlebar"
        | "canvas" => RoleClass::Text,
        "window" | "dialog" => RoleClass::Window,
        _ => RoleClass::Container,
    }
}

// ───────────────────────────── AT-SPI (Linux) ─────────────────────────────

/// AT-SPI2 `AtspiRole` numeric value → normalised role.
/// Order checked against `atspi-constants.h` (at-spi2-core 2.5x).
pub fn atspi_role(id: u32) -> &'static str {
    match id {
        1 => "text",     // accelerator label
        2 => "alert",    // alert
        3 => "image",    // animation
        4 => "button",   // arrow
        5 => "table",    // calendar
        6 => "canvas",   // canvas
        7 => "checkbox", // check box
        8 => "menuitem", // check menu item
        9 => "dialog",   // color chooser
        10 => "columnheader",
        11 => "combobox",
        12 => "textbox", // date editor
        13 => "image",   // desktop icon
        14 => "window",  // desktop frame
        15 => "slider",  // dial
        16 => "dialog",
        17 => "generic", // directory pane
        18 => "canvas",  // drawing area
        19 => "dialog",  // file chooser
        20 => "generic", // filler
        21 => "generic", // focus traversable
        22 => "dialog",  // font chooser
        23 => "window",  // frame
        24 => "generic", // glass pane
        25 => "generic", // html container
        26 => "image",   // icon
        27 => "image",
        28 => "generic", // internal frame
        29 => "text",    // label
        30 => "generic", // layered pane
        31 => "list",
        32 => "listitem",
        33 => "menu",
        34 => "menubar",
        35 => "menuitem",
        36 => "generic", // option pane
        37 => "tab",     // page tab
        38 => "tablist", // page tab list
        39 => "generic", // panel
        40 => "textbox", // password text
        41 => "menu",    // popup menu
        42 => "progressbar",
        43 => "button", // (push) button
        44 => "radio",
        45 => "menuitem", // radio menu item
        46 => "generic",  // root pane
        47 => "rowheader",
        48 => "scrollbar",
        49 => "generic", // scroll pane
        50 => "separator",
        51 => "slider",
        52 => "spinbutton",
        53 => "generic", // split pane
        54 => "status",  // status bar
        55 => "table",
        56 => "cell",
        57 => "columnheader",
        58 => "rowheader",
        59 => "menuitem", // tearoff
        60 => "terminal",
        61 => "textbox", // text
        62 => "button",  // toggle button
        63 => "toolbar",
        64 => "tooltip",
        65 => "tree",
        66 => "tree",    // tree table
        67 => "generic", // unknown
        68 => "generic", // viewport
        69 => "window",
        70 => "generic", // extended
        71 => "group",   // header
        72 => "group",   // footer
        73 => "paragraph",
        74 => "generic", // ruler
        75 => "application",
        76 => "combobox", // autocomplete
        77 => "textbox",  // editbar
        78 => "group",    // embedded
        79 => "textbox",  // entry
        80 => "image",    // chart
        81 => "text",     // caption
        82 => "document", // document frame
        83 => "heading",
        84 => "group",   // page
        85 => "generic", // section
        86 => "generic", // redundant object
        87 => "group",   // form
        88 => "link",
        89 => "window", // input method window
        90 => "row",    // table row
        91 => "treeitem",
        92..=96 => "document",
        97 => "text",         // comment
        98 => "list",         // list box
        99 => "group",        // grouping
        100 => "image",       // image map
        101 => "alert",       // notification
        102 => "alert",       // info bar
        103 => "progressbar", // level bar
        104 => "titlebar",
        105 => "group",       // block quote
        106 | 107 => "group", // audio, video
        108 => "text",        // definition
        109 => "group",       // article
        110 => "group",       // landmark
        111 => "group",       // log
        112 => "group",       // marquee
        113 => "text",        // math
        114 => "slider",      // rating
        115 => "status",      // timer
        116 => "text",        // static
        117..=120 => "text",  // math fraction/root, sub/superscript
        121 => "list",        // description list
        122 => "text",        // description term
        123 => "text",        // description value
        124 => "text",        // footnote
        125..=128 => "text",  // content deletion/insertion, mark, suggestion
        129 => "button",      // push button menu
        130 => "switch",
        _ => "generic",
    }
}

/// AT-SPI2 `AtspiStateType` indices used below.
pub mod atspi_state {
    pub const ACTIVE: u32 = 1;
    pub const BUSY: u32 = 3;
    pub const CHECKED: u32 = 4;
    pub const COLLAPSED: u32 = 5;
    pub const DEFUNCT: u32 = 6;
    pub const EDITABLE: u32 = 7;
    pub const ENABLED: u32 = 8;
    pub const EXPANDABLE: u32 = 9;
    pub const EXPANDED: u32 = 10;
    pub const FOCUSABLE: u32 = 11;
    pub const FOCUSED: u32 = 12;
    pub const ICONIFIED: u32 = 15;
    pub const MODAL: u32 = 16;
    pub const MULTI_LINE: u32 = 17;
    pub const PRESSED: u32 = 20;
    pub const SELECTABLE: u32 = 22;
    pub const SELECTED: u32 = 23;
    pub const SENSITIVE: u32 = 24;
    pub const SHOWING: u32 = 25;
    pub const VISIBLE: u32 = 30;
    pub const MANAGES_DESCENDANTS: u32 = 31;
    pub const INDETERMINATE: u32 = 32;
    pub const REQUIRED: u32 = 33;
    pub const INVALID_ENTRY: u32 = 36;
    pub const VISITED: u32 = 40;
    pub const CHECKABLE: u32 = 41;
    pub const HAS_POPUP: u32 = 42;
    pub const READ_ONLY: u32 = 43;
}

/// AT-SPI state bit set (`au` with two 32-bit words).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct AtspiStates(pub u64);

impl AtspiStates {
    pub fn from_words(w: &[u32]) -> Self {
        let lo = w.first().copied().unwrap_or(0) as u64;
        let hi = w.get(1).copied().unwrap_or(0) as u64;
        Self(lo | (hi << 32))
    }
    pub fn has(&self, s: u32) -> bool {
        s < 64 && self.0 & (1u64 << s) != 0
    }
    pub fn with(mut self, s: u32) -> Self {
        self.0 |= 1u64 << s;
        self
    }
}

/// Normalised states from an AT-SPI state set. `role` is the normalised role (used to
/// decide whether "checked" means pressed for toggle buttons and whether "editable"
/// applies).
pub fn atspi_states(st: AtspiStates, role: &str) -> Vec<&'static str> {
    use atspi_state as s;
    let mut v = Vec::with_capacity(6);
    if st.has(s::FOCUSED) {
        v.push("focused");
    }
    if st.has(s::FOCUSABLE) {
        v.push("focusable");
    }
    // GTK reports ENABLED+SENSITIVE for usable widgets; a missing SENSITIVE on a
    // control means greyed out.
    let enabled = st.has(s::ENABLED) || st.has(s::SENSITIVE);
    if enabled && (st.has(s::SENSITIVE) || !matches!(role_class(role), RoleClass::Interactive)) {
        v.push("enabled");
    } else if role_class(role) == RoleClass::Interactive {
        v.push("disabled");
    }
    if st.has(s::INDETERMINATE)
        && (st.has(s::CHECKABLE) || matches!(role, "checkbox" | "menuitem" | "switch"))
    {
        v.push("mixed");
    } else if st.has(s::CHECKED) {
        v.push("checked");
    }
    if st.has(s::PRESSED) {
        v.push("pressed");
    }
    if st.has(s::SELECTED) {
        v.push("selected");
    }
    if st.has(s::SELECTABLE) {
        v.push("selectable");
    }
    if st.has(s::EXPANDED) {
        v.push("expanded");
    } else if st.has(s::EXPANDABLE) || st.has(s::COLLAPSED) {
        v.push("collapsed");
    }
    if st.has(s::EDITABLE) && !st.has(s::READ_ONLY) {
        v.push("editable");
    } else if st.has(s::READ_ONLY) || (role == "textbox" && !st.has(s::EDITABLE)) {
        v.push("readonly");
    }
    if st.has(s::MULTI_LINE) {
        v.push("multiline");
    }
    if st.has(s::REQUIRED) {
        v.push("required");
    }
    if st.has(s::INVALID_ENTRY) {
        v.push("invalid");
    }
    if st.has(s::MODAL) {
        v.push("modal");
    }
    if st.has(s::ACTIVE) && matches!(role, "window" | "dialog" | "alert") {
        v.push("active");
    }
    if st.has(s::BUSY) {
        v.push("busy");
    }
    if st.has(s::VISITED) {
        v.push("visited");
    }
    if st.has(s::HAS_POPUP) {
        v.push("haspopup");
    }
    if !st.has(s::SHOWING) || st.has(s::ICONIFIED) {
        v.push("offscreen");
    }
    v
}

// ───────────────────────────── UI Automation (Windows) ─────────────────────────────

/// UIA `ControlType` id (UIA_*ControlTypeId) → normalised role.
pub fn uia_role(control_type: i32) -> &'static str {
    match control_type {
        50000 => "button",
        50001 => "table", // calendar
        50002 => "checkbox",
        50003 => "combobox",
        50004 => "textbox", // edit
        50005 => "link",    // hyperlink
        50006 => "image",
        50007 => "listitem",
        50008 => "list",
        50009 => "menu",
        50010 => "menubar",
        50011 => "menuitem",
        50012 => "progressbar",
        50013 => "radio",
        50014 => "scrollbar",
        50015 => "slider",
        50016 => "spinbutton", // spinner
        50017 => "status",     // status bar
        50018 => "tablist",    // tab
        50019 => "tab",        // tab item
        50020 => "text",
        50021 => "toolbar",
        50022 => "tooltip",
        50023 => "tree",
        50024 => "treeitem",
        50025 => "generic", // custom
        50026 => "group",
        50027 => "generic",  // thumb
        50028 => "table",    // data grid
        50029 => "listitem", // data item
        50030 => "document",
        50031 => "button", // split button
        50032 => "window",
        50033 => "generic",      // pane
        50034 => "group",        // header
        50035 => "columnheader", // header item
        50036 => "table",
        50037 => "titlebar",
        50038 => "separator",
        50039 => "generic", // semantic zoom
        50040 => "toolbar", // app bar
        _ => "generic",
    }
}

// ───────────────────────────── AX (macOS) ─────────────────────────────

/// AX role + subrole → normalised role.
pub fn ax_role(role: &str, subrole: Option<&str>) -> &'static str {
    match (role, subrole.unwrap_or("")) {
        ("AXCheckBox", "AXSwitch") => "switch",
        ("AXCheckBox", "AXToggle") => "button",
        ("AXRadioButton", "AXTabButton") => "tab",
        ("AXWindow", "AXDialog" | "AXSystemDialog" | "AXFloatingWindow") => "dialog",
        ("AXTextField", "AXSearchField") => "textbox",
        ("AXGroup", "AXApplicationAlert" | "AXApplicationDialog") => "dialog",
        ("AXGroup", "AXApplicationStatus") => "status",
        ("AXButton" | "AXMenuButton" | "AXDisclosureTriangle", _) => "button",
        ("AXPopUpButton", _) => "combobox",
        ("AXCheckBox", _) => "checkbox",
        ("AXRadioButton", _) => "radio",
        ("AXTextField" | "AXTextArea" | "AXSecureTextField", _) => "textbox",
        ("AXComboBox", _) => "combobox",
        ("AXLink", _) => "link",
        ("AXStaticText", _) => "text",
        ("AXHeading", _) => "heading",
        ("AXImage", _) => "image",
        ("AXMenuItem" | "AXMenuBarItem", _) => "menuitem",
        ("AXMenu", _) => "menu",
        ("AXMenuBar", _) => "menubar",
        ("AXSlider", _) => "slider",
        ("AXIncrementor", _) => "spinbutton",
        ("AXTabGroup", _) => "tablist",
        ("AXList", _) => "list",
        ("AXTable" | "AXGrid", _) => "table",
        ("AXOutline", _) => "tree",
        ("AXRow", "AXOutlineRow") => "treeitem",
        ("AXRow", _) => "row",
        ("AXCell", _) => "cell",
        ("AXScrollBar", _) => "scrollbar",
        ("AXProgressIndicator" | "AXBusyIndicator" | "AXLevelIndicator", _) => "progressbar",
        ("AXToolbar", _) => "toolbar",
        ("AXWindow", _) => "window",
        ("AXSheet" | "AXDrawer", _) => "dialog",
        ("AXWebArea", _) => "document",
        ("AXHelpTag", _) => "tooltip",
        ("AXSplitter", _) => "separator",
        ("AXApplication", _) => "application",
        (
            "AXGroup" | "AXSplitGroup" | "AXScrollArea" | "AXLayoutArea" | "AXLayoutItem"
            | "AXMatte",
            _,
        ) => "generic",
        _ => "generic",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atspi_role_table_matches_header_order() {
        // Spot checks against atspi-constants.h.
        assert_eq!(atspi_role(23), "window"); // FRAME
        assert_eq!(atspi_role(43), "button"); // PUSH_BUTTON
        assert_eq!(atspi_role(62), "button"); // TOGGLE_BUTTON
        assert_eq!(atspi_role(7), "checkbox");
        assert_eq!(atspi_role(44), "radio");
        assert_eq!(atspi_role(79), "textbox"); // ENTRY
        assert_eq!(atspi_role(61), "textbox"); // TEXT
        assert_eq!(atspi_role(40), "textbox"); // PASSWORD_TEXT
        assert_eq!(atspi_role(88), "link");
        assert_eq!(atspi_role(83), "heading");
        assert_eq!(atspi_role(29), "text"); // LABEL
        assert_eq!(atspi_role(116), "text"); // STATIC
        assert_eq!(atspi_role(91), "treeitem");
        assert_eq!(atspi_role(37), "tab");
        assert_eq!(atspi_role(130), "switch");
        assert_eq!(atspi_role(95), "document"); // DOCUMENT_WEB
        assert_eq!(atspi_role(16), "dialog");
        assert_eq!(atspi_role(39), "generic"); // PANEL
        assert_eq!(atspi_role(9999), "generic");
    }

    #[test]
    fn role_classes() {
        assert_eq!(role_class("button"), RoleClass::Interactive);
        assert_eq!(role_class("textbox"), RoleClass::Interactive);
        assert_eq!(role_class("heading"), RoleClass::Text);
        assert_eq!(role_class("generic"), RoleClass::Container);
        assert_eq!(role_class("toolbar"), RoleClass::Container);
        assert_eq!(role_class("window"), RoleClass::Window);
    }

    #[test]
    fn atspi_state_normalisation() {
        use atspi_state as s;
        let st = AtspiStates::default()
            .with(s::ENABLED)
            .with(s::SENSITIVE)
            .with(s::SHOWING)
            .with(s::VISIBLE)
            .with(s::FOCUSABLE)
            .with(s::FOCUSED)
            .with(s::CHECKED);
        assert_eq!(
            atspi_states(st, "checkbox"),
            vec!["focused", "focusable", "enabled", "checked"]
        );
        // Greyed-out button: ENABLED but not SENSITIVE.
        let st = AtspiStates::default().with(s::ENABLED).with(s::SHOWING);
        assert_eq!(atspi_states(st, "button"), vec!["disabled"]);
        // Hidden + expandable.
        let st = AtspiStates::default()
            .with(s::ENABLED)
            .with(s::SENSITIVE)
            .with(s::EXPANDABLE);
        assert_eq!(
            atspi_states(st, "combobox"),
            vec!["enabled", "collapsed", "offscreen"]
        );
        // Editable text, active window, readonly textbox.
        let st = AtspiStates::default()
            .with(s::SENSITIVE)
            .with(s::ENABLED)
            .with(s::SHOWING)
            .with(s::EDITABLE)
            .with(s::MULTI_LINE);
        assert_eq!(
            atspi_states(st, "textbox"),
            vec!["enabled", "editable", "multiline"]
        );
        let st = AtspiStates::default()
            .with(s::SENSITIVE)
            .with(s::ENABLED)
            .with(s::SHOWING);
        assert_eq!(atspi_states(st, "textbox"), vec!["enabled", "readonly"]);
        let st = AtspiStates::default()
            .with(s::ACTIVE)
            .with(s::SHOWING)
            .with(s::ENABLED)
            .with(s::SENSITIVE);
        assert_eq!(atspi_states(st, "window"), vec!["enabled", "active"]);
        // Tri-state checkbox.
        let st = AtspiStates::default()
            .with(s::SHOWING)
            .with(s::SENSITIVE)
            .with(s::ENABLED)
            .with(s::INDETERMINATE)
            .with(s::CHECKED);
        assert_eq!(atspi_states(st, "checkbox"), vec!["enabled", "mixed"]);
    }

    #[test]
    fn state_words_are_little_endian_halves() {
        let st = AtspiStates::from_words(&[1 << 25, 1 << (43 - 32)]);
        assert!(st.has(atspi_state::SHOWING));
        assert!(st.has(atspi_state::READ_ONLY));
        assert!(!st.has(atspi_state::FOCUSED));
    }

    #[test]
    fn uia_and_ax_tables() {
        assert_eq!(uia_role(50000), "button");
        assert_eq!(uia_role(50004), "textbox");
        assert_eq!(uia_role(50019), "tab");
        assert_eq!(uia_role(50032), "window");
        assert_eq!(uia_role(1), "generic");
        assert_eq!(ax_role("AXButton", None), "button");
        assert_eq!(ax_role("AXPopUpButton", None), "combobox");
        assert_eq!(ax_role("AXCheckBox", Some("AXSwitch")), "switch");
        assert_eq!(ax_role("AXRadioButton", Some("AXTabButton")), "tab");
        assert_eq!(ax_role("AXTextField", Some("AXSecureTextField")), "textbox");
        assert_eq!(ax_role("AXWindow", Some("AXStandardWindow")), "window");
        assert_eq!(ax_role("AXWindow", Some("AXDialog")), "dialog");
        assert_eq!(ax_role("AXRow", Some("AXOutlineRow")), "treeitem");
        assert_eq!(ax_role("AXWebArea", None), "document");
    }
}

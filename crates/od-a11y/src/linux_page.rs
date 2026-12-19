//! Page text (AT-SPI): the document of the active window in reading order, with its links,
//! buttons and fields numbered so the agent can read a whole web page (search results, an article,
//! a form) without scrolling screenshots, and follow a link without pixel coordinates.
//!
//! - Finds the active top-level (same rule as the snapshot), then its visible document node
//!   (`document web` for browsers, `document frame` / `document text` elsewhere); without one, the
//!   whole window is read (`document: false`).
//! - Walks the document subtree breadth-first in pipelined chunks (one round trip per chunk), reads
//!   the `Text` of every node that has one, the address of links (`Hyperlink.GetURI`) and the
//!   document address (`Document.GetAttributeValue("DocURL")`).
//! - Renders in document order: a node's text with each U+FFFC (embedded object) replaced by the
//!   rendering of the matching child, as Gecko and Chromium expose hypertext; block roles start a new
//!   line; interactive children become `[#N role "label" → url]`.
//! - The numbered objects are kept (process-wide) until the next call: [`activate_item`] runs their
//!   default action (follow the link, press the button) or gives them the focus (fields).

use super::*;
use crate::types::{PageText, PageTextOptions};

const DOCUMENT: &str = "org.a11y.atspi.Document";
const HYPERLINK: &str = "org.a11y.atspi.Hyperlink";
const ACTION: &str = "org.a11y.atspi.Action";

/// AT-SPI roles of document nodes, best first: web, frame, text, email, spreadsheet, presentation.
const DOC_ROLES: [u32; 6] = [95, 82, 94, 96, 92, 93];
const MAX_NODES: usize = 6000;
const SEARCH_NODES: usize = 1500;
const DEFAULT_MAX_CHARS: usize = 60_000;
const DEFAULT_BUDGET: Duration = Duration::from_millis(4000);

/// Items of the latest page text: `[#N]` is `ITEMS[N - 1]`.
static ITEMS: Mutex<Vec<(ObjRef, String)>> = Mutex::new(Vec::new());

struct PNode {
    obj: ObjRef,
    role: u32,
    name: String,
    ifaces: Vec<String>,
    states: AtspiStates,
    children: Vec<usize>,
    text: Option<String>,
    url: Option<String>,
}

impl PNode {
    fn has_iface(&self, short: &str) -> bool {
        self.ifaces
            .iter()
            .any(|i| i.rsplit('.').next() == Some(short))
    }
}

/// The window to read and whether it is the active one, as in `snapshot_async`: the caller's
/// target window when the active one is unknown or is OpenDive's own panel.
fn choose_active<'a>(tops: &'a [Top], target: Option<&TargetWindow>) -> Option<(&'a Top, bool)> {
    choose_window(tops, pick_active(tops), target, std::process::id())
}

pub fn page_text(opts: &PageTextOptions) -> Result<PageText> {
    let started = Instant::now();
    let budget = opts
        .time_budget_ms
        .map(|m| Duration::from_millis(m.max(200)))
        .unwrap_or(DEFAULT_BUDGET);
    let max_chars = opts
        .max_chars
        .map(|m| m.max(200) as usize)
        .unwrap_or(DEFAULT_MAX_CHARS);
    // Chromium-based apps (Chrome, Brave, Edge, Electron) build the accessibility tree of the web
    // content only once an AT-SPI client walks them, asynchronously: the first read can find the
    // window frame and no document (measured 18 Dec 2026: Brave 1.101 without a document on the
    // first read, complete 3 s later; `e2e/lib/chrome-a11y-probe.sh`). Read again for a while
    // instead of reporting "no page" (no global accessibility flag needed for this).
    let retry_until = started + CHROMIUM_WAKE;
    let mut res;
    loop {
        let conn = connection()?;
        let attempt_deadline = (Instant::now() + budget).min(started + budget + CHROMIUM_WAKE);
        res = block_on(page_text_async(
            conn,
            attempt_deadline,
            max_chars,
            opts.target.as_ref(),
        ));
        if let Err(Error::Unavailable(_)) = &res {
            drop_connection();
        }
        match &res {
            Ok((p, true)) if (!p.document || p.nodes <= 1) && Instant::now() < retry_until => {
                log::debug!(
                    "od-a11y: {} exposes no page content yet, reading again",
                    p.app
                );
                std::thread::sleep(Duration::from_millis(350));
            }
            _ => break,
        }
    }
    let res = res.map(|(p, _)| p);
    if let Ok(p) = &res {
        log::debug!(
            "od-a11y: page text app={} document={} nodes={} items={} chars={} truncated={} in {:?}",
            p.app,
            p.document,
            p.nodes,
            p.items,
            p.text.chars().count(),
            p.truncated,
            started.elapsed()
        );
    }
    res
}

async fn page_text_async(
    conn: Connection,
    deadline: Instant,
    max_chars: usize,
    target: Option<&TargetWindow>,
) -> Result<(PageText, bool)> {
    let w = Walker::new(conn, deadline);
    let tops = discover(&w).await?;
    let (top, focused) =
        choose_active(&tops, target).ok_or_else(|| Error::NoActiveWindow(String::new()))?;
    let pid = w.pid_of(&top.obj.0).await;
    let chromium = pid.is_some_and(chromium_family);
    let app = match pid.and_then(exe_name) {
        Some(a) => a,
        None => top.app_name.to_lowercase(),
    };

    // ── find the document node ──
    let mut doc: Option<(ObjRef, u32, i64)> = None;
    let mut queue: VecDeque<ObjRef> = VecDeque::from([top.obj.clone()]);
    let mut seen = 0usize;
    while !queue.is_empty() && seen < SEARCH_NODES && Instant::now() < deadline {
        let take = CHUNK.min(queue.len());
        let chunk: Vec<ObjRef> = queue.drain(..take).collect();
        let infos = join_all(chunk.iter().map(|o| w.fetch(o, true))).await;
        for (o, info) in chunk.into_iter().zip(infos) {
            seen += 1;
            let Some(info) = info else { continue };
            if let Some(rank) = DOC_ROLES.iter().position(|r| *r == info.role) {
                let showing = info.states.has(st::SHOWING) || info.states.has(st::VISIBLE);
                let area = info
                    .extents
                    .map(|r| r.width as i64 * r.height as i64)
                    .unwrap_or(0);
                if showing && area > 0 {
                    // Best role first, then the largest (the page, not a small embedded frame).
                    let better = match &doc {
                        None => true,
                        Some((_, r, a)) => (rank as u32) < *r || (rank as u32 == *r && area > *a),
                    };
                    if better {
                        doc = Some((o.clone(), rank as u32, area));
                    }
                    continue; // its subtree is read below
                }
            }
            for c in info
                .children
                .unwrap_or_default()
                .into_iter()
                .take(CHILD_CAP)
            {
                if c.1.as_str() != NULL_PATH {
                    queue.push_back(c);
                }
            }
        }
    }
    let is_doc = doc.is_some();
    let root = doc.map(|d| d.0).unwrap_or_else(|| top.obj.clone());

    // ── read the subtree ──
    let mut nodes: Vec<PNode> = Vec::new();
    let mut truncated = false;
    let mut queue: VecDeque<(ObjRef, Option<usize>)> = VecDeque::from([(root, None)]);
    while !queue.is_empty() {
        if nodes.len() >= MAX_NODES || Instant::now() >= deadline {
            truncated = true;
            break;
        }
        let take = CHUNK.min(queue.len()).min(MAX_NODES - nodes.len());
        let chunk: Vec<(ObjRef, Option<usize>)> = queue.drain(..take).collect();
        let infos = join_all(chunk.iter().map(|(o, _)| w.fetch(o, true))).await;
        let first = nodes.len();
        for ((o, parent), info) in chunk.into_iter().zip(infos) {
            let Some(info) = info else { continue };
            let idx = nodes.len();
            if let Some(p) = parent {
                nodes[p].children.push(idx);
            }
            for c in info
                .children
                .clone()
                .unwrap_or_default()
                .into_iter()
                .take(CHILD_CAP)
            {
                if c.1.as_str() != NULL_PATH {
                    queue.push_back((c, Some(idx)));
                }
            }
            nodes.push(PNode {
                obj: o,
                role: info.role,
                name: info.name,
                ifaces: info.ifaces,
                states: info.states,
                children: Vec::new(),
                text: None,
                url: None,
            });
        }
        // Text of the nodes of this chunk, link addresses (concurrently, one more round trip).
        let extra = join_all((first..nodes.len()).map(|i| {
            let (n, w) = (&nodes[i], &w);
            async move {
                let text = if n.has_iface("Text") && n.role != 40 {
                    w.call::<_, String>(&n.obj.0, n.obj.1.as_str(), TEXT, "GetText", &(0i32, -1i32))
                        .await
                        .ok()
                } else {
                    None
                };
                let url = if atspi_role(n.role) == "link" && n.has_iface("Hyperlink") {
                    w.call::<_, String>(&n.obj.0, n.obj.1.as_str(), HYPERLINK, "GetURI", &(0i32,))
                        .await
                        .ok()
                        .filter(|u| !u.is_empty())
                } else {
                    None
                };
                (text, url)
            }
        }))
        .await;
        for (k, (text, url)) in extra.into_iter().enumerate() {
            nodes[first + k].text = text;
            nodes[first + k].url = url;
        }
    }
    if *w.timed_out.borrow() {
        truncated = true;
    }
    let mut url = None;
    if is_doc {
        if let Some(n) = nodes.first() {
            for key in ["DocURL", "URI", "URL"] {
                if let Ok(v) = w
                    .call::<_, String>(
                        &n.obj.0,
                        n.obj.1.as_str(),
                        DOCUMENT,
                        "GetAttributeValue",
                        &(key,),
                    )
                    .await
                {
                    if !v.trim().is_empty() {
                        url = Some(v.trim().to_string());
                        break;
                    }
                }
            }
        }
    }

    // ── render ──
    let mut r = Renderer {
        nodes: &nodes,
        out: String::new(),
        items: Vec::new(),
    };
    if !nodes.is_empty() {
        r.node(0, 0);
    }
    let (mut text, cut) = tidy(&r.out, max_chars);
    truncated |= cut;
    if text.is_empty() && !nodes.is_empty() {
        text = "(no text)".into();
    }
    let items: Vec<(ObjRef, String)> = r
        .items
        .iter()
        .map(|&(i, ref d)| (nodes[i].obj.clone(), d.clone()))
        .collect();
    let n_items = items.len() as u32;
    *ITEMS.lock().unwrap_or_else(|e| e.into_inner()) = items;
    Ok((
        PageText {
            app,
            title: top.info.name.clone(),
            url,
            text,
            items: n_items,
            truncated,
            nodes: nodes.len() as u32,
            document: is_doc,
            focused,
        },
        chromium,
    ))
}

/// How long a Chromium-based app gets to expose its web content after the first read.
const CHROMIUM_WAKE: Duration = Duration::from_millis(3000);

/// The process runs a Chromium engine (Chrome, Chromium, Brave, Edge, Vivaldi, Opera, Electron
/// apps): files every Chromium build ships next to its executable.
pub(super) fn chromium_family(pid: u32) -> bool {
    let Ok(exe) = std::fs::read_link(format!("/proc/{pid}/exe")) else {
        return false;
    };
    let Some(dir) = exe.parent() else {
        return false;
    };
    is_chromium_dir(dir)
}

pub(crate) fn is_chromium_dir(dir: &std::path::Path) -> bool {
    [
        "v8_context_snapshot.bin",
        "chrome-sandbox",
        "chrome_100_percent.pak",
    ]
    .iter()
    .any(|f| dir.join(f).exists())
}

struct Renderer<'a> {
    nodes: &'a [PNode],
    out: String,
    /// (node index, description) of each `[#N]`.
    items: Vec<(usize, String)>,
}

/// Roles rendered inside the current line.
fn inline_role(role: &str) -> bool {
    matches!(
        role,
        "text"
            | "link"
            | "image"
            | "button"
            | "generic"
            | "menuitem"
            | "checkbox"
            | "radio"
            | "switch"
            | "textbox"
            | "combobox"
    )
}

fn item_role(role: &str) -> bool {
    matches!(
        role,
        "link"
            | "button"
            | "checkbox"
            | "radio"
            | "switch"
            | "textbox"
            | "combobox"
            | "menuitem"
            | "tab"
            | "slider"
            | "spinbutton"
    )
}

impl Renderer<'_> {
    fn node(&mut self, i: usize, depth: usize) {
        if depth > 200 {
            return;
        }
        let nodes = self.nodes;
        let n = &nodes[i];
        let role = atspi_role(n.role);
        if n.role == 40 {
            // password text: never read
            self.item(i, role, "(password field)");
            return;
        }
        if item_role(role) {
            let mut label = clean(&self.inner_text(i, depth));
            if label.is_empty() {
                label = clean(&n.name);
            }
            if matches!(role, "textbox" | "combobox") && !n.name.trim().is_empty() {
                // fields: name = label, text = current value
                let value = clean(n.text.as_deref().unwrap_or(""));
                label = if value.is_empty() {
                    clean(&n.name)
                } else {
                    format!("{} = {}", clean(&n.name), clip(&value, 120))
                };
            }
            self.item(i, role, &clip(&label, 200));
            return;
        }
        let block = !inline_role(role);
        if block {
            self.out.push('\n');
            match role {
                "heading" => self.out.push_str("# "),
                "listitem" => self.out.push_str("- "),
                _ => {}
            }
        }
        self.content(i, depth);
        if block {
            self.out.push('\n');
        }
    }

    /// The node's text with embedded objects replaced by its children, else its children, else its name.
    fn content(&mut self, i: usize, depth: usize) {
        let nodes = self.nodes;
        let n = &nodes[i];
        let kids = &n.children;
        match n.text.as_deref() {
            Some(t) if !t.is_empty() => {
                // Embedded objects stand for the children that are not plain text: Chromium also
                // lists the text runs as children (`<span>1</span> <a>2</a> … <a>Next page</a>`
                // gave "1" + 8 objects for 9 children, and "Next page" was lost).
                let objects = t.chars().filter(|c| *c == '\u{fffc}').count();
                let embedded: Vec<usize> = if objects < kids.len() {
                    kids.iter()
                        .copied()
                        .filter(|&c| !is_text_leaf(&nodes[c]))
                        .collect()
                } else {
                    kids.clone()
                };
                let mut k = 0;
                for ch in t.chars() {
                    if ch == '\u{fffc}' {
                        if let Some(&c) = embedded.get(k) {
                            self.node(c, depth + 1);
                        }
                        k += 1;
                    } else {
                        self.out.push(ch);
                    }
                }
                // Never lose a link or a button the text did not place.
                if k > 0 {
                    for &c in embedded.iter().skip(k) {
                        if !nodes[c].children.is_empty() || item_role(atspi_role(nodes[c].role)) {
                            self.node(c, depth + 1);
                        }
                    }
                }
                // Toolkits that do not use embedded objects: children after the text.
                if k == 0 {
                    for &c in kids {
                        if !nodes[c].children.is_empty() || item_role(atspi_role(nodes[c].role)) {
                            self.node(c, depth + 1);
                        }
                    }
                }
            }
            _ if !kids.is_empty() => {
                for &c in kids {
                    self.node(c, depth + 1);
                }
            }
            _ => {
                let name = n.name.trim();
                if !name.is_empty() {
                    if atspi_role(n.role) == "image" {
                        self.out.push_str(&format!(" (image: {name}) "));
                    } else {
                        self.out.push_str(name);
                        self.out.push(' ');
                    }
                }
            }
        }
    }
}

/// A child that is only a run of text (no children, not a link / button / field): its text is
/// already in the parent's text, it is not one of the parent's embedded objects.
fn is_text_leaf(n: &PNode) -> bool {
    n.children.is_empty() && !item_role(atspi_role(n.role)) && n.text.is_some()
}

impl Renderer<'_> {
    fn inner_text(&mut self, i: usize, depth: usize) -> String {
        let saved = std::mem::take(&mut self.out);
        let n_items = self.items.len();
        self.content(i, depth + 1);
        // nested items of a link/button are part of its label, not separate items
        self.items.truncate(n_items);
        std::mem::replace(&mut self.out, saved)
    }

    fn item(&mut self, i: usize, role: &str, label: &str) {
        let nodes = self.nodes;
        let n = &nodes[i];
        let k = self.items.len() + 1;
        let mut s = format!(" [#{k} {role} \"{label}\"");
        if let Some(u) = &n.url {
            s.push_str(&format!(" → {}", clip(u, 160)));
        }
        if n.states.has(st::FOCUSED) {
            s.push_str(" (focused)");
        }
        if n.states.has(st::CHECKED) {
            s.push_str(" (checked)");
        }
        s.push_str("] ");
        self.out.push_str(&s);
        self.items
            .push((i, format!("{role} \"{}\"", clip(label, 80))));
    }
}

fn clean(s: &str) -> String {
    s.replace('\u{fffc}', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut t: String = s.chars().take(max.saturating_sub(1)).collect();
    t.push('…');
    t
}

/// Collapse whitespace inside lines, drop empty lines, cut at `max` characters.
pub(crate) fn tidy(raw: &str, max: usize) -> (String, bool) {
    let mut out = String::new();
    let mut count = 0usize;
    for line in raw.split('\n') {
        let l = clean(line);
        if l.is_empty() || l == "-" || l == "#" {
            continue;
        }
        let n = l.chars().count() + 1;
        if count + n > max {
            let room = max.saturating_sub(count);
            if room > 20 {
                out.push_str(&clip(&l, room));
                out.push('\n');
            }
            return (out.trim_end().to_string(), true);
        }
        out.push_str(&l);
        out.push('\n');
        count += n;
    }
    (out.trim_end().to_string(), false)
}

pub fn activate_item(n: u32) -> Result<String> {
    let item = {
        let items = ITEMS.lock().unwrap_or_else(|e| e.into_inner());
        if n == 0 || n as usize > items.len() {
            return Err(Error::Backend(format!(
                "there is no item #{n} in the latest page text ({} items): read the page again",
                items.len()
            )));
        }
        items[n as usize - 1].clone()
    };
    let conn = connection()?;
    block_on(async move {
        let w = Walker::new(conn, Instant::now() + Duration::from_millis(2000));
        let (o, desc) = item;
        let (d, p) = (o.0.as_str(), o.1.as_str());
        let Some(info) = w.fetch(&o, false).await else {
            return Err(Error::Backend(format!(
                "item #{n} ({desc}) no longer exists (the page changed): read the page again"
            )));
        };
        if info.states.has(st::DEFUNCT) {
            return Err(Error::Backend(format!(
                "item #{n} ({desc}) is gone: read the page again"
            )));
        }
        let role = atspi_role(info.role);
        if !matches!(role, "textbox" | "combobox") && info.has_iface("Action") {
            if let Ok(true) = w.call::<_, bool>(d, p, ACTION, "DoAction", &(0i32,)).await {
                return Ok(desc);
            }
        }
        if info.has_iface("Component") {
            if let Ok(true) = w.call::<_, bool>(d, p, COMPONENT, "GrabFocus", &()).await {
                return Ok(format!("{desc} (focused)"));
            }
        }
        Err(Error::Backend(format!(
            "item #{n} ({desc}) cannot be activated"
        )))
    })
}

#[cfg(test)]
mod tests {
    use super::{AtspiStates, PNode, Renderer, is_chromium_dir, tidy};
    use zbus::zvariant::OwnedObjectPath;

    fn pnode(role: u32, name: &str, text: Option<&str>, children: Vec<usize>) -> PNode {
        PNode {
            obj: (
                ":1.1".into(),
                OwnedObjectPath::try_from("/org/a11y/atspi/accessible/1").unwrap(),
            ),
            role,
            name: name.into(),
            ifaces: Vec::new(),
            states: AtspiStates(0),
            children,
            text: text.map(String::from),
            url: None,
        }
    }

    #[test]
    fn chromium_text_runs_listed_as_children_do_not_hide_the_last_link() {
        // <nav><span>1</span><a>2</a><a>Next page</a></nav> as Chromium exposes it: the text
        // "1" + two embedded objects, and THREE children (the static text run, the two links).
        let nodes = vec![
            pnode(50, "Pages", Some("1\u{fffc}\u{fffc}"), vec![1, 2, 3]), // panel
            pnode(116, "", Some("1"), vec![]),                            // static
            pnode(88, "", Some("2"), vec![]),                             // link
            pnode(88, "", Some("Next page"), vec![]),                     // link
        ];
        let mut r = Renderer {
            nodes: &nodes,
            out: String::new(),
            items: Vec::new(),
        };
        r.node(0, 0);
        assert!(r.out.contains("[#2 link \"Next page\"]"), "{}", r.out);
        assert!(
            !r.out.contains("11"),
            "the text run is not repeated: {}",
            r.out
        );
    }

    #[test]
    fn chromium_builds_are_recognised_by_their_files() {
        let dir = std::env::temp_dir().join(format!("od-a11y-chromium-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert!(
            !is_chromium_dir(&dir),
            "an empty folder is not a Chromium build"
        );
        std::fs::write(dir.join("v8_context_snapshot.bin"), b"").unwrap();
        assert!(
            is_chromium_dir(&dir),
            "Chrome / Electron ship a V8 snapshot"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn tidy_collapses_and_cuts() {
        let (t, cut) = tidy("\n\n  a   b \n\n- \n#\n c\n", 100);
        assert_eq!(t, "a b\nc");
        assert!(!cut);
        let long = "word ".repeat(50);
        let (t, cut) = tidy(&format!("first line\n{long}\nlast"), 60);
        assert!(cut);
        assert!(t.starts_with("first line\n"));
        assert!(t.chars().count() <= 60);
    }
}

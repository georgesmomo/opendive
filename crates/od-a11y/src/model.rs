//! Backend-neutral raw tree + post-processing (interactive filter, dedup, ids, truncation).
//!
//! Every backend walks breadth-first and pushes [`RawNode`]s in visit order (a parent is
//! always pushed before its children), then calls [`finalize`].

use crate::roles::{RoleClass, role_class};
use crate::types::{A11yNode, Rect};

#[derive(Debug, Clone, Default)]
pub struct RawNode {
    /// Index of the parent in the raw vector (always smaller than this node's index).
    pub parent: Option<usize>,
    /// Normalised role.
    pub role: &'static str,
    pub name: String,
    pub value: Option<String>,
    pub description: Option<String>,
    /// `None` when the node has no geometry (no Component / BoundingRectangle).
    pub bounds: Option<Rect>,
    /// Normalised states (may already contain "offscreen").
    pub states: Vec<&'static str>,
    /// Supports an action (AT-SPI Action interface, UIA Invoke/Toggle/…, AXPress).
    pub actionable: bool,
    /// Top-level window / dialog root of the walk: always kept.
    pub is_root: bool,
}

impl RawNode {
    pub fn has_state(&self, s: &str) -> bool {
        self.states.iter().any(|x| *x == s)
    }
}

/// Is `n` worth showing to the model in `interactiveOnly` mode?
/// `viewport` = the window (active-window scope) or nothing (screen scope; each node is
/// then checked against its own root window by the caller through `bounds`).
pub fn is_interesting(n: &RawNode, viewport: Option<&Rect>) -> bool {
    if n.is_root {
        return true;
    }
    if n.has_state("offscreen") {
        return false;
    }
    let Some(b) = n.bounds else { return false };
    if b.is_empty() {
        return false;
    }
    if let Some(vp) = viewport {
        if !vp.intersects(&b) {
            return false;
        }
    }
    let named = !n.name.trim().is_empty();
    let valued = n.value.as_deref().is_some_and(|v| !v.trim().is_empty());
    match role_class(n.role) {
        RoleClass::Interactive | RoleClass::Window => true,
        RoleClass::Text => named || valued,
        RoleClass::Container => named && (n.actionable || n.has_state("focusable")),
    }
}

/// Score used to decide which of two duplicates (parent with a single identical child)
/// survives: the more actionable one; on a tie the child (more specific) wins.
fn keep_score(n: &RawNode) -> u8 {
    match role_class(n.role) {
        RoleClass::Window => 4,
        RoleClass::Interactive => 3,
        _ if n.actionable => 2,
        RoleClass::Text => 1,
        RoleClass::Container => 0,
    }
}

/// Result of [`finalize`].
#[derive(Debug)]
pub struct Finalized {
    pub nodes: Vec<A11yNode>,
    /// Kept nodes were cut at `max_nodes`.
    pub cut: bool,
}

/// Filter (when `interactive_only`), dedup, assign snapshot-local ids, cut at `max_nodes`.
/// When `viewport_of_root` is given, a node is checked against the bounds of its root
/// (the top-level window it belongs to), so content scrolled out of the window is dropped.
pub fn finalize(raw: &[RawNode], interactive_only: bool, max_nodes: usize) -> Finalized {
    let n = raw.len();
    // Root (window) of every node, for viewport checks.
    let mut root_of: Vec<usize> = Vec::with_capacity(n);
    for (i, r) in raw.iter().enumerate() {
        let root = match r.parent {
            Some(p) if !r.is_root && p < i => root_of[p],
            _ => i,
        };
        root_of.push(root);
    }
    let mut keep: Vec<bool> = raw
        .iter()
        .enumerate()
        .map(|(i, r)| {
            if !interactive_only {
                return true;
            }
            let vp = if root_of[i] != i {
                raw[root_of[i]].bounds.filter(|b| !b.is_empty())
            } else {
                None
            };
            is_interesting(r, vp.as_ref())
        })
        .collect();

    // Nearest kept ancestor.
    let kept_parent = |keep: &[bool]| -> Vec<Option<usize>> {
        let mut kp: Vec<Option<usize>> = vec![None; n];
        for i in 0..n {
            kp[i] = match raw[i].parent {
                Some(p) if p < i => {
                    if keep[p] {
                        Some(p)
                    } else {
                        kp[p]
                    }
                }
                _ => None,
            };
        }
        kp
    };

    if interactive_only {
        // Dedup: a kept node whose single kept child has the same bounds and name.
        for _pass in 0..4 {
            let kp = kept_parent(&keep);
            let mut child_count = vec![0usize; n];
            let mut only_child = vec![usize::MAX; n];
            for i in 0..n {
                if keep[i] {
                    if let Some(p) = kp[i] {
                        child_count[p] += 1;
                        only_child[p] = i;
                    }
                }
            }
            let mut changed = false;
            for p in 0..n {
                if !keep[p] || child_count[p] != 1 || raw[p].is_root {
                    continue;
                }
                let c = only_child[p];
                if !keep[c] {
                    continue;
                }
                let (a, b) = (&raw[p], &raw[c]);
                if a.bounds == b.bounds && a.name.trim() == b.name.trim() {
                    if keep_score(a) > keep_score(b) {
                        keep[c] = false;
                    } else {
                        keep[p] = false;
                    }
                    changed = true;
                }
            }
            if !changed {
                break;
            }
        }
    }

    if interactive_only {
        // A text node that only repeats the label of its (kept) interactive or text parent
        // and sits inside it (GTK 4 / web buttons with a label child, heading > text) is noise.
        let kp = kept_parent(&keep);
        for c in 0..n {
            let Some(p) = kp[c] else { continue };
            if !keep[c]
                || role_class(raw[c].role) != RoleClass::Text
                || !matches!(
                    role_class(raw[p].role),
                    RoleClass::Interactive | RoleClass::Text
                )
            {
                continue;
            }
            let same_name =
                !raw[c].name.trim().is_empty() && raw[c].name.trim() == raw[p].name.trim();
            let inside = match (raw[c].bounds, raw[p].bounds) {
                (Some(cb), Some(pb)) => {
                    cb.x >= pb.x
                        && cb.y >= pb.y
                        && cb.right() <= pb.right()
                        && cb.bottom() <= pb.bottom()
                }
                _ => true,
            };
            if same_name && inside {
                keep[c] = false;
            }
        }
    }

    if interactive_only {
        // Screen scope: a top-level that is also listed inside another window (Chromium
        // exposes its bubbles both ways), or an empty unnamed top-level, is dropped.
        let key = |r: &RawNode| (r.role, r.name.trim().to_string(), r.bounds);
        let inner: std::collections::HashSet<_> = (0..n)
            .filter(|&i| !raw[i].is_root && keep[i])
            .map(|i| key(&raw[i]))
            .collect();
        let roots: Vec<usize> = (0..n).filter(|&i| raw[i].is_root).collect();
        if roots.len() > 1 {
            let mut has_kept_desc = vec![false; n];
            for i in 0..n {
                if keep[i] && !raw[i].is_root {
                    has_kept_desc[root_of[i]] = true;
                }
            }
            for &r in &roots {
                let dup = inner.contains(&key(&raw[r]));
                let empty = raw[r].name.trim().is_empty() && !has_kept_desc[r];
                if dup || empty {
                    for i in 0..n {
                        if root_of[i] == r {
                            keep[i] = false;
                        }
                    }
                }
            }
        }
    }

    let kp = kept_parent(&keep);
    let mut id_of: Vec<Option<usize>> = vec![None; n];
    let mut out: Vec<A11yNode> = Vec::new();
    let mut cut = false;
    for i in 0..n {
        if !keep[i] {
            continue;
        }
        if out.len() >= max_nodes {
            cut = true;
            break;
        }
        let r = &raw[i];
        let id = out.len() + 1;
        id_of[i] = Some(id);
        let mut states: Vec<String> = r.states.iter().map(|s| s.to_string()).collect();
        // Content outside its window (scrolled away) is offscreen even if the toolkit says showing.
        if !r.is_root && !states.iter().any(|s| s == "offscreen") {
            if let (Some(b), Some(vp)) = (r.bounds, raw[root_of[i]].bounds) {
                if root_of[i] != i && !vp.is_empty() && !b.is_empty() && !vp.intersects(&b) {
                    states.push("offscreen".into());
                }
            }
        }
        out.push(A11yNode {
            id: id.to_string(),
            parent_id: kp[i].and_then(|p| id_of[p]).map(|p| p.to_string()),
            role: r.role.to_string(),
            name: r.name.trim().to_string(),
            value: r.value.clone().filter(|v| !v.is_empty()),
            description: r
                .description
                .clone()
                .map(|d| d.trim().to_string())
                .filter(|d| !d.is_empty() && *d != r.name.trim()),
            bounds: r.bounds.unwrap_or_default(),
            states,
        });
    }
    Finalized { nodes: out, cut }
}

/// Truncate a string to at most `max` chars (on a char boundary), adding an ellipsis.
pub fn clip_text(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max).collect();
    out.push('…');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(parent: Option<usize>, role: &'static str, name: &str, b: Rect) -> RawNode {
        RawNode {
            parent,
            role,
            name: name.into(),
            bounds: Some(b),
            states: vec!["enabled"],
            ..Default::default()
        }
    }

    fn tree() -> Vec<RawNode> {
        let win = Rect::new(100, 100, 400, 300);
        vec![
            RawNode {
                is_root: true,
                ..node(None, "window", "Calc", win)
            }, // 0
            node(Some(0), "generic", "", Rect::new(100, 100, 400, 300)), // 1 layout
            node(Some(1), "button", "7", Rect::new(110, 150, 40, 30)),   // 2
            node(Some(2), "text", "7", Rect::new(110, 150, 40, 30)),     // 3 dup label of 2
            node(Some(1), "textbox", "", Rect::new(110, 110, 300, 30)),  // 4 unnamed entry
            node(Some(1), "text", "", Rect::new(110, 200, 40, 30)),      // 5 empty label
            RawNode {
                states: vec!["offscreen"],
                ..node(Some(1), "button", "hidden", Rect::new(110, 250, 40, 30))
            }, // 6
            node(Some(1), "button", "zero", Rect::new(110, 250, 0, 0)),  // 7
            node(
                Some(1),
                "button",
                "scrolled away",
                Rect::new(110, 2000, 40, 30),
            ), // 8
            node(Some(1), "generic", "Panel", Rect::new(120, 260, 100, 30)), // 9 named container w/ single child
            node(Some(9), "heading", "Panel", Rect::new(120, 260, 100, 30)), // 10 same -> parent dropped
            node(Some(1), "toolbar", "", Rect::new(100, 380, 400, 20)),      // 11
            node(Some(11), "link", "Help", Rect::new(110, 380, 30, 20)),     // 12
        ]
    }

    #[test]
    fn interactive_filter_and_dedup() {
        let f = finalize(&tree(), true, 100);
        let summary: Vec<(String, Option<String>, String, String)> = f
            .nodes
            .iter()
            .map(|n| {
                (
                    n.id.clone(),
                    n.parent_id.clone(),
                    n.role.clone(),
                    n.name.clone(),
                )
            })
            .collect();
        assert_eq!(
            summary,
            vec![
                ("1".into(), None, "window".into(), "Calc".into()),
                ("2".into(), Some("1".into()), "button".into(), "7".into()),
                ("3".into(), Some("1".into()), "textbox".into(), "".into()),
                (
                    "4".into(),
                    Some("1".into()),
                    "heading".into(),
                    "Panel".into()
                ),
                ("5".into(), Some("1".into()), "link".into(), "Help".into()),
            ]
        );
        assert!(!f.cut);
    }

    #[test]
    fn full_tree_keeps_everything_and_marks_offscreen() {
        let f = finalize(&tree(), false, 100);
        assert_eq!(f.nodes.len(), 13);
        let scrolled = f.nodes.iter().find(|n| n.name == "scrolled away").unwrap();
        assert!(scrolled.states.contains(&"offscreen".to_string()));
        // parent ids are raw parents
        assert_eq!(f.nodes[3].parent_id.as_deref(), Some("3"));
    }

    #[test]
    fn max_nodes_cuts_in_bfs_order() {
        let f = finalize(&tree(), false, 4);
        assert_eq!(f.nodes.len(), 4);
        assert!(f.cut);
        // every parent id refers to an emitted node
        for n in &f.nodes {
            if let Some(p) = &n.parent_id {
                assert!(f.nodes.iter().any(|m| &m.id == p));
            }
        }
        let f = finalize(&tree(), true, 5);
        assert!(!f.cut);
        let f = finalize(&tree(), true, 2);
        assert!(f.cut);
        assert_eq!(f.nodes.len(), 2);
    }

    #[test]
    fn dedup_chain_keeps_single_node() {
        let b = Rect::new(0, 0, 50, 20);
        let raw = vec![
            RawNode {
                is_root: true,
                ..node(None, "window", "W", Rect::new(0, 0, 500, 500))
            },
            RawNode {
                actionable: true,
                ..node(Some(0), "generic", "OK", b)
            },
            node(Some(1), "button", "OK", b),
            node(Some(2), "text", "OK", b),
        ];
        let f = finalize(&raw, true, 10);
        let roles: Vec<_> = f.nodes.iter().map(|n| n.role.as_str()).collect();
        assert_eq!(roles, vec!["window", "button"]);
    }

    #[test]
    fn label_child_repeating_its_button_is_dropped() {
        let raw = vec![
            RawNode {
                is_root: true,
                ..node(None, "window", "W", Rect::new(0, 0, 500, 500))
            },
            node(Some(0), "button", "Cancel", Rect::new(10, 10, 100, 40)),
            node(Some(1), "text", "Cancel", Rect::new(20, 18, 80, 24)),
            node(Some(0), "button", "OK", Rect::new(200, 10, 100, 40)),
            node(
                Some(3),
                "text",
                "Press OK to continue",
                Rect::new(210, 18, 80, 24),
            ),
        ];
        let f = finalize(&raw, true, 10);
        let names: Vec<_> = f.nodes.iter().map(|n| n.name.as_str()).collect();
        assert_eq!(names, vec!["W", "Cancel", "OK", "Press OK to continue"]);
        // Not in full-tree mode.
        assert_eq!(finalize(&raw, false, 10).nodes.len(), 5);
    }

    #[test]
    fn duplicate_and_empty_roots_are_dropped() {
        let raw = vec![
            RawNode {
                is_root: true,
                ..node(None, "window", "Browser", Rect::new(0, 0, 1000, 800))
            }, // 0
            RawNode {
                is_root: true,
                ..node(None, "alert", "Update failed", Rect::new(600, 90, 300, 200))
            }, // 1 dup
            RawNode {
                is_root: true,
                ..node(None, "window", "", Rect::new(100, 40, 500, 90))
            }, // 2 empty
            node(
                Some(0),
                "alert",
                "Update failed",
                Rect::new(600, 90, 300, 200),
            ), // 3
            node(Some(3), "button", "Close", Rect::new(850, 100, 20, 20)), // 4
            node(Some(1), "button", "Close", Rect::new(850, 100, 20, 20)), // 5 (dup subtree)
        ];
        let f = finalize(&raw, true, 50);
        let v: Vec<_> = f
            .nodes
            .iter()
            .map(|n| (n.role.as_str(), n.name.as_str(), n.parent_id.as_deref()))
            .collect();
        assert_eq!(
            v,
            vec![
                ("window", "Browser", None),
                ("alert", "Update failed", Some("1")),
                ("button", "Close", Some("2"))
            ]
        );
    }

    #[test]
    fn description_equal_to_name_is_dropped() {
        let mut n = node(None, "button", "OK", Rect::new(0, 0, 5, 5));
        n.description = Some("OK".into());
        n.is_root = true;
        let f = finalize(&[n], true, 10);
        assert_eq!(f.nodes[0].description, None);
    }

    #[test]
    fn clip() {
        assert_eq!(clip_text("  abc ", 5), "abc");
        assert_eq!(clip_text("abcdef", 3), "abc…");
        assert_eq!(clip_text("ééééé", 2), "éé…");
    }
}

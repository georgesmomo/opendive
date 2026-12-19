//! Behavioural tests against real applications. They only run inside the headless X11
//! sandbox (`OPENDIVE_SANDBOX=1`); elsewhere every test returns immediately.
//!
//!     crates/od-a11y/tests/run-sandbox.sh
//!
//! Needs on the host: python3 + PyGObject (GTK 3 and 4), gnome-calculator, xdotool.
#![cfg(target_os = "linux")]

use std::io::{BufRead, BufReader};
use std::process::{Child, ChildStdout, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use od_a11y::{A11yNode, A11yOptions, A11yScope, A11ySnapshot, CoordSpace};

fn in_sandbox() -> bool {
    let ok = std::env::var("OPENDIVE_SANDBOX").as_deref() == Ok("1");
    if !ok {
        eprintln!("skipped: not inside scripts/x11-sandbox.sh");
    }
    ok
}

const FIXTURE: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/test_window.py");

struct App {
    child: Child,
    lines: Option<mpsc::Receiver<String>>,
}

impl App {
    fn spawn(cmd: &str, args: &[&str]) -> App {
        let mut child = Command::new(cmd)
            .args(args)
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
            .unwrap_or_else(|e| panic!("cannot start {cmd}: {e}"));
        let out: ChildStdout = child.stdout.take().unwrap();
        let (tx, rx) = mpsc::channel();
        std::thread::spawn(move || {
            for l in BufReader::new(out).lines().map_while(Result::ok) {
                if tx.send(l).is_err() {
                    break;
                }
            }
        });
        App {
            child,
            lines: Some(rx),
        }
    }

    fn fixture(gtk: &str, title: &str) -> App {
        let app = App::spawn("python3", &[FIXTURE, "--gtk", gtk, "--title", title]);
        assert!(
            app.wait_line("READY", Duration::from_secs(15)),
            "fixture {title} did not start"
        );
        app
    }

    fn wait_line(&self, want: &str, t: Duration) -> bool {
        let rx = self.lines.as_ref().unwrap();
        let end = Instant::now() + t;
        while Instant::now() < end {
            if let Ok(l) = rx.recv_timeout(Duration::from_millis(100)) {
                if l == want {
                    return true;
                }
            }
        }
        false
    }

    fn pid(&self) -> u32 {
        self.child.id()
    }
}

impl Drop for App {
    fn drop(&mut self) {
        let _ = Command::new("kill")
            .arg("-CONT")
            .arg(self.pid().to_string())
            .status();
        let _ = self.child.kill();
        let _ = self.child.wait();
        std::thread::sleep(Duration::from_millis(300));
    }
}

fn opts(scope: A11yScope, max_nodes: u32, interactive: bool) -> A11yOptions {
    A11yOptions {
        scope,
        max_nodes,
        interactive_only: interactive,
        time_budget_ms: None,
        target: None,
    }
}

/// Poll until the active window has `title` (apps need a moment to register).
fn snapshot_of(title: &str, o: &A11yOptions) -> A11ySnapshot {
    let end = Instant::now() + Duration::from_secs(15);
    loop {
        match od_a11y::snapshot(o) {
            Ok(s) if s.window.as_ref().is_some_and(|w| w.title == title) && s.nodes.len() > 3 => {
                return s;
            }
            r if Instant::now() > end => panic!("no snapshot of {title:?}: {r:?}"),
            _ => std::thread::sleep(Duration::from_millis(200)),
        }
    }
}

fn find<'a>(s: &'a A11ySnapshot, role: &str, name: &str) -> &'a A11yNode {
    s.nodes
        .iter()
        .find(|n| n.role == role && n.name == name)
        .unwrap_or_else(|| {
            panic!(
                "no {role} {name:?} in {:#?}",
                s.nodes
                    .iter()
                    .map(|n| (&n.role, &n.name))
                    .collect::<Vec<_>>()
            )
        })
}

fn xdotool(args: &[&str]) {
    let st = Command::new("xdotool")
        .args(args)
        .status()
        .expect("xdotool");
    assert!(st.success(), "xdotool {args:?} failed");
}

fn click_center(n: &A11yNode) {
    let (x, y) = n.bounds.center();
    xdotool(&["mousemove", "--sync", &x.to_string(), &y.to_string()]);
    std::thread::sleep(Duration::from_millis(100));
    xdotool(&["click", "1"]);
    std::thread::sleep(Duration::from_millis(250));
}

fn activate(title: &str) {
    let out = Command::new("xdotool")
        .args(["search", "--name", &format!("^{title}$")])
        .output()
        .unwrap();
    let id = String::from_utf8_lossy(&out.stdout)
        .lines()
        .last()
        .unwrap_or_default()
        .to_string();
    assert!(!id.is_empty(), "window {title} not found by xdotool");
    xdotool(&["windowactivate", "--sync", &id]);
    std::thread::sleep(Duration::from_millis(400));
}

#[test]
fn available_in_sandbox() {
    if !in_sandbox() {
        return;
    }
    assert!(od_a11y::available());
}

fn check_fixture(gtk: &str) {
    let title = format!("Fixture GTK{gtk}");
    let app = App::fixture(gtk, &title);
    let s = snapshot_of(&title, &opts(A11yScope::ActiveWindow, 200, true));
    assert_eq!(s.coords, Some(CoordSpace::Screen));
    assert!(!s.truncated);
    let w = s.window.as_ref().unwrap();
    assert_eq!(w.pid, Some(app.pid()));
    assert!(w.app.starts_with("python"), "app = {}", w.app);
    let win = &s.nodes[0];
    assert_eq!(
        (
            win.role.as_str(),
            win.name.as_str(),
            win.parent_id.as_deref()
        ),
        ("window", title.as_str(), None)
    );
    assert!(win.states.contains(&"active".to_string()));

    let entry = find(&s, "textbox", "Your name");
    assert_eq!(entry.value.as_deref(), Some("Ada"));
    assert!(entry.states.contains(&"editable".to_string()));
    let inc = find(&s, "button", "Increment");
    find(&s, "button", "Reset");
    find(&s, "button", "Settings"); // icon-only button: name from its tooltip/description
    let check = find(&s, "checkbox", "Enable feature");
    assert_eq!(check.value.as_deref(), Some("unchecked"));
    let slider = s.nodes.iter().find(|n| n.role == "slider").expect("slider");
    assert_eq!(slider.value.as_deref(), Some("25"));
    find(&s, "text", "Count: 0");
    // No label child repeating its button; every node inside the window.
    assert!(
        !s.nodes
            .iter()
            .any(|n| n.role == "text" && n.name == "Increment")
    );
    for n in &s.nodes[1..] {
        assert!(
            win.bounds.intersects(&n.bounds),
            "{n:?} outside window {:?}",
            win.bounds
        );
        assert!(n.parent_id.is_some());
    }

    // Bounds are true screen pixels: clicking the reported centre presses the button.
    click_center(inc);
    assert!(
        app.wait_line("CLICK 1", Duration::from_secs(3)),
        "click at reported bounds missed the button"
    );
    click_center(inc);
    assert!(app.wait_line("CLICK 2", Duration::from_secs(3)));
    let s2 = snapshot_of(&title, &opts(A11yScope::ActiveWindow, 200, true));
    find(&s2, "text", "Count: 2");
    // Checkbox click flips its state.
    click_center(find(&s2, "checkbox", "Enable feature"));
    let s3 = snapshot_of(&title, &opts(A11yScope::ActiveWindow, 200, true));
    let c = find(&s3, "checkbox", "Enable feature");
    assert_eq!(c.value.as_deref(), Some("checked"), "{c:?}");
    assert!(c.states.contains(&"checked".to_string()));
}

#[test]
fn gtk3_fixture_roles_names_values_and_click() {
    if in_sandbox() {
        check_fixture("3");
    }
}

#[test]
fn gtk4_fixture_roles_names_values_and_click() {
    if in_sandbox() {
        check_fixture("4");
    }
}

#[test]
fn full_tree_mode_and_max_nodes_truncation() {
    if !in_sandbox() {
        return;
    }
    let title = "Fixture Trunc";
    let _app = App::fixture("3", title);
    let full = snapshot_of(title, &opts(A11yScope::ActiveWindow, 500, false));
    let inter = snapshot_of(title, &opts(A11yScope::ActiveWindow, 500, true));
    assert!(
        full.nodes.len() > inter.nodes.len(),
        "full {} vs interactive {}",
        full.nodes.len(),
        inter.nodes.len()
    );
    assert!(
        full.nodes.iter().any(|n| n.role == "generic"),
        "full tree keeps layout containers"
    );
    assert!(!inter.nodes.iter().any(|n| n.role == "generic"));
    for max in [1u32, 3, 5] {
        for interactive in [false, true] {
            let s = snapshot_of_any(&opts(A11yScope::ActiveWindow, max, interactive));
            assert_eq!(
                s.nodes.len(),
                max as usize,
                "max={max} interactive={interactive}"
            );
            assert!(s.truncated, "max={max} interactive={interactive}");
            // Parent ids always refer to emitted nodes.
            for n in &s.nodes {
                if let Some(p) = &n.parent_id {
                    assert!(s.nodes.iter().any(|m| &m.id == p));
                }
            }
        }
    }
}

fn snapshot_of_any(o: &A11yOptions) -> A11ySnapshot {
    od_a11y::snapshot(o).expect("snapshot")
}

#[test]
fn active_window_follows_focus_and_screen_scope_sees_all() {
    if !in_sandbox() {
        return;
    }
    let _a = App::fixture("3", "Window Alpha");
    let _b = App::fixture("4", "Window Beta");
    for title in ["Window Alpha", "Window Beta", "Window Alpha"] {
        activate(title);
        let s = snapshot_of(title, &opts(A11yScope::ActiveWindow, 100, true));
        assert_eq!(s.nodes[0].name, title);
        assert!(
            !s.nodes.iter().skip(1).any(|n| n.role == "window"),
            "only one window in active-window scope"
        );
    }
    let s = od_a11y::snapshot(&opts(A11yScope::Screen, 300, true)).unwrap();
    let wins: Vec<&str> = s
        .nodes
        .iter()
        .filter(|n| n.parent_id.is_none())
        .map(|n| n.name.as_str())
        .collect();
    assert!(
        wins.contains(&"Window Alpha") && wins.contains(&"Window Beta"),
        "{wins:?}"
    );
    assert_eq!(wins[0], "Window Alpha", "active window first");
    assert_eq!(s.window.as_ref().unwrap().title, "Window Alpha");
    // Both buttons named Increment present, each inside its own window.
    assert_eq!(
        s.nodes
            .iter()
            .filter(|n| n.role == "button" && n.name == "Increment")
            .count(),
        2
    );
}

#[test]
fn frozen_app_does_not_hang() {
    if !in_sandbox() {
        return;
    }
    let ok = App::fixture("3", "Responsive");
    let frozen = App::fixture("3", "Frozen");
    activate("Frozen");
    let _ = snapshot_of("Frozen", &opts(A11yScope::ActiveWindow, 100, true));
    assert!(
        Command::new("kill")
            .args(["-STOP", &frozen.pid().to_string()])
            .status()
            .unwrap()
            .success()
    );
    let budget = 800u64;
    for scope in [A11yScope::Screen, A11yScope::ActiveWindow] {
        let t = Instant::now();
        let r = od_a11y::snapshot(&A11yOptions {
            scope,
            max_nodes: 200,
            interactive_only: true,
            time_budget_ms: Some(budget),
            target: None,
        });
        let el = t.elapsed();
        eprintln!(
            "frozen app, {scope:?}: {:?} in {el:?}",
            r.as_ref().map(|s| (s.nodes.len(), s.truncated))
        );
        assert!(
            el < Duration::from_millis(budget + 400),
            "{scope:?} took {el:?}"
        );
        match scope {
            A11yScope::Screen => {
                let s = r.expect("screen snapshot despite a frozen app");
                assert!(
                    s.truncated,
                    "a frozen app must flag the snapshot as truncated"
                );
                assert!(
                    s.nodes.iter().any(|n| n.name == "Responsive"),
                    "responsive window still listed"
                );
                assert!(!s.nodes.iter().any(|n| n.name == "Frozen"));
            }
            // The focused app is the frozen one: either an explicit error or nothing from it.
            A11yScope::ActiveWindow => match r {
                Err(e) => assert_eq!(e.code(), "no-active-window"),
                Ok(s) => assert!(s.window.as_ref().is_none_or(|w| w.title != "Frozen")),
            },
        }
    }
    drop(frozen);
    drop(ok);
}

#[test]
fn gnome_calculator_click_by_bounds() {
    if !in_sandbox() {
        return;
    }
    if Command::new("sh")
        .args(["-c", "command -v gnome-calculator"])
        .output()
        .map(|o| !o.status.success())
        .unwrap_or(true)
    {
        eprintln!("skipped: gnome-calculator not installed");
        return;
    }
    let _app = App::spawn("gnome-calculator", &[]);
    // Title is localised: take whatever active window belongs to gnome-calculator.
    let end = Instant::now() + Duration::from_secs(20);
    let s = loop {
        if let Ok(s) = od_a11y::snapshot(&opts(A11yScope::ActiveWindow, 300, true)) {
            if s.window
                .as_ref()
                .is_some_and(|w| w.app == "gnome-calculator")
                && s.nodes.iter().any(|n| n.name == "7")
            {
                break s;
            }
        }
        assert!(Instant::now() < end, "gnome-calculator never showed up");
        std::thread::sleep(Duration::from_millis(300));
    };
    // GTK 4: coordinates were rebuilt from WINDOW extents + the X11 window origin.
    assert_eq!(s.coords, Some(CoordSpace::Screen));
    let t = Instant::now();
    let s = od_a11y::snapshot(&opts(A11yScope::ActiveWindow, 300, true)).unwrap();
    eprintln!(
        "gnome-calculator interactive snapshot: {} nodes in {:?}",
        s.nodes.len(),
        t.elapsed()
    );
    for key in ["C", "1", "2", "+", "3", "0", "="] {
        let b = find(&s, "button", key).clone();
        click_center(&b);
    }
    std::thread::sleep(Duration::from_millis(300));
    let s = od_a11y::snapshot(&opts(A11yScope::ActiveWindow, 300, true)).unwrap();
    let display: Vec<&str> = s
        .nodes
        .iter()
        .filter(|n| n.role == "textbox")
        .filter_map(|n| n.value.as_deref())
        .collect();
    assert!(
        display.iter().any(|v| v.contains("42")),
        "12+30 should display 42, textboxes = {display:?}"
    );
}

#[test]
fn webkitgtk_page_roles_names_and_click() {
    if !in_sandbox() {
        return;
    }
    let wk = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/tests/fixtures/webkit_window.py"
    );
    let app = App::spawn("python3", &[wk]);
    assert!(
        app.wait_line("READY", Duration::from_secs(20)),
        "webkit fixture did not load"
    );
    let s = snapshot_of("WebKit Fixture", &opts(A11yScope::ActiveWindow, 150, true));
    eprintln!("webkit: {} nodes", s.nodes.len());
    find(&s, "heading", "Web fixture");
    find(&s, "link", "Docs");
    assert_eq!(
        find(&s, "textbox", "Email").value.as_deref(),
        Some("ada@example.com")
    );
    assert_eq!(
        find(&s, "textbox", "Password").value,
        None,
        "password text is never read"
    );
    find(&s, "button", "Custom action");
    assert_eq!(find(&s, "slider", "Volume").value.as_deref(), Some("7"));
    find(&s, "checkbox", "Remember me");
    assert!(
        !s.nodes.iter().any(|n| n.name == "Hidden by scroll"),
        "content below the fold is dropped"
    );
    click_center(find(&s, "button", "Submit"));
    assert!(
        app.wait_line("CLICK 1", Duration::from_secs(3)),
        "click at reported bounds missed the web button"
    );
}

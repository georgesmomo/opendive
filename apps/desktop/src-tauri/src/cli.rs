//! Command-line control, so any desktop environment can bind its own shortcut
//! to OpenDive (notably GNOME on Wayland, where global key grabs from an
//! XWayland app do not fire over native Wayland windows):
//!
//! ```text
//! opendive --toggle | --show | --hide        panel visibility
//! opendive --settings [page]                 open settings (optionally on a page)
//! opendive --stop                            stop the running task
//! opendive --new                             start a new conversation (asks first if a task runs)
//! opendive --autonomy supervised|semi|full   autonomy level (full asks in the panel first)
//! opendive --ptt-down / --ptt-up             push-to-talk press / release
//! opendive --shortcut <id>                   fire any shortcut id (pressed + released)
//! opendive --version | -V                    print the version and build, then exit (no window)
//! opendive --help | -h                       print this list, then exit (no window)
//! ```
//!
//! A second invocation is forwarded to the running instance by the
//! single-instance plugin; on first launch the same flags apply at startup.

use crate::shortcuts::{self, Phase};
use tauri::{AppHandle, Runtime};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CliAction {
    Toggle,
    Show,
    Hide,
    Settings(Option<String>),
    /// Fire a shortcut id with the given phases.
    Shortcut(String, Vec<Phase>),
}

fn is_flag(s: &str) -> bool {
    s.starts_with("--")
}

/// Text printed by `--help`.
pub fn help_text() -> String {
    [
        crate::buildinfo::get().line.as_str(),
        "",
        "Usage: opendive [options]",
        "",
        "  -V, --version            print the version and the build, then exit",
        "  -h, --help               print this help, then exit",
        "      --toggle             show or hide the panel",
        "      --show | --hide      show / hide the panel",
        "      --settings [page]    open the settings (optionally on a page, e.g. voice, about)",
        "      --stop               stop the running task",
        "      --new                start a new conversation",
        "      --autonomy <level>   supervised | semi | full (full asks in the panel first)",
        "      --ptt-down | --ptt-up  push-to-talk press / release",
        "      --shortcut <id>      fire any shortcut by its id",
        "",
        "Flags act on the running instance (OpenDive keeps a single instance).",
        "",
    ]
    .join("\n")
}

/// `--version` / `-V` and `--help` / `-h` are answered before any window, GTK or the single-instance
/// check exists: the text to print, and the caller exits. `None` for every other command line.
pub fn early_output(args: &[String]) -> Option<String> {
    if args.iter().any(|a| a == "--version" || a == "-V") {
        return Some(crate::buildinfo::get().line.clone());
    }
    if args.iter().any(|a| a == "--help" || a == "-h") {
        return Some(help_text());
    }
    None
}

/// Parse argv (without the program name). Unknown flags are ignored so that
/// launchers adding their own arguments (e.g. `%U`) do not break anything.
pub fn parse(args: &[String]) -> Vec<CliAction> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        let a = args[i].as_str();
        let (flag, inline) = match a.split_once('=') {
            Some((f, v)) if is_flag(f) => (f, Some(v.to_string())),
            _ => (a, None),
        };
        let next_value = |i: &mut usize| -> Option<String> {
            if inline.is_some() {
                return inline.clone();
            }
            match args.get(*i + 1) {
                Some(v) if !is_flag(v) => {
                    *i += 1;
                    Some(v.clone())
                }
                _ => None,
            }
        };
        match flag {
            "--toggle" => out.push(CliAction::Toggle),
            "--show" => out.push(CliAction::Show),
            "--hide" => out.push(CliAction::Hide),
            "--settings" => out.push(CliAction::Settings(next_value(&mut i))),
            "--stop" => out.push(CliAction::Shortcut(
                "stop".into(),
                vec![Phase::Pressed, Phase::Released],
            )),
            // the panel's "New conversation" (same id as `--shortcut newConversation`)
            "--new" => out.push(CliAction::Shortcut(
                "newConversation".into(),
                vec![Phase::Pressed, Phase::Released],
            )),
            "--ptt-down" => out.push(CliAction::Shortcut(
                "pushToTalk".into(),
                vec![Phase::Pressed],
            )),
            "--ptt-up" => out.push(CliAction::Shortcut(
                "pushToTalk".into(),
                vec![Phase::Released],
            )),
            // the autonomy level; full autopilot still asks in the panel before it turns on
            "--autonomy" => {
                let id = match next_value(&mut i).as_deref() {
                    Some("supervised") => Some("autonomySupervised"),
                    Some("semi") => Some("autonomySemi"),
                    Some("full") => Some("autonomyFull"),
                    _ => None,
                };
                if let Some(id) = id {
                    out.push(CliAction::Shortcut(
                        id.into(),
                        vec![Phase::Pressed, Phase::Released],
                    ));
                }
            }
            "--shortcut" => {
                if let Some(id) = next_value(&mut i).filter(|id| !id.is_empty() && id.len() < 64) {
                    out.push(CliAction::Shortcut(
                        id,
                        vec![Phase::Pressed, Phase::Released],
                    ));
                }
            }
            _ => {}
        }
        i += 1;
    }
    out
}

pub fn dispatch<R: Runtime>(app: &AppHandle<R>, actions: Vec<CliAction>, second_instance: bool) {
    // A bare second launch (no flags) just brings the panel up.
    if actions.is_empty() {
        if second_instance {
            crate::windows::panel_set_visible(app, true);
        }
        return;
    }
    for a in actions {
        log::info!("cli: {a:?}");
        match a {
            CliAction::Toggle => {
                crate::windows::panel_toggle_impl(app);
            }
            CliAction::Show => crate::windows::panel_set_visible(app, true),
            CliAction::Hide => crate::windows::panel_set_visible(app, false),
            CliAction::Settings(page) => crate::windows::open_settings(app, page),
            CliAction::Shortcut(id, phases) => {
                for p in phases {
                    shortcuts::emit(app, &id, p);
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn p(a: &[&str]) -> Vec<CliAction> {
        parse(&a.iter().map(|s| s.to_string()).collect::<Vec<_>>())
    }

    #[test]
    fn parses_flags() {
        assert_eq!(p(&["--toggle"]), vec![CliAction::Toggle]);
        assert_eq!(p(&["--settings"]), vec![CliAction::Settings(None)]);
        assert_eq!(
            p(&["--settings", "voice"]),
            vec![CliAction::Settings(Some("voice".into()))]
        );
        assert_eq!(
            p(&["--settings=voice"]),
            vec![CliAction::Settings(Some("voice".into()))]
        );
        assert_eq!(
            p(&["--settings", "--show"]),
            vec![CliAction::Settings(None), CliAction::Show]
        );
        assert_eq!(
            p(&["--ptt-down"]),
            vec![CliAction::Shortcut(
                "pushToTalk".into(),
                vec![Phase::Pressed]
            )]
        );
        assert_eq!(
            p(&["--stop"]),
            vec![CliAction::Shortcut(
                "stop".into(),
                vec![Phase::Pressed, Phase::Released]
            )]
        );
        assert_eq!(
            p(&["--new"]),
            vec![CliAction::Shortcut(
                "newConversation".into(),
                vec![Phase::Pressed, Phase::Released]
            )]
        );
        assert_eq!(
            p(&["--shortcut", "cycleMode"]),
            vec![CliAction::Shortcut(
                "cycleMode".into(),
                vec![Phase::Pressed, Phase::Released]
            )]
        );
        assert_eq!(
            p(&["--autonomy", "full"]),
            vec![CliAction::Shortcut(
                "autonomyFull".into(),
                vec![Phase::Pressed, Phase::Released]
            )]
        );
        assert_eq!(
            p(&["--autonomy=supervised"]),
            vec![CliAction::Shortcut(
                "autonomySupervised".into(),
                vec![Phase::Pressed, Phase::Released]
            )]
        );
        assert!(p(&["--autonomy", "reckless"]).is_empty());
        assert!(p(&["%U", "--unknown", "file.txt"]).is_empty());
        assert!(p(&["--shortcut"]).is_empty());
    }

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn version_and_help_answer_before_any_window() {
        let line = crate::buildinfo::get().line.clone();
        assert!(line.starts_with("OpenDive "));
        assert_eq!(early_output(&args(&["--version"])), Some(line.clone()));
        assert_eq!(early_output(&args(&["-V"])), Some(line.clone()));
        // wherever it appears, and ahead of any other flag
        assert_eq!(
            early_output(&args(&["--settings", "--version"])),
            Some(line)
        );
        let help = early_output(&args(&["--help"])).unwrap();
        assert!(help.contains("--version") && help.contains("-V") && help.contains("--toggle"));
        assert!(help.starts_with("OpenDive "));
        assert_eq!(early_output(&args(&["-h"])), Some(help));
        assert_eq!(early_output(&args(&["--toggle"])), None);
        assert_eq!(early_output(&args(&[])), None);
        // `--version` is not a flag the running instance would be asked to act on
        assert!(p(&["--version"]).is_empty());
    }
}

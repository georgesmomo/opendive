//! cargo run -p od-audio --example models -- [list | download <id>... | delete <id>]
//! Models dir: $OPENDIVE_MODELS_DIR or ~/.cache/opendive/models.
#[path = "common/mod.rs"]
mod common;
use od_audio::models::ModelManager;
use std::sync::Arc;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let mm = ModelManager::new(common::models_dir());
    mm.set_progress_callback(Arc::new(|s| {
        if let Some(p) = s.progress {
            eprint!("\r{} {:5.1}%", s.id, p * 100.0);
        } else {
            eprintln!("\r{} installed={}        ", s.id, s.installed);
        }
    }));
    match args.first().map(String::as_str).unwrap_or("list") {
        "list" => {
            println!("models dir: {}", mm.dir().display());
            for s in mm.statuses() {
                println!(
                    "{:14} {:4} {:7.1} MB  {}  {}",
                    s.id,
                    format!("{:?}", s.kind).to_lowercase(),
                    s.size_mb,
                    if s.installed {
                        "installed"
                    } else {
                        "-        "
                    },
                    s.label
                );
            }
        }
        "download" => {
            for id in &args[1..] {
                let t = std::time::Instant::now();
                match mm.download(id) {
                    Ok(()) => println!("{id}: ok in {:.1}s", t.elapsed().as_secs_f32()),
                    Err(e) => {
                        eprintln!("{id}: {e}");
                        std::process::exit(1);
                    }
                }
            }
        }
        "delete" => {
            for id in &args[1..] {
                mm.delete(id).unwrap_or_else(|e| eprintln!("{id}: {e}"));
            }
        }
        other => eprintln!("unknown command {other}"),
    }
}

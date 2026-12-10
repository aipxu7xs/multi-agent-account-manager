use serde_json::{json, Value};
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const LOG_FILE_NAME: &str = "diehao-perf.jsonl";

fn log_path(app: &AppHandle) -> Option<PathBuf> {
  app.path().app_data_dir().ok().map(|dir| dir.join(LOG_FILE_NAME))
}

fn append_line(path: &Path, line: &str) {
  if let Some(parent) = path.parent() {
    let _ = std::fs::create_dir_all(parent);
  }
  if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
    let _ = writeln!(file, "{}", line);
  }
}

pub fn log_event(app: &AppHandle, event: &str, detail: Value) {
  if let Some(path) = log_path(app) {
    let line = json!({
      "ts_ms": crate::storage::now_ms(),
      "source": "backend",
      "event": event,
      "detail": detail,
    })
    .to_string();
    append_line(&path, &line);
  }
}

pub fn append_lines(app: &AppHandle, lines: Vec<String>) {
  if let Some(path) = log_path(app) {
    for line in lines {
      append_line(&path, &line.trim_end_matches('\n'));
    }
  }
}

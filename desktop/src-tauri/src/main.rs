//! Tauri shell for the review workbench.
//!
//! The scanner stays where it is (Python, in `scripts/`); this binary only picks a
//! folder, lists it, streams the generated review page, and talks to a local agent
//! over ACP. Teammates who only want to read a project can use the bundled Python
//! scanner offline; nothing here writes into the project folder.
mod acp;
mod project;

use std::path::PathBuf;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

struct AppState {
    root: Mutex<Option<PathBuf>>,
    agent: acp::Agent,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Loaded {
    root: String,
    children: Vec<project::Entry>,
}

fn require_root(state: &State<'_, AppState>) -> Result<PathBuf, String> {
    state
        .root
        .lock()
        .expect("root lock")
        .clone()
        .ok_or_else(|| "还没有选择项目文件夹".to_string())
}

#[tauri::command]
fn initial_folder(state: State<'_, AppState>) -> Option<Loaded> {
    let root = state.root.lock().expect("root lock").clone()?;
    let children = project::list(&root).ok()?;
    Some(Loaded { root: root.display().to_string(), children })
}

#[tauri::command]
fn load_folder(path: String, state: State<'_, AppState>) -> Result<Loaded, String> {
    let root = PathBuf::from(&path)
        .canonicalize()
        .map_err(|e| format!("无法打开 {path}: {e}"))?;
    let children = project::list(&root)?;
    *state.root.lock().expect("root lock") = Some(root.clone());
    state.agent.set_root(root.clone());
    Ok(Loaded { root: root.display().to_string(), children })
}

#[tauri::command]
fn list_dir(path: String, state: State<'_, AppState>) -> Result<Vec<project::Entry>, String> {
    let root = require_root(&state)?;
    project::list_child(&root, &path)
}

#[tauri::command]
fn read_text(path: String, state: State<'_, AppState>) -> Result<String, String> {
    let root = require_root(&state)?;
    project::read_text(&root, &path)
}

/// Runs the bundled scanner (or any Python the user points at) and returns the page.
#[tauri::command]
async fn build_review(state: State<'_, AppState>) -> Result<project::Review, String> {
    let root = require_root(&state)?;
    tauri::async_runtime::spawn_blocking(move || project::render(&root))
        .await
        .map_err(|e| e.to_string())?
}

/// Async on purpose: a sync command runs on the main thread, where the blocking
/// dialog waits on the same message loop that would have to service the webview.
#[tauri::command]
async fn pick_folder(app: tauri::AppHandle) -> Option<String> {
    app.dialog()
        .file()
        .set_title("选择要审阅的论文文件夹（只读）")
        .blocking_pick_folder()
        .and_then(|p| p.into_path().ok())
        .map(|p| p.display().to_string())
}

#[tauri::command]
fn agents(state: State<'_, AppState>) -> acp::Status {
    state.agent.status()
}

#[tauri::command]
fn select_agent(name: String, state: State<'_, AppState>) -> acp::Status {
    state.agent.select(&name);
    state.agent.status()
}

#[tauri::command]
async fn ask(text: String, state: State<'_, AppState>) -> Result<acp::Reply, String> {
    let agent = state.agent.clone();
    tauri::async_runtime::spawn_blocking(move || agent.send(&text))
        .await
        .map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .manage(AppState {
            root: Mutex::new(None),
            agent: acp::Agent::default(),
        })
        .invoke_handler(tauri::generate_handler![
            initial_folder,
            load_folder,
            list_dir,
            read_text,
            build_review,
            pick_folder,
            agents,
            select_agent,
            ask
        ])
        .setup(|app| {
            if let Some(arg) = std::env::args().nth(1) {
                // A folder passed on the command line wins; anything that isn't one is
                // a webview/Chromium switch and must not stop the window from showing.
                let root = PathBuf::from(&arg).canonicalize().unwrap_or_else(|_| PathBuf::from(&arg));
                if root.is_dir() {
                    let state = app.state::<AppState>();
                    *state.root.lock().expect("root lock") = Some(root.clone());
                    state.agent.set_root(root);
                }
            }
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running the viewer");
}
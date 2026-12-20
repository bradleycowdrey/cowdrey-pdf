use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;
#[cfg(desktop)]
use tauri::menu::{CheckMenuItem, IsMenuItem, Menu, MenuItem, MenuItemKind, PredefinedMenuItem, Submenu};
#[cfg(desktop)]
use tauri::Wry;
use tauri::{AppHandle, Emitter, Manager, RunEvent, WindowEvent};

#[cfg(all(target_os = "macos", feature = "app-store"))]
mod bookmarks;
mod tsa;

/// A file the person handed over (Open panel, Save panel, Finder): in the Mac App Store build, keep a
/// security-scoped bookmark so it can be reopened and saved back to after a relaunch. Nothing elsewhere.
#[allow(unused_variables)]
fn granted(app: &AppHandle, path: &str) {
    #[cfg(all(target_os = "macos", feature = "app-store"))]
    bookmarks::remember(app, path);
}

/// Before the app touches a path it was given in an earlier session (Mac App Store build only).
#[allow(unused_variables)]
fn reach(app: &AppHandle, path: &str) {
    #[cfg(all(target_os = "macos", feature = "app-store"))]
    bookmarks::access(app, path);
}

/// True in the Mac App Store build. The page reads it as window.__COWDREY_APP_STORE__ and leaves out
/// Check for Updates and the update prompts, since the App Store updates the app.
const APP_STORE: bool = cfg!(feature = "app-store");

/// Files macOS asked us to open (Finder double-click, "Open With", drag onto the Dock icon)
/// that the page has not picked up yet.
struct PendingFiles(Mutex<Vec<String>>);

/// Set once the page has saved and we are allowed to quit.
struct Quitting(AtomicBool);

#[derive(serde::Serialize, Clone)]
struct OpenedFile {
    name: String,
    path: String,
    content: String,
    /// Set when the file could not be opened (Android: a file:// address the app may not read, or a web link).
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

/// A PDF is bytes, so it travels to the page as base64.
fn load(path: &Path) -> Option<OpenedFile> {
    use base64::Engine;
    let content = base64::engine::general_purpose::STANDARD.encode(std::fs::read(path).ok()?);
    Some(OpenedFile {
        name: path.file_name()?.to_string_lossy().into_owned(),
        path: path.to_string_lossy().into_owned(),
        content,
        error: None,
    })
}

/// A file path is read here. Android hands over a content:// address instead: that comes back with no
/// content, and the page reads it through the file system plugin, which can open such addresses.
fn opened(p: &str) -> Option<OpenedFile> {
    if let Some(link) = p.strip_prefix("unsupported:") {
        return Some(OpenedFile { name: String::new(), path: link.to_string(), content: String::new(), error: Some("link".into()) });
    }
    if p.contains("://") {
        return Some(OpenedFile { name: String::new(), path: p.to_string(), content: String::new(), error: None });
    }
    // Android: a file:// address from an old file manager, which the app has no permission to read, is reported
    // to the page instead of being dropped without a word.
    #[cfg(target_os = "android")]
    if load(Path::new(p)).is_none() {
        let name = Path::new(p).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        return Some(OpenedFile { name, path: p.to_string(), content: String::new(), error: Some("unreadable".into()) });
    }
    load(Path::new(p))
}

#[tauri::command]
fn take_opened_files(app: AppHandle, state: tauri::State<PendingFiles>) -> Vec<OpenedFile> {
    let paths = std::mem::take(&mut *state.0.lock().unwrap());
    paths.iter().filter_map(|p| { granted(&app, p); opened(p) }).collect()
}

/// Reads a file chosen in the Open panel, or reopens a recent one.
#[tauri::command]
fn read_text_file(app: AppHandle, path: String) -> Result<OpenedFile, String> {
    reach(&app, &path);
    let f = load(Path::new(&path)).ok_or_else(|| format!("Could not read {path}"))?;
    granted(&app, &path);
    Ok(f)
}

/// When a file was last changed (milliseconds), or 0 if it isn't there: Save checks it before replacing a file.
#[tauri::command]
fn file_modified(app: AppHandle, path: String) -> u64 {
    reach(&app, &path);
    modified_ms(Path::new(&path))
}

#[tauri::command]
fn write_text_file(app: AppHandle, path: String, contents: String) -> Result<(), String> {
    reach(&app, &path);
    std::fs::write(&path, contents).map_err(|e| e.to_string())?;
    granted(&app, &path);
    Ok(())
}

/// Writes bytes sent as base64: Save (back to the document's own file), Save a copy, exports and extracted pages.
#[tauri::command]
fn write_binary_file(app: AppHandle, path: String, base64: String) -> Result<(), String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD.decode(base64).map_err(|e| e.to_string())?;
    reach(&app, &path);
    std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
    granted(&app, &path);
    Ok(())
}

fn modified_ms(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(serde::Serialize)]
struct FolderFile {
    path: String,
    modified: u64,
}

#[derive(serde::Serialize)]
struct FolderListing {
    name: String,
    files: Vec<FolderFile>,
    folders: Vec<String>,
}

/// The PDF files in a sync folder and its subfolders, with paths relative to it.
#[cfg(desktop)]
#[tauri::command]
fn list_folder(dir: String) -> Result<FolderListing, String> {
    let root = Path::new(&dir);
    if !root.is_dir() {
        return Err(format!("{dir} is not a folder that can be opened"));
    }
    let mut files = Vec::new();
    let mut folders = Vec::new();
    fn walk(root: &Path, dir: &Path, depth: u32, files: &mut Vec<FolderFile>, folders: &mut Vec<String>) {
        let Ok(entries) = std::fs::read_dir(dir) else { return };
        for entry in entries.flatten() {
            let path = entry.path();
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with('.') {
                continue;
            }
            let rel = path.strip_prefix(root).unwrap_or(&path).to_string_lossy().replace('\\', "/");
            if path.is_dir() {
                folders.push(rel);
                if depth < 8 {
                    walk(root, &path, depth + 1, files, folders);
                }
            } else {
                let ext = path.extension().map(|e| e.to_string_lossy().to_lowercase()).unwrap_or_default();
                if ext == "pdf" {
                    files.push(FolderFile { modified: modified_ms(&path), path: rel });
                }
            }
        }
    }
    walk(root, root, 0, &mut files, &mut folders);
    let name = root.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| dir.clone());
    Ok(FolderListing { name, files, folders })
}

/// Writes a file in a sync folder, creating its folders, and returns its new modification time.
#[cfg(desktop)]
#[tauri::command]
fn write_in_folder(path: String, contents: String) -> Result<u64, String> {
    let p = Path::new(&path);
    if let Some(parent) = p.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(p, contents).map_err(|e| e.to_string())?;
    Ok(modified_ms(p))
}

/// Deletes a file from a sync folder (it is already gone if it isn't there).
#[cfg(desktop)]
#[tauri::command]
fn remove_file(path: String) -> Result<(), String> {
    match std::fs::remove_file(&path) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.to_string()),
        _ => Ok(()),
    }
}

/// Rename… (File > Rename, or the name in the title bar): renames the document's file where it is. A file already
/// there with that name is never replaced; the page says so instead.
#[tauri::command]
fn rename_file(app: AppHandle, from: String, to: String) -> Result<(), String> {
    reach(&app, &from);
    let (a, b) = (Path::new(&from), Path::new(&to));
    if a.parent() != b.parent() {
        return Err("a file can only be renamed in its own folder".into());
    }
    // Only the letters' case changing (report.pdf -> Report.pdf) is the same file on the Mac and Windows: allowed.
    let same = from.to_lowercase() == to.to_lowercase();
    if b.exists() && !same {
        return Err(format!("{} is already in that folder", b.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()));
    }
    std::fs::rename(a, b).map_err(|e| e.to_string())?;
    granted(&app, &to);
    Ok(())
}

/// Windows (and Linux) open a PDF by starting the app with its path: Explorer's double-click, Open with, or a PDF
/// dropped on the app's icon. The paths that name a PDF that exists.
#[cfg(all(desktop, not(target_os = "macos")))]
fn pdf_args(args: &[String]) -> Vec<String> {
    args.iter()
        .skip(1)
        .filter(|a| !a.starts_with('-') && Path::new(a).is_file() && a.to_lowercase().ends_with(".pdf"))
        .cloned()
        .collect()
}

/// Opens the system print dialog for the page (its PDF button saves a PDF).
#[cfg(desktop)]
#[tauri::command]
fn print_page(window: tauri::WebviewWindow) -> Result<(), String> {
    window.print().map_err(|e| e.to_string())
}

/// Writes a copy to share into the app's temporary folder and returns its path, for the share sheet
/// (iPhone, iPad and Android) or the share menu (Mac).
#[tauri::command]
fn write_share_file(app: AppHandle, name: String, contents: String, base64: Option<String>, append: Option<bool>) -> Result<String, String> {
    use base64::Engine;
    let name: String = name.chars().map(|c| if matches!(c, '/' | '\\' | ':') { '-' } else { c }).collect();
    // Android has no usable temporary folder of its own: use a folder in the app's cache, which the share sheet can
    // read. A subfolder, because the plugin copies the file into the cache folder itself before sharing it.
    #[cfg(target_os = "android")]
    let dir = app.path().app_cache_dir().map_err(|e| e.to_string())?.join("outgoing");
    #[cfg(not(target_os = "android"))]
    let dir = { let _ = &app; std::env::temp_dir() };
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join(if name.trim().is_empty() { "Document.pdf".into() } else { name });
    let bytes = match base64 {
        Some(b) => base64::engine::general_purpose::STANDARD.decode(b).map_err(|e| e.to_string())?,
        None => contents.into_bytes(),
    };
    // A large file comes in several parts (Android), so no single message holds all of it.
    if append.unwrap_or(false) {
        use std::io::Write;
        std::fs::OpenOptions::new().append(true).open(&path).and_then(|mut f| f.write_all(&bytes))
    } else {
        std::fs::write(&path, bytes)
    }
    .map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().into_owned())
}

/// Called just before an update relaunches the app, so the quit handler lets it go.
#[tauri::command]
fn allow_exit(app: AppHandle) {
    app.state::<Quitting>().0.store(true, Ordering::SeqCst);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.state::<Quitting>().0.store(true, Ordering::SeqCst);
    app.exit(0);
}

/// Set while the page asks about unsaved files, so the quit below waits for the answer.
struct QuitHeld(AtomicBool);

#[tauri::command]
fn hold_quit(app: AppHandle, hold: bool) {
    app.state::<QuitHeld>().0.store(hold, Ordering::SeqCst);
}

/// Ask the page to save, then quit. If the page does not answer quickly, quit anyway,
/// unless it is asking the person what to do with unsaved files.
fn flush_then_quit(app: &AppHandle) {
    let _ = app.emit("flush-and-quit", ());
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        if handle.state::<QuitHeld>().0.load(Ordering::SeqCst) {
            return;
        }
        handle.state::<Quitting>().0.store(true, Ordering::SeqCst);
        handle.exit(0);
    });
}

/// One menu in the menu bar, described by the page so it matches the in-app menus exactly.
#[cfg(desktop)]
#[derive(serde::Deserialize)]
struct MenuSpec {
    title: String,
    items: Vec<ItemSpec>,
}

#[cfg(desktop)]
#[derive(serde::Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum ItemSpec {
    Item { id: String, label: String, accel: Option<String>, checked: Option<bool>, enabled: Option<bool> },
    Sep,
    Native { role: String },
}

#[cfg(desktop)]
type Item = Box<dyn IsMenuItem<Wry>>;

#[cfg(desktop)]
fn build_items(app: &AppHandle, specs: &[ItemSpec]) -> tauri::Result<Vec<Item>> {
    let mut out: Vec<Item> = Vec::new();
    for spec in specs {
        match spec {
            ItemSpec::Sep => out.push(Box::new(PredefinedMenuItem::separator(app)?)),
            ItemSpec::Native { role } => match role.as_str() {
                "cut" => out.push(Box::new(PredefinedMenuItem::cut(app, None)?)),
                "copy" => out.push(Box::new(PredefinedMenuItem::copy(app, None)?)),
                "paste" => out.push(Box::new(PredefinedMenuItem::paste(app, None)?)),
                "undo" => out.push(Box::new(PredefinedMenuItem::undo(app, None)?)),
                "redo" => out.push(Box::new(PredefinedMenuItem::redo(app, None)?)),
                "select_all" => out.push(Box::new(PredefinedMenuItem::select_all(app, None)?)),
                _ => {}
            },
            // A command that doesn't apply now (Save with no document) is greyed out, as the page's menus show it.
            ItemSpec::Item { id, label, accel, checked, enabled } => {
                let enabled = enabled.unwrap_or(true);
                match checked {
                    Some(on) => out.push(Box::new(CheckMenuItem::with_id(app, id, label, enabled, *on, accel.as_deref())?)),
                    None => out.push(Box::new(MenuItem::with_id(app, id, label, enabled, accel.as_deref())?)),
                }
            }
        }
    }
    Ok(out)
}

#[cfg(desktop)]
fn submenu(app: &AppHandle, title: &str, items: &[Item]) -> tauri::Result<Submenu<Wry>> {
    let refs: Vec<&dyn IsMenuItem<Wry>> = items.iter().map(|b| b.as_ref()).collect();
    Submenu::with_items(app, title, true, &refs)
}

/// Replace the menu bar: the Cowdrey.PDF app menu, the page's own menus, then Window.
#[cfg(desktop)]
#[tauri::command]
fn set_menu(app: AppHandle, menus: Vec<MenuSpec>) -> Result<(), String> {
    let build = || -> tauri::Result<Menu<Wry>> {
        let mut app_items: Vec<Item> = vec![
            Box::new(MenuItem::with_id(&app, "cmd:about", "About Cowdrey.PDF", true, None::<&str>)?),
            Box::new(MenuItem::with_id(&app, "cmd:checkUpdates", "Check for Updates…", true, None::<&str>)?),
            Box::new(PredefinedMenuItem::separator(&app)?),
            Box::new(PredefinedMenuItem::services(&app, None)?),
            Box::new(PredefinedMenuItem::separator(&app)?),
            Box::new(PredefinedMenuItem::hide(&app, None)?),
            Box::new(PredefinedMenuItem::hide_others(&app, None)?),
            Box::new(PredefinedMenuItem::show_all(&app, None)?),
            Box::new(PredefinedMenuItem::separator(&app)?),
            // a custom Quit so the page can save before the app exits (the predefined one skips that)
            Box::new(MenuItem::with_id(&app, "app:quit", "Quit Cowdrey.PDF", true, Some("CmdOrCtrl+Q"))?),
        ];
        // The App Store updates the Mac App Store build itself.
        if APP_STORE {
            app_items.remove(1);
        }
        let mut subs: Vec<Submenu<Wry>> = vec![submenu(&app, "Cowdrey.PDF", &app_items)?];
        let mut window_added = false;
        for m in &menus {
            if m.title == "Help" && !window_added {
                subs.push(window_menu(&app)?);
                window_added = true;
            }
            let items = build_items(&app, &m.items)?;
            subs.push(submenu(&app, &m.title, &items)?);
        }
        if !window_added {
            subs.push(window_menu(&app)?);
        }
        let refs: Vec<&dyn IsMenuItem<Wry>> = subs.iter().map(|s| s as &dyn IsMenuItem<Wry>).collect();
        Menu::with_items(&app, &refs)
    };
    let menu = build().map_err(|e| e.to_string())?;
    app.set_menu(menu).map_err(|e| e.to_string())?;
    Ok(())
}

/// Grey out or turn back on some of the page's menu items, without rebuilding the menu bar: `items` are
/// [id, enabled] pairs, sent by the page for the items that changed since the last call.
#[cfg(desktop)]
#[tauri::command]
fn set_menu_enabled(app: AppHandle, items: Vec<(String, bool)>) -> Result<(), String> {
    fn walk(kinds: Vec<MenuItemKind<Wry>>, want: &std::collections::HashMap<String, bool>) -> tauri::Result<()> {
        for kind in kinds {
            match &kind {
                MenuItemKind::Submenu(s) => walk(s.items()?, want)?,
                MenuItemKind::MenuItem(i) => {
                    if let Some(on) = want.get(i.id().0.as_str()) {
                        i.set_enabled(*on)?;
                    }
                }
                MenuItemKind::Check(i) => {
                    if let Some(on) = want.get(i.id().0.as_str()) {
                        i.set_enabled(*on)?;
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }
    let Some(menu) = app.menu() else { return Ok(()) };
    let want: std::collections::HashMap<String, bool> = items.into_iter().collect();
    let kinds = menu.items().map_err(|e| e.to_string())?;
    walk(kinds, &want).map_err(|e| e.to_string())
}

#[cfg(desktop)]
fn window_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let items: Vec<Item> = vec![
        Box::new(PredefinedMenuItem::minimize(app, None)?),
        Box::new(PredefinedMenuItem::maximize(app, None)?),
        Box::new(PredefinedMenuItem::fullscreen(app, None)?),
        Box::new(PredefinedMenuItem::separator(app)?),
        // Cmd+W closes the document (File > Close); Cmd+Shift+W closes the window.
        Box::new(MenuItem::with_id(app, "app:closeWindow", "Close Window", true, Some("CmdOrCtrl+Shift+W"))?),
    ];
    submenu(app, "Window", &items)
}

/// The Mac app and the iPhone and iPad app share this entry point. On iOS the page runs as it does
/// on the web, so the menu bar, in-place updates and file paths are Mac-only.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    // Windows: one Cowdrey.PDF at a time, as Word and Acrobat run. A PDF opened from Explorer while it runs goes to
    // the open window (as Finder's Open does on the Mac) instead of starting a second copy of the app.
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
        let paths = pdf_args(&args);
        if !paths.is_empty() {
            app.state::<PendingFiles>().0.lock().unwrap().extend(paths);
            let _ = app.emit("open-files", ());
        }
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.set_focus();
        }
    }));
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init());
    // In-place updates for the Developer ID build only (cargo feature "updater", on by default).
    #[cfg(all(desktop, feature = "updater"))]
    let builder = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init());
    // Tells the page it runs as the Mac App Store build, before any of its scripts run.
    let builder = if APP_STORE {
        builder.plugin(tauri::plugin::Builder::<tauri::Wry>::new("app-store").js_init_script("window.__COWDREY_APP_STORE__ = true;").build())
    } else {
        builder
    };
    #[cfg(desktop)]
    let builder = builder
        .invoke_handler(tauri::generate_handler![take_opened_files, read_text_file, file_modified, write_text_file, write_binary_file, rename_file, list_folder, write_in_folder, remove_file, print_page, write_share_file, quit_app, allow_exit, set_menu, set_menu_enabled, hold_quit, tsa::tsa_post, tsa::pki_fetch])
        .on_menu_event(|app, event| {
            if event.id().0 == "app:quit" || event.id().0 == "app:closeWindow" {
                flush_then_quit(app);
                return;
            }
            if let Some(cmd) = event.id().0.strip_prefix("cmd:") {
                let _ = app.emit("menu-command", cmd.to_string());
            }
        });
    // The Mac share menu (Mail, Messages, AirDrop, Notes) for Share… and Share Cowdrey.PDF.
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_plugin_sharekit::init());
    #[cfg(target_os = "android")]
    let builder = builder.plugin(tauri_plugin_fs::init());
    #[cfg(mobile)]
    let builder = builder
        .plugin(tauri_plugin_sharekit::init())
        .invoke_handler(tauri::generate_handler![take_opened_files, read_text_file, file_modified, write_text_file, write_binary_file, rename_file, write_share_file, quit_app, allow_exit, hold_quit, tsa::tsa_post, tsa::pki_fetch]);
    // Automated checks in the iPhone Simulator (see .github/workflows/ios-qa.yml): with COWDREY_QA set, the page
    // opens that panel a few seconds after launch, so the check can photograph it. Nothing happens otherwise.
    #[cfg(mobile)]
    let builder = builder.setup(|app| {
        if let Ok(kind) = std::env::var("COWDREY_QA") {
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(8));
                let kind: String = kind.chars().filter(|c| c.is_ascii_alphanumeric()).collect();
                if let Some(w) = handle.get_webview_window("main") {
                    let _ = w.eval(&format!("window.__cowdreyQA && window.__cowdreyQA('{kind}')"));
                }
            });
        }
        Ok(())
    });
    // The PDFs Windows started the app with: the page picks them up when it asks for opened files.
    #[cfg(all(desktop, not(target_os = "macos")))]
    let first: Vec<String> = pdf_args(&std::env::args().collect::<Vec<_>>());
    #[cfg(not(all(desktop, not(target_os = "macos"))))]
    let first: Vec<String> = Vec::new();
    builder
        .manage(PendingFiles(Mutex::new(first)))
        .manage(Quitting(AtomicBool::new(false)))
        .manage(QuitHeld(AtomicBool::new(false)))
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                if !app.state::<Quitting>().0.load(Ordering::SeqCst) {
                    api.prevent_close();
                    flush_then_quit(app);
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("Cowdrey.PDF could not start")
        .run(|app, event| {
            if let RunEvent::ExitRequested { api, code, .. } = &event {
                if code.is_none() && !app.state::<Quitting>().0.load(Ordering::SeqCst) {
                    api.prevent_exit();
                    flush_then_quit(app);
                }
            }
            // Finder "Open With" on the Mac, "Open in Cowdrey.PDF" from Files or Mail on iPhone and iPad, and
            // "Open with" from a file manager, Drive or Gmail on Android (a content:// address).
            #[cfg(any(target_os = "macos", target_os = "ios", target_os = "android"))]
            if let RunEvent::Opened { urls } = &event {
                let paths: Vec<String> = urls
                    .iter()
                    .filter_map(|u| match u.to_file_path() {
                        Ok(p) => Some(p.to_string_lossy().into_owned()),
                        Err(_) if u.scheme() == "content" => Some(u.to_string()),
                        // a PDF link from a web page (Android): the page says to download it first
                        Err(_) if cfg!(target_os = "android") && matches!(u.scheme(), "http" | "https") => Some(format!("unsupported:{u}")),
                        Err(_) => None,
                    })
                    .collect();
                if !paths.is_empty() {
                    app.state::<PendingFiles>().0.lock().unwrap().extend(paths);
                    let _ = app.emit("open-files", ());
                    #[cfg(desktop)]
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.set_focus();
                    }
                }
            }
            let _ = (app, event);
        });
}

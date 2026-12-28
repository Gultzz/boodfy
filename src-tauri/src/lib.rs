mod ai_client;
mod pdf_stream;
mod sherpa_ffi;
mod single_instance;
mod storage;
mod tts_manager;
mod wav_dsp;

use std::fs;
use std::path::Path;
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;

struct LaunchBookState(Mutex<Option<String>>);

fn is_valid_book_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 120
        && value
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn extract_launch_book_from_args() -> Option<String> {
    for arg in std::env::args().skip(1) {
        if let Some(rest) = arg.strip_prefix("--open-book=") {
            let clean = rest.trim_matches('"').trim_matches('\'').trim();
            if is_valid_book_id(clean) {
                return Some(clean.to_string());
            }
        }
        if let Some(rest) = arg.strip_prefix("boodfy://book/") {
            let clean = rest
                .split(['/', '?', '#'])
                .next()
                .unwrap_or("")
                .trim();
            if is_valid_book_id(clean) {
                return Some(clean.to_string());
            }
        }
    }
    None
}

#[cfg(target_os = "windows")]
fn enable_prevent_sleep() {
    use windows_sys::Win32::System::Power::{
        SetThreadExecutionState, ES_CONTINUOUS, ES_DISPLAY_REQUIRED, ES_SYSTEM_REQUIRED,
    };
    unsafe {
        SetThreadExecutionState(ES_CONTINUOUS | ES_SYSTEM_REQUIRED | ES_DISPLAY_REQUIRED);
    }
}

#[cfg(target_os = "windows")]
fn disable_prevent_sleep() {
    use windows_sys::Win32::System::Power::{SetThreadExecutionState, ES_CONTINUOUS};
    unsafe {
        SetThreadExecutionState(ES_CONTINUOUS);
    }
}

#[cfg(not(target_os = "windows"))]
fn enable_prevent_sleep() {}

#[cfg(not(target_os = "windows"))]
fn disable_prevent_sleep() {}

fn parse_byte_range(header: &str, total_len: usize) -> Option<(usize, usize)> {
    let spec = header.trim().strip_prefix("bytes=")?;
    let first_range = spec.split(',').next()?.trim();
    let (start_str, end_str) = first_range.split_once('-')?;
    if total_len == 0 {
        return None;
    }
    if start_str.is_empty() {
        let suffix: usize = end_str.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total_len.saturating_sub(suffix);
        return Some((start, total_len - 1));
    }
    let start: usize = start_str.trim().parse().ok()?;
    if start >= total_len {
        return None;
    }
    let end = if end_str.trim().is_empty() {
        total_len - 1
    } else {
        end_str.trim().parse::<usize>().ok()?.min(total_len - 1)
    };
    if end < start {
        return None;
    }
    Some((start, end))
}

#[tauri::command]
fn app_get_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

#[tauri::command]
fn app_get_data_path(app: AppHandle) -> String {
    storage::app_data_root(&app)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default()
}

#[tauri::command]
fn app_consume_launch_book(state: State<'_, LaunchBookState>) -> Option<String> {
    state.0.lock().ok().and_then(|mut guard| guard.take())
}

#[tauri::command]
fn window_toggle_fullscreen(window: tauri::WebviewWindow) -> Result<bool, String> {
    let current = window.is_fullscreen().map_err(|e| e.to_string())?;
    let next = !current;
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn window_is_fullscreen(window: tauri::WebviewWindow) -> Result<bool, String> {
    window.is_fullscreen().map_err(|e| e.to_string())
}

#[tauri::command]
fn shell_open_path(app: AppHandle, dir_path: String) -> Result<(), String> {
    app.opener()
        .open_path(dir_path, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn shell_open_external(app: AppHandle, url: String) -> Result<(), String> {
    if !url.to_lowercase().starts_with("http://") && !url.to_lowercase().starts_with("https://") {
        return Err("URL externa inválida".to_string());
    }
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    enable_prevent_sleep();
    let launch_book = extract_launch_book_from_args();
    let launch_book_for_setup = launch_book.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .manage(pdf_stream::PdfPoolState::default())
        .manage(tts_manager::TtsState::default())
        .manage(LaunchBookState(Mutex::new(launch_book)))
        .register_uri_scheme_protocol("bookly-cover", |ctx, request| {
            let app = ctx.app_handle();
            let uri_path = request.uri().path();
            let file_name = Path::new(uri_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            if file_name.is_empty() {
                return tauri::http::Response::builder()
                    .status(404)
                    .header("Access-Control-Allow-Origin", "*")
                    .body(Vec::new())
                    .unwrap();
            }
            if let Ok(dir) = storage::covers_dir(app) {
                let fp = dir.join(file_name);
                if let Ok(bytes) = fs::read(&fp) {
                    let mime = if file_name.ends_with(".webp") {
                        "image/webp"
                    } else if file_name.ends_with(".jpg") || file_name.ends_with(".jpeg") {
                        "image/jpeg"
                    } else {
                        "image/png"
                    };
                    return tauri::http::Response::builder()
                        .status(200)
                        .header("Content-Type", mime)
                        .header("Access-Control-Allow-Origin", "*")
                        .body(bytes)
                        .unwrap();
                }
            }
            tauri::http::Response::builder()
                .status(404)
                .header("Access-Control-Allow-Origin", "*")
                .body(Vec::new())
                .unwrap()
        })
        .register_uri_scheme_protocol("boodfy-tts", |ctx, request| {
            let app = ctx.app_handle();
            let uri_path = request.uri().path();
            let file_name = Path::new(uri_path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("");
            let valid_wav = file_name.ends_with(".wav")
                && file_name[..file_name.len() - 4]
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
            if !valid_wav {
                return tauri::http::Response::builder()
                    .status(404)
                    .header("Access-Control-Allow-Origin", "*")
                    .body(Vec::new())
                    .unwrap();
            }
            if let Ok(dir) = tts_manager::tts_cache_dir(app) {
                let fp = dir.join(file_name);
                if let Ok(bytes) = fs::read(&fp) {
                    let total_len = bytes.len();
                    if let Some(range_val) = request
                        .headers()
                        .get("range")
                        .and_then(|h| h.to_str().ok())
                    {
                        if let Some((start, end)) = parse_byte_range(range_val, total_len) {
                            let slice = bytes[start..=end].to_vec();
                            return tauri::http::Response::builder()
                                .status(206)
                                .header("Content-Type", "audio/wav")
                                .header("Accept-Ranges", "bytes")
                                .header("Content-Length", slice.len().to_string())
                                .header(
                                    "Content-Range",
                                    format!("bytes {start}-{end}/{total_len}"),
                                )
                                .header("Cache-Control", "no-store")
                                .header("Access-Control-Allow-Origin", "*")
                                .body(slice)
                                .unwrap();
                        }
                    }
                    return tauri::http::Response::builder()
                        .status(200)
                        .header("Content-Type", "audio/wav")
                        .header("Accept-Ranges", "bytes")
                        .header("Content-Length", total_len.to_string())
                        .header("Cache-Control", "no-store")
                        .header("Access-Control-Allow-Origin", "*")
                        .body(bytes)
                        .unwrap();
                }
            }
            tauri::http::Response::builder()
                .status(404)
                .header("Access-Control-Allow-Origin", "*")
                .body(Vec::new())
                .unwrap()
        })
        .setup(move |app| {
            if !single_instance::init_single_instance(
                app.handle(),
                launch_book_for_setup.as_deref(),
            ) {
                disable_prevent_sleep();
                std::process::exit(0);
            }
            tts_manager::clear_tts_cache_dir(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::Destroyed = event {
                let app = window.app_handle();
                if let Some(tts) = app.try_state::<tts_manager::TtsState>() {
                    tts.dispose(app);
                } else {
                    tts_manager::clear_tts_cache_dir(app);
                }
                single_instance::cleanup_port_file(app);
                disable_prevent_sleep();
            }
        })
        .invoke_handler(tauri::generate_handler![
            storage::dialog_open_files,
            storage::dialog_open_folder,
            storage::data_read,
            storage::data_write,
            storage::file_exists,
            storage::file_read_pdf,
            storage::file_get_page_count,
            storage::file_scan_folder,
            storage::file_expand_dropped_paths,
            storage::file_get_name,
            storage::file_relocate,
            storage::file_import_copy,
            storage::file_delete_managed,
            storage::cover_save,
            storage::cover_get,
            storage::cover_delete,
            storage::cover_read_as_data_url,
            storage::shortcut_create_desktop,
            pdf_stream::pdf_get_file_info,
            pdf_stream::pdf_read_range,
            pdf_stream::pdf_close_file,
            pdf_stream::drawings_read,
            pdf_stream::drawings_write,
            pdf_stream::drawings_delete,
            ai_client::ai_set_key,
            ai_client::ai_has_key,
            ai_client::ai_clear_key,
            ai_client::ai_list_models,
            ai_client::ai_test,
            ai_client::ai_complete,
            tts_manager::tts_get_status,
            tts_manager::tts_download,
            tts_manager::tts_cancel_download,
            tts_manager::tts_cancel_up_to,
            tts_manager::tts_warm_engine,
            tts_manager::tts_clear_cache,
            tts_manager::tts_evict_page_cache,
            tts_manager::tts_delete_model,
            tts_manager::tts_synthesize,
            app_get_version,
            app_get_data_path,
            app_consume_launch_book,
            window_toggle_fullscreen,
            window_is_fullscreen,
            shell_open_path,
            shell_open_external,
        ])
        .run(tauri::generate_context!())
        .expect("Erro ao iniciar Boodfy Desktop (Rust / Tauri v2)");
}

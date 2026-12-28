//! Zero-dependency single-instance guard & loopback IPC for desktop book shortcuts.
//!
//! When a user double-clicks a book shortcut while Boodfy is already running,
//! the second process sends `--open-book=<bookId>` (or `FOCUS`) to the primary
//! instance and exits immediately so the existing window focuses and opens the book.

use std::fs;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const PORT_FILE_NAME: &str = ".boodfy-instance.port";

fn port_file_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?;
    let _ = fs::create_dir_all(&dir);
    Some(dir.join(PORT_FILE_NAME))
}

#[cfg(target_os = "windows")]
fn try_acquire_os_mutex() -> bool {
    use std::ptr;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_ALREADY_EXISTS};
    use windows_sys::Win32::System::Threading::CreateMutexW;

    let name: Vec<u16> = "Local\\BoodfyDesktopRustSingleInstance\0"
        .encode_utf16()
        .collect();
    let handle = unsafe { CreateMutexW(ptr::null(), 0, name.as_ptr()) };
    if handle.is_null() {
        return true;
    }
    let err = unsafe { GetLastError() };
    if err == ERROR_ALREADY_EXISTS {
        false
    } else {
        // Intentionally leak the OS mutex handle for the lifetime of the primary process
        true
    }
}

#[cfg(not(target_os = "windows"))]
fn try_acquire_os_mutex() -> bool {
    true
}

fn forward_to_existing_instance(port_path: &PathBuf, launch_book_id: Option<&str>) -> bool {
    let Ok(raw_port) = fs::read_to_string(port_path) else {
        return false;
    };
    let Ok(port) = raw_port.trim().parse::<u16>() else {
        return false;
    };
    let addr = format!("127.0.0.1:{port}");
    let Ok(mut stream) = TcpStream::connect_timeout(
        &addr.parse().unwrap(),
        Duration::from_millis(600),
    ) else {
        return false;
    };
    let _ = stream.set_write_timeout(Some(Duration::from_millis(600)));
    let payload = match launch_book_id {
        Some(id) if !id.is_empty() => format!("OPEN:{id}\n"),
        _ => "FOCUS\n".to_string(),
    };
    stream.write_all(payload.as_bytes()).is_ok()
}

/// Ensures single instance. Returns `true` if this is the primary instance,
/// or `false` if we forwarded the command to an already-running instance.
pub fn init_single_instance(app: &AppHandle, launch_book_id: Option<&str>) -> bool {
    let Some(port_path) = port_file_path(app) else {
        return true;
    };

    #[cfg(target_os = "windows")]
    if !try_acquire_os_mutex() {
        if forward_to_existing_instance(&port_path, launch_book_id) {
            return false;
        }
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = try_acquire_os_mutex();
        if forward_to_existing_instance(&port_path, launch_book_id) {
            return false;
        }
    }

    let Ok(listener) = TcpListener::bind("127.0.0.1:0") else {
        return true;
    };
    let Ok(local_addr) = listener.local_addr() else {
        return true;
    };
    let _ = fs::write(&port_path, local_addr.port().to_string());

    let app_handle = app.clone();
    std::thread::spawn(move || {
        for stream_res in listener.incoming() {
            let Ok(mut stream) = stream_res else {
                continue;
            };
            let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
            let mut msg = String::new();
            let _ = stream.read_to_string(&mut msg);
            let trimmed = msg.trim();

            if let Some(win) = app_handle.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }

            if let Some(book_id) = trimmed.strip_prefix("OPEN:") {
                let clean = book_id.trim();
                if !clean.is_empty()
                    && clean
                        .chars()
                        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
                {
                    let _ = app_handle.emit("app:open-book", clean.to_string());
                }
            }
        }
    });

    true
}

pub fn cleanup_port_file(app: &AppHandle) {
    if let Some(port_path) = port_file_path(app) {
        let _ = fs::remove_file(port_path);
    }
}

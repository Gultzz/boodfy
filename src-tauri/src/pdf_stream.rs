//! High-performance LRU PDF file-handle pool for 256 KB range streaming
//! + isolated per-book drawings persistence (`drawings/<safeBookId>.json`).

use serde::Serialize;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Instant;
use tauri::{AppHandle, Manager, State};

const MAX_OPEN_PDF_HANDLES: usize = 4;

struct PdfHandleEntry {
    file: File,
    file_size: u64,
    last_used: Instant,
}

pub struct PdfPoolState {
    pool: Mutex<HashMap<String, PdfHandleEntry>>,
}

impl Default for PdfPoolState {
    fn default() -> Self {
        Self {
            pool: Mutex::new(HashMap::new()),
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfFileInfo {
    pub ok: bool,
    pub file_size: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn sanitize_book_id(book_id: &str) -> Result<String, String> {
    let safe: String = book_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(120)
        .collect();
    if safe.is_empty() {
        Err("Identificador de livro inválido".to_string())
    } else {
        Ok(safe)
    }
}

fn drawings_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("drawings");
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

#[tauri::command]
pub fn pdf_get_file_info(file_path: String) -> PdfFileInfo {
    if !file_path.to_lowercase().ends_with(".pdf") {
        return PdfFileInfo {
            ok: false,
            file_size: 0,
            error: Some("Caminho de PDF inválido.".to_string()),
        };
    }
    match fs::metadata(&file_path) {
        Ok(meta) => PdfFileInfo {
            ok: true,
            file_size: meta.len(),
            error: None,
        },
        Err(e) => PdfFileInfo {
            ok: false,
            file_size: 0,
            error: Some(e.to_string()),
        },
    }
}

#[tauri::command]
pub fn pdf_read_range(
    state: State<'_, PdfPoolState>,
    file_path: String,
    begin: u64,
    end: u64,
) -> Result<tauri::ipc::Response, String> {
    if !file_path.to_lowercase().ends_with(".pdf") {
        return Err("Caminho de PDF inválido".to_string());
    }

    let mut pool = state.pool.lock().map_err(|e| e.to_string())?;
    if !pool.contains_key(&file_path) {
        if pool.len() >= MAX_OPEN_PDF_HANDLES {
            if let Some(oldest_key) = pool
                .iter()
                .min_by_key(|(_, entry)| entry.last_used)
                .map(|(k, _)| k.clone())
            {
                pool.remove(&oldest_key);
            }
        }
        let file = File::open(&file_path).map_err(|e| e.to_string())?;
        let file_size = file.metadata().map_err(|e| e.to_string())?.len();
        pool.insert(
            file_path.clone(),
            PdfHandleEntry {
                file,
                file_size,
                last_used: Instant::now(),
            },
        );
    }

    let entry = pool
        .get_mut(&file_path)
        .ok_or_else(|| "Falha ao abrir arquivo PDF".to_string())?;
    entry.last_used = Instant::now();

    let safe_begin = begin.min(entry.file_size);
    let safe_end = end.max(safe_begin).min(entry.file_size);
    let length = (safe_end - safe_begin) as usize;
    if length == 0 {
        return Ok(tauri::ipc::Response::new(Vec::<u8>::new()));
    }

    entry
        .file
        .seek(SeekFrom::Start(safe_begin))
        .map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; length];
    let bytes_read = entry.file.read(&mut buf).map_err(|e| e.to_string())?;
    buf.truncate(bytes_read);
    Ok(tauri::ipc::Response::new(buf))
}

#[tauri::command]
pub fn pdf_close_file(state: State<'_, PdfPoolState>, file_path: String) -> bool {
    if let Ok(mut pool) = state.pool.lock() {
        pool.remove(&file_path);
    }
    true
}

#[tauri::command]
pub fn drawings_read(app: AppHandle, book_id: String) -> Vec<serde_json::Value> {
    let Ok(safe_id) = sanitize_book_id(&book_id) else {
        return Vec::new();
    };
    let Ok(dir) = drawings_dir(&app) else {
        return Vec::new();
    };
    let file_path = dir.join(format!("{safe_id}.json"));
    let backup_path = dir.join(format!("{safe_id}.json.backup"));

    for path in [&file_path, &backup_path] {
        if let Ok(raw) = fs::read_to_string(path) {
            if let Ok(serde_json::Value::Array(arr)) = serde_json::from_str(&raw) {
                return arr;
            }
        }
    }
    Vec::new()
}

#[tauri::command]
pub fn drawings_write(
    app: AppHandle,
    book_id: String,
    strokes: Vec<serde_json::Value>,
) -> Result<bool, String> {
    let safe_id = sanitize_book_id(&book_id)?;
    let dir = drawings_dir(&app)?;
    let file_path = dir.join(format!("{safe_id}.json"));
    let tmp_path = dir.join(format!("{safe_id}.json.tmp"));
    let backup_path = dir.join(format!("{safe_id}.json.backup"));

    if strokes.is_empty() {
        let _ = fs::remove_file(&file_path);
        let _ = fs::remove_file(&backup_path);
        return Ok(true);
    }

    let serialized = serde_json::to_string(&strokes).map_err(|e| e.to_string())?;
    fs::write(&tmp_path, serialized).map_err(|e| e.to_string())?;
    if file_path.exists() {
        let _ = fs::copy(&file_path, &backup_path);
    }
    fs::rename(&tmp_path, &file_path).map_err(|e| e.to_string())?;
    Ok(true)
}

#[tauri::command]
pub fn drawings_delete(app: AppHandle, book_id: String) -> bool {
    let Ok(safe_id) = sanitize_book_id(&book_id) else {
        return false;
    };
    let Ok(dir) = drawings_dir(&app) else {
        return false;
    };
    let _ = fs::remove_file(dir.join(format!("{safe_id}.json")));
    let _ = fs::remove_file(dir.join(format!("{safe_id}.json.backup")));
    true
}

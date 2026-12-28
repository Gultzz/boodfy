//! Local storage with `.backup` recovery, native file dialogs, managed PDF library,
//! cover cache, dropped path expansion, and custom book-cover desktop shortcuts.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine as _};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

pub fn app_data_root(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

pub fn covers_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app_data_root(app)?.join("covers");
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

fn shortcuts_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app_data_root(app)?.join("shortcuts");
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

fn managed_books_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app_data_root(app)?.join("managed-books");
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    }
    Ok(dir)
}

fn cover_protocol_url(file_name: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://bookly-cover.localhost/app/{file_name}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("bookly-cover://app/{file_name}")
    }
}

fn validate_json_filename(name: &str) -> Result<String, String> {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("");
    let valid = base.ends_with(".json")
        && base.len() > 5
        && base
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-' || c == '.');
    if valid {
        Ok(base.to_string())
    } else {
        Err("Nome de arquivo inválido".to_string())
    }
}

fn is_valid_book_id(book_id: &str) -> bool {
    !book_id.is_empty()
        && book_id.len() <= 120
        && book_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// Builds a valid single-image Windows ICO container wrapping a 256x256 PNG payload.
fn build_png_ico(png_bytes: &[u8]) -> Vec<u8> {
    let mut ico = Vec::with_capacity(22 + png_bytes.len());
    ico.extend_from_slice(&0u16.to_le_bytes()); // reserved
    ico.extend_from_slice(&1u16.to_le_bytes()); // type = ICO
    ico.extend_from_slice(&1u16.to_le_bytes()); // image count = 1
    ico.push(0); // width 0 => 256px
    ico.push(0); // height 0 => 256px
    ico.push(0); // color palette
    ico.push(0); // reserved
    ico.extend_from_slice(&1u16.to_le_bytes()); // color planes
    ico.extend_from_slice(&32u16.to_le_bytes()); // bits per pixel
    ico.extend_from_slice(&(png_bytes.len() as u32).to_le_bytes());
    ico.extend_from_slice(&22u32.to_le_bytes()); // data offset
    ico.extend_from_slice(png_bytes);
    ico
}

fn create_book_shortcut_icons(
    app: &AppHandle,
    book_id: &str,
    png_data_url: &str,
) -> Option<(PathBuf, PathBuf)> {
    let b64 = png_data_url.strip_prefix("data:image/png;base64,")?;
    let png_bytes = BASE64.decode(b64.trim()).ok()?;
    if png_bytes.is_empty() {
        return None;
    }
    let dir = shortcuts_dir(app).ok()?;
    let png_path = dir.join(format!("{book_id}.png"));
    let ico_path = dir.join(format!("{book_id}.ico"));
    fs::write(&png_path, &png_bytes).ok()?;
    fs::write(&ico_path, build_png_ico(&png_bytes)).ok()?;
    Some((ico_path, png_path))
}

fn sanitize_shortcut_name(title: &str) -> String {
    let replaced: String = title
        .chars()
        .map(|c| match c {
            '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*' => ' ',
            _ if c.is_control() => ' ',
            _ => c,
        })
        .collect();
    let collapsed = replaced
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = collapsed.trim_end_matches(|c| c == '.' || c == ' ').trim();
    if trimmed.is_empty() {
        "Livro Boodfy".to_string()
    } else {
        trimmed.chars().take(80).collect()
    }
}

#[tauri::command]
pub fn dialog_open_files() -> Vec<String> {
    rfd::FileDialog::new()
        .add_filter("PDF", &["pdf"])
        .pick_files()
        .unwrap_or_default()
        .into_iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect()
}

#[tauri::command]
pub fn dialog_open_folder() -> Option<String> {
    rfd::FileDialog::new()
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
pub fn data_read(app: AppHandle, filename: String) -> serde_json::Value {
    let Ok(safe_name) = validate_json_filename(&filename) else {
        return serde_json::Value::Null;
    };
    let Ok(root) = app_data_root(&app) else {
        return serde_json::Value::Null;
    };
    let path = root.join(&safe_name);
    let backup = root.join(format!("{safe_name}.backup"));

    for candidate in [&path, &backup] {
        if let Ok(raw) = fs::read_to_string(candidate) {
            if let Ok(val) = serde_json::from_str(&raw) {
                return val;
            }
        }
    }
    serde_json::Value::Null
}

#[tauri::command]
pub fn data_write(
    app: AppHandle,
    filename: String,
    data: serde_json::Value,
) -> Result<bool, String> {
    let safe_name = validate_json_filename(&filename)?;
    let root = app_data_root(&app)?;
    let path = root.join(&safe_name);
    let tmp = root.join(format!("{safe_name}.tmp"));
    let backup = root.join(format!("{safe_name}.backup"));

    let serialized = serde_json::to_string_pretty(&data).map_err(|e| e.to_string())?;
    fs::write(&tmp, serialized).map_err(|e| e.to_string())?;
    if path.exists() {
        let _ = fs::copy(&path, &backup);
    }
    if let Err(err) = fs::rename(&tmp, &path) {
        let _ = fs::remove_file(&tmp);
        return Err(err.to_string());
    }
    Ok(true)
}

#[tauri::command]
pub fn file_exists(file_path: String) -> bool {
    let p = Path::new(&file_path);
    p.is_file() && fs::File::open(p).is_ok()
}

#[tauri::command]
pub fn file_read_pdf(file_path: String) -> Result<tauri::ipc::Response, String> {
    if !file_path.to_lowercase().ends_with(".pdf") {
        return Err("Não é um arquivo PDF".to_string());
    }
    let bytes = fs::read(&file_path).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn file_get_page_count(_file_path: String) -> u32 {
    0
}

fn walk_pdfs(dir: &Path, out: &mut Vec<String>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk_pdfs(&path, out);
        } else if path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("pdf"))
            .unwrap_or(false)
        {
            out.push(path.to_string_lossy().to_string());
        }
    }
}

#[tauri::command]
pub fn file_scan_folder(folder_path: String) -> Vec<String> {
    let mut out = Vec::new();
    walk_pdfs(Path::new(&folder_path), &mut out);
    out
}

/// Expands a list of drag-and-dropped paths (individual PDF files and/or folders) into PDF paths.
#[tauri::command]
pub fn file_expand_dropped_paths(paths: Vec<String>) -> Vec<String> {
    let mut out = Vec::new();
    for raw in paths {
        let p = Path::new(&raw);
        if p.is_dir() {
            walk_pdfs(p, &mut out);
        } else if p.is_file()
            && p.extension()
                .and_then(|e| e.to_str())
                .map(|e| e.eq_ignore_ascii_case("pdf"))
                .unwrap_or(false)
        {
            out.push(raw);
        }
    }
    out
}

/// Returns the filename WITHOUT the `.pdf` extension (matching Electron `path.basename(p, '.pdf')`).
#[tauri::command]
pub fn file_get_name(file_path: String) -> String {
    let path = Path::new(&file_path);
    let base = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(&file_path);
    if base.len() > 4 && base[base.len() - 4..].eq_ignore_ascii_case(".pdf") {
        base[..base.len() - 4].to_string()
    } else {
        base.to_string()
    }
}

#[tauri::command]
pub fn file_relocate() -> Option<String> {
    rfd::FileDialog::new()
        .add_filter("PDF", &["pdf"])
        .pick_file()
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
pub fn file_import_copy(app: AppHandle, source_path: String) -> Result<String, String> {
    let src = Path::new(&source_path);
    if !src.is_file() {
        return Err("Arquivo não encontrado".to_string());
    }
    let books_dir = managed_books_dir(&app)?;
    let file_name = src
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("book.pdf");
    let stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("book");
    let ext = src
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| format!(".{s}"))
        .unwrap_or_else(|| ".pdf".to_string());

    let mut dest = books_dir.join(file_name);
    let mut counter = 1u32;
    while dest.exists() {
        dest = books_dir.join(format!("{stem} ({counter}){ext}"));
        counter += 1;
    }
    fs::copy(src, &dest).map_err(|e| e.to_string())?;
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
pub fn file_delete_managed(app: AppHandle, file_path: String) -> bool {
    let target = Path::new(&file_path);
    if !target.exists() {
        return false;
    }
    // Check both current `managed-books` and legacy `books` folder inside app_data_root
    if let Ok(root) = app_data_root(&app) {
        let managed = root.join("managed-books");
        let legacy = root.join("books");
        if target.starts_with(&managed) || target.starts_with(&legacy) {
            return fs::remove_file(target).is_ok();
        }
    }
    false
}

#[tauri::command]
pub fn cover_save(app: AppHandle, book_id: String, base64_data: String) -> Option<String> {
    if !is_valid_book_id(&book_id) {
        return None;
    }
    let dir = covers_dir(&app).ok()?;
    let (ext, b64) = if let Some(rest) = base64_data.strip_prefix("data:image/") {
        let mut parts = rest.splitn(2, ";base64,");
        let raw_ext = parts.next().unwrap_or("webp").to_lowercase();
        let ext = match raw_ext.as_str() {
            "jpeg" | "jpg" => "jpg",
            "png" => "png",
            _ => "webp",
        };
        (ext, parts.next().unwrap_or(""))
    } else {
        ("png", base64_data.as_str())
    };
    let decoded = BASE64.decode(b64.trim()).ok()?;
    let file_name = format!("{book_id}.{ext}");
    let dest = dir.join(&file_name);
    fs::write(&dest, decoded).ok()?;
    Some(cover_protocol_url(&file_name))
}

#[tauri::command]
pub fn cover_get(app: AppHandle, book_id: String) -> Option<String> {
    if !is_valid_book_id(&book_id) {
        return None;
    }
    let dir = covers_dir(&app).ok()?;
    for ext in ["webp", "png", "jpg"] {
        let file_name = format!("{book_id}.{ext}");
        if dir.join(&file_name).exists() {
            return Some(cover_protocol_url(&file_name));
        }
    }
    None
}

#[tauri::command]
pub fn cover_delete(app: AppHandle, book_id: String) -> bool {
    if !is_valid_book_id(&book_id) {
        return false;
    }
    let mut deleted = false;
    if let Ok(dir) = covers_dir(&app) {
        for ext in ["webp", "png", "jpg"] {
            let path = dir.join(format!("{book_id}.{ext}"));
            if path.exists() && fs::remove_file(path).is_ok() {
                deleted = true;
            }
        }
    }
    if let Ok(sdir) = shortcuts_dir(&app) {
        for ext in ["ico", "png"] {
            let icon_file = sdir.join(format!("{book_id}.{ext}"));
            if icon_file.exists() {
                let _ = fs::remove_file(icon_file);
            }
        }
    }
    deleted
}

#[tauri::command]
pub fn cover_read_as_data_url(app: AppHandle, book_id: String) -> Option<String> {
    if !is_valid_book_id(&book_id) {
        return None;
    }
    let dir = covers_dir(&app).ok()?;
    for (ext, mime) in [
        ("webp", "image/webp"),
        ("png", "image/png"),
        ("jpg", "image/jpeg"),
    ] {
        let path = dir.join(format!("{book_id}.{ext}"));
        if path.exists() {
            if let Ok(bytes) = fs::read(&path) {
                return Some(format!("data:{mime};base64,{}", BASE64.encode(bytes)));
            }
        }
    }
    None
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutPayload {
    pub book_id: String,
    pub title: String,
    #[serde(default)]
    pub icon_data_url: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shortcut_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[tauri::command]
pub fn shortcut_create_desktop(app: AppHandle, payload: ShortcutPayload) -> ShortcutResult {
    let book_id = payload.book_id.trim();
    if !is_valid_book_id(book_id) {
        return ShortcutResult {
            ok: false,
            shortcut_path: None,
            error: Some("Identificador do livro inválido.".to_string()),
        };
    }

    let raw_title = if payload.title.trim().is_empty() {
        "Livro"
    } else {
        payload.title.trim()
    };
    let safe_name = sanitize_shortcut_name(raw_title);

    let custom_icons = payload
        .icon_data_url
        .as_deref()
        .and_then(|url| create_book_shortcut_icons(&app, book_id, url));

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;

        let Ok(exe) = std::env::current_exe() else {
            return ShortcutResult {
                ok: false,
                shortcut_path: None,
                error: Some("Executável não encontrado.".to_string()),
            };
        };
        let work_dir = exe
            .parent()
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_else(|| ".".to_string());

        let icon_path = custom_icons
            .as_ref()
            .filter(|(ico, _)| ico.is_file())
            .map(|(ico, _)| ico.to_string_lossy().to_string())
            .unwrap_or_else(|| exe.to_string_lossy().to_string());

        let esc = |s: &str| s.replace('\'', "''");
        let description = format!("Abrir \"{raw_title}\" no Boodfy na última página lida");
        let ps_script = format!(
            "$desktop = [Environment]::GetFolderPath('Desktop'); \
             $lnk = Join-Path $desktop '{}.lnk'; \
             $ws = New-Object -ComObject WScript.Shell; \
             $s = $ws.CreateShortcut($lnk); \
             $s.TargetPath = '{}'; \
             $s.Arguments = '--open-book={}'; \
             $s.WorkingDirectory = '{}'; \
             $s.Description = '{}'; \
             $s.IconLocation = '{},0'; \
             $s.Save(); \
             Write-Output $lnk",
            esc(&safe_name),
            esc(&exe.to_string_lossy()),
            esc(book_id),
            esc(&work_dir),
            esc(&description),
            esc(&icon_path),
        );

        match std::process::Command::new("powershell")
            .args(["-NoProfile", "-NonInteractive", "-Command", &ps_script])
            .creation_flags(CREATE_NO_WINDOW)
            .output()
        {
            Ok(out) if out.status.success() => {
                let created_path = String::from_utf8_lossy(&out.stdout).trim().to_string();
                ShortcutResult {
                    ok: true,
                    shortcut_path: if created_path.is_empty() {
                        None
                    } else {
                        Some(created_path)
                    },
                    error: None,
                }
            }
            Ok(out) => ShortcutResult {
                ok: false,
                shortcut_path: None,
                error: Some(String::from_utf8_lossy(&out.stderr).trim().to_string()),
            },
            Err(e) => ShortcutResult {
                ok: false,
                shortcut_path: None,
                error: Some(e.to_string()),
            },
        }
    }

    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::PermissionsExt;
        let Ok(exe) = std::env::current_exe() else {
            return ShortcutResult {
                ok: false,
                shortcut_path: None,
                error: Some("Executável não encontrado.".to_string()),
            };
        };
        let desktop = app
            .path()
            .desktop_dir()
            .unwrap_or_else(|_| PathBuf::from("."));
        let shortcut_path = desktop.join(format!("{safe_name}.desktop"));
        let icon_path = custom_icons
            .as_ref()
            .map(|(_, png)| png.to_string_lossy().to_string())
            .unwrap_or_default();
        let content = format!(
            "[Desktop Entry]\nVersion=1.0\nType=Application\nName={safe_name}\nComment=Abrir \"{raw_title}\" no Boodfy na última página lida\nExec=\"{}\" --open-book={book_id}\nIcon={icon_path}\nTerminal=false\nCategories=Education;Office;Viewer;\n",
            exe.display()
        );
        match fs::write(&shortcut_path, content) {
            Ok(()) => {
                let _ = fs::set_permissions(&shortcut_path, fs::Permissions::from_mode(0o755));
                ShortcutResult {
                    ok: true,
                    shortcut_path: Some(shortcut_path.to_string_lossy().to_string()),
                    error: None,
                }
            }
            Err(e) => ShortcutResult {
                ok: false,
                shortcut_path: None,
                error: Some(e.to_string()),
            },
        }
    }

    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = (&custom_icons, raw_title);
        let Ok(exe) = std::env::current_exe() else {
            return ShortcutResult {
                ok: false,
                shortcut_path: None,
                error: Some("Executável não encontrado.".to_string()),
            };
        };
        let desktop = app
            .path()
            .desktop_dir()
            .unwrap_or_else(|_| PathBuf::from("."));
        let shortcut_path = desktop.join(format!("{safe_name}.command"));
        let content = format!(
            "#!/bin/bash\n\"{}\" --open-book={book_id} &\n",
            exe.display()
        );
        match fs::write(&shortcut_path, content) {
            Ok(()) => {
                let _ = fs::set_permissions(&shortcut_path, fs::Permissions::from_mode(0o755));
                ShortcutResult {
                    ok: true,
                    shortcut_path: Some(shortcut_path.to_string_lossy().to_string()),
                    error: None,
                }
            }
            Err(e) => ShortcutResult {
                ok: false,
                shortcut_path: None,
                error: Some(e.to_string()),
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn file_get_name_strips_pdf_case_insensitively() {
        assert_eq!(file_get_name("C:\\Livros\\Dom Casmurro.pdf".into()), "Dom Casmurro");
        assert_eq!(file_get_name("/tmp/Apostila.PDF".into()), "Apostila");
        assert_eq!(file_get_name("SemExtensao".into()), "SemExtensao");
    }

    #[test]
    fn build_png_ico_writes_valid_header() {
        let fake_png = [1u8, 2, 3, 4, 5, 6, 7, 8];
        let ico = build_png_ico(&fake_png);
        assert_eq!(ico.len(), 22 + fake_png.len());
        assert_eq!(&ico[0..6], &[0, 0, 1, 0, 1, 0]);
        assert_eq!(&ico[22..], &fake_png);
    }

    #[test]
    fn sanitize_shortcut_name_removes_illegal_chars() {
        assert_eq!(sanitize_shortcut_name("Livro: Parte 1 / Final... "), "Livro Parte 1 Final");
        assert_eq!(sanitize_shortcut_name("   "), "Livro Boodfy");
    }
}

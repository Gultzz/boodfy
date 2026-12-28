//! Supertonic 3 Int8 Offline Audiobook manager in Rust:
//! - Direct 7-file resumable download (~138.6 MB) from Hugging Face with atomic `.part` writes
//! - Native in-process Sherpa-ONNX C-API FFI engine kept warm in memory across sentences
//! - Level 1 temporary WAV disk cache (`tts-cache/`) served over `boodfy-tts://`
//! - Cooperative `generation_id` cancellation + pure Rust `wav_dsp` post-processing

use crate::sherpa_ffi::{find_sherpa_c_api_library, SherpaOfflineTtsEngine};
use crate::storage::app_data_root;
use crate::wav_dsp::{encode_trimmed_pcm16_wav, WavDspOptions};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex as StdMutex};
use std::time::Instant;
use tauri::{AppHandle, Emitter, State};

const SUPERTONIC_REPO_ID: &str = "csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11";
const SUPERTONIC_BASE_URL: &str =
    "https://huggingface.co/csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11/resolve/main";
const SUPERTONIC_TOTAL_BYTES: u64 = 145_295_768;
const AUDIOBOOK_BASELINE_SPEED: f32 = 1.15;

const LEGACY_MODEL_FOLDERS: &[&str] = &[
    "supertonic-v2-int8",
    "supertonic-3",
    "qwen3-tts",
    "qwen3-tts-1.7b",
];

struct ModelFileSpec {
    name: &'static str,
    expected_bytes: u64,
}

const SUPERTONIC_FILES: &[ModelFileSpec] = &[
    ModelFileSpec { name: "tts.json", expected_bytes: 8_192 },
    ModelFileSpec { name: "unicode_indexer.bin", expected_bytes: 262_144 },
    ModelFileSpec { name: "voice.bin", expected_bytes: 517_120 },
    ModelFileSpec { name: "duration_predictor.int8.onnx", expected_bytes: 3_670_016 },
    ModelFileSpec { name: "vocoder.int8.onnx", expected_bytes: 26_004_685 },
    ModelFileSpec { name: "text_encoder.int8.onnx", expected_bytes: 36_385_587 },
    ModelFileSpec { name: "vector_estimator.int8.onnx", expected_bytes: 78_448_024 },
];

pub struct TtsState {
    downloading: AtomicBool,
    cancel_download: AtomicBool,
    cancelled_gen: Arc<AtomicU64>,
    engine: Arc<StdMutex<Option<SherpaOfflineTtsEngine>>>,
    last_error: Arc<StdMutex<Option<String>>>,
    synth_lock: tokio::sync::Mutex<()>,
}

impl Default for TtsState {
    fn default() -> Self {
        Self {
            downloading: AtomicBool::new(false),
            cancel_download: AtomicBool::new(false),
            cancelled_gen: Arc::new(AtomicU64::new(0)),
            engine: Arc::new(StdMutex::new(None)),
            last_error: Arc::new(StdMutex::new(None)),
            synth_lock: tokio::sync::Mutex::new(()),
        }
    }
}

impl TtsState {
    pub fn dispose(&self, app: &AppHandle) {
        self.cancel_download.store(true, Ordering::SeqCst);
        self.cancelled_gen.store(u64::MAX / 2, Ordering::SeqCst);
        if let Ok(mut guard) = self.engine.lock() {
            *guard = None;
        }
        clear_tts_cache_dir(app);
    }
}

pub fn tts_cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_root(app)?.join("tts-cache"))
}

pub fn clear_tts_cache_dir(app: &AppHandle) {
    if let Ok(dir) = tts_cache_dir(app) {
        if dir.exists() {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

fn tts_protocol_url(file_name: &str) -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://boodfy-tts.localhost/cache/{file_name}")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("boodfy-tts://cache/{file_name}")
    }
}

fn model_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_root(app)?.join("tts-models").join("supertonic-v3-int8"))
}

fn cleanup_legacy_models(app: &AppHandle) {
    let Ok(root) = app_data_root(app) else {
        return;
    };
    let models_root = root.join("tts-models");
    for folder in LEGACY_MODEL_FOLDERS {
        let legacy = models_root.join(folder);
        if legacy.exists() {
            let _ = fs::remove_dir_all(legacy);
        }
    }
}

fn resolve_safe_lang(raw: &str) -> &'static str {
    let normalized = raw.trim().to_lowercase().replace('_', "-");
    if normalized.starts_with("pt") {
        return "pt";
    }
    match normalized.split('-').next().unwrap_or("pt") {
        "en" => "en",
        "es" => "es",
        "fr" => "fr",
        "ko" => "ko",
        _ => "pt",
    }
}

fn default_threads() -> i32 {
    let cores = std::thread::available_parallelism()
        .map(|n| n.get())
        .unwrap_or(4);
    ((cores / 2).clamp(2, 4)) as i32
}

fn is_file_valid(path: &Path, expected_bytes: u64) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    if !meta.is_file() || meta.len() == 0 {
        return false;
    }
    let min_bytes = if expected_bytes <= 32_768 {
        64
    } else {
        (expected_bytes * 92) / 100
    };
    meta.len() >= min_bytes
}

fn inspect_model(dir: &Path) -> (bool, u64) {
    if !dir.exists() {
        return (false, 0);
    }
    let mut installed_bytes = 0u64;
    let mut all_valid = true;
    for spec in SUPERTONIC_FILES {
        let fp = dir.join(spec.name);
        if is_file_valid(&fp, spec.expected_bytes) {
            if let Ok(m) = fs::metadata(&fp) {
                installed_bytes += m.len();
            }
        } else {
            all_valid = false;
        }
    }
    (all_valid, installed_bytes)
}

fn sanitize_cache_name(raw_key: &str) -> String {
    let cleaned: String = raw_key
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(96)
        .collect();
    if cleaned.is_empty() {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        format!("chunk_{ts}.wav")
    } else {
        format!("{cleaned}.wav")
    }
}

fn ensure_engine_loaded_blocking(
    engine_slot: &Arc<StdMutex<Option<SherpaOfflineTtsEngine>>>,
    last_error_slot: &Arc<StdMutex<Option<String>>>,
    dll_path: &Path,
    dir: &Path,
) -> Result<(), String> {
    {
        let guard = engine_slot.lock().map_err(|e| e.to_string())?;
        if let Some(ref eng) = *guard {
            if eng.model_dir == dir {
                return Ok(());
            }
        }
    }

    let threads = default_threads();
    match SherpaOfflineTtsEngine::load(dll_path, dir, threads) {
        Ok(loaded) => {
            if let Ok(mut err) = last_error_slot.lock() {
                *err = None;
            }
            let mut guard = engine_slot.lock().map_err(|e| e.to_string())?;
            *guard = Some(loaded);
            Ok(())
        }
        Err(msg) => {
            if let Ok(mut err) = last_error_slot.lock() {
                *err = Some(msg.clone());
            }
            Err(msg)
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsModelStatus {
    pub installed: bool,
    pub downloading: bool,
    pub model_id: String,
    pub model_dir: String,
    pub total_bytes: u64,
    pub installed_bytes: u64,
    pub native_available: bool,
    pub engine_kind: String,
    pub engine_loaded: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub num_speakers: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub threads: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsDownloadProgress {
    pub current_file: String,
    pub file_index: usize,
    pub total_files: usize,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub percent: u32,
    pub status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct TtsSimpleResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsSynthesizePayload {
    pub text: String,
    pub sid: i32,
    pub speed: Option<f32>,
    pub num_steps: i32,
    pub silence_scale: Option<f32>,
    pub lang: String,
    pub generation_id: u64,
    pub cache_key: Option<String>,
    pub dsp: Option<WavDspOptions>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TtsSynthesizeResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cached: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub audio_url: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sample_rate: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_sec: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub elapsed_ms: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub engine: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[tauri::command]
pub fn tts_get_status(app: AppHandle, state: State<'_, TtsState>) -> TtsModelStatus {
    let dir = model_dir(&app).unwrap_or_else(|_| PathBuf::from("supertonic-v3-int8"));
    let (installed, installed_bytes) = inspect_model(&dir);
    let native_available = find_sherpa_c_api_library(&app).is_some();

    let (engine_loaded, sample_rate, num_speakers, threads) = state
        .engine
        .lock()
        .ok()
        .and_then(|g| {
            g.as_ref()
                .map(|e| (true, Some(e.sample_rate), Some(e.num_speakers), Some(e.threads)))
        })
        .unwrap_or((false, Some(44100), Some(10), Some(default_threads() as u32)));

    let last_error = state.last_error.lock().ok().and_then(|g| g.clone());
    let engine_kind = if installed && native_available {
        "supertonic-3"
    } else {
        "web-speech-fallback"
    };

    TtsModelStatus {
        installed,
        downloading: state.downloading.load(Ordering::SeqCst),
        model_id: SUPERTONIC_REPO_ID.to_string(),
        model_dir: dir.to_string_lossy().to_string(),
        total_bytes: SUPERTONIC_TOTAL_BYTES,
        installed_bytes,
        native_available,
        engine_kind: engine_kind.to_string(),
        engine_loaded,
        sample_rate,
        num_speakers,
        threads,
        last_error,
    }
}

#[tauri::command]
pub async fn tts_download(
    app: AppHandle,
    state: State<'_, TtsState>,
) -> Result<TtsSimpleResult, String> {
    if state.downloading.swap(true, Ordering::SeqCst) {
        return Ok(TtsSimpleResult {
            ok: false,
            cancelled: None,
            error: Some("Download do Supertonic 3 já está em andamento.".into()),
        });
    }
    state.cancel_download.store(false, Ordering::SeqCst);

    let dir = model_dir(&app)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    cleanup_legacy_models(&app);

    let client = reqwest::Client::new();
    let mut file_sizes: Vec<u64> = SUPERTONIC_FILES.iter().map(|f| f.expected_bytes).collect();
    let mut completed_bytes = 0u64;
    let mut last_pct = 0u32;

    let result: Result<(), (bool, String)> = async {
        for (idx, spec) in SUPERTONIC_FILES.iter().enumerate() {
            if state.cancel_download.load(Ordering::SeqCst) {
                return Err((true, "Download cancelado.".into()));
            }
            let dest = dir.join(spec.name);
            if is_file_valid(&dest, spec.expected_bytes) {
                let actual = fs::metadata(&dest).map(|m| m.len()).unwrap_or(spec.expected_bytes);
                file_sizes[idx] = actual;
                completed_bytes += actual;
                let total_bytes: u64 = file_sizes.iter().sum::<u64>().max(SUPERTONIC_TOTAL_BYTES);
                let safe_done = completed_bytes.min((total_bytes * 99) / 100);
                let pct = ((safe_done * 100) / total_bytes).clamp(1, 99) as u32;
                last_pct = last_pct.max(pct);
                let _ = app.emit(
                    "tts:download-progress",
                    TtsDownloadProgress {
                        current_file: spec.name.to_string(),
                        file_index: idx + 1,
                        total_files: SUPERTONIC_FILES.len(),
                        downloaded_bytes: safe_done,
                        total_bytes,
                        percent: last_pct,
                        status: "downloading".into(),
                        error: None,
                    },
                );
                continue;
            }

            let url = format!("{SUPERTONIC_BASE_URL}/{}", spec.name);
            let resp = client
                .get(&url)
                .send()
                .await
                .map_err(|e| (false, e.to_string()))?;
            let status = resp.status().as_u16();
            if status != 200 && status != 206 {
                return Err((false, format!("HTTP {status} ao baixar {}", spec.name)));
            }

            if let Some(len) = resp.content_length() {
                if len > 0 {
                    file_sizes[idx] = len;
                }
            }

            let part_path = dir.join(format!("{}.part", spec.name));
            let mut out = fs::File::create(&part_path).map_err(|e| (false, e.to_string()))?;
            let mut stream = resp.bytes_stream();
            let mut file_done = 0u64;
            let mut last_emit = Instant::now();

            while let Some(chunk_res) = stream.next().await {
                if state.cancel_download.load(Ordering::SeqCst) {
                    drop(out);
                    let _ = fs::remove_file(&part_path);
                    return Err((true, "Download cancelado.".into()));
                }
                let chunk = chunk_res.map_err(|e| (false, e.to_string()))?;
                out.write_all(&chunk).map_err(|e| (false, e.to_string()))?;
                file_done += chunk.len() as u64;

                if last_emit.elapsed().as_millis() >= 120 {
                    last_emit = Instant::now();
                    let total_bytes: u64 =
                        file_sizes.iter().sum::<u64>().max(SUPERTONIC_TOTAL_BYTES);
                    let safe_done = (completed_bytes + file_done).min((total_bytes * 99) / 100);
                    let pct = ((safe_done * 100) / total_bytes).clamp(1, 99) as u32;
                    last_pct = last_pct.max(pct);
                    let _ = app.emit(
                        "tts:download-progress",
                        TtsDownloadProgress {
                            current_file: spec.name.to_string(),
                            file_index: idx + 1,
                            total_files: SUPERTONIC_FILES.len(),
                            downloaded_bytes: safe_done,
                            total_bytes,
                            percent: last_pct,
                            status: "downloading".into(),
                            error: None,
                        },
                    );
                }
            }

            out.flush().map_err(|e| (false, e.to_string()))?;
            drop(out);

            let min_ok = if file_sizes[idx] <= 32_768 {
                64
            } else {
                (file_sizes[idx] * 95) / 100
            };
            if file_done < min_ok {
                let _ = fs::remove_file(&part_path);
                return Err((false, format!("Arquivo incompleto: {}", spec.name)));
            }
            fs::rename(&part_path, &dest).map_err(|e| (false, e.to_string()))?;
            file_sizes[idx] = file_done;
            completed_bytes += file_done;
        }
        Ok(())
    }
    .await;

    state.downloading.store(false, Ordering::SeqCst);

    match result {
        Ok(()) => {
            let total_bytes: u64 = file_sizes.iter().sum::<u64>().max(SUPERTONIC_TOTAL_BYTES);
            let _ = app.emit(
                "tts:download-progress",
                TtsDownloadProgress {
                    current_file: SUPERTONIC_FILES
                        .last()
                        .map(|f| f.name)
                        .unwrap_or("")
                        .to_string(),
                    file_index: SUPERTONIC_FILES.len(),
                    total_files: SUPERTONIC_FILES.len(),
                    downloaded_bytes: total_bytes,
                    total_bytes,
                    percent: 100,
                    status: "completed".into(),
                    error: None,
                },
            );

            // Warm up native Sherpa-ONNX Supertonic 3 engine in background so first Play is instant
            if let Some(dll_path) = find_sherpa_c_api_library(&app) {
                let engine_slot = state.engine.clone();
                let err_slot = state.last_error.clone();
                let dir_clone = dir.clone();
                tokio::task::spawn_blocking(move || {
                    let _ = ensure_engine_loaded_blocking(&engine_slot, &err_slot, &dll_path, &dir_clone);
                });
            }

            Ok(TtsSimpleResult {
                ok: true,
                cancelled: None,
                error: None,
            })
        }
        Err((cancelled, msg)) => {
            if !cancelled {
                if let Ok(mut err) = state.last_error.lock() {
                    *err = Some(msg.clone());
                }
            }
            let _ = app.emit(
                "tts:download-progress",
                TtsDownloadProgress {
                    current_file: String::new(),
                    file_index: 0,
                    total_files: SUPERTONIC_FILES.len(),
                    downloaded_bytes: completed_bytes,
                    total_bytes: SUPERTONIC_TOTAL_BYTES,
                    percent: 0,
                    status: if cancelled { "cancelled" } else { "error" }.into(),
                    error: if cancelled { None } else { Some(msg.clone()) },
                },
            );
            Ok(TtsSimpleResult {
                ok: false,
                cancelled: Some(cancelled),
                error: Some(msg),
            })
        }
    }
}

#[tauri::command]
pub fn tts_cancel_download(state: State<'_, TtsState>) -> bool {
    if state.downloading.load(Ordering::SeqCst) {
        state.cancel_download.store(true, Ordering::SeqCst);
        true
    } else {
        false
    }
}

#[tauri::command]
pub fn tts_cancel_up_to(state: State<'_, TtsState>, generation_id: u64) -> bool {
    state.cancelled_gen.fetch_max(generation_id, Ordering::SeqCst);
    true
}

#[tauri::command]
pub async fn tts_warm_engine(app: AppHandle, state: State<'_, TtsState>) -> Result<bool, String> {
    let dir = model_dir(&app)?;
    let (installed, _) = inspect_model(&dir);
    let Some(dll_path) = find_sherpa_c_api_library(&app) else {
        return Ok(false);
    };
    if !installed {
        return Ok(false);
    }

    let _guard = state.synth_lock.lock().await;
    let engine_slot = state.engine.clone();
    let err_slot = state.last_error.clone();
    let ok = tokio::task::spawn_blocking(move || {
        ensure_engine_loaded_blocking(&engine_slot, &err_slot, &dll_path, &dir).is_ok()
    })
    .await
    .unwrap_or(false);

    Ok(ok)
}

#[tauri::command]
pub fn tts_clear_cache(app: AppHandle) -> bool {
    clear_tts_cache_dir(&app);
    true
}

#[tauri::command]
pub fn tts_evict_page_cache(app: AppHandle, page: u32) -> bool {
    if page == 0 {
        return true;
    }
    let Ok(dir) = tts_cache_dir(&app) else {
        return true;
    };
    if !dir.exists() {
        return true;
    }
    let token = format!("_p{page}_c");
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            if entry.file_name().to_string_lossy().contains(&token) {
                let _ = fs::remove_file(entry.path());
            }
        }
    }
    true
}

#[tauri::command]
pub fn tts_delete_model(app: AppHandle, state: State<'_, TtsState>) -> TtsSimpleResult {
    state.cancel_download.store(true, Ordering::SeqCst);
    state.cancelled_gen.fetch_add(1000, Ordering::SeqCst);
    if let Ok(mut guard) = state.engine.lock() {
        *guard = None;
    }
    if let Ok(mut err) = state.last_error.lock() {
        *err = None;
    }
    clear_tts_cache_dir(&app);
    if let Ok(dir) = model_dir(&app) {
        if dir.exists() {
            let _ = fs::remove_dir_all(dir);
        }
    }
    cleanup_legacy_models(&app);
    TtsSimpleResult {
        ok: true,
        cancelled: None,
        error: None,
    }
}

#[tauri::command]
pub async fn tts_synthesize(
    app: AppHandle,
    state: State<'_, TtsState>,
    payload: TtsSynthesizePayload,
) -> Result<TtsSynthesizeResult, String> {
    let trimmed = payload.text.trim().to_string();
    if trimmed.is_empty() {
        return Ok(TtsSynthesizeResult {
            ok: false,
            cancelled: None,
            cached: None,
            audio_url: None,
            sample_rate: None,
            duration_sec: None,
            elapsed_ms: None,
            engine: None,
            error: Some("Texto vazio para síntese.".into()),
        });
    }

    if payload.generation_id > 0
        && state.cancelled_gen.load(Ordering::SeqCst) >= payload.generation_id
    {
        return Ok(TtsSynthesizeResult {
            ok: false,
            cancelled: Some(true),
            cached: None,
            audio_url: None,
            sample_rate: None,
            duration_sec: None,
            elapsed_ms: None,
            engine: None,
            error: None,
        });
    }

    let cache_dir = tts_cache_dir(&app)?;
    let has_cache_key = payload
        .cache_key
        .as_deref()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false);
    let file_name = sanitize_cache_name(payload.cache_key.as_deref().unwrap_or(""));
    let output_path = cache_dir.join(&file_name);
    let audio_url = tts_protocol_url(&file_name);

    // Level 1 temp disk cache hit (< 0.5 ms, skips ONNX queue completely)
    if has_cache_key && fs::metadata(&output_path).map(|m| m.len() > 44).unwrap_or(false) {
        let sr = state
            .engine
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|e| e.sample_rate))
            .unwrap_or(44100);
        return Ok(TtsSynthesizeResult {
            ok: true,
            cancelled: Some(false),
            cached: Some(true),
            audio_url: Some(audio_url),
            sample_rate: Some(sr),
            duration_sec: None,
            elapsed_ms: Some(0),
            engine: Some("supertonic-3".into()),
            error: None,
        });
    }

    let _guard = state.synth_lock.lock().await;
    if payload.generation_id > 0
        && state.cancelled_gen.load(Ordering::SeqCst) >= payload.generation_id
    {
        return Ok(TtsSynthesizeResult {
            ok: false,
            cancelled: Some(true),
            cached: None,
            audio_url: None,
            sample_rate: None,
            duration_sec: None,
            elapsed_ms: None,
            engine: None,
            error: None,
        });
    }

    // Re-check disk cache in case a background preload just finished writing this chunk
    if has_cache_key && fs::metadata(&output_path).map(|m| m.len() > 44).unwrap_or(false) {
        let sr = state
            .engine
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(|e| e.sample_rate))
            .unwrap_or(44100);
        return Ok(TtsSynthesizeResult {
            ok: true,
            cancelled: Some(false),
            cached: Some(true),
            audio_url: Some(audio_url),
            sample_rate: Some(sr),
            duration_sec: None,
            elapsed_ms: Some(0),
            engine: Some("supertonic-3".into()),
            error: None,
        });
    }

    let dir = model_dir(&app)?;
    let (installed, _) = inspect_model(&dir);
    let Some(dll_path) = find_sherpa_c_api_library(&app) else {
        return Ok(TtsSynthesizeResult {
            ok: false,
            cancelled: None,
            cached: None,
            audio_url: None,
            sample_rate: None,
            duration_sec: None,
            elapsed_ms: None,
            engine: Some("web-speech-fallback".into()),
            error: Some(
                "Biblioteca nativa Sherpa-ONNX (sherpa-onnx-c-api) não encontrada; usando voz do sistema.".into(),
            ),
        });
    };

    if !installed {
        return Ok(TtsSynthesizeResult {
            ok: false,
            cancelled: None,
            cached: None,
            audio_url: None,
            sample_rate: None,
            duration_sec: None,
            elapsed_ms: None,
            engine: Some("web-speech-fallback".into()),
            error: Some("Modelo Supertonic 3 ainda não baixado.".into()),
        });
    }

    let safe_speed = payload
        .speed
        .unwrap_or(AUDIOBOOK_BASELINE_SPEED)
        .clamp(0.6, 2.0);
    let safe_steps = payload.num_steps.clamp(4, 12);
    let safe_silence = payload.silence_scale.unwrap_or(0.12).clamp(0.08, 0.45);
    let safe_lang = resolve_safe_lang(&payload.lang);
    let safe_sid = payload.sid.clamp(0, 9);
    let gen_id = payload.generation_id;
    let dsp_opts = payload.dsp;

    let engine_slot = state.engine.clone();
    let err_slot = state.last_error.clone();
    let cancelled_gen = state.cancelled_gen.clone();
    let output_path_clone = output_path.clone();
    let cache_dir_clone = cache_dir.clone();

    let synth_result = tokio::task::spawn_blocking(move || -> Result<Option<(u32, f64, u64)>, String> {
        ensure_engine_loaded_blocking(&engine_slot, &err_slot, &dll_path, &dir)?;

        if gen_id > 0 && cancelled_gen.load(Ordering::SeqCst) >= gen_id {
            return Ok(None);
        }

        let start = Instant::now();
        let generated = {
            let guard = engine_slot.lock().map_err(|e| e.to_string())?;
            let Some(ref engine) = *guard else {
                return Err("Motor Supertonic 3 não inicializado.".into());
            };
            engine.generate(
                &trimmed,
                safe_sid,
                safe_speed,
                safe_steps,
                safe_silence,
                safe_lang,
                &cancelled_gen,
                gen_id,
            )?
        };

        let Some((samples, sample_rate)) = generated else {
            return Ok(None);
        };

        let elapsed_ms = start.elapsed().as_millis() as u64;
        if gen_id > 0 && cancelled_gen.load(Ordering::SeqCst) >= gen_id {
            return Ok(None);
        }

        let encoded = encode_trimmed_pcm16_wav(&samples, sample_rate, dsp_opts.as_ref())
            .ok_or_else(|| "Falha ao codificar WAV PCM16.".to_string())?;
        if encoded.wav_bytes.len() <= 44 {
            return Err("Supertonic 3 retornou WAV vazio.".into());
        }

        fs::create_dir_all(&cache_dir_clone).map_err(|e| e.to_string())?;
        let tmp_path = cache_dir_clone.join(format!("{}.tmp", file_name));
        fs::write(&tmp_path, &encoded.wav_bytes).map_err(|e| e.to_string())?;
        fs::rename(&tmp_path, &output_path_clone).map_err(|e| e.to_string())?;

        Ok(Some((sample_rate, encoded.duration_sec, elapsed_ms)))
    })
    .await
    .map_err(|e| e.to_string())?;

    match synth_result {
        Ok(Some((sr, duration_sec, elapsed_ms))) => Ok(TtsSynthesizeResult {
            ok: true,
            cancelled: Some(false),
            cached: Some(false),
            audio_url: Some(audio_url),
            sample_rate: Some(sr),
            duration_sec: Some(duration_sec),
            elapsed_ms: Some(elapsed_ms),
            engine: Some("supertonic-3".into()),
            error: None,
        }),
        Ok(None) => Ok(TtsSynthesizeResult {
            ok: false,
            cancelled: Some(true),
            cached: None,
            audio_url: None,
            sample_rate: None,
            duration_sec: None,
            elapsed_ms: None,
            engine: None,
            error: None,
        }),
        Err(msg) => Ok(TtsSynthesizeResult {
            ok: false,
            cancelled: None,
            cached: None,
            audio_url: None,
            sample_rate: None,
            duration_sec: None,
            elapsed_ms: None,
            engine: Some("web-speech-fallback".into()),
            error: Some(msg),
        }),
    }
}

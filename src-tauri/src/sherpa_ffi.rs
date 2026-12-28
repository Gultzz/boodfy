//! Native in-process FFI binding to `sherpa-onnx-c-api` (v2.0.4, commit 4d40f91e).
//!
//! Keeps Supertonic 3 Int8 warm in memory across audiobook sentences with zero
//! subprocess spawning, cooperative generation-ID cancellation, and direct f32
//! sample access for `wav_dsp`.

use std::ffi::{c_char, c_float, c_void, CString};
use std::path::{Path, PathBuf};
use std::ptr;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager};

// ============================================================================
// Exact #[repr(C)] ABI structs from sherpa-onnx/c-api/c-api.h (v2.0.4 / 4d40f91e)
// ============================================================================

#[repr(C)]
#[derive(Copy, Clone)]
struct SherpaOnnxOfflineTtsVitsModelConfig {
    model: *const c_char,
    lexicon: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    noise_scale: c_float,
    noise_scale_w: c_float,
    length_scale: c_float,
    dict_dir: *const c_char,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct SherpaOnnxOfflineTtsMatchaModelConfig {
    acoustic_model: *const c_char,
    vocoder: *const c_char,
    lexicon: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    noise_scale: c_float,
    length_scale: c_float,
    dict_dir: *const c_char,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct SherpaOnnxOfflineTtsKokoroModelConfig {
    model: *const c_char,
    voices: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    length_scale: c_float,
    dict_dir: *const c_char,
    lexicon: *const c_char,
    lang: *const c_char,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct SherpaOnnxOfflineTtsKittenModelConfig {
    model: *const c_char,
    voices: *const c_char,
    tokens: *const c_char,
    data_dir: *const c_char,
    length_scale: c_float,
    lexicon: *const c_char,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct SherpaOnnxOfflineTtsZipvoiceModelConfig {
    tokens: *const c_char,
    encoder: *const c_char,
    decoder: *const c_char,
    vocoder: *const c_char,
    data_dir: *const c_char,
    lexicon: *const c_char,
    feat_scale: c_float,
    t_shift: c_float,
    target_rms: c_float,
    guidance_scale: c_float,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct SherpaOnnxOfflineTtsPocketModelConfig {
    lm_flow: *const c_char,
    lm_main: *const c_char,
    encoder: *const c_char,
    decoder: *const c_char,
    text_conditioner: *const c_char,
    vocab_json: *const c_char,
    token_scores_json: *const c_char,
    voice_embedding_cache_capacity: i32,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct SherpaOnnxOfflineTtsSupertonicModelConfig {
    duration_predictor: *const c_char,
    text_encoder: *const c_char,
    vector_estimator: *const c_char,
    vocoder: *const c_char,
    tts_json: *const c_char,
    unicode_indexer: *const c_char,
    voice_style: *const c_char,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct SherpaOnnxOfflineTtsModelConfig {
    vits: SherpaOnnxOfflineTtsVitsModelConfig,
    num_threads: i32,
    debug: i32,
    provider: *const c_char,
    matcha: SherpaOnnxOfflineTtsMatchaModelConfig,
    kokoro: SherpaOnnxOfflineTtsKokoroModelConfig,
    kitten: SherpaOnnxOfflineTtsKittenModelConfig,
    zipvoice: SherpaOnnxOfflineTtsZipvoiceModelConfig,
    pocket: SherpaOnnxOfflineTtsPocketModelConfig,
    supertonic: SherpaOnnxOfflineTtsSupertonicModelConfig,
}

#[repr(C)]
#[derive(Copy, Clone)]
struct SherpaOnnxOfflineTtsConfig {
    model: SherpaOnnxOfflineTtsModelConfig,
    rule_fsts: *const c_char,
    max_num_sentences: i32,
    rule_fars: *const c_char,
    silence_scale: c_float,
}

#[repr(C)]
struct SherpaOnnxGeneratedAudio {
    samples: *const c_float,
    n: i32,
    sample_rate: i32,
}

#[repr(C)]
struct SherpaOnnxGenerationConfig {
    silence_scale: c_float,
    speed: c_float,
    sid: i32,
    reference_audio: *const c_float,
    reference_audio_len: i32,
    reference_sample_rate: i32,
    reference_text: *const c_char,
    num_steps: i32,
    extra: *const c_char,
    phoneme_codepoints: *const i32,
    phoneme_codepoints_lens: *const i32,
    phoneme_codepoints_num_sentences: i32,
    tokens: *const *const c_char,
    tokens_lens: *const i32,
    tokens_num_sentences: i32,
}

#[repr(C)]
struct SherpaOnnxOfflineTts {
    _private: [u8; 0],
}

type ProgressCallbackWithArg = unsafe extern "C" fn(
    samples: *const c_float,
    n: i32,
    progress: c_float,
    arg: *mut c_void,
) -> i32;

type FnCreateOfflineTts =
    unsafe extern "C" fn(config: *const SherpaOnnxOfflineTtsConfig) -> *const SherpaOnnxOfflineTts;
type FnDestroyOfflineTts = unsafe extern "C" fn(tts: *const SherpaOnnxOfflineTts);
type FnSampleRate = unsafe extern "C" fn(tts: *const SherpaOnnxOfflineTts) -> i32;
type FnNumSpeakers = unsafe extern "C" fn(tts: *const SherpaOnnxOfflineTts) -> i32;
type FnGenerateWithConfig = unsafe extern "C" fn(
    tts: *const SherpaOnnxOfflineTts,
    text: *const c_char,
    config: *const SherpaOnnxGenerationConfig,
    callback: Option<ProgressCallbackWithArg>,
    arg: *mut c_void,
) -> *const SherpaOnnxGeneratedAudio;
type FnDestroyAudio = unsafe extern "C" fn(audio: *const SherpaOnnxGeneratedAudio);

struct CancelContext {
    cancelled_gen: *const AtomicU64,
    gen_id: u64,
}

unsafe extern "C" fn progress_cancel_callback(
    _samples: *const c_float,
    _n: i32,
    _progress: c_float,
    arg: *mut c_void,
) -> i32 {
    if arg.is_null() {
        return 1;
    }
    let ctx = &*(arg as *const CancelContext);
    if ctx.gen_id > 0 && (*ctx.cancelled_gen).load(Ordering::SeqCst) >= ctx.gen_id {
        0
    } else {
        1
    }
}

pub fn sherpa_lib_filename() -> &'static str {
    if cfg!(target_os = "windows") {
        "sherpa-onnx-c-api.dll"
    } else if cfg!(target_os = "macos") {
        "libsherpa-onnx-c-api.dylib"
    } else {
        "libsherpa-onnx-c-api.so"
    }
}

pub fn find_sherpa_c_api_library(app: &AppHandle) -> Option<PathBuf> {
    let name = sherpa_lib_filename();
    let mut candidates: Vec<PathBuf> = Vec::new();

    if let Ok(res_dir) = app.path().resource_dir() {
        candidates.push(res_dir.join("resources").join("sherpa").join(name));
        candidates.push(res_dir.join("sherpa").join(name));
        candidates.push(res_dir.join(name));
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            candidates.push(exe_dir.join("resources").join("sherpa").join(name));
            candidates.push(exe_dir.join("sherpa").join(name));
            candidates.push(exe_dir.join(name));
        }
    }

    // Dev workspace path (`src-tauri/resources/sherpa`)
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    candidates.push(manifest_dir.join("resources").join("sherpa").join(name));

    if let Ok(data_dir) = app.path().app_data_dir() {
        candidates.push(data_dir.join("tts-models").join("bin").join(name));
    }

    candidates.into_iter().find(|p| p.is_file())
}

#[cfg(target_os = "windows")]
mod dynlib {
    use super::*;
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::{FreeLibrary, HMODULE};
    use windows_sys::Win32::System::LibraryLoader::{
        GetProcAddress, LoadLibraryExW, LOAD_WITH_ALTERED_SEARCH_PATH,
    };

    pub struct NativeLib {
        handle: HMODULE,
    }

    unsafe impl Send for NativeLib {}

    impl NativeLib {
        pub fn load(path: &Path) -> Result<Self, String> {
            let wide: Vec<u16> = path
                .as_os_str()
                .encode_wide()
                .chain(std::iter::once(0))
                .collect();
            let handle =
                unsafe { LoadLibraryExW(wide.as_ptr(), ptr::null_mut(), LOAD_WITH_ALTERED_SEARCH_PATH) };
            if handle.is_null() {
                return Err(format!(
                    "Falha ao carregar biblioteca nativa Sherpa-ONNX: {}",
                    path.display()
                ));
            }
            Ok(Self { handle })
        }

        pub unsafe fn symbol<T: Copy>(&self, name: &str) -> Result<T, String> {
            let cname = CString::new(name).map_err(|e| e.to_string())?;
            let proc = GetProcAddress(self.handle, cname.as_ptr() as *const u8);
            match proc {
                Some(f) => Ok(std::mem::transmute_copy(&f)),
                None => Err(format!("Símbolo C-API não encontrado: {name}")),
            }
        }
    }

    impl Drop for NativeLib {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    FreeLibrary(self.handle);
                }
            }
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod dynlib {
    use super::*;
    use std::ffi::c_int;

    const RTLD_NOW: c_int = 2;
    #[cfg(target_os = "macos")]
    const RTLD_GLOBAL: c_int = 8;
    #[cfg(not(target_os = "macos"))]
    const RTLD_GLOBAL: c_int = 0x100;

    extern "C" {
        fn dlopen(filename: *const c_char, flag: c_int) -> *mut c_void;
        fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
        fn dlclose(handle: *mut c_void) -> c_int;
    }

    pub struct NativeLib {
        handle: *mut c_void,
        deps: Vec<*mut c_void>,
    }

    unsafe impl Send for NativeLib {}

    impl NativeLib {
        pub fn load(path: &Path) -> Result<Self, String> {
            let mut deps = Vec::new();
            if let Some(parent) = path.parent() {
                if let Ok(entries) = std::fs::read_dir(parent) {
                    let mut dep_paths: Vec<PathBuf> = entries
                        .flatten()
                        .map(|e| e.path())
                        .filter(|p| {
                            p.is_file()
                                && p.file_name()
                                    .and_then(|n| n.to_str())
                                    .map(|n| n.starts_with("libonnxruntime"))
                                    .unwrap_or(false)
                        })
                        .collect();
                    dep_paths.sort();
                    for dep in dep_paths {
                        if let Ok(cdep) = CString::new(dep.to_string_lossy().as_ref()) {
                            let h = unsafe { dlopen(cdep.as_ptr(), RTLD_NOW | RTLD_GLOBAL) };
                            if !h.is_null() {
                                deps.push(h);
                            }
                        }
                    }
                }
            }

            let cpath = CString::new(path.to_string_lossy().as_ref())
                .map_err(|_| "Caminho da biblioteca Sherpa-ONNX inválido.".to_string())?;
            let handle = unsafe { dlopen(cpath.as_ptr(), RTLD_NOW) };
            if handle.is_null() {
                for dep in deps.into_iter().rev() {
                    unsafe {
                        dlclose(dep);
                    }
                }
                return Err(format!(
                    "Falha ao carregar biblioteca nativa Sherpa-ONNX: {}",
                    path.display()
                ));
            }
            Ok(Self { handle, deps })
        }

        pub unsafe fn symbol<T: Copy>(&self, name: &str) -> Result<T, String> {
            let cname = CString::new(name).map_err(|e| e.to_string())?;
            let sym = dlsym(self.handle, cname.as_ptr());
            if sym.is_null() {
                Err(format!("Símbolo C-API não encontrado: {name}"))
            } else {
                Ok(std::mem::transmute_copy(&sym))
            }
        }
    }

    impl Drop for NativeLib {
        fn drop(&mut self) {
            if !self.handle.is_null() {
                unsafe {
                    dlclose(self.handle);
                }
            }
            for dep in self.deps.drain(..).rev() {
                if !dep.is_null() {
                    unsafe {
                        dlclose(dep);
                    }
                }
            }
        }
    }
}

pub struct SherpaOfflineTtsEngine {
    _lib: dynlib::NativeLib,
    tts: *const SherpaOnnxOfflineTts,
    fn_destroy: FnDestroyOfflineTts,
    fn_generate_with_config: FnGenerateWithConfig,
    fn_destroy_audio: FnDestroyAudio,
    pub sample_rate: u32,
    pub num_speakers: u32,
    pub threads: u32,
    pub model_dir: PathBuf,
}

unsafe impl Send for SherpaOfflineTtsEngine {}

fn to_cstring(s: &str) -> Result<CString, String> {
    CString::new(s).map_err(|_| "String contém byte nulo inválido para C-API".to_string())
}

fn path_to_cstring(p: &Path) -> Result<CString, String> {
    to_cstring(&p.to_string_lossy())
}

impl SherpaOfflineTtsEngine {
    pub fn load(dll_path: &Path, model_dir: &Path, num_threads: i32) -> Result<Self, String> {
        let lib = dynlib::NativeLib::load(dll_path)?;

        let (
            fn_create,
            fn_destroy,
            fn_sample_rate,
            fn_num_speakers,
            fn_generate_with_config,
            fn_destroy_audio,
        ) = unsafe {
            (
                lib.symbol::<FnCreateOfflineTts>("SherpaOnnxCreateOfflineTts")?,
                lib.symbol::<FnDestroyOfflineTts>("SherpaOnnxDestroyOfflineTts")?,
                lib.symbol::<FnSampleRate>("SherpaOnnxOfflineTtsSampleRate")?,
                lib.symbol::<FnNumSpeakers>("SherpaOnnxOfflineTtsNumSpeakers")?,
                lib.symbol::<FnGenerateWithConfig>("SherpaOnnxOfflineTtsGenerateWithConfig")?,
                lib.symbol::<FnDestroyAudio>("SherpaOnnxDestroyOfflineTtsGeneratedAudio")?,
            )
        };

        let c_duration = path_to_cstring(&model_dir.join("duration_predictor.int8.onnx"))?;
        let c_text_enc = path_to_cstring(&model_dir.join("text_encoder.int8.onnx"))?;
        let c_vec_est = path_to_cstring(&model_dir.join("vector_estimator.int8.onnx"))?;
        let c_vocoder = path_to_cstring(&model_dir.join("vocoder.int8.onnx"))?;
        let c_tts_json = path_to_cstring(&model_dir.join("tts.json"))?;
        let c_unicode = path_to_cstring(&model_dir.join("unicode_indexer.bin"))?;
        let c_voice = path_to_cstring(&model_dir.join("voice.bin"))?;
        let c_provider = to_cstring("cpu")?;
        let c_empty = to_cstring("")?;

        let mut cfg: SherpaOnnxOfflineTtsConfig = unsafe { std::mem::zeroed() };
        cfg.model.supertonic = SherpaOnnxOfflineTtsSupertonicModelConfig {
            duration_predictor: c_duration.as_ptr(),
            text_encoder: c_text_enc.as_ptr(),
            vector_estimator: c_vec_est.as_ptr(),
            vocoder: c_vocoder.as_ptr(),
            tts_json: c_tts_json.as_ptr(),
            unicode_indexer: c_unicode.as_ptr(),
            voice_style: c_voice.as_ptr(),
        };
        cfg.model.num_threads = num_threads;
        cfg.model.debug = 0;
        cfg.model.provider = c_provider.as_ptr();
        cfg.rule_fsts = c_empty.as_ptr();
        cfg.max_num_sentences = 1;
        cfg.rule_fars = c_empty.as_ptr();
        cfg.silence_scale = 0.12;

        let tts = unsafe { fn_create(&cfg) };
        if tts.is_null() {
            return Err("Falha ao inicializar Sherpa-ONNX Supertonic 3.".to_string());
        }

        let sample_rate = unsafe { fn_sample_rate(tts) }.max(8000) as u32;
        let num_speakers = unsafe { fn_num_speakers(tts) }.max(1) as u32;

        Ok(Self {
            _lib: lib,
            tts,
            fn_destroy,
            fn_generate_with_config,
            fn_destroy_audio,
            sample_rate,
            num_speakers,
            threads: num_threads.max(1) as u32,
            model_dir: model_dir.to_path_buf(),
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn generate(
        &self,
        text: &str,
        sid: i32,
        speed: f32,
        num_steps: i32,
        silence_scale: f32,
        lang: &str,
        cancelled_gen: &AtomicU64,
        gen_id: u64,
    ) -> Result<Option<(Vec<f32>, u32)>, String> {
        let safe_sid = sid.clamp(0, (self.num_speakers as i32).saturating_sub(1));
        let c_text = to_cstring(text)?;
        let extra_json = serde_json::json!({
            "lang": lang,
            "num_steps": num_steps.to_string(),
            "speed": format!("{speed:.2}"),
            "silence_duration": format!("{silence_scale:.2}"),
        })
        .to_string();
        let c_extra = to_cstring(&extra_json)?;

        let mut gen_cfg: SherpaOnnxGenerationConfig = unsafe { std::mem::zeroed() };
        gen_cfg.silence_scale = silence_scale;
        gen_cfg.speed = speed;
        gen_cfg.sid = safe_sid;
        gen_cfg.num_steps = num_steps;
        gen_cfg.extra = c_extra.as_ptr();

        let mut cancel_ctx = CancelContext {
            cancelled_gen: cancelled_gen as *const AtomicU64,
            gen_id,
        };

        let audio_ptr = unsafe {
            (self.fn_generate_with_config)(
                self.tts,
                c_text.as_ptr(),
                &gen_cfg,
                Some(progress_cancel_callback),
                (&mut cancel_ctx as *mut CancelContext) as *mut c_void,
            )
        };

        if gen_id > 0 && cancelled_gen.load(Ordering::SeqCst) >= gen_id {
            if !audio_ptr.is_null() {
                unsafe { (self.fn_destroy_audio)(audio_ptr) };
            }
            return Ok(None);
        }

        if audio_ptr.is_null() {
            return Err("Supertonic 3 não retornou áudio.".to_string());
        }

        let result = unsafe {
            let audio = &*audio_ptr;
            if audio.samples.is_null() || audio.n <= 0 || audio.sample_rate <= 0 {
                Err("Supertonic 3 retornou amostras vazias.".to_string())
            } else {
                let slice = std::slice::from_raw_parts(audio.samples, audio.n as usize);
                Ok((slice.to_vec(), audio.sample_rate as u32))
            }
        };

        unsafe { (self.fn_destroy_audio)(audio_ptr) };
        result.map(Some)
    }
}

impl Drop for SherpaOfflineTtsEngine {
    fn drop(&mut self) {
        if !self.tts.is_null() {
            unsafe {
                (self.fn_destroy)(self.tts);
            }
            self.tts = ptr::null();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn supertonic_ffi_synthesizes_when_model_present() {
        let dll = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("sherpa")
            .join(sherpa_lib_filename());
        if !dll.is_file() {
            return;
        }
        let Some(appdata) = std::env::var_os("APPDATA") else {
            return;
        };
        let model_dir = PathBuf::from(appdata)
            .join("boodfy")
            .join("tts-models")
            .join("supertonic-v3-int8");
        if !model_dir.join("vocoder.int8.onnx").is_file() {
            return;
        }

        let engine = SherpaOfflineTtsEngine::load(&dll, &model_dir, 2)
            .expect("Sherpa-ONNX Supertonic 3 FFI load should succeed");
        assert!(engine.sample_rate >= 16_000);
        assert!(engine.num_speakers >= 1);

        let cancel = AtomicU64::new(0);
        let generated = engine
            .generate("Olá, bem-vindo ao Boodfy em Rust!", 4, 1.15, 5, 0.12, "pt", &cancel, 1)
            .expect("Supertonic 3 synthesis should succeed")
            .expect("Synthesis should not be cancelled");
        assert!(generated.0.len() > 4_000, "Expected non-trivial audio samples");
        assert_eq!(generated.1, engine.sample_rate);
    }
}

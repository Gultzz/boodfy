//! Optional AI provider client (Gemini, OpenAI, Groq, OpenRouter, Ollama, Custom):
//! - Windows DPAPI encrypted local API key storage (with plaintext legacy fallback)
//! - Native Google Gemini fast path (`thinkingBudget: 0` + `responseMimeType: application/json`)
//! - Live model listing & curated prioritization for all 5 providers
//! - Automatic 503/429 fallback/retry and friendly PT-BR HTTP error messages

use crate::storage::app_data_root;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use std::time::Duration;
use tauri::AppHandle;

#[cfg(target_os = "windows")]
const DPAPI_MAGIC: &[u8] = b"BFDP1:";

fn ai_key_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app_data_root(app)?.join(".ai_key.bin"))
}

#[cfg(target_os = "windows")]
fn encrypt_key_bytes(plain: &[u8]) -> Vec<u8> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    let mut input = CRYPT_INTEGER_BLOB {
        cbData: plain.len() as u32,
        pbData: plain.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };
    let ok = unsafe {
        CryptProtectData(
            &mut input,
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok != 0 && !output.pbData.is_null() && output.cbData > 0 {
        let encrypted = unsafe {
            std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
        };
        unsafe {
            LocalFree(output.pbData as _);
        }
        let mut framed = Vec::with_capacity(DPAPI_MAGIC.len() + encrypted.len());
        framed.extend_from_slice(DPAPI_MAGIC);
        framed.extend_from_slice(&encrypted);
        return framed;
    }
    plain.to_vec()
}

#[cfg(target_os = "windows")]
fn decrypt_key_bytes(raw: &[u8]) -> Option<String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::LocalFree;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    if let Some(cipher) = raw.strip_prefix(DPAPI_MAGIC) {
        let mut input = CRYPT_INTEGER_BLOB {
            cbData: cipher.len() as u32,
            pbData: cipher.as_ptr() as *mut u8,
        };
        let mut output = CRYPT_INTEGER_BLOB {
            cbData: 0,
            pbData: ptr::null_mut(),
        };
        let ok = unsafe {
            CryptUnprotectData(
                &mut input,
                ptr::null_mut(),
                ptr::null(),
                ptr::null_mut(),
                ptr::null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut output,
            )
        };
        if ok != 0 && !output.pbData.is_null() && output.cbData > 0 {
            let plain = unsafe {
                std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec()
            };
            unsafe {
                LocalFree(output.pbData as _);
            }
            return String::from_utf8(plain).ok();
        }
        return None;
    }

    String::from_utf8(raw.to_vec()).ok()
}

#[cfg(not(target_os = "windows"))]
fn encrypt_key_bytes(plain: &[u8]) -> Vec<u8> {
    plain.to_vec()
}

#[cfg(not(target_os = "windows"))]
fn decrypt_key_bytes(raw: &[u8]) -> Option<String> {
    String::from_utf8(raw.to_vec()).ok()
}

fn write_stored_key(app: &AppHandle, key: &str) -> Result<(), String> {
    let path = ai_key_path(app)?;
    let trimmed = key.trim();
    if trimmed.is_empty() {
        let _ = fs::remove_file(path);
        return Ok(());
    }
    let payload = encrypt_key_bytes(trimmed.as_bytes());
    fs::write(path, payload).map_err(|e| e.to_string())
}

fn read_stored_key(app: &AppHandle) -> Option<String> {
    let path = ai_key_path(app).ok()?;
    let raw = fs::read(path).ok()?;
    if raw.is_empty() {
        return None;
    }
    let decoded = decrypt_key_bytes(&raw)?;
    let trimmed = decoded.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

#[tauri::command]
pub fn ai_set_key(app: AppHandle, key: String) -> Result<bool, String> {
    write_stored_key(&app, &key)?;
    Ok(true)
}

#[tauri::command]
pub fn ai_has_key(app: AppHandle) -> bool {
    read_stored_key(&app).is_some()
}

#[tauri::command]
pub fn ai_clear_key(app: AppHandle) -> bool {
    if let Ok(path) = ai_key_path(&app) {
        let _ = fs::remove_file(path);
    }
    true
}

#[derive(Clone, Serialize)]
pub struct AiModelOption {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub badge: Option<String>,
}

#[derive(Serialize)]
pub struct AiListModelsResult {
    pub ok: bool,
    pub models: Vec<AiModelOption>,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiListModelsPayload {
    pub provider: String,
    pub base_url: String,
    pub api_key: Option<String>,
}

fn normalize_base_url(raw_url: &str) -> String {
    let mut base = raw_url.trim().trim_end_matches('/').to_string();
    if let Some(stripped) = base.strip_suffix("/chat/completions") {
        base = stripped.to_string();
    }
    if base.contains("generativelanguage.googleapis.com") && !base.contains("/openai") {
        base.push_str("/openai");
    }
    if base.contains("api.groq.com") && !base.contains("/openai/v1") {
        base.push_str("/openai/v1");
    }
    base
}

fn normalize_model_name(raw_model: &str) -> String {
    let trimmed = raw_model.trim().trim_start_matches("models/");
    if matches!(
        trimmed,
        "gemini-3.8-flash" | "gemini-3.6-flash" | "gemini-3.5-flash-lite"
    ) {
        "gemini-2.5-flash".to_string()
    } else {
        trimmed.to_string()
    }
}

fn is_local_url(url: &str) -> bool {
    let lower = url.to_lowercase();
    lower.contains("localhost") || lower.contains("127.0.0.1")
}

fn format_http_error(status: u16, raw_detail: Option<&str>) -> String {
    let base = match status {
        400 => "O provedor recusou o pedido (verifique o modelo selecionado).",
        401 => "Chave de API inválida ou sem permissão.",
        403 => "A chave de API não tem permissão para acessar este modelo.",
        404 => "Modelo não encontrado na plataforma. Escolha outro modelo na lista.",
        429 => "Limite gratuito de requisições/tokens por minuto atingido. Aguarde alguns segundos ou troque o modelo.",
        503 => "O modelo escolhido está com alta demanda no momento (503). Tente outro modelo da lista (ex: Flash-Lite ou 2.0 Flash).",
        _ => "",
    };
    let msg = if base.is_empty() {
        format!("O provedor respondeu com código {status}.")
    } else {
        base.to_string()
    };
    match raw_detail.map(str::trim).filter(|s| !s.is_empty()) {
        Some(detail) => format!("{msg} ({detail})"),
        None => msg,
    }
}

fn curated_models_for(provider: &str) -> Vec<AiModelOption> {
    match provider {
        "gemini" => vec![
            AiModelOption {
                id: "gemini-2.5-flash".into(),
                name: "Gemini 2.5 Flash".into(),
                badge: Some("Recomendado · Rápido".into()),
            },
            AiModelOption {
                id: "gemini-2.5-flash-lite".into(),
                name: "Gemini 2.5 Flash-Lite".into(),
                badge: Some("Ultrarrápido".into()),
            },
            AiModelOption {
                id: "gemini-2.0-flash".into(),
                name: "Gemini 2.0 Flash".into(),
                badge: Some("Estável e Veloz".into()),
            },
            AiModelOption {
                id: "gemini-2.0-flash-lite".into(),
                name: "Gemini 2.0 Flash-Lite".into(),
                badge: Some("Leve".into()),
            },
            AiModelOption {
                id: "gemini-2.5-pro".into(),
                name: "Gemini 2.5 Pro".into(),
                badge: Some("Raciocínio Avançado".into()),
            },
        ],
        "groq" => vec![
            AiModelOption {
                id: "llama-3.3-70b-versatile".into(),
                name: "Llama 3.3 70B Versatile".into(),
                badge: Some("Recomendado · Rápido".into()),
            },
            AiModelOption {
                id: "llama-3.1-8b-instant".into(),
                name: "Llama 3.1 8B Instant".into(),
                badge: Some("Instantâneo".into()),
            },
            AiModelOption {
                id: "meta-llama/llama-4-scout-17b-16e-instruct".into(),
                name: "Llama 4 Scout 17B".into(),
                badge: Some("Novo".into()),
            },
            AiModelOption {
                id: "meta-llama/llama-4-maverick-17b-128e-instruct".into(),
                name: "Llama 4 Maverick 17B".into(),
                badge: None,
            },
            AiModelOption {
                id: "qwen-qwq-32b".into(),
                name: "Qwen QwQ 32B".into(),
                badge: None,
            },
            AiModelOption {
                id: "gemma2-9b-it".into(),
                name: "Gemma 2 9B".into(),
                badge: None,
            },
        ],
        "openai" => vec![
            AiModelOption {
                id: "gpt-4o-mini".into(),
                name: "GPT-4o Mini".into(),
                badge: Some("Recomendado · Rápido".into()),
            },
            AiModelOption {
                id: "gpt-4.1-mini".into(),
                name: "GPT-4.1 Mini".into(),
                badge: Some("Novo · Veloz".into()),
            },
            AiModelOption {
                id: "gpt-4.1-nano".into(),
                name: "GPT-4.1 Nano".into(),
                badge: Some("Ultrarrápido".into()),
            },
            AiModelOption {
                id: "gpt-4o".into(),
                name: "GPT-4o".into(),
                badge: Some("Completo".into()),
            },
            AiModelOption {
                id: "gpt-4.1".into(),
                name: "GPT-4.1".into(),
                badge: Some("Avançado".into()),
            },
            AiModelOption {
                id: "o4-mini".into(),
                name: "o4-mini".into(),
                badge: Some("Raciocínio".into()),
            },
        ],
        "openrouter" => vec![
            AiModelOption {
                id: "meta-llama/llama-3.3-70b-instruct:free".into(),
                name: "Llama 3.3 70B Instruct".into(),
                badge: Some("Grátis".into()),
            },
            AiModelOption {
                id: "google/gemini-2.0-flash-exp:free".into(),
                name: "Gemini 2.0 Flash".into(),
                badge: Some("Grátis".into()),
            },
            AiModelOption {
                id: "deepseek/deepseek-chat-v3-0324:free".into(),
                name: "DeepSeek V3".into(),
                badge: Some("Grátis".into()),
            },
            AiModelOption {
                id: "qwen/qwen-2.5-72b-instruct:free".into(),
                name: "Qwen 2.5 72B Instruct".into(),
                badge: Some("Grátis".into()),
            },
            AiModelOption {
                id: "openai/gpt-4o-mini".into(),
                name: "OpenAI GPT-4o Mini".into(),
                badge: None,
            },
        ],
        "ollama" => vec![
            AiModelOption {
                id: "llama3.2".into(),
                name: "Llama 3.2 (3B)".into(),
                badge: Some("Recomendado · Local".into()),
            },
            AiModelOption {
                id: "llama3.1".into(),
                name: "Llama 3.1 (8B)".into(),
                badge: None,
            },
            AiModelOption {
                id: "qwen2.5".into(),
                name: "Qwen 2.5".into(),
                badge: None,
            },
            AiModelOption {
                id: "mistral".into(),
                name: "Mistral 7B".into(),
                badge: None,
            },
            AiModelOption {
                id: "gemma2".into(),
                name: "Gemma 2".into(),
                badge: None,
            },
            AiModelOption {
                id: "deepseek-r1".into(),
                name: "DeepSeek R1".into(),
                badge: None,
            },
        ],
        _ => Vec::new(),
    }
}

fn prioritize_models(
    live: Vec<AiModelOption>,
    curated: &[AiModelOption],
) -> Vec<AiModelOption> {
    let curated_map: HashMap<&str, (usize, &AiModelOption)> = curated
        .iter()
        .enumerate()
        .map(|(idx, c)| (c.id.as_str(), (idx, c)))
        .collect();

    let mut seen = HashSet::new();
    let mut ranked: Vec<(usize, AiModelOption)> = Vec::new();

    for item in live {
        if item.id.is_empty() || !seen.insert(item.id.clone()) {
            continue;
        }
        if let Some((rank, c)) = curated_map.get(item.id.as_str()) {
            ranked.push((
                *rank,
                AiModelOption {
                    id: item.id,
                    name: c.name.clone(),
                    badge: c.badge.clone().or(item.badge),
                },
            ));
        } else {
            ranked.push((100, item));
        }
    }

    ranked.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.id.cmp(&b.1.id)));
    ranked.into_iter().map(|(_, m)| m).collect()
}

fn contains_any(haystack_lower: &str, needles: &[&str]) -> bool {
    needles.iter().any(|n| haystack_lower.contains(n))
}

async fn fetch_gemini_live_models(
    client: &reqwest::Client,
    api_key: &str,
) -> Option<Vec<AiModelOption>> {
    let url = format!(
        "https://generativelanguage.googleapis.com/v1beta/models?key={api_key}&pageSize=100"
    );
    let resp = client.get(&url).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let data: serde_json::Value = resp.json().await.ok()?;
    let arr = data.get("models")?.as_array()?;
    let mut filtered = Vec::new();
    for m in arr {
        let Some(name) = m.get("name").and_then(|v| v.as_str()) else {
            continue;
        };
        let supports_gen = m
            .get("supportedGenerationMethods")
            .and_then(|v| v.as_array())
            .map(|methods| methods.iter().any(|x| x.as_str() == Some("generateContent")))
            .unwrap_or(false);
        if !supports_gen {
            continue;
        }
        let id = name.trim_start_matches("models/");
        let lower = id.to_lowercase();
        if !lower.starts_with("gemini-") {
            continue;
        }
        if contains_any(
            &lower,
            &[
                "embedding",
                "imagen",
                "veo",
                "aqa",
                "tts",
                "audio",
                "robotics",
                "computer-use",
                "learnlm",
                "vision",
                "thinking-exp",
            ],
        ) {
            continue;
        }
        let display_name = m
            .get("displayName")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
            .unwrap_or(id);
        filtered.push(AiModelOption {
            id: id.to_string(),
            name: display_name.to_string(),
            badge: None,
        });
    }
    if filtered.is_empty() {
        None
    } else {
        Some(prioritize_models(filtered, &curated_models_for("gemini")))
    }
}

async fn fetch_openai_compat_models(
    client: &reqwest::Client,
    provider: &str,
    base_url: &str,
    api_key: Option<&str>,
) -> Option<Vec<AiModelOption>> {
    let lower_url = base_url.to_lowercase();

    // Native Ollama `/api/tags`
    if provider == "ollama" || lower_url.contains("11434") {
        let origin = base_url
            .trim_end_matches('/')
            .trim_end_matches("/v1")
            .trim_end_matches("/V1");
        if let Ok(resp) = client.get(format!("{origin}/api/tags")).send().await {
            if resp.status().is_success() {
                if let Ok(json) = resp.json::<serde_json::Value>().await {
                    if let Some(arr) = json.get("models").and_then(|v| v.as_array()) {
                        let models: Vec<AiModelOption> = arr
                            .iter()
                            .filter_map(|m| m.get("name").and_then(|n| n.as_str()))
                            .filter(|n| !n.is_empty())
                            .map(|n| AiModelOption {
                                id: n.to_string(),
                                name: n.to_string(),
                                badge: Some("Instalado no PC".into()),
                            })
                            .collect();
                        if !models.is_empty() {
                            return Some(models);
                        }
                    }
                }
            }
        }
    }

    let mut req = client
        .get(format!("{}/models", base_url.trim_end_matches('/')))
        .header("Accept", "application/json");
    if let Some(key) = api_key {
        req = req.bearer_auth(key);
    }
    let resp = req.send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let json: serde_json::Value = resp.json().await.ok()?;
    let arr = json.get("data")?.as_array()?;
    if arr.is_empty() {
        return None;
    }

    if provider == "openai" || lower_url.contains("api.openai.com") {
        let chat_only: Vec<AiModelOption> = arr
            .iter()
            .filter_map(|item| item.get("id").and_then(|v| v.as_str()))
            .filter(|id| {
                let l = id.to_lowercase();
                let is_chat = l.starts_with("gpt-4")
                    || l.starts_with("gpt-5")
                    || l.starts_with("o1")
                    || l.starts_with("o3")
                    || l.starts_with("o4")
                    || l.starts_with("gpt-3.5-turbo");
                let excluded = contains_any(
                    &l,
                    &[
                        "realtime",
                        "audio",
                        "tts",
                        "whisper",
                        "transcribe",
                        "search",
                        "dall-e",
                        "embedding",
                        "moderation",
                        "instruct",
                        "vision",
                    ],
                );
                is_chat && !excluded
            })
            .map(|id| AiModelOption {
                id: id.to_string(),
                name: id.to_string(),
                badge: None,
            })
            .collect();
        return if chat_only.is_empty() {
            None
        } else {
            Some(prioritize_models(chat_only, &curated_models_for("openai")))
        };
    }

    if provider == "groq" || lower_url.contains("api.groq.com") {
        let chat_only: Vec<AiModelOption> = arr
            .iter()
            .filter_map(|item| item.get("id").and_then(|v| v.as_str()))
            .filter(|id| {
                !contains_any(
                    &id.to_lowercase(),
                    &["whisper", "guard", "tts", "playai", "orpheus", "allam"],
                )
            })
            .map(|id| AiModelOption {
                id: id.to_string(),
                name: id.to_string(),
                badge: None,
            })
            .collect();
        return if chat_only.is_empty() {
            None
        } else {
            Some(prioritize_models(chat_only, &curated_models_for("groq")))
        };
    }

    if provider == "openrouter" || lower_url.contains("openrouter.ai") {
        let mut free_models = Vec::new();
        let mut paid_models = Vec::new();
        for item in arr {
            let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            let lower = id.to_lowercase();
            if contains_any(&lower, &["guard", "moderation", "embed", "whisper", "tts", "auto"]) {
                continue;
            }
            let is_free = id.ends_with(":free")
                || (item.pointer("/pricing/prompt").and_then(|v| v.as_str()) == Some("0")
                    && item.pointer("/pricing/completion").and_then(|v| v.as_str()) == Some("0"));
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(id);
            let entry = AiModelOption {
                id: id.to_string(),
                name: name.to_string(),
                badge: if is_free { Some("Grátis".into()) } else { None },
            };
            if is_free {
                free_models.push(entry);
            } else if lower.starts_with("google/gemini")
                || lower.starts_with("openai/gpt-4o")
                || lower.starts_with("anthropic/claude-3.5")
                || lower.starts_with("deepseek/deepseek")
                || lower.starts_with("meta-llama/llama-3.3")
            {
                paid_models.push(entry);
            }
        }
        let mut combined = prioritize_models(free_models, &curated_models_for("openrouter"));
        combined.truncate(35);
        combined.extend(paid_models.into_iter().take(25));
        return if combined.is_empty() { None } else { Some(combined) };
    }

    let generic: Vec<AiModelOption> = arr
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(|v| v.as_str())?;
            let name = item
                .get("name")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
                .unwrap_or(id);
            Some(AiModelOption {
                id: id.to_string(),
                name: name.to_string(),
                badge: None,
            })
        })
        .take(80)
        .collect();
    if generic.is_empty() { None } else { Some(generic) }
}

#[tauri::command]
pub async fn ai_list_models(
    app: AppHandle,
    payload: AiListModelsPayload,
) -> AiListModelsResult {
    let provider = payload.provider.trim().to_lowercase();
    let base_url = normalize_base_url(&payload.base_url);
    let effective_key = payload
        .api_key
        .filter(|k| !k.trim().is_empty())
        .or_else(|| read_stored_key(&app));
    let curated = curated_models_for(&provider);

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(6))
        .build()
        .unwrap_or_else(|_| reqwest::Client::new());

    if provider == "gemini" || base_url.to_lowercase().contains("generativelanguage.googleapis.com")
    {
        if let Some(key) = effective_key.as_deref() {
            if let Some(live) = fetch_gemini_live_models(&client, key).await {
                return AiListModelsResult {
                    ok: true,
                    models: live,
                    source: "live".into(),
                    error: None,
                };
            }
        }
        return AiListModelsResult {
            ok: true,
            models: curated,
            source: "curated".into(),
            error: None,
        };
    }

    let is_keyless = provider == "openrouter"
        || provider == "ollama"
        || base_url.to_lowercase().contains("openrouter.ai")
        || is_local_url(&base_url);

    if !base_url.is_empty() && (effective_key.is_some() || is_keyless) {
        if let Some(live) =
            fetch_openai_compat_models(&client, &provider, &base_url, effective_key.as_deref())
                .await
        {
            return AiListModelsResult {
                ok: true,
                models: live,
                source: "live".into(),
                error: None,
            };
        }
    }

    AiListModelsResult {
        ok: true,
        models: curated,
        source: "curated".into(),
        error: None,
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTestPayload {
    pub base_url: String,
    pub model: String,
    pub api_key: Option<String>,
}

#[derive(Serialize)]
pub struct AiTestResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

#[derive(Deserialize)]
pub struct AiMessage {
    pub role: String,
    pub content: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCompletePayload {
    pub base_url: String,
    pub model: String,
    pub messages: Vec<AiMessage>,
}

#[derive(Serialize)]
pub struct AiCompleteResult {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Native Google Gemini fast path with `thinkingBudget: 0` on 2.5 Flash models
/// and direct `application/json` structured output.
async fn call_gemini_native(
    client: &reqwest::Client,
    api_key: &str,
    model: &str,
    messages: &[AiMessage],
    is_test: bool,
) -> Result<String, (u16, String)> {
    let system_text: String = messages
        .iter()
        .filter(|m| m.role == "system")
        .map(|m| m.content.as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let user_text: String = messages
        .iter()
        .filter(|m| m.role != "system")
        .map(|m| m.content.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");
    let prompt = if user_text.is_empty() {
        "Oi".to_string()
    } else {
        user_text
    };

    let build_body = |fast_config: bool| {
        let mut gen_cfg = serde_json::json!({
            "temperature": if is_test { 0.0 } else { 0.3 },
            "maxOutputTokens": if is_test { 10 } else { 2048 },
        });
        if fast_config {
            if !is_test {
                gen_cfg["responseMimeType"] = serde_json::json!("application/json");
            }
            if model.to_lowercase().starts_with("gemini-2.5-flash") {
                gen_cfg["thinkingConfig"] = serde_json::json!({ "thinkingBudget": 0 });
            }
        }
        let mut body = serde_json::json!({
            "contents": [{ "role": "user", "parts": [{ "text": prompt }] }],
            "generationConfig": gen_cfg,
        });
        if !system_text.is_empty() && !is_test {
            body["systemInstruction"] = serde_json::json!({
                "parts": [{ "text": system_text }]
            });
        }
        body
    };

    let endpoint = format!(
        "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    );

    let mut resp = client
        .post(&endpoint)
        .json(&build_body(true))
        .send()
        .await
        .map_err(|e| (0, e.to_string()))?;

    // If model rejects thinkingConfig or responseMimeType (400), retry immediately with basic config
    if resp.status().as_u16() == 400 {
        resp = client
            .post(&endpoint)
            .json(&build_body(false))
            .send()
            .await
            .map_err(|e| (0, e.to_string()))?;
    }

    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let detail = resp.text().await.unwrap_or_default();
        let short: String = detail.chars().take(300).collect();
        return Err((status, short));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| (200, e.to_string()))?;
    let parts = json
        .pointer("/candidates/0/content/parts")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let non_thought: Vec<&str> = parts
        .iter()
        .filter(|p| !p.get("thought").and_then(|t| t.as_bool()).unwrap_or(false))
        .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
        .collect();
    let all_text: Vec<&str> = parts
        .iter()
        .filter_map(|p| p.get("text").and_then(|t| t.as_str()))
        .collect();
    let chosen = if non_thought.is_empty() {
        all_text
    } else {
        non_thought
    };
    let text = chosen.join("\n").trim().to_string();
    if text.is_empty() {
        Err((200, "Resposta vazia do modelo Gemini.".into()))
    } else {
        Ok(text)
    }
}

async fn run_openai_chat(
    client: &reqwest::Client,
    base_url: &str,
    model: &str,
    api_key: Option<&str>,
    messages: &[AiMessage],
    max_tokens: u32,
    temperature: f32,
) -> Result<String, (u16, String)> {
    let endpoint = format!("{}/chat/completions", base_url.trim_end_matches('/'));
    let body = serde_json::json!({
        "model": model,
        "messages": messages.iter().map(|m| serde_json::json!({
            "role": m.role,
            "content": m.content,
        })).collect::<Vec<_>>(),
        "temperature": temperature,
        "max_tokens": max_tokens,
    });

    let mut req = client
        .post(&endpoint)
        .header("HTTP-Referer", "https://boodfy.local")
        .header("X-Title", "Boodfy")
        .json(&body);
    if let Some(key) = api_key {
        if !key.trim().is_empty() {
            req = req.bearer_auth(key.trim());
        }
    }

    let resp = req.send().await.map_err(|e| (0, e.to_string()))?;
    let status = resp.status().as_u16();
    if !resp.status().is_success() {
        let detail = resp.text().await.unwrap_or_default();
        let short: String = detail.chars().take(300).collect();
        return Err((status, short));
    }

    let json: serde_json::Value = resp.json().await.map_err(|e| (200, e.to_string()))?;
    json.pointer("/choices/0/message/content")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| (200, "O provedor devolveu uma resposta vazia.".into()))
}

#[tauri::command]
pub async fn ai_test(app: AppHandle, payload: AiTestPayload) -> AiTestResult {
    let base_url = normalize_base_url(&payload.base_url);
    let model = normalize_model_name(&payload.model);

    if !base_url.to_lowercase().starts_with("http://")
        && !base_url.to_lowercase().starts_with("https://")
    {
        return AiTestResult {
            ok: false,
            error: Some("URL base inválida.".into()),
        };
    }
    if model.is_empty() {
        return AiTestResult {
            ok: false,
            error: Some("Selecione um modelo de IA antes de testar.".into()),
        };
    }

    let inline_key = payload
        .api_key
        .map(|k| k.trim().to_string())
        .filter(|k| !k.is_empty());
    if let Some(ref k) = inline_key {
        let _ = write_stored_key(&app, k);
    }

    let local = is_local_url(&base_url);
    let api_key = inline_key.or_else(|| read_stored_key(&app));
    if api_key.is_none() && !local {
        return AiTestResult {
            ok: false,
            error: Some("Nenhuma chave de API informada.".into()),
        };
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return AiTestResult {
                ok: false,
                error: Some(e.to_string()),
            };
        }
    };

    let test_msgs = vec![AiMessage {
        role: "user".into(),
        content: "Oi".into(),
    }];

    let res = if base_url
        .to_lowercase()
        .contains("generativelanguage.googleapis.com")
    {
        if let Some(key) = api_key.as_deref() {
            call_gemini_native(&client, key, &model, &test_msgs, true).await
        } else {
            Err((401, "Chave de API ausente.".into()))
        }
    } else {
        run_openai_chat(&client, &base_url, &model, api_key.as_deref(), &test_msgs, 6, 0.0).await
    };

    match res {
        Ok(_) => AiTestResult {
            ok: true,
            error: None,
        },
        Err((status, detail)) => AiTestResult {
            ok: false,
            error: Some(if status > 0 {
                format_http_error(status, Some(&detail))
            } else {
                detail
            }),
        },
    }
}

#[tauri::command]
pub async fn ai_complete(app: AppHandle, payload: AiCompletePayload) -> AiCompleteResult {
    let base_url = normalize_base_url(&payload.base_url);
    let model = normalize_model_name(&payload.model);

    if !base_url.to_lowercase().starts_with("http://")
        && !base_url.to_lowercase().starts_with("https://")
    {
        return AiCompleteResult {
            ok: false,
            content: None,
            error: Some("URL base inválida. Use algo como https://generativelanguage.googleapis.com/v1beta/openai ou https://api.openai.com/v1".into()),
        };
    }
    if model.is_empty() {
        return AiCompleteResult {
            ok: false,
            content: None,
            error: Some("Informe o modelo de IA na configuração.".into()),
        };
    }

    let messages: Vec<AiMessage> = payload
        .messages
        .into_iter()
        .take(10)
        .map(|m| AiMessage {
            role: if m.role.trim().is_empty() {
                "user".into()
            } else {
                m.role
            },
            content: m.content.chars().take(30_000).collect(),
        })
        .filter(|m| !m.content.is_empty())
        .collect();

    if messages.is_empty() {
        return AiCompleteResult {
            ok: false,
            content: None,
            error: Some("Nenhuma mensagem para enviar ao provedor.".into()),
        };
    }

    let local = is_local_url(&base_url);
    let api_key = read_stored_key(&app);
    if api_key.is_none() && !local {
        return AiCompleteResult {
            ok: false,
            content: None,
            error: Some("Nenhuma chave de API salva. Cole sua chave de API e teste a conexão.".into()),
        };
    }

    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(35))
        .build()
    {
        Ok(c) => c,
        Err(e) => {
            return AiCompleteResult {
                ok: false,
                content: None,
                error: Some(e.to_string()),
            };
        }
    };

    if base_url
        .to_lowercase()
        .contains("generativelanguage.googleapis.com")
    {
        if let Some(key) = api_key.as_deref() {
            let mut res = call_gemini_native(&client, key, &model, &messages, false).await;
            if let Err((status, _)) = &res {
                if *status == 503 || *status == 429 {
                    tokio::time::sleep(Duration::from_millis(600)).await;
                    for fb in ["gemini-2.5-flash-lite", "gemini-2.0-flash"] {
                        if fb == model {
                            continue;
                        }
                        let fb_res = call_gemini_native(&client, key, fb, &messages, false).await;
                        if fb_res.is_ok() {
                            res = fb_res;
                            break;
                        }
                    }
                }
            }
            return match res {
                Ok(content) => AiCompleteResult {
                    ok: true,
                    content: Some(content),
                    error: None,
                },
                Err((status, detail)) => AiCompleteResult {
                    ok: false,
                    content: None,
                    error: Some(if status > 0 {
                        format_http_error(status, Some(&detail))
                    } else {
                        detail
                    }),
                },
            };
        }
    }

    let mut res = run_openai_chat(
        &client,
        &base_url,
        &model,
        api_key.as_deref(),
        &messages,
        2048,
        0.3,
    )
    .await;

    if let Err((status, _)) = &res {
        if *status == 503 || *status == 429 {
            tokio::time::sleep(Duration::from_millis(800)).await;
            res = run_openai_chat(
                &client,
                &base_url,
                &model,
                api_key.as_deref(),
                &messages,
                2048,
                0.3,
            )
            .await;
        }
    }

    match res {
        Ok(content) => AiCompleteResult {
            ok: true,
            content: Some(content),
            error: None,
        },
        Err((status, detail)) => AiCompleteResult {
            ok: false,
            content: None,
            error: Some(if status > 0 {
                format_http_error(status, Some(&detail))
            } else {
                detail
            }),
        },
    }
}

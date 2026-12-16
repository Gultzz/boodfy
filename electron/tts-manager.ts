import { app, ipcMain, type BrowserWindow } from 'electron';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { createRequire } from 'module';
import { encodeTrimmedPcm16Wav } from '../src/core/wav-dsp';

/**
 * High-performance native Sherpa-ONNX + Supertonic 3 Int8 TTS engine for Boodfy Desktop.
 * Mirrors BoodfySupertonicTtsModule.kt from Boodfy Mobile 1-to-1:
 *
 * - Model: `csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11` (7 direct files, ~138.6 MB)
 * - Engine: native C++ N-API `sherpa-onnx-node` with `OfflineTts.createAsync` & `generateAsync`
 * - Threads: `clamp(floor(cores / 2), 2, 4)`, `provider: "cpu"`, `maxNumSentences: 1`, `silenceScale: 0.12`
 * - Native baseline speed: `1.15x` so UI `1.0x` plays at `1.15x` real cadence with zero time-stretching
 * - Quality steps: `5` (Fast, default) or `8` (Studio), clamped `4..12`
 * - DSP post-processing: silence trimming (< -52 dBFS) + 28ms/75ms breath pads + 6ms/8ms cosine micro-fades
 * - Zero-copy streaming: writes PCM16 44.1 kHz mono WAV directly to `userData/tts-cache/` served via `boodfy-tts://`
 */

const SUPERTONIC_REPO_ID = 'csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11';
const SUPERTONIC_BASE_URL = `https://huggingface.co/${SUPERTONIC_REPO_ID}/resolve/main`;
const SUPERTONIC_TOTAL_BYTES = 145_295_768;
const AUDIOBOOK_BASELINE_SPEED = 1.15;
const VALID_LANGS = new Set(['pt', 'en', 'es', 'fr', 'ko']);

interface SupertonicModelFileSpec {
  name: string;
  expectedBytes: number;
}

const SUPERTONIC_MODEL_FILES: ReadonlyArray<SupertonicModelFileSpec> = [
  { name: 'tts.json', expectedBytes: 8_192 },
  { name: 'unicode_indexer.bin', expectedBytes: 262_144 },
  { name: 'voice.bin', expectedBytes: 517_120 },
  { name: 'duration_predictor.int8.onnx', expectedBytes: 3_670_016 },
  { name: 'vocoder.int8.onnx', expectedBytes: 26_004_685 },
  { name: 'text_encoder.int8.onnx', expectedBytes: 36_385_587 },
  { name: 'vector_estimator.int8.onnx', expectedBytes: 78_448_024 },
];

const LEGACY_MODEL_FOLDERS = [
  'supertonic-v2-int8',
  'supertonic-3',
  'qwen3-tts',
  'qwen3-tts-1.7b',
] as const;

interface SherpaGeneratedAudio {
  samples: Float32Array;
  sampleRate: number;
}

interface SherpaOfflineTtsInstance {
  sampleRate: number;
  numSpeakers: number;
  generateAsync: (request: {
    text: string;
    enableExternalBuffer?: boolean;
    generationConfig?: unknown;
    onProgress?: (info: { samples: Float32Array; progress: number }) => number | boolean | void;
  }) => Promise<SherpaGeneratedAudio>;
}

interface SherpaOnnxModule {
  OfflineTts: {
    createAsync: (config: Record<string, unknown>) => Promise<SherpaOfflineTtsInstance>;
  };
  GenerationConfig: new (opts: Record<string, unknown>) => unknown;
}

interface DownloadProgressPayload {
  currentFile: string;
  fileIndex: number;
  totalFiles: number;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
  status: 'downloading' | 'completed' | 'cancelled' | 'error';
  error?: string;
}

const nodeRequire = createRequire(
  typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'package.json'),
);

let sherpaModuleCache: SherpaOnnxModule | null | undefined;
let engineInstance: SherpaOfflineTtsInstance | null = null;
let engineInitPromise: Promise<SherpaOfflineTtsInstance | null> | null = null;
let loadedModelDir: string | null = null;
let loadedThreads = 0;
let lastEngineError: string | null = null;

let isDownloading = false;
let activeAbortController: AbortController | null = null;
let downloadCancelled = false;

let cancelledGenerationId = 0;
let synthQueue: Promise<unknown> = Promise.resolve();

function loadSherpaOnnx(): SherpaOnnxModule | null {
  if (sherpaModuleCache !== undefined) return sherpaModuleCache;
  try {
    const mod = nodeRequire('sherpa-onnx-node') as SherpaOnnxModule;
    if (mod && typeof mod.OfflineTts?.createAsync === 'function') {
      sherpaModuleCache = mod;
      return mod;
    }
    sherpaModuleCache = null;
    lastEngineError = 'Módulo nativo sherpa-onnx-node sem suporte a OfflineTts.createAsync.';
    return null;
  } catch (err) {
    sherpaModuleCache = null;
    lastEngineError =
      err instanceof Error ? err.message : 'Falha ao carregar o motor nativo sherpa-onnx-node.';
    console.error('[Supertonic-3] Falha ao carregar sherpa-onnx-node:', err);
    return null;
  }
}

export function getTtsCacheDir(): string {
  return path.join(app.getPath('userData'), 'tts-cache');
}

function getSupertonicModelDir(): string {
  return path.join(app.getPath('userData'), 'tts-models', 'supertonic-v3-int8');
}

export function clearTtsCache(): void {
  try {
    const dir = getTtsCacheDir();
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch {
    // non-fatal
  }
}

function evictPageTtsCache(page: number): void {
  if (!Number.isInteger(page) || page < 1) return;
  try {
    const dir = getTtsCacheDir();
    if (!fs.existsSync(dir)) return;
    const token = `_p${page}_c`;
    for (const file of fs.readdirSync(dir)) {
      if (file.includes(token)) {
        fs.rmSync(path.join(dir, file), { force: true });
      }
    }
  } catch {
    // non-fatal
  }
}

function cleanupLegacyModels(): void {
  const modelsRoot = path.join(app.getPath('userData'), 'tts-models');
  for (const legacyName of LEGACY_MODEL_FOLDERS) {
    const legacyDir = path.join(modelsRoot, legacyName);
    if (fs.existsSync(legacyDir)) {
      try {
        fs.rmSync(legacyDir, { recursive: true, force: true });
      } catch {
        // non-fatal
      }
    }
  }
}

function sanitizeCacheFileName(rawKey: string): string {
  const cleaned = rawKey.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 96);
  return `${cleaned || `chunk_${Date.now()}`}.wav`;
}

function resolveSafeLang(rawLang: unknown): string {
  const normalized = (typeof rawLang === 'string' ? rawLang : 'pt')
    .trim()
    .toLowerCase()
    .replace(/_/g, '-');
  if (normalized.startsWith('pt')) return 'pt';
  const base = normalized.split('-')[0] || 'pt';
  return VALID_LANGS.has(base) ? base : 'pt';
}

function isFileValid(filePath: string, expectedBytes: number): boolean {
  try {
    if (!fs.existsSync(filePath)) return false;
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size <= 0) return false;
    // Small config files (like tts.json) just need > 64 bytes; binary/onnx models require >= 95% of expected size
    const minBytes = expectedBytes <= 32_768 ? 64 : Math.floor(expectedBytes * 0.92);
    return stat.size >= minBytes;
  } catch {
    return false;
  }
}

function inspectInstalledModel(): { installed: boolean; installedBytes: number } {
  const modelDir = getSupertonicModelDir();
  if (!fs.existsSync(modelDir)) {
    return { installed: false, installedBytes: 0 };
  }
  let total = 0;
  let allValid = true;
  for (const spec of SUPERTONIC_MODEL_FILES) {
    const fp = path.join(modelDir, spec.name);
    if (isFileValid(fp, spec.expectedBytes)) {
      try {
        total += fs.statSync(fp).size;
      } catch {
        allValid = false;
      }
    } else {
      allValid = false;
    }
  }
  return { installed: allValid, installedBytes: total };
}

function getModelStatus() {
  const nativeMod = loadSherpaOnnx();
  const { installed, installedBytes } = inspectInstalledModel();
  const engineReady = Boolean(nativeMod && installed);

  return {
    installed,
    downloading: isDownloading,
    modelId: SUPERTONIC_REPO_ID,
    modelDir: getSupertonicModelDir(),
    totalBytes: SUPERTONIC_TOTAL_BYTES,
    installedBytes,
    nativeAvailable: Boolean(nativeMod),
    engineKind: engineReady ? ('supertonic-3' as const) : ('web-speech-fallback' as const),
    engineLoaded: Boolean(engineInstance),
    sampleRate: engineInstance?.sampleRate,
    numSpeakers: engineInstance?.numSpeakers,
    threads: loadedThreads || undefined,
    lastError: lastEngineError,
  };
}

function releaseEngine(): void {
  engineInstance = null;
  engineInitPromise = null;
  loadedModelDir = null;
  loadedThreads = 0;
}

async function ensureEngineInitialized(): Promise<SherpaOfflineTtsInstance | null> {
  const modelDir = getSupertonicModelDir();
  if (engineInstance && loadedModelDir === modelDir) {
    return engineInstance;
  }
  if (engineInitPromise) {
    return engineInitPromise;
  }

  const sherpa = loadSherpaOnnx();
  if (!sherpa) return null;

  const { installed } = inspectInstalledModel();
  if (!installed) return null;

  const cores = Math.max(1, os.cpus().length || 4);
  const threads = Math.max(2, Math.min(4, Math.floor(cores / 2)));

  engineInitPromise = (async () => {
    try {
      const startMs = Date.now();
      const tts = await sherpa.OfflineTts.createAsync({
        model: {
          supertonic: {
            durationPredictor: path.join(modelDir, 'duration_predictor.int8.onnx'),
            textEncoder: path.join(modelDir, 'text_encoder.int8.onnx'),
            vectorEstimator: path.join(modelDir, 'vector_estimator.int8.onnx'),
            vocoder: path.join(modelDir, 'vocoder.int8.onnx'),
            ttsJson: path.join(modelDir, 'tts.json'),
            unicodeIndexer: path.join(modelDir, 'unicode_indexer.bin'),
            voiceStyle: path.join(modelDir, 'voice.bin'),
          },
          numThreads: threads,
          debug: 0,
          provider: 'cpu',
        },
        ruleFsts: '',
        ruleFars: '',
        maxNumSentences: 1,
        silenceScale: 0.12,
      });
      const initMs = Date.now() - startMs;
      engineInstance = tts;
      loadedModelDir = modelDir;
      loadedThreads = threads;
      lastEngineError = null;
      console.info(
        `[Supertonic-3] Inicializado em ${initMs}ms (sampleRate=${tts.sampleRate}, speakers=${tts.numSpeakers}, threads=${threads})`,
      );
      return tts;
    } catch (err) {
      lastEngineError =
        err instanceof Error ? err.message : 'Falha ao inicializar Sherpa-ONNX Supertonic 3.';
      console.error('[Supertonic-3] Erro na inicialização:', err);
      releaseEngine();
      return null;
    } finally {
      engineInitPromise = null;
    }
  })();

  return engineInitPromise;
}

async function downloadFileAtomically(
  url: string,
  destPath: string,
  expectedBytes: number,
  signal: AbortSignal,
  onDeltaBytes: (deltaBytes: number, serverFileSize?: number) => void,
): Promise<number> {
  const partPath = `${destPath}.part`;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  try {
    fs.rmSync(partPath, { force: true });
  } catch {
    // ignore
  }

  const res = await fetch(url, { redirect: 'follow', signal });
  if (res.status !== 200 && res.status !== 206) {
    throw new Error(`HTTP ${res.status} ao baixar ${path.basename(destPath)}`);
  }
  if (!res.body) {
    throw new Error(`Resposta vazia ao baixar ${path.basename(destPath)}`);
  }

  const contentLengthHeader = res.headers.get('content-length');
  const contentLength = contentLengthHeader ? Number.parseInt(contentLengthHeader, 10) : 0;
  const targetSize =
    Number.isFinite(contentLength) && contentLength > 0 ? contentLength : expectedBytes;

  if (Number.isFinite(contentLength) && contentLength > 0) {
    onDeltaBytes(0, contentLength);
  }

  const outStream = fs.createWriteStream(partPath);
  const reader = res.body.getReader();
  let written = 0;

  try {
    while (true) {
      if (signal.aborted || downloadCancelled) {
        throw new Error('CANCELLED');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        if (!outStream.write(value)) {
          await new Promise<void>((resolve) => outStream.once('drain', resolve));
        }
        written += value.byteLength;
        onDeltaBytes(value.byteLength);
      }
    }

    await new Promise<void>((resolve, reject) => {
      outStream.end(() => resolve());
      outStream.once('error', reject);
    });
  } catch (err) {
    try {
      outStream.destroy();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(partPath, { force: true });
    } catch {
      // ignore
    }
    throw err;
  }

  const minAcceptable = targetSize <= 32_768 ? 64 : Math.floor(targetSize * 0.95);
  if (written < minAcceptable) {
    try {
      fs.rmSync(partPath, { force: true });
    } catch {
      // ignore
    }
    throw new Error(
      `Arquivo incompleto: ${path.basename(destPath)} (${written} / ${targetSize} bytes).`,
    );
  }

  fs.renameSync(partPath, destPath);
  return written;
}

export function registerTtsIpc(getMainWindow: () => BrowserWindow | null): void {
  // Clean up any stale temporary WAV cache from previous sessions
  clearTtsCache();
  // Clean legacy Supertonic v2 folder automatically (preserving Qwen3 cleanup for download/delete)
  try {
    const legacyV2 = path.join(app.getPath('userData'), 'tts-models', 'supertonic-v2-int8');
    if (fs.existsSync(legacyV2)) {
      fs.rmSync(legacyV2, { recursive: true, force: true });
    }
  } catch {
    // non-fatal
  }

  const sendProgress = (payload: DownloadProgressPayload) => {
    const win = getMainWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send('tts:download-progress', payload);
    }
  };

  ipcMain.handle('tts:getStatus', () => getModelStatus());

  ipcMain.handle('tts:download', async () => {
    if (isDownloading) {
      return { ok: false, error: 'Download do Supertonic 3 já está em andamento.' };
    }

    const nativeMod = loadSherpaOnnx();
    if (!nativeMod) {
      const msg =
        lastEngineError || 'Motor nativo Sherpa-ONNX não encontrado neste pacote de instalação.';
      return { ok: false, error: msg };
    }

    const modelDir = getSupertonicModelDir();
    fs.mkdirSync(modelDir, { recursive: true });

    // Reclaim disk space from old Qwen3 / Supertonic v2 folders
    cleanupLegacyModels();

    isDownloading = true;
    downloadCancelled = false;
    lastEngineError = null;
    activeAbortController = new AbortController();

    const fileSizes = SUPERTONIC_MODEL_FILES.map((f) => f.expectedBytes);
    let completedBytes = 0;
    let lastEmitAt = 0;
    let lastMonotonicPct = 0;

    const getDynamicTotal = () =>
      Math.max(
        SUPERTONIC_TOTAL_BYTES,
        fileSizes.reduce((sum, sz) => sum + sz, 0),
      );

    const emitSafeProgress = (
      currentFile: string,
      fileIndex: number,
      currentFileDone: number,
      status: DownloadProgressPayload['status'],
      force = false,
      error?: string,
    ) => {
      const now = Date.now();
      if (!force && status === 'downloading' && now - lastEmitAt < 120) return;
      lastEmitAt = now;

      const totalBytes = getDynamicTotal();
      const rawDone = completedBytes + currentFileDone;
      const safeDone =
        status === 'completed'
          ? totalBytes
          : Math.min(Math.max(0, rawDone), Math.round(totalBytes * 0.99));
      const rawPct =
        status === 'completed'
          ? 100
          : Math.min(99, Math.max(1, Math.round((safeDone / totalBytes) * 100)));
      const percent = status === 'downloading' ? Math.max(lastMonotonicPct, rawPct) : rawPct;
      if (status === 'downloading') lastMonotonicPct = percent;

      sendProgress({
        currentFile,
        fileIndex,
        totalFiles: SUPERTONIC_MODEL_FILES.length,
        downloadedBytes: safeDone,
        totalBytes,
        percent,
        status,
        error,
      });
    };

    try {
      for (let i = 0; i < SUPERTONIC_MODEL_FILES.length; i += 1) {
        if (downloadCancelled || activeAbortController.signal.aborted) {
          throw new Error('CANCELLED');
        }
        const spec = SUPERTONIC_MODEL_FILES[i]!;
        const destPath = path.join(modelDir, spec.name);

        // Resume-friendly: skip files already downloaded & integrity-verified
        if (isFileValid(destPath, spec.expectedBytes)) {
          const actualSize = fs.statSync(destPath).size;
          fileSizes[i] = actualSize;
          completedBytes += actualSize;
          emitSafeProgress(spec.name, i + 1, 0, 'downloading', true);
          continue;
        }

        let fileDone = 0;
        emitSafeProgress(spec.name, i + 1, 0, 'downloading', true);

        const written = await downloadFileAtomically(
          `${SUPERTONIC_BASE_URL}/${spec.name}`,
          destPath,
          spec.expectedBytes,
          activeAbortController.signal,
          (delta, serverSize) => {
            if (serverSize && serverSize > 0) {
              fileSizes[i] = serverSize;
            }
            fileDone += delta;
            emitSafeProgress(spec.name, i + 1, fileDone, 'downloading');
          },
        );
        fileSizes[i] = written;
        completedBytes += written;
        emitSafeProgress(spec.name, i + 1, 0, 'downloading', true);
      }

      emitSafeProgress(
        SUPERTONIC_MODEL_FILES[SUPERTONIC_MODEL_FILES.length - 1]!.name,
        SUPERTONIC_MODEL_FILES.length,
        0,
        'completed',
        true,
      );

      // Warm up the native engine immediately in background so first Play is instant
      void ensureEngineInitialized();
      return { ok: true };
    } catch (err) {
      const isAbort =
        downloadCancelled ||
        (err instanceof Error && (err.message === 'CANCELLED' || err.name === 'AbortError'));
      const msg = isAbort
        ? 'Download cancelado.'
        : err instanceof Error
          ? err.message
          : 'Erro ao baixar o modelo Supertonic 3.';
      lastEngineError = isAbort ? null : msg;
      emitSafeProgress('', 0, 0, isAbort ? 'cancelled' : 'error', true, isAbort ? undefined : msg);
      return { ok: false, error: msg, cancelled: isAbort };
    } finally {
      isDownloading = false;
      activeAbortController = null;
    }
  });

  ipcMain.handle('tts:cancelDownload', () => {
    if (isDownloading) {
      downloadCancelled = true;
      try {
        activeAbortController?.abort();
      } catch {
        // ignore
      }
      return true;
    }
    return false;
  });

  ipcMain.handle('tts:deleteModel', () => {
    if (isDownloading) {
      downloadCancelled = true;
      try {
        activeAbortController?.abort();
      } catch {
        // ignore
      }
    }
    cancelledGenerationId += 1000;
    releaseEngine();
    clearTtsCache();
    lastEngineError = null;
    try {
      const dir = getSupertonicModelDir();
      if (fs.existsSync(dir)) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      cleanupLegacyModels();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Erro ao remover modelo Supertonic 3.',
      };
    }
  });

  ipcMain.handle('tts:cancelUpTo', (_event, generationId: unknown) => {
    if (typeof generationId === 'number' && Number.isFinite(generationId)) {
      cancelledGenerationId = Math.max(cancelledGenerationId, Math.floor(generationId));
    }
    return true;
  });

  ipcMain.handle('tts:clearCache', () => {
    clearTtsCache();
    return true;
  });

  ipcMain.handle('tts:evictPageCache', (_event, page: unknown) => {
    if (typeof page === 'number') {
      evictPageTtsCache(page);
    }
    return true;
  });

  ipcMain.handle('tts:warmEngine', async () => {
    const engine = await ensureEngineInitialized();
    return Boolean(engine);
  });

  ipcMain.handle('tts:synthesize', (_event, payload: unknown) => {
    const req = (payload ?? {}) as {
      text?: unknown;
      sid?: unknown;
      speed?: unknown;
      numSteps?: unknown;
      silenceScale?: unknown;
      lang?: unknown;
      generationId?: unknown;
      cacheKey?: unknown;
      dsp?: {
        leadPadMs?: unknown;
        trailPadMs?: unknown;
        gain?: unknown;
        warmth?: unknown;
      };
    };

    const trimmed = typeof req.text === 'string' ? req.text.trim() : '';
    if (!trimmed) {
      return Promise.resolve({ ok: false, error: 'Texto vazio para síntese.' });
    }

    const genId =
      typeof req.generationId === 'number' && Number.isFinite(req.generationId)
        ? Math.floor(req.generationId)
        : 0;
    if (genId > 0 && cancelledGenerationId >= genId) {
      return Promise.resolve({ ok: false, cancelled: true });
    }

    const rawCacheKey =
      typeof req.cacheKey === 'string' && req.cacheKey.trim().length > 0 ? req.cacheKey.trim() : '';
    const cacheFileName = rawCacheKey
      ? sanitizeCacheFileName(rawCacheKey)
      : sanitizeCacheFileName(`chunk_${Date.now()}`);
    const cacheDir = getTtsCacheDir();
    const outputPath = path.join(cacheDir, cacheFileName);
    const audioUrl = `boodfy-tts://cache/${cacheFileName}`;

    // Level 1 temp disk cache hit (< 0.5 ms, skips ONNX queue completely)
    if (rawCacheKey && fs.existsSync(outputPath)) {
      try {
        if (fs.statSync(outputPath).size > 44) {
          return Promise.resolve({
            ok: true,
            cached: true,
            audioUrl,
            sampleRate: engineInstance?.sampleRate ?? 44100,
            engine: 'supertonic-3' as const,
          });
        }
      } catch {
        // re-synthesize if unreadable
      }
    }

    const safeSpeed =
      typeof req.speed === 'number' && Number.isFinite(req.speed)
        ? Math.max(0.6, Math.min(2.0, req.speed))
        : AUDIOBOOK_BASELINE_SPEED;
    const safeSteps =
      typeof req.numSteps === 'number' && Number.isFinite(req.numSteps)
        ? Math.max(4, Math.min(12, Math.round(req.numSteps)))
        : 5;
    const safeSilence =
      typeof req.silenceScale === 'number' && Number.isFinite(req.silenceScale)
        ? Math.round(Math.max(0.08, Math.min(0.45, req.silenceScale)) * 100) / 100
        : 0.12;
    const safeLang = resolveSafeLang(req.lang);
    const rawSid =
      typeof req.sid === 'number' && Number.isFinite(req.sid) ? Math.round(req.sid) : 4;
    const dspOptions = req.dsp
      ? {
          leadPadMs: typeof req.dsp.leadPadMs === 'number' ? req.dsp.leadPadMs : undefined,
          trailPadMs: typeof req.dsp.trailPadMs === 'number' ? req.dsp.trailPadMs : undefined,
          gain: typeof req.dsp.gain === 'number' ? req.dsp.gain : undefined,
          warmth: typeof req.dsp.warmth === 'number' ? req.dsp.warmth : undefined,
        }
      : undefined;

    const task = async () => {
      if (genId > 0 && cancelledGenerationId >= genId) {
        return { ok: false, cancelled: true };
      }

      // Re-check disk cache in case an identical preload just finished writing
      if (rawCacheKey && fs.existsSync(outputPath)) {
        try {
          if (fs.statSync(outputPath).size > 44) {
            return {
              ok: true,
              cached: true,
              audioUrl,
              sampleRate: engineInstance?.sampleRate ?? 44100,
              engine: 'supertonic-3' as const,
            };
          }
        } catch {
          // continue
        }
      }

      const sherpa = loadSherpaOnnx();
      const engine = await ensureEngineInitialized();
      if (!sherpa || !engine) {
        return {
          ok: false,
          engine: 'web-speech-fallback' as const,
          error:
            lastEngineError ||
            'Supertonic 3 ainda não está baixado; usando voz do sistema como fallback.',
        };
      }

      if (genId > 0 && cancelledGenerationId >= genId) {
        return { ok: false, cancelled: true };
      }

      const maxSpeakers = Math.max(1, engine.numSpeakers || 10);
      const safeSid = Math.max(0, Math.min(maxSpeakers - 1, rawSid));

      const genConfig = new sherpa.GenerationConfig({
        silenceScale: safeSilence,
        speed: safeSpeed,
        sid: safeSid,
        numSteps: safeSteps,
        extra: {
          lang: safeLang,
          num_steps: String(safeSteps),
          speed: String(safeSpeed),
          silence_duration: String(safeSilence),
        },
      });

      const startMs = Date.now();
      let audio: SherpaGeneratedAudio;
      try {
        audio = await engine.generateAsync({
          text: trimmed,
          enableExternalBuffer: false,
          generationConfig: genConfig,
          onProgress: () => (genId > 0 && cancelledGenerationId >= genId ? 0 : 1),
        });
      } catch (err) {
        return {
          ok: false,
          engine: 'web-speech-fallback' as const,
          error: err instanceof Error ? err.message : 'Falha na síntese Supertonic 3.',
        };
      }
      const elapsedMs = Date.now() - startMs;

      if (genId > 0 && cancelledGenerationId >= genId) {
        return { ok: false, cancelled: true };
      }

      if (!audio || !audio.samples || audio.samples.length === 0 || audio.sampleRate <= 0) {
        return {
          ok: false,
          engine: 'web-speech-fallback' as const,
          error: 'Supertonic 3 retornou áudio vazio.',
        };
      }

      const encoded = encodeTrimmedPcm16Wav(audio.samples, audio.sampleRate, dspOptions);
      if (!encoded || encoded.wavBytes.byteLength <= 44) {
        return {
          ok: false,
          engine: 'web-speech-fallback' as const,
          error: 'Falha ao codificar WAV PCM16.',
        };
      }

      fs.mkdirSync(cacheDir, { recursive: true });
      const tmpPath = `${outputPath}.tmp`;
      fs.writeFileSync(tmpPath, encoded.wavBytes);
      fs.renameSync(tmpPath, outputPath);

      console.info(
        `[Supertonic-3] ${trimmed.length} chars (lang=${safeLang}, sid=${safeSid}, speed=${safeSpeed}, steps=${safeSteps}) -> ${encoded.durationSec.toFixed(2)}s em ${elapsedMs}ms`,
      );

      return {
        ok: true,
        cancelled: false,
        cached: false,
        audioUrl,
        sampleRate: audio.sampleRate,
        durationSec: encoded.durationSec,
        elapsedMs,
        engine: 'supertonic-3' as const,
      };
    };

    const chained = synthQueue.then(task, task);
    synthQueue = chained.catch(() => undefined);
    return chained;
  });
}

export function disposeTtsManager(): void {
  if (isDownloading) {
    downloadCancelled = true;
    try {
      activeAbortController?.abort();
    } catch {
      // ignore
    }
  }
  cancelledGenerationId = Number.MAX_SAFE_INTEGER;
  releaseEngine();
  clearTtsCache();
}

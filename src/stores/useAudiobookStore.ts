import { create } from 'zustand';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  detectNarrationLanguage,
  estimateNarrationSeconds,
  isPlaceholderBookPage,
  mapAppLanguageToSupertonic,
  splitIntoNarrationChunks,
} from '@/core/audiobook-text';
import { analyzeChunkProsody, type NarrationMood } from '@/core/audiobook-prosody';
import {
  AUDIOBOOK_BASELINE_SPEED,
  DEFAULT_QUALITY_STEPS,
  DEFAULT_VOICE_BY_LANG,
  SPEECH_SYNTHESIS_LOCALE,
  SUPERTONIC_TOTAL_BYTES,
  clampAudiobookSpeed,
  computeRealSpokenSpeed,
} from '@/services/audiobook-voices';
import { extractSinglePageCleanText } from '@/services/pdf-text';
import { DEFAULT_AUDIOBOOK_SETTINGS, storage } from '@/services/storage';
import type {
  AppLanguage,
  AudiobookLangMode,
  AudiobookQualitySteps,
  AudiobookSettings,
  AudiobookSleepTimer,
  SupertonicLang,
  TtsDownloadProgress,
  TtsModelStatus,
} from '@/types';

interface ActiveBookContext {
  bookId: string;
  bookTitle: string;
  coverUrl: string | null;
  pdf: PDFDocumentProxy;
  totalPages: number;
  appLanguage: AppLanguage;
  getChapterTitle: (page: number) => string;
  onAdvancePage: (nextPage: number) => void;
}

interface PreparedPageBundle {
  bookId: string;
  page: number;
  lang: SupertonicLang;
  sid: number;
  qualitySteps: AudiobookQualitySteps;
  /** Exact signature so preloaded page + 1 is only promoted when voice/lang/quality still match */
  configSignature: string;
  chunks: string[];
  /** Level 1 temp disk cache URLs (`boodfy-tts://cache/...wav`) for all generated chunks */
  diskUrls: Map<number, string>;
  /** Level 2 fast RAM pool (`blob:` URLs) kept strictly for active + next 2 chunks + chunk 0 of page + 1 */
  ramUrls: Map<number, string>;
}

const MAX_BLANK_PAGES_SKIP = 3;
const BACKGROUND_RETRY_DELAY_MS = 120;

let sessionGen = 0;
let pipelineRunningGen = 0;
let userPaused = false;
let activeContext: ActiveBookContext | null = null;
/** Single continuous HTMLAudioElement reused across chunks & page turns for stable OS MediaSession */
let singleAudioEl: HTMLAudioElement | null = null;
let currentPageBundle: PreparedPageBundle | null = null;
/** STRICT +1 page preload buffer (NEVER page + 2) */
let nextPagePreloadBundle: PreparedPageBundle | null = null;
let sleepTimerInterval: ReturnType<typeof setInterval> | null = null;
let progressUnsubscribe: (() => void) | null = null;

function getSingleAudioPlayer(): HTMLAudioElement {
  if (!singleAudioEl) {
    singleAudioEl = new Audio();
    singleAudioEl.preload = 'auto';
  }
  return singleAudioEl;
}

function revokeRamUrl(url: string | undefined): void {
  if (!url || !url.startsWith('blob:')) return;
  try {
    URL.revokeObjectURL(url);
  } catch {
    // ignore
  }
}

function revokeBundleRamUrls(bundle: PreparedPageBundle | null): void {
  if (!bundle) return;
  for (const url of bundle.ramUrls.values()) {
    revokeRamUrl(url);
  }
  bundle.ramUrls.clear();
}

function clearBundleAllCaches(bundle: PreparedPageBundle | null): void {
  if (!bundle) return;
  revokeBundleRamUrls(bundle);
  bundle.diskUrls.clear();
}

/** Stops sound immediately without destroying the single continuous player instance or cache */
function stopPlaybackKeepingCache(): void {
  if (singleAudioEl) {
    try {
      singleAudioEl.onended = null;
      singleAudioEl.onerror = null;
      singleAudioEl.pause();
    } catch {
      // ignore
    }
  }
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }
}

/** Stops sound and fully detaches the continuous player when closing narration */
function resetSingleAudioPlayer(): void {
  stopPlaybackKeepingCache();
  if (singleAudioEl) {
    try {
      singleAudioEl.removeAttribute('src');
      singleAudioEl.load();
    } catch {
      // ignore
    }
  }
}

/**
 * Level 2 Fast Memory Pool manager:
 * - Keeps `blob:` URLs primed in RAM strictly for:
 *   1. active chunk (`activeChunkIdx`)
 *   2. next 2 chunks of current page (`activeChunkIdx + 1`, `activeChunkIdx + 2`)
 *   3. chunk 0 of `nextPagePreloadBundle` (page + 1) as soon as ready
 * - Immediately frees RAM of chunks that already passed (their `.wav` remains in Level 1 disk cache).
 */
async function primeChunkIntoRam(
  bundle: PreparedPageBundle,
  chunkIdx: number,
  gen: number,
): Promise<string | null> {
  const existingRam = bundle.ramUrls.get(chunkIdx);
  if (existingRam) return existingRam;

  const diskUrl = bundle.diskUrls.get(chunkIdx);
  if (!diskUrl) return null;

  try {
    const res = await fetch(diskUrl);
    if (!res.ok || gen !== sessionGen) return null;
    const blob = await res.blob();
    if (gen !== sessionGen) return null;
    if (bundle !== currentPageBundle && bundle !== nextPagePreloadBundle) return null;
    const objUrl = URL.createObjectURL(blob);
    const prev = bundle.ramUrls.get(chunkIdx);
    if (prev && prev !== objUrl) revokeRamUrl(prev);
    bundle.ramUrls.set(chunkIdx, objUrl);
    return objUrl;
  } catch {
    return null;
  }
}

function syncFastMemoryPool(activeChunkIdx: number, gen: number): void {
  if (currentPageBundle) {
    const keepMin = activeChunkIdx;
    const keepMax = activeChunkIdx + 2;
    for (const [idx, url] of currentPageBundle.ramUrls.entries()) {
      if (idx < keepMin || idx > keepMax) {
        revokeRamUrl(url);
        currentPageBundle.ramUrls.delete(idx);
      }
    }
    for (let idx = activeChunkIdx + 1; idx <= keepMax; idx += 1) {
      if (currentPageBundle.diskUrls.has(idx) && !currentPageBundle.ramUrls.has(idx)) {
        void primeChunkIntoRam(currentPageBundle, idx, gen);
      }
    }
  }

  if (nextPagePreloadBundle) {
    for (const [idx, url] of nextPagePreloadBundle.ramUrls.entries()) {
      if (idx !== 0) {
        revokeRamUrl(url);
        nextPagePreloadBundle.ramUrls.delete(idx);
      }
    }
    if (nextPagePreloadBundle.diskUrls.has(0) && !nextPagePreloadBundle.ramUrls.has(0)) {
      void primeChunkIntoRam(nextPagePreloadBundle, 0, gen);
    }
  }
}

interface AudiobookState {
  settings: AudiobookSettings;
  modelStatus: TtsModelStatus | null;
  downloadProgress: TtsDownloadProgress | null;

  sessionActive: boolean;
  isPlaying: boolean;
  isSynthesizing: boolean;
  sheetOpen: boolean;

  currentPage: number;
  currentChunkIndex: number;
  totalChunks: number;
  readyChunksCount: number;
  currentChunkText: string;
  currentMood: NarrationMood;
  detectedLang: SupertonicLang;
  estimatedPageSeconds: number;
  engineUsed: 'supertonic-3' | 'web-speech-fallback';
  error: string | null;

  sleepTimer: AudiobookSleepTimer;
  sleepRemainingSeconds: number | null;

  initialize: () => Promise<void>;
  refreshModelStatus: () => Promise<void>;
  warmEngine: () => Promise<void>;
  downloadModel: () => Promise<void>;
  cancelDownload: () => Promise<void>;
  deleteModel: () => Promise<void>;

  setSheetOpen: (open: boolean) => void;
  updateSettings: (
    partial: Partial<AudiobookSettings>,
    options?: { resynthesize?: boolean },
  ) => Promise<void>;
  setLangMode: (mode: AudiobookLangMode) => Promise<void>;
  setVoiceSidForLang: (lang: SupertonicLang, sid: number) => Promise<void>;
  setSpeed: (speed: number) => Promise<void>;
  setQualitySteps: (steps: AudiobookQualitySteps) => Promise<void>;
  setAutoAdvancePages: (enabled: boolean) => Promise<void>;
  setExpressiveMode: (enabled: boolean) => Promise<void>;
  setSleepTimer: (timer: AudiobookSleepTimer) => void;

  startForPage: (ctx: ActiveBookContext, page: number) => Promise<void>;
  togglePlayPause: () => Promise<void>;
  pause: () => void;
  stopAndClose: () => void;
  nextChunk: () => Promise<void>;
  prevChunk: () => Promise<void>;
  jumpToChunk: (index: number) => Promise<void>;
}

export const useAudiobookStore = create<AudiobookState>((set, get) => {
  const clearSleepInterval = () => {
    if (sleepTimerInterval) {
      clearInterval(sleepTimerInterval);
      sleepTimerInterval = null;
    }
  };

  const getVoiceSidForLang = (lang: SupertonicLang): number => {
    const { voiceByLang } = get().settings;
    return voiceByLang[lang] ?? DEFAULT_VOICE_BY_LANG[lang] ?? 4;
  };

  const buildConfigSignature = (lang: SupertonicLang): string => {
    const sid = getVoiceSidForLang(lang);
    const { qualitySteps, expressiveMode } = get().settings;
    return `s3_${lang}_v${sid}_q${qualitySteps}_e${expressiveMode ? 1 : 0}`;
  };

  const buildChunkCacheKey = (
    bundle: PreparedPageBundle,
    chunkIdx: number,
    isNextBuffer: boolean,
  ): string => {
    const bookTag = bundle.bookId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 12);
    const prefix = isNextBuffer ? 'next_' : '';
    return `${bookTag}_${bundle.configSignature}_${prefix}p${bundle.page}_c${chunkIdx}`;
  };

  const cancelPendingSynthesisOnly = () => {
    const prevGen = sessionGen;
    sessionGen += 1;
    void window.electronAPI.ttsCancelUpTo(prevGen);
    return sessionGen;
  };

  const updateMediaSession = (page: number, chunkIdx: number, totalChunks: number) => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !activeContext) {
      return;
    }
    try {
      const chapterTitle = activeContext.getChapterTitle(page) || activeContext.bookTitle;
      const artwork: MediaImage[] = activeContext.coverUrl
        ? [{ src: activeContext.coverUrl, sizes: '512x512', type: 'image/png' }]
        : [];
      navigator.mediaSession.metadata = new MediaMetadata({
        title: `Pág. ${page} · Trecho ${chunkIdx + 1}/${Math.max(1, totalChunks)}`,
        artist: chapterTitle,
        album: activeContext.bookTitle,
        artwork,
      });
      navigator.mediaSession.playbackState = get().isPlaying ? 'playing' : 'paused';
      navigator.mediaSession.setActionHandler('play', () => void get().togglePlayPause());
      navigator.mediaSession.setActionHandler('pause', () => get().pause());
      navigator.mediaSession.setActionHandler('previoustrack', () => void get().prevChunk());
      navigator.mediaSession.setActionHandler('nexttrack', () => void get().nextChunk());
      navigator.mediaSession.setActionHandler('stop', () => get().stopAndClose());
    } catch {
      // Ignore environments without full MediaSession support
    }
  };

  const clearMediaSession = () => {
    if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.metadata = null;
      navigator.mediaSession.playbackState = 'none';
    } catch {
      // ignore
    }
  };

  const preparePageBundle = async (
    ctx: ActiveBookContext,
    page: number,
  ): Promise<PreparedPageBundle | null> => {
    const rawText = await extractSinglePageCleanText(ctx.pdf, page);
    if (isPlaceholderBookPage(rawText)) return null;

    const { settings } = get();
    const fallbackLang = mapAppLanguageToSupertonic(ctx.appLanguage);
    const lang: SupertonicLang =
      settings.langMode === 'auto'
        ? detectNarrationLanguage(rawText, fallbackLang)
        : settings.langMode;

    // Exact mobile chunking: 1st chunk ~115 chars for instant start, rest ~220 chars (max 280)
    const chunks = splitIntoNarrationChunks(rawText, {
      lang,
      firstChunkTarget: 115,
      targetLength: 220,
      maxLength: 280,
    });
    if (chunks.length === 0) return null;

    const sid = getVoiceSidForLang(lang);
    const qualitySteps = settings.qualitySteps;

    return {
      bookId: ctx.bookId,
      page,
      lang,
      sid,
      qualitySteps,
      configSignature: buildConfigSignature(lang),
      chunks,
      diskUrls: new Map<number, string>(),
      ramUrls: new Map<number, string>(),
    };
  };

  const synthesizeChunkWithSupertonic = async (
    bundle: PreparedPageBundle,
    chunkIdx: number,
    gen: number,
    priority: 'playback' | 'preload' = 'playback',
    isNextBuffer = false,
  ): Promise<string | null> => {
    // Instant hit from Level 2 fast RAM or Level 1 temp disk storage
    const existingRam = bundle.ramUrls.get(chunkIdx);
    if (existingRam) return existingRam;

    const existingDisk = bundle.diskUrls.get(chunkIdx);
    if (existingDisk) {
      if (priority === 'playback') {
        const promoted = await primeChunkIntoRam(bundle, chunkIdx, gen);
        return promoted ?? existingDisk;
      }
      return existingDisk;
    }

    const status = get().modelStatus;
    if (!status?.installed || !status.nativeAvailable) {
      return null;
    }

    const text = bundle.chunks[chunkIdx];
    if (!text) return null;

    const prosody = analyzeChunkProsody({
      text,
      prevText: bundle.chunks[chunkIdx - 1],
      nextText: bundle.chunks[chunkIdx + 1],
      lang: bundle.lang,
      baselineSpeed: AUDIOBOOK_BASELINE_SPEED,
      baseSteps: bundle.qualitySteps,
      expressiveMode: get().settings.expressiveMode,
    });

    try {
      const res = await window.electronAPI.ttsSynthesize({
        text: prosody.ttsText,
        sid: bundle.sid,
        speed: prosody.speed,
        numSteps: prosody.numSteps,
        silenceScale: prosody.silenceScale,
        lang: bundle.lang,
        generationId: gen,
        cacheKey: buildChunkCacheKey(bundle, chunkIdx, isNextBuffer),
        priority,
        dsp: prosody.dsp,
      });

      if (gen !== sessionGen || res.cancelled) return null;

      if (res.ok && res.audioUrl) {
        bundle.diskUrls.set(chunkIdx, res.audioUrl);
        if (bundle === currentPageBundle) {
          set({
            readyChunksCount: bundle.diskUrls.size,
            engineUsed: 'supertonic-3',
          });
        } else {
          set({ engineUsed: 'supertonic-3' });
        }
        return res.audioUrl;
      }

      if (res.error && res.engine !== 'web-speech-fallback' && priority === 'playback') {
        set({ error: res.error });
      }
    } catch (err) {
      if (gen === sessionGen && priority === 'playback') {
        set({
          error:
            err instanceof Error ? err.message : 'Erro ao sintetizar áudio no Supertonic 3 local.',
        });
      }
    }
    return null;
  };

  const synthesizeWithOneRetry = async (
    bundle: PreparedPageBundle,
    chunkIdx: number,
    gen: number,
    isNextBuffer: boolean,
  ): Promise<string | null> => {
    const first = await synthesizeChunkWithSupertonic(
      bundle,
      chunkIdx,
      gen,
      'preload',
      isNextBuffer,
    );
    if (first || gen !== sessionGen || userPaused) return first;
    await new Promise((r) => setTimeout(r, BACKGROUND_RETRY_DELAY_MS));
    if (gen !== sessionGen || userPaused) return null;
    return synthesizeChunkWithSupertonic(bundle, chunkIdx, gen, 'preload', isNextBuffer);
  };

  /**
   * 2-stage background pipeline matching mobile spec 100%:
   * Stage 1: Finish all remaining chunks of the current page in order (with 1 automatic retry after 120ms),
   *          keeping the next 2 chunks primed in Level 2 RAM.
   * Stage 2: Once 100% of current page is ready — and autoAdvancePages && sleepTimer !== 'end-of-page' —
   *          synthesize strictly `page + 1` (NEVER `page + 2`!), priming chunk 0 into Level 2 RAM as soon as ready.
   */
  const startBackgroundPipeline = async (gen: number) => {
    if (pipelineRunningGen === gen) return;
    pipelineRunningGen = gen;

    try {
      const ctx = activeContext;
      const bundle = currentPageBundle;
      if (!ctx || !bundle || gen !== sessionGen || userPaused || !get().isPlaying) return;
      if (!get().modelStatus?.installed || !get().modelStatus?.nativeAvailable) return;

      // Stage 1: Rest of current page in order
      const startFrom = get().currentChunkIndex + 1;
      for (let idx = startFrom; idx < bundle.chunks.length; idx += 1) {
        if (gen !== sessionGen || userPaused || !get().isPlaying || bundle !== currentPageBundle) {
          return;
        }
        if (!bundle.diskUrls.has(idx)) {
          await synthesizeWithOneRetry(bundle, idx, gen, false);
        }
        if (gen !== sessionGen || userPaused || !get().isPlaying || bundle !== currentPageBundle) {
          return;
        }
        const activeIdx = get().currentChunkIndex;
        if (idx >= activeIdx + 1 && idx <= activeIdx + 2 && !bundle.ramUrls.has(idx)) {
          await primeChunkIntoRam(bundle, idx, gen);
        }
      }

      // Ensure earlier chunks on current page are also cached if playback started mid-page
      for (let idx = 0; idx < startFrom && idx < bundle.chunks.length; idx += 1) {
        if (gen !== sessionGen || userPaused || !get().isPlaying || bundle !== currentPageBundle) {
          return;
        }
        if (!bundle.diskUrls.has(idx)) {
          await synthesizeWithOneRetry(bundle, idx, gen, false);
        }
      }

      // Stage 2: Strictly +1 page ahead (NEVER page + 2!)
      if (
        gen !== sessionGen ||
        userPaused ||
        !get().isPlaying ||
        bundle !== currentPageBundle ||
        !get().settings.autoAdvancePages ||
        get().sleepTimer === 'end-of-page'
      ) {
        return;
      }

      const nextPage = bundle.page + 1;
      if (nextPage > ctx.totalPages) return;

      const matchesActiveConfig = (candidate: PreparedPageBundle) =>
        candidate.bookId === ctx.bookId &&
        candidate.page === nextPage &&
        candidate.configSignature === buildConfigSignature(candidate.lang);

      let nextBundle =
        nextPagePreloadBundle && matchesActiveConfig(nextPagePreloadBundle)
          ? nextPagePreloadBundle
          : null;

      if (!nextBundle) {
        if (nextPagePreloadBundle && nextPagePreloadBundle.page !== bundle.page) {
          const stalePage = nextPagePreloadBundle.page;
          clearBundleAllCaches(nextPagePreloadBundle);
          nextPagePreloadBundle = null;
          void window.electronAPI.ttsEvictPageCache(stalePage);
        }

        const prepared = await preparePageBundle(ctx, nextPage);
        if (gen !== sessionGen || userPaused || !get().isPlaying || bundle !== currentPageBundle) {
          clearBundleAllCaches(prepared);
          return;
        }
        if (!prepared) return;
        nextPagePreloadBundle = prepared;
        nextBundle = prepared;
      }

      for (let idx = 0; idx < nextBundle.chunks.length; idx += 1) {
        if (
          gen !== sessionGen ||
          userPaused ||
          !get().isPlaying ||
          bundle !== currentPageBundle ||
          nextBundle !== nextPagePreloadBundle ||
          !get().settings.autoAdvancePages ||
          get().sleepTimer === 'end-of-page'
        ) {
          return;
        }
        if (!nextBundle.diskUrls.has(idx)) {
          await synthesizeWithOneRetry(nextBundle, idx, gen, true);
        }
        if (gen !== sessionGen || nextBundle !== nextPagePreloadBundle) return;
        if (idx === 0 && nextBundle.diskUrls.has(0) && !nextBundle.ramUrls.has(0)) {
          await primeChunkIntoRam(nextBundle, 0, gen);
        }
      }
    } finally {
      if (pipelineRunningGen === gen) {
        pipelineRunningGen = 0;
      }
    }
  };

  const playChunkAt = async (bundle: PreparedPageBundle, chunkIdx: number, gen: number) => {
    if (gen !== sessionGen || userPaused) return;
    const text = bundle.chunks[chunkIdx];
    if (!text) return;

    const uiSpeed = clampAudiobookSpeed(get().settings.speed);
    const realSpeed = computeRealSpokenSpeed(uiSpeed);
    const hasCached = bundle.ramUrls.has(chunkIdx) || bundle.diskUrls.has(chunkIdx);
    const prosodyPreview = analyzeChunkProsody({
      text,
      prevText: bundle.chunks[chunkIdx - 1],
      nextText: bundle.chunks[chunkIdx + 1],
      lang: bundle.lang,
      baselineSpeed: AUDIOBOOK_BASELINE_SPEED,
      baseSteps: bundle.qualitySteps,
      expressiveMode: get().settings.expressiveMode,
    });

    set({
      sessionActive: true,
      isPlaying: true,
      isSynthesizing: !hasCached,
      currentPage: bundle.page,
      currentChunkIndex: chunkIdx,
      totalChunks: bundle.chunks.length,
      readyChunksCount: bundle.diskUrls.size,
      currentChunkText: prosodyPreview.ttsText,
      currentMood: prosodyPreview.mood,
      detectedLang: bundle.lang,
      estimatedPageSeconds: estimateNarrationSeconds(bundle.chunks.join(' '), realSpeed),
      error: null,
    });
    updateMediaSession(bundle.page, chunkIdx, bundle.chunks.length);
    syncFastMemoryPool(chunkIdx, gen);

    const onChunkCompleted = () => {
      if (gen !== sessionGen || userPaused || !get().isPlaying) return;
      if (chunkIdx + 1 < bundle.chunks.length) {
        void playChunkAt(bundle, chunkIdx + 1, gen);
      } else {
        if (get().sleepTimer === 'end-of-page') {
          get().pause();
          set({ sleepTimer: 'off', sleepRemainingSeconds: null });
          return;
        }
        if (get().settings.autoAdvancePages && activeContext) {
          void promotePreloadedOrAdvancePage(bundle.page + 1, gen);
        } else {
          userPaused = true;
          set({ isPlaying: false, isSynthesizing: false });
          updateMediaSession(bundle.page, chunkIdx, bundle.chunks.length);
        }
      }
    };

    const playableUrl = await synthesizeChunkWithSupertonic(bundle, chunkIdx, gen, 'playback');
    if (gen !== sessionGen || userPaused) return;

    if (playableUrl) {
      const player = getSingleAudioPlayer();
      player.onended = null;
      player.onerror = null;
      player.src = playableUrl;
      // WAV is natively synthesized at 1.15x, so setting playbackRate = uiSpeed yields exact uiSpeed * 1.15!
      player.playbackRate = clampAudiobookSpeed(get().settings.speed);
      player.preservesPitch = true;

      player.onended = () => {
        onChunkCompleted();
      };
      player.onerror = () => {
        if (gen === sessionGen && !userPaused) {
          set({
            isPlaying: false,
            isSynthesizing: false,
            error: 'Erro ao reproduzir áudio sintetizado pelo Supertonic 3.',
          });
        }
      };

      try {
        await player.play();
        if (gen !== sessionGen || userPaused) {
          player.pause();
          return;
        }
        set({
          isSynthesizing: false,
          engineUsed: 'supertonic-3',
          readyChunksCount: bundle.diskUrls.size,
        });
        syncFastMemoryPool(chunkIdx, gen);
        void startBackgroundPipeline(gen);
      } catch (err) {
        if (gen === sessionGen && !userPaused) {
          set({
            isPlaying: false,
            isSynthesizing: false,
            error: err instanceof Error ? err.message : 'Falha ao iniciar áudio.',
          });
        }
      }
      return;
    }

    // Graceful fallback to OS SpeechSynthesis when Supertonic 3 (~138.6 MB) is not downloaded yet
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      set({ isSynthesizing: false, engineUsed: 'web-speech-fallback' });

      const utterance = new SpeechSynthesisUtterance(prosodyPreview.ttsText || text);
      const locale = SPEECH_SYNTHESIS_LOCALE[bundle.lang] ?? 'pt-BR';
      utterance.lang = locale;

      // Mirror expressive mood pacing & pitch even on Web Speech fallback
      const moodScale = prosodyPreview.speed / AUDIOBOOK_BASELINE_SPEED;
      utterance.rate = Math.min(2.2, Math.max(0.6, realSpeed * moodScale));
      const moodPitch: Record<NarrationMood, number> = {
        neutral: 1.0,
        question: 1.09,
        surprise_fear: 1.12,
        suspense_whisper: 0.88,
        humor_joy: 1.08,
        sad_reflective: 0.9,
        dialogue: 1.03,
      };
      utterance.pitch = get().settings.expressiveMode ? moodPitch[prosodyPreview.mood] : 1.0;

      const voices = window.speechSynthesis.getVoices();
      const matchingVoices = voices.filter((v) =>
        v.lang.toLowerCase().startsWith(bundle.lang.toLowerCase()),
      );
      if (matchingVoices.length > 0) {
        utterance.voice = matchingVoices[bundle.sid % matchingVoices.length] ?? matchingVoices[0]!;
      }

      utterance.onend = () => {
        onChunkCompleted();
      };
      utterance.onerror = (ev) => {
        if (ev.error === 'interrupted' || ev.error === 'canceled') return;
        if (gen === sessionGen && !userPaused) {
          set({ isPlaying: false, isSynthesizing: false, error: `Erro de narração: ${ev.error}` });
        }
      };

      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
      return;
    }

    set({
      isPlaying: false,
      isSynthesizing: false,
      error: 'Nenhum motor de voz disponível neste sistema.',
    });
  };

  const promotePreloadedOrAdvancePage = async (startPage: number, gen: number) => {
    const ctx = activeContext;
    if (!ctx || gen !== sessionGen || userPaused) return;

    const oldPage = currentPageBundle?.page ?? null;
    let candidate = startPage;
    let skipped = 0;

    while (candidate <= ctx.totalPages && skipped <= MAX_BLANK_PAGES_SKIP) {
      if (gen !== sessionGen || userPaused) return;

      let nextBundle: PreparedPageBundle | null = null;
      if (
        nextPagePreloadBundle &&
        nextPagePreloadBundle.bookId === ctx.bookId &&
        nextPagePreloadBundle.page === candidate &&
        nextPagePreloadBundle.configSignature === buildConfigSignature(nextPagePreloadBundle.lang)
      ) {
        // Promote preloaded page + 1 directly into active page without re-generating!
        nextBundle = nextPagePreloadBundle;
        nextPagePreloadBundle = null;
      } else {
        if (nextPagePreloadBundle) {
          const staleNext = nextPagePreloadBundle.page;
          clearBundleAllCaches(nextPagePreloadBundle);
          nextPagePreloadBundle = null;
          void window.electronAPI.ttsEvictPageCache(staleNext);
        }
        nextBundle = await preparePageBundle(ctx, candidate);
      }

      if (gen !== sessionGen || userPaused) {
        clearBundleAllCaches(nextBundle);
        return;
      }

      if (nextBundle && nextBundle.chunks.length > 0) {
        clearBundleAllCaches(currentPageBundle);
        if (oldPage !== null && oldPage !== candidate) {
          void window.electronAPI.ttsEvictPageCache(oldPage);
        }
        currentPageBundle = nextBundle;
        // Synchronized 3D Page-Curl in Reader
        ctx.onAdvancePage(candidate);
        void playChunkAt(nextBundle, 0, gen);
        return;
      }

      candidate += 1;
      skipped += 1;
    }

    set({ isPlaying: false, isSynthesizing: false });
  };

  return {
    settings: DEFAULT_AUDIOBOOK_SETTINGS,
    modelStatus: null,
    downloadProgress: null,

    sessionActive: false,
    isPlaying: false,
    isSynthesizing: false,
    sheetOpen: false,

    currentPage: 1,
    currentChunkIndex: 0,
    totalChunks: 0,
    readyChunksCount: 0,
    currentChunkText: '',
    currentMood: 'neutral',
    detectedLang: 'pt',
    estimatedPageSeconds: 0,
    engineUsed: 'web-speech-fallback',
    error: null,

    sleepTimer: 'off',
    sleepRemainingSeconds: null,

    initialize: async () => {
      try {
        const appSettings = await storage.getSettings();
        set({
          settings: {
            ...DEFAULT_AUDIOBOOK_SETTINGS,
            ...(appSettings.audiobook ?? {}),
            // Always start in Fast (5-step) mode on launch per mobile spec
            qualitySteps: DEFAULT_QUALITY_STEPS,
          },
        });
      } catch {
        // keep defaults
      }
      await get().refreshModelStatus();

      if (!progressUnsubscribe) {
        progressUnsubscribe = window.electronAPI.onTtsDownloadProgress((progress) => {
          set({ downloadProgress: progress });
          if (
            progress.status === 'completed' ||
            progress.status === 'cancelled' ||
            progress.status === 'error'
          ) {
            void get().refreshModelStatus();
          }
        });
      }
    },

    refreshModelStatus: async () => {
      try {
        const status = await window.electronAPI.ttsGetStatus();
        set({ modelStatus: status, engineUsed: status.engineKind });
      } catch {
        // ignore
      }
    },

    warmEngine: async () => {
      const status = get().modelStatus;
      if (!status?.installed || !status.nativeAvailable || status.engineLoaded) return;
      try {
        await window.electronAPI.ttsWarmEngine();
        await get().refreshModelStatus();
      } catch {
        // non-fatal warm-up
      }
    },

    downloadModel: async () => {
      set({
        error: null,
        downloadProgress: {
          currentFile: 'tts.json',
          fileIndex: 1,
          totalFiles: 7,
          downloadedBytes: 0,
          totalBytes: SUPERTONIC_TOTAL_BYTES,
          percent: 1,
          status: 'downloading',
        },
      });
      try {
        const res = await window.electronAPI.ttsDownload();
        if (!res.ok && !res.cancelled && res.error) {
          set({
            error: res.error,
            downloadProgress: {
              currentFile: '',
              fileIndex: 0,
              totalFiles: 7,
              downloadedBytes: 0,
              totalBytes: SUPERTONIC_TOTAL_BYTES,
              percent: 0,
              status: 'error',
              error: res.error,
            },
          });
        } else if (res.cancelled) {
          set({ downloadProgress: null });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Erro ao baixar Supertonic 3.';
        set({
          error: msg,
          downloadProgress: {
            currentFile: '',
            fileIndex: 0,
            totalFiles: 7,
            downloadedBytes: 0,
            totalBytes: SUPERTONIC_TOTAL_BYTES,
            percent: 0,
            status: 'error',
            error: msg,
          },
        });
      } finally {
        await get().refreshModelStatus();
      }
    },

    cancelDownload: async () => {
      await window.electronAPI.ttsCancelDownload();
      set({ downloadProgress: null });
      await get().refreshModelStatus();
    },

    deleteModel: async () => {
      get().stopAndClose();
      await window.electronAPI.ttsDeleteModel();
      set({ downloadProgress: null });
      await get().refreshModelStatus();
    },

    setSheetOpen: (sheetOpen) => {
      set({ sheetOpen });
      if (sheetOpen) {
        void get().warmEngine();
      }
    },

    updateSettings: async (partial, options) => {
      const next: AudiobookSettings = {
        ...get().settings,
        ...partial,
      };
      set({ settings: next });
      try {
        const current = await storage.getSettings();
        await storage.saveSettings({ ...current, audiobook: next });
      } catch (err) {
        console.error('Erro ao salvar ajustes de audiolivro:', err);
      }

      const shouldResynth = options?.resynthesize ?? true;
      if (!shouldResynth) return;

      // Changing voice, language, or quality wipes ALL cache (Level 1 + Level 2) immediately
      const wasPlaying = get().isPlaying && !userPaused;
      const nextGen = cancelPendingSynthesisOnly();
      stopPlaybackKeepingCache();

      clearBundleAllCaches(currentPageBundle);
      clearBundleAllCaches(nextPagePreloadBundle);
      nextPagePreloadBundle = null;
      void window.electronAPI.ttsClearCache();

      if (currentPageBundle && activeContext) {
        const resumePage = currentPageBundle.page;
        const resumeIdx = get().currentChunkIndex;
        if (partial.langMode !== undefined) {
          currentPageBundle = await preparePageBundle(activeContext, resumePage);
        } else {
          currentPageBundle.sid = getVoiceSidForLang(currentPageBundle.lang);
          currentPageBundle.qualitySteps = next.qualitySteps;
          currentPageBundle.configSignature = buildConfigSignature(currentPageBundle.lang);
        }
        set({ readyChunksCount: 0 });

        if (wasPlaying && currentPageBundle && !userPaused) {
          const safeIdx = Math.min(resumeIdx, Math.max(0, currentPageBundle.chunks.length - 1));
          void playChunkAt(currentPageBundle, safeIdx, nextGen);
        } else {
          set({ isPlaying: false, isSynthesizing: false });
        }
      }
    },

    setLangMode: async (langMode) => {
      if (get().isSynthesizing) return;
      await get().updateSettings({ langMode }, { resynthesize: true });
    },

    setVoiceSidForLang: async (lang, sid) => {
      if (get().isSynthesizing) return;
      const safeSid = Math.max(0, Math.min(9, Math.round(sid)));
      const nextVoiceByLang = {
        ...get().settings.voiceByLang,
        [lang]: safeSid,
      };
      await get().updateSettings({ voiceByLang: nextVoiceByLang }, { resynthesize: true });
    },

    /** Changes speed instantaneously mid-sentence WITHOUT clearing cache or regenerating */
    setSpeed: async (speed) => {
      const clamped = clampAudiobookSpeed(speed);
      if (singleAudioEl && get().engineUsed === 'supertonic-3') {
        singleAudioEl.playbackRate = clamped;
        singleAudioEl.preservesPitch = true;
      }
      await get().updateSettings({ speed: clamped }, { resynthesize: false });
    },

    setQualitySteps: async (qualitySteps) => {
      if (get().isSynthesizing) return;
      await get().updateSettings({ qualitySteps }, { resynthesize: true });
    },

    setAutoAdvancePages: async (autoAdvancePages) => {
      await get().updateSettings({ autoAdvancePages }, { resynthesize: false });
      if (autoAdvancePages && get().isPlaying && !userPaused) {
        void startBackgroundPipeline(sessionGen);
      }
    },

    setExpressiveMode: async (expressiveMode) => {
      if (get().isSynthesizing) return;
      await get().updateSettings({ expressiveMode }, { resynthesize: true });
    },

    setSleepTimer: (timer) => {
      clearSleepInterval();
      if (timer === 'off') {
        set({ sleepTimer: 'off', sleepRemainingSeconds: null });
        if (get().isPlaying && !userPaused && get().settings.autoAdvancePages) {
          void startBackgroundPipeline(sessionGen);
        }
        return;
      }
      if (timer === 'end-of-page') {
        set({ sleepTimer: 'end-of-page', sleepRemainingSeconds: null });
        return;
      }
      const totalSecs = timer * 60;
      set({ sleepTimer: timer, sleepRemainingSeconds: totalSecs });
      sleepTimerInterval = setInterval(() => {
        const rem = get().sleepRemainingSeconds;
        if (rem === null) {
          clearSleepInterval();
          return;
        }
        if (rem <= 1) {
          clearSleepInterval();
          get().pause();
          set({ sleepTimer: 'off', sleepRemainingSeconds: null });
        } else if (get().isPlaying && !userPaused) {
          set({ sleepRemainingSeconds: rem - 1 });
        }
      }, 1000);
    },

    startForPage: async (ctx, page) => {
      userPaused = false;
      const myGen = cancelPendingSynthesisOnly();
      stopPlaybackKeepingCache();

      const canReuseCurrent =
        activeContext?.bookId === ctx.bookId &&
        currentPageBundle !== null &&
        currentPageBundle.page === page &&
        currentPageBundle.configSignature === buildConfigSignature(currentPageBundle.lang);

      activeContext = ctx;

      if (canReuseCurrent && currentPageBundle) {
        await playChunkAt(currentPageBundle, 0, myGen);
        return;
      }

      clearBundleAllCaches(currentPageBundle);
      clearBundleAllCaches(nextPagePreloadBundle);
      currentPageBundle = null;
      nextPagePreloadBundle = null;
      void window.electronAPI.ttsClearCache();

      set({
        sessionActive: true,
        isPlaying: true,
        isSynthesizing: true,
        currentPage: page,
        currentChunkIndex: 0,
        totalChunks: 0,
        readyChunksCount: 0,
        error: null,
      });

      try {
        if (!get().modelStatus) {
          await get().refreshModelStatus();
          if (myGen !== sessionGen || userPaused) return;
        }

        let candidate = page;
        let skipped = 0;
        let bundle: PreparedPageBundle | null = null;
        while (candidate <= ctx.totalPages && skipped <= MAX_BLANK_PAGES_SKIP) {
          bundle = await preparePageBundle(ctx, candidate);
          if (myGen !== sessionGen || userPaused) {
            clearBundleAllCaches(bundle);
            return;
          }
          if (bundle && bundle.chunks.length > 0) break;
          candidate += 1;
          skipped += 1;
        }

        if (!bundle || bundle.chunks.length === 0) {
          set({
            isPlaying: false,
            isSynthesizing: false,
            error: 'Esta página não possui texto extraível para narração.',
          });
          return;
        }

        currentPageBundle = bundle;
        if (candidate !== page) {
          ctx.onAdvancePage(candidate);
        }
        await playChunkAt(bundle, 0, myGen);
      } catch (err) {
        if (myGen === sessionGen) {
          set({
            isPlaying: false,
            isSynthesizing: false,
            error:
              err instanceof Error
                ? err.message
                : 'Erro ao preparar o texto da página para narração.',
          });
        }
      }
    },

    togglePlayPause: async () => {
      if (get().isSynthesizing || get().isPlaying) {
        get().pause();
        return;
      }
      if (currentPageBundle && activeContext) {
        userPaused = false;
        const myGen = cancelPendingSynthesisOnly();
        await playChunkAt(currentPageBundle, get().currentChunkIndex, myGen);
      }
    },

    /** Hard pause: cancels pending synthesis while KEEPING cached WAVs intact */
    pause: () => {
      userPaused = true;
      cancelPendingSynthesisOnly();
      stopPlaybackKeepingCache();
      set({ isPlaying: false, isSynthesizing: false });
      if (currentPageBundle) {
        updateMediaSession(
          currentPageBundle.page,
          get().currentChunkIndex,
          currentPageBundle.chunks.length,
        );
      }
    },

    /** Destroys session, clears MediaSession, frees RAM and removes ALL temporary WAVs */
    stopAndClose: () => {
      userPaused = true;
      cancelPendingSynthesisOnly();
      clearSleepInterval();
      resetSingleAudioPlayer();
      clearMediaSession();
      clearBundleAllCaches(currentPageBundle);
      clearBundleAllCaches(nextPagePreloadBundle);
      currentPageBundle = null;
      nextPagePreloadBundle = null;
      activeContext = null;
      void window.electronAPI.ttsClearCache();
      set({
        sessionActive: false,
        isPlaying: false,
        isSynthesizing: false,
        sheetOpen: false,
        currentChunkIndex: 0,
        totalChunks: 0,
        readyChunksCount: 0,
        currentChunkText: '',
        currentMood: 'neutral',
        sleepTimer: 'off',
        sleepRemainingSeconds: null,
        error: null,
      });
    },

    nextChunk: async () => {
      if (get().isSynthesizing || !currentPageBundle || !activeContext) return;
      userPaused = false;
      const myGen = cancelPendingSynthesisOnly();
      stopPlaybackKeepingCache();

      const nextIdx = get().currentChunkIndex + 1;
      if (nextIdx < currentPageBundle.chunks.length) {
        await playChunkAt(currentPageBundle, nextIdx, myGen);
      } else if (currentPageBundle.page < activeContext.totalPages) {
        await promotePreloadedOrAdvancePage(currentPageBundle.page + 1, myGen);
      }
    },

    prevChunk: async () => {
      if (get().isSynthesizing || !currentPageBundle || !activeContext) return;
      userPaused = false;
      const myGen = cancelPendingSynthesisOnly();
      stopPlaybackKeepingCache();

      const prevIdx = get().currentChunkIndex - 1;
      if (prevIdx >= 0) {
        await playChunkAt(currentPageBundle, prevIdx, myGen);
      } else if (currentPageBundle.page > 1) {
        const prevPage = currentPageBundle.page - 1;
        const prevBundle = await preparePageBundle(activeContext, prevPage);
        if (myGen !== sessionGen || userPaused) {
          clearBundleAllCaches(prevBundle);
          return;
        }
        if (prevBundle) {
          const oldPage = currentPageBundle.page;
          clearBundleAllCaches(currentPageBundle);
          clearBundleAllCaches(nextPagePreloadBundle);
          nextPagePreloadBundle = null;
          void window.electronAPI.ttsEvictPageCache(oldPage);
          currentPageBundle = prevBundle;
          activeContext.onAdvancePage(prevPage);
          await playChunkAt(prevBundle, 0, myGen);
        }
      }
    },

    jumpToChunk: async (index: number) => {
      if (get().isSynthesizing || !currentPageBundle) return;
      userPaused = false;
      const clamped = Math.max(0, Math.min(currentPageBundle.chunks.length - 1, index));
      const myGen = cancelPendingSynthesisOnly();
      stopPlaybackKeepingCache();
      await playChunkAt(currentPageBundle, clamped, myGen);
    },
  };
});

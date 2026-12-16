import { useEffect } from 'react';
import {
  AnimatedCloudDownloadIcon,
  AnimatedEqualizerBars,
  AnimatedHeadphonesIcon,
  Check,
  Loader2,
  Moon,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Sparkles,
  Trash2,
  X,
  Zap,
} from '@/components/icons';
import {
  AUDIOBOOK_SPEED_PRESETS,
  DEFAULT_VOICE_BY_LANG,
  SUPERTONIC_LANG_LABELS,
  SUPERTONIC_TOTAL_BYTES,
  SUPERTONIC_VOICES_BY_LANG,
} from '@/services/audiobook-voices';
import { useAudiobookStore } from '@/stores/useAudiobookStore';
import { useTranslation } from '@/stores/useI18nStore';
import type { AudiobookLangMode, AudiobookSleepTimer, SupertonicLang } from '@/types';
import type { NarrationMood } from '@/core/audiobook-prosody';
import type { TranslationKey } from '@/i18n/translations';
import './AudiobookSheet.css';

const MOOD_LABEL_KEY: Partial<Record<NarrationMood, TranslationKey>> = {
  question: 'audiobook.mood.question',
  surprise_fear: 'audiobook.mood.surprise',
  suspense_whisper: 'audiobook.mood.suspense',
  humor_joy: 'audiobook.mood.humor',
  sad_reflective: 'audiobook.mood.sad',
  dialogue: 'audiobook.mood.dialogue',
};

interface AudiobookSheetProps {
  bookTitle: string;
  chapterTitle: string;
  onStartFromCurrentPage: () => void;
}

const LANG_OPTIONS: Array<{ id: AudiobookLangMode; label: string }> = [
  { id: 'auto', label: 'Auto' },
  { id: 'pt', label: SUPERTONIC_LANG_LABELS.pt },
  { id: 'en', label: SUPERTONIC_LANG_LABELS.en },
  { id: 'es', label: SUPERTONIC_LANG_LABELS.es },
  { id: 'fr', label: SUPERTONIC_LANG_LABELS.fr },
  { id: 'ko', label: SUPERTONIC_LANG_LABELS.ko },
];

const SLEEP_OPTIONS: Array<{
  id: AudiobookSleepTimer;
  labelKey?: 'audiobook.sleepOff' | 'audiobook.sleepEndOfPage';
  raw?: string;
}> = [
  { id: 'off', labelKey: 'audiobook.sleepOff' },
  { id: 'end-of-page', labelKey: 'audiobook.sleepEndOfPage' },
  { id: 5, raw: '5m' },
  { id: 15, raw: '15m' },
  { id: 30, raw: '30m' },
  { id: 60, raw: '60m' },
];

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatCountdown(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function AudiobookSheet({
  bookTitle,
  chapterTitle,
  onStartFromCurrentPage,
}: AudiobookSheetProps) {
  const { t } = useTranslation();

  const sheetOpen = useAudiobookStore((s) => s.sheetOpen);
  const setSheetOpen = useAudiobookStore((s) => s.setSheetOpen);
  const settings = useAudiobookStore((s) => s.settings);
  const modelStatus = useAudiobookStore((s) => s.modelStatus);
  const downloadProgress = useAudiobookStore((s) => s.downloadProgress);
  const sessionActive = useAudiobookStore((s) => s.sessionActive);
  const isPlaying = useAudiobookStore((s) => s.isPlaying);
  const isSynthesizing = useAudiobookStore((s) => s.isSynthesizing);
  const currentPage = useAudiobookStore((s) => s.currentPage);
  const currentChunkIndex = useAudiobookStore((s) => s.currentChunkIndex);
  const totalChunks = useAudiobookStore((s) => s.totalChunks);
  const currentChunkText = useAudiobookStore((s) => s.currentChunkText);
  const currentMood = useAudiobookStore((s) => s.currentMood);
  const detectedLang = useAudiobookStore((s) => s.detectedLang);
  const sleepTimer = useAudiobookStore((s) => s.sleepTimer);
  const sleepRemainingSeconds = useAudiobookStore((s) => s.sleepRemainingSeconds);
  const error = useAudiobookStore((s) => s.error);

  const refreshModelStatus = useAudiobookStore((s) => s.refreshModelStatus);
  const warmEngine = useAudiobookStore((s) => s.warmEngine);
  const downloadModel = useAudiobookStore((s) => s.downloadModel);
  const cancelDownload = useAudiobookStore((s) => s.cancelDownload);
  const deleteModel = useAudiobookStore((s) => s.deleteModel);
  const setLangMode = useAudiobookStore((s) => s.setLangMode);
  const setVoiceSidForLang = useAudiobookStore((s) => s.setVoiceSidForLang);
  const setSpeed = useAudiobookStore((s) => s.setSpeed);
  const setQualitySteps = useAudiobookStore((s) => s.setQualitySteps);
  const setAutoAdvancePages = useAudiobookStore((s) => s.setAutoAdvancePages);
  const setExpressiveMode = useAudiobookStore((s) => s.setExpressiveMode);
  const setSleepTimer = useAudiobookStore((s) => s.setSleepTimer);
  const togglePlayPause = useAudiobookStore((s) => s.togglePlayPause);
  const prevChunk = useAudiobookStore((s) => s.prevChunk);
  const nextChunk = useAudiobookStore((s) => s.nextChunk);

  useEffect(() => {
    if (sheetOpen) {
      void refreshModelStatus().then(() => warmEngine());
    }
  }, [sheetOpen, refreshModelStatus, warmEngine]);

  if (!sheetOpen) return null;

  const activeVoiceLang: SupertonicLang =
    settings.langMode === 'auto' ? detectedLang : settings.langMode;
  const curatedVoices = SUPERTONIC_VOICES_BY_LANG[activeVoiceLang] ?? SUPERTONIC_VOICES_BY_LANG.pt;
  const activeVoiceSid =
    settings.voiceByLang[activeVoiceLang] ?? DEFAULT_VOICE_BY_LANG[activeVoiceLang] ?? 4;

  const isInstalled = Boolean(modelStatus?.installed);
  const isDownloading = Boolean(
    modelStatus?.downloading || downloadProgress?.status === 'downloading',
  );
  const dlPercent = Math.max(0, Math.min(100, Math.round(downloadProgress?.percent ?? 0)));
  const dlTotal = Math.max(1, downloadProgress?.totalBytes ?? SUPERTONIC_TOTAL_BYTES);
  const dlDone = Math.min(Math.max(0, downloadProgress?.downloadedBytes ?? 0), dlTotal);

  return (
    <div
      className="audiobook-sheet-backdrop"
      onClick={() => setSheetOpen(false)}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="audiobook-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={t('audiobook.title')}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="audiobook-sheet-header">
          <div className="audiobook-sheet-title-wrap">
            <span className="audiobook-sheet-badge-icon">
              {isPlaying ? (
                <AnimatedEqualizerBars active height={15} barWidth={2.5} gap={2} />
              ) : (
                <AnimatedHeadphonesIcon size={16} active={sessionActive} />
              )}
            </span>
            <div className="min-w-0">
              <h3 className="truncate">{t('audiobook.title')}</h3>
              <p className="audiobook-sheet-subtitle truncate">
                {chapterTitle || bookTitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => setSheetOpen(false)}
            title={t('common.close')}
          >
            <X size={17} />
          </button>
        </header>

        <div className="audiobook-sheet-body">
          {/* Card de download sob demanda do Supertonic 3 (~138.6 MB) quando ainda não baixado */}
          {(!isInstalled || isDownloading) && (
            <div className={`audiobook-model-card ${isDownloading ? 'downloading' : ''}`}>
              <div className="audiobook-model-head">
                <Sparkles size={14} style={{ color: 'var(--primary)' }} />
                <strong>Supertonic 3 Int8</strong>
                {isDownloading ? (
                  <span className="audiobook-tier-pct-pill" aria-live="polite">
                    {dlPercent}%
                  </span>
                ) : (
                  <span className="audiobook-model-pill pending">
                    ~{formatMb(SUPERTONIC_TOTAL_BYTES)}
                  </span>
                )}
              </div>

              {isDownloading ? (
                <div className="audiobook-tier-dl-box">
                  <div
                    className="audiobook-dl-track"
                    role="progressbar"
                    aria-label={t('audiobook.downloading')}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={dlPercent}
                  >
                    <div
                      className="audiobook-dl-fill"
                      style={{ width: `${Math.max(2, dlPercent)}%` }}
                    />
                  </div>
                  <div className="audiobook-tier-dl-footer">
                    <span className="audiobook-tier-dl-bytes truncate">
                      {downloadProgress?.fileIndex && downloadProgress?.totalFiles
                        ? `${downloadProgress.fileIndex}/${downloadProgress.totalFiles} · `
                        : ''}
                      {formatMb(dlDone)} / {formatMb(dlTotal)}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => void cancelDownload()}
                    >
                      {t('common.cancel')}
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <p className="audiobook-model-desc">{t('audiobook.modelDownloadDesc')}</p>
                  <div className="audiobook-model-actions">
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => void downloadModel()}
                    >
                      <AnimatedCloudDownloadIcon size={14} bobbing />
                      {t('audiobook.downloadModel')} (~{formatMb(SUPERTONIC_TOTAL_BYTES)})
                    </button>
                  </div>
                </>
              )}
            </div>
          )}

          {/* Controles Principais de Reprodução */}
          <div className="audiobook-player-card">
            {currentChunkText ? (
              <p className="audiobook-chunk-preview">“{currentChunkText}”</p>
            ) : (
              <p className="audiobook-chunk-preview muted">{t('audiobook.readyToRead')}</p>
            )}

            <div className="audiobook-transport">
              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={() => void prevChunk()}
                disabled={!sessionActive || isSynthesizing}
                aria-label={t('audiobook.prevChunk')}
              >
                <SkipBack size={18} />
              </button>

              <button
                type="button"
                className="audiobook-main-play-btn"
                onClick={() => {
                  if (isSynthesizing || isPlaying) {
                    void togglePlayPause();
                  } else if (!sessionActive) {
                    onStartFromCurrentPage();
                  } else {
                    void togglePlayPause();
                  }
                }}
                title={
                  isSynthesizing
                    ? `${t('audiobook.synthesizing')} (${t('common.cancel')})`
                    : isPlaying
                      ? t('audiobook.pause')
                      : t('audiobook.play')
                }
                aria-label={isSynthesizing || isPlaying ? t('audiobook.pause') : t('audiobook.play')}
              >
                {isSynthesizing ? (
                  <Loader2 size={22} className="spin-icon" />
                ) : isPlaying ? (
                  <Pause size={22} />
                ) : (
                  <Play size={22} />
                )}
              </button>

              <button
                type="button"
                className="btn btn-secondary btn-icon"
                onClick={() => void nextChunk()}
                disabled={!sessionActive || isSynthesizing}
                aria-label={t('audiobook.nextChunk')}
              >
                <SkipForward size={18} />
              </button>
            </div>

            {sessionActive && (
              <div className="audiobook-status-line">
                <span>
                  {isSynthesizing
                    ? t('audiobook.synthesizing')
                    : `${t('common.page')} ${currentPage} · ${t('audiobook.chunkProgress', {
                        current: Math.min(currentChunkIndex + 1, Math.max(1, totalChunks)),
                        total: Math.max(1, totalChunks),
                      })}`}
                </span>
                {settings.expressiveMode && MOOD_LABEL_KEY[currentMood] && (
                  <span className={`audiobook-mood-pill mood-${currentMood}`}>
                    {t(MOOD_LABEL_KEY[currentMood]!)}
                  </span>
                )}
                {sleepRemainingSeconds !== null && (
                  <span className="audiobook-sleep-pill">
                    <Moon size={11} /> {formatCountdown(sleepRemainingSeconds)}
                  </span>
                )}
              </div>
            )}
          </div>

          {error && <div className="audiobook-error-banner">{error}</div>}

          {/* Velocidade instantânea (WAV nasce em 1.15x, muda no meio da frase sem regerar) */}
          <div className="audiobook-section">
            <span className="audiobook-section-label">{t('audiobook.speed')}</span>
            <div className="audiobook-chip-row">
              {AUDIOBOOK_SPEED_PRESETS.map((spd) => (
                <button
                  key={spd}
                  type="button"
                  className={`audiobook-chip ${settings.speed === spd ? 'active' : ''}`}
                  onClick={() => void setSpeed(spd)}
                >
                  {spd}×
                </button>
              ))}
            </div>
          </div>

          {/* 4 Vozes curadas por idioma + seletor compacto de idioma */}
          <div className="audiobook-section">
            <div className="audiobook-section-head">
              <span className="audiobook-section-label">
                {t('audiobook.languageAndVoice')} ({SUPERTONIC_LANG_LABELS[activeVoiceLang]})
              </span>
              <select
                className="audiobook-lang-select"
                value={settings.langMode}
                disabled={isSynthesizing}
                onChange={(e) => void setLangMode(e.target.value as AudiobookLangMode)}
                aria-label={t('audiobook.languageAndVoice')}
              >
                {LANG_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="audiobook-voices-grid">
              {curatedVoices.map((v) => {
                const active = activeVoiceSid === v.sid;
                return (
                  <button
                    key={`${activeVoiceLang}-${v.sid}`}
                    type="button"
                    disabled={isSynthesizing}
                    className={`audiobook-voice-card ${active ? 'active' : ''}`}
                    onClick={() => void setVoiceSidForLang(activeVoiceLang, v.sid)}
                  >
                    <span className="audiobook-voice-name">
                      {v.name}{' '}
                      <span className="audiobook-voice-gender">({v.code})</span>
                    </span>
                    {v.recommended && (
                      <span className="audiobook-voice-rec">{t('audiobook.recommended')}</span>
                    )}
                    {active && <Check size={13} className="audiobook-voice-check" />}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Qualidade (Rápido 5 / Estúdio 8) & Entonação Expressiva & Virar Página */}
          <div className="audiobook-section audiobook-row-split">
            <div className="audiobook-half">
              <span className="audiobook-section-label">{t('audiobook.quality')}</span>
              <div className="audiobook-chip-row">
                <button
                  type="button"
                  disabled={isSynthesizing}
                  className={`audiobook-chip ${settings.qualitySteps === 5 ? 'active' : ''}`}
                  onClick={() => void setQualitySteps(5)}
                >
                  <Zap size={12} /> {t('audiobook.qualityFast')}
                </button>
                <button
                  type="button"
                  disabled={isSynthesizing}
                  className={`audiobook-chip ${settings.qualitySteps === 8 ? 'active' : ''}`}
                  onClick={() => void setQualitySteps(8)}
                >
                  <Sparkles size={12} /> {t('audiobook.qualityHigh')}
                </button>
              </div>
            </div>

            <div className="audiobook-half">
              <span className="audiobook-section-label">{t('audiobook.expressive')}</span>
              <button
                type="button"
                disabled={isSynthesizing}
                className={`audiobook-toggle-btn ${settings.expressiveMode ? 'active' : ''}`}
                onClick={() => void setExpressiveMode(!settings.expressiveMode)}
              >
                <span>
                  {settings.expressiveMode
                    ? t('audiobook.autoAdvanceOn')
                    : t('audiobook.autoAdvanceOff')}
                </span>
              </button>
            </div>
          </div>

          <div className="audiobook-section audiobook-inline-toggle">
            <span className="audiobook-section-label">{t('audiobook.autoAdvance')}</span>
            <button
              type="button"
              className={`audiobook-toggle-btn compact ${settings.autoAdvancePages ? 'active' : ''}`}
              onClick={() => void setAutoAdvancePages(!settings.autoAdvancePages)}
            >
              <span>
                {settings.autoAdvancePages
                  ? t('audiobook.autoAdvanceOn')
                  : t('audiobook.autoAdvanceOff')}
              </span>
            </button>
          </div>

          {/* Timer para dormir */}
          <div className="audiobook-section">
            <span className="audiobook-section-label">
              <Moon size={12} /> {t('audiobook.sleepTimer')}
            </span>
            <div className="audiobook-chip-row">
              {SLEEP_OPTIONS.map((opt) => (
                <button
                  key={String(opt.id)}
                  type="button"
                  className={`audiobook-chip ${sleepTimer === opt.id ? 'active' : ''}`}
                  onClick={() => setSleepTimer(opt.id)}
                >
                  {opt.raw ?? t(opt.labelKey!)}
                </button>
              ))}
            </div>
          </div>

          {/* Rodapé compacto do motor quando já instalado */}
          {isInstalled && !isDownloading && (
            <div className="audiobook-installed-footer">
              <span className="audiobook-installed-meta">
                <Sparkles size={13} style={{ color: 'var(--success)' }} />
                Supertonic 3 Int8 · {formatMb(modelStatus?.installedBytes || SUPERTONIC_TOTAL_BYTES)}
              </span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => void deleteModel()}
                title={t('audiobook.deleteModel')}
              >
                <Trash2 size={13} />
                {t('audiobook.deleteModel')}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

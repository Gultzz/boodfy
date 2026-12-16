import {
  AnimatedEqualizerBars,
  AnimatedHeadphonesIcon,
  ChevronUp,
  Loader2,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  X,
} from '@/components/icons';
import { useAudiobookStore } from '@/stores/useAudiobookStore';
import { useTranslation } from '@/stores/useI18nStore';
import './AudiobookMiniBar.css';

interface AudiobookMiniBarProps {
  /** Exact height of active bottom dock (0 when HUD hidden in focus mode) */
  bottomOffsetPx: number;
  /** Automatically collapses when ReaderToolsPopup is open to prevent any overlap */
  collapsedByPopup: boolean;
}

export function AudiobookMiniBar({ bottomOffsetPx, collapsedByPopup }: AudiobookMiniBarProps) {
  const { t } = useTranslation();
  const sessionActive = useAudiobookStore((s) => s.sessionActive);
  const isPlaying = useAudiobookStore((s) => s.isPlaying);
  const isSynthesizing = useAudiobookStore((s) => s.isSynthesizing);
  const currentPage = useAudiobookStore((s) => s.currentPage);
  const currentChunkIndex = useAudiobookStore((s) => s.currentChunkIndex);
  const totalChunks = useAudiobookStore((s) => s.totalChunks);
  const speed = useAudiobookStore((s) => s.settings.speed);
  const togglePlayPause = useAudiobookStore((s) => s.togglePlayPause);
  const prevChunk = useAudiobookStore((s) => s.prevChunk);
  const nextChunk = useAudiobookStore((s) => s.nextChunk);
  const setSheetOpen = useAudiobookStore((s) => s.setSheetOpen);
  const stopAndClose = useAudiobookStore((s) => s.stopAndClose);

  if (!sessionActive) return null;

  const targetBottom = bottomOffsetPx > 0 ? bottomOffsetPx + 8 : 14;

  return (
    <div
      className={`audiobook-mini-bar ${collapsedByPopup ? 'is-collapsed' : ''}`}
      style={{
        transform: `translate3d(-50%, ${-targetBottom}px, 0)`,
      }}
      role="region"
      aria-label={t('audiobook.title')}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="audiobook-mini-info"
        onClick={() => setSheetOpen(true)}
        title={t('audiobook.openControls')}
      >
        <span className={`audiobook-mini-icon ${isPlaying ? 'is-playing' : ''}`}>
          {isPlaying ? (
            <AnimatedEqualizerBars active height={14} barWidth={2.5} gap={2} />
          ) : (
            <AnimatedHeadphonesIcon size={15} active={false} />
          )}
        </span>
        <div className="audiobook-mini-meta">
          <span className="audiobook-mini-title">
            {t('common.page')} {currentPage} ·{' '}
            {t('audiobook.chunkProgress', {
              current: Math.min(currentChunkIndex + 1, Math.max(1, totalChunks)),
              total: Math.max(1, totalChunks),
            })}
          </span>
          <span className="audiobook-mini-sub">
            {speed.toFixed(speed % 1 === 0 ? 1 : 2).replace(/0$/, '')}× ·{' '}
            {isSynthesizing
              ? t('audiobook.synthesizing')
              : isPlaying
                ? t('audiobook.playing')
                : t('audiobook.paused')}
          </span>
        </div>
        <ChevronUp size={15} className="audiobook-mini-chevron" />
      </button>

      <div className="audiobook-mini-controls">
        <button
          type="button"
          className="audiobook-mini-btn"
          onClick={() => void prevChunk()}
          disabled={isSynthesizing}
          title={t('audiobook.prevChunk')}
          aria-label={t('audiobook.prevChunk')}
        >
          <SkipBack size={15} />
        </button>

        <button
          type="button"
          className="audiobook-mini-play-btn"
          onClick={() => void togglePlayPause()}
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
            <Loader2 size={15} className="spin-icon" />
          ) : isPlaying ? (
            <Pause size={15} />
          ) : (
            <Play size={15} />
          )}
        </button>

        <button
          type="button"
          className="audiobook-mini-btn"
          onClick={() => void nextChunk()}
          disabled={isSynthesizing}
          title={t('audiobook.nextChunk')}
          aria-label={t('audiobook.nextChunk')}
        >
          <SkipForward size={15} />
        </button>

        <button
          type="button"
          className="audiobook-mini-btn"
          onClick={stopAndClose}
          title={t('common.close')}
          aria-label={t('common.close')}
        >
          <X size={15} />
        </button>
      </div>
    </div>
  );
}

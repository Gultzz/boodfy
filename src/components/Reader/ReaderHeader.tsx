import {
  AnimatedEqualizerBars,
  AnimatedHeadphonesIcon,
  ArrowLeft,
} from '@/components/icons';
import { useTranslation } from '@/stores/useI18nStore';

interface ReaderHeaderProps {
  title: string;
  chapterTitle: string | null;
  hidden: boolean;
  audiobookActive: boolean;
  audiobookPlaying: boolean;
  onBack: () => void;
  onOpenAudiobook: () => void;
}

/**
 * Header minimalista fiel ao Boodfy:
 * Contém SOMENTE Voltar, Título do livro + subtítulo do capítulo atual e Ouvir áudio.
 */
export function ReaderHeader({
  title,
  chapterTitle,
  hidden,
  audiobookActive,
  audiobookPlaying,
  onBack,
  onOpenAudiobook,
}: ReaderHeaderProps) {
  const { t } = useTranslation();

  return (
    <header
      className={`reader-header-minimal ${hidden ? 'is-hidden' : ''}`}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="reader-header-left">
        <button
          type="button"
          className="reader-header-btn"
          onClick={onBack}
          title={t('reader.backToLibrary')}
          aria-label={t('reader.backToLibrary')}
        >
          <ArrowLeft size={18} />
        </button>
      </div>

      <div className="reader-header-titles">
        <span className="reader-header-book truncate" title={title}>
          {title}
        </span>
        {chapterTitle && (
          <span className="reader-header-chapter truncate" title={chapterTitle}>
            {chapterTitle}
          </span>
        )}
      </div>

      <div className="reader-header-right">
        <button
          type="button"
          className={`reader-audio-pill ${audiobookActive ? 'is-active' : ''} ${
            audiobookPlaying ? 'is-playing' : ''
          }`}
          onClick={onOpenAudiobook}
          title={t('audiobook.listen')}
          aria-label={t('audiobook.listen')}
          aria-pressed={audiobookActive}
        >
          {audiobookPlaying ? (
            <AnimatedEqualizerBars active height={14} barWidth={2.5} gap={2} />
          ) : (
            <AnimatedHeadphonesIcon size={17} active={audiobookActive} />
          )}
          <span className="reader-audio-pill-label">{t('audiobook.listen')}</span>
        </button>
      </div>
    </header>
  );
}

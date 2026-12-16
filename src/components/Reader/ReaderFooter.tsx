import { useEffect, useRef, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  GraduationCap,
  ListTree,
  SlidersHorizontal,
} from '@/components/icons';
import { useTranslation } from '@/stores/useI18nStore';

interface ReaderFooterProps {
  pages: number[];
  totalPages: number;
  hidden: boolean;
  hasPageIndicators: boolean;
  outlineOpen: boolean;
  studyOpen: boolean;
  optionsOpen: boolean;
  onPrevPage: () => void;
  onNextPage: () => void;
  onGoToPage: (page: number) => void;
  onSliderActiveChange?: (dragging: boolean) => void;
  onToggleOutline: () => void;
  onToggleStudy: () => void;
  onToggleOptions: () => void;
  onHeightChange?: (height: number) => void;
}

/**
 * Dock inferior flutuante centralizado (maxWidth 460px):
 * - Linha 1: Página X de Y · Z%
 * - Linha 2: [<] + Slider contínuo com preview imediato + [>]
 * - Linha 3: APENAS 3 botões principais (Capítulos, Estudar, Opções)
 * + Fita ultrafina de progresso contínua na borda inferior mesmo com HUD oculto.
 */
export function ReaderFooter({
  pages,
  totalPages,
  hidden,
  hasPageIndicators,
  outlineOpen,
  studyOpen,
  optionsOpen,
  onPrevPage,
  onNextPage,
  onGoToPage,
  onSliderActiveChange,
  onToggleOutline,
  onToggleStudy,
  onToggleOptions,
  onHeightChange,
}: ReaderFooterProps) {
  const { t } = useTranslation();
  const dockRef = useRef<HTMLDivElement>(null);

  const first = pages[0] ?? 1;
  const last = pages[pages.length - 1] ?? first;
  const [previewPage, setPreviewPage] = useState<number | null>(null);

  const displayPage = previewPage ?? first;
  const pageLabel =
    previewPage !== null
      ? String(previewPage)
      : pages.length > 1
        ? `${first}–${last}`
        : String(first);
  const atStart = first <= 1;
  const atEnd = last >= totalPages;
  const exactProgress =
    totalPages > 0 ? Math.max(0, Math.min(1, displayPage / totalPages)) : 0;
  const percent = Math.round(exactProgress * 100);

  useEffect(() => {
    const el = dockRef.current;
    if (!el || !onHeightChange) return;
    const emit = () => onHeightChange(hidden ? 0 : el.offsetHeight);
    emit();
    const ro = new ResizeObserver(emit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [hidden, onHeightChange]);

  const commitSlider = () => {
    onSliderActiveChange?.(false);
    if (previewPage !== null) {
      const target = previewPage;
      setPreviewPage(null);
      if (target !== first) {
        onGoToPage(target);
      }
    }
  };

  return (
    <>
      {/* Fita ultrafina de progresso contínua mesmo no modo foco */}
      <div className="reader-bottom-progress-ribbon" aria-hidden="true">
        <div
          className="reader-bottom-progress-ribbon-fill"
          style={{ transform: `scaleX(${exactProgress})` }}
        />
      </div>

      <footer
        ref={dockRef}
        className={`reader-floating-dock ${hidden ? 'is-hidden' : ''}`}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Linha 1: Página X de Y · Z% */}
        <div className="dock-meta-row">
          <span className="dock-page-text">
            {t('common.page')} <strong>{pageLabel}</strong> {t('common.of')} {totalPages || '—'}
          </span>
          <span className="dock-percent-text">{percent}%</span>
        </div>

        {/* Linha 2: [<] + Slider contínuo + [>] */}
        <div className="dock-slider-row">
          <button
            type="button"
            className="dock-arrow-btn"
            onClick={onPrevPage}
            disabled={atStart}
            title="←"
            aria-label={t('reader.prevPage')}
          >
            <ChevronLeft size={18} />
          </button>

          {totalPages > 1 ? (
            <input
              type="range"
              className="reader-page-slider"
              min={1}
              max={totalPages}
              value={displayPage}
              onPointerDown={() => onSliderActiveChange?.(true)}
              onChange={(e) => setPreviewPage(Number(e.target.value))}
              onPointerUp={commitSlider}
              onBlur={commitSlider}
              onKeyUp={(e) => {
                if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                  commitSlider();
                }
              }}
              aria-label={`${t('common.page')} ${displayPage} ${t('common.of')} ${totalPages}`}
            />
          ) : (
            <div className="dock-slider-placeholder" />
          )}

          <button
            type="button"
            className="dock-arrow-btn"
            onClick={onNextPage}
            disabled={atEnd}
            title="→"
            aria-label={t('reader.nextPage')}
          >
            <ChevronRight size={18} />
          </button>
        </div>

        {/* Linha 3: APENAS 3 botões principais */}
        <div className="dock-actions-row">
          <button
            type="button"
            className={`dock-main-btn ${outlineOpen ? 'active' : ''}`}
            onClick={onToggleOutline}
            aria-pressed={outlineOpen}
          >
            <ListTree size={16} />
            <span>{t('reader.outline')}</span>
          </button>

          <button
            type="button"
            className={`dock-main-btn ${studyOpen ? 'active' : ''}`}
            onClick={onToggleStudy}
            aria-pressed={studyOpen}
          >
            <GraduationCap size={16} />
            <span>{t('nav.study')}</span>
          </button>

          <button
            type="button"
            className={`dock-main-btn ${optionsOpen ? 'active' : ''}`}
            onClick={onToggleOptions}
            aria-pressed={optionsOpen}
          >
            <span className="dock-options-icon-wrap">
              <SlidersHorizontal size={16} />
              {hasPageIndicators && <span className="dock-indicator-dot" aria-hidden="true" />}
            </span>
            <span>{t('reader.options')}</span>
          </button>
        </div>
      </footer>
    </>
  );
}

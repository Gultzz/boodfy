import {
  AlignLeft,
  AnimatedBookmarkIcon,
  AnimatedHighlighterIcon,
  BookOpen,
  Eye,
  EyeOff,
  FileText,
  Maximize,
  Minimize,
  NotebookPen,
  PenTool,
  Sidebar,
  Type,
} from '@/components/icons';
import { useTranslation } from '@/stores/useI18nStore';
import type { ReaderViewMode } from '@/types';
import './ReaderToolsPopup.css';

interface ReaderToolsPopupProps {
  isOpen: boolean;
  viewMode: ReaderViewMode;
  strokeCountOnPage: number;
  totalBookStrokes: number;
  drawingsVisible: boolean;
  notebookCount: number;
  isCurrentPageBookmarked: boolean;
  doublePage: boolean;
  showThumbnails: boolean;
  isFullscreen: boolean;
  onClose: () => void;
  onStartDrawing: () => void;
  onStartHighlighter: () => void;
  onOpenNotebook: () => void;
  onOpenAppearance: () => void;
  onOpenBookmarks: () => void;
  onChangeViewMode: (mode: ReaderViewMode) => void;
  onToggleDrawingsVisible: () => void;
  onToggleDoublePage: () => void;
  onToggleThumbnails: () => void;
  onToggleFullscreen: () => void;
}

export function ReaderToolsPopup({
  isOpen,
  viewMode,
  strokeCountOnPage,
  totalBookStrokes,
  drawingsVisible,
  notebookCount,
  isCurrentPageBookmarked,
  doublePage,
  showThumbnails,
  isFullscreen,
  onClose,
  onStartDrawing,
  onStartHighlighter,
  onOpenNotebook,
  onOpenAppearance,
  onOpenBookmarks,
  onChangeViewMode,
  onToggleDrawingsVisible,
  onToggleDoublePage,
  onToggleThumbnails,
  onToggleFullscreen,
}: ReaderToolsPopupProps) {
  const { t } = useTranslation();

  if (!isOpen) return null;

  return (
    <>
      <div
        className="reader-tools-scrim"
        onClick={onClose}
        onPointerDown={(e) => e.stopPropagation()}
      />
      <div
        className="reader-tools-popup"
        role="dialog"
        aria-label={t('reader.options')}
        onPointerDown={(e) => e.stopPropagation()}
      >
        {/* Destaque largura total: Escrever na página */}
        <button
          type="button"
          className="tools-featured-btn"
          onClick={() => {
            onClose();
            onStartDrawing();
          }}
        >
          <span className="tools-featured-icon">
            <PenTool size={17} />
          </span>
          <div className="tools-featured-text">
            <strong>{t('drawing.writeOnPage')}</strong>
            <span>{t('drawing.writeOnPageDesc')}</span>
          </div>
          {strokeCountOnPage > 0 && (
            <span className="tools-pill-badge">{strokeCountOnPage}</span>
          )}
        </button>

        {/* Grade 2x2 simétrica */}
        <div className="tools-grid-2x2">
          <button
            type="button"
            className="tools-grid-card"
            onClick={() => {
              onClose();
              onStartHighlighter();
            }}
          >
            <AnimatedHighlighterIcon size={17} active={false} className="tools-card-icon amber" />
            <span>{t('reader.highlightText')}</span>
          </button>

          <button
            type="button"
            className="tools-grid-card"
            onClick={() => {
              onClose();
              onOpenNotebook();
            }}
          >
            <NotebookPen size={17} className="tools-card-icon indigo" />
            <span>{t('reader.notebook')}</span>
            {notebookCount > 0 && <span className="tools-corner-badge">{notebookCount}</span>}
          </button>

          <button
            type="button"
            className="tools-grid-card"
            onClick={() => {
              onClose();
              onOpenAppearance();
            }}
          >
            <Type size={17} className="tools-card-icon emerald" />
            <span>{t('reader.appearance')}</span>
          </button>

          <button
            type="button"
            className={`tools-grid-card ${isCurrentPageBookmarked ? 'is-bookmarked' : ''}`}
            onClick={() => {
              onClose();
              onOpenBookmarks();
            }}
          >
            <AnimatedBookmarkIcon
              size={17}
              bookmarked={isCurrentPageBookmarked}
              className="tools-card-icon rose"
            />
            <span>{t('reader.bookmarks')}</span>
          </button>
        </div>

        {/* Seletor segmentado deslizante: PDF Original | Texto Fluido */}
        <div className="tools-mode-segmented" role="radiogroup" aria-label={t('reader.readingMode')}>
          <div
            className="tools-mode-thumb"
            style={{
              transform: viewMode === 'fluid' ? 'translateX(100%)' : 'translateX(0%)',
            }}
            aria-hidden="true"
          />
          <button
            type="button"
            role="radio"
            aria-checked={viewMode === 'pdf'}
            className={`tools-mode-btn ${viewMode === 'pdf' ? 'active' : ''}`}
            onClick={() => onChangeViewMode('pdf')}
          >
            <FileText size={14} />
            <span>{t('reader.modePdf')}</span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={viewMode === 'fluid'}
            className={`tools-mode-btn ${viewMode === 'fluid' ? 'active' : ''}`}
            onClick={() => onChangeViewMode('fluid')}
          >
            <AlignLeft size={14} />
            <span>{t('reader.modeFluid')}</span>
          </button>
        </div>

        {/* Toggle rápido de visibilidade da tinta (exibido quando existem desenhos no livro) */}
        {totalBookStrokes > 0 && (
          <button
            type="button"
            className={`tools-ink-toggle ${drawingsVisible ? 'visible' : 'hidden'}`}
            onClick={onToggleDrawingsVisible}
          >
            {drawingsVisible ? <Eye size={15} /> : <EyeOff size={15} />}
            <span>
              {drawingsVisible ? t('drawing.inkVisible') : t('drawing.inkHidden')}
            </span>
          </button>
        )}

        {/* Utilitários Desktop discretos (preserva 100% das funções existentes no Electron) */}
        <div className="tools-desktop-strip">
          <button
            type="button"
            className={`tools-desktop-chip ${showThumbnails ? 'active' : ''}`}
            onClick={() => {
              onClose();
              onToggleThumbnails();
            }}
          >
            <Sidebar size={13} />
            <span>{t('reader.thumbnails')}</span>
          </button>

          {viewMode === 'pdf' && (
            <button
              type="button"
              className={`tools-desktop-chip ${doublePage ? 'active' : ''}`}
              onClick={() => {
                onClose();
                onToggleDoublePage();
              }}
            >
              <BookOpen size={13} />
              <span>{t('reader.doublePage')}</span>
            </button>
          )}

          <button
            type="button"
            className={`tools-desktop-chip ${isFullscreen ? 'active' : ''}`}
            onClick={() => {
              onClose();
              onToggleFullscreen();
            }}
          >
            {isFullscreen ? <Minimize size={13} /> : <Maximize size={13} />}
            <span>{t('reader.fullscreen')}</span>
          </button>
        </div>
      </div>
    </>
  );
}

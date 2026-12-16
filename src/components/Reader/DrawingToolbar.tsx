import { useEffect, useRef } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Eraser,
  Hand,
  Highlighter,
  PenTool,
  Redo2,
  RotateCcw,
  Trash2,
  Undo2,
} from '@/components/icons';
import {
  DRAWING_COLOR_ORDER,
  DRAWING_COLOR_SWATCHES,
  DRAWING_WIDTH_ORDER,
} from '@/core/drawing-geometry';
import { useDrawingsStore } from '@/stores/useDrawingsStore';
import { useThemeStore } from '@/stores/useThemeStore';
import { useTranslation } from '@/stores/useI18nStore';
import type { DrawingTool, DrawingWidthPreset } from '@/types';
import './DrawingToolbar.css';

interface DrawingToolbarProps {
  bookId: string;
  currentPage: number;
  totalPages: number;
  sourceMode: 'pdf' | 'reflow';
  zoomScale: number;
  strokeCountOnPage: number;
  onPrevPage: () => void;
  onNextPage: () => void;
  onResetZoom: () => void;
  onDone: () => void;
  onHeightChange?: (height: number) => void;
}

const WIDTH_DOT_PX: Record<DrawingWidthPreset, number> = {
  thin: 6,
  medium: 10,
  thick: 15,
};

export function DrawingToolbar({
  bookId,
  currentPage,
  totalPages,
  sourceMode,
  zoomScale,
  strokeCountOnPage,
  onPrevPage,
  onNextPage,
  onResetZoom,
  onDone,
  onHeightChange,
}: DrawingToolbarProps) {
  const { t } = useTranslation();
  const resolvedTheme = useThemeStore((s) => s.resolvedTheme);
  const tool = useDrawingsStore((s) => s.tool);
  const panMode = useDrawingsStore((s) => s.panMode);
  const color = useDrawingsStore((s) => s.color);
  const widthPreset = useDrawingsStore((s) => s.widthPreset);
  const setTool = useDrawingsStore((s) => s.setTool);
  const setPanMode = useDrawingsStore((s) => s.setPanMode);
  const togglePanMode = useDrawingsStore((s) => s.togglePanMode);
  const setColor = useDrawingsStore((s) => s.setColor);
  const setWidthPreset = useDrawingsStore((s) => s.setWidthPreset);
  const undoPage = useDrawingsStore((s) => s.undoPage);
  const redoPage = useDrawingsStore((s) => s.redoPage);
  const clearPage = useDrawingsStore((s) => s.clearPage);
  const canUndo = useDrawingsStore((s) => s.canUndo(bookId, currentPage, sourceMode));
  const canRedo = useDrawingsStore((s) => s.canRedo(bookId, currentPage, sourceMode));

  const dockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = dockRef.current;
    if (!el || !onHeightChange) return;
    const emit = () => onHeightChange(el.offsetHeight);
    emit();
    const ro = new ResizeObserver(emit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onHeightChange]);

  const isZoomed = zoomScale > 1.03;
  const zoomPercent = Math.round(zoomScale * 100);
  const isDarkUi = resolvedTheme === 'dark';

  const tools: { id: DrawingTool; label: string; icon: React.ReactNode }[] = [
    { id: 'pen', label: t('drawing.pen'), icon: <PenTool size={14} /> },
    { id: 'marker', label: t('drawing.marker'), icon: <Highlighter size={14} /> },
    { id: 'eraser', label: t('drawing.eraser'), icon: <Eraser size={14} /> },
  ];

  const hintText = panMode
    ? t('drawing.hintMove')
    : tool === 'eraser'
      ? t('drawing.hintEraser')
      : t('drawing.hintDraw');

  return (
    <div
      ref={dockRef}
      className="drawing-toolbar-dock"
      role="toolbar"
      aria-label={t('drawing.title')}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {/* Linha 1: Paginação compacta + dica/reset zoom + Concluir */}
      <div className="drawing-row drawing-row-top">
        <div className="drawing-pager">
          <button
            type="button"
            className="drawing-icon-btn"
            onClick={onPrevPage}
            disabled={currentPage <= 1}
            aria-label={t('reader.prevPage')}
            title="←"
          >
            <ChevronLeft size={15} />
          </button>
          <span className="drawing-page-pill">
            {currentPage}/{totalPages || '—'}
          </span>
          <button
            type="button"
            className="drawing-icon-btn"
            onClick={onNextPage}
            disabled={totalPages > 0 && currentPage >= totalPages}
            aria-label={t('reader.nextPage')}
            title="→"
          >
            <ChevronRight size={15} />
          </button>
        </div>

        <div className="drawing-center-slot">
          {isZoomed ? (
            <button
              type="button"
              className="drawing-zoom-reset-btn"
              onClick={onResetZoom}
              title={t('drawing.resetZoom')}
            >
              <span>{zoomPercent}%</span>
              <RotateCcw size={12} />
            </button>
          ) : (
            <span className="drawing-hint truncate">{hintText}</span>
          )}
        </div>

        <button type="button" className="drawing-done-btn" onClick={onDone}>
          <Check size={14} />
          <span>{t('drawing.done')}</span>
        </button>
      </div>

      {/* Linha 2: Mover (toggle) + Caneta | Marca | Borracha + Undo / Redo / Limpar página */}
      <div className="drawing-row drawing-row-mid">
        <button
          type="button"
          className={`drawing-pan-toggle-btn ${panMode ? 'is-active' : ''}`}
          aria-pressed={panMode}
          onClick={togglePanMode}
          title={`${t('drawing.move')} (H)`}
        >
          <Hand size={15} weight={panMode ? 'fill' : 'duotone'} />
          <span>{t('drawing.move')}</span>
          <span className="drawing-pan-status-dot" aria-hidden="true" />
        </button>

        <div className="drawing-tool-segmented" role="radiogroup">
          {tools.map((item) => {
            const active = !panMode && tool === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={active}
                className={`drawing-seg-btn ${active ? 'active' : ''}`}
                onClick={() => setTool(item.id)}
              >
                {item.icon}
                <span>{item.label}</span>
              </button>
            );
          })}
        </div>

        <div className="drawing-history-actions">
          <button
            type="button"
            className="drawing-icon-btn"
            onClick={() => undoPage(bookId, currentPage, sourceMode)}
            disabled={!canUndo}
            title={`${t('common.undo')} (Ctrl+Z)`}
            aria-label={t('common.undo')}
          >
            <Undo2 size={15} />
          </button>
          <button
            type="button"
            className="drawing-icon-btn"
            onClick={() => redoPage(bookId, currentPage, sourceMode)}
            disabled={!canRedo}
            title={`${t('drawing.redo')} (Ctrl+Y)`}
            aria-label={t('drawing.redo')}
          >
            <Redo2 size={15} />
          </button>
          <button
            type="button"
            className="drawing-icon-btn danger"
            onClick={() => clearPage(bookId, currentPage, sourceMode)}
            disabled={strokeCountOnPage === 0}
            title={t('drawing.clearPage')}
            aria-label={t('drawing.clearPage')}
          >
            <Trash2 size={15} />
          </button>
        </div>
      </div>

      {/* Linha 3: 5 cores adaptativas + separador + 3 espessuras proporcionais */}
      <div
        className={`drawing-row drawing-row-bottom ${tool === 'eraser' || panMode ? 'is-muted' : ''}`}
      >
        <div className="drawing-swatches" role="radiogroup" aria-label={t('drawing.colors')}>
          {DRAWING_COLOR_ORDER.map((c) => {
            const swatch = DRAWING_COLOR_SWATCHES[c];
            const hex = isDarkUi ? swatch.previewDark : swatch.previewLight;
            const active = color === c && tool !== 'eraser' && !panMode;
            return (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={active}
                className={`drawing-color-dot ${active ? 'active' : ''}`}
                style={{ backgroundColor: hex }}
                onClick={() => {
                  setColor(c);
                  if (panMode) setPanMode(false);
                  if (tool === 'eraser') setTool('pen');
                }}
                title={t(`drawing.color.${c}`)}
                aria-label={t(`drawing.color.${c}`)}
              />
            );
          })}
        </div>

        <span className="drawing-divider" aria-hidden="true" />

        <div className="drawing-widths" role="radiogroup" aria-label={t('drawing.strokeWidth')}>
          {DRAWING_WIDTH_ORDER.map((preset) => {
            const active = widthPreset === preset && !panMode;
            return (
              <button
                key={preset}
                type="button"
                role="radio"
                aria-checked={active}
                className={`drawing-width-btn ${active ? 'active' : ''}`}
                onClick={() => {
                  setWidthPreset(preset);
                  if (panMode) setPanMode(false);
                  if (tool === 'eraser') setTool('pen');
                }}
                title={t(`drawing.width.${preset}`)}
                aria-label={t(`drawing.width.${preset}`)}
              >
                <span
                  className="drawing-width-dot"
                  style={{
                    width: `${WIDTH_DOT_PX[preset]}px`,
                    height: `${WIDTH_DOT_PX[preset]}px`,
                  }}
                />
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

import { useRef, useEffect } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { useVirtualizer } from '@tanstack/react-virtual';
import { X } from '@/components/icons';
import { useTranslation } from '@/stores/useI18nStore';
import './PageThumbnails.css';

interface PageThumbnailsProps {
  pdfDoc: PDFDocumentProxy;
  totalPages: number;
  currentPage: number;
  onSelectPage: (page: number) => void;
  onClose: () => void;
}

const THUMB_WIDTH = 110;
const ESTIMATED_THUMB_HEIGHT = 176;
const OVERSCAN = 5;

function ThumbnailCanvas({
  pdfDoc,
  pageNumber,
}: {
  pdfDoc: PDFDocumentProxy;
  pageNumber: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    let renderTask: { cancel: () => void; promise: Promise<void> } | null = null;
    const canvas = canvasRef.current;

    pdfDoc
      .getPage(pageNumber)
      .then((page) => {
        if (cancelled || !canvas) return;
        const baseVp = page.getViewport({ scale: 1 });
        const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
        const scale = (THUMB_WIDTH / baseVp.width) * dpr;
        const vp = page.getViewport({ scale });

        canvas.width = Math.max(1, Math.floor(vp.width));
        canvas.height = Math.max(1, Math.floor(vp.height));
        canvas.style.width = `${THUMB_WIDTH}px`;
        canvas.style.height = `${Math.round((THUMB_WIDTH / baseVp.width) * baseVp.height)}px`;

        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        renderTask = page.render({ canvasContext: ctx, viewport: vp, background: '#ffffff' });
        return renderTask.promise.finally(() => {
          try {
            page.cleanup();
          } catch {
            // ignore
          }
        });
      })
      .catch(() => {
        // Cancelled or transient render error
      });

    return () => {
      cancelled = true;
      try {
        renderTask?.cancel();
      } catch {
        // ignore
      }
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
    };
  }, [pdfDoc, pageNumber]);

  return <canvas ref={canvasRef} className="thumbnail-canvas" />;
}

export function PageThumbnails({
  pdfDoc,
  totalPages,
  currentPage,
  onSelectPage,
  onClose,
}: PageThumbnailsProps) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  const scrolledToCurrentRef = useRef(false);

  const virtualizer = useVirtualizer({
    count: totalPages,
    getScrollElement: () => listRef.current,
    estimateSize: () => ESTIMATED_THUMB_HEIGHT,
    overscan: OVERSCAN,
  });

  useEffect(() => {
    if (scrolledToCurrentRef.current || totalPages <= 0) return;
    scrolledToCurrentRef.current = true;
    const index = Math.min(Math.max(currentPage - 1, 0), totalPages - 1);
    virtualizer.scrollToIndex(index, { align: 'start' });
  }, [totalPages, currentPage, virtualizer]);

  return (
    <aside className="thumbnails-sidebar">
      <div className="thumbnails-header">
        <h4>
          {t('common.pages')} ({totalPages})
        </h4>
        <button className="btn btn-ghost btn-icon" onClick={onClose} title={t('common.close')}>
          <X size={16} />
        </button>
      </div>

      <div className="thumbnails-list" ref={listRef}>
        <div
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: '100%',
            position: 'relative',
          }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const pageNumber = virtualRow.index + 1;

            return (
              <button
                key={virtualRow.key}
                data-index={virtualRow.index}
                ref={virtualizer.measureElement}
                className={`thumbnail-item ${pageNumber === currentPage ? 'active' : ''}`}
                style={{
                  position: 'absolute',
                  top: 0,
                  left: 0,
                  width: '100%',
                  transform: `translateY(${virtualRow.start}px)`,
                }}
                onClick={() => onSelectPage(pageNumber)}
              >
                <div className="thumbnail-preview">
                  <ThumbnailCanvas pdfDoc={pdfDoc} pageNumber={pageNumber} />
                </div>
                <span className="thumbnail-num">{pageNumber}</span>
              </button>
            );
          })}
        </div>
      </div>
    </aside>
  );
}

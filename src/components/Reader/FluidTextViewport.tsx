import {
  forwardRef,
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { FileText, Highlighter, NotebookPen, Trash2 } from '@/components/icons';
import {
  buildSmoothSvgPath,
  findStrokesHitByEraser,
  getDrawingStrokeOpacity,
  resolveDrawingColorHex,
  resolveStrokeWidth,
  scaleStrokeWidthForCanvas,
} from '@/core/drawing-geometry';
import { hasReflowOffsetOverlap } from '@/core/pdf-highlight-geometry';
import {
  extractPageParagraphs,
  isChapterHeadingParagraph,
  prefetchReflowWindow,
} from '@/services/pdf-text';
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_ORDER,
  getHighlightFillForReadingTheme,
  getReadingPalette,
} from '@/lib/colors';
import { useDrawingsStore } from '@/stores/useDrawingsStore';
import { useReaderSettingsStore } from '@/stores/useReaderSettingsStore';
import { useTranslation } from '@/stores/useI18nStore';
import type {
  AnnotationColor,
  BookDrawingStroke,
  Highlight,
  LineSpacing,
  ReadingTheme,
} from '@/types';
import './FluidTextViewport.css';

const REFLOW_MIN_ZOOM = 1.0;
const REFLOW_MAX_ZOOM = 2.8;

const LINE_HEIGHT_MAP: Record<LineSpacing, number> = {
  compact: 1.45,
  comfortable: 1.65,
  wide: 1.9,
};

export interface FluidTextViewportHandle {
  stepPage: (delta: 1 | -1) => void;
  animateToPage: (targetPage: number) => void;
  resetZoom: () => void;
}

function normalizeWheelDelta(delta: number, deltaMode: number): number {
  if (deltaMode === 1) return delta * 28;
  if (deltaMode === 2) return delta * 360;
  return delta;
}

interface FluidTextViewportProps {
  bookId: string;
  pdf: PDFDocumentProxy | null;
  pageNumber: number;
  totalPages: number;
  fontSize: number;
  lineSpacing: LineSpacing;
  highlights: Highlight[];
  noteHighlightIds: ReadonlySet<string>;
  highlighterActive: boolean;
  activeColor: AnnotationColor;
  flashingHighlightId: string | null;
  drawMode: boolean;
  drawingsVisible: boolean;
  bookStrokes: BookDrawingStroke[];
  onCommitPage: (page: number) => void;
  onCreateFluidHighlight: (payload: {
    paragraphIndex: number;
    startOffset: number;
    endOffset: number;
    quote: string;
    color?: AnnotationColor;
  }) => void;
  onHighlightOverlap: () => void;
  onChangeColor: (highlightId: string, color: AnnotationColor) => void;
  onAnnotateHighlight: (highlight: Highlight) => void;
  onDeleteHighlight: (highlightId: string) => void;
  onZoomScaleChange?: (scale: number) => void;
  onSwitchToPdf: () => void;
  onEmptyAreaClick?: () => void;
  onUserActivity?: () => void;
}

interface TextSegment {
  text: string;
  highlight?: Highlight;
}

interface LiveSvgStroke {
  tool: 'pen' | 'marker';
  color: BookDrawingStroke['color'];
  width: number;
  points: Array<[number, number]>;
  startedAt: number;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function buildSegments(text: string, paraHighlights: Highlight[]): TextSegment[] {
  if (paraHighlights.length === 0) return [{ text }];

  const sorted = [...paraHighlights]
    .filter(
      (h) =>
        typeof h.startOffset === 'number' &&
        typeof h.endOffset === 'number' &&
        h.endOffset > h.startOffset,
    )
    .sort((a, b) => (a.startOffset ?? 0) - (b.startOffset ?? 0));

  if (sorted.length === 0) return [{ text }];

  const segments: TextSegment[] = [];
  let cursor = 0;

  for (const h of sorted) {
    const start = Math.max(cursor, Math.min(text.length, h.startOffset ?? 0));
    const end = Math.max(start, Math.min(text.length, h.endOffset ?? text.length));
    if (start > cursor) {
      segments.push({ text: text.slice(cursor, start) });
    }
    if (end > start) {
      segments.push({ text: text.slice(start, end), highlight: h });
      cursor = end;
    }
  }

  if (cursor < text.length) {
    segments.push({ text: text.slice(cursor) });
  }

  return segments;
}

function getTextExcludingBadges(fragment: DocumentFragment): string {
  const clone = fragment.cloneNode(true) as DocumentFragment;
  clone.querySelectorAll('.fluid-hl-num').forEach((el) => el.remove());
  return clone.textContent ?? '';
}

function getSelectionOffsetsInElement(
  container: HTMLElement,
  range: Range,
): { start: number; end: number; text: string } | null {
  if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
    return null;
  }
  const preRange = document.createRange();
  preRange.selectNodeContents(container);
  preRange.setEnd(range.startContainer, range.startOffset);
  const start = getTextExcludingBadges(preRange.cloneContents()).length;
  const selectedText = getTextExcludingBadges(range.cloneContents());
  const end = start + selectedText.length;
  if (selectedText.trim().length < 2) return null;
  return { start, end, text: selectedText.trim() };
}

/**
 * Camada SVG memorizada separadamente de `liveStroke` para zero recálculo de paths antigos
 * durante escrita livre em 120 FPS.
 */
const SavedStrokesLayer = memo(function SavedStrokesLayer({
  strokes,
  width,
  height,
  readingTheme,
  hiddenIds,
}: {
  strokes: BookDrawingStroke[];
  width: number;
  height: number;
  readingTheme: ReadingTheme;
  hiddenIds: ReadonlySet<string>;
}) {
  if (!strokes.length || width <= 0 || height <= 0) return null;

  return (
    <>
      {strokes.map((stroke) => {
        if (hiddenIds.has(stroke.id)) return null;
        const d = buildSmoothSvgPath(stroke.points, width, height);
        if (!d) return null;
        return (
          <path
            key={stroke.id}
            d={d}
            fill="none"
            stroke={resolveDrawingColorHex(stroke.color, readingTheme)}
            strokeWidth={scaleStrokeWidthForCanvas(stroke.width, width)}
            strokeOpacity={getDrawingStrokeOpacity(stroke.tool)}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        );
      })}
    </>
  );
});

export const FluidTextViewport = forwardRef<FluidTextViewportHandle, FluidTextViewportProps>(
  function FluidTextViewport(
    {
      bookId,
      pdf,
      pageNumber,
      totalPages,
      fontSize,
      lineSpacing,
      highlights,
      noteHighlightIds,
      highlighterActive,
      activeColor,
      flashingHighlightId,
      drawMode,
      drawingsVisible,
      bookStrokes,
      onCommitPage,
      onCreateFluidHighlight,
      onHighlightOverlap,
      onChangeColor,
      onAnnotateHighlight,
      onDeleteHighlight,
      onZoomScaleChange,
      onSwitchToPdf,
      onEmptyAreaClick,
      onUserActivity,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const readingTheme = useReaderSettingsStore((s) => s.settings.readingTheme);
    const readingPalette = useMemo(() => getReadingPalette(readingTheme), [readingTheme]);

    const drawTool = useDrawingsStore((s) => s.tool);
    const drawPanMode = useDrawingsStore((s) => s.panMode);
    const drawColor = useDrawingsStore((s) => s.color);
    const drawWidthPreset = useDrawingsStore((s) => s.widthPreset);
    const addStroke = useDrawingsStore((s) => s.addStroke);
    const eraseStrokes = useDrawingsStore((s) => s.eraseStrokes);

    const [paragraphs, setParagraphs] = useState<string[] | null>(null);
    const [selectedHighlightId, setSelectedHighlightId] = useState<string | null>(null);
    const [pageTurnAnim, setPageTurnAnim] = useState<'none' | 'next' | 'prev'>('none');
    const [isPanDragging, setIsPanDragging] = useState(false);
    const [pendingSelection, setPendingSelection] = useState<{
      paragraphIndex: number;
      startOffset: number;
      endOffset: number;
      quote: string;
      x: number;
      y: number;
    } | null>(null);

    const [articleSize, setArticleSize] = useState<{ w: number; h: number }>({ w: 680, h: 800 });
    const [liveStroke, setLiveStroke] = useState<LiveSvgStroke | null>(null);
    const [eraserHiddenIds, setEraserHiddenIds] = useState<Set<string>>(() => new Set());

    const containerRef = useRef<HTMLDivElement>(null);
    const zoomStageRef = useRef<HTMLDivElement>(null);
    const articleRef = useRef<HTMLElement>(null);
    const markRefs = useRef<Map<string, HTMLElement>>(new Map());

    const zoomRef = useRef<{ scale: number; panX: number; panY: number }>({
      scale: 1,
      panX: 0,
      panY: 0,
    });
    const logicalPageRef = useRef<number>(pageNumber);
    const pendingCommittedPageRef = useRef<number | null>(null);
    const pageTurnTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const drawModeRef = useRef(drawMode);
    drawModeRef.current = drawMode;
    const drawPanModeRef = useRef(drawPanMode);
    drawPanModeRef.current = drawPanMode;
    const spacePressedRef = useRef(false);
    const panDragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      startPanX: number;
      startPanY: number;
      startScrollTop: number;
    } | null>(null);
    const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
    const multiTouchRef = useRef(false);
    const liveStrokeRef = useRef<LiveSvgStroke | null>(null);
    const eraserPointsRef = useRef<Array<[number, number]>>([]);
    const eraserHiddenRef = useRef<Set<string>>(new Set());
    const pinchRef = useRef<{
      startDist: number;
      startScale: number;
      startPanX: number;
      startPanY: number;
      startFocalX: number;
      startFocalY: number;
      lastMidY: number;
    } | null>(null);

    useEffect(() => {
      if (pendingCommittedPageRef.current !== null) {
        if (pageNumber === pendingCommittedPageRef.current) {
          pendingCommittedPageRef.current = null;
        } else {
          return;
        }
      }
      logicalPageRef.current = pageNumber;
    }, [pageNumber]);

    useEffect(() => {
      return () => {
        if (pageTurnTimerRef.current) clearTimeout(pageTurnTimerRef.current);
      };
    }, []);

    useEffect(() => {
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.code === 'Space') {
          const tag = (e.target as HTMLElement)?.tagName;
          if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
            spacePressedRef.current = true;
          }
        }
      };
      const onKeyUp = (e: KeyboardEvent) => {
        if (e.code === 'Space') spacePressedRef.current = false;
      };
      window.addEventListener('keydown', onKeyDown);
      window.addEventListener('keyup', onKeyUp);
      return () => {
        window.removeEventListener('keydown', onKeyDown);
        window.removeEventListener('keyup', onKeyUp);
      };
    }, []);

    const applyZoomTransform = useCallback(
      (scale: number, panX: number, panY: number) => {
        const clampedScale = clamp(scale, REFLOW_MIN_ZOOM, REFLOW_MAX_ZOOM);
        const isDraw = drawModeRef.current;
        const allowPanX = clampedScale > 1.01 || isDraw;
        const allowPanY = clampedScale > 1.01;
        const maxPanX = allowPanX
          ? Math.max((clampedScale - 1) * 340 + 60, isDraw ? 140 : 0)
          : 0;
        const maxPanY = allowPanY ? (clampedScale - 1) * 400 + 80 : 0;

        const nextPanX = allowPanX ? clamp(panX, -maxPanX, maxPanX) : 0;
        const nextPanY = allowPanY ? clamp(panY, -maxPanY, maxPanY) : 0;

        zoomRef.current = { scale: clampedScale, panX: nextPanX, panY: nextPanY };
        if (zoomStageRef.current) {
          zoomStageRef.current.style.transform =
            clampedScale <= 1.001 && Math.abs(nextPanX) < 0.5 && Math.abs(nextPanY) < 0.5
              ? 'translate3d(0px, 0px, 0px) scale(1)'
              : `translate3d(${nextPanX}px, ${nextPanY}px, 0px) scale(${clampedScale})`;
        }
        onZoomScaleChange?.(clampedScale);
      },
      [onZoomScaleChange],
    );

    const resetZoom = useCallback(() => {
      applyZoomTransform(1, 0, 0);
    }, [applyZoomTransform]);

    useEffect(() => {
      const { scale, panX, panY } = zoomRef.current;
      applyZoomTransform(scale, panX, panY);
    }, [drawMode, applyZoomTransform]);

    const animateToPage = useCallback(
      (targetPage: number) => {
        if (totalPages <= 0) return;
        const fromPage = logicalPageRef.current;
        const clamped = clamp(Math.floor(targetPage), 1, totalPages);
        if (clamped === fromPage) return;
        const dir: 'next' | 'prev' = clamped > fromPage ? 'next' : 'prev';
        logicalPageRef.current = clamped;
        pendingCommittedPageRef.current = clamped;
        if (pageTurnTimerRef.current) {
          clearTimeout(pageTurnTimerRef.current);
        }
        setPageTurnAnim(dir);
        onCommitPage(clamped);
        pageTurnTimerRef.current = setTimeout(() => {
          pageTurnTimerRef.current = null;
          setPageTurnAnim('none');
        }, 230);
      },
      [totalPages, onCommitPage],
    );

    const stepPage = useCallback(
      (delta: 1 | -1) => {
        if (totalPages <= 0) return;
        const nextTarget = clamp(logicalPageRef.current + delta, 1, totalPages);
        if (nextTarget === logicalPageRef.current) return;
        animateToPage(nextTarget);
      },
      [totalPages, animateToPage],
    );

    useImperativeHandle(
      ref,
      () => ({
        stepPage,
        animateToPage,
        resetZoom,
      }),
      [stepPage, animateToPage, resetZoom],
    );

    // Load page paragraphs + cooperative 12-page window prefetch
    useEffect(() => {
      if (!pdf) {
        setParagraphs(null);
        return;
      }
      let cancelled = false;
      setPendingSelection(null);
      setSelectedHighlightId(null);

      extractPageParagraphs(pdf, pageNumber).then((result) => {
        if (!cancelled) {
          setParagraphs(result);
          if (containerRef.current) {
            containerRef.current.scrollTop = 0;
          }
        }
      });

      const cancelPrefetch = prefetchReflowWindow(pdf, pageNumber, totalPages);
      return () => {
        cancelled = true;
        cancelPrefetch();
      };
    }, [pdf, pageNumber, totalPages]);

    // Observe article dimensions for SVG drawing layer coordinates
    useEffect(() => {
      const el = articleRef.current;
      if (!el) return;
      const update = () => {
        const w = el.offsetWidth;
        const h = el.offsetHeight;
        if (w > 0 && h > 0) {
          setArticleSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
        }
      };
      update();
      const ro = new ResizeObserver(update);
      ro.observe(el);
      return () => ro.disconnect();
    }, [paragraphs, fontSize, lineSpacing]);

    // Scroll flashing highlight into view
    useEffect(() => {
      if (!flashingHighlightId) return;
      const node = markRefs.current.get(flashingHighlightId);
      if (node) {
        node.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, [flashingHighlightId, paragraphs]);

    // Close popovers on outside click
    useEffect(() => {
      if (!selectedHighlightId && !pendingSelection) return;
      const handleOutside = () => {
        setSelectedHighlightId(null);
      };
      window.addEventListener('mousedown', handleOutside);
      return () => window.removeEventListener('mousedown', handleOutside);
    }, [selectedHighlightId, pendingSelection]);

    const pageHighlightsByParagraph = useMemo(() => {
      const map = new Map<number, Highlight[]>();
      for (const h of highlights) {
        if (h.pageNumber === pageNumber && h.mode === 'fluid' && h.paragraphIndex !== undefined) {
          const list = map.get(h.paragraphIndex) ?? [];
          list.push(h);
          map.set(h.paragraphIndex, list);
        }
      }
      return map;
    }, [highlights, pageNumber]);

    const pageStrokes = useMemo(
      () => bookStrokes.filter((s) => s.page === pageNumber && s.sourceMode === 'reflow'),
      [bookStrokes, pageNumber],
    );

    const tryCreateFluidHighlight = useCallback(
      (payload: {
        paragraphIndex: number;
        startOffset: number;
        endOffset: number;
        quote: string;
        color?: AnnotationColor;
      }) => {
        const existingInPara = pageHighlightsByParagraph.get(payload.paragraphIndex) ?? [];
        if (hasReflowOffsetOverlap(payload.startOffset, payload.endOffset, existingInPara)) {
          onHighlightOverlap();
          return;
        }
        onCreateFluidHighlight(payload);
      },
      [pageHighlightsByParagraph, onCreateFluidHighlight, onHighlightOverlap],
    );

    const handleParagraphMouseUp = (
      e: React.MouseEvent<HTMLParagraphElement>,
      paragraphIndex: number,
      paragraphText: string,
    ) => {
      if (drawMode) return;
      const selection = window.getSelection();
      if (selection && !selection.isCollapsed && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0);
        const offsets = getSelectionOffsetsInElement(e.currentTarget, range);
        if (offsets) {
          if (highlighterActive) {
            tryCreateFluidHighlight({
              paragraphIndex,
              startOffset: offsets.start,
              endOffset: offsets.end,
              quote: offsets.text,
            });
            selection.removeAllRanges();
            setPendingSelection(null);
            return;
          }
          const rect = range.getBoundingClientRect();
          setPendingSelection({
            paragraphIndex,
            startOffset: offsets.start,
            endOffset: offsets.end,
            quote: offsets.text,
            x: rect.left + rect.width / 2,
            y: Math.max(64, rect.top - 48),
          });
          return;
        }
      }

      setPendingSelection(null);

      if (highlighterActive && paragraphText.trim().length > 0) {
        tryCreateFluidHighlight({
          paragraphIndex,
          startOffset: 0,
          endOffset: paragraphText.length,
          quote: paragraphText.slice(0, 260),
        });
      }
    };

    // Wheel handler on Reflow:
    // - Ctrl/Meta + Wheel: focal zoom
    // - Shift + Wheel: horizontal pan
    // - Wheel (without Shift): smooth vertical scroll (+ panY when zoomed)
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const onWheel = (e: WheelEvent) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          onUserActivity?.();

          if (liveStrokeRef.current) {
            const live = liveStrokeRef.current;
            liveStrokeRef.current = null;
            setLiveStroke(null);
            if (performance.now() - live.startedAt >= 200 && live.points.length >= 14) {
              addStroke({
                bookId,
                page: pageNumber,
                sourceMode: 'reflow',
                tool: live.tool,
                color: live.color,
                width: live.width,
                points: live.points,
              });
            }
          }

          const bounds = container.getBoundingClientRect();
          const cx = bounds.left + bounds.width * 0.5;
          const cy = bounds.top + bounds.height * 0.5;
          const { scale: s0, panX: pan0X, panY: pan0Y } = zoomRef.current;
          const deltaY = normalizeWheelDelta(e.deltaY, e.deltaMode);
          const s1 = clamp(s0 * Math.exp(-deltaY * 0.004), REFLOW_MIN_ZOOM, REFLOW_MAX_ZOOM);
          const ratio = s1 / s0;
          applyZoomTransform(
            s1,
            e.clientX - cx - (e.clientX - cx - pan0X) * ratio,
            e.clientY - cy - (e.clientY - cy - pan0Y) * ratio,
          );
          return;
        }

        const { scale, panX, panY } = zoomRef.current;

        if (e.shiftKey) {
          if (drawModeRef.current || scale > 1.01) {
            e.preventDefault();
            onUserActivity?.();
            const dx = normalizeWheelDelta(e.deltaX, e.deltaMode);
            const dy = normalizeWheelDelta(e.deltaY, e.deltaMode);
            const horizontalDelta = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
            applyZoomTransform(scale, panX - horizontalDelta, panY);
          }
          return;
        }

        // Scroll without Shift: when zoomed in, scroll container smoothly + adjust panX for trackpad deltaX
        if (scale > 1.01) {
          e.preventDefault();
          onUserActivity?.();
          const dx = normalizeWheelDelta(e.deltaX, e.deltaMode);
          const dy = normalizeWheelDelta(e.deltaY, e.deltaMode);
          const prevScrollTop = container.scrollTop;
          container.scrollTop += dy;
          const unconsumedY = dy - (container.scrollTop - prevScrollTop);
          applyZoomTransform(scale, panX - dx, panY - unconsumedY);
        }
      };

      container.addEventListener('wheel', onWheel, { passive: false });
      return () => container.removeEventListener('wheel', onWheel);
    }, [addStroke, applyZoomTransform, bookId, pageNumber, onUserActivity]);

    const clientToArticleNormalized = useCallback(
      (clientX: number, clientY: number): [number, number] => {
        const el = articleRef.current;
        if (!el) return [0, 0];
        const rect = el.getBoundingClientRect();
        return [
          clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1),
          clamp((clientY - rect.top) / Math.max(1, rect.height), 0, 1),
        ];
      },
      [],
    );

    const handleArticlePointerDown = (e: React.PointerEvent<HTMLElement>) => {
      onUserActivity?.();
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointersRef.current.size >= 2) {
        multiTouchRef.current = true;
        // Anti-stray-dot guard
        const live = liveStrokeRef.current;
        if (live) {
          liveStrokeRef.current = null;
          setLiveStroke(null);
          if (performance.now() - live.startedAt >= 200 && live.points.length >= 14) {
            addStroke({
              bookId,
              page: pageNumber,
              sourceMode: 'reflow',
              tool: live.tool,
              color: live.color,
              width: live.width,
              points: live.points,
            });
          }
        }
        const pts = Array.from(activePointersRef.current.values());
        pinchRef.current = {
          startDist: Math.max(12, Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y)),
          startScale: zoomRef.current.scale,
          startPanX: zoomRef.current.panX,
          startPanY: zoomRef.current.panY,
          startFocalX: (pts[0]!.x + pts[1]!.x) * 0.5,
          startFocalY: (pts[0]!.y + pts[1]!.y) * 0.5,
          lastMidY: (pts[0]!.y + pts[1]!.y) * 0.5,
        };
        return;
      }

      // Middle mouse, Space+Drag, or dedicated Move (panMode) in drawMode -> smooth drag scroll/pan (never draws)
      if (
        !multiTouchRef.current &&
        (e.button === 1 ||
          (e.button === 0 && (spacePressedRef.current || (drawMode && drawPanMode))))
      ) {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setIsPanDragging(true);
        panDragRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startPanX: zoomRef.current.panX,
          startPanY: zoomRef.current.panY,
          startScrollTop: containerRef.current?.scrollTop ?? 0,
        };
        return;
      }

      if (!drawMode || multiTouchRef.current || e.button !== 0) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      const normPt = clientToArticleNormalized(e.clientX, e.clientY);

      if (drawTool === 'eraser') {
        eraserPointsRef.current = [normPt];
        eraserHiddenRef.current = new Set();
        const aspect = articleSize.h / Math.max(1, articleSize.w);
        const hits = findStrokesHitByEraser(pageStrokes, [normPt], 0.028, aspect);
        if (hits.length > 0) {
          const next = new Set(hits);
          eraserHiddenRef.current = next;
          setEraserHiddenIds(next);
        }
      } else {
        const stroke: LiveSvgStroke = {
          tool: drawTool,
          color: drawColor,
          width: resolveStrokeWidth(drawTool, drawWidthPreset),
          points: [normPt],
          startedAt: performance.now(),
        };
        liveStrokeRef.current = stroke;
        setLiveStroke(stroke);
      }
    };

    const handleArticlePointerMove = (e: React.PointerEvent<HTMLElement>) => {
      if (activePointersRef.current.has(e.pointerId)) {
        activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      if (activePointersRef.current.size >= 2 && pinchRef.current && containerRef.current) {
        const pts = Array.from(activePointersRef.current.values());
        const midY = (pts[0]!.y + pts[1]!.y) * 0.5;
        const dist = Math.max(12, Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y));

        // 2-finger vertical scroll in drawMode when unzoomed
        if (drawMode && zoomRef.current.scale <= 1.02 && Math.abs(dist - pinchRef.current.startDist) < 18) {
          containerRef.current.scrollTop -= midY - pinchRef.current.lastMidY;
          pinchRef.current.lastMidY = midY;
          return;
        }
        pinchRef.current.lastMidY = midY;

        const bounds = containerRef.current.getBoundingClientRect();
        const cx = bounds.left + bounds.width * 0.5;
        const cy = bounds.top + bounds.height * 0.5;
        const focalX = (pts[0]!.x + pts[1]!.x) * 0.5;
        const { startDist, startScale, startPanX, startPanY, startFocalX, startFocalY } =
          pinchRef.current;
        const s1 = clamp(startScale * (dist / startDist), REFLOW_MIN_ZOOM, REFLOW_MAX_ZOOM);
        const ratio = s1 / startScale;
        applyZoomTransform(
          s1,
          focalX - cx - (startFocalX - cx - startPanX) * ratio,
          midY - cy - (startFocalY - cy - startPanY) * ratio,
        );
        return;
      }

      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        const dx = e.clientX - panDragRef.current.startX;
        const dy = e.clientY - panDragRef.current.startY;
        const container = containerRef.current;
        if (container) {
          container.scrollTop = panDragRef.current.startScrollTop - dy;
        }
        const nextPanY =
          zoomRef.current.scale > 1.01
            ? panDragRef.current.startPanY + dy * 0.35
            : zoomRef.current.panY;
        applyZoomTransform(zoomRef.current.scale, panDragRef.current.startPanX + dx, nextPanY);
        return;
      }

      if (!drawMode || multiTouchRef.current) return;
      const normPt = clientToArticleNormalized(e.clientX, e.clientY);

      if (drawTool === 'eraser' && eraserPointsRef.current.length > 0) {
        eraserPointsRef.current.push(normPt);
        const aspect = articleSize.h / Math.max(1, articleSize.w);
        const hits = findStrokesHitByEraser(pageStrokes, [normPt], 0.028, aspect);
        if (hits.some((id) => !eraserHiddenRef.current.has(id))) {
          const next = new Set(eraserHiddenRef.current);
          for (const id of hits) next.add(id);
          eraserHiddenRef.current = next;
          setEraserHiddenIds(next);
        }
        return;
      }

      if (liveStrokeRef.current) {
        const nextPoints: Array<[number, number]> = [...liveStrokeRef.current.points, normPt];
        const updated: LiveSvgStroke = { ...liveStrokeRef.current, points: nextPoints };
        liveStrokeRef.current = updated;
        setLiveStroke(updated);
      }
    };

    const handleArticlePointerUp = (e: React.PointerEvent<HTMLElement>) => {
      activePointersRef.current.delete(e.pointerId);
      if (activePointersRef.current.size < 2) pinchRef.current = null;
      if (activePointersRef.current.size === 0 && multiTouchRef.current) {
        multiTouchRef.current = false;
        return;
      }
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        panDragRef.current = null;
        setIsPanDragging(false);
        return;
      }
      if (!drawMode || multiTouchRef.current) return;

      if (drawTool === 'eraser') {
        const hitIds = Array.from(eraserHiddenRef.current);
        eraserPointsRef.current = [];
        eraserHiddenRef.current = new Set();
        setEraserHiddenIds(new Set());
        if (hitIds.length > 0) {
          eraseStrokes(bookId, pageNumber, 'reflow', hitIds);
        }
        return;
      }

      if (liveStrokeRef.current) {
        const live = liveStrokeRef.current;
        liveStrokeRef.current = null;
        setLiveStroke(null);
        addStroke({
          bookId,
          page: pageNumber,
          sourceMode: 'reflow',
          tool: live.tool,
          color: live.color,
          width: live.width,
          points: live.points,
        });
      }
    };

    const selectedHighlight = useMemo(
      () => highlights.find((h) => h.id === selectedHighlightId) ?? null,
      [highlights, selectedHighlightId],
    );

    const liveSvgPath = useMemo(() => {
      if (!liveStroke || liveStroke.points.length === 0) return '';
      return buildSmoothSvgPath(liveStroke.points, articleSize.w, articleSize.h);
    }, [liveStroke, articleSize.w, articleSize.h]);

    const handleContainerPanDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget) return;
      const canPan =
        e.button === 1 ||
        (e.button === 0 && ((drawMode && drawPanModeRef.current) || spacePressedRef.current));
      if (!canPan) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsPanDragging(true);
      panDragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: zoomRef.current.panX,
        startPanY: zoomRef.current.panY,
        startScrollTop: containerRef.current?.scrollTop ?? 0,
      };
    };

    const handleContainerPanMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        const dx = e.clientX - panDragRef.current.startX;
        const dy = e.clientY - panDragRef.current.startY;
        if (containerRef.current) {
          containerRef.current.scrollTop = panDragRef.current.startScrollTop - dy;
        }
        const nextPanY =
          zoomRef.current.scale > 1.01
            ? panDragRef.current.startPanY + dy * 0.35
            : zoomRef.current.panY;
        applyZoomTransform(zoomRef.current.scale, panDragRef.current.startPanX + dx, nextPanY);
      }
    };

    const handleContainerPanUp = (e: React.PointerEvent<HTMLDivElement>) => {
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        panDragRef.current = null;
        setIsPanDragging(false);
      }
    };

    return (
      <div
        ref={containerRef}
        className={`fluid-viewport ${highlighterActive ? 'is-highlighter-on' : ''} ${
          drawMode ? 'is-draw-mode' : ''
        } ${drawMode && drawPanMode ? 'is-pan-mode' : ''} ${isPanDragging ? 'is-grabbing' : ''}`}
        data-reading-theme={readingTheme}
        style={{
          backgroundColor: readingPalette.bg,
          color: readingPalette.text,
        }}
        onPointerDown={handleContainerPanDown}
        onPointerMove={handleContainerPanMove}
        onPointerUp={handleContainerPanUp}
        onPointerCancel={handleContainerPanUp}
        onClick={(e) => {
          if (e.target === e.currentTarget && !drawMode) {
            setPendingSelection(null);
            onEmptyAreaClick?.();
          }
        }}
      >
        {paragraphs === null ? (
          <div className="reader-loading">
            <div className="spinner" />
            <p>{t('reader.loadingText')}</p>
          </div>
        ) : paragraphs.length === 0 ? (
          <div className="fluid-empty">
            <FileText size={40} />
            <p>{t('reader.noTextOnPage')}</p>
            <button type="button" className="btn btn-secondary" onClick={onSwitchToPdf}>
              {t('reader.modePdf')}
            </button>
          </div>
        ) : (
          <div ref={zoomStageRef} className="fluid-zoom-stage">
            <article
              ref={articleRef}
              className={`fluid-article ${pageTurnAnim !== 'none' ? `turn-${pageTurnAnim}` : ''}`}
              style={{
                fontSize: `${fontSize}px`,
                lineHeight: LINE_HEIGHT_MAP[lineSpacing],
                color: readingPalette.text,
              }}
              onPointerDown={handleArticlePointerDown}
              onPointerMove={handleArticlePointerMove}
              onPointerUp={handleArticlePointerUp}
              onPointerCancel={handleArticlePointerUp}
            >
              {highlighterActive && !drawMode && (
                <div className="fluid-highlighter-banner">
                  <Highlighter size={14} style={{ color: ANNOTATION_COLORS[activeColor].hex }} />
                  <span>{t('highlight.fluidHint')}</span>
                </div>
              )}

              {paragraphs.map((paragraph, pIdx) => {
                const pHighlights = pageHighlightsByParagraph.get(pIdx) ?? [];
                const segments = buildSegments(paragraph, pHighlights);
                const isHeading = isChapterHeadingParagraph(paragraph);

                return (
                  <p
                    key={`${pageNumber}-${pIdx}`}
                    className={`fluid-paragraph ${isHeading ? 'is-chapter-heading' : ''} ${
                      highlighterActive && !drawMode ? 'can-tap-highlight' : ''
                    }`}
                    style={
                      isHeading
                        ? {
                            fontSize: `${fontSize + 5}px`,
                            lineHeight: 1.32,
                          }
                        : undefined
                    }
                    onMouseUp={(e) => handleParagraphMouseUp(e, pIdx, paragraph)}
                  >
                    {isHeading && (
                      <span
                        className="fluid-heading-bar"
                        style={{ backgroundColor: readingPalette.primary }}
                        aria-hidden="true"
                      />
                    )}
                    {segments.map((seg, sIdx) => {
                      if (!seg.highlight) {
                        return <span key={sIdx}>{seg.text}</span>;
                      }
                      const h = seg.highlight;
                      const meta = ANNOTATION_COLORS[h.color] ?? ANNOTATION_COLORS.amber;
                      const fillBg = getHighlightFillForReadingTheme(h.color, readingTheme);
                      const isFlashing = flashingHighlightId === h.id;
                      const hasNote = noteHighlightIds.has(h.id);
                      return (
                        <mark
                          key={`${h.id}-${sIdx}`}
                          ref={(el) => {
                            if (el) markRefs.current.set(h.id, el);
                            else markRefs.current.delete(h.id);
                          }}
                          className={`fluid-mark ${isFlashing ? 'is-flashing' : ''}`}
                          style={{
                            backgroundColor: fillBg,
                            borderBottomColor: meta.border,
                          }}
                          onClick={(e) => {
                            if (drawMode) return;
                            e.stopPropagation();
                            setPendingSelection(null);
                            setSelectedHighlightId((prev) => (prev === h.id ? null : h.id));
                          }}
                          title={`#${h.number} · ${t(`annotation.${h.color}`)}`}
                        >
                          <span className="fluid-hl-num" style={{ backgroundColor: meta.hex }}>
                            #{h.number}
                            {hasNote ? ' ✎' : ''}
                          </span>
                          {seg.text}
                        </mark>
                      );
                    })}
                  </p>
                );
              })}

              {/* Camada SVG de escrita livre (SavedStrokesLayer memorizado separado de liveStroke) */}
              {(drawingsVisible || liveStroke) && (
                <svg
                  className="fluid-ink-svg"
                  width={articleSize.w}
                  height={articleSize.h}
                  viewBox={`0 0 ${articleSize.w} ${articleSize.h}`}
                  aria-hidden="true"
                >
                  {drawingsVisible && (
                    <SavedStrokesLayer
                      strokes={pageStrokes}
                      width={articleSize.w}
                      height={articleSize.h}
                      readingTheme={readingTheme}
                      hiddenIds={eraserHiddenIds}
                    />
                  )}
                  {liveStroke && liveSvgPath && (
                    <path
                      d={liveSvgPath}
                      fill="none"
                      stroke={resolveDrawingColorHex(liveStroke.color, readingTheme)}
                      strokeWidth={scaleStrokeWidthForCanvas(liveStroke.width, articleSize.w)}
                      strokeOpacity={getDrawingStrokeOpacity(liveStroke.tool)}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  )}
                </svg>
              )}
            </article>
          </div>
        )}

        {/* Floating action bar when text is selected in Fluid Text mode */}
        {pendingSelection && !drawMode && (
          <div
            className="fluid-selection-toolbar"
            style={{
              left: `${Math.min(Math.max(pendingSelection.x, 120), window.innerWidth - 160)}px`,
              top: `${pendingSelection.y}px`,
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {ANNOTATION_COLOR_ORDER.map((c) => (
              <button
                key={c}
                type="button"
                className="highlight-color-dot"
                style={{ backgroundColor: ANNOTATION_COLORS[c].hex }}
                title={`${t('reader.highlighter')}: ${t(`annotation.${c}`)}`}
                onClick={() => {
                  tryCreateFluidHighlight({
                    paragraphIndex: pendingSelection.paragraphIndex,
                    startOffset: pendingSelection.startOffset,
                    endOffset: pendingSelection.endOffset,
                    quote: pendingSelection.quote,
                    color: c,
                  });
                  window.getSelection()?.removeAllRanges();
                  setPendingSelection(null);
                }}
              />
            ))}
          </div>
        )}

        {/* Floating edit popover for clicked Fluid highlight */}
        {selectedHighlight && !drawMode && (
          <div className="fluid-edit-floating" onMouseDown={(e) => e.stopPropagation()}>
            <span
              className="fluid-edit-badge"
              style={{ backgroundColor: ANNOTATION_COLORS[selectedHighlight.color].hex }}
            >
              #{selectedHighlight.number} · {t(`annotation.${selectedHighlight.color}`)}
            </span>
            <div className="highlight-quick-colors">
              {ANNOTATION_COLOR_ORDER.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`highlight-color-dot ${selectedHighlight.color === c ? 'active' : ''}`}
                  style={{ backgroundColor: ANNOTATION_COLORS[c].hex }}
                  onClick={() => {
                    onChangeColor(selectedHighlight.id, c);
                    setSelectedHighlightId(null);
                  }}
                  title={t(`annotation.${c}`)}
                />
              ))}
            </div>
            <button
              type="button"
              className="highlight-quick-btn"
              onClick={() => {
                onAnnotateHighlight(selectedHighlight);
                setSelectedHighlightId(null);
              }}
            >
              <NotebookPen size={13} />
              <span>{t('highlight.writeNote')}</span>
            </button>
            <button
              type="button"
              className="highlight-quick-btn danger"
              onClick={() => {
                onDeleteHighlight(selectedHighlight.id);
                setSelectedHighlightId(null);
              }}
              title={t('highlight.remove')}
            >
              <Trash2 size={13} />
            </button>
          </div>
        )}
      </div>
    );
  },
);

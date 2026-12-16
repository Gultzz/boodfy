import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { AlertCircle, NotebookPen, Trash2 } from '@/components/icons';
import {
  getDrawingStrokeOpacity,
  findStrokesHitByEraser,
  resolveDrawingColorHex,
  resolveStrokeWidth,
  scaleStrokeWidthForCanvas,
} from '@/core/drawing-geometry';
import {
  resolveStrictPdfWordSelection,
  type PageWordGeometry,
} from '@/core/pdf-highlight-geometry';
import {
  ANNOTATION_COLORS,
  ANNOTATION_COLOR_ORDER,
  HIGHLIGHT_COLORS,
  getPdfThemeVisuals,
} from '@/lib/colors';
import {
  PdfCanvasCache,
  getPageWordGeometry,
  type CachedPageRender,
  type PdfMemoryProfile,
  type PdfStreamStats,
} from '@/services/pdf-stream';
import { buildHighlightsByPageMap, getHighlightPdfRects } from '@/stores/useAnnotationsStore';
import { useDrawingsStore } from '@/stores/useDrawingsStore';
import { useReaderSettingsStore } from '@/stores/useReaderSettingsStore';
import { useThemeStore } from '@/stores/useThemeStore';
import { useTranslation } from '@/stores/useI18nStore';
import type {
  AnnotationColor,
  BookDrawingStroke,
  FitMode,
  Highlight,
  PdfHighlightRect,
  ReadingTheme,
} from '@/types';
import './PdfCurlViewport.css';

const CURL_FLAP_BASE_W = 120;
const PDF_MIN_ZOOM = 1.0;
const PDF_MAX_ZOOM = 4.0;
const SPREAD_GAP = 16;

export interface PdfCurlViewportHandle {
  stepPage: (delta: 1 | -1) => void;
  animateToPage: (targetPage: number) => void;
  resetZoom: () => void;
}

interface PdfCurlViewportProps {
  bookId: string;
  pdfDoc: PDFDocumentProxy | null;
  pdfProfile: PdfMemoryProfile;
  streamStats: PdfStreamStats | null;
  pages: number[];
  currentPage: number;
  totalPages: number;
  loading: boolean;
  error: string | null;
  fitMode: FitMode;
  baseZoom: number;
  doublePage: boolean;
  highlights: Highlight[];
  noteHighlightIds: ReadonlySet<string>;
  highlighterActive: boolean;
  activeHighlightColor: AnnotationColor;
  flashingHighlightId: string | null;
  drawMode: boolean;
  drawingsVisible: boolean;
  bookStrokes: BookDrawingStroke[];
  onCommitPage: (page: number) => void;
  onCreateHighlight: (pageNumber: number, pdfRects: PdfHighlightRect[]) => void;
  onHighlightOverlap: () => void;
  onChangeHighlightColor: (highlightId: string, color: AnnotationColor) => void;
  onAnnotateHighlight: (highlight: Highlight) => void;
  onDeleteHighlight: (highlightId: string) => void;
  onZoomScaleChange?: (scale: number) => void;
  onBack: () => void;
  onPageTap?: () => void;
  onUserActivity?: () => void;
}

interface LiveStrokeState {
  tool: 'pen' | 'marker';
  color: BookDrawingStroke['color'];
  width: number;
  points: Array<[number, number]>;
  startedAt: number;
}

interface CurlState {
  active: boolean;
  dir: 1 | -1;
  fromPage: number;
  toPage: number;
  p: number;
  animating: boolean;
  rafId: number | null;
  startTime: number;
  duration: number;
  fromP: number;
  targetP: number;
  commitOnEnd: boolean;
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function normalizeWheelDelta(delta: number, deltaMode: number): number {
  if (deltaMode === 1) return delta * 28;
  if (deltaMode === 2) return delta * 360;
  return delta;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function copyCanvasPixels(src: HTMLCanvasElement, dest: HTMLCanvasElement): void {
  if (src.width <= 0 || src.height <= 0) return;
  if (dest.width !== src.width || dest.height !== src.height) {
    dest.width = src.width;
    dest.height = src.height;
  }
  const ctx = dest.getContext('2d', { alpha: false });
  if (!ctx) return;
  ctx.drawImage(src, 0, 0);
}

function paintInkCanvas(
  canvas: HTMLCanvasElement | null,
  widthCss: number,
  heightCss: number,
  strokes: BookDrawingStroke[],
  readingTheme: ReadingTheme,
  drawingsVisible: boolean,
  hiddenStrokeIds?: ReadonlySet<string>,
  liveStroke?: LiveStrokeState | null,
): void {
  if (!canvas || widthCss <= 0 || heightCss <= 0) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const targetW = Math.max(1, Math.round(widthCss * dpr));
  const targetH = Math.max(1, Math.round(heightCss * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, widthCss, heightCss);

  if (!drawingsVisible && !liveStroke) return;

  const drawOne = (
    tool: 'pen' | 'marker',
    color: BookDrawingStroke['color'],
    baseWidth: number,
    points: Array<[number, number]>,
  ) => {
    if (!points.length) return;
    const hex = resolveDrawingColorHex(color, readingTheme);
    const alpha = getDrawingStrokeOpacity(tool);
    const lw = scaleStrokeWidthForCanvas(baseWidth, widthCss);

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = hex;
    ctx.fillStyle = hex;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    if (points.length === 1) {
      const x = points[0]![0] * widthCss;
      const y = points[0]![1] * heightCss;
      ctx.beginPath();
      ctx.arc(x, y, Math.max(1, lw / 2), 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    ctx.beginPath();
    const x0 = points[0]![0] * widthCss;
    const y0 = points[0]![1] * heightCss;
    ctx.moveTo(x0, y0);

    if (points.length === 2) {
      ctx.lineTo(points[1]![0] * widthCss, points[1]![1] * heightCss);
    } else {
      for (let i = 1; i < points.length - 1; i += 1) {
        const cx = points[i]![0] * widthCss;
        const cy = points[i]![1] * heightCss;
        const nx = points[i + 1]![0] * widthCss;
        const ny = points[i + 1]![1] * heightCss;
        ctx.quadraticCurveTo(cx, cy, (cx + nx) * 0.5, (cy + ny) * 0.5);
      }
      const last = points[points.length - 1]!;
      ctx.lineTo(last[0] * widthCss, last[1] * heightCss);
    }

    ctx.stroke();
    ctx.restore();
  };

  if (drawingsVisible) {
    for (let i = 0; i < strokes.length; i += 1) {
      const s = strokes[i]!;
      if (hiddenStrokeIds && hiddenStrokeIds.has(s.id)) continue;
      drawOne(s.tool, s.color, s.width, s.points);
    }
  }

  if (liveStroke && liveStroke.points.length > 0) {
    drawOne(liveStroke.tool, liveStroke.color, liveStroke.width, liveStroke.points);
  }
}

function getFlapPaperColors(readingTheme: ReadingTheme): { bg: string; shade: string } {
  if (readingTheme === 'dark') {
    return {
      bg: 'linear-gradient(90deg, #101014 0%, #1c1c23 48%, #25252e 76%, #141418 100%)',
      shade: 'rgba(0, 0, 0, 0.55)',
    };
  }
  if (readingTheme === 'sepia') {
    return {
      bg: 'linear-gradient(90deg, #e7d4ae 0%, #f5e7ca 46%, #fbf1dc 74%, #e2cca2 100%)',
      shade: 'rgba(67, 52, 34, 0.24)',
    };
  }
  return {
    bg: 'linear-gradient(90deg, #ebe6dc 0%, #f7f4ec 46%, #ffffff 74%, #e4dfd4 100%)',
    shade: 'rgba(15, 23, 42, 0.22)',
  };
}

/** Subcomponente para renderizar uma página no modo Página Dupla (Spread) */
function SpreadPageSlot({
  pdfDoc,
  cache,
  pageNumber,
  targetW,
  targetH,
  readingTheme,
  appTheme,
  highlights,
  noteHighlightIds,
  strokes,
  drawingsVisible,
  flashingHighlightId,
  onSelectHighlight,
}: {
  pdfDoc: PDFDocumentProxy;
  cache: PdfCanvasCache;
  pageNumber: number;
  targetW: number;
  targetH: number;
  readingTheme: ReadingTheme;
  appTheme: 'dark' | 'light' | 'sepia';
  highlights: Highlight[];
  noteHighlightIds: ReadonlySet<string>;
  strokes: BookDrawingStroke[];
  drawingsVisible: boolean;
  flashingHighlightId: string | null;
  onSelectHighlight: (h: Highlight) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const inkRef = useRef<HTMLCanvasElement | null>(null);
  const [size, setSize] = useState<{ w: number; h: number }>({ w: targetW, h: targetH });
  const visuals = getPdfThemeVisuals(readingTheme, appTheme);

  useEffect(() => {
    let cancelled = false;
    cache
      .renderPage(pdfDoc, pageNumber, targetW, targetH)
      .then((entry) => {
        if (cancelled) return;
        setSize({ w: entry.widthCss, h: entry.heightCss });
        if (canvasRef.current) {
          copyCanvasPixels(entry.canvas, canvasRef.current);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, cache, pageNumber, targetW, targetH]);

  useEffect(() => {
    paintInkCanvas(inkRef.current, size.w, size.h, strokes, readingTheme, drawingsVisible);
  }, [size.w, size.h, strokes, readingTheme, drawingsVisible]);

  return (
    <div
      className="pdf-curl-spread-page"
      style={{
        width: `${size.w}px`,
        height: `${size.h}px`,
        backgroundColor: visuals.pageBg,
        boxShadow: visuals.shadow,
      }}
    >
      <canvas
        ref={canvasRef}
        className="pdf-layer-canvas"
        style={{
          width: `${size.w}px`,
          height: `${size.h}px`,
          filter: visuals.filter,
          mixBlendMode: visuals.blend,
        }}
      />
      <div className="pdf-hl-layer">
        {highlights.map((h) => {
          const rects = getHighlightPdfRects(h);
          const colorMeta = HIGHLIGHT_COLORS[h.color] ?? HIGHLIGHT_COLORS.amber;
          const hasNote = noteHighlightIds.has(h.id);
          const isFlashing = flashingHighlightId === h.id;
          return rects.map((r, rIdx) => (
            <div
              key={`${h.id}-${rIdx}`}
              className={`pdf-hl-rect ${isFlashing ? 'is-flashing' : ''}`}
              style={{
                left: `${r.x * 100}%`,
                top: `${r.y * 100}%`,
                width: `${r.w * 100}%`,
                height: `${r.h * 100}%`,
                backgroundColor: colorMeta.pdfRgba,
                borderColor: isFlashing ? colorMeta.border : 'transparent',
              }}
              onClick={(e) => {
                e.stopPropagation();
                onSelectHighlight(h);
              }}
            >
              {rIdx === 0 && (
                <span className="pdf-hl-badge" style={{ backgroundColor: colorMeta.hex }}>
                  #{h.number}
                  {hasNote ? ' ✎' : ''}
                </span>
              )}
            </div>
          ));
        })}
      </div>
      <canvas
        ref={inkRef}
        className="pdf-ink-canvas"
        style={{ width: `${size.w}px`, height: `${size.h}px` }}
      />
    </div>
  );
}

export const PdfCurlViewport = forwardRef<PdfCurlViewportHandle, PdfCurlViewportProps>(
  function PdfCurlViewport(
    {
      bookId,
      pdfDoc,
      pdfProfile,
      streamStats,
      pages,
      currentPage,
      totalPages,
      loading,
      error,
      fitMode,
      baseZoom,
      doublePage,
      highlights,
      noteHighlightIds,
      highlighterActive,
      activeHighlightColor,
      flashingHighlightId,
      drawMode,
      drawingsVisible,
      bookStrokes,
      onCommitPage,
      onCreateHighlight,
      onHighlightOverlap,
      onChangeHighlightColor,
      onAnnotateHighlight,
      onDeleteHighlight,
      onZoomScaleChange,
      onBack,
      onPageTap,
      onUserActivity,
    },
    ref,
  ) {
    const { t } = useTranslation();
    const readingTheme = useReaderSettingsStore((s) => s.settings.readingTheme);
    const appTheme = useThemeStore((s) => s.resolvedTheme);

    const drawTool = useDrawingsStore((s) => s.tool);
    const drawPanMode = useDrawingsStore((s) => s.panMode);
    const drawColor = useDrawingsStore((s) => s.color);
    const drawWidthPreset = useDrawingsStore((s) => s.widthPreset);
    const addStroke = useDrawingsStore((s) => s.addStroke);
    const eraseStrokes = useDrawingsStore((s) => s.eraseStrokes);

    const visuals = useMemo(
      () => getPdfThemeVisuals(readingTheme, appTheme),
      [readingTheme, appTheme],
    );
    const flapStyle = useMemo(() => getFlapPaperColors(readingTheme), [readingTheme]);

    const containerRef = useRef<HTMLDivElement>(null);
    const zoomStageRef = useRef<HTMLDivElement>(null);
    const pageWrapRef = useRef<HTMLDivElement>(null);

    // 5-Layer Optical Page-Curl DOM Refs (zero React re-renders per frame!)
    const underLayerRef = useRef<HTMLDivElement>(null);
    const underCanvasRef = useRef<HTMLCanvasElement>(null);
    const underInkCanvasRef = useRef<HTMLCanvasElement>(null);
    const castShadowRef = useRef<HTMLDivElement>(null);
    const frontClipRef = useRef<HTMLDivElement>(null);
    const frontFaceRef = useRef<HTMLDivElement>(null);
    const frontCanvasRef = useRef<HTMLCanvasElement>(null);
    const frontInkCanvasRef = useRef<HTMLCanvasElement>(null);
    const frontFoldShadeRef = useRef<HTMLDivElement>(null);
    const flapUnderShadowRef = useRef<HTMLDivElement>(null);
    const curlFlapRef = useRef<HTMLDivElement>(null);
    const backGhostCanvasRef = useRef<HTMLCanvasElement>(null);
    const spineGutterRef = useRef<HTMLDivElement>(null);

    const [viewportSize, setViewportSize] = useState<{ w: number; h: number }>({ w: 900, h: 700 });
    const [pageAspect, setPageAspect] = useState<number>(0.7071);
    const [frontPageNum, setFrontPageNum] = useState<number>(currentPage);
    const [underPageNum, setUnderPageNum] = useState<number | null>(null);
    const [fadeTransitioning, setFadeTransitioning] = useState(false);

    // Interactive highlight state
    const [previewRects, setPreviewRects] = useState<PdfHighlightRect[]>([]);
    const [selectedHighlightId, setSelectedHighlightId] = useState<string | null>(null);
    const [isPanDragging, setIsPanDragging] = useState(false);

    // Focal zoom & pan state (ref for 120 FPS + throttled callback for toolbar badge)
    const zoomRef = useRef<{ scale: number; panX: number; panY: number }>({
      scale: 1,
      panX: 0,
      panY: 0,
    });
    const spacePressedRef = useRef(false);
    const drawModeRef = useRef(drawMode);
    drawModeRef.current = drawMode;
    const drawPanModeRef = useRef(drawPanMode);
    drawPanModeRef.current = drawPanMode;

    // LRU Canvas Cache per pdfDoc
    const cacheRef = useRef<PdfCanvasCache>(new PdfCanvasCache(pdfProfile));
    useEffect(() => {
      cacheRef.current.updateProfile(pdfProfile);
    }, [pdfProfile]);

    useEffect(() => {
      const cache = cacheRef.current;
      return () => {
        cache.clear();
      };
    }, [pdfDoc]);

    // Pre-indexed highlights map by page (only recomputed when highlights mutate!)
    const highlightsByPage = useMemo(
      () => buildHighlightsByPageMap(highlights, 'pdf'),
      [highlights],
    );

    // Pre-indexed strokes map by page for PDF mode
    const strokesByPage = useMemo(() => {
      const map = new Map<number, BookDrawingStroke[]>();
      for (const s of bookStrokes) {
        if (s.sourceMode !== 'pdf') continue;
        const list = map.get(s.page);
        if (list) list.push(s);
        else map.set(s.page, [s]);
      }
      return map;
    }, [bookStrokes]);

    // Measure container dimensions
    const updateDimensions = useCallback(() => {
      const el = containerRef.current;
      if (!el) return;
      const w = Math.max(200, el.clientWidth - 48);
      const h = Math.max(200, el.clientHeight - 48);
      setViewportSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
    }, []);

    useLayoutEffect(() => {
      updateDimensions();
    }, [updateDimensions]);

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      const ro = new ResizeObserver(updateDimensions);
      ro.observe(el);
      return () => ro.disconnect();
    }, [updateDimensions]);

    // Measure PDF page 1 aspect ratio once per document
    useEffect(() => {
      if (!pdfDoc) return;
      let cancelled = false;
      pdfDoc
        .getPage(1)
        .then((page) => {
          if (cancelled) return;
          const vp = page.getViewport({ scale: 1 });
          if (vp.width > 0 && vp.height > 0) {
            setPageAspect(vp.width / vp.height);
          }
          try {
            page.cleanup();
          } catch {
            // ignore
          }
        })
        .catch(() => undefined);
      return () => {
        cancelled = true;
      };
    }, [pdfDoc]);

    // Compute CSS page box size
    const pageBox = useMemo(() => {
      if (doublePage && pages.length > 1) {
        const halfW = Math.max(120, (viewportSize.w - SPREAD_GAP) / 2);
        if (fitMode === 'width') {
          const w = Math.round(halfW * baseZoom);
          return { w, h: Math.round(w / pageAspect) };
        }
        const h = Math.min(viewportSize.h * baseZoom, halfW / pageAspect);
        return { w: Math.round(h * pageAspect), h: Math.round(h) };
      }

      if (fitMode === 'width') {
        const w = Math.max(160, Math.round(viewportSize.w * baseZoom));
        return { w, h: Math.round(w / pageAspect) };
      }
      if (fitMode === 'manual') {
        const baseH = Math.min(viewportSize.h, viewportSize.w / pageAspect);
        const h = Math.max(180, Math.round(baseH * baseZoom));
        return { w: Math.round(h * pageAspect), h };
      }
      // fitMode === 'height'
      const h = Math.min(viewportSize.h * baseZoom, (viewportSize.w * baseZoom) / pageAspect);
      return { w: Math.max(160, Math.round(h * pageAspect)), h: Math.max(200, Math.round(h)) };
    }, [viewportSize, pageAspect, fitMode, baseZoom, doublePage, pages.length]);

    const pageBoxRef = useRef(pageBox);
    pageBoxRef.current = pageBox;

    // Apply GPU focal zoom & pan transform (supports overflow & drawMode panning at any zoom)
    const applyZoomTransform = useCallback(
      (scale: number, panX: number, panY: number) => {
        const clampedScale = clamp(scale, PDF_MIN_ZOOM, PDF_MAX_ZOOM);
        const box = pageBoxRef.current;
        const containerEl = containerRef.current;
        const containerW = containerEl ? containerEl.clientWidth : box.w;
        const containerH = containerEl ? containerEl.clientHeight : box.h;

        const renderedW = box.w * clampedScale;
        const renderedH = box.h * clampedScale;
        const overflowX = Math.max(0, (renderedW - containerW) * 0.5);
        const overflowY = Math.max(0, (renderedH - containerH) * 0.5);
        const isDraw = drawModeRef.current;

        const allowPanX = clampedScale > 1.01 || overflowX > 1 || isDraw;
        const allowPanY = clampedScale > 1.01 || overflowY > 1 || isDraw;

        const maxPanX = allowPanX
          ? Math.max(overflowX + (clampedScale > 1.01 || overflowX > 1 ? 80 : 0), isDraw ? 120 : 0)
          : 0;
        const maxPanY = allowPanY
          ? Math.max(overflowY + (clampedScale > 1.01 || overflowY > 1 ? 90 : 0), isDraw ? 180 : 0)
          : 0;

        const nextPanX = allowPanX ? clamp(panX, -maxPanX, maxPanX) : 0;
        const nextPanY = allowPanY ? clamp(panY, -maxPanY, maxPanY) : 0;

        zoomRef.current = { scale: clampedScale, panX: nextPanX, panY: nextPanY };
        const el = zoomStageRef.current;
        if (el) {
          el.style.transform =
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

    // Re-clamp pan cleanly when leaving drawMode or when page dimensions change
    useEffect(() => {
      const { scale, panX, panY } = zoomRef.current;
      applyZoomTransform(scale, panX, panY);
    }, [drawMode, pageBox.w, pageBox.h, applyZoomTransform]);

    // Reset zoom/pan cleanly when switching pages
    const prevPageForZoomRef = useRef(currentPage);
    useEffect(() => {
      if (prevPageForZoomRef.current !== currentPage) {
        prevPageForZoomRef.current = currentPage;
        setSelectedHighlightId(null);
        setPreviewRects([]);
        if (!drawMode) {
          if (
            zoomRef.current.scale > 1.01 ||
            zoomRef.current.panX !== 0 ||
            zoomRef.current.panY !== 0
          ) {
            applyZoomTransform(1, 0, 0);
          }
        } else if (zoomRef.current.panX !== 0 || zoomRef.current.panY !== 0) {
          // Keep zoom level in drawMode, re-center the new page cleanly
          applyZoomTransform(zoomRef.current.scale, 0, 0);
        }
      }
    }, [currentPage, drawMode, applyZoomTransform]);

    // Track Space key for desktop drag-pan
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

    /* ---------------------------------------------------------------------- */
    /* 5-Layer Optical 3D Page-Curl GPU Engine                                */
    /* ---------------------------------------------------------------------- */

    const curlRef = useRef<CurlState>({
      active: false,
      dir: 1,
      fromPage: currentPage,
      toPage: currentPage,
      p: 0,
      animating: false,
      rafId: null,
      startTime: 0,
      duration: 385,
      fromP: 0,
      targetP: 1,
      commitOnEnd: true,
    });
    // Authoritative logical page that updates synchronously during rapid page turns
    // so rapid → / ← clicks never compute stale directions against lagging React state.
    const logicalPageRef = useRef<number>(currentPage);
    const pendingCommittedPageRef = useRef<number | null>(null);
    const frontRenderedPageRef = useRef<number>(0);
    const curlGenRef = useRef<number>(0);
    const curlLayersReadyRef = useRef<boolean>(false);
    const frontRenderGenRef = useRef<number>(0);
    const lastTurnAtRef = useRef<number>(0);
    const renderActiveRef = useRef(false);
    const prefetchTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

    useEffect(() => {
      if (pendingCommittedPageRef.current !== null) {
        if (currentPage === pendingCommittedPageRef.current) {
          pendingCommittedPageRef.current = null;
        } else {
          // Stale intermediate React render while rapid turns were committing — ignore
          return;
        }
      }
      if (!curlRef.current.active) {
        logicalPageRef.current = currentPage;
      }
    }, [currentPage]);

    const resetCurlDom = useCallback(() => {
      if (frontClipRef.current) {
        frontClipRef.current.style.transform = 'translate3d(0px, 0px, 0px)';
      }
      if (frontFaceRef.current) {
        frontFaceRef.current.style.transform = 'translate3d(0px, 0px, 0px)';
      }
      if (underLayerRef.current) {
        underLayerRef.current.style.opacity = '0';
        underLayerRef.current.style.visibility = 'hidden';
      }
      if (frontFoldShadeRef.current) frontFoldShadeRef.current.style.opacity = '0';
      if (curlFlapRef.current) {
        curlFlapRef.current.style.opacity = '0';
        curlFlapRef.current.style.transform = 'translate3d(0px, 0px, 0px) scaleX(0)';
      }
      if (flapUnderShadowRef.current) flapUnderShadowRef.current.style.opacity = '0';
      if (castShadowRef.current) castShadowRef.current.style.opacity = '0';
      if (spineGutterRef.current) spineGutterRef.current.style.opacity = '0';
      if (pageWrapRef.current) {
        pageWrapRef.current.style.transform = 'translate3d(0px, 0px, 0px)';
      }
    }, []);

    const applyCurlFrame = useCallback((pRaw: number) => {
      const p = clamp(pRaw, 0, 1);
      const w = pageBoxRef.current.w;
      const offset = w * p;
      const foldX = w * (1 - p);
      const arc = Math.sin(p * Math.PI);
      const backFlapW = w * (0.31 * arc * (0.65 + 0.35 * p));
      const backFlapLeft = Math.max(0, foldX - backFlapW);

      if (underLayerRef.current) {
        underLayerRef.current.style.visibility = 'visible';
        underLayerRef.current.style.opacity = '1';
      }
      // 1. Counter-translate clip (front page pixels never deform!)
      if (frontClipRef.current) {
        frontClipRef.current.style.transform = `translate3d(${-offset}px, 0px, 0px)`;
      }
      if (frontFaceRef.current) {
        frontFaceRef.current.style.transform = `translate3d(${offset}px, 0px, 0px)`;
      }
      // 2. Front curvature shade (34px)
      if (frontFoldShadeRef.current) {
        frontFoldShadeRef.current.style.transform = `translate3d(${foldX - 34}px, 0px, 0px)`;
        frontFoldShadeRef.current.style.opacity = String(
          p > 0.002 && p < 0.998 ? 0.28 + arc * 0.65 : 0,
        );
      }
      // 3. Cylindrical curled back-of-paper flap + mirrored ghost canvas
      if (curlFlapRef.current) {
        const scaleX = Math.max(0.001, (backFlapW + 0.85) / CURL_FLAP_BASE_W);
        curlFlapRef.current.style.transform = `translate3d(${backFlapLeft}px, 0px, 0px) scaleX(${scaleX})`;
        curlFlapRef.current.style.opacity = p > 0.004 && p < 0.996 ? '1' : '0';
      }
      // 4. Shadow under lifted flap (26px)
      if (flapUnderShadowRef.current) {
        flapUnderShadowRef.current.style.transform = `translate3d(${backFlapLeft - 26}px, 0px, 0px)`;
        const flapShadowOp = Math.min(1, arc * 1.05) * Math.min(1, backFlapLeft / 18);
        flapUnderShadowRef.current.style.opacity = String(p > 0.004 && p < 0.996 ? flapShadowOp : 0);
      }
      // 5. Cast shadow on revealed page below (78px)
      if (castShadowRef.current) {
        castShadowRef.current.style.transform = `translate3d(${foldX - 0.5}px, 0px, 0px) scaleX(${0.55 + arc * 0.65})`;
        castShadowRef.current.style.opacity = String(
          p > 0.002 && p < 0.998 ? Math.min(1, arc * 1.15) : 0,
        );
      }
      // 6. Left spine crease (18px)
      if (spineGutterRef.current) {
        spineGutterRef.current.style.opacity = String(
          p > 0.005 && p < 0.995 ? 0.3 + arc * 0.7 : 0,
        );
      }
    }, []);

    const schedulePrefetch = useCallback(
      (pageNum: number) => {
        for (const id of prefetchTimersRef.current) clearTimeout(id);
        prefetchTimersRef.current = [];
        if (!pdfDoc || !pdfProfile.allowPrefetch || totalPages <= 1) return;

        const box = pageBoxRef.current;
        const scheduleOne = (target: number, delayMs: number) => {
          if (target < 1 || target > totalPages) return;
          const timer = setTimeout(() => {
            if (renderActiveRef.current || curlRef.current.active) return;
            void cacheRef.current.renderPage(pdfDoc, target, box.w, box.h).catch(() => undefined);
          }, delayMs);
          prefetchTimersRef.current.push(timer);
        };

        // Prefetch inteligente: +1 em 55ms, -1 em 185ms
        scheduleOne(pageNum + 1, 55);
        scheduleOne(pageNum - 1, 185);
      },
      [pdfDoc, pdfProfile.allowPrefetch, totalPages],
    );

    // Paint current page canvas whenever currentPage, pdfDoc, or pageBox changes (and not curling)
    const renderFrontPageImmediate = useCallback(
      async (pageNum: number) => {
        if (!pdfDoc || doublePage || pageNum < 1 || pageNum > totalPages) return;
        const box = pageBoxRef.current;
        const myRenderGen = ++frontRenderGenRef.current;
        renderActiveRef.current = true;
        try {
          const entry = await cacheRef.current.renderPage(pdfDoc, pageNum, box.w, box.h);
          if (curlRef.current.active || frontRenderGenRef.current !== myRenderGen) return;
          if (logicalPageRef.current !== pageNum) return;
          if (frontCanvasRef.current) {
            copyCanvasPixels(entry.canvas, frontCanvasRef.current);
            frontRenderedPageRef.current = pageNum;
          }
          if (backGhostCanvasRef.current) {
            copyCanvasPixels(entry.canvas, backGhostCanvasRef.current);
          }
          setFrontPageNum(pageNum);
          paintInkCanvas(
            frontInkCanvasRef.current,
            box.w,
            box.h,
            strokesByPage.get(pageNum) ?? [],
            readingTheme,
            drawingsVisible,
          );
          schedulePrefetch(pageNum);
        } catch (err) {
          console.error('Erro ao renderizar página PDF:', err);
        } finally {
          if (frontRenderGenRef.current === myRenderGen) {
            renderActiveRef.current = false;
          }
        }
      },
      [pdfDoc, doublePage, totalPages, strokesByPage, readingTheme, drawingsVisible, schedulePrefetch],
    );

    useEffect(() => {
      if (!pdfDoc || doublePage || totalPages <= 0) return;
      if (curlRef.current.active) return;
      if (
        pendingCommittedPageRef.current !== null &&
        currentPage !== pendingCommittedPageRef.current
      ) {
        return;
      }
      void renderFrontPageImmediate(currentPage);
    }, [pdfDoc, doublePage, totalPages, currentPage, pageBox.w, pageBox.h, renderFrontPageImmediate]);

    // Repaint ink canvas whenever strokes, theme, or visibility changes
    useEffect(() => {
      if (doublePage) return;
      paintInkCanvas(
        frontInkCanvasRef.current,
        pageBox.w,
        pageBox.h,
        strokesByPage.get(frontPageNum) ?? [],
        readingTheme,
        drawingsVisible,
      );
      if (underPageNum !== null) {
        paintInkCanvas(
          underInkCanvasRef.current,
          pageBox.w,
          pageBox.h,
          strokesByPage.get(underPageNum) ?? [],
          readingTheme,
          drawingsVisible,
        );
      }
    }, [
      doublePage,
      pageBox.w,
      pageBox.h,
      frontPageNum,
      underPageNum,
      strokesByPage,
      readingTheme,
      drawingsVisible,
    ]);

    // Synchronous zero-jump handover at end of curl animation
    const finishCurlSynchronously = useCallback(
      (commit: boolean) => {
        const curl = curlRef.current;
        if (!curl.active) return;
        // Invalidate any in-flight async prepareCurlLayers from this curl
        curlGenRef.current += 1;
        if (curl.rafId !== null) {
          cancelAnimationFrame(curl.rafId);
          curl.rafId = null;
        }

        const { dir, fromPage, toPage } = curl;
        const box = pageBoxRef.current;
        const finalPage = commit ? toPage : fromPage;
        const layersReady = curlLayersReadyRef.current;

        if (layersReady) {
          if (dir === 1 && commit) {
            // Copy underCanvas (toPage) synchronously into frontCanvas before hiding under-layer!
            if (underCanvasRef.current && frontCanvasRef.current) {
              copyCanvasPixels(underCanvasRef.current, frontCanvasRef.current);
              frontRenderedPageRef.current = toPage;
            }
            if (frontCanvasRef.current && backGhostCanvasRef.current) {
              copyCanvasPixels(frontCanvasRef.current, backGhostCanvasRef.current);
            }
          } else if (dir === -1 && commit) {
            // Backward commit: frontCanvasRef already displays toPage
            frontRenderedPageRef.current = toPage;
          } else if (dir === -1 && !commit) {
            // Cancelled backward turn: restore fromPage from underCanvas back onto frontCanvas
            if (underCanvasRef.current && frontCanvasRef.current) {
              copyCanvasPixels(underCanvasRef.current, frontCanvasRef.current);
              frontRenderedPageRef.current = fromPage;
            }
            if (frontCanvasRef.current && backGhostCanvasRef.current) {
              copyCanvasPixels(frontCanvasRef.current, backGhostCanvasRef.current);
            }
          }
        } else if (commit) {
          // Interrupted while prepareCurlLayers was still rendering: use cache immediately if available
          const cached =
            cacheRef.current.get(finalPage, box.w, box.h) ??
            cacheRef.current.getAnyForPage(finalPage);
          if (cached && frontCanvasRef.current) {
            copyCanvasPixels(cached.canvas, frontCanvasRef.current);
            frontRenderedPageRef.current = finalPage;
            if (backGhostCanvasRef.current) {
              copyCanvasPixels(cached.canvas, backGhostCanvasRef.current);
            }
          }
        }

        // Synchronously repaint front ink layer for finalPage BEFORE hiding under-layer
        paintInkCanvas(
          frontInkCanvasRef.current,
          box.w,
          box.h,
          strokesByPage.get(finalPage) ?? [],
          readingTheme,
          drawingsVisible,
        );

        curl.active = false;
        curl.animating = false;
        curlLayersReadyRef.current = false;
        logicalPageRef.current = finalPage;
        resetCurlDom();
        setFrontPageNum(finalPage);
        setUnderPageNum(null);

        if (commit) {
          pendingCommittedPageRef.current = finalPage;
          onCommitPage(finalPage);
          schedulePrefetch(finalPage);
        }
      },
      [strokesByPage, readingTheme, drawingsVisible, resetCurlDom, onCommitPage, schedulePrefetch],
    );

    const runCurlAnimation = useCallback(
      (fromP: number, targetP: number, durationMs: number, commitOnEnd: boolean) => {
        const curl = curlRef.current;
        if (curl.rafId !== null) cancelAnimationFrame(curl.rafId);
        curl.animating = true;
        curl.fromP = fromP;
        curl.targetP = targetP;
        curl.duration = Math.max(90, durationMs);
        curl.startTime = performance.now();
        curl.commitOnEnd = commitOnEnd;

        const step = (now: number) => {
          const tNorm = clamp((now - curl.startTime) / curl.duration, 0, 1);
          // Smooth cubic ease-out approximating cubic-bezier(0.22, 0.61, 0.36, 1)
          const eased = 1 - Math.pow(1 - tNorm, 3);
          const nextP = curl.fromP + (curl.targetP - curl.fromP) * eased;
          curl.p = nextP;
          applyCurlFrame(nextP);

          if (tNorm < 1) {
            curl.rafId = requestAnimationFrame(step);
          } else {
            curl.rafId = null;
            finishCurlSynchronously(commitOnEnd);
          }
        };

        curl.rafId = requestAnimationFrame(step);
      },
      [applyCurlFrame, finishCurlSynchronously],
    );

    const prepareCurlLayers = useCallback(
      async (dir: 1 | -1, fromPage: number, toPage: number, gen: number): Promise<boolean> => {
        if (!pdfDoc) return false;
        const box = pageBoxRef.current;

        // Ensure frontCanvas actually holds fromPage (important after rapid interrupted turns)
        let fromEntry: CachedPageRender | null = null;
        if (frontRenderedPageRef.current !== fromPage) {
          fromEntry =
            cacheRef.current.get(fromPage, box.w, box.h) ??
            cacheRef.current.getAnyForPage(fromPage);
          if (!fromEntry) {
            fromEntry = await cacheRef.current.renderPage(pdfDoc, fromPage, box.w, box.h);
          }
          if (curlGenRef.current !== gen) return false;
        }

        let toEntry: CachedPageRender | null =
          cacheRef.current.get(toPage, box.w, box.h) ?? cacheRef.current.getAnyForPage(toPage);
        if (!toEntry) {
          toEntry = await cacheRef.current.renderPage(pdfDoc, toPage, box.w, box.h);
        }
        if (curlGenRef.current !== gen) return false;
        if (!toEntry || !frontCanvasRef.current || !underCanvasRef.current) return false;

        if (fromEntry) {
          copyCanvasPixels(fromEntry.canvas, frontCanvasRef.current);
          frontRenderedPageRef.current = fromPage;
        }

        if (dir === 1) {
          // Forward: current page stays on front, next page goes on under-layer
          copyCanvasPixels(toEntry.canvas, underCanvasRef.current);
          if (backGhostCanvasRef.current) {
            copyCanvasPixels(frontCanvasRef.current, backGhostCanvasRef.current);
          }
          setFrontPageNum(fromPage);
          setUnderPageNum(toPage);
          paintInkCanvas(
            frontInkCanvasRef.current,
            box.w,
            box.h,
            strokesByPage.get(fromPage) ?? [],
            readingTheme,
            drawingsVisible,
          );
          paintInkCanvas(
            underInkCanvasRef.current,
            box.w,
            box.h,
            strokesByPage.get(toPage) ?? [],
            readingTheme,
            drawingsVisible,
          );
        } else {
          // Backward: current page moves to under-layer, previous page goes on front and unrolls 1 -> 0
          copyCanvasPixels(frontCanvasRef.current, underCanvasRef.current);
          copyCanvasPixels(toEntry.canvas, frontCanvasRef.current);
          frontRenderedPageRef.current = toPage;
          if (backGhostCanvasRef.current) {
            copyCanvasPixels(toEntry.canvas, backGhostCanvasRef.current);
          }
          setFrontPageNum(toPage);
          setUnderPageNum(fromPage);
          paintInkCanvas(
            frontInkCanvasRef.current,
            box.w,
            box.h,
            strokesByPage.get(toPage) ?? [],
            readingTheme,
            drawingsVisible,
          );
          paintInkCanvas(
            underInkCanvasRef.current,
            box.w,
            box.h,
            strokesByPage.get(fromPage) ?? [],
            readingTheme,
            drawingsVisible,
          );
        }

        curlLayersReadyRef.current = true;
        return true;
      },
      [pdfDoc, strokesByPage, readingTheme, drawingsVisible],
    );

    const animateToPage = useCallback(
      (targetPage: number) => {
        if (totalPages <= 0) return;
        const curl = curlRef.current;
        let wasChained = false;

        if (curl.active) {
          // Commit active curl synchronously and immediately start the next turn cleanly
          finishCurlSynchronously(true);
          wasChained = true;
        }

        const fromPage = logicalPageRef.current;
        const clamped = clamp(Math.floor(targetPage), 1, totalPages);
        if (clamped === fromPage) return;

        const now = performance.now();
        const isRapid = wasChained || now - lastTurnAtRef.current < 420;
        lastTurnAtRef.current = now;

        // Reduced motion fallback (smooth 150ms fade) or non-adjacent jump / doublePage
        if (doublePage || Math.abs(clamped - fromPage) !== 1 || prefersReducedMotion()) {
          logicalPageRef.current = clamped;
          pendingCommittedPageRef.current = clamped;
          if (prefersReducedMotion() && !doublePage) {
            setFadeTransitioning(true);
            onCommitPage(clamped);
            setTimeout(() => setFadeTransitioning(false), 150);
          } else {
            onCommitPage(clamped);
          }
          return;
        }

        const dir: 1 | -1 = clamped > fromPage ? 1 : -1;
        const myGen = ++curlGenRef.current;
        curlLayersReadyRef.current = false;
        curl.active = true;
        curl.dir = dir;
        curl.fromPage = fromPage;
        curl.toPage = clamped;

        void prepareCurlLayers(dir, fromPage, clamped, myGen).then((ready) => {
          if (curlGenRef.current !== myGen) return;
          if (!ready) {
            curl.active = false;
            curlLayersReadyRef.current = false;
            logicalPageRef.current = clamped;
            pendingCommittedPageRef.current = clamped;
            onCommitPage(clamped);
            return;
          }
          const startP = dir === 1 ? 0 : 1;
          const endP = dir === 1 ? 1 : 0;
          curl.p = startP;
          applyCurlFrame(startP);
          runCurlAnimation(startP, endP, isRapid ? 210 : 385, true);
        });
      },
      [
        totalPages,
        doublePage,
        finishCurlSynchronously,
        onCommitPage,
        prepareCurlLayers,
        applyCurlFrame,
        runCurlAnimation,
      ],
    );

    const stepPage = useCallback(
      (delta: 1 | -1) => {
        if (totalPages <= 0) return;
        const curl = curlRef.current;
        if (curl.active) {
          finishCurlSynchronously(true);
        }
        const nextTarget = clamp(logicalPageRef.current + delta, 1, totalPages);
        if (nextTarget === logicalPageRef.current) return;
        animateToPage(nextTarget);
      },
      [totalPages, finishCurlSynchronously, animateToPage],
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

    /* ---------------------------------------------------------------------- */
    /* Unified PointerEvents: Draw / Erase / Word-Snap Highlight / Pinch-Zoom / Curl Drag */
    /* ---------------------------------------------------------------------- */

    const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
    const multiTouchRef = useRef(false);
    const pinchRef = useRef<{
      startDist: number;
      startScale: number;
      startPanX: number;
      startPanY: number;
      startFocalX: number;
      startFocalY: number;
    } | null>(null);

    const panDragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      startPanX: number;
      startPanY: number;
    } | null>(null);

    const liveStrokeRef = useRef<LiveStrokeState | null>(null);
    const eraserPointsRef = useRef<Array<[number, number]>>([]);
    const eraserHitSetRef = useRef<Set<string>>(new Set());

    const hlDragRef = useRef<{
      pointerId: number;
      ox: number;
      oy: number;
      cx: number;
      cy: number;
      geom: PageWordGeometry | null;
      existingRects: PdfHighlightRect[];
      latestRects: PdfHighlightRect[] | null;
      rafScheduled: boolean;
    } | null>(null);

    const curlDragRef = useRef<{
      pointerId: number;
      startX: number;
      startY: number;
      lastX: number;
      lastTime: number;
      vx: number;
      mode: 'pending' | 'curl' | 'rubber';
      dir: 1 | -1;
      ready: boolean;
    } | null>(null);

    /** Maps viewport client (x, y) through inverse focal-zoom transform to normalized [0..1] page coords */
    const clientToPageNormalized = useCallback((clientX: number, clientY: number): [number, number] => {
      const stageEl = zoomStageRef.current;
      const wrapEl = pageWrapRef.current;
      if (!wrapEl) return [0, 0];

      if (stageEl) {
        const containerBounds = containerRef.current?.getBoundingClientRect();
        const wrapBounds = wrapEl.getBoundingClientRect();
        // Since wrapBounds already reflects the live CSS transform (scale + pan),
        // normalizing directly against wrapBounds is exact across any zoom & scroll!
        if (wrapBounds.width > 1 && wrapBounds.height > 1) {
          return [
            clamp((clientX - wrapBounds.left) / wrapBounds.width, 0, 1),
            clamp((clientY - wrapBounds.top) / wrapBounds.height, 0, 1),
          ];
        }
        if (containerBounds) {
          const cx = containerBounds.left + containerBounds.width * 0.5;
          const cy = containerBounds.top + containerBounds.height * 0.5;
          const { scale, panX, panY } = zoomRef.current;
          const lx = cx + (clientX - cx - panX) / scale;
          const ly = cy + (clientY - cy - panY) / scale;
          return [
            clamp((lx - wrapBounds.left) / Math.max(1, pageBoxRef.current.w), 0, 1),
            clamp((ly - wrapBounds.top) / Math.max(1, pageBoxRef.current.h), 0, 1),
          ];
        }
      }
      return [0, 0];
    }, []);

    const discardOrCommitInProgressStroke = useCallback(() => {
      const live = liveStrokeRef.current;
      if (!live) return;
      liveStrokeRef.current = null;
      const elapsed = performance.now() - live.startedAt;
      // Anti-stray-dot guard: discard if < 200ms OR < 14 points when 2nd finger/zoom starts!
      if (elapsed >= 200 && live.points.length >= 14) {
        addStroke({
          bookId,
          page: frontPageNum,
          sourceMode: 'pdf',
          tool: live.tool,
          color: live.color,
          width: live.width,
          points: live.points,
        });
      } else {
        // Erase provisional ink immediately
        paintInkCanvas(
          frontInkCanvasRef.current,
          pageBoxRef.current.w,
          pageBoxRef.current.h,
          strokesByPage.get(frontPageNum) ?? [],
          readingTheme,
          drawingsVisible,
        );
      }
    }, [addStroke, bookId, frontPageNum, strokesByPage, readingTheme, drawingsVisible]);

    // Wheel handler:
    // - Ctrl/Meta + Wheel: focal zoom around cursor
    // - Shift + Wheel: horizontal pan/scroll
    // - Wheel (without Shift): vertical pan/scroll (+ native trackpad deltaX)
    useEffect(() => {
      const container = containerRef.current;
      if (!container) return;

      const handleWheel = (e: WheelEvent) => {
        if (e.ctrlKey || e.metaKey) {
          e.preventDefault();
          onUserActivity?.();

          if (liveStrokeRef.current) {
            discardOrCommitInProgressStroke();
          }

          const bounds = container.getBoundingClientRect();
          const cx = bounds.left + bounds.width * 0.5;
          const cy = bounds.top + bounds.height * 0.5;

          const { scale: s0, panX: pan0X, panY: pan0Y } = zoomRef.current;
          const deltaY = normalizeWheelDelta(e.deltaY, e.deltaMode);
          const zoomFactor = Math.exp(-deltaY * 0.0042);
          const s1 = clamp(s0 * zoomFactor, PDF_MIN_ZOOM, PDF_MAX_ZOOM);
          const ratio = s1 / s0;

          const nextPanX = e.clientX - cx - (e.clientX - cx - pan0X) * ratio;
          const nextPanY = e.clientY - cy - (e.clientY - cy - pan0Y) * ratio;
          applyZoomTransform(s1, nextPanX, nextPanY);
          return;
        }

        const { scale, panX, panY } = zoomRef.current;
        const box = pageBoxRef.current;
        const hasOverflow =
          box.w * scale > container.clientWidth + 2 || box.h * scale > container.clientHeight + 2;
        const canWheelPan = drawModeRef.current || scale > 1.01 || hasOverflow;
        if (!canWheelPan) return;

        e.preventDefault();
        onUserActivity?.();

        const dx = normalizeWheelDelta(e.deltaX, e.deltaMode);
        const dy = normalizeWheelDelta(e.deltaY, e.deltaMode);

        if (e.shiftKey) {
          const horizontalDelta = Math.abs(dx) >= Math.abs(dy) ? dx : dy;
          applyZoomTransform(scale, panX - horizontalDelta, panY);
        } else {
          applyZoomTransform(scale, panX - dx, panY - dy);
        }
      };

      container.addEventListener('wheel', handleWheel, { passive: false });
      return () => container.removeEventListener('wheel', handleWheel);
    }, [applyZoomTransform, discardOrCommitInProgressStroke, onUserActivity]);

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (doublePage || !pdfDoc) return;
      onUserActivity?.();

      // Track active pointers for 2-finger pinch zoom
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (activePointersRef.current.size >= 2) {
        // Entering 2-finger pinch zoom!
        multiTouchRef.current = true;
        discardOrCommitInProgressStroke();
        eraserPointsRef.current = [];
        eraserHitSetRef.current.clear();
        hlDragRef.current = null;
        curlDragRef.current = null;
        setPreviewRects([]);

        const pts = Array.from(activePointersRef.current.values());
        const dist = Math.max(12, Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y));
        pinchRef.current = {
          startDist: dist,
          startScale: zoomRef.current.scale,
          startPanX: zoomRef.current.panX,
          startPanY: zoomRef.current.panY,
          startFocalX: (pts[0]!.x + pts[1]!.x) * 0.5,
          startFocalY: (pts[0]!.y + pts[1]!.y) * 0.5,
        };
        return;
      }

      if (multiTouchRef.current) return;

      // Middle mouse button, Space+Drag, or dedicated Move (panMode) in drawMode -> smooth focal pan (never draws)
      if (
        e.button === 1 ||
        (e.button === 0 && (spacePressedRef.current || (drawMode && drawPanMode)))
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
        };
        return;
      }

      if (e.button !== 0) return;

      // Close any open highlight popover on background pointerdown
      if (selectedHighlightId) {
        setSelectedHighlightId(null);
      }

      // 1) MODO CADERNO (Desenho / Borracha)
      if (drawMode) {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const normPt = clientToPageNormalized(e.clientX, e.clientY);

        if (drawTool === 'eraser') {
          eraserPointsRef.current = [normPt];
          eraserHitSetRef.current = new Set();
          const pageStrokes = strokesByPage.get(frontPageNum) ?? [];
          const aspect = pageBoxRef.current.h / Math.max(1, pageBoxRef.current.w);
          const hits = findStrokesHitByEraser(pageStrokes, [normPt], 0.028, aspect);
          for (const id of hits) eraserHitSetRef.current.add(id);
          if (hits.length > 0) {
            paintInkCanvas(
              frontInkCanvasRef.current,
              pageBoxRef.current.w,
              pageBoxRef.current.h,
              pageStrokes,
              readingTheme,
              drawingsVisible,
              eraserHitSetRef.current,
            );
          }
        } else {
          const width = resolveStrokeWidth(drawTool, drawWidthPreset);
          const stroke: LiveStrokeState = {
            tool: drawTool,
            color: drawColor,
            width,
            points: [normPt],
            startedAt: performance.now(),
          };
          liveStrokeRef.current = stroke;
          paintInkCanvas(
            frontInkCanvasRef.current,
            pageBoxRef.current.w,
            pageBoxRef.current.h,
            strokesByPage.get(frontPageNum) ?? [],
            readingTheme,
            drawingsVisible,
            undefined,
            stroke,
          );
        }
        return;
      }

      // 2) MODO GRIFO WORD-SNAPPED
      if (highlighterActive) {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const [ox, oy] = clientToPageNormalized(e.clientX, e.clientY);
        const pageHls = highlightsByPage.get(frontPageNum) ?? [];
        const existingRects: PdfHighlightRect[] = [];
        for (const h of pageHls) {
          existingRects.push(...getHighlightPdfRects(h));
        }

        const dragState = {
          pointerId: e.pointerId,
          ox,
          oy,
          cx: ox,
          cy: oy,
          geom: null as PageWordGeometry | null,
          existingRects,
          latestRects: null as PdfHighlightRect[] | null,
          rafScheduled: false,
        };
        hlDragRef.current = dragState;

        void getPageWordGeometry(pdfDoc, frontPageNum).then((geom) => {
          if (hlDragRef.current === dragState) {
            dragState.geom = geom;
            const rects = resolveStrictPdfWordSelection(
              dragState.ox,
              dragState.oy,
              dragState.cx,
              dragState.cy,
              geom,
              dragState.existingRects,
            );
            dragState.latestRects = rects;
            setPreviewRects(rects ?? []);
          }
        });
        return;
      }

      // 3) PAN QUANDO COM ZOOM ATIVO (!drawMode && scale > 1.03)
      if (zoomRef.current.scale > 1.03) {
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setIsPanDragging(true);
        panDragRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          startPanX: zoomRef.current.panX,
          startPanY: zoomRef.current.panY,
        };
        return;
      }

      // 4) ARRASTE HORIZONTAL PARA VIRADA 3D (Page-Curl) OU TOQUE PARA ALTERNAR CONTROLES
      if (!curlRef.current.active) {
        e.currentTarget.setPointerCapture(e.pointerId);
        curlDragRef.current = {
          pointerId: e.pointerId,
          startX: e.clientX,
          startY: e.clientY,
          lastX: e.clientX,
          lastTime: performance.now(),
          vx: 0,
          mode: 'pending',
          dir: 1,
          ready: false,
        };
      }
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (activePointersRef.current.has(e.pointerId)) {
        activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      // 2-finger focal pinch zoom
      if (activePointersRef.current.size >= 2 && pinchRef.current && containerRef.current) {
        const pts = Array.from(activePointersRef.current.values());
        const dist = Math.max(12, Math.hypot(pts[1]!.x - pts[0]!.x, pts[1]!.y - pts[0]!.y));
        const focalX = (pts[0]!.x + pts[1]!.x) * 0.5;
        const focalY = (pts[0]!.y + pts[1]!.y) * 0.5;
        const bounds = containerRef.current.getBoundingClientRect();
        const cx = bounds.left + bounds.width * 0.5;
        const cy = bounds.top + bounds.height * 0.5;

        const { startDist, startScale, startPanX, startPanY, startFocalX, startFocalY } =
          pinchRef.current;
        const s1 = clamp(startScale * (dist / startDist), PDF_MIN_ZOOM, PDF_MAX_ZOOM);
        const ratio = s1 / startScale;
        const nextPanX = focalX - cx - (startFocalX - cx - startPanX) * ratio;
        const nextPanY = focalY - cy - (startFocalY - cy - startPanY) * ratio;
        applyZoomTransform(s1, nextPanX, nextPanY);
        return;
      }

      if (multiTouchRef.current) return;

      // Active pan drag
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        const dx = e.clientX - panDragRef.current.startX;
        const dy = e.clientY - panDragRef.current.startY;
        applyZoomTransform(
          zoomRef.current.scale,
          panDragRef.current.startPanX + dx,
          panDragRef.current.startPanY + dy,
        );
        return;
      }

      // Active freehand draw / erase
      if (drawMode) {
        const normPt = clientToPageNormalized(e.clientX, e.clientY);
        if (drawTool === 'eraser' && eraserPointsRef.current.length > 0) {
          eraserPointsRef.current.push(normPt);
          const pageStrokes = strokesByPage.get(frontPageNum) ?? [];
          const aspect = pageBoxRef.current.h / Math.max(1, pageBoxRef.current.w);
          const hits = findStrokesHitByEraser(pageStrokes, [normPt], 0.028, aspect);
          let changed = false;
          for (const id of hits) {
            if (!eraserHitSetRef.current.has(id)) {
              eraserHitSetRef.current.add(id);
              changed = true;
            }
          }
          if (changed) {
            paintInkCanvas(
              frontInkCanvasRef.current,
              pageBoxRef.current.w,
              pageBoxRef.current.h,
              pageStrokes,
              readingTheme,
              drawingsVisible,
              eraserHitSetRef.current,
            );
          }
          return;
        }
        if (liveStrokeRef.current) {
          liveStrokeRef.current.points.push(normPt);
          paintInkCanvas(
            frontInkCanvasRef.current,
            pageBoxRef.current.w,
            pageBoxRef.current.h,
            strokesByPage.get(frontPageNum) ?? [],
            readingTheme,
            drawingsVisible,
            undefined,
            liveStrokeRef.current,
          );
        }
        return;
      }

      // Active word-snapped highlight drag (rAF throttled for 120 FPS)
      if (hlDragRef.current && hlDragRef.current.pointerId === e.pointerId) {
        const drag = hlDragRef.current;
        const [cx, cy] = clientToPageNormalized(e.clientX, e.clientY);
        drag.cx = cx;
        drag.cy = cy;
        if (drag.geom && !drag.rafScheduled) {
          drag.rafScheduled = true;
          requestAnimationFrame(() => {
            drag.rafScheduled = false;
            if (hlDragRef.current !== drag || !drag.geom) return;
            const rects = resolveStrictPdfWordSelection(
              drag.ox,
              drag.oy,
              drag.cx,
              drag.cy,
              drag.geom,
              drag.existingRects,
            );
            drag.latestRects = rects;
            setPreviewRects(rects ?? []);
          });
        }
        return;
      }

      // Active Page-Curl horizontal drag
      if (curlDragRef.current && curlDragRef.current.pointerId === e.pointerId) {
        const drag = curlDragRef.current;
        const dx = e.clientX - drag.startX;
        const dy = e.clientY - drag.startY;
        const now = performance.now();
        const dt = Math.max(1, now - drag.lastTime);
        drag.vx = (e.clientX - drag.lastX) / dt;
        drag.lastX = e.clientX;
        drag.lastTime = now;

        if (drag.mode === 'pending') {
          if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
          if (Math.abs(dy) > Math.abs(dx) * 1.15) {
            curlDragRef.current = null;
            return;
          }
          const dir: 1 | -1 = dx < 0 ? 1 : -1;
          const basePage = logicalPageRef.current;
          const targetPage = basePage + dir;
          if (targetPage < 1 || targetPage > totalPages || prefersReducedMotion()) {
            drag.mode = 'rubber';
            drag.dir = dir;
          } else {
            drag.mode = 'curl';
            drag.dir = dir;
            const myGen = ++curlGenRef.current;
            curlLayersReadyRef.current = false;
            curlRef.current.active = true;
            curlRef.current.dir = dir;
            curlRef.current.fromPage = basePage;
            curlRef.current.toPage = targetPage;
            void prepareCurlLayers(dir, basePage, targetPage, myGen).then((ok) => {
              if (curlDragRef.current === drag && curlGenRef.current === myGen) {
                drag.ready = ok;
              }
            });
          }
        }

        if (drag.mode === 'rubber' && pageWrapRef.current) {
          // Damped rubber-band capped at ±22px
          const damped = clamp(dx * 0.2, -22, 22);
          pageWrapRef.current.style.transform = `translate3d(${damped}px, 0px, 0px)`;
          return;
        }

        if (drag.mode === 'curl' && drag.ready) {
          const w = Math.max(120, pageBoxRef.current.w);
          const p = drag.dir === 1 ? clamp(-dx / w, 0, 1) : clamp(1 - dx / w, 0, 1);
          curlRef.current.p = p;
          applyCurlFrame(p);
        }
      }
    };

    const handlePointerUpOrCancel = (e: React.PointerEvent<HTMLDivElement>) => {
      activePointersRef.current.delete(e.pointerId);
      if (activePointersRef.current.size < 2) {
        pinchRef.current = null;
      }
      if (activePointersRef.current.size === 0 && multiTouchRef.current) {
        multiTouchRef.current = false;
        return;
      }
      if (multiTouchRef.current) return;

      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        panDragRef.current = null;
        setIsPanDragging(false);
        return;
      }

      // Finish freehand drawing / eraser
      if (drawMode) {
        if (drawTool === 'eraser') {
          const hitIds = Array.from(eraserHitSetRef.current);
          eraserPointsRef.current = [];
          eraserHitSetRef.current.clear();
          if (hitIds.length > 0) {
            eraseStrokes(bookId, frontPageNum, 'pdf', hitIds);
          }
          return;
        }
        if (liveStrokeRef.current) {
          const live = liveStrokeRef.current;
          liveStrokeRef.current = null;
          addStroke({
            bookId,
            page: frontPageNum,
            sourceMode: 'pdf',
            tool: live.tool,
            color: live.color,
            width: live.width,
            points: live.points,
          });
        }
        return;
      }

      // Finish word-snapped highlight drag
      if (hlDragRef.current && hlDragRef.current.pointerId === e.pointerId) {
        const drag = hlDragRef.current;
        hlDragRef.current = null;
        setPreviewRects([]);

        if (drag.geom) {
          const finalRects = resolveStrictPdfWordSelection(
            drag.ox,
            drag.oy,
            drag.cx,
            drag.cy,
            drag.geom,
            drag.existingRects,
          );
          if (finalRects && finalRects.length > 0) {
            onCreateHighlight(frontPageNum, finalRects);
          } else {
            // Check if user dragged over real text that was 100% covered by existing highlights
            const rawRects = resolveStrictPdfWordSelection(
              drag.ox,
              drag.oy,
              drag.cx,
              drag.cy,
              drag.geom,
              null,
            );
            if (rawRects && rawRects.length > 0) {
              onHighlightOverlap();
            }
          }
        }
        return;
      }

      // Finish Page-Curl drag or click-to-toggle controls
      if (curlDragRef.current && curlDragRef.current.pointerId === e.pointerId) {
        const drag = curlDragRef.current;
        curlDragRef.current = null;

        if (drag.mode === 'pending') {
          // Simple tap/click on page -> toggle HUD controls
          onPageTap?.();
          return;
        }

        if (drag.mode === 'rubber' && pageWrapRef.current) {
          const wrap = pageWrapRef.current;
          wrap.style.transition = 'transform 190ms cubic-bezier(0.22, 1, 0.36, 1)';
          wrap.style.transform = 'translate3d(0px, 0px, 0px)';
          setTimeout(() => {
            if (pageWrapRef.current) pageWrapRef.current.style.transition = '';
          }, 200);
          return;
        }

        if (drag.mode === 'curl') {
          if (!drag.ready) {
            curlRef.current.active = false;
            resetCurlDom();
            return;
          }
          const p = curlRef.current.p;
          const vx = drag.vx;
          const progressDragged = drag.dir === 1 ? p : 1 - p;
          const flickForward = drag.dir === 1 ? vx < -0.32 : vx > 0.32;
          const shouldCommit = progressDragged > 0.25 || (flickForward && progressDragged > 0.05);

          const targetP = drag.dir === 1 ? (shouldCommit ? 1 : 0) : shouldCommit ? 0 : 1;
          const remaining = Math.abs(targetP - p);
          const speedBoost = clamp(Math.abs(vx) * 180, 0, 140);
          const duration = clamp(Math.round(130 + remaining * 210 - speedBoost), 130, 340);

          runCurlAnimation(p, targetP, duration, shouldCommit);
        }
      }
    };

    const handleDoubleClick = () => {
      if (drawMode || highlighterActive) return;
      if (zoomRef.current.scale > 1.03) {
        resetZoom();
      }
    };

    const handleStageBackgroundPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.target !== e.currentTarget || doublePage || !pdfDoc) return;
      const canPanBg =
        e.button === 1 ||
        (e.button === 0 &&
          ((drawMode && drawPanModeRef.current) ||
            spacePressedRef.current ||
            zoomRef.current.scale > 1.03));
      if (!canPanBg) return;
      e.preventDefault();
      e.currentTarget.setPointerCapture(e.pointerId);
      setIsPanDragging(true);
      panDragRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startPanX: zoomRef.current.panX,
        startPanY: zoomRef.current.panY,
      };
    };

    const handleStageBackgroundPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        const dx = e.clientX - panDragRef.current.startX;
        const dy = e.clientY - panDragRef.current.startY;
        applyZoomTransform(
          zoomRef.current.scale,
          panDragRef.current.startPanX + dx,
          panDragRef.current.startPanY + dy,
        );
      }
    };

    const handleStageBackgroundPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
      if (panDragRef.current && panDragRef.current.pointerId === e.pointerId) {
        panDragRef.current = null;
        setIsPanDragging(false);
      }
    };

    const frontHighlights = highlightsByPage.get(frontPageNum) ?? [];
    const underHighlights = underPageNum !== null ? highlightsByPage.get(underPageNum) ?? [] : [];
    const activePreviewColor = HIGHLIGHT_COLORS[activeHighlightColor] ?? HIGHLIGHT_COLORS.amber;

    return (
      <div
        ref={containerRef}
        className={`pdf-curl-viewport ${drawMode ? 'is-draw-mode' : ''} ${
          drawMode && drawPanMode ? 'is-pan-mode' : ''
        } ${isPanDragging ? 'is-grabbing' : ''} ${highlighterActive ? 'is-hl-mode' : ''}`}
        style={{ backgroundColor: visuals.stageBg }}
        onPointerDown={handleStageBackgroundPointerDown}
        onPointerMove={handleStageBackgroundPointerMove}
        onPointerUp={handleStageBackgroundPointerUp}
        onPointerCancel={handleStageBackgroundPointerUp}
        onClick={(e) => {
          if (e.target === e.currentTarget && !drawMode && !highlighterActive) {
            setSelectedHighlightId(null);
            onPageTap?.();
          }
        }}
      >
        {loading && (
          <div className="reader-loading">
            <div className="spinner" />
            <p>{t('reader.loadingDoc')}</p>
            {streamStats && (
              <div className="stream-progress-wrap">
                <div className="stream-progress-track">
                  <div
                    className="stream-progress-fill"
                    style={{ width: `${streamStats.percent}%` }}
                  />
                </div>
                <span className="stream-progress-label">{streamStats.percent}%</span>
              </div>
            )}
          </div>
        )}

        {error && (
          <div className="reader-error">
            <AlertCircle size={48} className="error-icon" />
            <h3>{t('reader.openErrorTitle')}</h3>
            <p>{error}</p>
            <button className="btn btn-secondary" onClick={onBack}>
              {t('reader.backToLibrary')}
            </button>
          </div>
        )}

        {!loading && !error && pdfDoc && doublePage && pages.length > 1 && (
          <div className="pdf-curl-spread-row" style={{ gap: `${SPREAD_GAP}px` }}>
            {pages.map((pNum) => (
              <SpreadPageSlot
                key={pNum}
                pdfDoc={pdfDoc}
                cache={cacheRef.current}
                pageNumber={pNum}
                targetW={pageBox.w}
                targetH={pageBox.h}
                readingTheme={readingTheme}
                appTheme={appTheme}
                highlights={highlightsByPage.get(pNum) ?? []}
                noteHighlightIds={noteHighlightIds}
                strokes={strokesByPage.get(pNum) ?? []}
                drawingsVisible={drawingsVisible}
                flashingHighlightId={flashingHighlightId}
                onSelectHighlight={(h) => setSelectedHighlightId(h.id)}
              />
            ))}
          </div>
        )}

        {!loading && !error && pdfDoc && (!doublePage || pages.length <= 1) && (
          <div ref={zoomStageRef} className="pdf-zoom-stage">
            <div
              ref={pageWrapRef}
              id="page-wrap"
              className={`pdf-page-wrap ${fadeTransitioning ? 'is-reduced-fade' : ''}`}
              style={{
                width: `${pageBox.w}px`,
                height: `${pageBox.h}px`,
                backgroundColor: visuals.pageBg,
                boxShadow: visuals.shadow,
              }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUpOrCancel}
              onPointerCancel={handlePointerUpOrCancel}
              onDoubleClick={handleDoubleClick}
            >
              {/* Z:1 — #under-layer (página revelada de baixo: canvas + grifos + tinta, zero flicker) */}
              <div
                ref={underLayerRef}
                id="under-layer"
                className="curl-under-layer"
                style={{ backgroundColor: visuals.pageBg }}
              >
                <canvas
                  ref={underCanvasRef}
                  className="pdf-layer-canvas"
                  style={{
                    width: `${pageBox.w}px`,
                    height: `${pageBox.h}px`,
                    filter: visuals.filter,
                    mixBlendMode: visuals.blend,
                  }}
                />
                <div id="under-hl-layer" className="pdf-hl-layer is-passive">
                  {underHighlights.map((h) => {
                    const rects = getHighlightPdfRects(h);
                    const colorMeta = HIGHLIGHT_COLORS[h.color] ?? HIGHLIGHT_COLORS.amber;
                    const hasNote = noteHighlightIds.has(h.id);
                    return rects.map((r, rIdx) => (
                      <div
                        key={`under-${h.id}-${rIdx}`}
                        className="pdf-hl-rect"
                        style={{
                          left: `${r.x * 100}%`,
                          top: `${r.y * 100}%`,
                          width: `${r.w * 100}%`,
                          height: `${r.h * 100}%`,
                          backgroundColor: colorMeta.pdfRgba,
                        }}
                      >
                        {rIdx === 0 && (
                          <span className="pdf-hl-badge" style={{ backgroundColor: colorMeta.hex }}>
                            #{h.number}
                            {hasNote ? ' ✎' : ''}
                          </span>
                        )}
                      </div>
                    ));
                  })}
                </div>
                <canvas
                  ref={underInkCanvasRef}
                  id="under-ink-canvas"
                  className="pdf-ink-canvas"
                  style={{ width: `${pageBox.w}px`, height: `${pageBox.h}px` }}
                />
              </div>

              {/* Z:2 — #cast-shadow (sombra projetada da dobra sobre a página revelada) */}
              <div ref={castShadowRef} id="cast-shadow" className="curl-cast-shadow" />

              {/* Z:3 — #front-clip + #front-face (counter-translate sem distorção) */}
              <div ref={frontClipRef} id="front-clip" className="curl-front-clip">
                <div
                  ref={frontFaceRef}
                  id="front-face"
                  className="curl-front-face"
                  style={{ backgroundColor: visuals.pageBg }}
                >
                  <canvas
                    ref={frontCanvasRef}
                    id="pdf-canvas"
                    className="pdf-layer-canvas"
                    style={{
                      width: `${pageBox.w}px`,
                      height: `${pageBox.h}px`,
                      filter: visuals.filter,
                      mixBlendMode: visuals.blend,
                    }}
                  />

                  {/* #hl-layer: permanentemente visível durante toda a virada (zero flicker) */}
                  <div id="hl-layer" className="pdf-hl-layer">
                    {frontHighlights.map((h) => {
                      const rects = getHighlightPdfRects(h);
                      const colorMeta = HIGHLIGHT_COLORS[h.color] ?? HIGHLIGHT_COLORS.amber;
                      const isFlashing = flashingHighlightId === h.id;
                      const isSelected = selectedHighlightId === h.id;
                      const hasNote = noteHighlightIds.has(h.id);

                      return rects.map((r, rIdx) => (
                        <div
                          key={`${h.id}-${rIdx}`}
                          className={`pdf-hl-rect ${isFlashing ? 'is-flashing' : ''} ${
                            isSelected ? 'is-selected' : ''
                          }`}
                          style={{
                            left: `${r.x * 100}%`,
                            top: `${r.y * 100}%`,
                            width: `${r.w * 100}%`,
                            height: `${r.h * 100}%`,
                            backgroundColor: colorMeta.pdfRgba,
                            borderColor: isSelected || isFlashing ? colorMeta.border : 'transparent',
                            pointerEvents: drawMode ? 'none' : 'auto',
                          }}
                          onPointerDown={(ev) => {
                            if (!drawMode && !highlighterActive) ev.stopPropagation();
                          }}
                          onClick={(ev) => {
                            if (drawMode) return;
                            ev.stopPropagation();
                            setSelectedHighlightId((prev) => (prev === h.id ? null : h.id));
                          }}
                          title={`#${h.number} · ${t(`annotation.${h.color}`)}`}
                        >
                          {rIdx === 0 && (
                            <span
                              className="pdf-hl-badge"
                              style={{ backgroundColor: colorMeta.hex }}
                            >
                              #{h.number}
                              {hasNote ? ' ✎' : ''}
                            </span>
                          )}

                          {rIdx === 0 && isSelected && (
                            <div
                              className="highlight-quick-popover"
                              onPointerDown={(ev) => ev.stopPropagation()}
                              onClick={(ev) => ev.stopPropagation()}
                            >
                              <div className="highlight-quick-colors">
                                {ANNOTATION_COLOR_ORDER.map((c) => (
                                  <button
                                    key={c}
                                    type="button"
                                    className={`highlight-color-dot ${h.color === c ? 'active' : ''}`}
                                    style={{ backgroundColor: ANNOTATION_COLORS[c].hex }}
                                    onClick={() => {
                                      onChangeHighlightColor(h.id, c);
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
                                  onAnnotateHighlight(h);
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
                                  onDeleteHighlight(h.id);
                                  setSelectedHighlightId(null);
                                }}
                                title={t('highlight.remove')}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          )}
                        </div>
                      ));
                    })}

                    {/* Live 60/120 FPS word-snapped highlight preview */}
                    {previewRects.map((r, idx) => (
                      <div
                        key={`preview-${idx}`}
                        className="pdf-hl-preview"
                        style={{
                          left: `${r.x * 100}%`,
                          top: `${r.y * 100}%`,
                          width: `${r.w * 100}%`,
                          height: `${r.h * 100}%`,
                          backgroundColor: activePreviewColor.pdfRgba,
                          borderColor: activePreviewColor.border,
                        }}
                      />
                    ))}
                  </div>

                  {/* #ink-canvas: camada de escrita/desenho Bézier */}
                  <canvas
                    ref={frontInkCanvasRef}
                    id="ink-canvas"
                    className="pdf-ink-canvas"
                    style={{ width: `${pageBox.w}px`, height: `${pageBox.h}px` }}
                  />

                  {/* Escurecimento da curvatura frontal (34px) */}
                  <div
                    ref={frontFoldShadeRef}
                    id="front-fold-shade"
                    className="curl-front-fold-shade"
                  />
                </div>
              </div>

              {/* Z:4 — #flap-under-shadow (26px sombra sob a aba levantada) */}
              <div
                ref={flapUnderShadowRef}
                id="flap-under-shadow"
                className="curl-flap-under-shadow"
              />

              {/* Z:5 — #curl-flap (verso cilíndrico do papel + back-ghost-canvas espelhado scaleX(-1)) */}
              <div
                ref={curlFlapRef}
                id="curl-flap"
                className="curl-flap"
                style={{
                  width: `${CURL_FLAP_BASE_W}px`,
                  background: flapStyle.bg,
                  boxShadow: `-2px 0 12px ${flapStyle.shade}`,
                }}
              >
                <canvas
                  ref={backGhostCanvasRef}
                  id="back-ghost-canvas"
                  className="curl-back-ghost"
                  style={{
                    filter: visuals.filter,
                  }}
                />
                <div className="curl-flap-specular" />
              </div>

              {/* Z:6 — #spine-gutter (vinco da lombada esquerda 18px) */}
              <div ref={spineGutterRef} id="spine-gutter" className="curl-spine-gutter" />
            </div>
          </div>
        )}
      </div>
    );
  },
);

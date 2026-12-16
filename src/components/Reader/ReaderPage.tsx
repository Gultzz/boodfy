import { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  AnimatedHighlighterIcon,
  Check,
  Highlighter,
  NotebookPen,
  Undo2,
} from '@/components/icons';
import { useReader } from '@/hooks/useReader';
import { useReaderSettingsStore } from '@/stores/useReaderSettingsStore';
import {
  EMPTY_BOOK_ANNOTATIONS,
  useAnnotationsStore,
} from '@/stores/useAnnotationsStore';
import { useDrawingsStore } from '@/stores/useDrawingsStore';
import { useAudiobookStore } from '@/stores/useAudiobookStore';
import { useTranslation } from '@/stores/useI18nStore';
import { buildChapters, chapterForPage } from '@/services/study-chapters';
import { ReaderHeader } from './ReaderHeader';
import { PdfCurlViewport, type PdfCurlViewportHandle } from './PdfCurlViewport';
import { FluidTextViewport, type FluidTextViewportHandle } from './FluidTextViewport';
import { ReaderFooter } from './ReaderFooter';
import { ReaderToolsPopup } from './ReaderToolsPopup';
import { ReaderAppearancePopover } from './ReaderAppearancePopover';
import { DrawingToolbar } from './DrawingToolbar';
import { AudiobookMiniBar } from './AudiobookMiniBar';
import { AudiobookSheet } from './AudiobookSheet';
import { PageThumbnails } from './PageThumbnails';
import { ReaderOutline } from './ReaderOutline';
import { ReaderNotebook } from './ReaderNotebook';
import { ReaderBookmarks } from './ReaderBookmarks';
import { StudentMode } from '@/components/Study/StudentMode';
import { ANNOTATION_COLORS, ANNOTATION_COLOR_ORDER } from '@/lib/colors';
import type { ReaderInitialPanel } from '@/stores/useAppStore';
import type {
  AnnotationColor,
  Book,
  Chapter,
  Highlight,
  PdfHighlightRect,
  ReaderViewMode,
} from '@/types';
import './ReaderPage.css';

interface ReaderPageProps {
  book: Book;
  onBack: () => void;
  startPage?: number | null;
  initialStudyChapterId?: string | null;
  initialPanel?: ReaderInitialPanel;
}

type LeftSidebar = 'thumbnails' | 'outline' | null;
type RightPanel = 'notebook' | 'bookmarks' | 'study' | null;

const AUTO_HIDE_DELAY_MS = 4000;
const EMPTY_STROKES: never[] = [];

export function ReaderPage({
  book,
  onBack,
  startPage = null,
  initialStudyChapterId = null,
  initialPanel = null,
}: ReaderPageProps) {
  const { t, language } = useTranslation();
  const readerSettings = useReaderSettingsStore((s) => s.settings);
  const setDefaultViewMode = useReaderSettingsStore((s) => s.setDefaultViewMode);

  const loadAnnotations = useAnnotationsStore((s) => s.load);
  const bookAnnotations = useAnnotationsStore((s) => s.data.books[book.id]);
  const addHighlight = useAnnotationsStore((s) => s.addHighlight);
  const updateHighlightColor = useAnnotationsStore((s) => s.updateHighlightColor);
  const removeHighlight = useAnnotationsStore((s) => s.removeHighlight);

  const loadBookDrawings = useDrawingsStore((s) => s.loadBookDrawings);
  const flushBookDrawings = useDrawingsStore((s) => s.flushBookDrawings);
  const bookStrokes = useDrawingsStore((s) => s.strokesByBook[book.id] ?? EMPTY_STROKES);
  const drawMode = useDrawingsStore((s) => s.drawMode);
  const setDrawMode = useDrawingsStore((s) => s.setDrawMode);
  const togglePanMode = useDrawingsStore((s) => s.togglePanMode);
  const drawingsVisible = useDrawingsStore((s) => s.drawingsVisible);
  const toggleDrawingsVisible = useDrawingsStore((s) => s.toggleDrawingsVisible);
  const undoPage = useDrawingsStore((s) => s.undoPage);
  const redoPage = useDrawingsStore((s) => s.redoPage);

  const initAudiobook = useAudiobookStore((s) => s.initialize);
  const audiobookActive = useAudiobookStore((s) => s.sessionActive);
  const audiobookPlaying = useAudiobookStore((s) => s.isPlaying);
  const audiobookSheetOpen = useAudiobookStore((s) => s.sheetOpen);
  const setAudiobookSheetOpen = useAudiobookStore((s) => s.setSheetOpen);
  const startAudiobookForPage = useAudiobookStore((s) => s.startForPage);
  const toggleAudiobookPlayPause = useAudiobookStore((s) => s.togglePlayPause);
  const stopAudiobook = useAudiobookStore((s) => s.stopAndClose);

  const annotations = bookAnnotations ?? EMPTY_BOOK_ANNOTATIONS;

  const [viewMode, setViewMode] = useState<ReaderViewMode>(readerSettings.defaultViewMode);
  const [leftSidebar, setLeftSidebar] = useState<LeftSidebar>(
    initialPanel === 'outline' ? 'outline' : null,
  );
  const [rightPanel, setRightPanel] = useState<RightPanel>(() => {
    if (initialStudyChapterId || initialPanel === 'study') return 'study';
    if (initialPanel === 'notebook') return 'notebook';
    if (initialPanel === 'bookmarks') return 'bookmarks';
    return null;
  });
  const [studyChapterId, setStudyChapterId] = useState<string | null>(initialStudyChapterId);

  const [toolsPopupOpen, setToolsPopupOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [highlighterActive, setHighlighterActive] = useState(false);
  const [activeHighlightColor, setActiveHighlightColor] = useState<AnnotationColor>('amber');
  const [recentHighlightToast, setRecentHighlightToast] = useState<Highlight | null>(null);
  const [overlapNotice, setOverlapNotice] = useState(false);
  const [draftNoteHighlightId, setDraftNoteHighlightId] = useState<string | null>(null);
  const [flashingHighlightId, setFlashingHighlightId] = useState<string | null>(null);

  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [sliderDragging, setSliderDragging] = useState(false);
  const [activeDockHeight, setActiveDockHeight] = useState(112);
  const [zoomScale, setZoomScale] = useState(1);

  const pdfViewportRef = useRef<PdfCurlViewportHandle>(null);
  const fluidViewportRef = useRef<FluidTextViewportHandle>(null);
  const hlDockRef = useRef<HTMLDivElement>(null);
  const autoHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const overlapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const {
    currentPage,
    totalPages,
    loading,
    error,
    streamStats,
    pdfProfile,
    fitMode,
    setFitMode,
    zoom,
    setZoom,
    isFullscreen,
    doublePage,
    toggleDoublePage,
    visiblePages,
    pdfDoc,
    goToPage,
    nextPage,
    prevPage,
    firstPage,
    lastPage,
    toggleFullscreen,
    handleBack: readerHandleBack,
  } = useReader({ book, onBack, startPage });

  // Load annotations, book drawings, and audiobook engine on mount
  useEffect(() => {
    void loadAnnotations();
    void loadBookDrawings(book.id);
    void initAudiobook();
    return () => {
      setDrawMode(false);
      void flushBookDrawings(book.id);
    };
  }, [book.id, loadAnnotations, loadBookDrawings, initAudiobook, setDrawMode, flushBookDrawings]);

  // Open audiobook sheet automatically if launched via "Ouvir audiolivro" from Library
  useEffect(() => {
    if (initialPanel === 'audiobook') {
      setAudiobookSheetOpen(true);
    }
  }, [initialPanel, setAudiobookSheetOpen]);

  // Load hierarchical chapters v3 once pdfDoc is ready
  useEffect(() => {
    if (!pdfDoc || totalPages <= 0) {
      setChapters([]);
      return;
    }
    let cancelled = false;
    buildChapters(pdfDoc, totalPages)
      .then((res) => {
        if (!cancelled) setChapters(res.chapters);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, totalPages]);

  useEffect(() => {
    if (initialStudyChapterId) {
      setStudyChapterId(initialStudyChapterId);
      setRightPanel('study');
    }
  }, [initialStudyChapterId]);

  // Measure highlighter dock height when active so AudiobookMiniBar stacks cleanly
  useEffect(() => {
    if (!highlighterActive) return;
    const el = hlDockRef.current;
    if (!el) return;
    const emit = () => setActiveDockHeight(el.offsetHeight);
    emit();
    const ro = new ResizeObserver(emit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [highlighterActive]);

  // Cleanup timers on unmount
  useEffect(() => {
    return () => {
      if (autoHideTimerRef.current) clearTimeout(autoHideTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (overlapTimerRef.current) clearTimeout(overlapTimerRef.current);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    };
  }, []);

  // Auto-hide HUD after 4000ms of inactivity (pauses during modals/draw/highlight/popup/slider; runs during audiobook playback)
  const isAutoHidePaused =
    drawMode ||
    highlighterActive ||
    toolsPopupOpen ||
    appearanceOpen ||
    sliderDragging ||
    leftSidebar !== null ||
    rightPanel !== null ||
    audiobookSheetOpen;

  const scheduleAutoHide = useCallback(() => {
    if (autoHideTimerRef.current) {
      clearTimeout(autoHideTimerRef.current);
      autoHideTimerRef.current = null;
    }
    if (isAutoHidePaused) return;
    autoHideTimerRef.current = setTimeout(() => {
      setControlsVisible(false);
    }, AUTO_HIDE_DELAY_MS);
  }, [isAutoHidePaused]);

  useEffect(() => {
    if (isAutoHidePaused) {
      if (autoHideTimerRef.current) {
        clearTimeout(autoHideTimerRef.current);
        autoHideTimerRef.current = null;
      }
      if (!drawMode) {
        setControlsVisible(true);
      }
      return;
    }
    if (controlsVisible) {
      scheduleAutoHide();
    }
  }, [isAutoHidePaused, drawMode, controlsVisible, scheduleAutoHide]);

  const registerUserActivity = useCallback(() => {
    if (isAutoHidePaused) return;
    if (controlsVisible) {
      scheduleAutoHide();
    }
  }, [isAutoHidePaused, controlsVisible, scheduleAutoHide]);

  const handleToggleControls = useCallback(() => {
    if (toolsPopupOpen) {
      setToolsPopupOpen(false);
      return;
    }
    if (appearanceOpen) {
      setAppearanceOpen(false);
      return;
    }
    if (drawMode || highlighterActive) return;
    setControlsVisible((prev) => {
      const next = !prev;
      if (next) scheduleAutoHide();
      return next;
    });
  }, [toolsPopupOpen, appearanceOpen, drawMode, highlighterActive, scheduleAutoHide]);

  // Synchronized 3D Page-Curl navigation helpers
  const animateGoToPage = useCallback(
    (targetPage: number) => {
      if (totalPages <= 0) return;
      const clamped = Math.max(1, Math.min(totalPages, Math.floor(targetPage)));
      if (clamped === currentPage) return;
      if (viewMode === 'pdf' && !doublePage && Math.abs(clamped - currentPage) === 1) {
        pdfViewportRef.current?.animateToPage(clamped);
      } else if (viewMode === 'fluid' && Math.abs(clamped - currentPage) === 1) {
        fluidViewportRef.current?.animateToPage(clamped);
      } else {
        goToPage(clamped);
      }
      registerUserActivity();
    },
    [totalPages, currentPage, viewMode, doublePage, goToPage, registerUserActivity],
  );

  const handleAnimatedNext = useCallback(() => {
    if (viewMode === 'pdf' && doublePage) {
      nextPage();
    } else if (viewMode === 'pdf' && pdfViewportRef.current) {
      pdfViewportRef.current.stepPage(1);
    } else if (viewMode === 'fluid' && fluidViewportRef.current) {
      fluidViewportRef.current.stepPage(1);
    } else if (currentPage < totalPages) {
      animateGoToPage(currentPage + 1);
    }
    registerUserActivity();
  }, [viewMode, doublePage, nextPage, currentPage, totalPages, animateGoToPage, registerUserActivity]);

  const handleAnimatedPrev = useCallback(() => {
    if (viewMode === 'pdf' && doublePage) {
      prevPage();
    } else if (viewMode === 'pdf' && pdfViewportRef.current) {
      pdfViewportRef.current.stepPage(-1);
    } else if (viewMode === 'fluid' && fluidViewportRef.current) {
      fluidViewportRef.current.stepPage(-1);
    } else if (currentPage > 1) {
      animateGoToPage(currentPage - 1);
    }
    registerUserActivity();
  }, [viewMode, doublePage, prevPage, currentPage, animateGoToPage, registerUserActivity]);

  const handleResetFocalZoom = useCallback(() => {
    pdfViewportRef.current?.resetZoom();
    fluidViewportRef.current?.resetZoom();
    setFitMode('height');
    setZoom(1);
    setZoomScale(1);
  }, [setFitMode, setZoom]);

  const handleBack = useCallback(async () => {
    stopAudiobook();
    setDrawMode(false);
    await flushBookDrawings(book.id);
    await readerHandleBack();
  }, [stopAudiobook, setDrawMode, flushBookDrawings, book.id, readerHandleBack]);

  // Keyboard shortcuts (←/→ curl, Esc closes popup/modes, Ctrl+Z/Y undo/redo, Ctrl+0 reset zoom, Space audio play/pause, F11 fullscreen)
  useEffect(() => {
    const sourceMode: 'pdf' | 'reflow' = viewMode === 'fluid' ? 'reflow' : 'pdf';
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isInput =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        Boolean(target?.isContentEditable);
      if (isInput) return;

      const isCtrlOrCmd = e.ctrlKey || e.metaKey;

      if (isCtrlOrCmd && e.key.toLowerCase() === 'z' && drawMode) {
        e.preventDefault();
        if (e.shiftKey) redoPage(book.id, currentPage, sourceMode);
        else undoPage(book.id, currentPage, sourceMode);
        return;
      }

      if (isCtrlOrCmd && e.key.toLowerCase() === 'y' && drawMode) {
        e.preventDefault();
        redoPage(book.id, currentPage, sourceMode);
        return;
      }

      if (isCtrlOrCmd && e.key === '0') {
        e.preventDefault();
        handleResetFocalZoom();
        return;
      }

      if (!isCtrlOrCmd && !e.altKey && drawMode && e.key.toLowerCase() === 'h') {
        e.preventDefault();
        togglePanMode();
        return;
      }

      switch (e.key) {
        case 'ArrowRight':
          e.preventDefault();
          handleAnimatedNext();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          handleAnimatedPrev();
          break;
        case 'Home':
          e.preventDefault();
          firstPage();
          break;
        case 'End':
          e.preventDefault();
          lastPage();
          break;
        case ' ':
          if (audiobookActive && !drawMode) {
            e.preventDefault();
            void toggleAudiobookPlayPause();
          }
          break;
        case 'Escape':
          if (appearanceOpen) {
            e.preventDefault();
            setAppearanceOpen(false);
          } else if (toolsPopupOpen) {
            e.preventDefault();
            setToolsPopupOpen(false);
          } else if (audiobookSheetOpen) {
            e.preventDefault();
            setAudiobookSheetOpen(false);
          } else if (drawMode) {
            e.preventDefault();
            setDrawMode(false);
          } else if (highlighterActive) {
            e.preventDefault();
            setHighlighterActive(false);
          } else if (rightPanel) {
            e.preventDefault();
            setRightPanel(null);
          } else if (leftSidebar) {
            e.preventDefault();
            setLeftSidebar(null);
          }
          break;
        case 'F11':
          e.preventDefault();
          void toggleFullscreen();
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    viewMode,
    drawMode,
    book.id,
    currentPage,
    undoPage,
    redoPage,
    handleResetFocalZoom,
    handleAnimatedNext,
    handleAnimatedPrev,
    firstPage,
    lastPage,
    audiobookActive,
    toggleAudiobookPlayPause,
    appearanceOpen,
    toolsPopupOpen,
    audiobookSheetOpen,
    setAudiobookSheetOpen,
    setDrawMode,
    togglePanMode,
    highlighterActive,
    rightPanel,
    leftSidebar,
    toggleFullscreen,
  ]);

  const handleChangeViewMode = (mode: ReaderViewMode) => {
    setViewMode(mode);
    setZoomScale(1);
    void setDefaultViewMode(mode);
  };

  const showHighlightSavedToast = useCallback((created: Highlight) => {
    setRecentHighlightToast(created);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => {
      setRecentHighlightToast(null);
    }, 4500);
  }, []);

  const showOverlapToast = useCallback(() => {
    setOverlapNotice(true);
    if (overlapTimerRef.current) clearTimeout(overlapTimerRef.current);
    overlapTimerRef.current = setTimeout(() => {
      setOverlapNotice(false);
    }, 2400);
  }, []);

  const handleCreatePdfHighlight = useCallback(
    async (pageNumber: number, pdfRects: PdfHighlightRect[]) => {
      if (!pdfRects.length) return;
      const created = await addHighlight({
        bookId: book.id,
        pageNumber,
        color: activeHighlightColor,
        mode: 'pdf',
        pdfRects,
      });
      showHighlightSavedToast(created);
    },
    [addHighlight, book.id, activeHighlightColor, showHighlightSavedToast],
  );

  const handleCreateFluidHighlight = useCallback(
    async (payload: {
      paragraphIndex: number;
      startOffset: number;
      endOffset: number;
      quote: string;
      color?: AnnotationColor;
    }) => {
      const chosenColor = payload.color ?? activeHighlightColor;
      if (payload.color) {
        setActiveHighlightColor(payload.color);
      }
      const created = await addHighlight({
        bookId: book.id,
        pageNumber: currentPage,
        color: chosenColor,
        mode: 'fluid',
        paragraphIndex: payload.paragraphIndex,
        startOffset: payload.startOffset,
        endOffset: payload.endOffset,
        quote: payload.quote,
      });
      showHighlightSavedToast(created);
    },
    [addHighlight, book.id, currentPage, activeHighlightColor, showHighlightSavedToast],
  );

  const handleAnnotateHighlight = useCallback((highlight: Highlight) => {
    setDraftNoteHighlightId(highlight.id);
    setRightPanel('notebook');
    setRecentHighlightToast(null);
  }, []);

  const triggerHighlightFlash = useCallback((highlightId: string) => {
    setFlashingHighlightId(null);
    requestAnimationFrame(() => {
      setFlashingHighlightId(highlightId);
      if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => {
        setFlashingHighlightId(null);
      }, 2100);
    });
  }, []);

  const handleJumpToHighlight = useCallback(
    (highlight: Highlight) => {
      if (highlight.mode !== viewMode) {
        setViewMode(highlight.mode);
      }
      goToPage(highlight.pageNumber);
      setTimeout(() => {
        triggerHighlightFlash(highlight.id);
      }, 160);
    },
    [viewMode, goToPage, triggerHighlightFlash],
  );

  const handleQuizChapter = useCallback(
    (chapter: Chapter) => {
      goToPage(chapter.startPage);
      setStudyChapterId(chapter.id);
      setRightPanel('study');
    },
    [goToPage],
  );

  const handleStartAudiobookFromCurrentPage = useCallback(() => {
    if (!pdfDoc || totalPages <= 0) return;
    void startAudiobookForPage(
      {
        bookId: book.id,
        bookTitle: book.title,
        coverUrl: book.coverDataUrl,
        pdf: pdfDoc,
        totalPages,
        appLanguage: language,
        getChapterTitle: (page) => chapterForPage(chapters, page)?.title ?? '',
        onAdvancePage: (nextPage) => {
          animateGoToPage(nextPage);
        },
      },
      currentPage,
    );
  }, [
    pdfDoc,
    totalPages,
    startAudiobookForPage,
    book.id,
    book.title,
    book.coverDataUrl,
    language,
    chapters,
    animateGoToPage,
    currentPage,
  ]);

  const currentChapter = useMemo(
    () => (chapters.length > 0 ? chapterForPage(chapters, currentPage) ?? null : null),
    [chapters, currentPage],
  );

  const noteHighlightIds = useMemo(() => {
    const set = new Set<string>();
    for (const n of annotations.notes) {
      if (n.highlightId) set.add(n.highlightId);
    }
    return set;
  }, [annotations.notes]);

  const activeSourceMode: 'pdf' | 'reflow' = viewMode === 'fluid' ? 'reflow' : 'pdf';
  const strokeCountOnPage = useMemo(
    () =>
      bookStrokes.filter((s) => s.page === currentPage && s.sourceMode === activeSourceMode).length,
    [bookStrokes, currentPage, activeSourceMode],
  );

  const isCurrentPageBookmarked = annotations.bookmarks.some(
    (bm) => bm.pageNumber === currentPage,
  );
  const hasNotesOnPage = annotations.notes.some((n) => n.pageNumber === currentPage);
  const hasPageIndicators = isCurrentPageBookmarked || hasNotesOnPage || strokeCountOnPage > 0;
  const notebookCount = annotations.notes.length + annotations.highlights.length;

  const isHeaderHidden = drawMode || !controlsVisible;
  const isFooterHidden = drawMode || highlighterActive || !controlsVisible;

  const miniBarBottomOffset = drawMode || highlighterActive || controlsVisible ? activeDockHeight + 14 : 0;
  const toastBottomPx =
    (audiobookActive && !toolsPopupOpen ? miniBarBottomOffset + 66 : miniBarBottomOffset + 14);

  return (
    <div
      className="reader-page"
      onMouseMove={registerUserActivity}
    >
      {/* Header Minimalista (Voltar · Título + Capítulo · Ouvir áudio) */}
      <ReaderHeader
        title={book.title}
        chapterTitle={currentChapter?.title ?? null}
        hidden={isHeaderHidden}
        audiobookActive={audiobookActive}
        audiobookPlaying={audiobookPlaying}
        onBack={() => void handleBack()}
        onOpenAudiobook={() => {
          setToolsPopupOpen(false);
          setAppearanceOpen(false);
          setAudiobookSheetOpen(true);
        }}
      />

      <div className="reader-body">
        {leftSidebar === 'thumbnails' && pdfDoc && (
          <PageThumbnails
            pdfDoc={pdfDoc}
            totalPages={totalPages}
            currentPage={currentPage}
            onSelectPage={goToPage}
            onClose={() => setLeftSidebar(null)}
          />
        )}

        {leftSidebar === 'outline' && (
          <ReaderOutline
            pdf={pdfDoc}
            totalPages={totalPages}
            currentPage={currentPage}
            onSelectPage={goToPage}
            onQuizChapter={handleQuizChapter}
            onClose={() => setLeftSidebar(null)}
          />
        )}

        {viewMode === 'pdf' ? (
          <PdfCurlViewport
            ref={pdfViewportRef}
            bookId={book.id}
            pdfDoc={pdfDoc}
            pdfProfile={pdfProfile}
            streamStats={streamStats}
            pages={visiblePages}
            currentPage={currentPage}
            totalPages={totalPages}
            loading={loading}
            error={error}
            fitMode={fitMode}
            baseZoom={zoom}
            doublePage={doublePage}
            highlights={annotations.highlights}
            noteHighlightIds={noteHighlightIds}
            highlighterActive={highlighterActive}
            activeHighlightColor={activeHighlightColor}
            flashingHighlightId={flashingHighlightId}
            drawMode={drawMode}
            drawingsVisible={drawingsVisible}
            bookStrokes={bookStrokes}
            onCommitPage={goToPage}
            onCreateHighlight={(pageNum, rects) => void handleCreatePdfHighlight(pageNum, rects)}
            onHighlightOverlap={showOverlapToast}
            onChangeHighlightColor={(id, color) => void updateHighlightColor(book.id, id, color)}
            onAnnotateHighlight={handleAnnotateHighlight}
            onDeleteHighlight={(id) => void removeHighlight(book.id, id)}
            onZoomScaleChange={setZoomScale}
            onBack={() => void handleBack()}
            onPageTap={handleToggleControls}
            onUserActivity={registerUserActivity}
          />
        ) : (
          <FluidTextViewport
            ref={fluidViewportRef}
            bookId={book.id}
            pdf={pdfDoc}
            pageNumber={currentPage}
            totalPages={totalPages}
            fontSize={readerSettings.fontSize}
            lineSpacing={readerSettings.lineSpacing}
            highlights={annotations.highlights}
            noteHighlightIds={noteHighlightIds}
            highlighterActive={highlighterActive}
            activeColor={activeHighlightColor}
            flashingHighlightId={flashingHighlightId}
            drawMode={drawMode}
            drawingsVisible={drawingsVisible}
            bookStrokes={bookStrokes}
            onCommitPage={goToPage}
            onCreateFluidHighlight={(payload) => void handleCreateFluidHighlight(payload)}
            onHighlightOverlap={showOverlapToast}
            onChangeColor={(id, color) => void updateHighlightColor(book.id, id, color)}
            onAnnotateHighlight={handleAnnotateHighlight}
            onDeleteHighlight={(id) => void removeHighlight(book.id, id)}
            onZoomScaleChange={setZoomScale}
            onSwitchToPdf={() => handleChangeViewMode('pdf')}
            onEmptyAreaClick={handleToggleControls}
            onUserActivity={registerUserActivity}
          />
        )}

        {rightPanel === 'notebook' && (
          <ReaderNotebook
            bookId={book.id}
            currentPage={currentPage}
            initialDraftHighlightId={draftNoteHighlightId}
            onClearDraftHighlight={() => setDraftNoteHighlightId(null)}
            onJumpToPage={goToPage}
            onJumpToHighlight={handleJumpToHighlight}
            onClose={() => setRightPanel(null)}
          />
        )}

        {rightPanel === 'bookmarks' && (
          <ReaderBookmarks
            bookId={book.id}
            currentPage={currentPage}
            onJumpToPage={goToPage}
            onClose={() => setRightPanel(null)}
          />
        )}

        {rightPanel === 'study' && (
          <StudentMode
            book={book}
            pdf={pdfDoc}
            totalPages={totalPages}
            currentPage={currentPage}
            initialChapterId={studyChapterId}
            onClose={() => setRightPanel(null)}
            onGoToPage={goToPage}
          />
        )}
      </div>

      {/* Mini-player de Audiolivro responsivo (empilhamento dinâmico + recolhe quando Popup abre) */}
      <AudiobookMiniBar
        bottomOffsetPx={miniBarBottomOffset}
        collapsedByPopup={toolsPopupOpen || appearanceOpen}
      />

      {/* Aviso rápido após criar marcação (posicionado acima do Mini-Player quando visível) */}
      {recentHighlightToast && (
        <div
          className="highlight-saved-toast"
          style={{ bottom: `${toastBottomPx}px` }}
          role="status"
          aria-live="polite"
        >
          <span
            className="notebook-jump-dot"
            style={{ backgroundColor: ANNOTATION_COLORS[recentHighlightToast.color].hex }}
          />
          <span className="highlight-toast-label">
            {t('highlight.saved', { n: recentHighlightToast.number })} ·{' '}
            {t(`annotation.${recentHighlightToast.color}`)}
          </span>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => handleAnnotateHighlight(recentHighlightToast)}
          >
            <NotebookPen size={13} />
            {t('highlight.annotate')}
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => {
              void removeHighlight(book.id, recentHighlightToast.id);
              setRecentHighlightToast(null);
            }}
          >
            <Undo2 size={13} />
            {t('common.undo')}
          </button>
        </div>
      )}

      {/* Aviso de não-sobreposição de grifo */}
      {overlapNotice && (
        <div
          className="highlight-overlap-toast"
          style={{ bottom: `${toastBottomPx}px` }}
          role="status"
          aria-live="polite"
        >
          <Highlighter size={14} />
          <span>{t('highlight.alreadyHighlighted')}</span>
        </div>
      )}

      {/* Popup Flutuante Ascendente ("Opções") */}
      <ReaderToolsPopup
        isOpen={toolsPopupOpen}
        viewMode={viewMode}
        strokeCountOnPage={strokeCountOnPage}
        totalBookStrokes={bookStrokes.length}
        drawingsVisible={drawingsVisible}
        notebookCount={notebookCount}
        isCurrentPageBookmarked={isCurrentPageBookmarked}
        doublePage={doublePage}
        showThumbnails={leftSidebar === 'thumbnails'}
        isFullscreen={isFullscreen}
        onClose={() => setToolsPopupOpen(false)}
        onStartDrawing={() => {
          setHighlighterActive(false);
          setLeftSidebar(null);
          setRightPanel(null);
          setDrawMode(true);
        }}
        onStartHighlighter={() => {
          setDrawMode(false);
          setHighlighterActive(true);
        }}
        onOpenNotebook={() => setRightPanel('notebook')}
        onOpenAppearance={() => setAppearanceOpen(true)}
        onOpenBookmarks={() => setRightPanel('bookmarks')}
        onChangeViewMode={handleChangeViewMode}
        onToggleDrawingsVisible={toggleDrawingsVisible}
        onToggleDoublePage={toggleDoublePage}
        onToggleThumbnails={() =>
          setLeftSidebar((prev) => (prev === 'thumbnails' ? null : 'thumbnails'))
        }
        onToggleFullscreen={() => void toggleFullscreen()}
      />

      {/* Popover de Aparência & Leitura (Temas independentes, Zoom, Tipografia) */}
      <ReaderAppearancePopover
        isOpen={appearanceOpen}
        onClose={() => setAppearanceOpen(false)}
        viewMode={viewMode}
        onChangeViewMode={handleChangeViewMode}
        fitMode={fitMode}
        zoom={zoom}
        onSetFitMode={setFitMode}
        onSetZoom={setZoom}
        onResetZoom={handleResetFocalZoom}
      />

      {/* Dock de Modo Caderno Livre (substitui barra de leitura, esconde header) */}
      {drawMode && (
        <DrawingToolbar
          bookId={book.id}
          currentPage={currentPage}
          totalPages={totalPages}
          sourceMode={activeSourceMode}
          zoomScale={zoomScale}
          strokeCountOnPage={strokeCountOnPage}
          onPrevPage={handleAnimatedPrev}
          onNextPage={handleAnimatedNext}
          onResetZoom={handleResetFocalZoom}
          onDone={() => setDrawMode(false)}
          onHeightChange={setActiveDockHeight}
        />
      )}

      {/* Dock compacto de Modo Marca-Texto */}
      {highlighterActive && !drawMode && (
        <div
          ref={hlDockRef}
          className="highlighter-floating-dock"
          role="toolbar"
          aria-label={t('reader.highlighter')}
          onPointerDown={(e) => e.stopPropagation()}
        >
          <div className="highlighter-dock-colors" role="radiogroup">
            <AnimatedHighlighterIcon
              size={18}
              active
              color={ANNOTATION_COLORS[activeHighlightColor].hex}
            />
            {ANNOTATION_COLOR_ORDER.map((c) => {
              const meta = ANNOTATION_COLORS[c];
              const active = activeHighlightColor === c;
              return (
                <button
                  key={c}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`highlighter-dock-dot ${active ? 'active' : ''}`}
                  style={{ backgroundColor: meta.hex }}
                  onClick={() => setActiveHighlightColor(c)}
                  title={t(`annotation.${c}`)}
                />
              );
            })}
          </div>

          <span className="highlighter-dock-hint truncate">
            {viewMode === 'pdf' ? t('highlight.pdfDragHint') : t('highlight.fluidHint')}
          </span>

          <button
            type="button"
            className="drawing-done-btn"
            onClick={() => setHighlighterActive(false)}
          >
            <Check size={14} />
            <span>{t('drawing.done')}</span>
          </button>
        </div>
      )}

      {/* Dock Inferior Flutuante Padrão (3 botões principais: Capítulos, Estudar, Opções) */}
      <ReaderFooter
        pages={viewMode === 'fluid' ? [currentPage] : visiblePages}
        totalPages={totalPages}
        hidden={isFooterHidden}
        hasPageIndicators={hasPageIndicators}
        outlineOpen={leftSidebar === 'outline'}
        studyOpen={rightPanel === 'study'}
        optionsOpen={toolsPopupOpen}
        onPrevPage={handleAnimatedPrev}
        onNextPage={handleAnimatedNext}
        onGoToPage={goToPage}
        onSliderActiveChange={setSliderDragging}
        onToggleOutline={() => {
          setToolsPopupOpen(false);
          setLeftSidebar((prev) => (prev === 'outline' ? null : 'outline'));
        }}
        onToggleStudy={() => {
          setToolsPopupOpen(false);
          setRightPanel((prev) => (prev === 'study' ? null : 'study'));
        }}
        onToggleOptions={() => {
          setAppearanceOpen(false);
          setToolsPopupOpen((prev) => !prev);
        }}
        onHeightChange={(h) => {
          if (!drawMode && !highlighterActive) setActiveDockHeight(h);
        }}
      />

      {/* Sheet de Audiolivro Offline Qwen3-TTS 1.7B CustomVoice */}
      <AudiobookSheet
        bookTitle={book.title}
        chapterTitle={currentChapter?.title ?? ''}
        onStartFromCurrentPage={handleStartAudiobookFromCurrentPage}
      />
    </div>
  );
}

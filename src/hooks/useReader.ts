import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { libraryService } from '@/services/library-service';
import {
  getPdfMemoryProfile,
  openStreamingPdf,
  type PdfMemoryProfile,
  type PdfStreamStats,
  type StreamingPdfHandle,
} from '@/services/pdf-stream';
import { storage } from '@/services/storage';
import type { Book, FitMode } from '@/types';

interface UseReaderProps {
  book: Book | null;
  onBack: () => void;
  startPage?: number | null;
}

export function getSpreadRange(page: number, totalPages: number): { first: number; last: number } {
  if (page <= 1) return { first: 1, last: 1 };
  const first = page % 2 === 0 ? page : page - 1;
  const last = totalPages > 0 ? Math.min(first + 1, totalPages) : first + 1;
  return { first, last };
}

export function useReader({ book, onBack, startPage = null }: UseReaderProps) {
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [streamStats, setStreamStats] = useState<PdfStreamStats | null>(null);
  const [fileSizeBytes, setFileSizeBytes] = useState(0);
  const [pdfProfile, setPdfProfile] = useState<PdfMemoryProfile>(() => getPdfMemoryProfile(0));
  const [fitMode, setFitMode] = useState<FitMode>('height');
  const [zoom, setZoom] = useState(1);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [doublePage, setDoublePage] = useState(false);
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);

  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const streamHandleRef = useRef<StreamingPdfHandle | null>(null);
  const bookRef = useRef(book);
  const currentPageRef = useRef(currentPage);
  const totalPagesRef = useRef(totalPages);
  const startPageRef = useRef(startPage);
  const pendingSecondsRef = useRef(0);

  bookRef.current = book;
  currentPageRef.current = currentPage;
  totalPagesRef.current = totalPages;
  startPageRef.current = startPage;

  // Load default fit mode from user settings
  useEffect(() => {
    storage
      .getSettings()
      .then((s) => {
        if (s.defaultFitMode) setFitMode(s.defaultFitMode);
      })
      .catch(() => undefined);
  }, []);

  // Automatic reading time tracker (counts only while window is visible & focused)
  useEffect(() => {
    if (!book) return;
    pendingSecondsRef.current = 0;

    const flushReadingTime = () => {
      const delta = pendingSecondsRef.current;
      if (delta <= 0 || !bookRef.current) return;
      pendingSecondsRef.current = 0;
      const page = currentPageRef.current;
      const total = totalPagesRef.current;
      void libraryService.updateLastHistoryEntry(page, delta);
      if (total > 0) {
        void libraryService.updateProgress(bookRef.current.id, page, total, delta);
      }
    };

    const tick = setInterval(() => {
      const isVisible = typeof document === 'undefined' || document.visibilityState === 'visible';
      const isFocused = typeof document === 'undefined' || document.hasFocus();
      if (isVisible && isFocused) {
        pendingSecondsRef.current += 1;
        if (pendingSecondsRef.current >= 30) {
          flushReadingTime();
        }
      }
    }, 1000);

    return () => {
      clearInterval(tick);
      flushReadingTime();
    };
  }, [book]);

  // Open PDF via 256 KB IPC Range Streaming (supports 5 MB to 500 MB+ PDFs instantly)
  useEffect(() => {
    if (!book) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPdfDoc(null);
    setStreamStats(null);

    const initialPage = Math.max(1, startPageRef.current ?? book.currentPage ?? 1);

    (async () => {
      try {
        const exists = await window.electronAPI.fileExists(book.filePath);
        if (!exists) {
          if (!cancelled) {
            setError('Arquivo não encontrado. O PDF pode ter sido movido ou removido.');
            setLoading(false);
          }
          return;
        }

        const handle = await openStreamingPdf(book.filePath, (stats) => {
          if (!cancelled) {
            setStreamStats(stats);
          }
        });

        if (cancelled) {
          await handle.destroy();
          return;
        }

        streamHandleRef.current = handle;
        const numPages = handle.pdf.numPages;
        const clampedPage = Math.max(1, Math.min(initialPage, numPages));

        setFileSizeBytes(handle.fileSize);
        setPdfProfile(handle.profile);
        setTotalPages(numPages);
        setCurrentPage(clampedPage);
        currentPageRef.current = clampedPage;
        totalPagesRef.current = numPages;
        setPdfDoc(handle.pdf);
        setLoading(false);

        void libraryService.updateProgress(book.id, clampedPage, numPages);
      } catch (err) {
        if (!cancelled) {
          const msg = err instanceof Error ? err.message : 'Erro ao abrir o PDF';
          setError(msg);
          setLoading(false);
        }
      }
    })();

    void libraryService.addHistoryEntry(book.id, book.title, initialPage);

    return () => {
      cancelled = true;
      const handle = streamHandleRef.current;
      streamHandleRef.current = null;
      if (handle) {
        void handle.destroy();
      }
      if (bookRef.current && currentPageRef.current > 0) {
        const delta = pendingSecondsRef.current;
        pendingSecondsRef.current = 0;
        void libraryService.updateLastHistoryEntry(currentPageRef.current, delta);
      }
    };
  }, [book]);

  const saveProgress = useCallback(
    (page: number) => {
      if (!book || totalPages === 0) return;
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
      saveTimeoutRef.current = setTimeout(() => {
        const delta = pendingSecondsRef.current;
        pendingSecondsRef.current = 0;
        void libraryService.updateProgress(book.id, page, totalPages, delta);
        if (delta > 0) {
          void libraryService.updateLastHistoryEntry(page, delta);
        }
      }, 300);
    },
    [book, totalPages],
  );

  const goToPage = useCallback(
    (page: number) => {
      if (totalPages <= 0) return;
      const clamped = Math.max(1, Math.min(totalPages, Math.floor(page)));
      if (clamped === currentPageRef.current) return;
      setCurrentPage(clamped);
      currentPageRef.current = clamped;
      saveProgress(clamped);
    },
    [totalPages, saveProgress],
  );

  const nextPage = useCallback(() => {
    if (!doublePage) {
      goToPage(currentPageRef.current + 1);
      return;
    }
    const { first } = getSpreadRange(currentPageRef.current, totalPages);
    const next = first === 1 ? 2 : first + 2;
    if (next > totalPages || next === currentPageRef.current) return;
    goToPage(next);
  }, [totalPages, doublePage, goToPage]);

  const prevPage = useCallback(() => {
    if (!doublePage) {
      goToPage(currentPageRef.current - 1);
      return;
    }
    const { first } = getSpreadRange(currentPageRef.current, totalPages);
    const prev = first <= 2 ? 1 : first - 2;
    if (prev === currentPageRef.current) return;
    goToPage(prev);
  }, [totalPages, doublePage, goToPage]);

  const firstPage = useCallback(() => {
    goToPage(1);
  }, [goToPage]);

  const lastPage = useCallback(() => {
    goToPage(totalPages);
  }, [totalPages, goToPage]);

  const toggleFullscreen = useCallback(async () => {
    const fs = await window.electronAPI.toggleFullscreen();
    setIsFullscreen(fs);
  }, []);

  const toggleDoublePage = useCallback(() => {
    setDoublePage((prev) => !prev);
  }, []);

  const visiblePages = useMemo(() => {
    if (!doublePage) return [currentPage];
    const { first, last } = getSpreadRange(currentPage, totalPages);
    return last > first ? [first, last] : [first];
  }, [doublePage, currentPage, totalPages]);

  const handleBack = useCallback(async () => {
    if (saveTimeoutRef.current) {
      clearTimeout(saveTimeoutRef.current);
      saveTimeoutRef.current = null;
    }
    const delta = pendingSecondsRef.current;
    pendingSecondsRef.current = 0;
    if (book && currentPageRef.current > 0 && totalPagesRef.current > 0) {
      await libraryService.updateProgress(
        book.id,
        currentPageRef.current,
        totalPagesRef.current,
        delta,
      );
      await libraryService.updateLastHistoryEntry(currentPageRef.current, delta);
      if (currentPageRef.current >= totalPagesRef.current) {
        await libraryService.markCompleted(book.id);
      }
    }
    onBack();
  }, [book, onBack]);

  return {
    currentPage,
    totalPages,
    loading,
    error,
    streamStats,
    fileSizeBytes,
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
    handleBack,
  };
}

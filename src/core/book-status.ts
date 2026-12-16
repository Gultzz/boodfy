import type { Book, Chapter } from './types';

export type BookReadingStatus = 'unread' | 'reading' | 'completed';

export interface BookReadingMetrics {
  status: BookReadingStatus;
  currentPage: number;
  totalPages: number;
  /** Number of pages actually read (0 when unread, currentPage once started, totalPages when completed) */
  pagesRead: number;
  /** Normalized 0..1 reading progress (strictly 0 when unread) */
  progress: number;
  /** Integer 0..100 completion percentage */
  percent: number;
  isUnread: boolean;
  isReading: boolean;
  isCompleted: boolean;
}

/**
 * Single source of truth for book reading status and progress across Library filters,
 * BookCard, ContinueReadingCard, SharedImportModal, and store selectors.
 *
 * Guarantees:
 * - Unread books (`!lastReadAt && currentPage <= 1 && readingTimeMinutes <= 0`) ALWAYS
 *   report `status = 'unread'`, `pagesRead = 0`, `progress = 0`, `percent = 0`.
 * - Once a book is opened or progressed (`hasStarted === true`), it is immediately
 *   `'reading'` (or `'completed'` once `currentPage >= totalPages`).
 * - A 1-page book stays `'unread'` until actually opened, and becomes `'completed'` once opened.
 */
export function getBookReadingMetrics(book: Book): BookReadingMetrics {
  const totalPages = Math.max(1, Math.floor(Number(book.totalPages) || 1));
  const currentPage = Math.max(
    1,
    Math.min(totalPages, Math.floor(Number(book.currentPage) || 1))
  );
  const readingTimeMinutes = Math.max(0, Number(book.readingTimeMinutes) || 0);
  const hasStarted =
    Boolean(book.lastReadAt) || currentPage > 1 || readingTimeMinutes > 0;

  if (!hasStarted) {
    return {
      status: 'unread',
      currentPage,
      totalPages,
      pagesRead: 0,
      progress: 0,
      percent: 0,
      isUnread: true,
      isReading: false,
      isCompleted: false,
    };
  }

  const isCompleted = currentPage >= totalPages;
  const pagesRead = isCompleted ? totalPages : currentPage;
  const progress = Math.min(1, Math.max(0, pagesRead / totalPages));
  const percent = isCompleted ? 100 : Math.min(99, Math.round(progress * 100));

  return {
    status: isCompleted ? 'completed' : 'reading',
    currentPage,
    totalPages,
    pagesRead,
    progress,
    percent,
    isUnread: false,
    isReading: !isCompleted,
    isCompleted,
  };
}

/**
 * Repairs any inconsistent persisted book metadata (out-of-bounds pages, negative time,
 * chapter bounds exceeding totalPages, or read activity missing `lastReadAt`) so every
 * book stays cleanly categorized and numerically accurate across app restarts.
 */
export function sanitizeBookIntegrity(
  book: Book,
  latestActivityAt?: string
): { book: Book; changed: boolean } {
  let changed = false;

  const totalPages = Math.max(1, Math.floor(Number(book.totalPages) || 1));
  const currentPage = Math.max(
    1,
    Math.min(totalPages, Math.floor(Number(book.currentPage) || 1))
  );
  const readingTimeMinutes = Math.max(
    0,
    Math.floor(Number(book.readingTimeMinutes) || 0)
  );

  if (
    totalPages !== book.totalPages ||
    currentPage !== book.currentPage ||
    readingTimeMinutes !== book.readingTimeMinutes
  ) {
    changed = true;
  }

  const hasReadEvidence =
    currentPage > 1 || readingTimeMinutes > 0 || Boolean(latestActivityAt);
  let lastReadAt = book.lastReadAt;
  if (!lastReadAt && hasReadEvidence) {
    lastReadAt = latestActivityAt || book.addedAt || new Date().toISOString();
    changed = true;
  }

  let chapters: Chapter[] = book.chapters;
  if (Array.isArray(book.chapters) && book.chapters.length > 0) {
    let chaptersChanged = false;
    const clampedChapters = book.chapters.map((ch, idx) => {
      const safeStart = Math.max(
        1,
        Math.min(totalPages, Math.floor(Number(ch.startPage) || 1))
      );
      const safeEnd = Math.max(
        safeStart,
        Math.min(totalPages, Math.floor(Number(ch.endPage) || safeStart))
      );
      const safeIndex = typeof ch.index === 'number' ? ch.index : idx;
      if (
        safeStart !== ch.startPage ||
        safeEnd !== ch.endPage ||
        safeIndex !== ch.index
      ) {
        chaptersChanged = true;
        return {
          ...ch,
          index: safeIndex,
          startPage: safeStart,
          endPage: safeEnd,
        };
      }
      return ch;
    });
    if (chaptersChanged) {
      chapters = clampedChapters;
      changed = true;
    }
  }

  if (!changed) {
    return { book, changed: false };
  }

  return {
    book: {
      ...book,
      totalPages,
      currentPage,
      readingTimeMinutes,
      lastReadAt,
      chapters,
    },
    changed: true,
  };
}


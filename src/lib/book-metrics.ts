import { getBookReadingMetrics, type BookReadingMetrics } from '@/core/book-status';
import type { Book as CoreBook } from '@/core/types';
import type { Book } from '@/types';

export function toCoreBookForMetrics(book: Book): CoreBook {
  return {
    id: book.id,
    title: book.title,
    author: book.author ?? '',
    fileUri: book.filePath,
    fileName: book.fileName,
    coverColor: '#1e1b4b',
    coverAccent: '#818cf8',
    totalPages: Math.max(1, book.totalPages || 1),
    currentPage: book.currentPage || 1,
    chapters: [],
    hasPdfBinary: true,
    addedAt: book.addedAt,
    lastReadAt: book.lastReadAt ?? undefined,
    readingTimeMinutes: Math.round((book.readingTimeSeconds ?? 0) / 60),
  };
}

export function getAppBookMetrics(book: Book): BookReadingMetrics {
  return getBookReadingMetrics(toCoreBookForMetrics(book));
}

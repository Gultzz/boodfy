import { BookCard } from './BookCard';
import { BookListItem } from './BookListItem';
import { useLibraryStore } from '@/stores/useLibraryStore';
import type { Book } from '@/types';

interface LibraryBookListProps {
  books: Book[];
  onOpenBook: (book: Book) => void;
  onOpenStudy: (book: Book) => void;
  onContextMenu: (e: React.MouseEvent, book: Book) => void;
  onUnavailableClick: (book: Book) => void;
}

/**
 * Native CSS Grid / Flex list powered by Chromium's `content-visibility: auto`.
 * Eliminates any absolute-positioning overlap during full-page scrolling,
 * cover loading, or window resizing while keeping 120 FPS rendering.
 */
export function LibraryBookList({
  books,
  onOpenBook,
  onOpenStudy,
  onContextMenu,
  onUnavailableClick,
}: LibraryBookListProps) {
  const viewMode = useLibraryStore((s) => s.viewMode);

  if (viewMode === 'list') {
    return (
      <div className="books-container books-list-container">
        <div className="books-list">
          {books.map((book) => (
            <div key={book.id} className="books-list-row">
              <BookListItem
                book={book}
                onClick={() => onOpenBook(book)}
                onOpenStudy={onOpenStudy}
                onContextMenu={(e) => onContextMenu(e, book)}
                onUnavailableClick={onUnavailableClick}
              />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="books-container books-grid-container">
      <div className="books-grid">
        {books.map((book) => (
          <div key={book.id} className="books-grid-cell">
            <BookCard
              book={book}
              onClick={() => onOpenBook(book)}
              onOpenStudy={onOpenStudy}
              onContextMenu={(e) => onContextMenu(e, book)}
              onUnavailableClick={onUnavailableClick}
            />
          </div>
        ))}
      </div>
    </div>
  );
}

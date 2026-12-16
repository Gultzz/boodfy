import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CornerDownRight,
  GraduationCap,
  Search,
  X,
} from '@/components/icons';
import {
  buildChapterTreeIndex,
  flattenVisibleChapters,
  getAllParentChapterIds,
  getInitialCollapsedIds,
} from '@/core/chapter-tree';
import type { Chapter as CoreChapter } from '@/core/types';
import type { Chapter } from '@/types';
import { formatChapterPageRange } from '@/services/study-chapters';
import { useTranslation } from '@/stores/useI18nStore';
import './ChapterOutlineList.css';

export interface ChapterOutlineBadge {
  text: string;
  tone: 'good' | 'mid' | 'low';
}

interface ChapterOutlineListProps {
  chapters: Chapter[];
  activeChapterId?: string | null;
  usedFallback?: boolean;
  searchPlaceholder?: string;
  emptyMessage?: string;
  onSelectChapter: (chapter: Chapter) => void;
  onQuizChapter?: (chapter: Chapter) => void;
  getBadge?: (chapter: Chapter) => ChapterOutlineBadge | null | undefined;
}

const ITEM_HEIGHT = 42;
const OVERSCAN = 8;

export function ChapterOutlineList({
  chapters,
  activeChapterId = null,
  usedFallback = false,
  searchPlaceholder = 'Pesquisar capítulo, subcapítulo ou página...',
  emptyMessage = 'Nenhum capítulo ou subcapítulo encontrado.',
  onSelectChapter,
  onQuizChapter,
  getBadge,
}: ChapterOutlineListProps) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [scrollTop, setScrollTop] = useState(0);
  const [containerHeight, setContainerHeight] = useState(400);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const didInitialScrollRef = useRef(false);

  const chapterMap = useMemo(
    () => new Map(chapters.map((c) => [c.id, c])),
    [chapters],
  );

  const treeIndex = useMemo(() => {
    const coreChapters: CoreChapter[] = chapters.map((c, idx) => ({
      id: c.id,
      index: typeof c.index === 'number' ? c.index : idx,
      title: c.title,
      subtitle: c.subtitle,
      startPage: c.startPage,
      endPage: c.endPage,
      level: c.level ?? 0,
      parentId: c.parentId,
      hasChildren: c.hasChildren,
    }));
    return buildChapterTreeIndex(coreChapters);
  }, [chapters]);

  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() =>
    getInitialCollapsedIds(treeIndex, activeChapterId),
  );

  // Re-initialize smart collapsed state when chapters list changes (e.g. TOC > 30 entries)
  const treeKey = `${chapters.length}:${chapters[0]?.id ?? ''}`;
  useEffect(() => {
    setCollapsedIds(getInitialCollapsedIds(treeIndex, activeChapterId));
    didInitialScrollRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [treeKey]);

  const isSearching = query.trim().length > 0;

  const visibleRows = useMemo(
    () => flattenVisibleChapters(treeIndex, collapsedIds, query),
    [treeIndex, collapsedIds, query],
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateHeight = () => {
      if (el.clientHeight > 0) {
        setContainerHeight(el.clientHeight);
      }
    };

    updateHeight();
    const observer = new ResizeObserver(updateHeight);
    observer.observe(el);

    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (didInitialScrollRef.current || !activeChapterId || visibleRows.length === 0) return;
    const targetIndex = visibleRows.findIndex((r) => r.chapter.id === activeChapterId);
    if (targetIndex >= 0 && containerRef.current) {
      const targetScroll = Math.max(
        0,
        targetIndex * ITEM_HEIGHT - containerHeight / 2 + ITEM_HEIGHT / 2,
      );
      containerRef.current.scrollTop = targetScroll;
      setScrollTop(targetScroll);
      didInitialScrollRef.current = true;
    }
  }, [activeChapterId, visibleRows, containerHeight]);

  const handleScroll = useCallback((e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  }, []);

  const toggleCollapse = useCallback((id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const expandAll = useCallback(() => {
    setCollapsedIds(new Set());
  }, []);

  const collapseAll = useCallback(() => {
    setCollapsedIds(getAllParentChapterIds(treeIndex));
  }, [treeIndex]);

  const totalCount = visibleRows.length;
  const totalHeight = totalCount * ITEM_HEIGHT;
  const startIndex = Math.max(0, Math.floor(scrollTop / ITEM_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(
    totalCount,
    Math.ceil((scrollTop + containerHeight) / ITEM_HEIGHT) + OVERSCAN,
  );

  const virtualSlice = useMemo(() => {
    return visibleRows.slice(startIndex, endIndex).map((row, localIndex) => ({
      ...row,
      appChapter: chapterMap.get(row.chapter.id) ?? ({
        ...row.chapter,
        level: row.depth,
      } as Chapter),
      virtualIndex: startIndex + localIndex,
      top: (startIndex + localIndex) * ITEM_HEIGHT,
    }));
  }, [visibleRows, startIndex, endIndex, chapterMap]);

  const anyCollapsed = collapsedIds.size > 0;

  return (
    <div className="chapter-outline-root">
      <div className="chapter-outline-top-bar">
        <div className="chapter-outline-search">
          <Search size={14} className="chapter-outline-search-icon" />
          <input
            type="text"
            className="input chapter-outline-search-input"
            placeholder={searchPlaceholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t('common.search')}
          />
          {query && (
            <button
              type="button"
              className="chapter-outline-search-clear"
              onClick={() => setQuery('')}
              title={t('common.close')}
            >
              <X size={13} />
            </button>
          )}
        </div>

        <div className="chapter-outline-quick-actions">
          {treeIndex.hasHierarchy && (
            <button
              type="button"
              className="chapter-outline-btn-toggle"
              onClick={anyCollapsed ? expandAll : collapseAll}
            >
              {anyCollapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
              <span>{anyCollapsed ? 'Expandir tudo' : 'Recolher tudo'}</span>
            </button>
          )}

          <span className="chapter-outline-counter">
            {isSearching
              ? `${visibleRows.length} ${visibleRows.length === 1 ? 'resultado' : 'resultados'}`
              : `${chapters.length} ${chapters.length === 1 ? 'item' : 'itens'}`}
          </span>
        </div>
      </div>

      {usedFallback && (
        <p className="chapter-outline-fallback-note">
          Este PDF não possui sumário interno. Dividimos em blocos de 10 páginas.
        </p>
      )}

      <div
        className="chapter-outline-list"
        ref={containerRef}
        onScroll={handleScroll}
        tabIndex={0}
        role="tree"
        aria-label={t('reader.outline')}
      >
        {totalCount === 0 ? (
          <div className="chapter-outline-empty">{emptyMessage}</div>
        ) : (
          <div className="chapter-outline-virtual-spacer" style={{ height: `${totalHeight}px` }}>
            {virtualSlice.map((item) => {
              const { appChapter: chapter, depth, hasChildren, isExpanded, top } = item;
              const isMain = depth === 0;
              const isActive = chapter.id === activeChapterId;
              const badge = getBadge?.(chapter);

              const indentPadding = isMain ? 10 : 12 + Math.min(depth, 3) * 16;

              return (
                <div
                  key={chapter.id}
                  className={`chapter-row-item ${isMain ? 'is-main' : 'is-sub'} ${
                    isActive ? 'is-active' : ''
                  }`}
                  style={{
                    transform: `translateY(${top}px)`,
                    height: `${ITEM_HEIGHT}px`,
                    paddingLeft: `${indentPadding}px`,
                  }}
                  role="treeitem"
                  aria-selected={isActive}
                  aria-expanded={hasChildren ? isExpanded : undefined}
                  onClick={() => onSelectChapter(chapter)}
                  title={`${chapter.title} (${formatChapterPageRange(chapter)})`}
                >
                  {depth > 0 && (
                    <span
                      className="chapter-tree-guide"
                      style={{ left: `${indentPadding - 9}px` }}
                      aria-hidden="true"
                    />
                  )}
                  {hasChildren ? (
                    <button
                      type="button"
                      className="chapter-row-toggle-btn"
                      onClick={(e) => toggleCollapse(chapter.id, e)}
                      aria-label={isExpanded ? 'Collapse' : 'Expand'}
                    >
                      {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    </button>
                  ) : isMain ? (
                    <span className="chapter-row-icon" aria-hidden="true">
                      <BookOpen size={13} />
                    </span>
                  ) : (
                    <span className="chapter-row-sub-branch" aria-hidden="true">
                      <CornerDownRight size={12} />
                    </span>
                  )}

                  <span className="chapter-row-title">{chapter.title}</span>

                  <div className="chapter-row-meta">
                    <span className="chapter-row-pages">{formatChapterPageRange(chapter)}</span>
                    {badge && (
                      <span className={`chapter-row-badge ${badge.tone}`}>{badge.text}</span>
                    )}
                    {onQuizChapter && (
                      <button
                        type="button"
                        className="chapter-row-quiz-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          onQuizChapter(chapter);
                        }}
                        title={t('reader.generateChapterQuiz')}
                        aria-label={t('reader.generateChapterQuiz')}
                      >
                        <GraduationCap size={13} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

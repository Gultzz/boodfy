import {
  cropChapterText as cropChapterTextCore,
  cropPagesToChapter as cropPagesToChapterCore,
  findChapterTitleMatch,
  findNextBoundaryChapter as findNextBoundaryChapterCore,
  findTitlePositionInPage,
} from '@/core/chapter-cropper';
import type { Chapter as CoreChapter } from '@/core/types';
import type { Chapter } from '@/types';
import type { PageText } from './pdf-text';

export { findChapterTitleMatch, findTitlePositionInPage };

function toCoreChapter(c: Chapter, fallbackIdx: number): CoreChapter {
  return {
    id: c.id,
    index: typeof c.index === 'number' ? c.index : fallbackIdx,
    title: c.title,
    subtitle: c.subtitle,
    startPage: c.startPage,
    endPage: c.endPage,
    level: c.level ?? 0,
    parentId: c.parentId,
    hasChildren: c.hasChildren,
  };
}

export function findNextBoundaryChapter(
  allChapters: Chapter[],
  currentChapter: Chapter,
): Chapter | null {
  const coreAll = allChapters.map((c, idx) => toCoreChapter(c, idx));
  const curIdx = allChapters.findIndex((c) => c.id === currentChapter.id);
  const coreCur = toCoreChapter(currentChapter, curIdx >= 0 ? curIdx : 0);
  const matched = findNextBoundaryChapterCore(coreAll, coreCur);
  if (!matched) return null;
  return allChapters.find((c) => c.id === matched.id) ?? null;
}

export function cropChapterText(
  pages: string[],
  chapter: Chapter,
  nextBoundary?: Chapter | null,
) {
  return cropChapterTextCore(
    pages,
    toCoreChapter(chapter, 0),
    nextBoundary ? toCoreChapter(nextBoundary, 1) : null,
  );
}

/**
 * Recorta as páginas extraídas para que contenham ESTRITAMENTE o texto do capítulo selecionado
 * usando o motor de 4 níveis do Boodfy Core Kit (com `foldWithIndexMap`, código decimal `1.2.1`
 * e numeração romana/arábica).
 */
export function cropPagesToChapter(
  pages: PageText[],
  chapter: Chapter,
  allChapters: Chapter[],
): PageText[] {
  const coreAll = allChapters.map((c, idx) => toCoreChapter(c, idx));
  const curIdx = allChapters.findIndex((c) => c.id === chapter.id);
  const coreCur = toCoreChapter(chapter, curIdx >= 0 ? curIdx : 0);
  return cropPagesToChapterCore(pages, coreCur, coreAll);
}

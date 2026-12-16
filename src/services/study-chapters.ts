import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  buildChapters as buildChaptersCore,
  chapterForPage as chapterForPageCore,
  makeChaptersSignature as makeChaptersSignatureCore,
  type PdfOutlineDocumentAdapter,
  type RawOutlineNode,
} from '@/core/study-chapters';
import type { Chapter as CoreChapter } from '@/core/types';
import type { Chapter } from '@/types';

export interface ChapterBuildResult {
  chapters: Chapter[];
  signature: string;
  /** true quando o PDF não tem sumário e usamos blocos de páginas */
  fallback: boolean;
}

const chaptersCache = new WeakMap<PDFDocumentProxy, ChapterBuildResult>();

function toAppChapter(c: CoreChapter): Chapter {
  return {
    id: c.id,
    index: c.index,
    title: c.title,
    subtitle: c.subtitle,
    startPage: c.startPage,
    endPage: c.endPage,
    level: c.level ?? 0,
    parentId: c.parentId,
    hasChildren: c.hasChildren,
  };
}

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

/**
 * Formatação unificada de intervalo de páginas usada no Sumário e no Modo Estudante.
 */
export function formatChapterPageRange(
  chapter: Pick<Chapter, 'startPage' | 'endPage'>,
): string {
  return `pp. ${chapter.startPage}–${chapter.endPage}`;
}

/**
 * Retorna o capítulo ou subcapítulo mais específico que contém a página informada.
 */
export function chapterForPage(chapters: Chapter[], page: number): Chapter | undefined {
  if (!chapters || chapters.length === 0) return undefined;
  const matched = chapterForPageCore(
    chapters.map((c, idx) => toCoreChapter(c, idx)),
    page,
  );
  if (!matched) return undefined;
  return chapters.find((c) => c.id === matched.id) ?? toAppChapter(matched);
}

export function makeChaptersSignature(totalPages: number, chapters: Chapter[]): string {
  return makeChaptersSignatureCore(
    totalPages,
    chapters.map((c, idx) => toCoreChapter(c, idx)),
  );
}

/**
 * Monta os capítulos e subcapítulos a partir do sumário nativo do PDF usando o pipeline v3
 * do Boodfy Core Kit, preservando e normalizando hierarquia, formatação e ordenação.
 */
export async function buildChapters(
  pdf: PDFDocumentProxy,
  totalPages: number,
): Promise<ChapterBuildResult> {
  const cached = chaptersCache.get(pdf);
  if (cached) return cached;

  const adapter: PdfOutlineDocumentAdapter = {
    getOutline: async () => (await pdf.getOutline()) as unknown as RawOutlineNode[] | null,
    getDestination: async (dest: string) => (await pdf.getDestination(dest)) ?? null,
    getPageIndex: async (ref: unknown) => pdf.getPageIndex(ref as { num: number; gen: number }),
  };

  const coreResult = await buildChaptersCore(adapter, totalPages);
  const finalResult: ChapterBuildResult = {
    chapters: coreResult.chapters.map(toAppChapter),
    signature: coreResult.signature,
    fallback: coreResult.fallback,
  };
  chaptersCache.set(pdf, finalResult);
  return finalResult;
}

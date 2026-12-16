import type { Chapter, ChapterCropResult, PageText } from './types';

type MatchLevel = 1 | 2 | 3 | 4;

interface TitleMatch {
  index: number;
  level: MatchLevel;
}

const TITLE_STOPWORDS = new Set([
  'o', 'a', 'os', 'as', 'um', 'uma', 'uns', 'umas',
  'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'nos', 'nas',
  'por', 'para', 'com', 'sem', 'sob', 'sobre', 'entre', 'ate',
  'e', 'ou', 'que', 'se', 'ao', 'aos',
  'the', 'of', 'and', 'in', 'to', 'for', 'with', 'on', 'at', 'by', 'from',
  'capitulo', 'cap', 'chapter', 'ch', 'parte', 'part', 'secao', 'modulo', 'unidade',
]);

const ROMAN_NUMERALS: Record<number, string> = {
  1: 'I', 2: 'II', 3: 'III', 4: 'IV', 5: 'V',
  6: 'VI', 7: 'VII', 8: 'VIII', 9: 'IX', 10: 'X',
  11: 'XI', 12: 'XII', 13: 'XIII', 14: 'XIV', 15: 'XV',
  16: 'XVI', 17: 'XVII', 18: 'XVIII', 19: 'XIX', 20: 'XX',
  21: 'XXI', 22: 'XXII', 23: 'XXIII', 24: 'XXIV', 25: 'XXV',
  30: 'XXX', 40: 'XL', 50: 'L',
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Strips combining diacritical marks while preserving a 1-to-1 character index map
 * back to the original string, so any match in folded text maps to the exact raw offset.
 */
function foldWithIndexMap(input: string): { folded: string; indexMap: number[] } {
  let folded = '';
  const indexMap: number[] = [];

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i];
    const normalized = ch
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();

    for (let j = 0; j < normalized.length; j += 1) {
      folded += normalized[j];
      indexMap.push(i);
    }
  }

  return { folded, indexMap };
}

function foldPlain(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

function toRoman(num: number): string | null {
  if (ROMAN_NUMERALS[num]) return ROMAN_NUMERALS[num];
  if (num < 1 || num > 99) return null;
  const tens = ['', 'X', 'XX', 'XXX', 'XL', 'L', 'LX', 'LXX', 'LXXX', 'XC'];
  const ones = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'];
  return tens[Math.floor(num / 10)] + ones[num % 10];
}

function romanToArabic(roman: string): number | null {
  const upper = roman.toUpperCase();
  const values: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100 };
  let total = 0;
  for (let i = 0; i < upper.length; i += 1) {
    const curr = values[upper[i]];
    const next = values[upper[i + 1]] ?? 0;
    if (!curr) return null;
    total += curr < next ? -curr : curr;
  }
  return total > 0 ? total : null;
}

function extractDecimalSectionCode(title: string): string | null {
  const m = title.match(/^\s*(?:(?:se[çc][ãa]o|subcap[ií]tulo|t[óo]pico|section)\s+)?(\d{1,2}(?:\.\d{1,2}){1,4})(?=\.?(?:\s|$|[:\-–—]))/i);
  return m?.[1] ?? null;
}

function extractChapterNumber(title: string, fallbackNumber?: number): number | null {
  // Never reduce a decimal subchapter like "1.2 Conceitos" into integer "1"
  if (extractDecimalSectionCode(title)) {
    return null;
  }

  const prefixMatch = title.match(
    /(?:cap[ií]tulo|cap\.?|chapter|ch\.?|parte|part|se[çc][ãa]o|m[óo]dulo|unidade)\s*(?:n[º°.]?\s*)?(\d+|[IVXLCDM]+)\b/i
  );
  if (prefixMatch?.[1]) {
    const token = prefixMatch[1];
    if (/^\d+$/.test(token)) return parseInt(token, 10);
    const parsedRoman = romanToArabic(token);
    if (parsedRoman !== null) return parsedRoman;
  }

  const leadingNumber = title.match(/^\s*(\d+)(?:\s*[-–—:.]|\s+)/);
  if (leadingNumber?.[1]) {
    return parseInt(leadingNumber[1], 10);
  }

  return typeof fallbackNumber === 'number' && fallbackNumber > 0 ? fallbackNumber : null;
}

/**
 * 4-Level Chapter Title Matcher:
 * Level 1: Exact case-insensitive match (with diacritic-safe fallback).
 * Level 2: Regex tolerating multiple line breaks, soft hyphens, dashes, and punctuation.
 * Level 3: Sequential match of the first 3 significant keywords.
 * Level 4: Numbering identifiers ("Capítulo X", "Cap. X", "Chapter X", Roman & Arabic).
 */
export function findChapterTitleMatch(
  pageText: string,
  chapterTitle: string,
  chapterNumber?: number,
  searchFromIndex = 0
): TitleMatch | null {
  const trimmedTitle = chapterTitle.trim();
  if (!pageText || !trimmedTitle) return null;

  const safeStart = Math.max(0, Math.min(searchFromIndex, pageText.length));
  const slice = pageText.slice(safeStart);
  if (!slice) return null;

  // Level 1: Exact case-insensitive match
  const directIdx = slice.toLowerCase().indexOf(trimmedTitle.toLowerCase());
  if (directIdx !== -1) {
    return { index: safeStart + directIdx, level: 1 };
  }

  const { folded: foldedSlice, indexMap } = foldWithIndexMap(slice);
  const foldedTitle = foldPlain(trimmedTitle);

  const foldedDirectIdx = foldedSlice.indexOf(foldedTitle);
  if (foldedDirectIdx !== -1) {
    return { index: safeStart + indexMap[foldedDirectIdx], level: 1 };
  }

  // Level 2: Regex tolerating multiple line breaks, hyphens, and extra spaces
  const tokens = foldedTitle
    .split(/[\s\u00AD\u2010-\u2014\-:;,./|()[\]]+/)
    .filter((token) => token.length > 0);

  if (tokens.length >= 2) {
    const pattern = tokens.map(escapeRegExp).join('[\\s\\u00AD\\u2010-\\u2014\\-:;,.\\/]+');
    const regex = new RegExp(pattern, 'i');
    const match = regex.exec(foldedSlice);
    if (match && typeof match.index === 'number') {
      return { index: safeStart + indexMap[match.index], level: 2 };
    }
  }

  // Level 3: First 3 significant keywords (ignoring short stopwords & chapter prefixes)
  const keywords = tokens.filter(
    (token) => token.length >= 3 && !TITLE_STOPWORDS.has(token) && !/^\d+$/.test(token)
  );
  const anchorKeywords = keywords.slice(0, 3);

  if (anchorKeywords.length >= 2) {
    const kwPattern = anchorKeywords
      .map((kw) => `\\b${escapeRegExp(kw)}\\w*`)
      .join('[\\s\\S]{0,65}?');
    const kwRegex = new RegExp(kwPattern, 'i');
    const kwMatch = kwRegex.exec(foldedSlice);
    if (kwMatch && typeof kwMatch.index === 'number') {
      return { index: safeStart + indexMap[kwMatch.index], level: 3 };
    }
  } else if (anchorKeywords.length === 1 && anchorKeywords[0].length >= 5) {
    const singleRegex = new RegExp(`(?:^|\\n)\\s*[^\\n]{0,24}\\b${escapeRegExp(anchorKeywords[0])}\\b`, 'i');
    const singleMatch = singleRegex.exec(foldedSlice);
    if (singleMatch && typeof singleMatch.index === 'number') {
      return { index: safeStart + indexMap[singleMatch.index], level: 3 };
    }
  }

  // Level 4: Hierarchical decimal code ("1.2", "1.2.1") OR integer chapter numbering ("Capítulo X", "Cap. X", ...)
  const decimalCode = extractDecimalSectionCode(trimmedTitle);
  if (decimalCode) {
    const decRegex = new RegExp(
      `(?:^|[\\n\\r])\\s*((?:(?:secao|subcapitulo|topico|section)\\s+)?${escapeRegExp(decimalCode)})(?=[\\s.:;\\-\\u2013\\u2014\\n\\r]|$)`,
      'i'
    );
    const decMatch = decRegex.exec(foldedSlice);
    if (decMatch && typeof decMatch.index === 'number') {
      const leadingOffset = decMatch[0].length - decMatch[1].length;
      const matchedFoldedPos = decMatch.index + leadingOffset;
      return { index: safeStart + indexMap[matchedFoldedPos], level: 4 };
    }
    return null;
  }

  const num = extractChapterNumber(trimmedTitle, chapterNumber);
  if (num !== null) {
    const roman = toRoman(num);
    const numAlts = roman ? `(?:${num}|${escapeRegExp(roman.toLowerCase())})` : `${num}`;
    const numRegex = new RegExp(
      `(?:^|[\\n\\r\\s])((?:capitulo|cap\\.?|chapter|ch\\.?|parte|part|secao|modulo|unidade)\\s*(?:n[o°.]?\\s*)?${numAlts})(?=$|[\\s:;.\\-\\u2013\\u2014\\n\\r])`,
      'i'
    );
    const numMatch = numRegex.exec(foldedSlice);
    if (numMatch && typeof numMatch.index === 'number') {
      const leadingOffset = numMatch[0].length - numMatch[1].length;
      const matchedFoldedPos = numMatch.index + leadingOffset;
      return { index: safeStart + indexMap[matchedFoldedPos], level: 4 };
    }
  }

  return null;
}

/**
 * Strictly crops a chapter's text from a book's page array so content from the
 * preceding chapter (on startPage) and the following chapter (on nextBoundary.startPage)
 * is completely discarded before generating quizzes.
 */
export function cropChapterText(
  pages: string[],
  chapter: Chapter,
  nextBoundary?: Chapter | null
): ChapterCropResult {
  if (!pages.length) {
    return {
      text: '',
      startCropped: false,
      endCropped: false,
      matchedStartLevel: null,
      matchedEndLevel: null,
      charCount: 0,
      pageCount: 0,
    };
  }

  const startPage = Math.max(1, Math.min(chapter.startPage, pages.length));
  const rawEndPage = nextBoundary
    ? Math.max(chapter.endPage, nextBoundary.startPage)
    : chapter.endPage;
  const endPage = Math.max(startPage, Math.min(rawEndPage, pages.length));

  const selectedPages: string[] = [];
  for (let p = startPage; p <= endPage; p += 1) {
    selectedPages.push(pages[p - 1] ?? '');
  }

  let startCropped = false;
  let endCropped = false;
  let matchedStartLevel: MatchLevel | null = null;
  let matchedEndLevel: MatchLevel | null = null;

  // 1. Crop start page: find current chapter title and discard everything before it
  const firstPageRaw = selectedPages[0] ?? '';
  const startMatch = findChapterTitleMatch(firstPageRaw, chapter.title, chapter.index + 1, 0);
  if (startMatch) {
    selectedPages[0] = firstPageRaw.slice(startMatch.index);
    startCropped = startMatch.index > 0;
    matchedStartLevel = startMatch.level;
  }

  // 2. Crop transition / end page: find next chapter title and discard everything from it onward
  if (nextBoundary && nextBoundary.startPage >= startPage && nextBoundary.startPage <= endPage) {
    const boundaryRelativeIdx = nextBoundary.startPage - startPage;
    const boundaryPageText = selectedPages[boundaryRelativeIdx] ?? '';

    // If both chapters share the same page, search strictly after the current chapter's title
    const searchOffset =
      boundaryRelativeIdx === 0
        ? Math.min(boundaryPageText.length, Math.max(1, chapter.title.length))
        : 0;

    const endMatch = findChapterTitleMatch(
      boundaryPageText,
      nextBoundary.title,
      nextBoundary.index + 1,
      searchOffset
    );

    if (endMatch) {
      selectedPages[boundaryRelativeIdx] = boundaryPageText.slice(0, endMatch.index);
      // Drop any subsequent pages beyond the transition page
      selectedPages.length = boundaryRelativeIdx + 1;
      endCropped = true;
      matchedEndLevel = endMatch.level;
    } else if (nextBoundary.startPage > chapter.endPage && boundaryRelativeIdx === selectedPages.length - 1) {
      // Next chapter starts on the page right after chapter.endPage and wasn't mid-page
      selectedPages.pop();
    }
  }

  const nonEmptyPages = selectedPages
    .map((page) => page.trim())
    .filter((page) => page.length > 0);

  const combinedText = nonEmptyPages
    .join('\n\n')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return {
    text: combinedText,
    startCropped,
    endCropped,
    matchedStartLevel,
    matchedEndLevel,
    charCount: combinedText.length,
    pageCount: nonEmptyPages.length,
  };
}

// ============================================================================
// Exact Study Pipeline Cropper (Section 3: findNextBoundaryChapter,
// findTitlePositionInPage, cropPagesToChapter)
// ============================================================================

/**
 * Stage 1 — Finds the delimiting next chapter/subchapter after `currentChapter`:
 * Scans `currentIndex + 1 .. allChapters.length - 1` for the FIRST candidate with
 * `candidate.level <= currentChapter.level` (next sibling or ancestor's sibling,
 * never one of `currentChapter`'s own nested children).
 */
export function findNextBoundaryChapter(
  allChapters: Chapter[],
  currentChapter: Chapter
): Chapter | null {
  if (!allChapters.length) return null;
  const currentIndex = allChapters.findIndex((c) => c.id === currentChapter.id);
  if (currentIndex === -1) return null;

  const currentLevel = currentChapter.level ?? 0;

  for (let i = currentIndex + 1; i < allChapters.length; i += 1) {
    const candidate = allChapters[i];
    if ((candidate.level ?? 0) <= currentLevel) {
      return candidate;
    }
  }

  // Only check beyond all descendants if no descendant exists after currentIndex
  const hasFollowingDescendants =
    currentIndex + 1 < allChapters.length &&
    (allChapters[currentIndex + 1].level ?? 0) > currentLevel;

  if (!hasFollowingDescendants) {
    for (let i = currentIndex + 1; i < allChapters.length; i += 1) {
      const candidate = allChapters[i];
      if (candidate.startPage >= currentChapter.startPage) {
        return candidate;
      }
    }
  }

  return null;
}

/**
 * Stage 2 — Locates the exact raw character offset of `title` inside `pageText`
 * via the 4-level cascade (direct match, flexible NFD keywords regex, first 3
 * keywords regex, and decimal/numeric heading fallback). Returns -1 if not found.
 */
export function findTitlePositionInPage(
  pageText: string,
  title: string,
  searchFromIndex = 0
): number {
  const match = findChapterTitleMatch(pageText, title, undefined, searchFromIndex);
  return match ? match.index : -1;
}

/**
 * Stage 3 — Strictly crops an array of `PageText` objects to the exact text belonging
 * to `chapter` (including mid-page splits when two chapters/subchapters share a physical
 * PDF page). Falls back safely to the original `pages` array if cropping yields empty.
 */
export function cropPagesToChapter(
  pages: PageText[],
  chapter: Chapter,
  allChapters: Chapter[]
): PageText[] {
  if (!pages.length) return [];

  const nextBoundary = findNextBoundaryChapter(allChapters, chapter);
  const croppedPages: PageText[] = [];

  for (let i = 0; i < pages.length; i += 1) {
    const page = pages[i];
    if (page.pageNumber < chapter.startPage) continue;
    if (nextBoundary && page.pageNumber > nextBoundary.startPage) continue;
    if (!nextBoundary && page.pageNumber > chapter.endPage) continue;

    let text = page.text ?? '';

    // Start crop: trim preceding chapter text before this chapter's title
    if (page.pageNumber === chapter.startPage) {
      const startIdx = findTitlePositionInPage(text, chapter.title, 0);
      if (startIdx > 0) {
        text = text.slice(startIdx).trim();
      }
    }

    // End crop: trim following chapter text starting at nextBoundary's title
    if (nextBoundary && page.pageNumber === nextBoundary.startPage) {
      const searchFrom =
        page.pageNumber === chapter.startPage
          ? Math.min(text.length, Math.max(1, chapter.title.length))
          : 0;
      const nextIdx = findTitlePositionInPage(text, nextBoundary.title, searchFrom);
      if (nextIdx !== -1) {
        text = text.slice(0, nextIdx).trim();
      } else if (nextBoundary.startPage > chapter.endPage) {
        continue;
      }
    }

    if (text.trim().length > 0) {
      croppedPages.push({
        pageNumber: page.pageNumber,
        text: text.trim(),
      });
    }
  }

  return croppedPages.length > 0 ? croppedPages : pages;
}


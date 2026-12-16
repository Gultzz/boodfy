import type { PDFDocumentProxy } from 'pdfjs-dist';
import {
  repairSplitDropCapsInText,
  shouldJoinDropCapWithoutSpace,
} from '@/core/audiobook-text';

export interface PageText {
  pageNumber: number;
  text: string;
}

interface TextItemLike {
  str?: string;
  hasEOL?: boolean;
  transform?: number[];
  height?: number;
  width?: number;
}

/** Número máximo de páginas extraídas por capítulo (amostragem distribuída para capítulos longos) */
const MAX_CHAPTER_PAGES_TO_EXTRACT = 18;
/** Concorrência máxima ao extrair páginas em paralelo do worker PDF.js */
const EXTRACTION_BATCH_SIZE = 6;

/** Cache em memória do texto limpo (com capitulares reparadas) por página */
const pdfPageTextCache = new WeakMap<PDFDocumentProxy, Map<number, string>>();
/** Cache em memória dos parágrafos estruturados para o modo Texto Fluido */
const pdfFluidParagraphsCache = new WeakMap<PDFDocumentProxy, Map<number, string[]>>();

function getDocCache(pdf: PDFDocumentProxy): Map<number, string> {
  let cache = pdfPageTextCache.get(pdf);
  if (!cache) {
    cache = new Map<number, string>();
    pdfPageTextCache.set(pdf, cache);
  }
  return cache;
}

function getParagraphsCache(pdf: PDFDocumentProxy): Map<number, string[]> {
  let cache = pdfFluidParagraphsCache.get(pdf);
  if (!cache) {
    cache = new Map<number, string[]>();
    pdfFluidParagraphsCache.set(pdf, cache);
  }
  return cache;
}

/**
 * Camada geométrica de reparo de capitulares (drop caps de 1..5+ linhas)
 * e linearização limpa de `page.getTextContent()` do PDF.js.
 */
export function extractCleanTextFromItems(rawItems: TextItemLike[]): string {
  if (!Array.isArray(rawItems) || rawItems.length === 0) return '';

  interface ParsedItem {
    idx: number;
    str: string;
    trimmed: string;
    hasEOL: boolean;
    x: number | null;
    y: number | null;
    w: number;
    fontSize: number;
    isRotated: boolean;
    consumed: boolean;
    prependPrefix: string;
  }

  const parsed: ParsedItem[] = [];
  const bodySizes: number[] = [];

  for (let i = 0; i < rawItems.length; i += 1) {
    const it = rawItems[i];
    if (!it || typeof it.str !== 'string') continue;
    const tr = Array.isArray(it.transform) && it.transform.length >= 6 ? it.transform : null;
    const a = tr ? Number(tr[0]) || 0 : 0;
    const b = tr ? Number(tr[1]) || 0 : 0;
    const c = tr ? Number(tr[2]) || 0 : 0;
    const d = tr ? Number(tr[3]) || 0 : 0;
    const x = tr ? Number(tr[4]) : null;
    const y = tr ? Number(tr[5]) : null;
    const scaleX = tr ? Math.hypot(a, b) : 0;
    const scaleY = tr ? Math.hypot(c, d) : 0;
    const fontSize = Math.max(scaleY, scaleX, typeof it.height === 'number' ? it.height : 0);
    const isRotated = tr ? Math.abs(b) > Math.abs(a) * 0.35 && Math.abs(b) > 0.5 : false;
    const width =
      typeof it.width === 'number' && it.width > 0
        ? it.width
        : fontSize > 0
          ? it.str.length * fontSize * 0.55
          : 0;
    const trimmed = it.str.trim();

    parsed.push({
      idx: parsed.length,
      str: it.str,
      trimmed,
      hasEOL: Boolean(it.hasEOL),
      x,
      y,
      w: width,
      fontSize,
      isRotated,
      consumed: false,
      prependPrefix: '',
    });

    if (!isRotated && fontSize >= 4 && trimmed.length >= 3 && /[A-Za-zÀ-ÿ]/.test(trimmed)) {
      bodySizes.push(fontSize);
    }
  }

  if (parsed.length === 0) return '';

  let bodySize = 0;
  if (bodySizes.length > 0) {
    bodySizes.sort((m, n) => m - n);
    bodySize = bodySizes[Math.floor(bodySizes.length * 0.5)]!;
  }

  // Camada geométrica: identifica letras capitulares grandes (>= 1.45x mediana) adjacentes a 1..5 linhas
  if (bodySize >= 4) {
    const dropCapRegex = /^(["“«‘'¡¿(]?)([A-ZÀ-ÖØ-Þ])$/;
    const candidates: Array<{ rec: ParsedItem; quotePrefix: string; letter: string }> = [];
    const candidateSet = new Set<number>();

    for (let ci = 0; ci < parsed.length; ci += 1) {
      const p = parsed[ci]!;
      if (p.isRotated || p.x === null || p.y === null) continue;
      if (p.fontSize < bodySize * 1.42) continue;
      const dm = p.trimmed.match(dropCapRegex);
      if (!dm) continue;
      candidates.push({ rec: p, quotePrefix: dm[1] ?? '', letter: dm[2]! });
      candidateSet.add(p.idx);
    }

    if (candidates.length > 0) {
      interface LineStart {
        rec: ParsedItem;
        x: number;
        y: number;
        fontSize: number;
        leadingSpace: boolean;
        claimed: boolean;
      }

      const lineStarts: LineStart[] = [];
      let prevLineY: number | null = null;
      let prevWasEOL = true;

      for (let li = 0; li < parsed.length; li += 1) {
        const item = parsed[li]!;
        if (candidateSet.has(item.idx)) continue;
        if (!item.trimmed) {
          if (item.hasEOL) prevWasEOL = true;
          continue;
        }
        const isNewLine =
          prevWasEOL ||
          prevLineY === null ||
          item.y === null ||
          Math.abs(item.y - prevLineY) > Math.max(4, bodySize * 0.45);

        if (isNewLine && item.x !== null && item.y !== null && !item.isRotated) {
          let leadingSpace = /^\s+/.test(item.str);
          const prevItem = li > 0 ? parsed[li - 1] : null;
          if (
            !leadingSpace &&
            prevItem &&
            !candidateSet.has(prevItem.idx) &&
            !prevItem.trimmed &&
            prevItem.str.length > 0 &&
            !prevItem.hasEOL &&
            prevItem.y !== null &&
            Math.abs(prevItem.y - item.y) <= bodySize * 0.45
          ) {
            leadingSpace = true;
          }
          lineStarts.push({
            rec: item,
            x: item.x,
            y: item.y,
            fontSize: item.fontSize || bodySize,
            leadingSpace,
            claimed: false,
          });
        }

        if (item.y !== null) prevLineY = item.y;
        prevWasEOL = item.hasEOL;
      }

      const ONE_LETTER_WORDS = new Set(['A', 'O', 'E', 'É', 'À', 'I', 'Y', 'U', 'Ô']);

      for (const cand of candidates) {
        const cap = cand.rec;
        if (cap.x === null || cap.y === null) continue;
        const capW = Math.max(cap.w, cap.fontSize * 0.45);
        const capRight = cap.x + capW;
        const capTop = cap.y + cap.fontSize * 0.9;
        const capBottom = cap.y - cap.fontSize * 0.25;

        const wrapped: Array<{ line: LineStart; gap: number }> = [];
        for (const line of lineStarts) {
          if (line.claimed) continue;
          if (line.fontSize > cap.fontSize * 0.78) continue;

          const lineMidY = line.y + line.fontSize * 0.35;
          if (lineMidY < capBottom - bodySize * 0.45 || lineMidY > capTop + bodySize * 0.65) {
            continue;
          }
          if (line.x < cap.x + capW * 0.35) continue;
          const gap = line.x - capRight;
          if (gap < -bodySize * 0.65 || gap > bodySize * 2.6) continue;
          if (!/^[A-Za-zÀ-ÖØ-öø-ÿ'’-]/.test(line.rec.trimmed)) continue;

          wrapped.push({ line, gap });
        }

        if (wrapped.length === 0) continue;
        wrapped.sort((u, v) => v.line.y - u.line.y);
        const topEntry = wrapped[0]!;
        const topLine = topEntry.line;

        const wordMatch = topLine.rec.trimmed.match(/^(['’-]?[A-Za-zÀ-ÖØ-öø-ÿ]+)/);
        if (!wordMatch) continue;
        const firstWord = wordMatch[1]!;

        const isTitleCase = /^[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]/.test(firstWord);
        if (wrapped.length === 1) {
          if (Math.abs(cap.y - topLine.y) > bodySize * 0.85) continue;
          if (topEntry.gap > bodySize * 1.45) continue;
          if (isTitleCase && !ONE_LETTER_WORDS.has(cand.letter.toUpperCase())) continue;
        } else if (isTitleCase && !ONE_LETTER_WORDS.has(cand.letter.toUpperCase())) {
          continue;
        }

        let extraLeadingSpace = topLine.leadingSpace;
        if (!extraLeadingSpace && wrapped.length >= 2) {
          if (topLine.x > wrapped[1]!.line.x + bodySize * 0.24) {
            extraLeadingSpace = true;
          }
        }

        const joinNoSpace = shouldJoinDropCapWithoutSpace(
          cand.letter,
          firstWord,
          extraLeadingSpace,
        );

        let extraQuote = '';
        if (!cand.quotePrefix && cap.idx > 0) {
          const maybeQuote = parsed[cap.idx - 1];
          if (
            maybeQuote &&
            !maybeQuote.consumed &&
            !candidateSet.has(maybeQuote.idx) &&
            /^["“«‘'¡¿(]$/.test(maybeQuote.trimmed) &&
            maybeQuote.x !== null &&
            maybeQuote.y !== null &&
            cap.x - maybeQuote.x >= -bodySize * 0.4 &&
            cap.x - maybeQuote.x <= capW * 1.4 &&
            Math.abs(maybeQuote.y - cap.y) <= cap.fontSize * 1.1
          ) {
            extraQuote = maybeQuote.trimmed;
            maybeQuote.consumed = true;
          }
        }

        topLine.rec.prependPrefix = `${extraQuote}${cand.quotePrefix}${cand.letter}${joinNoSpace ? '' : ' '}`;
        topLine.rec.str = topLine.rec.str.replace(/^\s+/, '');
        topLine.claimed = true;
        cap.consumed = true;
      }
    }
  }

  let lastY: number | null = null;
  let lastRight: number | null = null;
  let lastFontSize = bodySize || 12;
  let text = '';
  const yBreakThreshold = bodySize >= 4 ? Math.max(4, bodySize * 0.48) : 10;

  for (const cur of parsed) {
    if (cur.consumed) continue;
    const piece = cur.prependPrefix ? cur.prependPrefix + cur.str : cur.str;
    const yVal = cur.y !== null ? Math.round(cur.y) : null;

    if (lastY !== null && yVal !== null && Math.abs(yVal - lastY) > yBreakThreshold && !text.endsWith('\n')) {
      // Detect large vertical paragraph gap -> insert blank line
      const gap = Math.abs(yVal - lastY);
      text += bodySize >= 4 && gap > bodySize * 1.85 ? '\n\n' : '\n';
      lastRight = null;
    } else if (
      text.length > 0 &&
      !text.endsWith(' ') &&
      !text.endsWith('\n') &&
      piece.length > 0 &&
      !piece.startsWith(' ')
    ) {
      let shouldInsertSpace = true;
      if (cur.x !== null && lastRight !== null && bodySize >= 4) {
        const xGap = cur.x - lastRight;
        const minSpaceGap = Math.max(0.8, Math.min(lastFontSize, cur.fontSize || lastFontSize) * 0.14);
        if (xGap >= -minSpaceGap * 2 && xGap < minSpaceGap) {
          shouldInsertSpace = false;
        }
      }
      if (shouldInsertSpace) text += ' ';
    }

    text += piece;
    if (cur.hasEOL) {
      text += '\n';
      lastRight = null;
    } else if (cur.x !== null && cur.w > 0) {
      lastRight = cur.x + cur.w;
      if (cur.fontSize > 0) lastFontSize = cur.fontSize;
    } else {
      lastRight = null;
    }
    if (yVal !== null) lastY = yVal;
  }

  const dehyphenated = text
    .replace(/(\p{L})-\s*\n\s*(\p{L})/gu, '$1$2')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  // Camada textual complementar de reparo de capitulares
  return repairSplitDropCapsInText(dehyphenated);
}

/**
 * Identifica títulos de capítulos/partes/seções para destaque editorial no Modo Texto Fluido
 * (`+5px` e barra decorativa de `36×3px` na cor primária).
 */
export function isChapterHeadingParagraph(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length === 0 || trimmed.length >= 95) return false;
  return /^(?:cap[íi]tulo|chapter|parte|part|se[çc][ãa]o|section|m[óo]dulo|unidade|pr[óo]logo|ep[íi]logo|introdu[çc][ãa]o|pref[áa]cio|conclus[ãa]o)\b/i.test(
    trimmed,
  );
}

/**
 * Reconstrução determinística de parágrafos para o Modo Texto Fluido (Reflow):
 * - Aplica `repairSplitDropCapsInText`
 * - Preserva quebras duplas (`\n\n`)
 * - Reúne palavras quebradas por hífen
 * - Inicia novo parágrafo em listas/bullets, maiúscula após final de sentença ou linha curta (<= 72% p80)
 */
export function splitIntoReflowParagraphs(rawText: string): string[] {
  if (!rawText || !rawText.trim()) return [];

  const repaired = repairSplitDropCapsInText(rawText)
    .replace(/\r\n?/g, '\n')
    .replace(/(\p{L})-\s*\n\s*(\p{L})/gu, '$1$2');

  const rawBlocks = repaired.split(/\n{2,}/);
  const paragraphs: string[] = [];

  for (const block of rawBlocks) {
    const lines = block
      .split('\n')
      .map((l) => l.replace(/[ \t]+/g, ' ').trim())
      .filter((l) => l.length > 0 && !/^(?:p[aá]g\.?\s*)?\d{1,4}$/i.test(l));

    if (lines.length === 0) continue;

    // Calcula percentil 80 de comprimento de linha para detectar quebras reais de parágrafo
    const lengths = lines.map((l) => l.length).sort((a, b) => a - b);
    const p80 = lengths[Math.min(lengths.length - 1, Math.floor(lengths.length * 0.8))] ?? 60;
    const shortLineThreshold = Math.max(24, p80 * 0.72);

    let buffer = lines[0]!;
    let prevLen = lines[0]!.length;

    for (let i = 1; i < lines.length; i += 1) {
      const curr = lines[i]!;
      const prevEndsSentence = /[.!?…:]["”’»)]*$/.test(buffer);
      const currStartsBullet = /^(?:[•▪▸►◦‣–—-]\s+|\d{1,2}[.)]\s+)/.test(curr);
      const currStartsUpper = /^[A-ZÁÉÍÓÚÂÊÔÃÕÇ“"«—–-]/.test(curr);
      const prevWasHeading = isChapterHeadingParagraph(buffer);
      const currIsHeading = isChapterHeadingParagraph(curr);

      const shouldBreak =
        prevWasHeading ||
        currIsHeading ||
        currStartsBullet ||
        (prevEndsSentence && currStartsUpper && prevLen <= shortLineThreshold);

      if (shouldBreak) {
        paragraphs.push(buffer.trim());
        buffer = curr;
      } else if (/(\p{L})-$/u.test(buffer) && /^\p{Ll}/u.test(curr)) {
        buffer = buffer.slice(0, -1) + curr;
      } else {
        buffer += ' ' + curr;
      }
      prevLen = curr.length;
    }

    if (buffer.trim()) {
      paragraphs.push(buffer.trim());
    }
  }

  return paragraphs;
}

/**
 * Extrai texto limpo de uma única página direto do `pdfDoc` já aberto (~15-40ms),
 * com cache em memória e reparo de capitulares.
 */
export async function extractSinglePageCleanText(
  pdf: PDFDocumentProxy,
  pageNumber: number,
): Promise<string> {
  const cache = getDocCache(pdf);
  const cached = cache.get(pageNumber);
  if (cached !== undefined) return cached;

  try {
    const page = await pdf.getPage(pageNumber);
    const content = await page.getTextContent();
    const cleaned = extractCleanTextFromItems(content.items as TextItemLike[]);
    cache.set(pageNumber, cleaned);
    return cleaned;
  } catch (err) {
    console.warn(`Erro ao extrair texto da página ${pageNumber}:`, err);
    return '';
  }
}

/**
 * Extrai parágrafos bem estruturados de uma página PDF para o modo Texto Fluido.
 */
export async function extractPageParagraphs(
  pdf: PDFDocumentProxy,
  pageNumber: number,
): Promise<string[]> {
  const cache = getParagraphsCache(pdf);
  const cached = cache.get(pageNumber);
  if (cached !== undefined) return cached;

  const cleanText = await extractSinglePageCleanText(pdf, pageNumber);
  const paragraphs = splitIntoReflowParagraphs(cleanText);
  cache.set(pageNumber, paragraphs);
  return paragraphs;
}

/**
 * Pré-extrai sob demanda uma janela compacta de 12 páginas (`center - 1 .. center + 11`)
 * de forma cooperativa (cedendo 12ms entre páginas) para navegação instantânea no Reflow.
 */
export function prefetchReflowWindow(
  pdf: PDFDocumentProxy,
  centerPage: number,
  totalPages: number,
): () => void {
  let cancelled = false;
  const from = Math.max(1, centerPage - 1);
  const to = Math.min(totalPages, centerPage + 11);

  (async () => {
    for (let p = from; p <= to; p += 1) {
      if (cancelled) return;
      if (!getParagraphsCache(pdf).has(p)) {
        await extractPageParagraphs(pdf, p);
        await new Promise((r) => setTimeout(r, 12));
      }
    }
  })().catch(() => undefined);

  return () => {
    cancelled = true;
  };
}

/**
 * Seleciona até `maxPages` páginas distribuídas uniformemente pelo capítulo
 * (garantindo início, meio e fim) para leitura ultrarrápida mesmo em capítulos extensos.
 */
function selectPagesToExtract(from: number, to: number, maxPages: number): number[] {
  const total = to - from + 1;
  if (total <= maxPages) {
    const all: number[] = [];
    for (let p = from; p <= to; p += 1) all.push(p);
    return all;
  }

  const selected = new Set<number>();
  for (let i = 0; i < maxPages; i += 1) {
    const page = Math.round(from + (i * (total - 1)) / (maxPages - 1));
    selected.add(page);
  }
  return Array.from(selected).sort((a, b) => a - b);
}

/**
 * Extrai o texto de um intervalo de páginas do PDF usando cache em memória,
 * amostragem inteligente e execução em lotes paralelos.
 */
export async function extractPagesText(
  pdf: PDFDocumentProxy,
  startPage: number,
  endPage: number,
): Promise<PageText[]> {
  const from = Math.max(1, Math.min(startPage, pdf.numPages));
  const to = Math.max(from, Math.min(endPage, pdf.numPages));
  const targetPages = selectPagesToExtract(from, to, MAX_CHAPTER_PAGES_TO_EXTRACT);
  const results: PageText[] = [];

  for (let i = 0; i < targetPages.length; i += EXTRACTION_BATCH_SIZE) {
    const batch = targetPages.slice(i, i + EXTRACTION_BATCH_SIZE);
    const batchResults = await Promise.all(
      batch.map(async (pageNumber): Promise<PageText> => ({
        pageNumber,
        text: await extractSinglePageCleanText(pdf, pageNumber),
      })),
    );
    results.push(...batchResults);
  }

  return results;
}

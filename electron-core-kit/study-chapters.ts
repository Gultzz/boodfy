import type { Chapter, ChapterBuildResult } from './types';

export const FALLBACK_BLOCK_SIZE = 10; // Block size when PDF has no native outline
export const MAX_CHAPTERS = 50000;     // Safety cap
export const MAX_HIERARCHY_LEVEL = 3;  // Allowed levels: 0 (chapter), 1, 2, 3 (subchapters)
export const SIGNATURE_VERSION = 'v3'; // Cache signature version

export interface RawOutlineNode {
  title?: string;
  dest?: string | unknown[] | null;
  items?: RawOutlineNode[] | null;
}

export interface ResolvedOutlineNode {
  title: string;
  page: number;
  originalIndex?: number;
  children: ResolvedOutlineNode[];
}

export interface PdfOutlineDocumentAdapter {
  getOutline(): Promise<RawOutlineNode[] | null>;
  getDestination(dest: string): Promise<unknown[] | null>;
  getPageIndex(ref: unknown): Promise<number>;
}

interface FlatOutlineEntry {
  title: string;
  page: number;
  level: number;
}

// ============================================================================
// Stable DJB2 Hash & Chapter Signature
// ============================================================================

export function hashString(value: string): string {
  let hash = 5381;
  for (let i = 0; i < value.length; i += 1) {
    hash = ((hash << 5) + hash + value.charCodeAt(i)) | 0;
  }
  return (hash >>> 0).toString(36);
}

export function makeChaptersSignature(
  totalPages: number,
  chapters: Chapter[]
): string {
  const body = chapters
    .map((c) => `${c.startPage}-${c.endPage}-${c.level ?? 0}-${c.title}`)
    .join('|');
  return `${SIGNATURE_VERSION}:${totalPages}#${hashString(body)}`;
}

// ============================================================================
// Step 1 — Unwrap Single Root Wrapper Nodes
// ============================================================================

export function unwrapSingleRootNodes(nodes: RawOutlineNode[]): RawOutlineNode[] {
  let current = nodes;
  while (
    current.length === 1 &&
    Array.isArray(current[0]?.items) &&
    current[0].items.length > 1
  ) {
    current = current[0].items;
  }
  return current;
}

// ============================================================================
// Step 2 — Recursive Outline Resolution & Title Cleaning
// ============================================================================

export function cleanOutlineTitle(rawTitle: string | undefined, page: number): string {
  const cleaned = (rawTitle ?? '')
    .replace(/^(?:\u00FE\u00FF|\u00FF\u00FE|\uFEFF|\u00EF\u00BB\u00BF)+/g, '')
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .replace(/(?:\s*[.·•…]{2,}\s*\d*\s*|\s+[.·•…]+\s*)$/u, '')
    .trim()
    .slice(0, 140)
    .trim();

  return cleaned.length > 0 ? cleaned : `Seção da página ${page}`;
}

async function resolvePageFromDest(
  pdf: PdfOutlineDocumentAdapter,
  dest: string | unknown[] | null | undefined
): Promise<number | null> {
  if (!dest) return null;
  try {
    const target = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
    if (!Array.isArray(target) || target.length === 0) return null;
    const ref = target[0];
    if (typeof ref === 'number' && Number.isFinite(ref)) {
      return Math.floor(ref) + 1;
    }
    if (ref && typeof ref === 'object') {
      const idx = await pdf.getPageIndex(ref);
      if (typeof idx === 'number' && Number.isFinite(idx)) {
        return Math.floor(idx) + 1;
      }
    }
  } catch {
    // Ignore unresolvable bookmark destinations cleanly
  }
  return null;
}

function clampSubtreeMinPage(node: ResolvedOutlineNode, minPage: number): void {
  if (node.page < minPage) {
    node.page = minPage;
  }
  for (let i = 0; i < node.children.length; i += 1) {
    clampSubtreeMinPage(node.children[i], node.page);
  }
}

export async function resolveOutlineTree(
  pdf: PdfOutlineDocumentAdapter,
  rawNodes: RawOutlineNode[],
  totalPages: number
): Promise<ResolvedOutlineNode[]> {
  if (!Array.isArray(rawNodes) || rawNodes.length === 0) return [];

  const resolved = await Promise.all(
    rawNodes.map(async (node, originalIndex): Promise<ResolvedOutlineNode | null> => {
      const [rawPage, children] = await Promise.all([
        resolvePageFromDest(pdf, node?.dest),
        Array.isArray(node?.items) && node.items.length > 0
          ? resolveOutlineTree(pdf, node.items, totalPages)
          : Promise.resolve<ResolvedOutlineNode[]>([]),
      ]);

      const validPage =
        rawPage !== null && rawPage >= 1 && rawPage <= totalPages ? rawPage : null;
      const effectivePage =
        validPage ?? (children.length > 0 ? children[0].page : null);

      if (effectivePage === null) return null;

      // Guarantee monotonicity: no child can have a page earlier than its parent
      for (let i = 0; i < children.length; i += 1) {
        clampSubtreeMinPage(children[i], effectivePage);
      }

      return {
        title: cleanOutlineTitle(node?.title, effectivePage),
        page: effectivePage,
        originalIndex,
        children,
      };
    })
  );

  const validNodes = resolved.filter(
    (item): item is ResolvedOutlineNode => item !== null
  );

  validNodes.sort(
    (a, b) =>
      a.page - b.page || (a.originalIndex ?? 0) - (b.originalIndex ?? 0)
  );

  return validNodes;
}

// ============================================================================
// Step 3 — DFS Pre-Order Flattening, Filtering & Exact Same-Page Dedup
// ============================================================================

function flattenResolvedTree(
  nodes: ResolvedOutlineNode[],
  level: number,
  out: FlatOutlineEntry[]
): void {
  for (let i = 0; i < nodes.length; i += 1) {
    if (out.length >= MAX_CHAPTERS) return;
    const node = nodes[i];
    out.push({
      title: node.title,
      page: node.page,
      level,
    });
    if (Array.isArray(node.children) && node.children.length > 0) {
      flattenResolvedTree(node.children, level + 1, out);
    }
  }
}

// ============================================================================
// Step 4 — Heuristic Hierarchy Inference & Safe Clamping
// ============================================================================

const DOTTED_PREFIX_REGEX =
  /^\s*(?:(?:cap[íi]tulo|chapter|se[çc][ãa]o|section|parte|part|unidade|m[óo]dulo)\s+)?(\d{1,3}(?:\.\d{1,3})+)(?=\s|[.:\-–—)]|$)/i;

const SIMPLE_PREFIX_REGEX =
  /^\s*(\d{1,3})(?:\s*[.:\-–—)]\s+|\s+[A-ZÀ-Ú])/;

const MAIN_HEADING_REGEX =
  /^\s*(?:cap[íi]tulo|chapter|parte|part|unidade|m[óo]dulo|livro|book)\s+(?:\d+|[ivxlcdm]+|[a-z])\b/i;

const TOP_LEVEL_MATTER_REGEX =
  /^\s*(?:capa|folha de rosto|sum[áa]rio|contents|table of contents|[íi]ndice|pref[áa]cio|foreword|apresenta[çc][ãa]o|introdu[çc][ãa]o|pr[óo]logo|ep[íi]logo|conclus[ãa]o|refer[êe]ncias|bibliografia|ap[êe]ndice|anexo|gloss[áa]rio|agradecimentos|dedicat[óo]ria|sobre o autor|posf[áa]cio)\b/i;

export function extractNumericPrefix(title: string): string[] | null {
  const dotted = DOTTED_PREFIX_REGEX.exec(title);
  if (dotted?.[1]) {
    return dotted[1].split('.');
  }
  const simple = SIMPLE_PREFIX_REGEX.exec(title);
  if (simple?.[1]) {
    return [simple[1]];
  }
  return null;
}

function prefixStartsWith(child: string[], parent: string[]): boolean {
  if (child.length <= parent.length) return false;
  for (let i = 0; i < parent.length; i += 1) {
    if (child[i] !== parent[i]) return false;
  }
  return true;
}

export function normalizeHierarchyLevels(
  entries: FlatOutlineEntry[]
): FlatOutlineEntry[] {
  if (entries.length === 0) return [];

  const working = entries.map((e) => ({ ...e }));
  const allFlat = working.length > 1 && working.every((e) => e.level === 0);

  if (allFlat) {
    const prefixes = working.map((e) => extractNumericPrefix(e.title));
    const hasDottedSubchapters = prefixes.some((p) => p !== null && p.length >= 2);
    const hasExplicitMainHeadings = working.some((e) =>
      MAIN_HEADING_REGEX.test(e.title)
    );

    if (hasDottedSubchapters) {
      let seenMainChapter = false;
      for (let i = 0; i < working.length; i += 1) {
        const entry = working[i];
        const prefix = prefixes[i];
        if (prefix && prefix.length >= 2) {
          entry.level = Math.min(prefix.length - 1, MAX_HIERARCHY_LEVEL);
          seenMainChapter = true;
        } else if (
          MAIN_HEADING_REGEX.test(entry.title) ||
          TOP_LEVEL_MATTER_REGEX.test(entry.title) ||
          (prefix && prefix.length === 1)
        ) {
          entry.level = 0;
          seenMainChapter = true;
        } else if (seenMainChapter) {
          entry.level = 1;
        } else {
          entry.level = 0;
        }
      }
    } else if (hasExplicitMainHeadings) {
      let insideMainChapter = false;
      for (let i = 0; i < working.length; i += 1) {
        const entry = working[i];
        if (MAIN_HEADING_REGEX.test(entry.title)) {
          entry.level = 0;
          insideMainChapter = true;
        } else if (TOP_LEVEL_MATTER_REGEX.test(entry.title)) {
          entry.level = 0;
          insideMainChapter = false;
        } else if (insideMainChapter) {
          entry.level = 1;
        } else {
          entry.level = 0;
        }
      }
    }
  } else {
    // Scenario B: Outline already had nested levels; promote mis-leveled dotted children (e.g. 1.1 -> 1.1.1)
    for (let i = 1; i < working.length; i += 1) {
      const prev = working[i - 1];
      const curr = working[i];
      const prevPrefix = extractNumericPrefix(prev.title);
      const currPrefix = extractNumericPrefix(curr.title);
      if (
        prevPrefix &&
        currPrefix &&
        currPrefix.length > prevPrefix.length &&
        prefixStartsWith(currPrefix, prevPrefix) &&
        curr.level <= prev.level
      ) {
        curr.level = Math.min(prev.level + 1, MAX_HIERARCHY_LEVEL);
      }
    }
  }

  // Final Safety Normalization (minLevel shift + monotonic jump clamping)
  let minLevel = Infinity;
  for (let i = 0; i < working.length; i += 1) {
    if (working[i].level < minLevel) minLevel = working[i].level;
  }
  const shiftBase = Number.isFinite(minLevel) ? minLevel : 0;

  let prevLevel = 0;
  return working.map((entry, idx) => {
    const shifted = Math.max(0, entry.level - shiftBase);
    const clamped =
      idx === 0
        ? 0
        : Math.min(shifted, prevLevel + 1, MAX_HIERARCHY_LEVEL);
    prevLevel = clamped;
    return {
      title: entry.title,
      page: entry.page,
      level: clamped,
    };
  });
}

// ============================================================================
// Step 5 — Fallback 10-Page Blocks (PDF without Outline)
// ============================================================================

export function buildFallbackChapters(totalPages: number): ChapterBuildResult {
  const safeTotal = Math.max(0, Math.floor(totalPages));
  const chapters: Chapter[] = [];
  let idx = 0;

  for (let start = 1; start <= safeTotal; start += FALLBACK_BLOCK_SIZE) {
    const end = Math.min(start + FALLBACK_BLOCK_SIZE - 1, safeTotal);
    chapters.push({
      id: `bloco-${start}-${end}`,
      index: idx,
      title: `Páginas ${start}–${end}`,
      startPage: start,
      endPage: end,
      level: 0,
      hasChildren: false,
    });
    idx += 1;
  }

  return {
    chapters,
    signature: makeChaptersSignature(safeTotal, chapters),
    fallback: true,
  };
}

// ============================================================================
// Step 6 — Build Final Chapters (endPage, Stable DJB2 id, hasChildren, parentId)
// ============================================================================

export function buildChaptersFromFlatEntries(
  rawEntries: FlatOutlineEntry[],
  totalPages: number
): ChapterBuildResult {
  const safeTotal = Math.max(1, Math.floor(totalPages));

  // Filter valid page bounds, cap at MAX_CHAPTERS, deduplicate exact same-page titles
  const seenKeys = new Set<string>();
  const filtered: FlatOutlineEntry[] = [];

  for (let i = 0; i < rawEntries.length && filtered.length < MAX_CHAPTERS; i += 1) {
    const raw = rawEntries[i];
    const page = Math.floor(raw.page);
    if (!Number.isFinite(page) || page < 1 || page > safeTotal) continue;
    const title = cleanOutlineTitle(raw.title, page);
    const dedupKey = `${page}:${title.toLowerCase()}`;
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);
    filtered.push({
      title,
      page,
      level:
        typeof raw.level === 'number' && Number.isFinite(raw.level) && raw.level >= 0
          ? Math.floor(raw.level)
          : 0,
    });
  }

  const normalizedEntries = normalizeHierarchyLevels(filtered);

  if (normalizedEntries.length === 0) {
    return buildFallbackChapters(safeTotal);
  }

  const seenIds = new Set<string>();
  const parentStack: Array<{ level: number; id: string }> = [];
  const chapters: Chapter[] = [];

  for (let index = 0; index < normalizedEntries.length; index += 1) {
    const entry = normalizedEntries[index];

    // Hierarchical endPage: runs until first following candidate with level <= entry.level
    let endPage = safeTotal;
    for (let next = index + 1; next < normalizedEntries.length; next += 1) {
      const candidate = normalizedEntries[next];
      if (candidate.level <= entry.level) {
        endPage = candidate.page - 1;
        break;
      }
    }
    if (endPage < entry.page) {
      endPage = entry.page;
    }

    // Deterministic DJB2 id with collision suffix
    const baseId = `${entry.page}-${hashString(entry.title.toLowerCase())}`;
    const id = seenIds.has(baseId) ? `${baseId}-${index}` : baseId;
    seenIds.add(id);

    const nextEntry = normalizedEntries[index + 1];
    const hasChildren = Boolean(nextEntry && nextEntry.level > entry.level);

    while (
      parentStack.length > 0 &&
      parentStack[parentStack.length - 1].level >= entry.level
    ) {
      parentStack.pop();
    }
    const parentId =
      entry.level > 0 && parentStack.length > 0
        ? parentStack[parentStack.length - 1].id
        : undefined;
    parentStack.push({ level: entry.level, id });

    chapters.push({
      id,
      index,
      title: entry.title,
      startPage: entry.page,
      endPage,
      level: entry.level,
      ...(parentId ? { parentId } : {}),
      hasChildren,
    });
  }

  return {
    chapters,
    signature: makeChaptersSignature(safeTotal, chapters),
    fallback: false,
  };
}

export function buildChaptersFromResolvedTree(
  resolvedTree: ResolvedOutlineNode[],
  totalPages: number
): ChapterBuildResult {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  if (!Array.isArray(resolvedTree) || resolvedTree.length === 0) {
    return buildFallbackChapters(safeTotal);
  }

  const flat: FlatOutlineEntry[] = [];
  flattenResolvedTree(resolvedTree, 0, flat);
  return buildChaptersFromFlatEntries(flat, safeTotal);
}

/**
 * Full Steps 1–6 async pipeline over any PDF outline adapter (`getOutline`, `getDestination`, `getPageIndex`).
 */
export async function buildChapters(
  pdf: PdfOutlineDocumentAdapter,
  totalPages: number
): Promise<ChapterBuildResult> {
  const safeTotal = Math.max(1, Math.floor(totalPages));
  let rawOutline: RawOutlineNode[] | null = null;
  try {
    rawOutline = await pdf.getOutline();
  } catch {
    rawOutline = null;
  }

  if (!Array.isArray(rawOutline) || rawOutline.length === 0) {
    return buildFallbackChapters(safeTotal);
  }

  const unwrapped = unwrapSingleRootNodes(rawOutline);
  const resolvedTree = await resolveOutlineTree(pdf, unwrapped, safeTotal);
  return buildChaptersFromResolvedTree(resolvedTree, safeTotal);
}

// ============================================================================
// Step 7 — Active Chapter / Subchapter Lookup by Page
// ============================================================================

export function chapterForPage(
  chapters: Chapter[],
  page: number
): Chapter | undefined {
  if (!chapters || chapters.length === 0) return undefined;
  const matching = chapters
    .filter((chapter) => page >= chapter.startPage && page <= chapter.endPage)
    .sort((a, b) => (b.level ?? 0) - (a.level ?? 0) || b.startPage - a.startPage);

  if (matching.length > 0) return matching[0];

  const last = chapters[chapters.length - 1];
  if (last && page > last.endPage) return last;
  return chapters[0];
}

// ============================================================================
// WebView Parallel Outline Resolver & Clean PDF Page Text Extractor Scripts
// ============================================================================

/**
 * Inline JS injected into PdfCoverIndexer & PdfWebView so Steps 1–2 (`unwrapSingleRootNodes`
 * + parallel `Promise.all` `resolveOutlineTree`) execute inside the PDF.js WebView in one shot,
 * sending only compact `ResolvedOutlineNode[]` over `postMessage` (zero bridge round-trips,
 * handles 0-based numeric `ref` AND indirect PDF ref objects, up to 50,000 items).
 */
export function buildWebViewOutlineResolverScript(): string {
  return `
      function unwrapSingleRootNodes(nodes) {
        let current = Array.isArray(nodes) ? nodes : [];
        while (current.length === 1 && current[0] && Array.isArray(current[0].items) && current[0].items.length > 1) {
          current = current[0].items;
        }
        return current;
      }

      function cleanOutlineTitle(rawTitle, page) {
        let cleaned = String(rawTitle || '')
          .replace(/^(?:\\u00FE\\u00FF|\\u00FF\\u00FE|\\uFEFF|\\u00EF\\u00BB\\u00BF)+/g, '');
        try {
          cleaned = cleaned.replace(/\\p{Cc}+/gu, ' ');
        } catch (_) {
          cleaned = cleaned.replace(/[\\u0000-\\u001F\\u007F-\\u009F]+/g, ' ');
        }
        cleaned = cleaned
          .replace(/\\s+/g, ' ')
          .replace(/(?:\\s*[.·•…]{2,}\\s*\\d*\\s*|\\s+[.·•…]+\\s*)$/u, '')
          .trim()
          .slice(0, 140)
          .trim();
        return cleaned.length > 0 ? cleaned : ('Seção da página ' + page);
      }

      async function resolveOutlineDestPage(pdf, dest) {
        if (!dest) return null;
        try {
          const target = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
          if (!Array.isArray(target) || target.length === 0) return null;
          const ref = target[0];
          if (typeof ref === 'number' && Number.isFinite(ref)) {
            return Math.floor(ref) + 1;
          }
          if (ref && typeof ref === 'object') {
            const idx = await pdf.getPageIndex(ref);
            if (typeof idx === 'number' && Number.isFinite(idx)) {
              return Math.floor(idx) + 1;
            }
          }
        } catch (_) {}
        return null;
      }

      function clampSubtreeMinPage(node, minPage) {
        if (node.page < minPage) node.page = minPage;
        for (let i = 0; i < node.children.length; i++) {
          clampSubtreeMinPage(node.children[i], node.page);
        }
      }

      async function resolveOutlineTreeInWebView(pdf, rawNodes, totalPages, budgetRef) {
        if (!Array.isArray(rawNodes) || rawNodes.length === 0 || budgetRef.count >= ${MAX_CHAPTERS}) {
          return [];
        }
        const resolved = await Promise.all(
          rawNodes.map(async function(node, originalIndex) {
            if (budgetRef.count >= ${MAX_CHAPTERS}) return null;
            budgetRef.count += 1;
            const results = await Promise.all([
              resolveOutlineDestPage(pdf, node && node.dest),
              Array.isArray(node && node.items) && node.items.length > 0
                ? resolveOutlineTreeInWebView(pdf, node.items, totalPages, budgetRef)
                : Promise.resolve([]),
            ]);
            const rawPage = results[0];
            const children = results[1];
            const validPage =
              rawPage !== null && rawPage >= 1 && rawPage <= totalPages ? rawPage : null;
            const effectivePage =
              validPage !== null ? validPage : (children.length > 0 ? children[0].page : null);
            if (effectivePage === null) return null;

            for (let i = 0; i < children.length; i++) {
              clampSubtreeMinPage(children[i], effectivePage);
            }

            return {
              title: cleanOutlineTitle(node && node.title, effectivePage),
              page: effectivePage,
              originalIndex,
              children,
            };
          })
        );

        const validNodes = resolved.filter(Boolean);
        validNodes.sort(function(a, b) {
          return a.page - b.page || a.originalIndex - b.originalIndex;
        });
        return validNodes.map(function(n) {
          return { title: n.title, page: n.page, children: n.children };
        });
      }
  `;
}

/**
 * Inline JS helper for clean PDF page text extraction:
 * - Geometrically merges drop-caps / large initial letters (1-line raised initials up to
 *   5+ line wrapped drop caps, regardless of PDF item stream order) into the top adjacent
 *   wrapped line while cautiously preserving standalone 1-letter words ("A vida", "O segredo",
 *   "I have") and never merging Roman numerals / headings / digits.
 * - Respects `hasEOL`, preserves reading order, avoids spurious spaces between touching
 *   inline glyph runs, and de-hyphenates line-wrapped words.
 */
export function buildWebViewPageTextExtractorScript(): string {
  return `
      function shouldJoinDropCapWithoutSpace(capLetter, nextWord, extraLeadingSpace) {
        if (!capLetter || !nextWord) return false;
        if (/^['’\\-]/.test(nextWord)) return true;

        var upper = capLetter.toUpperCase();
        var isTitleCase = /^[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]/.test(nextWord);
        var isAllUpper = /^[A-ZÀ-ÖØ-Þ]{2,}$/.test(nextWord);
        var startsLower = /^[a-zà-öø-ÿ]/.test(nextWord);

        // Safety guard: drop-cap word continuations are lowercase ("ocê") or ALL-CAPS small-caps ("OCÊ"),
        // never Title Case ("Introdução", "Brasil").
        if (isTitleCase) return false;
        if (!startsLower && !isAllUpper) return false;

        var ONE_LETTER_WORDS = { A: 1, O: 1, E: 1, 'É': 1, 'À': 1, I: 1, Y: 1, U: 1, 'Ô': 1 };
        if (!ONE_LETTER_WORDS[upper]) {
          return true;
        }

        if (extraLeadingSpace) return false;

        var w = nextWord.toLowerCase();
        // Vowel-less consonant fragment ("s", "m", "n", "ll", "nd") -> always join ("Os", "Em", "In", "All")
        if (!/[aeiouáàâãéêíóôõúü]/i.test(w)) return true;

        // Universally impossible word-initial consonant clusters in PT/EN/ES/FR
        if (/^(?:ss|rr|mm|nn|tt|pp|cc|dd|ff|gg|bb|vv|zz|lh|nh|m[bpfv]|n[tdscçgkjfvmlrxzq]|l[tdgkmnpsvbcçfjrz]|r[tdgkmnpsvbcçfjzlq]|ct|pt|b[stbdjnv]|d[mnvjc]|x[tcpsfxmqlrv])/i.test(w)) {
          return true;
        }

        var FRAGMENTS_BY_LETTER = {
          A: /^(?:o|os|gora|ssim|inda|ntes|p[oó]s|l[eé]m|lgum|lguma|lguns|lgumas|penas|trav[eé]s|qui|li|tualmente|t[eé]|titude|ten[cç][aã]o|[cç][aã]o|[cç][oõ]es|prender|creditar|contece|conteceu|judar|migo|migos|mor|n[aá]lise|fter|bout|lways|lso|round|nother|ny|re|gain|gainst|lmost|lone|long|lready|mong|vec|lors|pr[eè]s|ussi|utre|utres|vant|voir)$/,
          O: /^(?:u|utro|utra|utros|utras|uvir|f|ne|nce|nly|ver|ur|urs|ther|thers|ften|ut|r|wn|pen|rder|rigem|portunidade)$/,
          E: /^(?:u|le|la|les|las|sse|ssa|sses|ssas|ste|sta|stes|stas|st[aá]|stava|stou|stamos|st[aã]o|ra|ram|xiste|xistem|xemplo|xperi[eê]ncia|studar|studo|conomia|nergia|duca[cç][aã]o|screver|scolha|speran[cç]a|very|veryone|verything|ven|ver|ach|arly|lse|nough|nter|ntre|lle|lles|t|st|n|l)$/,
          I: /^(?:t|ts|f|s|magine|magina[cç][aã]o|deia|deias|n[ií]cio|nstead|ndeed|nto|l|ls)$/,
          'É': /^(?:pico|pica|tica|tico|poca|pocas)$/,
          U: /^(?:m|ma|ns|mas|n|na|ne|nder|ntil|p|pon|s|se|sing|sually)$/,
          Y: /^(?:ou|our|ours|et|es|ears|ear|oung)$/,
        };
        var re = FRAGMENTS_BY_LETTER[upper];
        return Boolean(re && re.test(w));
      }

      function extractCleanTextFromContent(content) {
        if (!content || !Array.isArray(content.items)) return '';

        var rawItems = content.items;
        var parsed = [];
        var bodySizes = [];

        for (var i = 0; i < rawItems.length; i++) {
          var it = rawItems[i];
          if (!it || typeof it.str !== 'string') continue;
          var tr = Array.isArray(it.transform) && it.transform.length >= 6 ? it.transform : null;
          var a = tr ? Number(tr[0]) || 0 : 0;
          var b = tr ? Number(tr[1]) || 0 : 0;
          var c = tr ? Number(tr[2]) || 0 : 0;
          var d = tr ? Number(tr[3]) || 0 : 0;
          var x = tr ? Number(tr[4]) : null;
          var y = tr ? Number(tr[5]) : null;
          var scaleX = tr ? Math.hypot(a, b) : 0;
          var scaleY = tr ? Math.hypot(c, d) : 0;
          var fontSize = Math.max(scaleY, scaleX, typeof it.height === 'number' ? it.height : 0);
          var isRotated = tr ? (Math.abs(b) > Math.abs(a) * 0.35 && Math.abs(b) > 0.5) : false;
          var width = typeof it.width === 'number' && it.width > 0 ? it.width : (fontSize > 0 ? it.str.length * fontSize * 0.55 : 0);
          var trimmed = it.str.trim();

          var rec = {
            idx: parsed.length,
            str: it.str,
            trimmed: trimmed,
            hasEOL: Boolean(it.hasEOL),
            x: x,
            y: y,
            w: width,
            fontSize: fontSize,
            isRotated: isRotated,
            consumed: false,
            prependPrefix: '',
          };
          parsed.push(rec);

          if (!isRotated && fontSize >= 4 && trimmed.length >= 3 && /[A-Za-zÀ-ÿ]/.test(trimmed)) {
            bodySizes.push(fontSize);
          }
        }

        if (parsed.length === 0) return '';

        var bodySize = 0;
        if (bodySizes.length > 0) {
          bodySizes.sort(function(m, n) { return m - n; });
          bodySize = bodySizes[Math.floor(bodySizes.length * 0.5)];
        }

        // Geometric Drop-Cap Resolver (supports 1-line raised initials up to 5+ line wrapped drop caps)
        if (bodySize >= 4) {
          var dropCapRegex = /^([\"“«‘'¡¿(]?)([A-ZÀ-ÖØ-Þ])$/;
          var candidates = [];
          var candidateSet = {};

          for (var ci = 0; ci < parsed.length; ci++) {
            var p = parsed[ci];
            if (p.isRotated || p.x === null || p.y === null) continue;
            if (p.fontSize < bodySize * 1.38) continue;
            var dm = p.trimmed.match(dropCapRegex);
            if (!dm) continue;
            candidates.push({ rec: p, quotePrefix: dm[1] || '', letter: dm[2] });
            candidateSet[p.idx] = true;
          }

          if (candidates.length > 0) {
            // Identify visual line starts among non-candidate items while preserving PDF reading order
            var lineStarts = [];
            var prevLineY = null;
            var prevWasEOL = true;

            for (var li = 0; li < parsed.length; li++) {
              var item = parsed[li];
              if (candidateSet[item.idx]) continue;
              if (!item.trimmed) {
                if (item.hasEOL) prevWasEOL = true;
                continue;
              }
              var isNewLine =
                prevWasEOL ||
                prevLineY === null ||
                item.y === null ||
                Math.abs(item.y - prevLineY) > Math.max(4, bodySize * 0.45);

              if (isNewLine && item.x !== null && item.y !== null && !item.isRotated) {
                var leadingSpace = /^\\s+/.test(item.str);
                var prevItem = li > 0 ? parsed[li - 1] : null;
                if (
                  !leadingSpace &&
                  prevItem &&
                  !candidateSet[prevItem.idx] &&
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
                  leadingSpace: leadingSpace,
                  claimed: false,
                });
              }

              if (item.y !== null) prevLineY = item.y;
              prevWasEOL = item.hasEOL;
            }

            for (var k = 0; k < candidates.length; k++) {
              var cand = candidates[k];
              var cap = cand.rec;
              var capW = Math.max(cap.w, cap.fontSize * 0.45);
              var capRight = cap.x + capW;
              var capTop = cap.y + cap.fontSize * 0.90;
              var capBottom = cap.y - cap.fontSize * 0.25;

              var wrapped = [];
              for (var ls = 0; ls < lineStarts.length; ls++) {
                var line = lineStarts[ls];
                if (line.claimed) continue;
                if (line.fontSize > cap.fontSize * 0.78) continue;

                // Vertical overlap with the drop cap's height span (works for 1..6 lines!)
                var lineMidY = line.y + line.fontSize * 0.35;
                if (lineMidY < capBottom - bodySize * 0.45 || lineMidY > capTop + bodySize * 0.65) {
                  continue;
                }

                // Must sit strictly to the right of the drop cap's left edge and close horizontally
                if (line.x < cap.x + capW * 0.35) continue;
                var gap = line.x - capRight;
                if (gap < -bodySize * 0.65 || gap > bodySize * 2.6) continue;

                // Must begin with a letter or apostrophe/quote + letter (never a digit or bullet)
                if (!/^[A-Za-zÀ-ÖØ-öø-ÿ'’\\-]/.test(line.rec.trimmed)) continue;

                wrapped.push({ line: line, gap: gap });
              }

              if (wrapped.length === 0) continue;

              // Sort top-to-bottom (higher PDF Y = visually higher on the page)
              wrapped.sort(function(u, v) { return v.line.y - u.line.y; });
              var topEntry = wrapped[0];
              var topLine = topEntry.line;

              // Extract the leading word/fragment of the topmost adjacent line
              var wordMatch = topLine.rec.trimmed.match(/^(['’\\-]?[A-Za-zÀ-ÖØ-öø-ÿ]+)/);
              if (!wordMatch) continue;
              var firstWord = wordMatch[1];

              var isTitleCase = /^[A-ZÀ-ÖØ-Þ][a-zà-öø-ÿ]/.test(firstWord);
              var ONE_LETTER_WORDS = { A: 1, O: 1, E: 1, 'É': 1, 'À': 1, I: 1, Y: 1, U: 1, 'Ô': 1 };

              // Extra cautious checks for single-line raised initials vs multi-line drop caps
              if (wrapped.length === 1) {
                if (Math.abs(cap.y - topLine.y) > bodySize * 0.85) continue;
                if (topEntry.gap > bodySize * 1.45) continue;
                if (isTitleCase && !ONE_LETTER_WORDS[cand.letter.toUpperCase()]) continue;
              } else {
                // Multi-line drop cap (2..5+ lines): reject non-standalone letter next to Title Case heading
                if (isTitleCase && !ONE_LETTER_WORDS[cand.letter.toUpperCase()]) continue;
              }

              // Check if line 0 has noticeably extra space vs line 1 (e.g. standalone "A" + "vida")
              var extraLeadingSpace = topLine.leadingSpace;
              if (!extraLeadingSpace && wrapped.length >= 2) {
                if (topLine.x > wrapped[1].line.x + bodySize * 0.24) {
                  extraLeadingSpace = true;
                }
              }

              var joinNoSpace = shouldJoinDropCapWithoutSpace(
                cand.letter,
                firstWord,
                extraLeadingSpace
              );

              // Also check if a lone opening quote sat immediately to the left of the drop cap
              var extraQuote = '';
              if (!cand.quotePrefix && cap.idx > 0) {
                var maybeQuote = parsed[cap.idx - 1];
                if (
                  !maybeQuote.consumed &&
                  !candidateSet[maybeQuote.idx] &&
                  /^[\"“«‘'¡¿(]$/.test(maybeQuote.trimmed) &&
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

              var fullPrefix = extraQuote + cand.quotePrefix + cand.letter + (joinNoSpace ? '' : ' ');
              topLine.rec.prependPrefix = fullPrefix;
              topLine.rec.str = topLine.rec.str.replace(/^\\s+/, '');
              topLine.claimed = true;
              cap.consumed = true;
            }
          }
        }

        // Linearize items into clean text respecting reading order, line breaks, and tight kerning
        var lastY = null;
        var lastRight = null;
        var lastFontSize = bodySize || 12;
        var text = '';
        var yBreakThreshold = bodySize >= 4 ? Math.max(4, bodySize * 0.48) : 10;

        for (var j = 0; j < parsed.length; j++) {
          var cur = parsed[j];
          if (cur.consumed) continue;

          var piece = cur.prependPrefix ? (cur.prependPrefix + cur.str) : cur.str;
          var yVal = cur.y !== null ? Math.round(cur.y) : null;

          if (lastY !== null && yVal !== null && Math.abs(yVal - lastY) > yBreakThreshold && !text.endsWith('\\n')) {
            text += '\\n';
            lastRight = null;
          } else if (
            text.length > 0 &&
            !text.endsWith(' ') &&
            !text.endsWith('\\n') &&
            piece.length > 0 &&
            !piece.startsWith(' ')
          ) {
            var shouldInsertSpace = true;
            if (cur.x !== null && lastRight !== null && bodySize >= 4) {
              var xGap = cur.x - lastRight;
              var minSpaceGap = Math.max(0.8, Math.min(lastFontSize, cur.fontSize || lastFontSize) * 0.14);
              // Touching glyph runs on the same baseline (e.g. styled bold initial or kerning pair) -> no spurious space
              if (xGap >= -minSpaceGap * 2 && xGap < minSpaceGap) {
                shouldInsertSpace = false;
              }
            }
            if (shouldInsertSpace) {
              text += ' ';
            }
          }

          text += piece;
          if (cur.hasEOL) {
            text += '\\n';
            lastRight = null;
          } else if (cur.x !== null && cur.w > 0) {
            lastRight = cur.x + cur.w;
            if (cur.fontSize > 0) lastFontSize = cur.fontSize;
          } else {
            lastRight = null;
          }
          if (yVal !== null) lastY = yVal;
        }

        try {
          text = text.replace(/(\\p{L})-\\s*\\n\\s*(\\p{L})/gu, '$1$2');
        } catch (_) {
          text = text.replace(/([A-Za-zÀ-ÿ])-\\s*\\n\\s*([A-Za-zÀ-ÿ])/g, '$1$2');
        }
        return text.replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
      }
  `;
}


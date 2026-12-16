import type { Chapter } from './types';
import { chapterForPage } from './study-chapters';

export interface ChapterTreeIndex {
  /** Chapters normalized in deterministic document order */
  ordered: Chapter[];
  /** O(1) lookup by chapter ID */
  byId: Map<string, Chapter>;
  /** True nesting depth (0 = root chapter, 1..3 = nested subchapters) */
  depthById: Map<string, number>;
  /** Resolved parent chapter ID (null for root chapters) */
  parentIdById: Map<string, string | null>;
  /** Direct children count per node */
  directChildrenCountById: Map<string, number>;
  /** Total nested descendants count (children + grandchildren + ...) per node */
  descendantCountById: Map<string, number>;
  /** Ordered ancestor IDs from root down to immediate parent (excluding self) */
  ancestorIdsById: Map<string, string[]>;
  /** Position in `ordered` array per chapter ID */
  orderPosById: Map<string, number>;
  /** Whether the book has at least one nested subchapter (depth > 0) */
  hasHierarchy: boolean;
  /** Count of root-level chapters (depth === 0) */
  rootCount: number;
}

export interface VisibleChapterRow {
  chapter: Chapter;
  depth: number;
  hasChildren: boolean;
  directChildrenCount: number;
  descendantCount: number;
  isExpanded: boolean;
}

function normalizeSearchText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim();
}

/**
 * Builds an O(N) hierarchical index for any chapter list supporting nested subchapters,
 * preserving exact document order and reconstructing all ancestor chains (`ancestorIdsById`).
 */
export function buildChapterTreeIndex(chapters: Chapter[]): ChapterTreeIndex {
  const ordered = [...chapters].sort((a, b) => a.index - b.index);
  const byId = new Map<string, Chapter>();
  const depthById = new Map<string, number>();
  const parentIdById = new Map<string, string | null>();
  const directChildrenCountById = new Map<string, number>();
  const descendantCountById = new Map<string, number>();
  const ancestorIdsById = new Map<string, string[]>();
  const orderPosById = new Map<string, number>();

  for (let i = 0; i < ordered.length; i += 1) {
    const ch = ordered[i];
    byId.set(ch.id, ch);
    orderPosById.set(ch.id, i);
    directChildrenCountById.set(ch.id, 0);
    descendantCountById.set(ch.id, 0);
  }

  let hasHierarchy = false;
  let rootCount = 0;

  // Monotonic ancestor stack matching ChapterOutlineList's exact parentIds reconstruction
  const stack: Array<{ id: string; level: number }> = [];

  for (let i = 0; i < ordered.length; i += 1) {
    const ch = ordered[i];
    const rawLevel =
      typeof ch.level === 'number' && Number.isFinite(ch.level) && ch.level >= 0
        ? Math.floor(ch.level)
        : 0;

    let parentId: string | null = null;
    let depth = 0;

    if (ch.parentId && byId.has(ch.parentId) && ch.parentId !== ch.id) {
      parentId = ch.parentId;
      const parentDepth = depthById.get(parentId) ?? 0;
      depth = parentDepth + 1;
    } else if (rawLevel > 0) {
      while (stack.length > 0 && stack[stack.length - 1].level >= rawLevel) {
        stack.pop();
      }
      if (stack.length > 0) {
        parentId = stack[stack.length - 1].id;
        depth = (depthById.get(parentId) ?? 0) + 1;
      } else {
        parentId = null;
        depth = 0;
      }
    } else {
      stack.length = 0;
      parentId = null;
      depth = 0;
    }

    while (stack.length > 0 && stack[stack.length - 1].level >= rawLevel) {
      stack.pop();
    }
    stack.push({ id: ch.id, level: rawLevel });

    depthById.set(ch.id, depth);
    parentIdById.set(ch.id, parentId);

    if (depth > 0) {
      hasHierarchy = true;
    } else {
      rootCount += 1;
    }

    const ancestors: string[] = [];
    const seen = new Set<string>([ch.id]);
    let cursor = parentId;
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      ancestors.push(cursor);
      cursor = parentIdById.get(cursor) ?? null;
    }
    ancestors.reverse();
    ancestorIdsById.set(ch.id, ancestors);

    if (parentId) {
      directChildrenCountById.set(
        parentId,
        (directChildrenCountById.get(parentId) ?? 0) + 1
      );
      for (let a = 0; a < ancestors.length; a += 1) {
        const ancId = ancestors[a];
        descendantCountById.set(ancId, (descendantCountById.get(ancId) ?? 0) + 1);
      }
    }
  }

  return {
    ordered,
    byId,
    depthById,
    parentIdById,
    directChildrenCountById,
    descendantCountById,
    ancestorIdsById,
    orderPosById,
    hasHierarchy,
    rootCount,
  };
}

/**
 * Single O(N) linear projection of the hierarchical chapter tree into a flat array of
 * currently-visible rows for 60/120 FPS virtualized rendering in FlashList.
 *
 * - Without search query: visible iff `!ancestors.some((id) => collapsedIds.has(id))`.
 * - With search query (accent-insensitive title, page range, or exact page number):
 *   keeps every matching node AND all of its ancestors visible (ignoring `collapsedIds`).
 */
export function flattenVisibleChapters(
  index: ChapterTreeIndex,
  collapsedIds: ReadonlySet<string>,
  searchQuery = ''
): VisibleChapterRow[] {
  const {
    ordered,
    depthById,
    directChildrenCountById,
    descendantCountById,
    ancestorIdsById,
  } = index;

  const q = normalizeSearchText(searchQuery);

  if (q.length > 0) {
    const isPageNumberQuery = /^\d+$/.test(q);
    const pageNum = isPageNumberQuery ? parseInt(q, 10) : -1;
    const visibleIds = new Set<string>();

    for (let i = 0; i < ordered.length; i += 1) {
      const ch = ordered[i];
      const normTitle = normalizeSearchText(ch.title);
      const pageRangeDash = `${ch.startPage}-${ch.endPage}`;
      const pageRangeEn = `${ch.startPage}–${ch.endPage}`;

      const directMatch =
        normTitle.includes(q) ||
        pageRangeDash.includes(q) ||
        pageRangeEn.includes(q) ||
        (isPageNumberQuery && pageNum >= ch.startPage && pageNum <= ch.endPage);

      if (directMatch) {
        visibleIds.add(ch.id);
        const ancestors = ancestorIdsById.get(ch.id);
        if (ancestors) {
          for (let a = 0; a < ancestors.length; a += 1) {
            visibleIds.add(ancestors[a]);
          }
        }
      }
    }

    const filteredRows: VisibleChapterRow[] = [];
    for (let i = 0; i < ordered.length; i += 1) {
      const ch = ordered[i];
      if (!visibleIds.has(ch.id)) continue;
      const depth = depthById.get(ch.id) ?? 0;
      const directChildrenCount = directChildrenCountById.get(ch.id) ?? 0;
      const descendantCount = descendantCountById.get(ch.id) ?? 0;
      const hasChildren = Boolean(ch.hasChildren) || directChildrenCount > 0;
      filteredRows.push({
        chapter: ch,
        depth,
        hasChildren,
        directChildrenCount,
        descendantCount,
        isExpanded: true,
      });
    }
    return filteredRows;
  }

  const rows: VisibleChapterRow[] = [];
  let hiddenUntilDepth: number | null = null;

  for (let i = 0; i < ordered.length; i += 1) {
    const ch = ordered[i];
    const depth = depthById.get(ch.id) ?? 0;

    if (hiddenUntilDepth !== null) {
      if (depth > hiddenUntilDepth) {
        continue;
      }
      hiddenUntilDepth = null;
    }

    const directChildrenCount = directChildrenCountById.get(ch.id) ?? 0;
    const descendantCount = descendantCountById.get(ch.id) ?? 0;
    const hasChildren = Boolean(ch.hasChildren) || directChildrenCount > 0;
    const isExpanded = !hasChildren || !collapsedIds.has(ch.id);

    rows.push({
      chapter: ch,
      depth,
      hasChildren,
      directChildrenCount,
      descendantCount,
      isExpanded,
    });

    if (hasChildren && !isExpanded) {
      hiddenUntilDepth = depth;
    }
  }

  return rows;
}

/**
 * Computes smart initial collapsed IDs:
 * - Compact TOCs (<= 30 entries) start fully expanded for instant discovery.
 * - Large TOCs (> 30 entries) collapse parent nodes by default for snappy scanning,
 *   while keeping the ancestor path of `keepVisibleId` expanded so the active/selected
 *   chapter or subchapter is always visible immediately.
 */
export function getInitialCollapsedIds(
  index: ChapterTreeIndex,
  keepVisibleId?: string | null
): Set<string> {
  const collapsed = new Set<string>();
  if (!index.hasHierarchy || index.ordered.length <= 30) {
    return collapsed;
  }

  const keepExpanded = new Set<string>();
  if (keepVisibleId) {
    const ancestors = index.ancestorIdsById.get(keepVisibleId);
    if (ancestors) {
      for (let i = 0; i < ancestors.length; i += 1) {
        keepExpanded.add(ancestors[i]);
      }
    }
  }

  for (let i = 0; i < index.ordered.length; i += 1) {
    const ch = index.ordered[i];
    if (
      (Boolean(ch.hasChildren) || (index.directChildrenCountById.get(ch.id) ?? 0) > 0) &&
      !keepExpanded.has(ch.id)
    ) {
      collapsed.add(ch.id);
    }
  }

  return collapsed;
}

/**
 * Returns every collapsible parent chapter/subchapter ID in the book (for "Collapse all").
 */
export function getAllParentChapterIds(index: ChapterTreeIndex): Set<string> {
  const parents = new Set<string>();
  for (let i = 0; i < index.ordered.length; i += 1) {
    const ch = index.ordered[i];
    if (Boolean(ch.hasChildren) || (index.directChildrenCountById.get(ch.id) ?? 0) > 0) {
      parents.add(ch.id);
    }
  }
  return parents;
}

/**
 * Finds the exact structural end boundary for any chapter or nested subchapter.
 * The boundary is the FIRST subsequent node whose nesting depth is `<= targetDepth`
 * (next sibling or next uncle/ancestor) — NEVER one of the target's own nested children.
 */
export function findNextChapterBoundary(
  chapters: Chapter[],
  targetChapter: Chapter
): Chapter | null {
  if (!chapters.length) return null;
  const index = buildChapterTreeIndex(chapters);
  const pos = index.orderPosById.get(targetChapter.id);
  if (pos === undefined) return null;

  const targetDepth = index.depthById.get(targetChapter.id) ?? 0;
  for (let i = pos + 1; i < index.ordered.length; i += 1) {
    const candidate = index.ordered[i];
    const candidateDepth = index.depthById.get(candidate.id) ?? 0;
    if (candidateDepth <= targetDepth) {
      return candidate;
    }
  }
  return null;
}

/**
 * Step 7 wrapper: finds the deepest (most specific) chapter or subchapter covering `page`.
 */
export function findMostSpecificChapterForPage(
  chapters: Chapter[],
  page: number
): Chapter | undefined {
  return chapterForPage(chapters, page);
}

/**
 * Returns a concise parent breadcrumb string (e.g. "Capítulo 1 › 1.2 Conceitos")
 * for nested subchapters, or `null` for root-level chapters.
 */
export function getChapterBreadcrumb(
  index: ChapterTreeIndex,
  chapterId: string
): string | null {
  const ancestors = index.ancestorIdsById.get(chapterId);
  if (!ancestors || ancestors.length === 0) return null;
  const titles: string[] = [];
  for (let i = 0; i < ancestors.length; i += 1) {
    const anc = index.byId.get(ancestors[i]);
    if (anc?.title) titles.push(anc.title);
  }
  return titles.length > 0 ? titles.join(' › ') : null;
}


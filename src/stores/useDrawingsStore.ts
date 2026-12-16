import { create } from 'zustand';
import {
  DRAWING_WIDTH_VALUES,
  decimateNormalizedPoints,
  sanitizeDrawingStrokes,
} from '@/core/drawing-geometry';
import type {
  BookDrawingStroke,
  DrawingColor,
  DrawingTool,
  DrawingWidthPreset,
} from '@/types';

const MAX_BOOKS_IN_RAM = 3;
const MAX_UNDO_STEPS = 40;
const SAVE_DEBOUNCE_MS = 220;

interface PageHistoryEntry {
  undo: BookDrawingStroke[][];
  redo: BookDrawingStroke[][];
}

function pageHistoryKey(bookId: string, page: number, mode: 'pdf' | 'reflow'): string {
  return `${bookId}:${page}:${mode}`;
}

function genStrokeId(): string {
  return `stk_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

const pendingSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();

interface DrawingsState {
  /** LRU cache in RAM (up to 3 books) */
  strokesByBook: Record<string, BookDrawingStroke[]>;
  bookAccessOrder: string[];
  loadedBooks: Record<string, boolean>;
  historyByPage: Record<string, PageHistoryEntry>;

  drawMode: boolean;
  panMode: boolean;
  drawingsVisible: boolean;
  tool: DrawingTool;
  color: DrawingColor;
  widthPreset: DrawingWidthPreset;

  loadBookDrawings: (bookId: string) => Promise<void>;
  flushBookDrawings: (bookId: string) => Promise<void>;
  setDrawMode: (active: boolean) => void;
  setPanMode: (active: boolean) => void;
  togglePanMode: () => void;
  toggleDrawingsVisible: () => void;
  setTool: (tool: DrawingTool) => void;
  setColor: (color: DrawingColor) => void;
  setWidthPreset: (preset: DrawingWidthPreset) => void;

  addStroke: (payload: {
    bookId: string;
    page: number;
    sourceMode: 'pdf' | 'reflow';
    tool: 'pen' | 'marker';
    color: DrawingColor;
    width?: number;
    points: Array<[number, number]>;
  }) => BookDrawingStroke | null;
  eraseStrokes: (
    bookId: string,
    page: number,
    sourceMode: 'pdf' | 'reflow',
    strokeIds: string[],
  ) => void;
  clearPage: (bookId: string, page: number, sourceMode: 'pdf' | 'reflow') => void;
  undoPage: (bookId: string, page: number, sourceMode: 'pdf' | 'reflow') => void;
  redoPage: (bookId: string, page: number, sourceMode: 'pdf' | 'reflow') => void;
  canUndo: (bookId: string, page: number, sourceMode: 'pdf' | 'reflow') => boolean;
  canRedo: (bookId: string, page: number, sourceMode: 'pdf' | 'reflow') => boolean;
  removeBookDrawings: (bookId: string) => Promise<void>;
}

export const useDrawingsStore = create<DrawingsState>((set, get) => {
  const schedulePersist = (bookId: string) => {
    const existingTimer = pendingSaveTimers.get(bookId);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }
    const timer = setTimeout(() => {
      pendingSaveTimers.delete(bookId);
      const strokes = get().strokesByBook[bookId] ?? [];
      void window.electronAPI.drawingsWrite(bookId, strokes).catch((err) => {
        console.error('Erro ao salvar desenhos do livro:', err);
      });
    }, SAVE_DEBOUNCE_MS);
    pendingSaveTimers.set(bookId, timer);
  };

  const applyPageMutation = (
    bookId: string,
    page: number,
    sourceMode: 'pdf' | 'reflow',
    mutatePageStrokes: (currentPageStrokes: BookDrawingStroke[]) => BookDrawingStroke[] | null,
  ): boolean => {
    const state = get();
    const allBookStrokes = state.strokesByBook[bookId] ?? [];
    const currentPageStrokes: BookDrawingStroke[] = [];
    const otherStrokes: BookDrawingStroke[] = [];

    for (const s of allBookStrokes) {
      if (s.page === page && s.sourceMode === sourceMode) {
        currentPageStrokes.push(s);
      } else {
        otherStrokes.push(s);
      }
    }

    const nextPageStrokes = mutatePageStrokes(currentPageStrokes);
    if (nextPageStrokes === null) return false;

    const hKey = pageHistoryKey(bookId, page, sourceMode);
    const prevHist = state.historyByPage[hKey] ?? { undo: [], redo: [] };
    const nextUndo = [...prevHist.undo, currentPageStrokes].slice(-MAX_UNDO_STEPS);

    const nextAccessOrder = [...state.bookAccessOrder.filter((id) => id !== bookId), bookId];
    const nextStrokesByBook = {
      ...state.strokesByBook,
      [bookId]: [...otherStrokes, ...nextPageStrokes],
    };

    set({
      strokesByBook: nextStrokesByBook,
      bookAccessOrder: nextAccessOrder,
      historyByPage: {
        ...state.historyByPage,
        [hKey]: {
          undo: nextUndo,
          redo: [],
        },
      },
    });

    schedulePersist(bookId);
    return true;
  };

  return {
    strokesByBook: {},
    bookAccessOrder: [],
    loadedBooks: {},
    historyByPage: {},

    drawMode: false,
    panMode: false,
    drawingsVisible: true,
    tool: 'pen',
    color: 'ink',
    widthPreset: 'medium',

    loadBookDrawings: async (bookId: string) => {
      if (!bookId) return;
      if (get().loadedBooks[bookId]) {
        // Refresh LRU order
        set((state) => ({
          bookAccessOrder: [...state.bookAccessOrder.filter((id) => id !== bookId), bookId],
        }));
        return;
      }

      try {
        const raw = await window.electronAPI.drawingsRead(bookId);
        const sanitized = sanitizeDrawingStrokes(raw);
        set((state) => {
          const nextOrder = [...state.bookAccessOrder.filter((id) => id !== bookId), bookId];
          const nextMap = { ...state.strokesByBook, [bookId]: sanitized };
          const nextLoaded = { ...state.loadedBooks, [bookId]: true };

          // Enforce LRU cache cap of 3 books in RAM
          while (nextOrder.length > MAX_BOOKS_IN_RAM) {
            const evictId = nextOrder.shift();
            if (evictId && evictId !== bookId) {
              const pending = pendingSaveTimers.get(evictId);
              if (pending) {
                clearTimeout(pending);
                pendingSaveTimers.delete(evictId);
                void window.electronAPI
                  .drawingsWrite(evictId, nextMap[evictId] ?? [])
                  .catch(() => undefined);
              }
              delete nextMap[evictId];
              delete nextLoaded[evictId];
            }
          }

          return {
            strokesByBook: nextMap,
            bookAccessOrder: nextOrder,
            loadedBooks: nextLoaded,
          };
        });
      } catch (err) {
        console.error('Erro ao carregar desenhos do livro:', err);
        set((state) => ({
          strokesByBook: { ...state.strokesByBook, [bookId]: [] },
          loadedBooks: { ...state.loadedBooks, [bookId]: true },
        }));
      }
    },

    flushBookDrawings: async (bookId: string) => {
      const timer = pendingSaveTimers.get(bookId);
      if (timer) {
        clearTimeout(timer);
        pendingSaveTimers.delete(bookId);
        const strokes = get().strokesByBook[bookId] ?? [];
        await window.electronAPI.drawingsWrite(bookId, strokes).catch(() => undefined);
      }
    },

    setDrawMode: (drawMode) =>
      set((s) => ({
        drawMode,
        panMode: drawMode ? s.panMode : false,
      })),
    setPanMode: (panMode) => set({ panMode }),
    togglePanMode: () => set((s) => ({ panMode: !s.panMode })),
    toggleDrawingsVisible: () => set((s) => ({ drawingsVisible: !s.drawingsVisible })),
    setTool: (tool) => set({ tool, panMode: false }),
    setColor: (color) => set({ color }),
    setWidthPreset: (widthPreset) => set({ widthPreset }),

    addStroke: (payload) => {
      const decimated = decimateNormalizedPoints(payload.points);
      if (decimated.length === 0) return null;

      const width =
        payload.width ??
        DRAWING_WIDTH_VALUES[payload.tool][get().widthPreset] ??
        DRAWING_WIDTH_VALUES.pen.medium;

      const created: BookDrawingStroke = {
        id: genStrokeId(),
        bookId: payload.bookId,
        page: payload.page,
        sourceMode: payload.sourceMode,
        tool: payload.tool,
        color: payload.color,
        width,
        points: decimated,
        createdAt: new Date().toISOString(),
      };

      applyPageMutation(payload.bookId, payload.page, payload.sourceMode, (prev) => [
        ...prev,
        created,
      ]);

      return created;
    },

    eraseStrokes: (bookId, page, sourceMode, strokeIds) => {
      if (!strokeIds.length) return;
      const toRemove = new Set(strokeIds);
      applyPageMutation(bookId, page, sourceMode, (prev) => {
        const filtered = prev.filter((s) => !toRemove.has(s.id));
        return filtered.length === prev.length ? null : filtered;
      });
    },

    clearPage: (bookId, page, sourceMode) => {
      applyPageMutation(bookId, page, sourceMode, (prev) => (prev.length === 0 ? null : []));
    },

    undoPage: (bookId, page, sourceMode) => {
      const state = get();
      const hKey = pageHistoryKey(bookId, page, sourceMode);
      const hist = state.historyByPage[hKey];
      if (!hist || hist.undo.length === 0) return;

      const allBookStrokes = state.strokesByBook[bookId] ?? [];
      const currentPageStrokes = allBookStrokes.filter(
        (s) => s.page === page && s.sourceMode === sourceMode,
      );
      const otherStrokes = allBookStrokes.filter(
        (s) => !(s.page === page && s.sourceMode === sourceMode),
      );

      const previousSnapshot = hist.undo[hist.undo.length - 1]!;
      const nextUndo = hist.undo.slice(0, -1);
      const nextRedo = [...hist.redo, currentPageStrokes].slice(-MAX_UNDO_STEPS);

      set({
        strokesByBook: {
          ...state.strokesByBook,
          [bookId]: [...otherStrokes, ...previousSnapshot],
        },
        historyByPage: {
          ...state.historyByPage,
          [hKey]: {
            undo: nextUndo,
            redo: nextRedo,
          },
        },
      });

      schedulePersist(bookId);
    },

    redoPage: (bookId, page, sourceMode) => {
      const state = get();
      const hKey = pageHistoryKey(bookId, page, sourceMode);
      const hist = state.historyByPage[hKey];
      if (!hist || hist.redo.length === 0) return;

      const allBookStrokes = state.strokesByBook[bookId] ?? [];
      const currentPageStrokes = allBookStrokes.filter(
        (s) => s.page === page && s.sourceMode === sourceMode,
      );
      const otherStrokes = allBookStrokes.filter(
        (s) => !(s.page === page && s.sourceMode === sourceMode),
      );

      const nextSnapshot = hist.redo[hist.redo.length - 1]!;
      const nextRedo = hist.redo.slice(0, -1);
      const nextUndo = [...hist.undo, currentPageStrokes].slice(-MAX_UNDO_STEPS);

      set({
        strokesByBook: {
          ...state.strokesByBook,
          [bookId]: [...otherStrokes, ...nextSnapshot],
        },
        historyByPage: {
          ...state.historyByPage,
          [hKey]: {
            undo: nextUndo,
            redo: nextRedo,
          },
        },
      });

      schedulePersist(bookId);
    },

    canUndo: (bookId, page, sourceMode) => {
      const hist = get().historyByPage[pageHistoryKey(bookId, page, sourceMode)];
      return Boolean(hist && hist.undo.length > 0);
    },

    canRedo: (bookId, page, sourceMode) => {
      const hist = get().historyByPage[pageHistoryKey(bookId, page, sourceMode)];
      return Boolean(hist && hist.redo.length > 0);
    },

    removeBookDrawings: async (bookId: string) => {
      const pending = pendingSaveTimers.get(bookId);
      if (pending) {
        clearTimeout(pending);
        pendingSaveTimers.delete(bookId);
      }
      set((state) => {
        const nextMap = { ...state.strokesByBook };
        const nextLoaded = { ...state.loadedBooks };
        delete nextMap[bookId];
        delete nextLoaded[bookId];
        return {
          strokesByBook: nextMap,
          loadedBooks: nextLoaded,
          bookAccessOrder: state.bookAccessOrder.filter((id) => id !== bookId),
        };
      });
      await window.electronAPI.drawingsDelete(bookId).catch(() => undefined);
    },
  };
});

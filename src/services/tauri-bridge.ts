import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWebview } from '@tauri-apps/api/webview';

export interface AiModelOption {
  id: string;
  name: string;
  badge?: string;
}

export interface AiListModelsResult {
  ok: boolean;
  models: AiModelOption[];
  source: 'live' | 'curated';
  error?: string;
}

const api = {
  // Dialogs
  openFileDialog: (): Promise<string[]> => invoke('dialog_open_files'),
  openFolderDialog: (): Promise<string | null> => invoke('dialog_open_folder'),

  // Data persistence
  readData: (filename: string): Promise<unknown> => invoke('data_read', { filename }),
  writeData: (filename: string, data: unknown): Promise<boolean> =>
    invoke('data_write', { filename, data }),

  // File operations
  fileExists: (filePath: string): Promise<boolean> => invoke('file_exists', { filePath }),
  readPdf: async (filePath: string): Promise<ArrayBuffer> => {
    const buf = await invoke<ArrayBuffer>('file_read_pdf', { filePath });
    return buf instanceof ArrayBuffer ? buf : new Uint8Array(buf as ArrayLike<number>).buffer;
  },
  pdfGetFileInfo: (
    filePath: string,
  ): Promise<{ ok: boolean; fileSize: number; error?: string }> =>
    invoke('pdf_get_file_info', { filePath }),
  pdfReadRange: async (filePath: string, begin: number, end: number): Promise<Uint8Array> => {
    const buf = await invoke<ArrayBuffer>('pdf_read_range', { filePath, begin, end });
    return buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(buf as ArrayLike<number>);
  },
  pdfCloseFile: (filePath: string): Promise<boolean> => invoke('pdf_close_file', { filePath }),

  // Per-book drawings persistence
  drawingsRead: (bookId: string): Promise<unknown[]> => invoke('drawings_read', { bookId }),
  drawingsWrite: (bookId: string, strokes: unknown[]): Promise<boolean> =>
    invoke('drawings_write', { bookId, strokes }),
  drawingsDelete: (bookId: string): Promise<boolean> => invoke('drawings_delete', { bookId }),

  // Audiolivro Offline (Supertonic 3 Int8 em Rust)
  ttsGetStatus: (): Promise<{
    installed: boolean;
    downloading: boolean;
    modelId: string;
    modelDir: string;
    totalBytes: number;
    installedBytes: number;
    nativeAvailable: boolean;
    engineKind: 'supertonic-3' | 'web-speech-fallback';
    engineLoaded: boolean;
    sampleRate?: number;
    numSpeakers?: number;
    threads?: number;
    lastError?: string | null;
  }> => invoke('tts_get_status'),
  ttsDownload: (): Promise<{ ok: boolean; error?: string; cancelled?: boolean }> =>
    invoke('tts_download'),
  ttsCancelDownload: (): Promise<boolean> => invoke('tts_cancel_download'),
  ttsCancelUpTo: (generationId: number): Promise<boolean> =>
    invoke('tts_cancel_up_to', { generationId }),
  ttsWarmEngine: (): Promise<boolean> => invoke('tts_warm_engine'),
  ttsClearCache: (): Promise<boolean> => invoke('tts_clear_cache'),
  ttsEvictPageCache: (page: number): Promise<boolean> => invoke('tts_evict_page_cache', { page }),
  ttsDeleteModel: (): Promise<{ ok: boolean; error?: string }> => invoke('tts_delete_model'),
  ttsSynthesize: (payload: {
    text: string;
    sid: number;
    speed?: number;
    numSteps: number;
    silenceScale?: number;
    lang: string;
    generationId: number;
    cacheKey?: string;
    priority?: 'playback' | 'preload';
    dsp?: {
      leadPadMs?: number;
      trailPadMs?: number;
      gain?: number;
      warmth?: number;
    };
  }): Promise<{
    ok: boolean;
    cancelled?: boolean;
    cached?: boolean;
    audioUrl?: string;
    sampleRate?: number;
    durationSec?: number;
    elapsedMs?: number;
    engine?: 'supertonic-3' | 'web-speech-fallback';
    error?: string;
  }> => invoke('tts_synthesize', { payload }),
  onTtsDownloadProgress: (
    callback: (progress: {
      currentFile: string;
      fileIndex: number;
      totalFiles: number;
      downloadedBytes: number;
      totalBytes: number;
      percent: number;
      status: 'downloading' | 'completed' | 'cancelled' | 'error';
      error?: string;
    }) => void,
  ): (() => void) => {
    let active = true;
    let unlistenFn: (() => void) | null = null;
    void listen<{
      currentFile: string;
      fileIndex: number;
      totalFiles: number;
      downloadedBytes: number;
      totalBytes: number;
      percent: number;
      status: 'downloading' | 'completed' | 'cancelled' | 'error';
      error?: string;
    }>('tts:download-progress', (event) => {
      if (active) callback(event.payload);
    }).then((unlisten) => {
      if (!active) unlisten();
      else unlistenFn = unlisten;
    });
    return () => {
      active = false;
      unlistenFn?.();
    };
  },

  getPageCount: (filePath: string): Promise<number> => invoke('file_get_page_count', { filePath }),
  scanFolder: (folderPath: string): Promise<string[]> => invoke('file_scan_folder', { folderPath }),
  expandDroppedPaths: (paths: string[]): Promise<string[]> =>
    invoke('file_expand_dropped_paths', { paths }),
  getFileName: (filePath: string): Promise<string> => invoke('file_get_name', { filePath }),
  relocateFile: (): Promise<string | null> => invoke('file_relocate'),
  importCopy: (sourcePath: string): Promise<string> => invoke('file_import_copy', { sourcePath }),
  deleteManaged: (filePath: string): Promise<boolean> =>
    invoke('file_delete_managed', { filePath }),

  // Cover cache
  saveCover: (bookId: string, base64Data: string): Promise<string | null> =>
    invoke('cover_save', { bookId, base64Data }),
  getCover: (bookId: string): Promise<string | null> => invoke('cover_get', { bookId }),
  deleteCover: (bookId: string): Promise<boolean> => invoke('cover_delete', { bookId }),
  readCoverAsDataUrl: (bookId: string): Promise<string | null> =>
    invoke('cover_read_as_data_url', { bookId }),

  // Provedor de IA opcional (a chave fica protegida no backend Rust)
  aiSetKey: (key: string): Promise<boolean> => invoke('ai_set_key', { key }),
  aiHasKey: (): Promise<boolean> => invoke('ai_has_key'),
  aiClearKey: (): Promise<boolean> => invoke('ai_clear_key'),
  aiListModels: (payload: {
    provider: string;
    baseUrl: string;
    apiKey?: string;
  }): Promise<AiListModelsResult> => invoke('ai_list_models', { payload }),
  aiTest: (payload: {
    baseUrl: string;
    model: string;
    apiKey?: string;
  }): Promise<{ ok: boolean; error?: string }> => invoke('ai_test', { payload }),
  aiComplete: (payload: {
    baseUrl: string;
    model: string;
    messages: { role: string; content: string }[];
  }): Promise<{ ok: boolean; content?: string; error?: string }> =>
    invoke('ai_complete', { payload }),

  // App info
  getVersion: (): Promise<string> => invoke('app_get_version'),
  getDataPath: (): Promise<string> => invoke('app_get_data_path'),

  // Window controls
  toggleFullscreen: (): Promise<boolean> => invoke('window_toggle_fullscreen'),
  isFullscreen: (): Promise<boolean> => invoke('window_is_fullscreen'),

  // Shell
  openPath: (dirPath: string): Promise<void> => invoke('shell_open_path', { dirPath }),
  openExternal: (url: string): Promise<void> => invoke('shell_open_external', { url }),

  // Atalho de livro na Área de Trabalho e abertura direta pelo ID
  consumeLaunchBook: (): Promise<string | null> => invoke('app_consume_launch_book'),
  onOpenBookFromShortcut: (callback: (bookId: string) => void): (() => void) => {
    let active = true;
    let unlistenFn: (() => void) | null = null;
    void listen<string>('app:open-book', (event) => {
      if (active && typeof event.payload === 'string' && event.payload.trim()) {
        callback(event.payload.trim());
      }
    }).then((unlisten) => {
      if (!active) unlisten();
      else unlistenFn = unlisten;
    });
    return () => {
      active = false;
      unlistenFn?.();
    };
  },
  createDesktopShortcut: (payload: {
    bookId: string;
    title: string;
    iconDataUrl?: string | null;
  }): Promise<{ ok: boolean; shortcutPath?: string; error?: string }> =>
    invoke('shortcut_create_desktop', { payload }),

  // Native Tauri v2 drag-and-drop file paths listener
  onFileDrop: (handlers: {
    onEnter?: (paths: string[]) => void;
    onLeave?: () => void;
    onDrop?: (paths: string[]) => void;
  }): (() => void) => {
    let active = true;
    let unlistenFn: (() => void) | null = null;
    try {
      void getCurrentWebview()
        .onDragDropEvent((event) => {
          if (!active) return;
          const payload = event.payload;
          if (payload.type === 'enter') {
            handlers.onEnter?.(payload.paths ?? []);
          } else if (payload.type === 'leave') {
            handlers.onLeave?.();
          } else if (payload.type === 'drop') {
            handlers.onDrop?.(payload.paths ?? []);
          }
        })
        .then((unlisten) => {
          if (!active) unlisten();
          else unlistenFn = unlisten;
        })
        .catch(() => undefined);
    } catch {
      // ignore outside Tauri webview
    }
    return () => {
      active = false;
      unlistenFn?.();
    };
  },
};

if (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) {
  window.electronAPI = api;
}

export type BoodfyBridgeAPI = typeof api;

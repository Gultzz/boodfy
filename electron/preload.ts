import { contextBridge, ipcRenderer } from 'electron';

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
  openFileDialog: (): Promise<string[]> => ipcRenderer.invoke('dialog:openFiles'),
  openFolderDialog: (): Promise<string | null> => ipcRenderer.invoke('dialog:openFolder'),

  // Data persistence
  readData: (filename: string): Promise<unknown> => ipcRenderer.invoke('data:read', filename),
  writeData: (filename: string, data: unknown): Promise<boolean> =>
    ipcRenderer.invoke('data:write', filename, data),

  // File operations
  fileExists: (filePath: string): Promise<boolean> => ipcRenderer.invoke('file:exists', filePath),
  readPdf: (filePath: string): Promise<ArrayBuffer> => ipcRenderer.invoke('file:readPdf', filePath),
  pdfGetFileInfo: (
    filePath: string,
  ): Promise<{ ok: boolean; fileSize: number; error?: string }> =>
    ipcRenderer.invoke('pdf:getFileInfo', filePath),
  pdfReadRange: (filePath: string, begin: number, end: number): Promise<Uint8Array> =>
    ipcRenderer.invoke('pdf:readRange', filePath, begin, end),
  pdfCloseFile: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke('pdf:closeFile', filePath),
  drawingsRead: (bookId: string): Promise<unknown[]> =>
    ipcRenderer.invoke('drawings:read', bookId),
  drawingsWrite: (bookId: string, strokes: unknown[]): Promise<boolean> =>
    ipcRenderer.invoke('drawings:write', bookId, strokes),
  drawingsDelete: (bookId: string): Promise<boolean> =>
    ipcRenderer.invoke('drawings:delete', bookId),
  // Audiolivro Offline (Sherpa-ONNX + Supertonic 3 Int8 nativo em C++ / N-API)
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
  }> => ipcRenderer.invoke('tts:getStatus'),
  ttsDownload: (): Promise<{ ok: boolean; error?: string; cancelled?: boolean }> =>
    ipcRenderer.invoke('tts:download'),
  ttsCancelDownload: (): Promise<boolean> => ipcRenderer.invoke('tts:cancelDownload'),
  ttsCancelUpTo: (generationId: number): Promise<boolean> =>
    ipcRenderer.invoke('tts:cancelUpTo', generationId),
  ttsWarmEngine: (): Promise<boolean> => ipcRenderer.invoke('tts:warmEngine'),
  ttsClearCache: (): Promise<boolean> => ipcRenderer.invoke('tts:clearCache'),
  ttsEvictPageCache: (page: number): Promise<boolean> =>
    ipcRenderer.invoke('tts:evictPageCache', page),
  ttsDeleteModel: (): Promise<{ ok: boolean; error?: string }> =>
    ipcRenderer.invoke('tts:deleteModel'),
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
  }> => ipcRenderer.invoke('tts:synthesize', payload),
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
    const listener = (
      _event: Electron.IpcRendererEvent,
      payload: {
        currentFile: string;
        fileIndex: number;
        totalFiles: number;
        downloadedBytes: number;
        totalBytes: number;
        percent: number;
        status: 'downloading' | 'completed' | 'cancelled' | 'error';
        error?: string;
      },
    ) => {
      callback(payload);
    };
    ipcRenderer.on('tts:download-progress', listener);
    return () => {
      ipcRenderer.removeListener('tts:download-progress', listener);
    };
  },
  getPageCount: (filePath: string): Promise<number> =>
    ipcRenderer.invoke('file:getPageCount', filePath),
  scanFolder: (folderPath: string): Promise<string[]> =>
    ipcRenderer.invoke('file:scanFolder', folderPath),
  getFileName: (filePath: string): Promise<string> =>
    ipcRenderer.invoke('file:getFileName', filePath),
  relocateFile: (): Promise<string | null> => ipcRenderer.invoke('file:relocate'),
  importCopy: (sourcePath: string): Promise<string> =>
    ipcRenderer.invoke('file:importCopy', sourcePath),
  deleteManaged: (filePath: string): Promise<boolean> =>
    ipcRenderer.invoke('file:deleteManaged', filePath),

  // Cover cache
  saveCover: (bookId: string, base64Data: string): Promise<string | null> =>
    ipcRenderer.invoke('cover:save', bookId, base64Data),
  getCover: (bookId: string): Promise<string | null> =>
    ipcRenderer.invoke('cover:get', bookId),
  deleteCover: (bookId: string): Promise<boolean> =>
    ipcRenderer.invoke('cover:delete', bookId),
  readCoverAsDataUrl: (bookId: string): Promise<string | null> =>
    ipcRenderer.invoke('cover:readAsDataUrl', bookId),

  // Provedor de IA opcional (a chave fica no processo principal)
  aiSetKey: (key: string): Promise<boolean> => ipcRenderer.invoke('ai:setKey', key),
  aiHasKey: (): Promise<boolean> => ipcRenderer.invoke('ai:hasKey'),
  aiClearKey: (): Promise<boolean> => ipcRenderer.invoke('ai:clearKey'),
  aiListModels: (payload: {
    provider: string;
    baseUrl: string;
    apiKey?: string;
  }): Promise<AiListModelsResult> => ipcRenderer.invoke('ai:listModels', payload),
  aiTest: (payload: {
    baseUrl: string;
    model: string;
    apiKey?: string;
  }): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('ai:test', payload),
  aiComplete: (payload: {
    baseUrl: string;
    model: string;
    messages: { role: string; content: string }[];
  }): Promise<{ ok: boolean; content?: string; error?: string }> =>
    ipcRenderer.invoke('ai:complete', payload),

  // App info
  getVersion: (): Promise<string> => ipcRenderer.invoke('app:getVersion'),
  getDataPath: (): Promise<string> => ipcRenderer.invoke('app:getDataPath'),

  // Window controls
  toggleFullscreen: (): Promise<boolean> => ipcRenderer.invoke('window:toggleFullscreen'),
  isFullscreen: (): Promise<boolean> => ipcRenderer.invoke('window:isFullscreen'),

  // Shell
  openPath: (dirPath: string): Promise<void> => ipcRenderer.invoke('shell:openPath', dirPath),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),

  // Atalho de livro na Área de Trabalho e abertura direta pelo ID
  consumeLaunchBook: (): Promise<string | null> => ipcRenderer.invoke('app:consumeLaunchBook'),
  onOpenBookFromShortcut: (callback: (bookId: string) => void): (() => void) => {
    const listener = (_event: Electron.IpcRendererEvent, bookId: unknown) => {
      if (typeof bookId === 'string' && bookId.trim()) {
        callback(bookId.trim());
      }
    };
    ipcRenderer.on('app:open-book', listener);
    return () => {
      ipcRenderer.removeListener('app:open-book', listener);
    };
  },
  createDesktopShortcut: (payload: {
    bookId: string;
    title: string;
    iconDataUrl?: string | null;
  }): Promise<{ ok: boolean; shortcutPath?: string; error?: string }> =>
    ipcRenderer.invoke('shortcut:createDesktop', payload),
};

contextBridge.exposeInMainWorld('electronAPI', api);

export type ElectronAPI = typeof api;

import * as pdfjs from 'pdfjs-dist';
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist';
import {
  buildPageWordGeometry,
  type PageWordGeometry,
  type PdfRawTextItem,
  type PdfRawTextStyle,
  type PdfTextMeasurer,
} from '@/core/pdf-highlight-geometry';

/** Tamanho do bloco de streaming sob demanda: 256 KB */
export const PDF_RANGE_CHUNK_SIZE = 262_144;

export interface PdfStreamStats {
  fileSize: number;
  totalBytesStreamed: number;
  currentRangeLoaded: number;
  currentRangeTotal: number;
  percent: number; // 10..95 determinístico no carregamento inicial
}

export interface PdfMemoryProfile {
  tier: 'normal' | 'heavy' | 'ultra';
  maxCache: number;
  maxDpr: number;
  maxCanvasPixels: number;
  allowPrefetch: boolean;
}

export interface CachedPageRender {
  key: string;
  pageNumber: number;
  canvas: HTMLCanvasElement;
  widthCss: number;
  heightCss: number;
  renderScale: number;
}

export interface StreamingPdfHandle {
  pdf: PDFDocumentProxy;
  fileSize: number;
  profile: PdfMemoryProfile;
  destroy: () => Promise<void>;
}

/**
 * Perfil adaptativo de memória e canvas para abrir PDFs de 5 MB a 500 MB+
 * sem OOM e com despejo explícito de memória GPU/bitmap.
 */
export function getPdfMemoryProfile(fileSizeBytes: number, ultraSafe = false): PdfMemoryProfile {
  const mb = fileSizeBytes / (1024 * 1024);
  if (ultraSafe || mb > 60) {
    return {
      tier: 'ultra',
      maxCache: 1,
      maxDpr: 1.5,
      maxCanvasPixels: 2_400_000,
      allowPrefetch: false,
    };
  }
  if (mb > 15) {
    return {
      tier: 'heavy',
      maxCache: 3,
      maxDpr: 1.75,
      maxCanvasPixels: 3_200_000,
      allowPrefetch: true,
    };
  }
  return {
    tier: 'normal',
    maxCache: 5,
    maxDpr: 2.0,
    maxCanvasPixels: 4_200_000,
    allowPrefetch: true,
  };
}

/**
 * PDFDataRangeTransport ligado diretamente ao Electron Main Process via `pdf:readRange`,
 * transferindo blocos de 256 KB em `Uint8Array` via structured clone (zero overhead base64).
 */
class ElectronPdfRangeTransport extends pdfjs.PDFDataRangeTransport {
  private readonly filePath: string;
  private readonly fileSize: number;
  private readonly onProgress?: (stats: PdfStreamStats) => void;
  private totalBytesStreamed = 0;
  private aborted = false;

  constructor(
    length: number,
    filePath: string,
    onProgress?: (stats: PdfStreamStats) => void,
  ) {
    super(length, null);
    this.filePath = filePath;
    this.fileSize = Math.max(1, length);
    this.onProgress = onProgress;
  }

  override requestDataRange(begin: number, end: number): void {
    if (this.aborted) return;
    const requestedLen = Math.max(0, end - begin);

    window.electronAPI
      .pdfReadRange(this.filePath, begin, end)
      .then((chunk) => {
        if (this.aborted) return;
        const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
        this.totalBytesStreamed += bytes.byteLength;
        const ratio = Math.min(1, this.totalBytesStreamed / Math.min(this.fileSize, 1_572_864));
        const percent = Math.min(95, Math.max(10, Math.round(10 + ratio * 85)));

        this.onProgress?.({
          fileSize: this.fileSize,
          totalBytesStreamed: this.totalBytesStreamed,
          currentRangeLoaded: bytes.byteLength,
          currentRangeTotal: requestedLen,
          percent,
        });

        this.onDataRange(begin, bytes);
      })
      .catch((err) => {
        console.error('Erro ao ler faixa do PDF via IPC:', err);
        if (!this.aborted) {
          this.onDataRange(begin, new Uint8Array(0));
        }
      });
  }

  override abort(): void {
    this.aborted = true;
    super.abort();
    void window.electronAPI.pdfCloseFile(this.filePath).catch(() => undefined);
  }
}

/**
 * Abre um PDF em modo streaming sob demanda (256 KB por bloco) com inspeção O(1) do tamanho.
 */
export async function openStreamingPdf(
  filePath: string,
  onProgress?: (stats: PdfStreamStats) => void,
): Promise<StreamingPdfHandle> {
  const info = await window.electronAPI.pdfGetFileInfo(filePath);
  if (!info.ok || info.fileSize <= 0) {
    throw new Error(info.error || 'Arquivo não encontrado. O PDF pode ter sido movido ou removido.');
  }

  const fileSize = info.fileSize;
  const profile = getPdfMemoryProfile(fileSize);

  onProgress?.({
    fileSize,
    totalBytesStreamed: 0,
    currentRangeLoaded: 0,
    currentRangeTotal: Math.min(fileSize, PDF_RANGE_CHUNK_SIZE),
    percent: 10,
  });

  const transport = new ElectronPdfRangeTransport(fileSize, filePath, onProgress);

  const loadingTask = pdfjs.getDocument({
    range: transport,
    rangeChunkSize: PDF_RANGE_CHUNK_SIZE,
    length: fileSize,
    disableAutoFetch: fileSize > 15 * 1024 * 1024,
    disableStream: false,
    isEvalSupported: false,
  });

  const pdf = await loadingTask.promise;

  onProgress?.({
    fileSize,
    totalBytesStreamed: fileSize,
    currentRangeLoaded: fileSize,
    currentRangeTotal: fileSize,
    percent: 100,
  });

  return {
    pdf,
    fileSize,
    profile,
    destroy: async () => {
      try {
        await loadingTask.destroy();
      } catch {
        try {
          await pdf.destroy();
        } catch {
          // ignore
        }
      }
      await window.electronAPI.pdfCloseFile(filePath).catch(() => undefined);
    },
  };
}

/**
 * Cache LRU de canvas offscreen com limite estrito de pixels RGBA e liberação
 * explícita de bitmap/GPU (`canvas.width = 0; canvas.height = 0; page.cleanup()`).
 */
export class PdfCanvasCache {
  private readonly entries = new Map<string, CachedPageRender>();
  private readonly inflight = new Map<string, Promise<CachedPageRender>>();
  private profile: PdfMemoryProfile;

  constructor(profile: PdfMemoryProfile) {
    this.profile = profile;
  }

  updateProfile(profile: PdfMemoryProfile): void {
    this.profile = profile;
    this.evictExcess();
  }

  makeKey(pageNumber: number, widthCss: number, heightCss: number): string {
    return `${pageNumber}@${Math.round(widthCss)}x${Math.round(heightCss)}`;
  }

  get(pageNumber: number, widthCss: number, heightCss: number): CachedPageRender | null {
    const key = this.makeKey(pageNumber, widthCss, heightCss);
    const existing = this.entries.get(key);
    if (!existing) return null;
    // Refresh LRU position
    this.entries.delete(key);
    this.entries.set(key, existing);
    return existing;
  }

  /** Retorna qualquer versão em cache dessa página (útil para exibição imediata durante resize/zoom) */
  getAnyForPage(pageNumber: number): CachedPageRender | null {
    for (const entry of this.entries.values()) {
      if (entry.pageNumber === pageNumber) {
        return entry;
      }
    }
    return null;
  }

  async renderPage(
    pdf: PDFDocumentProxy,
    pageNumber: number,
    targetWidthCss: number,
    targetHeightCss: number,
  ): Promise<CachedPageRender> {
    const safeW = Math.max(60, Math.round(targetWidthCss));
    const safeH = Math.max(80, Math.round(targetHeightCss));
    const key = this.makeKey(pageNumber, safeW, safeH);

    const cached = this.get(pageNumber, safeW, safeH);
    if (cached) return cached;

    const pending = this.inflight.get(key);
    if (pending) return pending;

    const promise = this.renderPageUncached(pdf, pageNumber, safeW, safeH, key).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, promise);
    return promise;
  }

  private async renderPageUncached(
    pdf: PDFDocumentProxy,
    pageNumber: number,
    targetWidthCss: number,
    targetHeightCss: number,
    key: string,
  ): Promise<CachedPageRender> {
    const page: PDFPageProxy = await pdf.getPage(pageNumber);
    const baseVp = page.getViewport({ scale: 1 });
    const cssScale = Math.min(targetWidthCss / baseVp.width, targetHeightCss / baseVp.height);
    const widthCss = Math.max(1, Math.round(baseVp.width * cssScale));
    const heightCss = Math.max(1, Math.round(baseVp.height * cssScale));

    const dpr = Math.min(window.devicePixelRatio || 1, this.profile.maxDpr);
    let renderScale = cssScale * dpr;

    // Cap estrito de pixels RGBA para evitar OOM em scans/pôsteres gigantes
    const estPixels = baseVp.width * renderScale * (baseVp.height * renderScale);
    if (estPixels > this.profile.maxCanvasPixels && estPixels > 0) {
      renderScale *= Math.sqrt(this.profile.maxCanvasPixels / estPixels);
    }

    const renderVp = page.getViewport({ scale: renderScale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(renderVp.width));
    canvas.height = Math.max(1, Math.floor(renderVp.height));

    const ctx = canvas.getContext('2d', { alpha: false });
    if (ctx) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      const task = page.render({
        canvasContext: ctx,
        viewport: renderVp,
        background: '#ffffff',
      });
      await task.promise;
    }

    try {
      page.cleanup();
    } catch {
      // ignore
    }

    const entry: CachedPageRender = {
      key,
      pageNumber,
      canvas,
      widthCss,
      heightCss,
      renderScale,
    };

    this.entries.set(key, entry);
    this.evictExcess();
    return entry;
  }

  private evictExcess(): void {
    while (this.entries.size > this.profile.maxCache) {
      const oldestKey = this.entries.keys().next().value;
      if (!oldestKey) break;
      const entry = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (entry) {
        entry.canvas.width = 0;
        entry.canvas.height = 0;
      }
    }
  }

  clear(): void {
    for (const entry of this.entries.values()) {
      entry.canvas.width = 0;
      entry.canvas.height = 0;
    }
    this.entries.clear();
    this.inflight.clear();
  }
}

/* -------------------------------------------------------------------------- */
/* Cache de Geometria de Palavras por Página (Word-Snapped Highlights 120 FPS) */
/* -------------------------------------------------------------------------- */

const wordGeometryCache = new WeakMap<PDFDocumentProxy, Map<number, PageWordGeometry>>();
let sharedMeasureCanvas: HTMLCanvasElement | null = null;
let sharedMeasureCtx: CanvasRenderingContext2D | null = null;

function getCanvasTextMeasurer(): PdfTextMeasurer | null {
  if (typeof document === 'undefined') return null;
  if (!sharedMeasureCanvas) {
    sharedMeasureCanvas = document.createElement('canvas');
    sharedMeasureCtx = sharedMeasureCanvas.getContext('2d');
  }
  const ctx = sharedMeasureCtx;
  if (!ctx) return null;
  return {
    measure(text: string, fontSizePx: number, fontFamily: string): number {
      ctx.font = `${fontSizePx}px ${fontFamily}`;
      return ctx.measureText(text).width || 0;
    },
  };
}

export async function getPageWordGeometry(
  pdf: PDFDocumentProxy,
  pageNumber: number,
): Promise<PageWordGeometry> {
  let docMap = wordGeometryCache.get(pdf);
  if (!docMap) {
    docMap = new Map<number, PageWordGeometry>();
    wordGeometryCache.set(pdf, docMap);
  }
  const existing = docMap.get(pageNumber);
  if (existing) return existing;

  const page = await pdf.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const geometry = buildPageWordGeometry(
    content.items as PdfRawTextItem[],
    content.styles as Record<string, PdfRawTextStyle> | undefined,
    {
      width: viewport.width,
      height: viewport.height,
      transform: viewport.transform,
    },
    getCanvasTextMeasurer(),
  );

  docMap.set(pageNumber, geometry);
  return geometry;
}

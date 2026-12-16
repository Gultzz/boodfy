import { app, ipcMain } from 'electron';
import fs from 'fs';
import path from 'path';

interface CachedHandle {
  handle: fs.promises.FileHandle;
  fileSize: number;
  lastUsed: number;
}

const MAX_OPEN_HANDLES = 4;
const openHandles = new Map<string, CachedHandle>();

function sanitizeBookId(bookId: string): string {
  const cleaned = bookId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120);
  if (!cleaned) {
    throw new Error('Identificador de livro inválido');
  }
  return cleaned;
}

function getDrawingsDir(): string {
  const dir = path.join(app.getPath('userData'), 'drawings');
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  return dir;
}

function getDrawingFilePath(bookId: string): string {
  return path.join(getDrawingsDir(), `${sanitizeBookId(bookId)}.json`);
}

async function getOrOpenPdfHandle(filePath: string): Promise<CachedHandle> {
  const resolved = path.resolve(filePath);
  const existing = openHandles.get(resolved);
  if (existing) {
    existing.lastUsed = Date.now();
    // Refresh LRU order
    openHandles.delete(resolved);
    openHandles.set(resolved, existing);
    return existing;
  }

  // Evict least-recently-used handle if pool is full
  if (openHandles.size >= MAX_OPEN_HANDLES) {
    const oldestKey = openHandles.keys().next().value;
    if (oldestKey) {
      const oldest = openHandles.get(oldestKey);
      openHandles.delete(oldestKey);
      if (oldest) {
        await oldest.handle.close().catch(() => undefined);
      }
    }
  }

  const stat = await fs.promises.stat(resolved);
  const handle = await fs.promises.open(resolved, 'r');
  const entry: CachedHandle = {
    handle,
    fileSize: stat.size,
    lastUsed: Date.now(),
  };
  openHandles.set(resolved, entry);
  return entry;
}

export async function closePdfHandle(filePath: string): Promise<void> {
  const resolved = path.resolve(filePath);
  const existing = openHandles.get(resolved);
  if (!existing) return;
  openHandles.delete(resolved);
  await existing.handle.close().catch(() => undefined);
}

export async function closeAllPdfHandles(): Promise<void> {
  const entries = Array.from(openHandles.values());
  openHandles.clear();
  await Promise.all(entries.map((entry) => entry.handle.close().catch(() => undefined)));
}

export function registerPdfStreamAndDrawingIpc(): void {
  // O(1) PDF file inspection (size in bytes before opening stream)
  ipcMain.handle('pdf:getFileInfo', async (_event, filePath: unknown) => {
    try {
      if (typeof filePath !== 'string' || !filePath.toLowerCase().endsWith('.pdf')) {
        return { ok: false, fileSize: 0, error: 'Caminho de PDF inválido.' };
      }
      const stat = await fs.promises.stat(filePath);
      return { ok: true, fileSize: stat.size };
    } catch (err) {
      return {
        ok: false,
        fileSize: 0,
        error: err instanceof Error ? err.message : 'Arquivo não encontrado.',
      };
    }
  });

  // Positional 256 KB range read via FileHandle -> Uint8Array directly over structured clone
  ipcMain.handle(
    'pdf:readRange',
    async (_event, filePath: unknown, begin: unknown, end: unknown) => {
      if (typeof filePath !== 'string' || !filePath.toLowerCase().endsWith('.pdf')) {
        throw new Error('Caminho de PDF inválido');
      }
      const start = Math.max(0, Math.floor(Number(begin) || 0));
      const requestedEnd = Math.max(start, Math.floor(Number(end) || start));

      const entry = await getOrOpenPdfHandle(filePath);
      const clampedStart = Math.min(start, entry.fileSize);
      const clampedEnd = Math.min(requestedEnd, entry.fileSize);
      const length = Math.max(0, clampedEnd - clampedStart);

      if (length === 0) {
        return new Uint8Array(0);
      }

      const buffer = Buffer.allocUnsafe(length);
      const { bytesRead } = await entry.handle.read(buffer, 0, length, clampedStart);
      return new Uint8Array(buffer.buffer, buffer.byteOffset, bytesRead);
    },
  );

  ipcMain.handle('pdf:closeFile', async (_event, filePath: unknown) => {
    if (typeof filePath !== 'string') return true;
    await closePdfHandle(filePath);
    return true;
  });

  // Isolated per-book freehand drawings storage (userData/drawings/<bookId>.json)
  ipcMain.handle('drawings:read', (_event, bookId: unknown) => {
    if (typeof bookId !== 'string' || !bookId.trim()) return [];
    try {
      const filePath = getDrawingFilePath(bookId);
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, 'utf-8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      try {
        const backupPath = `${getDrawingFilePath(bookId)}.backup`;
        if (fs.existsSync(backupPath)) {
          const raw = fs.readFileSync(backupPath, 'utf-8');
          const parsed = JSON.parse(raw);
          return Array.isArray(parsed) ? parsed : [];
        }
      } catch {
        // ignore corrupt backup
      }
      return [];
    }
  });

  ipcMain.handle('drawings:write', (_event, bookId: unknown, strokes: unknown) => {
    if (typeof bookId !== 'string' || !bookId.trim()) return false;
    const list = Array.isArray(strokes) ? strokes : [];
    const filePath = getDrawingFilePath(bookId);

    if (list.length === 0) {
      fs.rmSync(filePath, { force: true });
      fs.rmSync(`${filePath}.backup`, { force: true });
      return true;
    }

    const tempPath = `${filePath}.tmp`;
    const backupPath = `${filePath}.backup`;
    try {
      fs.writeFileSync(tempPath, JSON.stringify(list), 'utf-8');
      if (fs.existsSync(filePath)) {
        try {
          fs.copyFileSync(filePath, backupPath);
        } catch {
          // non-critical
        }
      }
      fs.renameSync(tempPath, filePath);
      return true;
    } catch (err) {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {
        // ignore
      }
      throw err;
    }
  });

  ipcMain.handle('drawings:delete', (_event, bookId: unknown) => {
    if (typeof bookId !== 'string' || !bookId.trim()) return false;
    try {
      const filePath = getDrawingFilePath(bookId);
      fs.rmSync(filePath, { force: true });
      fs.rmSync(`${filePath}.backup`, { force: true });
      return true;
    } catch {
      return false;
    }
  });
}

import type { BoodfyBridgeAPI } from '@/services/tauri-bridge';

declare global {
  interface Window {
    electronAPI: BoodfyBridgeAPI;
  }
}

export {};

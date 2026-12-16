import type { SupertonicLang, SupertonicVoiceOption } from '@/types';

/** Official Sherpa-ONNX Supertonic 3 Int8 Hugging Face model (145,295,768 bytes ≈ 138.6 MB, 7 direct files) */
export const SUPERTONIC_REPO_ID = 'csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11';
export const SUPERTONIC_TOTAL_BYTES = 145_295_768;

/**
 * Calibrated native synthesis baseline speed (1.15x).
 * Audio is generated natively at 1.15x inside Supertonic 3 so UI 1.0x plays at
 * 1.15x real spoken cadence with ZERO digital time-stretching distortion.
 */
export const AUDIOBOOK_BASELINE_SPEED = 1.15;

export const AUDIOBOOK_SPEED_PRESETS = [0.8, 1.0, 1.25, 1.5, 1.75, 2.0] as const;

export const DEFAULT_QUALITY_STEPS = 5 as const;
export const STUDIO_QUALITY_STEPS = 8 as const;

export function clampAudiobookSpeed(uiSpeed: number): number {
  const safe = Number.isFinite(uiSpeed) ? uiSpeed : 1.0;
  return Math.round(Math.max(0.5, Math.min(2.5, safe)) * 100) / 100;
}

/** Real effective spoken speed = uiSpeed * 1.15 (for duration estimation & WebSpeech fallback) */
export function computeRealSpokenSpeed(uiSpeed: number): number {
  const clamped = clampAudiobookSpeed(uiSpeed);
  return Math.round(clamped * AUDIOBOOK_BASELINE_SPEED * 100) / 100;
}

/**
 * 4 curated Supertonic 3 voices per native language (matches mobile app's exact SIDs inside voice.bin):
 * 0..4 = F1..F5 (female), 5..9 = M1..M5 (male)
 */
export const SUPERTONIC_VOICES_BY_LANG: Record<
  SupertonicLang,
  ReadonlyArray<SupertonicVoiceOption>
> = {
  pt: [
    { sid: 4, code: 'F5', name: 'Clara', gender: 'F', recommended: true },
    { sid: 9, code: 'M5', name: 'Rafael', gender: 'M' },
    { sid: 0, code: 'F1', name: 'Sofia', gender: 'F' },
    { sid: 6, code: 'M2', name: 'Lucas', gender: 'M' },
  ],
  en: [
    { sid: 4, code: 'F5', name: 'Emma', gender: 'F', recommended: true },
    { sid: 9, code: 'M5', name: 'Liam', gender: 'M' },
    { sid: 2, code: 'F3', name: 'Claire', gender: 'F' },
    { sid: 7, code: 'M3', name: 'Arthur', gender: 'M' },
  ],
  es: [
    { sid: 0, code: 'F1', name: 'Valentina', gender: 'F', recommended: true },
    { sid: 9, code: 'M5', name: 'Mateo', gender: 'M' },
    { sid: 4, code: 'F5', name: 'Lucía', gender: 'F' },
    { sid: 8, code: 'M4', name: 'Diego', gender: 'M' },
  ],
  fr: [
    { sid: 0, code: 'F1', name: 'Camille', gender: 'F', recommended: true },
    { sid: 9, code: 'M5', name: 'Julien', gender: 'M' },
    { sid: 4, code: 'F5', name: 'Élodie', gender: 'F' },
    { sid: 6, code: 'M2', name: 'Henri', gender: 'M' },
  ],
  ko: [
    { sid: 4, code: 'F5', name: '지윤', gender: 'F', recommended: true },
    { sid: 9, code: 'M5', name: '민준', gender: 'M' },
    { sid: 3, code: 'F4', name: '서연', gender: 'F' },
    { sid: 8, code: 'M4', name: '도윤', gender: 'M' },
  ],
};

export const DEFAULT_VOICE_BY_LANG: Record<SupertonicLang, number> = {
  pt: 4, // Clara (F5)
  en: 4, // Emma (F5)
  es: 0, // Valentina (F1)
  fr: 0, // Camille (F1)
  ko: 4, // 지윤 (F5)
};

export function normalizeVoiceByLang(
  raw: unknown,
): Record<SupertonicLang, number> {
  const result: Record<SupertonicLang, number> = { ...DEFAULT_VOICE_BY_LANG };
  if (!raw || typeof raw !== 'object') return result;
  const obj = raw as Record<string, unknown>;
  for (const lang of ['pt', 'en', 'es', 'fr', 'ko'] as const) {
    const val = obj[lang];
    if (typeof val === 'number' && Number.isInteger(val) && val >= 0 && val <= 9) {
      result[lang] = val;
    }
  }
  return result;
}

export function normalizeSupertonicLangMode(value: unknown): 'auto' | SupertonicLang {
  if (
    value === 'auto' ||
    value === 'pt' ||
    value === 'en' ||
    value === 'es' ||
    value === 'fr' ||
    value === 'ko'
  ) {
    return value;
  }
  return 'auto';
}

export const SUPERTONIC_LANG_LABELS: Record<SupertonicLang, string> = {
  pt: 'PT-BR',
  en: 'English',
  es: 'Español',
  fr: 'Français',
  ko: '한국어',
};

export const SPEECH_SYNTHESIS_LOCALE: Record<SupertonicLang, string> = {
  pt: 'pt-BR',
  en: 'en-US',
  es: 'es-ES',
  fr: 'fr-FR',
  ko: 'ko-KR',
};

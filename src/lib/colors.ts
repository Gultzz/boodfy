import {
  BOOKMARK_COLORS,
  COVER_SWATCHES,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_ORDER,
  PALETTE,
  TAG_COLORS as CORE_TAG_COLORS,
  getPdfThemeVisuals,
  getReadingPalette,
  normalizeReadingTheme,
} from '@/core/colors';
import type { PdfThemeVisuals, ThemePalette } from '@/core/colors';
import type { AnnotationColor, ResolvedTheme, TagColor } from '@/types';

export {
  BOOKMARK_COLORS,
  COVER_SWATCHES,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_ORDER,
  PALETTE,
  getPdfThemeVisuals,
  getReadingPalette,
  normalizeReadingTheme,
};
export type { PdfThemeVisuals, ThemePalette };

export interface ColorMeta {
  id: TagColor;
  hex: string;
  bg: string;
  border: string;
  text: string;
}

export const TAG_COLORS: Record<TagColor, ColorMeta> = {
  indigo: {
    id: 'indigo',
    hex: CORE_TAG_COLORS.indigo.hex,
    bg: CORE_TAG_COLORS.indigo.soft,
    border: CORE_TAG_COLORS.indigo.border,
    text: CORE_TAG_COLORS.indigo.hex,
  },
  emerald: {
    id: 'emerald',
    hex: CORE_TAG_COLORS.emerald.hex,
    bg: CORE_TAG_COLORS.emerald.soft,
    border: CORE_TAG_COLORS.emerald.border,
    text: CORE_TAG_COLORS.emerald.hex,
  },
  amber: {
    id: 'amber',
    hex: CORE_TAG_COLORS.amber.hex,
    bg: CORE_TAG_COLORS.amber.soft,
    border: CORE_TAG_COLORS.amber.border,
    text: '#d97706',
  },
  rose: {
    id: 'rose',
    hex: CORE_TAG_COLORS.rose.hex,
    bg: CORE_TAG_COLORS.rose.soft,
    border: CORE_TAG_COLORS.rose.border,
    text: '#e11d48',
  },
  sky: {
    id: 'sky',
    hex: CORE_TAG_COLORS.sky.hex,
    bg: CORE_TAG_COLORS.sky.soft,
    border: CORE_TAG_COLORS.sky.border,
    text: CORE_TAG_COLORS.sky.hex,
  },
  // Alias retrocompatível para tags legadas salvas como 'blue'
  blue: {
    id: 'blue',
    hex: CORE_TAG_COLORS.sky.hex,
    bg: CORE_TAG_COLORS.sky.soft,
    border: CORE_TAG_COLORS.sky.border,
    text: CORE_TAG_COLORS.sky.hex,
  },
  violet: {
    id: 'violet',
    hex: CORE_TAG_COLORS.violet.hex,
    bg: CORE_TAG_COLORS.violet.soft,
    border: CORE_TAG_COLORS.violet.border,
    text: CORE_TAG_COLORS.violet.hex,
  },
  orange: {
    id: 'orange',
    hex: CORE_TAG_COLORS.orange.hex,
    bg: CORE_TAG_COLORS.orange.soft,
    border: CORE_TAG_COLORS.orange.border,
    text: '#ea580c',
  },
  teal: {
    id: 'teal',
    hex: CORE_TAG_COLORS.teal.hex,
    bg: CORE_TAG_COLORS.teal.soft,
    border: CORE_TAG_COLORS.teal.border,
    text: '#0d9488',
  },
};

export const TAG_COLOR_ORDER: TagColor[] = [
  'indigo',
  'emerald',
  'amber',
  'rose',
  'sky',
  'violet',
  'orange',
  'teal',
];

export interface AnnotationColorMeta {
  id: AnnotationColor;
  hex: string;
  /** Translucent fill for PDF / Fluid Text highlight */
  fill: string;
  fillStrong: string;
  border: string;
  text: string;
}

export const ANNOTATION_COLORS: Record<AnnotationColor, AnnotationColorMeta> = {
  amber: {
    id: 'amber',
    hex: HIGHLIGHT_COLORS.amber.hex,
    fill: HIGHLIGHT_COLORS.amber.pdfRgba,
    fillStrong: 'rgba(245, 158, 11, 0.56)',
    border: HIGHLIGHT_COLORS.amber.border,
    text: '#d97706',
  },
  emerald: {
    id: 'emerald',
    hex: HIGHLIGHT_COLORS.emerald.hex,
    fill: HIGHLIGHT_COLORS.emerald.pdfRgba,
    fillStrong: 'rgba(16, 185, 129, 0.54)',
    border: HIGHLIGHT_COLORS.emerald.border,
    text: '#059669',
  },
  indigo: {
    id: 'indigo',
    hex: HIGHLIGHT_COLORS.indigo.hex,
    fill: HIGHLIGHT_COLORS.indigo.pdfRgba,
    fillStrong: 'rgba(99, 102, 241, 0.52)',
    border: HIGHLIGHT_COLORS.indigo.border,
    text: '#4f46e5',
  },
  rose: {
    id: 'rose',
    hex: HIGHLIGHT_COLORS.rose.hex,
    fill: HIGHLIGHT_COLORS.rose.pdfRgba,
    fillStrong: 'rgba(244, 63, 94, 0.54)',
    border: HIGHLIGHT_COLORS.rose.border,
    text: '#e11d48',
  },
};

export const ANNOTATION_COLOR_ORDER: AnnotationColor[] = ['amber', 'emerald', 'indigo', 'rose'];

export function getHighlightFillForReadingTheme(
  color: AnnotationColor,
  readingTheme: 'original' | 'sepia' | 'dark',
): string {
  const entry = HIGHLIGHT_COLORS[color] ?? HIGHLIGHT_COLORS.amber;
  if (readingTheme === 'dark') return entry.bgDark;
  if (readingTheme === 'sepia') return entry.bgSepia;
  return entry.bgLight;
}

export function getThemePalette(theme: ResolvedTheme): ThemePalette {
  return PALETTE[theme] ?? PALETTE.dark;
}

/** Retorna uma cor determinística para tags legadas que ainda não tinham cor explícita */
export function resolveTagColor(tag: string, tagColors?: Record<string, TagColor>): TagColor {
  if (tagColors && tagColors[tag] && TAG_COLORS[tagColors[tag]]) {
    return tagColors[tag];
  }
  let hash = 0;
  for (let i = 0; i < tag.length; i++) {
    hash = ((hash << 5) - hash + tag.charCodeAt(i)) | 0;
  }
  return TAG_COLOR_ORDER[Math.abs(hash) % TAG_COLOR_ORDER.length] ?? 'indigo';
}

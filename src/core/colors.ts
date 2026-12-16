import type {
  BookmarkColor,
  HighlightColor,
  ReadingThemeMode,
  TagColor,
  ThemeMode,
} from './types';

export interface ThemePalette {
  bg: string;
  surface: string;
  surfaceElevated: string;
  border: string;
  text: string;
  textSecondary: string;
  textMuted: string;
  primary: string;
  primarySoft: string;
  accent: string;
  accentSoft: string;
  danger: string;
  dangerSoft: string;
  warning: string;
  warningSoft: string;
  overlay: string;
  tabBarBg: string;
  onPrimary: string;
  statusBarStyle: 'light' | 'dark';
}

export const PALETTE: Record<ThemeMode, ThemePalette> = {
  dark: {
    bg: '#09090b',          // AMOLED Black
    surface: '#121215',     // Cards
    surfaceElevated: '#1a1a1f',
    border: '#27272a',      // Bordas sutis
    text: '#fafafa',        // Alto contraste
    textSecondary: '#a1a1aa',
    textMuted: '#71717a',
    primary: '#6366f1',     // Indigo moderno
    primarySoft: 'rgba(99, 102, 241, 0.16)',
    accent: '#10b981',      // Esmeralda para acertos e streak
    accentSoft: 'rgba(16, 185, 129, 0.16)',
    danger: '#f43f5e',      // Rose para erros
    dangerSoft: 'rgba(244, 63, 94, 0.16)',
    warning: '#f59e0b',     // Âmbar para marcadores
    warningSoft: 'rgba(245, 158, 11, 0.16)',
    overlay: 'rgba(0, 0, 0, 0.72)',
    tabBarBg: 'rgba(18, 18, 21, 0.96)',
    onPrimary: '#ffffff',
    statusBarStyle: 'light',
  },
  light: {
    bg: '#f8fafc',
    surface: '#ffffff',
    surfaceElevated: '#f1f5f9',
    border: '#e2e8f0',
    text: '#0f172a',
    textSecondary: '#475569',
    textMuted: '#64748b',   // WCAG 2.1 AA >= 4.5:1 contrast on #ffffff & #f8fafc
    primary: '#4f46e5',
    primarySoft: 'rgba(79, 70, 229, 0.12)',
    accent: '#059669',
    accentSoft: 'rgba(5, 150, 105, 0.12)',
    danger: '#e11d48',
    dangerSoft: 'rgba(225, 29, 72, 0.12)',
    warning: '#d97706',
    warningSoft: 'rgba(217, 119, 6, 0.14)',
    overlay: 'rgba(15, 23, 42, 0.45)',
    tabBarBg: 'rgba(255, 255, 255, 0.96)',
    onPrimary: '#ffffff',
    statusBarStyle: 'dark',
  },
  sepia: {
    bg: '#fbf0d9',          // Fundo quente tipo papel antigo
    surface: '#f4e5c3',
    surfaceElevated: '#ecdab2',
    border: '#dec99d',
    text: '#433422',        // Tinta marrom escuro
    textSecondary: '#634f36',
    textMuted: '#786144',   // Alto contraste sobre fundo sépia
    primary: '#9c5b24',
    primarySoft: 'rgba(156, 91, 36, 0.14)',
    accent: '#477a43',
    accentSoft: 'rgba(71, 122, 67, 0.15)',
    danger: '#b33939',
    dangerSoft: 'rgba(179, 57, 57, 0.14)',
    warning: '#b8621b',
    warningSoft: 'rgba(184, 98, 27, 0.15)',
    overlay: 'rgba(67, 52, 34, 0.50)',
    tabBarBg: 'rgba(244, 229, 195, 0.96)',
    onPrimary: '#fffaf0',
    statusBarStyle: 'dark',
  },
};

export const BOOKMARK_COLORS: Record<BookmarkColor, { hex: string; label: string }> = {
  amber: { hex: '#f59e0b', label: 'Destaque' },
  emerald: { hex: '#10b981', label: 'Ideia-chave' },
  indigo: { hex: '#6366f1', label: 'Revisar' },
  rose: { hex: '#f43f5e', label: 'Importante' },
};

export const HIGHLIGHT_COLOR_ORDER: ReadonlyArray<HighlightColor> = [
  'amber',
  'emerald',
  'indigo',
  'rose',
];

export const HIGHLIGHT_COLORS: Record<
  HighlightColor,
  {
    hex: string;
    bgDark: string;
    bgLight: string;
    bgSepia: string;
    pdfRgba: string;
    border: string;
  }
> = {
  amber: {
    hex: '#f59e0b',
    bgDark: 'rgba(245, 158, 11, 0.28)',
    bgLight: 'rgba(245, 158, 11, 0.26)',
    bgSepia: 'rgba(217, 119, 6, 0.24)',
    pdfRgba: 'rgba(250, 204, 21, 0.36)',
    border: 'rgba(245, 158, 11, 0.50)',
  },
  emerald: {
    hex: '#10b981',
    bgDark: 'rgba(16, 185, 129, 0.26)',
    bgLight: 'rgba(16, 185, 129, 0.22)',
    bgSepia: 'rgba(16, 185, 129, 0.22)',
    pdfRgba: 'rgba(52, 211, 153, 0.34)',
    border: 'rgba(16, 185, 129, 0.48)',
  },
  indigo: {
    hex: '#6366f1',
    bgDark: 'rgba(99, 102, 241, 0.30)',
    bgLight: 'rgba(99, 102, 241, 0.20)',
    bgSepia: 'rgba(99, 102, 241, 0.20)',
    pdfRgba: 'rgba(129, 140, 248, 0.34)',
    border: 'rgba(99, 102, 241, 0.50)',
  },
  rose: {
    hex: '#f43f5e',
    bgDark: 'rgba(244, 63, 94, 0.28)',
    bgLight: 'rgba(244, 63, 94, 0.20)',
    bgSepia: 'rgba(244, 63, 94, 0.22)',
    pdfRgba: 'rgba(251, 113, 133, 0.34)',
    border: 'rgba(244, 63, 94, 0.48)',
  },
};

export const TAG_COLOR_ORDER: ReadonlyArray<TagColor> = [
  'indigo',
  'emerald',
  'amber',
  'rose',
  'sky',
  'violet',
  'orange',
  'teal',
];

export const TAG_COLORS: Record<
  TagColor,
  { hex: string; soft: string; border: string; label: string }
> = {
  indigo: {
    hex: '#6366f1',
    soft: 'rgba(99, 102, 241, 0.16)',
    border: 'rgba(99, 102, 241, 0.38)',
    label: 'Índigo',
  },
  emerald: {
    hex: '#10b981',
    soft: 'rgba(16, 185, 129, 0.16)',
    border: 'rgba(16, 185, 129, 0.38)',
    label: 'Esmeralda',
  },
  amber: {
    hex: '#f59e0b',
    soft: 'rgba(245, 158, 11, 0.16)',
    border: 'rgba(245, 158, 11, 0.38)',
    label: 'Âmbar',
  },
  rose: {
    hex: '#f43f5e',
    soft: 'rgba(244, 63, 94, 0.16)',
    border: 'rgba(244, 63, 94, 0.38)',
    label: 'Rosa',
  },
  sky: {
    hex: '#0ea5e9',
    soft: 'rgba(14, 165, 233, 0.16)',
    border: 'rgba(14, 165, 233, 0.38)',
    label: 'Azul',
  },
  violet: {
    hex: '#a855f7',
    soft: 'rgba(168, 85, 247, 0.16)',
    border: 'rgba(168, 85, 247, 0.38)',
    label: 'Violeta',
  },
  orange: {
    hex: '#f97316',
    soft: 'rgba(249, 115, 22, 0.16)',
    border: 'rgba(249, 115, 22, 0.38)',
    label: 'Laranja',
  },
  teal: {
    hex: '#14b8a6',
    soft: 'rgba(20, 184, 166, 0.16)',
    border: 'rgba(20, 184, 166, 0.38)',
    label: 'Turquesa',
  },
};

export const COVER_SWATCHES: ReadonlyArray<{ coverColor: string; coverAccent: string }> = [
  { coverColor: '#1e1b4b', coverAccent: '#818cf8' },
  { coverColor: '#064e3b', coverAccent: '#34d399' },
  { coverColor: '#4c1d95', coverAccent: '#c084fc' },
  { coverColor: '#7c2d12', coverAccent: '#fb923c' },
  { coverColor: '#1e293b', coverAccent: '#38bdf8' },
  { coverColor: '#881337', coverAccent: '#fb7185' },
  { coverColor: '#365314', coverAccent: '#a3e635' },
  { coverColor: '#312e81', coverAccent: '#a5b4fc' },
];

export interface PdfThemeVisuals {
  stageBg: string;
  pageBg: string;
  filter: string;
  blend: 'normal' | 'multiply' | 'lighten';
  shadow: string;
  isDarkPage: boolean;
}

export function normalizeReadingTheme(value: unknown): ReadingThemeMode {
  if (value === 'dark' || value === 'sepia' || value === 'original') {
    return value;
  }
  return 'original';
}

export function getReadingPalette(mode: ReadingThemeMode): ThemePalette {
  if (mode === 'dark') return PALETTE.dark;
  if (mode === 'sepia') return PALETTE.sepia;
  return PALETTE.light;
}

/**
 * Computes independent PDF canvas visuals and stage backdrop so the book's
 * page appearance (Original unfiltered colors, Sepia, or Dark inverted) is
 * cleanly decoupled from the surrounding app UI theme.
 */
export function getPdfThemeVisuals(
  readingTheme: ReadingThemeMode,
  appThemeMode: ThemeMode
): PdfThemeVisuals {
  if (readingTheme === 'dark') {
    return {
      stageBg: '#09090b',
      pageBg: '#09090b',
      filter: 'invert(0.965) hue-rotate(180deg) contrast(1.04)',
      blend: 'lighten',
      shadow: 'none',
      isDarkPage: true,
    };
  }
  if (readingTheme === 'sepia') {
    return {
      stageBg: appThemeMode === 'dark' ? '#09090b' : '#fbf0d9',
      pageBg: '#fbf0d9',
      filter: 'sepia(0.30) contrast(0.97) brightness(0.98)',
      blend: 'multiply',
      shadow:
        appThemeMode === 'dark' ? '0 4px 22px rgba(0, 0, 0, 0.45)' : 'none',
      isDarkPage: false,
    };
  }
  // 'original' — zero color filters, 100% faithful book colors on crisp white paper
  return {
    stageBg:
      appThemeMode === 'dark'
        ? '#09090b'
        : appThemeMode === 'sepia'
          ? '#fbf0d9'
          : '#f8fafc',
    pageBg: '#ffffff',
    filter: 'none',
    blend: 'normal',
    shadow:
      appThemeMode === 'dark'
        ? '0 4px 24px rgba(0, 0, 0, 0.45)'
        : '0 1px 10px rgba(15, 23, 42, 0.08)',
    isDarkPage: false,
  };
}


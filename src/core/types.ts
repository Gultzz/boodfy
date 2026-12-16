export type ThemeMode = 'dark' | 'light' | 'sepia';

export type ReadingThemeMode = 'original' | 'dark' | 'sepia';

export type BookmarkColor = 'amber' | 'emerald' | 'indigo' | 'rose';

export type HighlightColor = BookmarkColor;

export type DrawingTool = 'pen' | 'marker' | 'eraser';

export type DrawingColor = 'ink' | 'indigo' | 'rose' | 'emerald' | 'amber';

export type DrawingWidthPreset = 'thin' | 'medium' | 'thick';

/** Freehand notebook ink stroke anchored to a specific page in normalized 0..1 coordinates */
export interface BookDrawingStroke {
  id: string;
  bookId: string;
  page: number; // 1-based
  sourceMode: 'pdf' | 'reflow';
  tool: 'pen' | 'marker';
  color: DrawingColor;
  /** Stroke thickness calibrated to a 360dp reference page width */
  width: number;
  /** Compact normalized [x, y] pairs (0..1) relative to page content bounds */
  points: Array<[number, number]>;
  createdAt: string;
}

export interface PdfHighlightRect {
  /** Normalized 0..1 page coordinates so highlights remain aligned across zoom levels */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BookHighlight {
  id: string;
  bookId: string;
  page: number; // 1-based
  /** Sequential per-book display number (#1, #2, ...) used to point notebook entries cleanly */
  labelNumber: number;
  chapterTitle?: string;
  color: HighlightColor;
  /** Exact location in Fluid Text mode for inline colored highlight rendering */
  paragraphIndex?: number;
  startOffset?: number;
  endOffset?: number;
  /** Normalized 0..1 visual highlight rectangles rendered directly on PDF canvas */
  pdfRects?: PdfHighlightRect[];
  sourceMode: 'pdf' | 'reflow';
  createdAt: string;
}

export interface NotebookNote {
  id: string;
  bookId: string;
  page: number; // 1-based
  chapterTitle?: string;
  /** Optional pointer/signal linking this notebook note directly to a BookHighlight */
  highlightId?: string;
  title?: string;
  content: string;
  createdAt: string;
  updatedAt: string;
}

/** @deprecated Legacy pre-notebook schema retained only for automatic 1-time storage migration */
export interface LegacyBookAnnotation {
  id: string;
  bookId: string;
  page: number;
  chapterTitle?: string;
  quote?: string;
  note?: string;
  color: HighlightColor;
  paragraphIndex?: number;
  startOffset?: number;
  endOffset?: number;
  pdfRects?: PdfHighlightRect[];
  sourceMode: 'pdf' | 'reflow';
  createdAt: string;
  updatedAt: string;
}

export type TagColor =
  | 'indigo'
  | 'emerald'
  | 'amber'
  | 'rose'
  | 'sky'
  | 'violet'
  | 'orange'
  | 'teal';

export interface BookTag {
  id: string;
  name: string;
  color: TagColor;
  createdAt: string;
}

export interface Bookmark {
  id: string;
  bookId: string;
  page: number;
  label: string;
  note?: string;
  color: BookmarkColor;
  createdAt: string;
}

export interface Chapter {
  id: string;
  index: number;
  title: string;
  startPage: number; // 1-based inclusive
  endPage: number;   // 1-based inclusive
  subtitle?: string;
  /** Nesting depth in the TOC hierarchy: 0 = main chapter, 1..3 = nested subchapters */
  level?: number;
  /** Immediate parent chapter/subchapter ID when level > 0 */
  parentId?: string;
  /** true when the next item in the outline has level > this.level */
  hasChildren?: boolean;
}

export interface ChapterBuildResult {
  chapters: Chapter[];
  signature: string;
  fallback: boolean;
}

export interface PageText {
  pageNumber: number; // 1-based
  text: string;
}

export interface Book {
  id: string;
  title: string;
  author: string;
  fileUri: string;
  fileName: string;
  fileSizeBytes?: number;
  coverImageUri?: string;
  coverColor: string;
  coverAccent: string;
  totalPages: number;
  currentPage: number; // 1-based
  chapters: Chapter[];
  /** Deterministic v3 chapter cache signature ("v3:<totalPages>#<hash>") */
  chaptersSignature?: string;
  hasPdfBinary: boolean;
  pdfIndexed?: boolean;
  pdfIndexVersion?: number;
  isSample?: boolean;
  tagIds?: string[];
  addedAt: string;
  lastReadAt?: string;
  readingTimeMinutes: number;
}

export type LibraryFilter = 'all' | 'reading' | 'unread' | 'completed';

export interface StreakInfo {
  currentStreak: number;
  longestStreak: number;
  lastReadDate: string | null; // YYYY-MM-DD (local date)
  readDates: string[];
  todayCompleted: boolean;
}

export type AIProvider = 'gemini' | 'openai' | 'groq' | 'ollama';

export interface AIConfig {
  provider: AIProvider;
  model: string;
  ollamaBaseUrl: string;
  hasApiKey: Record<AIProvider, boolean>;
}

export type QuizSource = 'offline' | 'ai';

export type QuizQuestionType = 'cloze' | 'comprehension';

export interface QuizQuestion {
  id: string;
  type: QuizQuestionType;
  prompt: string;
  options: [string, string, string, string];
  correctIndex: 0 | 1 | 2 | 3;
  explanation: string;
  conceptTag?: string;
}

export interface Quiz {
  id: string;
  bookId: string;
  bookTitle: string;
  chapterId: string;
  chapterTitle: string;
  source: QuizSource;
  provider?: AIProvider;
  generatorVersion: number;
  seed: number;
  createdAt: string;
  questions: QuizQuestion[];
}

export interface QuizAnswerRecord {
  questionId: string;
  selectedIndex: number;
  correctIndex: number;
  isCorrect: boolean;
  timeSpentMs: number;
}

export interface QuizAttempt {
  id: string;
  quizId: string;
  bookId: string;
  chapterId: string;
  chapterTitle: string;
  source: QuizSource;
  score: number;
  totalQuestions: number;
  accuracy: number; // 0..100
  durationSeconds: number;
  answers: QuizAnswerRecord[];
  completedAt: string;
}

export interface StudyStats {
  totalAttempts: number;
  totalQuestionsAnswered: number;
  totalCorrect: number;
  averageAccuracy: number;
  bestAccuracy: number;
  masteredChapters: number;
  recentTrend: 'up' | 'down' | 'stable';
}

export interface ReaderPreferences {
  fontSize: number;
  lineHeightMultiplier: number;
  renderMode: 'reflow' | 'pdf';
  readingTheme: ReadingThemeMode;
}

export interface ChapterCropResult {
  text: string;
  startCropped: boolean;
  endCropped: boolean;
  matchedStartLevel: 1 | 2 | 3 | 4 | null;
  matchedEndLevel: 1 | 2 | 3 | 4 | null;
  charCount: number;
  pageCount: number;
}

export type AppTab = 'library' | 'study' | 'settings';


import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PALETTE,
  getPdfThemeVisuals,
  getReadingPalette,
  normalizeReadingTheme,
} from '../src/core/colors';
import {
  buildSmoothSvgPath,
  decimateNormalizedPoints,
  findStrokesHitByEraser,
  resolveDrawingColorHex,
  sanitizeDrawingStrokes,
  scaleStrokeWidthForCanvas,
} from '../src/core/drawing-geometry';
import {
  buildPageWordGeometry,
  hasReflowOffsetOverlap,
  resolveStrictPdfWordSelection,
  subtractOverlappingPdfRects,
} from '../src/core/pdf-highlight-geometry';
import {
  cleanTextForNarration,
  detectNarrationLanguage,
  isPlaceholderBookPage,
  normalizeBrazilianPortugueseForTts,
  repairSplitDropCapsInText,
  shouldJoinDropCapWithoutSpace,
  splitIntoNarrationChunks,
} from '../src/core/audiobook-text';
import {
  buildChaptersFromFlatEntries,
  chapterForPage,
  unwrapSingleRootNodes,
} from '../src/core/study-chapters';
import {
  buildChapterTreeIndex,
  findNextChapterBoundary,
  flattenVisibleChapters,
  getChapterBreadcrumb,
  getInitialCollapsedIds,
} from '../src/core/chapter-tree';
import { cropPagesToChapter, findChapterTitleMatch } from '../src/core/chapter-cropper';
import { getBookReadingMetrics, sanitizeBookIntegrity } from '../src/core/book-status';
import {
  isChapterHeadingParagraph,
  splitIntoReflowParagraphs,
} from '../src/services/pdf-text';
import {
  AUDIOBOOK_BASELINE_SPEED,
  AUDIOBOOK_SPEED_PRESETS,
  DEFAULT_QUALITY_STEPS,
  DEFAULT_VOICE_BY_LANG,
  STUDIO_QUALITY_STEPS,
  SUPERTONIC_REPO_ID,
  SUPERTONIC_TOTAL_BYTES,
  SUPERTONIC_VOICES_BY_LANG,
  clampAudiobookSpeed,
  computeRealSpokenSpeed,
  normalizeVoiceByLang,
} from '../src/services/audiobook-voices';
import { encodeTrimmedPcm16Wav } from '../src/core/wav-dsp';
import { analyzeChunkProsody } from '../src/core/audiobook-prosody';
import { getPdfMemoryProfile, PDF_RANGE_CHUNK_SIZE } from '../src/services/pdf-stream';
import { TRANSLATIONS } from '../src/i18n/translations';
import type { Book, BookDrawingStroke, Chapter } from '../src/core/types';

test('Colors & decoupled PDF visuals match official Boodfy spec', () => {
  assert.equal(PALETTE.dark.bg, '#09090b');
  assert.equal(PALETTE.dark.primary, '#6366f1');
  assert.equal(PALETTE.light.primary, '#4f46e5');
  assert.equal(PALETTE.sepia.bg, '#fbf0d9');

  const orig = getPdfThemeVisuals('original', 'dark');
  assert.equal(orig.filter, 'none');
  assert.equal(orig.blend, 'normal');
  assert.equal(orig.pageBg, '#ffffff');
  assert.equal(orig.stageBg, '#09090b');

  const sepia = getPdfThemeVisuals('sepia', 'dark');
  assert.equal(sepia.blend, 'multiply');
  assert.match(sepia.filter, /sepia\(0\.30\)/);

  const dark = getPdfThemeVisuals('dark', 'light');
  assert.equal(dark.blend, 'lighten');
  assert.equal(dark.isDarkPage, true);
  assert.equal(normalizeReadingTheme('invalid'), 'original');
  assert.equal(getReadingPalette('original').bg, PALETTE.light.bg);
});

test('Drawing geometry: decimation, SVG smoothing, adaptive ink, and stroke eraser', () => {
  assert.equal(resolveDrawingColorHex('ink', 'original'), '#18181b');
  assert.equal(resolveDrawingColorHex('ink', 'sepia'), '#3b2d1f');
  assert.equal(resolveDrawingColorHex('ink', 'dark'), '#f4f4f5');

  const decimated = decimateNormalizedPoints([
    [0.1, 0.1],
    [0.1001, 0.1001], // noise dropped
    [0.2, 0.2],
    [0.35, 0.25],
  ]);
  assert.equal(decimated.length, 3);

  const singleDotPath = buildSmoothSvgPath([[0.5, 0.5]], 400, 600);
  assert.match(singleDotPath, /^M 200 300 L 200\.2 300$/);

  const curvePath = buildSmoothSvgPath(
    [
      [0.1, 0.1],
      [0.2, 0.2],
      [0.3, 0.15],
    ],
    400,
    600,
  );
  assert.ok(curvePath.includes('Q '));

  assert.equal(scaleStrokeWidthForCanvas(3.5, 720), 7);

  const strokes: BookDrawingStroke[] = [
    {
      id: 's1',
      bookId: 'b1',
      page: 1,
      sourceMode: 'pdf',
      tool: 'pen',
      color: 'ink',
      width: 3.5,
      points: [
        [0.2, 0.2],
        [0.5, 0.2],
      ],
      createdAt: '2026-01-01T00:00:00Z',
    },
    {
      id: 's2',
      bookId: 'b1',
      page: 1,
      sourceMode: 'pdf',
      tool: 'pen',
      color: 'rose',
      width: 3.5,
      points: [
        [0.8, 0.8],
        [0.9, 0.9],
      ],
      createdAt: '2026-01-01T00:00:00Z',
    },
  ];
  const hits = findStrokesHitByEraser(strokes, [[0.35, 0.205]], 0.028, 1.4);
  assert.deepEqual(hits, ['s1']);

  const sanitized = sanitizeDrawingStrokes([...strokes, { bad: true }]);
  assert.equal(sanitized.length, 2);
});

test('PDF highlight geometry: strict word snapping and zero overlap across colors', () => {
  const viewport = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
  const items = [
    {
      str: 'Hello world testing highlights',
      width: 240,
      height: 16,
      transform: [16, 0, 0, 16, 60, 700],
      fontName: 'f1',
    },
    // Rotated watermark (>20 deg) must be ignored
    {
      str: 'CONFIDENTIAL',
      width: 200,
      height: 24,
      transform: [10, 20, -20, 10, 100, 400],
      fontName: 'f2',
    },
  ];

  const geom = buildPageWordGeometry(items, { f1: { fontFamily: 'sans-serif' } }, viewport, null);
  assert.equal(geom.lines.length, 1);
  assert.equal(geom.words.length, 4);

  // Blank space drag must return null
  const blankDrag = resolveStrictPdfWordSelection(0.05, 0.5, 0.9, 0.55, geom, []);
  assert.equal(blankDrag, null);

  // Drag over first two words
  const lineCenterY = geom.lines[0]!.centerY;
  const firstDrag = resolveStrictPdfWordSelection(
    geom.words[0]!.x0,
    lineCenterY,
    geom.words[1]!.x1,
    lineCenterY,
    geom,
    [],
  );
  assert.ok(firstDrag && firstDrag.length === 1);

  // Re-dragging over exact same text with existingRects must return null (no overlap!)
  const overlapDrag = resolveStrictPdfWordSelection(
    geom.words[0]!.x0,
    lineCenterY,
    geom.words[1]!.x1,
    lineCenterY,
    geom,
    firstDrag,
  );
  assert.equal(overlapDrag, null);

  // Partial overlap subtracts existing slice cleanly
  const clipped = subtractOverlappingPdfRects(
    [{ x: 0.1, y: 0.2, w: 0.5, h: 0.03 }],
    [{ x: 0.2, y: 0.2, w: 0.2, h: 0.03 }],
  );
  assert.equal(clipped.length, 2);
  assert.ok(clipped[0]!.x + clipped[0]!.w <= 0.2001);
  assert.ok(clipped[1]!.x >= 0.3999);

  // Reflow overlap invariant
  assert.equal(hasReflowOffsetOverlap(5, 15, [{ startOffset: 10, endOffset: 20 }]), true);
  assert.equal(hasReflowOffsetOverlap(0, 10, [{ startOffset: 10, endOffset: 20 }]), false);
});

test('Audiobook text & drop-cap repair', () => {
  assert.equal(shouldJoinDropCapWithoutSpace('V', 'ocê'), true);
  assert.equal(shouldJoinDropCapWithoutSpace('A', 'vida'), false);
  assert.equal(shouldJoinDropCapWithoutSpace('A', 'gora'), true);
  assert.equal(shouldJoinDropCapWithoutSpace('O', 'segredo'), false);
  assert.equal(shouldJoinDropCapWithoutSpace('I', 'have'), false);

  assert.equal(repairSplitDropCapsInText('V\nocê e eu temos muito a aprender.'), 'Você e eu temos muito a aprender.');
  assert.equal(
    repairSplitDropCapsInText('ocê e eu\nmelhores\nanos\nV\nchegamos aqui.'),
    'Você e eu\nmelhores\nanos\nchegamos aqui.',
  );
  assert.equal(repairSplitDropCapsInText('V ocê aprendeu rápido.'), 'Você aprendeu rápido.');
  assert.equal(repairSplitDropCapsInText('A vida é curta.'), 'A vida é curta.');

  assert.equal(isPlaceholderBookPage('Página 12 de 489 — Livro'), true);
  assert.equal(isPlaceholderBookPage('Este é um parágrafo real extraído do livro.'), false);

  const ptNorm = normalizeBrazilianPortugueseForTts('O Dr. Silva pagou R$ 120,50 (15%) a 80 km/h.');
  assert.ok(ptNorm.includes('Doutor Silva'));
  assert.ok(ptNorm.includes('120 reais e 50 centavos'));
  assert.ok(ptNorm.includes('15 por cento'));
  assert.ok(ptNorm.includes('quilômetros por hora'));

  const chunks = splitIntoNarrationChunks(
    cleanTextForNarration(
      'Dr. João foi ao Cap. 2. Ele estudou muito hoje! Depois revisou toda a matéria com atenção redobrada, anotando cada conceito importante em seu caderno pessoal para não esquecer nenhum detalhe essencial durante a prova final do semestre. No dia seguinte, apresentou o seminário com segurança e recebeu elogios de toda a turma.',
      'pt',
    ),
    { lang: 'pt', firstChunkTarget: 115, targetLength: 220, maxLength: 280 },
  );
  assert.ok(chunks.length >= 2);
  assert.ok(chunks[0]!.length <= 130);
  assert.ok(chunks.every((c) => c.length <= 280));
  assert.equal(detectNarrationLanguage('Você não pode esquecer que a educação também transforma.'), 'pt');
  assert.equal(detectNarrationLanguage('The quick brown fox jumps over the lazy dog with ease.'), 'en');
});

test('Chapters hierarchy v3, chapter tree, and strict 4-level chapter cropper', () => {
  const unwrapped = unwrapSingleRootNodes([
    {
      title: 'Book Root',
      items: [
        { title: 'Capítulo 1', dest: null },
        { title: 'Capítulo 2', dest: null },
      ],
    },
  ]);
  assert.equal(unwrapped.length, 2);

  const built = buildChaptersFromFlatEntries(
    [
      { title: '1. Introdução', page: 1, level: 0 },
      { title: '1.1 Conceitos', page: 3, level: 0 },
      { title: '1.1.1 Detalhes', page: 5, level: 0 },
      { title: '2. Avançado', page: 10, level: 0 },
    ],
    20,
  );
  assert.equal(built.fallback, false);
  assert.equal(built.chapters[0]!.level, 0);
  assert.equal(built.chapters[1]!.level, 1);
  assert.equal(built.chapters[2]!.level, 2);
  assert.equal(built.chapters[0]!.endPage, 9);
  assert.equal(built.chapters[1]!.parentId, built.chapters[0]!.id);
  assert.equal(built.chapters[2]!.parentId, built.chapters[1]!.id);

  assert.equal(chapterForPage(built.chapters, 5)?.id, built.chapters[2]!.id);

  const tree = buildChapterTreeIndex(built.chapters);
  assert.equal(tree.hasHierarchy, true);
  assert.equal(getChapterBreadcrumb(tree, built.chapters[2]!.id), '1. Introdução › 1.1 Conceitos');
  assert.equal(findNextChapterBoundary(built.chapters, built.chapters[1]!)?.id, built.chapters[3]!.id);
  assert.equal(getInitialCollapsedIds(tree).size, 0);

  const searchRows = flattenVisibleChapters(tree, new Set([built.chapters[0]!.id]), 'detalhes');
  assert.equal(searchRows.length, 3); // reveals ancestors + matching leaf

  // Strict same-page cropping
  const ch1: Chapter = built.chapters[1]!; // 1.1 Conceitos (startPage 3)
  const ch2: Chapter = {
    ...built.chapters[2]!,
    id: 'same-page-next',
    title: '1.2 Aplicações',
    startPage: 3,
    endPage: 6,
    level: 1,
  };
  const sharedPageText = 'Resto anterior.\n1.1 Conceitos\nTexto exclusivo de 1.1.\n1.2 Aplicações\nTexto de 1.2.';
  const cropped = cropPagesToChapter([{ pageNumber: 3, text: sharedPageText }], ch1, [
    built.chapters[0]!,
    ch1,
    ch2,
  ]);
  assert.equal(cropped.length, 1);
  assert.ok(cropped[0]!.text.includes('Texto exclusivo de 1.1.'));
  assert.ok(!cropped[0]!.text.includes('Resto anterior.'));
  assert.ok(!cropped[0]!.text.includes('Texto de 1.2.'));

  const match = findChapterTitleMatch('Prefácio\nCapítulo II: A Jornada', 'Capítulo 2');
  assert.ok(match !== null && match.level === 4);
});

test('Book reading metrics & integrity auto-heal', () => {
  const unreadBook: Book = {
    id: 'b1',
    title: 'Test',
    author: 'Author',
    fileUri: '/test.pdf',
    fileName: 'test.pdf',
    coverColor: '#1e1b4b',
    coverAccent: '#818cf8',
    totalPages: 120,
    currentPage: 1,
    chapters: [],
    hasPdfBinary: true,
    addedAt: '2026-01-01T00:00:00Z',
    readingTimeMinutes: 0,
  };
  const mUnread = getBookReadingMetrics(unreadBook);
  assert.equal(mUnread.status, 'unread');
  assert.equal(mUnread.pagesRead, 0);
  assert.equal(mUnread.percent, 0);

  const healed = sanitizeBookIntegrity({ ...unreadBook, currentPage: 500, totalPages: 100 });
  assert.equal(healed.changed, true);
  assert.equal(healed.book.currentPage, 100);
  assert.ok(Boolean(healed.book.lastReadAt));
});

test('Reflow paragraphs, Supertonic 3 Int8 config, DSP WAV encoder, and PDF memory profiles', () => {
  const paras = splitIntoReflowParagraphs(
    'Capítulo 1 - A Arte da Leitura\n\nV\nocê precisa entender o conheci-\nmento profundo.',
  );
  assert.equal(paras.length, 2);
  assert.equal(isChapterHeadingParagraph(paras[0]!), true);
  assert.equal(paras[1], 'Você precisa entender o conhecimento profundo.');

  assert.equal(SUPERTONIC_REPO_ID, 'csukuangfj2/sherpa-onnx-supertonic-3-tts-int8-2026-05-11');
  assert.equal(SUPERTONIC_TOTAL_BYTES, 145_295_768);
  assert.equal(AUDIOBOOK_BASELINE_SPEED, 1.15);
  assert.equal(DEFAULT_QUALITY_STEPS, 5);
  assert.equal(STUDIO_QUALITY_STEPS, 8);
  assert.equal(clampAudiobookSpeed(1.0), 1.0);
  assert.equal(computeRealSpokenSpeed(1.0), 1.15);
  assert.equal(computeRealSpokenSpeed(0.8), 0.92);
  assert.equal(computeRealSpokenSpeed(1.25), 1.44);
  assert.equal(computeRealSpokenSpeed(1.5), 1.73);
  assert.equal(computeRealSpokenSpeed(2.0), 2.3);
  assert.equal(clampAudiobookSpeed(5.0), 2.5);
  assert.equal(clampAudiobookSpeed(0.1), 0.5);
  assert.equal(AUDIOBOOK_SPEED_PRESETS.length, 6);
  assert.equal(SUPERTONIC_VOICES_BY_LANG.pt.length, 4);
  assert.equal(SUPERTONIC_VOICES_BY_LANG.pt[0]!.name, 'Clara');
  assert.equal(SUPERTONIC_VOICES_BY_LANG.pt[0]!.sid, 4);
  assert.equal(DEFAULT_VOICE_BY_LANG.pt, 4);
  assert.equal(DEFAULT_VOICE_BY_LANG.es, 0);
  assert.equal(normalizeVoiceByLang({ pt: 9, en: 99 }).pt, 9);
  assert.equal(normalizeVoiceByLang({ pt: 9, en: 99 }).en, 4);
  assert.equal(detectNarrationLanguage('안녕하세요 오늘 책을 읽고 있습니다.'), 'ko');

  // Verify DSP WAV silence trimming + cosine micro-fades + 44-byte RIFF header
  const sr = 44100;
  const rawSamples = new Float32Array(sr); // 1.0s buffer
  // Place active tone only between 0.3s and 0.6s (0.3s tone)
  for (let i = Math.floor(sr * 0.3); i < Math.floor(sr * 0.6); i += 1) {
    rawSamples[i] = 0.5 * Math.sin((2 * Math.PI * 440 * i) / sr);
  }
  const encoded = encodeTrimmedPcm16Wav(rawSamples, sr);
  assert.ok(encoded !== null);
  // 0.3s speech + 28ms lead + 75ms trail = ~0.403s (well below original 1.0s!)
  assert.ok(encoded.durationSec > 0.38 && encoded.durationSec < 0.43);
  assert.equal(encoded.wavBytes[0], 0x52); // 'R'
  assert.equal(encoded.wavBytes[1], 0x49); // 'I'
  assert.equal(encoded.wavBytes[2], 0x46); // 'F'
  assert.equal(encoded.wavBytes[3], 0x46); // 'F'
  assert.equal(encoded.wavBytes.byteLength, 44 + encoded.sampleCount * 2);

  // Verify expressive dialogue/ellipsis preservation & offline prosody analyzer
  const dialogueClean = cleanTextForNarration(
    '— Quem está aí? — sussurrou Clara, tremendo no escuro...\nEle congelou! Então começou a rir da situação.',
    'pt',
  );
  assert.ok(!dialogueClean.startsWith(','));
  assert.ok(dialogueClean.includes('...'));
  const dialogueChunks = splitIntoNarrationChunks(dialogueClean, { lang: 'pt' });
  assert.ok(dialogueChunks.length >= 3);
  assert.ok(dialogueChunks[0]!.endsWith('?'));

  // Lookahead speech verb ("sussurrou Clara, tremendo no escuro...") shapes Chunk 0!
  const whisperedQ = analyzeChunkProsody({
    text: dialogueChunks[0]!,
    nextText: dialogueChunks[1],
    lang: 'pt',
    baselineSpeed: 1.15,
    baseSteps: 5,
    expressiveMode: true,
  });
  assert.equal(whisperedQ.mood, 'suspense_whisper');
  assert.ok(whisperedQ.speed < 1.05);
  assert.ok(whisperedQ.dsp.trailPadMs >= 180);
  assert.ok(whisperedQ.dsp.gain < 0.95);
  assert.ok(!whisperedQ.ttsText.startsWith('—'));

  const plainQuestion = analyzeChunkProsody({
    text: 'Você realmente acredita nessa história?',
    lang: 'pt',
    baselineSpeed: 1.15,
    baseSteps: 5,
    expressiveMode: true,
  });
  assert.equal(plainQuestion.mood, 'question');
  assert.equal(plainQuestion.numSteps, 6);
  assert.ok(plainQuestion.dsp.trailPadMs >= 150);

  const panicShout = analyzeChunkProsody({
    text: 'Cuidado! Corra agora!',
    lang: 'pt',
    baselineSpeed: 1.15,
    baseSteps: 5,
    expressiveMode: true,
  });
  assert.equal(panicShout.mood, 'surprise_fear');
  assert.equal(panicShout.numSteps, 7);
  assert.ok(panicShout.dsp.gain > 1.05);

  const humorLine = analyzeChunkProsody({
    text: 'Ele gargalhou alto com a piada engraçada.',
    lang: 'pt',
    baselineSpeed: 1.15,
    baseSteps: 5,
    expressiveMode: true,
  });
  assert.equal(humorLine.mood, 'humor_joy');

  const sadLine = analyzeChunkProsody({
    text: 'Ela suspirou com lágrimas nos olhos e disse adeus.',
    lang: 'pt',
    baselineSpeed: 1.15,
    baseSteps: 5,
    expressiveMode: true,
  });
  assert.equal(sadLine.mood, 'sad_reflective');
  assert.ok(sadLine.speed < 1.06);

  const disabledExpressive = analyzeChunkProsody({
    text: 'Cuidado! Corra agora!',
    lang: 'pt',
    baselineSpeed: 1.15,
    baseSteps: 5,
    expressiveMode: false,
  });
  assert.equal(disabledExpressive.mood, 'neutral');
  assert.equal(disabledExpressive.speed, 1.15);
  assert.equal(disabledExpressive.numSteps, 5);

  assert.equal(PDF_RANGE_CHUNK_SIZE, 262_144);
  assert.equal(getPdfMemoryProfile(10 * 1024 * 1024).maxCache, 5);
  assert.equal(getPdfMemoryProfile(25 * 1024 * 1024).maxCache, 3);
  assert.equal(getPdfMemoryProfile(80 * 1024 * 1024).maxCache, 1);
  assert.equal(getPdfMemoryProfile(80 * 1024 * 1024).allowPrefetch, false);
});

test('Translations maintain 100% key parity across all 6 languages', () => {
  const baseKeys = Object.keys(TRANSLATIONS.pt).sort();
  for (const lang of ['en', 'es', 'zh', 'hi', 'fr'] as const) {
    const langKeys = Object.keys(TRANSLATIONS[lang]).sort();
    assert.deepEqual(
      langKeys,
      baseKeys,
      `Translation keys mismatch for language "${lang}"`,
    );
  }
});

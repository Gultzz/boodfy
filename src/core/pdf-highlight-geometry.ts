import type { PdfHighlightRect } from './types';

/**
 * Raw text item shape returned by PDF.js `page.getTextContent()`.
 */
export interface PdfRawTextItem {
  str?: string;
  width?: number;
  height?: number;
  transform?: number[];
  fontName?: string;
  dir?: string;
  hasEOL?: boolean;
}

export interface PdfRawTextStyle {
  fontFamily?: string;
  ascent?: number;
  descent?: number;
  vertical?: boolean;
}

export interface PdfViewportLike {
  width: number;
  height: number;
  transform: number[];
}

export interface PdfTextMeasurer {
  measure(text: string, fontSizePx: number, fontFamily: string): number;
}

export interface PageWordBox {
  idx: number;
  lineIndex: number;
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  fontWUnit: number;
  touchedEnd: boolean;
  isCustom: boolean;
}

export interface PageTextLine {
  lineIndex: number;
  y0: number;
  y1: number;
  centerY: number;
  minX: number;
  maxX: number;
  maxMergeGap: number;
  words: PageWordBox[];
}

export interface PageWordGeometry {
  words: PageWordBox[];
  lines: PageTextLine[];
  avgLineH: number;
  avgLineGap: number;
}

interface RawPiece {
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  baselineY: number;
  fontHNorm: number;
  fontWUnit: number;
  touchedStart: boolean;
  touchedEnd: boolean;
  isCustom: boolean;
}

// eslint-disable-next-line no-control-regex
const CUSTOM_GLYPH_CODE_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uE000-\uF8FF\uFFFD]/;
// eslint-disable-next-line no-control-regex
const ANY_CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F-\u009F]/;
const INVISIBLE_ONLY_REGEX = /^[\s\u00A0\u200B-\u200D\uFEFF]+$/;

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

/**
 * Multiplies two 2D affine transforms [a, b, c, d, e, f] identically to `pdfjsLib.Util.transform`.
 */
export function multiplyPdfTransforms(m1: number[], m2: number[]): number[] {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
}

/**
 * Builds accurate, normalized [0..1] word and line bounding boxes from PDF.js `getTextContent()`.
 *
 * Key guarantees across ALL PDF types:
 * 1. Automatically detects custom-encoded / broken-ToUnicode fonts (where letters map to C0 control
 *    codes or even ASCII space 0x20) and uses exact PDF glyph geometry instead of Canvas `measureText`
 *    or whitespace splitting — eliminating dropped letters/words and collapsed slivers.
 * 2. Uses each embedded font's real `ascent` & `descent` metrics (with safe clamping) so highlights
 *    align vertically on tall, decorative, condensed, or custom serif/sans fonts.
 * 3. Compensates for PDF justified word-spacing (`Tw`) on full-line Unicode text items using per-font
 *    empirical width calibration, so mid-line words never drift horizontally.
 * 4. Ignores synthetic zero-height space placeholders and steeply rotated (>20°) margin watermarks.
 */
export function buildPageWordGeometry(
  items: PdfRawTextItem[],
  styles: Record<string, PdfRawTextStyle> | undefined,
  viewport: PdfViewportLike,
  measurer?: PdfTextMeasurer | null
): PageWordGeometry {
  if (!viewport || viewport.width <= 0 || viewport.height <= 0 || !Array.isArray(items) || items.length === 0) {
    return { words: [], lines: [], avgLineH: 0.022, avgLineGap: 0.01 };
  }

  const safeStyles = styles ?? {};

  // Pass 1: Detect custom-encoded fonts (broken ToUnicode CMaps) and calibrate natural font width ratios
  const customFonts = new Set<string>();
  const fontRatioSamples = new Map<string, number[]>();

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item.str !== 'string' || item.str.length === 0) continue;
    const rawStr = item.str;
    const h = typeof item.height === 'number' ? item.height : 0;
    const w = typeof item.width === 'number' ? item.width : 0;
    if (h <= 0 && w <= 0) continue;

    const hasCustomGlyphs =
      CUSTOM_GLYPH_CODE_REGEX.test(rawStr) ||
      (h > 0 && ANY_CONTROL_CHAR_REGEX.test(rawStr));

    if (hasCustomGlyphs && item.fontName) {
      customFonts.add(item.fontName);
      continue;
    }

    // Collect single-word width ratios for normal Unicode fonts to separate true font width from PDF `Tw` justification
    if (
      measurer &&
      item.fontName &&
      w > 0 &&
      h > 0 &&
      Array.isArray(item.transform) &&
      item.transform.length >= 6 &&
      rawStr.length >= 3 &&
      !/\s/.test(rawStr)
    ) {
      const tx = multiplyPdfTransforms(viewport.transform, item.transform);
      const fontH = Math.max(4, Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || h);
      const styleObj = safeStyles[item.fontName];
      const fontFamily = (styleObj && styleObj.fontFamily) || 'sans-serif';
      const measured = measurer.measure(rawStr, fontH, fontFamily);
      if (measured > 1) {
        const ratio = w / measured;
        if (ratio >= 0.55 && ratio <= 1.8) {
          let arr = fontRatioSamples.get(item.fontName);
          if (!arr) {
            arr = [];
            fontRatioSamples.set(item.fontName, arr);
          }
          if (arr.length < 24) arr.push(ratio);
        }
      }
    }
  }

  const fontScaleByName = new Map<string, number>();
  for (const [fontName, samples] of fontRatioSamples.entries()) {
    if (samples.length >= 2 && !customFonts.has(fontName)) {
      const med = medianOf(samples);
      fontScaleByName.set(fontName, Math.max(0.7, Math.min(1.45, med)));
    }
  }

  // Pass 2: Project every real visible text item into exact normalized pieces
  const pieces: RawPiece[] = [];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || typeof item.str !== 'string' || item.str.length === 0) continue;
    if (!Array.isArray(item.transform) || item.transform.length < 6) continue;

    const rawStr = item.str;
    const rawH = typeof item.height === 'number' ? item.height : 0;
    const rawW = typeof item.width === 'number' ? item.width : 0;

    const isCustomItem =
      (Boolean(item.fontName) && customFonts.has(item.fontName!)) ||
      CUSTOM_GLYPH_CODE_REGEX.test(rawStr) ||
      (rawH > 0 && ANY_CONTROL_CHAR_REGEX.test(rawStr));

    // Skip synthetic PDF.js space/EOL placeholders (height === 0 & whitespace only)
    if (rawH <= 0 && (!rawStr.trim() || INVISIBLE_ONLY_REGEX.test(rawStr))) {
      continue;
    }

    // For standard Unicode fonts, skip pure whitespace / invisible control items
    if (!isCustomItem && (!rawStr.trim() || INVISIBLE_ONLY_REGEX.test(rawStr))) {
      continue;
    }

    // For custom-encoded fonts, require positive painted box dimensions
    if (isCustomItem && (rawH <= 0 || rawW <= 0)) {
      continue;
    }

    const tx = multiplyPdfTransforms(viewport.transform, item.transform);
    const scaleX = Math.hypot(tx[0], tx[1]);
    const scaleY = Math.hypot(tx[2], tx[3]);

    // Skip steeply rotated/vertical items (> ~20 deg, e.g. vertical margin watermarks)
    // so they never corrupt horizontal reading lines or cast crooked boxes across the page.
    if (scaleX > 0 && Math.abs(tx[1]) > Math.abs(tx[0]) * 0.36) {
      continue;
    }
    if (tx[0] < -0.001) {
      continue;
    }

    const x = tx[4];
    const y = tx[5];
    const fontH = Math.max(4, scaleY || rawH || scaleX || 10);
    const styleObj = item.fontName ? safeStyles[item.fontName] : undefined;
    const fontFamily = (styleObj && styleObj.fontFamily) || 'sans-serif';

    const rawAscent =
      styleObj && typeof styleObj.ascent === 'number' && styleObj.ascent > 0.4 && styleObj.ascent < 1.4
        ? styleObj.ascent
        : 0.88;
    const rawDescent =
      styleObj && typeof styleObj.descent === 'number' && styleObj.descent < 0 && styleObj.descent > -0.6
        ? Math.abs(styleObj.descent)
        : 0.22;
    const effAscent = Math.max(0.76, Math.min(1.06, rawAscent));
    const effDescent = Math.max(0.16, Math.min(0.32, rawDescent));

    const y0 = clamp01((y - fontH * effAscent) / viewport.height);
    const y1 = clamp01(Math.max(y0 + 0.004, (y + fontH * effDescent) / viewport.height));
    const baselineY = y / viewport.height;
    const fontHNorm = fontH / viewport.height;
    const fontWUnit = fontH / viewport.width;

    if (isCustomItem) {
      // Custom-encoded font: NEVER split on whitespace or call measureText (0x20 or \t/\n can be letters!).
      // Emit uniform glyph-advance cells covering 100.0% of [x, x + rawW] with zero gaps.
      const totalChars = rawStr.length;
      const cellCount = rawW <= fontH * 1.45 || totalChars <= 1 ? 1 : totalChars;
      for (let ci = 0; ci < cellCount; ci += 1) {
        const px0 = clamp01((x + (ci / cellCount) * rawW) / viewport.width);
        const px1 = clamp01(Math.max(px0 + 0.0015, (x + ((ci + 1) / cellCount) * rawW) / viewport.width));
        pieces.push({
          text: cellCount === 1 ? rawStr : rawStr[ci],
          x0: px0,
          x1: px1,
          y0,
          y1,
          baselineY,
          fontHNorm,
          fontWUnit,
          touchedStart: ci === 0,
          touchedEnd: ci === cellCount - 1,
          isCustom: true,
        });
      }
      continue;
    }

    // Standard Unicode font item
    const measuredFull = measurer ? measurer.measure(rawStr, fontH, fontFamily) : 0;
    const itemW =
      rawW > 0
        ? rawW
        : measuredFull > 0
          ? measuredFull
          : rawStr.length * fontH * 0.5;

    if (itemW <= 0) continue;

    // Tokenize into visible non-whitespace words
    const tokens: Array<{ text: string; start: number; end: number }> = [];
    const tokenRegex = /[^\s\u00A0\u200B-\u200D\uFEFF]+/g;
    let m: RegExpExecArray | null;
    while ((m = tokenRegex.exec(rawStr)) !== null) {
      tokens.push({ text: m[0], start: m.index, end: m.index + m[0].length });
    }
    if (tokens.length === 0) continue;

    // Verify whether Canvas measurement is trustworthy for EVERY token in this item
    let canUseMeasured = Boolean(measurer && measuredFull > 0);
    const tokMeasuredWidths: number[] = [];
    if (canUseMeasured && measurer) {
      for (let ti = 0; ti < tokens.length; ti += 1) {
        const tw = measurer.measure(tokens[ti].text, fontH, fontFamily);
        if (tw <= 0) {
          canUseMeasured = false;
          break;
        }
        tokMeasuredWidths.push(tw);
      }
    }

    if (canUseMeasured && measurer) {
      // Check if this is a multi-word justified line where excess PDF width belongs to word spaces (`Tw`)
      let spaceCount = 0;
      for (let ci = 0; ci < rawStr.length; ci += 1) {
        if (rawStr[ci] === ' ' || rawStr[ci] === '\u00A0') spaceCount += 1;
      }

      const fontScale = (item.fontName ? fontScaleByName.get(item.fontName) : undefined) ?? 1.0;
      const expectedNaturalW = measuredFull * fontScale;
      const excessW = itemW - expectedNaturalW;
      const useJustifiedModel =
        tokens.length >= 2 &&
        spaceCount >= 1 &&
        excessW > fontH * 0.15 &&
        itemW / Math.max(1, expectedNaturalW) <= 2.4;

      if (useJustifiedModel) {
        const extraPerSpace = excessW / spaceCount;
        // Walk segments (alternating gaps and tokens) so total width equals itemW exactly
        let spacesBefore = 0;
        let lastIdx = 0;
        for (let ti = 0; ti < tokens.length; ti += 1) {
          const tok = tokens[ti];
          for (let ci = lastIdx; ci < tok.start; ci += 1) {
            if (rawStr[ci] === ' ' || rawStr[ci] === '\u00A0') spacesBefore += 1;
          }
          const prefixNatural = measurer.measure(rawStr.slice(0, tok.start), fontH, fontFamily) * fontScale;
          const endNatural = measurer.measure(rawStr.slice(0, tok.end), fontH, fontFamily) * fontScale;
          const tokX0 = x + prefixNatural + spacesBefore * extraPerSpace;
          const tokX1 = x + endNatural + spacesBefore * extraPerSpace;
          const px0 = clamp01(tokX0 / viewport.width);
          const px1 = clamp01(Math.max(px0 + 0.002, tokX1 / viewport.width));

          pieces.push({
            text: tok.text,
            x0: px0,
            x1: px1,
            y0,
            y1,
            baselineY,
            fontHNorm,
            fontWUnit,
            touchedStart: tok.start === 0,
            touchedEnd: tok.end === rawStr.length,
            isCustom: false,
          });
          lastIdx = tok.end;
        }
      } else {
        for (let ti = 0; ti < tokens.length; ti += 1) {
          const tok = tokens[ti];
          const fracStart = measurer.measure(rawStr.slice(0, tok.start), fontH, fontFamily) / measuredFull;
          const fracEnd = measurer.measure(rawStr.slice(0, tok.end), fontH, fontFamily) / measuredFull;
          const px0 = clamp01((x + fracStart * itemW) / viewport.width);
          const px1 = clamp01(Math.max(px0 + 0.002, (x + fracEnd * itemW) / viewport.width));

          pieces.push({
            text: tok.text,
            x0: px0,
            x1: px1,
            y0,
            y1,
            baselineY,
            fontHNorm,
            fontWUnit,
            touchedStart: tok.start === 0,
            touchedEnd: tok.end === rawStr.length,
            isCustom: false,
          });
        }
      }
    } else {
      // Safe proportional character-index fallback (never collapses width to 0)
      for (let ti = 0; ti < tokens.length; ti += 1) {
        const tok = tokens[ti];
        const fracStart = tok.start / rawStr.length;
        const fracEnd = tok.end / rawStr.length;
        const px0 = clamp01((x + fracStart * itemW) / viewport.width);
        const px1 = clamp01(Math.max(px0 + 0.002, (x + fracEnd * itemW) / viewport.width));

        pieces.push({
          text: tok.text,
          x0: px0,
          x1: px1,
          y0,
          y1,
          baselineY,
          fontHNorm,
          fontWUnit,
          touchedStart: tok.start === 0,
          touchedEnd: tok.end === rawStr.length,
          isCustom: false,
        });
      }
    }
  }

  if (pieces.length === 0) {
    return { words: [], lines: [], avgLineH: 0.022, avgLineGap: 0.01 };
  }

  // Pass 3: Cluster pieces into visual horizontal lines by baselineY
  pieces.sort((a, b) => a.baselineY - b.baselineY || a.x0 - b.x0);
  const rawLines: Array<{
    baselineY: number;
    baselineSum: number;
    fontHNorm: number;
    pieces: RawPiece[];
  }> = [];

  for (let i = 0; i < pieces.length; i += 1) {
    const p = pieces[i];
    let targetLine: (typeof rawLines)[number] | null = null;
    for (let j = rawLines.length - 1; j >= 0; j -= 1) {
      const candidate = rawLines[j];
      const tol = Math.max(p.fontHNorm, candidate.fontHNorm) * 0.46;
      if (Math.abs(p.baselineY - candidate.baselineY) <= tol) {
        targetLine = candidate;
        break;
      }
      if (p.baselineY - candidate.baselineY > tol * 2) break;
    }
    if (targetLine) {
      targetLine.pieces.push(p);
      targetLine.baselineSum += p.baselineY;
      targetLine.baselineY = targetLine.baselineSum / targetLine.pieces.length;
      targetLine.fontHNorm = Math.max(targetLine.fontHNorm, p.fontHNorm);
    } else {
      rawLines.push({
        baselineY: p.baselineY,
        baselineSum: p.baselineY,
        fontHNorm: p.fontHNorm,
        pieces: [p],
      });
    }
  }

  rawLines.sort((a, b) => a.baselineY - b.baselineY);

  // Pass 4: Sort left-to-right within each line, merge kerning/punctuation fragments for normal words,
  // and compute uniform vertical bounds & adaptive intra-line merge gap.
  const words: PageWordBox[] = [];
  const lines: PageTextLine[] = [];
  let lineHeightSum = 0;

  for (let li = 0; li < rawLines.length; li += 1) {
    const rl = rawLines[li];
    rl.pieces.sort((a, b) => a.x0 - b.x0);
    const lineWords: PageWordBox[] = [];

    for (let pi = 0; pi < rl.pieces.length; pi += 1) {
      const p = rl.pieces[pi];
      const prev = lineWords.length > 0 ? lineWords[lineWords.length - 1] : null;
      if (prev && !prev.isCustom && !p.isCustom) {
        const gap = p.x0 - prev.x1;
        const emUnit = Math.max(prev.fontWUnit, p.fontWUnit);
        const isAttachPunct = /^[,.;:!?)}\]”’»]+$/.test(p.text);
        const isOpenPunct = /^[({[“‘«]+$/.test(prev.text);
        const shouldGlue =
          (prev.touchedEnd && p.touchedStart && gap <= emUnit * 0.18) ||
          (isAttachPunct && gap <= emUnit * 0.28) ||
          (isOpenPunct && gap <= emUnit * 0.24);

        if (shouldGlue) {
          prev.text += p.text;
          prev.x1 = Math.max(prev.x1, p.x1);
          prev.y0 = Math.min(prev.y0, p.y0);
          prev.y1 = Math.max(prev.y1, p.y1);
          prev.fontWUnit = Math.max(prev.fontWUnit, p.fontWUnit);
          prev.touchedEnd = p.touchedEnd;
          continue;
        }
      }

      lineWords.push({
        idx: 0,
        lineIndex: li,
        text: p.text,
        x0: p.x0,
        x1: p.x1,
        y0: p.y0,
        y1: p.y1,
        fontWUnit: p.fontWUnit,
        touchedEnd: p.touchedEnd,
        isCustom: p.isCustom,
      });
    }

    if (lineWords.length === 0) continue;

    const lineIndex = lines.length;
    let minX = 1;
    let maxX = 0;
    const y0List: number[] = [];
    const y1List: number[] = [];
    const positiveGaps: number[] = [];
    let maxFontWUnit = 0;

    for (let wi = 0; wi < lineWords.length; wi += 1) {
      const w = lineWords[wi];
      w.idx = words.length;
      w.lineIndex = lineIndex;
      minX = Math.min(minX, w.x0);
      maxX = Math.max(maxX, w.x1);
      y0List.push(w.y0);
      y1List.push(w.y1);
      maxFontWUnit = Math.max(maxFontWUnit, w.fontWUnit);
      if (wi > 0) {
        const g = w.x0 - lineWords[wi - 1].x1;
        if (g > 0.002) positiveGaps.push(g);
      }
      words.push(w);
    }

    // Use median vertical envelope so inline small-caps, subscripts, or drop-caps never make a line look crooked
    const lineY0 = medianOf(y0List);
    const lineY1 = Math.max(lineY0 + 0.006, medianOf(y1List));
    const medGap = positiveGaps.length > 0 ? medianOf(positiveGaps) : maxFontWUnit * 0.45;
    // Allow merging across normal & wide-justified word spaces while preserving real column/table gutters
    const maxMergeGap = Math.max(0.14, Math.min(0.24, Math.max(medGap * 3.0, maxFontWUnit * 5.2)));

    lineHeightSum += lineY1 - lineY0;
    lines.push({
      lineIndex,
      y0: lineY0,
      y1: lineY1,
      centerY: (lineY0 + lineY1) * 0.5,
      minX,
      maxX,
      maxMergeGap,
      words: lineWords,
    });
  }

  const avgLineH = lines.length > 0 ? Math.max(0.014, lineHeightSum / lines.length) : 0.022;

  // Prevent tightly-leaded fonts (where ascent + descent >= line-height) from creating overlapping
  // double-alpha highlight seams between consecutive lines.
  const minSeamHalfGap = 0.0004;
  for (let i = 1; i < lines.length; i += 1) {
    const prev = lines[i - 1];
    const curr = lines[i];
    if (prev.y1 + minSeamHalfGap * 2 > curr.y0) {
      const mid = (prev.y1 + curr.y0) * 0.5;
      if (mid - minSeamHalfGap > prev.y0 + 0.006 && mid + minSeamHalfGap < curr.y1 - 0.006) {
        prev.y1 = mid - minSeamHalfGap;
        prev.centerY = (prev.y0 + prev.y1) * 0.5;
        curr.y0 = mid + minSeamHalfGap;
        curr.centerY = (curr.y0 + curr.y1) * 0.5;
      }
    }
  }

  const lineGaps: number[] = [];
  for (let i = 1; i < lines.length; i += 1) {
    const gap = lines[i].y0 - lines[i - 1].y1;
    if (gap >= 0 && gap < avgLineH * 2.5) {
      lineGaps.push(gap);
    }
  }
  const avgLineGap = lineGaps.length > 0 ? medianOf(lineGaps) : avgLineH * 0.25;

  return { words, lines, avgLineH, avgLineGap };
}

function findLineAtPoint(
  ny: number,
  lines: PageTextLine[],
  bias: 'nearest' | 'above' | 'below'
): { lineIdx: number; distY: number } {
  let directBest = -1;
  let directCenterDist = Infinity;
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    if (ny >= ln.y0 && ny <= ln.y1) {
      const d = Math.abs(ny - ln.centerY);
      if (d < directCenterDist) {
        directCenterDist = d;
        directBest = i;
      }
    }
  }
  if (directBest !== -1) {
    return { lineIdx: directBest, distY: 0 };
  }

  if (bias === 'below') {
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].y0 >= ny) {
        return { lineIdx: i, distY: lines[i].y0 - ny };
      }
    }
    const last = lines.length - 1;
    return { lineIdx: last, distY: Math.max(0, ny - lines[last].y1) };
  }
  if (bias === 'above') {
    for (let i = lines.length - 1; i >= 0; i -= 1) {
      if (lines[i].y1 <= ny) {
        return { lineIdx: i, distY: ny - lines[i].y1 };
      }
    }
    return { lineIdx: 0, distY: Math.max(0, lines[0].y0 - ny) };
  }

  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    const d = ny < ln.y0 ? ln.y0 - ny : ny > ln.y1 ? ny - ln.y1 : 0;
    if (d < bestDist) {
      bestDist = d;
      best = i;
    }
  }
  return { lineIdx: best, distY: bestDist };
}

function findWordOnLine(line: PageTextLine, nx: number, isStart: boolean): number {
  const ws = line.words;
  if (ws.length === 0) return -1;
  if (nx <= ws[0].x0) return ws[0].idx;
  if (nx >= ws[ws.length - 1].x1) return ws[ws.length - 1].idx;

  for (let i = 0; i < ws.length; i += 1) {
    const w = ws[i];
    if (nx >= w.x0 && nx <= w.x1) {
      return w.idx;
    }
    if (i + 1 < ws.length && nx > w.x1 && nx < ws[i + 1].x0) {
      return isStart ? ws[i + 1].idx : w.idx;
    }
  }
  return ws[ws.length - 1].idx;
}

function mergeWordsToLineRects(
  selectedWords: PageWordBox[],
  lines: PageTextLine[],
  avgLineGap: number
): PdfHighlightRect[] {
  if (!selectedWords || selectedWords.length === 0) return [];

  const padX = 0.0025;
  const padY = avgLineGap <= 0.0015 ? 0 : Math.max(0.0004, Math.min(0.0018, avgLineGap * 0.25));

  interface RectGroup {
    lineIndex: number;
    lastWordIdx: number;
    x0: number;
    x1: number;
    y0: number;
    y1: number;
  }

  const groups: RectGroup[] = [];
  let group: RectGroup | null = null;

  for (let i = 0; i < selectedWords.length; i += 1) {
    const w = selectedWords[i];
    const lineMeta = lines[w.lineIndex];
    const mergeLimit = lineMeta ? lineMeta.maxMergeGap : 0.16;
    const targetY0 = lineMeta ? lineMeta.y0 : w.y0;
    const targetY1 = lineMeta ? lineMeta.y1 : w.y1;

    if (
      group &&
      group.lineIndex === w.lineIndex &&
      w.idx === group.lastWordIdx + 1 &&
      w.x0 - group.x1 <= mergeLimit
    ) {
      group.lastWordIdx = w.idx;
      group.x0 = Math.min(group.x0, w.x0);
      group.x1 = Math.max(group.x1, w.x1);
      group.y0 = Math.min(group.y0, targetY0);
      group.y1 = Math.max(group.y1, targetY1);
    } else {
      if (group) groups.push(group);
      group = {
        lineIndex: w.lineIndex,
        lastWordIdx: w.idx,
        x0: w.x0,
        x1: w.x1,
        y0: targetY0,
        y1: targetY1,
      };
    }
  }
  if (group) groups.push(group);

  return groups.map((g) => {
    const x = Math.max(0, g.x0 - padX);
    const y = Math.max(0, g.y0 - padY);
    const x2 = Math.min(1, g.x1 + padX);
    const y2 = Math.min(1, g.y1 + padY);
    return {
      x,
      y,
      w: Math.max(0.006, x2 - x),
      h: Math.max(0.01, y2 - y),
    };
  });
}

function isWordCoveredByHighlightRects(
  w: PageWordBox,
  lineY0: number,
  lineY1: number,
  existingRects?: PdfHighlightRect[] | null
): boolean {
  if (!existingRects || existingRects.length === 0) return false;
  const wy0 = lineY0;
  const wy1 = lineY1;
  const wh = Math.max(0.004, wy1 - wy0);
  const ww = Math.max(0.0015, w.x1 - w.x0);

  for (let i = 0; i < existingRects.length; i += 1) {
    const er = existingRects[i];
    if (!er || er.w <= 0 || er.h <= 0) continue;
    const erY0 = er.y;
    const erY1 = er.y + er.h;
    const yOverlap = Math.min(wy1, erY1) - Math.max(wy0, erY0);
    if (yOverlap <= Math.min(wh, er.h) * 0.3) continue;

    const erX0 = er.x;
    const erX1 = er.x + er.w;
    const xOverlap = Math.min(w.x1, erX1) - Math.max(w.x0, erX0);
    if (xOverlap > ww * 0.35) {
      return true;
    }
  }
  return false;
}

/**
 * Geometrically subtracts any existing highlight rectangles on the same line band from candidate
 * rectangles, guaranteeing zero double-layered highlight overlap regardless of color.
 */
export function subtractOverlappingPdfRects(
  candidateRects: PdfHighlightRect[],
  existingRects?: PdfHighlightRect[] | null
): PdfHighlightRect[] {
  if (!Array.isArray(candidateRects) || candidateRects.length === 0) return [];
  if (!Array.isArray(existingRects) || existingRects.length === 0) {
    return candidateRects;
  }

  const seamGap = 0.0004;
  const minPieceWidth = 0.004;
  const result: PdfHighlightRect[] = [];

  for (let ci = 0; ci < candidateRects.length; ci += 1) {
    const c = candidateRects[ci];
    if (!c || c.w <= 0 || c.h <= 0) continue;
    const cy0 = c.y;
    const cy1 = c.y + c.h;

    let segments: Array<[number, number]> = [[c.x, c.x + c.w]];

    for (let ei = 0; ei < existingRects.length && segments.length > 0; ei += 1) {
      const e = existingRects[ei];
      if (!e || e.w <= 0 || e.h <= 0) continue;
      const ey0 = e.y;
      const ey1 = e.y + e.h;
      const yOverlap = Math.min(cy1, ey1) - Math.max(cy0, ey0);
      if (yOverlap <= Math.min(c.h, e.h) * 0.3) continue;

      const cutStart = Math.max(0, e.x - seamGap);
      const cutEnd = Math.min(1, e.x + e.w + seamGap);
      const nextSegments: Array<[number, number]> = [];

      for (let si = 0; si < segments.length; si += 1) {
        const [sx0, sx1] = segments[si];
        if (cutEnd <= sx0 || cutStart >= sx1) {
          nextSegments.push([sx0, sx1]);
        } else {
          if (cutStart - sx0 >= minPieceWidth) {
            nextSegments.push([sx0, cutStart]);
          }
          if (sx1 - cutEnd >= minPieceWidth) {
            nextSegments.push([cutEnd, sx1]);
          }
        }
      }
      segments = nextSegments;
    }

    for (let si = 0; si < segments.length; si += 1) {
      const [sx0, sx1] = segments[si];
      const w = sx1 - sx0;
      if (w >= minPieceWidth) {
        result.push({
          x: sx0,
          y: c.y,
          w,
          h: c.h,
        });
      }
    }
  }

  return result;
}

/**
 * Checks whether a half-open character offset range [startOffset, endOffset) overlaps
 * any existing reflow highlight range in the same paragraph.
 */
export function hasReflowOffsetOverlap(
  startOffset: number,
  endOffset: number,
  existingRanges: ReadonlyArray<{ startOffset?: number; endOffset?: number }>
): boolean {
  if (endOffset <= startOffset) return false;
  for (let i = 0; i < existingRanges.length; i += 1) {
    const r = existingRanges[i];
    if (typeof r.startOffset !== 'number' || typeof r.endOffset !== 'number') continue;
    if (r.endOffset <= r.startOffset) continue;
    if (startOffset < r.endOffset && endOffset > r.startOffset) {
      return true;
    }
  }
  return false;
}

/**
 * Resolves a normalized [0..1] touch drag (ox, oy) -> (cx, cy) strictly onto real PDF text.
 * Returns `null` whenever the drag does not touch real text (blank margins, empty space between
 * paragraphs, blank cover/image pages, or column/table voids), or when 100% of the dragged
 * text is already covered by `existingRects`.
 */
export function resolveStrictPdfWordSelection(
  ox: number,
  oy: number,
  cx: number,
  cy: number,
  pageData: PageWordGeometry | null,
  existingRects?: PdfHighlightRect[] | null
): PdfHighlightRect[] | null {
  if (!pageData || !pageData.lines || pageData.lines.length === 0) {
    return null;
  }

  const { lines, avgLineH, avgLineGap } = pageData;
  const avgH = avgLineH || 0.022;
  const maxSnapDistY = Math.max(0.008, avgH * 0.55);
  const tolX = Math.max(0.012, avgH * 0.55);

  const minY = Math.min(oy, cy);
  const maxY = Math.max(oy, cy);
  const minX = Math.min(ox, cx);
  const maxX = Math.max(ox, cx);

  // 1. Strict vertical intersection check: at least one real text line must lie within the drag band
  const touchedLines: PageTextLine[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const ln = lines[i];
    if (ln.y1 + maxSnapDistY >= minY && ln.y0 - maxSnapDistY <= maxY) {
      touchedLines.push(ln);
    }
  }
  if (touchedLines.length === 0) {
    return null;
  }

  const isMultiLineVertical = Math.abs(cy - oy) > avgH * 0.65 && touchedLines.length > 1;

  const startBias: 'nearest' | 'above' | 'below' = isMultiLineVertical
    ? oy <= cy
      ? 'below'
      : 'above'
    : 'nearest';
  const endBias: 'nearest' | 'above' | 'below' = isMultiLineVertical
    ? cy >= oy
      ? 'above'
      : 'below'
    : 'nearest';

  const startHit = findLineAtPoint(oy, lines, startBias);
  const endHit = findLineAtPoint(cy, lines, endBias);

  let sLineIdx = startHit.lineIdx;
  let eLineIdx = endHit.lineIdx;

  if (!isMultiLineVertical) {
    // Single-line horizontal drag: lock strictly to the closest line at midpoint Y and enforce tight vertical hit
    const midHit = findLineAtPoint((oy + cy) * 0.5, lines, 'nearest');
    if (midHit.distY > maxSnapDistY) {
      return null;
    }
    sLineIdx = midHit.lineIdx;
    eLineIdx = midHit.lineIdx;
  }

  const isForward = sLineIdx < eLineIdx || (sLineIdx === eLineIdx && ox <= cx);
  let firstLineIdx = isForward ? sLineIdx : eLineIdx;
  let firstX = isForward ? ox : cx;
  let lastLineIdx = isForward ? eLineIdx : sLineIdx;
  let lastX = isForward ? cx : ox;

  // Clamp line indices strictly to lines actually touched vertically
  const firstTouchedIdx = touchedLines[0].lineIndex;
  const lastTouchedIdx = touchedLines[touchedLines.length - 1].lineIndex;
  firstLineIdx = Math.max(firstLineIdx, firstTouchedIdx);
  lastLineIdx = Math.min(lastLineIdx, lastTouchedIdx);
  if (firstLineIdx > lastLineIdx) {
    return null;
  }

  // 2. Strict horizontal blank-space rejection
  if (firstLineIdx === lastLineIdx) {
    const ln = lines[firstLineIdx];
    if (maxX < ln.minX - tolX || minX > ln.maxX + tolX) {
      return null;
    }
    // Verify at least one real word on this line overlaps the dragged X interval
    const hitsAnyWord = ln.words.some((w) => w.x1 + tolX >= minX && w.x0 - tolX <= maxX);
    if (!hitsAnyWord) {
      return null;
    }
  } else {
    // Multi-line drag: reject drags that stay 100% inside blank left or right margins
    let anyLineHitHorizontally = false;
    for (let li = firstLineIdx; li <= lastLineIdx; li += 1) {
      const ln = lines[li];
      if (maxX >= ln.minX - tolX && minX <= ln.maxX + tolX) {
        anyLineHitHorizontally = true;
        break;
      }
    }
    if (!anyLineHitHorizontally) {
      return null;
    }

    // If drag started in blank space past the end of firstLine, start cleanly on the next line
    if (firstX > lines[firstLineIdx].maxX + tolX && firstLineIdx < lastLineIdx) {
      firstLineIdx += 1;
      firstX = lines[firstLineIdx].minX;
    }
    // If drag ended in blank space before the start of lastLine, end cleanly on the previous line
    if (lastX < lines[lastLineIdx].minX - tolX && lastLineIdx > firstLineIdx) {
      lastLineIdx -= 1;
      lastX = lines[lastLineIdx].maxX;
    }
    if (firstLineIdx > lastLineIdx) {
      return null;
    }
  }

  let startWordIdx = findWordOnLine(lines[firstLineIdx], firstX, true);
  let endWordIdx = findWordOnLine(lines[lastLineIdx], lastX, false);
  if (startWordIdx < 0 || endWordIdx < 0) {
    return null;
  }

  if (startWordIdx > endWordIdx) {
    // Tiny drag inside a single inter-word space on a line that touched text: pick closest word within tolX
    const midX = (firstX + lastX) * 0.5;
    const ws = lines[firstLineIdx].words;
    let closest = ws[0];
    let minD = Infinity;
    for (let i = 0; i < ws.length; i += 1) {
      const w = ws[i];
      const d = midX < w.x0 ? w.x0 - midX : midX > w.x1 ? midX - w.x1 : 0;
      if (d < minD) {
        minD = d;
        closest = w;
      }
    }
    if (minD > tolX) {
      return null;
    }
    startWordIdx = closest.idx;
    endWordIdx = closest.idx;
  }

  const rawSelectedWords = pageData.words.slice(startWordIdx, endWordIdx + 1);
  if (rawSelectedWords.length === 0) {
    return null;
  }

  const hasExisting = Array.isArray(existingRects) && existingRects.length > 0;
  const selectedWords = hasExisting
    ? rawSelectedWords.filter((w) => {
        const lineMeta = lines[w.lineIndex];
        const y0 = lineMeta ? lineMeta.y0 : w.y0;
        const y1 = lineMeta ? lineMeta.y1 : w.y1;
        return !isWordCoveredByHighlightRects(w, y0, y1, existingRects);
      })
    : rawSelectedWords;

  if (selectedWords.length === 0) {
    return null;
  }

  const merged = mergeWordsToLineRects(selectedWords, lines, avgLineGap);
  if (!hasExisting) {
    return merged;
  }
  const clipped = subtractOverlappingPdfRects(merged, existingRects);
  return clipped.length > 0 ? clipped : null;
}

/**
 * Generates the exact WebView inline JS implementation mirroring `buildPageWordGeometry` and
 * `resolveStrictPdfWordSelection` so PdfWebView runs identical, tested geometry math.
 */
export function buildWebViewHighlightGeometryScript(): string {
  return `
      const CUSTOM_GLYPH_CODE_REGEX = /[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F-\\u009F\\uE000-\\uF8FF\\uFFFD]/;
      const ANY_CONTROL_CHAR_REGEX = /[\\u0000-\\u001F\\u007F-\\u009F]/;
      const INVISIBLE_ONLY_REGEX = /^[\\s\\u00A0\\u200B-\\u200D\\uFEFF]+$/;

      function clamp01(v) {
        return v < 0 ? 0 : v > 1 ? 1 : v;
      }

      function medianOf(values) {
        if (!values || values.length === 0) return 0;
        const sorted = values.slice().sort((a, b) => a - b);
        const mid = Math.floor(sorted.length / 2);
        return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) * 0.5;
      }

      function buildPageWordGeometry(items, styles, vp) {
        if (!vp || vp.width <= 0 || vp.height <= 0 || !Array.isArray(items) || items.length === 0) {
          return { words: [], lines: [], avgLineH: 0.022, avgLineGap: 0.01 };
        }

        const safeStyles = styles || {};
        const customFonts = new Set();
        const fontRatioSamples = new Map();

        function measureTextWidth(text, fontH, fontFamily) {
          if (!measureCtx || !text) return 0;
          measureCtx.font = fontH + 'px ' + fontFamily;
          return measureCtx.measureText(text).width || 0;
        }

        // Pass 1: Detect custom-encoded fonts & calibrate empirical natural width ratios for normal fonts
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (!item || typeof item.str !== 'string' || item.str.length === 0) continue;
          const rawStr = item.str;
          const h = typeof item.height === 'number' ? item.height : 0;
          const w = typeof item.width === 'number' ? item.width : 0;
          if (h <= 0 && w <= 0) continue;

          const hasCustomGlyphs =
            CUSTOM_GLYPH_CODE_REGEX.test(rawStr) ||
            (h > 0 && ANY_CONTROL_CHAR_REGEX.test(rawStr));

          if (hasCustomGlyphs && item.fontName) {
            customFonts.add(item.fontName);
            continue;
          }

          if (
            measureCtx &&
            item.fontName &&
            w > 0 &&
            h > 0 &&
            Array.isArray(item.transform) &&
            item.transform.length >= 6 &&
            rawStr.length >= 3 &&
            !/\\s/.test(rawStr)
          ) {
            const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
            const fontH = Math.max(4, Math.hypot(tx[2], tx[3]) || Math.hypot(tx[0], tx[1]) || h);
            const styleObj = safeStyles[item.fontName];
            const fontFamily = (styleObj && styleObj.fontFamily) || 'sans-serif';
            const measured = measureTextWidth(rawStr, fontH, fontFamily);
            if (measured > 1) {
              const ratio = w / measured;
              if (ratio >= 0.55 && ratio <= 1.8) {
                let arr = fontRatioSamples.get(item.fontName);
                if (!arr) {
                  arr = [];
                  fontRatioSamples.set(item.fontName, arr);
                }
                if (arr.length < 24) arr.push(ratio);
              }
            }
          }
        }

        const fontScaleByName = new Map();
        for (const [fontName, samples] of fontRatioSamples.entries()) {
          if (samples.length >= 2 && !customFonts.has(fontName)) {
            fontScaleByName.set(fontName, Math.max(0.7, Math.min(1.45, medianOf(samples))));
          }
        }

        // Pass 2: Project visible items into exact normalized pieces
        const pieces = [];
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          if (!item || typeof item.str !== 'string' || item.str.length === 0) continue;
          if (!Array.isArray(item.transform) || item.transform.length < 6) continue;

          const rawStr = item.str;
          const rawH = typeof item.height === 'number' ? item.height : 0;
          const rawW = typeof item.width === 'number' ? item.width : 0;

          const isCustomItem =
            (Boolean(item.fontName) && customFonts.has(item.fontName)) ||
            CUSTOM_GLYPH_CODE_REGEX.test(rawStr) ||
            (rawH > 0 && ANY_CONTROL_CHAR_REGEX.test(rawStr));

          if (rawH <= 0 && (!rawStr.trim() || INVISIBLE_ONLY_REGEX.test(rawStr))) continue;
          if (!isCustomItem && (!rawStr.trim() || INVISIBLE_ONLY_REGEX.test(rawStr))) continue;
          if (isCustomItem && (rawH <= 0 || rawW <= 0)) continue;

          const tx = pdfjsLib.Util.transform(vp.transform, item.transform);
          const scaleX = Math.hypot(tx[0], tx[1]);
          const scaleY = Math.hypot(tx[2], tx[3]);

          // Exclude steeply rotated/vertical margin watermarks from horizontal reading lines
          if (scaleX > 0 && Math.abs(tx[1]) > Math.abs(tx[0]) * 0.36) continue;
          if (tx[0] < -0.001) continue;

          const x = tx[4];
          const y = tx[5];
          const fontH = Math.max(4, scaleY || rawH || scaleX || 10);
          const styleObj = item.fontName ? safeStyles[item.fontName] : null;
          const fontFamily = (styleObj && styleObj.fontFamily) || 'sans-serif';

          const rawAscent =
            styleObj && typeof styleObj.ascent === 'number' && styleObj.ascent > 0.4 && styleObj.ascent < 1.4
              ? styleObj.ascent
              : 0.88;
          const rawDescent =
            styleObj && typeof styleObj.descent === 'number' && styleObj.descent < 0 && styleObj.descent > -0.6
              ? Math.abs(styleObj.descent)
              : 0.22;
          const effAscent = Math.max(0.76, Math.min(1.06, rawAscent));
          const effDescent = Math.max(0.16, Math.min(0.32, rawDescent));

          const y0 = clamp01((y - fontH * effAscent) / vp.height);
          const y1 = clamp01(Math.max(y0 + 0.004, (y + fontH * effDescent) / vp.height));
          const baselineY = y / vp.height;
          const fontHNorm = fontH / vp.height;
          const fontWUnit = fontH / vp.width;

          if (isCustomItem) {
            const totalChars = rawStr.length;
            const cellCount = rawW <= fontH * 1.45 || totalChars <= 1 ? 1 : totalChars;
            for (let ci = 0; ci < cellCount; ci++) {
              const px0 = clamp01((x + (ci / cellCount) * rawW) / vp.width);
              const px1 = clamp01(Math.max(px0 + 0.0015, (x + ((ci + 1) / cellCount) * rawW) / vp.width));
              pieces.push({
                text: cellCount === 1 ? rawStr : rawStr[ci],
                x0: px0,
                x1: px1,
                y0,
                y1,
                baselineY,
                fontHNorm,
                fontWUnit,
                touchedStart: ci === 0,
                touchedEnd: ci === cellCount - 1,
                isCustom: true,
              });
            }
            continue;
          }

          const measuredFull = measureTextWidth(rawStr, fontH, fontFamily);
          const itemW =
            rawW > 0
              ? rawW
              : measuredFull > 0
                ? measuredFull
                : rawStr.length * fontH * 0.5;
          if (itemW <= 0) continue;

          const tokens = [];
          const tokenRegex = /[^\\s\\u00A0\\u200B-\\u200D\\uFEFF]+/g;
          let m;
          while ((m = tokenRegex.exec(rawStr)) !== null) {
            tokens.push({ text: m[0], start: m.index, end: m.index + m[0].length });
          }
          if (tokens.length === 0) continue;

          let canUseMeasured = Boolean(measureCtx && measuredFull > 0);
          if (canUseMeasured) {
            for (let ti = 0; ti < tokens.length; ti++) {
              if (measureTextWidth(tokens[ti].text, fontH, fontFamily) <= 0) {
                canUseMeasured = false;
                break;
              }
            }
          }

          if (canUseMeasured) {
            let spaceCount = 0;
            for (let ci = 0; ci < rawStr.length; ci++) {
              if (rawStr[ci] === ' ' || rawStr[ci] === '\\u00A0') spaceCount++;
            }
            const fontScale = (item.fontName && fontScaleByName.get(item.fontName)) || 1.0;
            const expectedNaturalW = measuredFull * fontScale;
            const excessW = itemW - expectedNaturalW;
            const useJustifiedModel =
              tokens.length >= 2 &&
              spaceCount >= 1 &&
              excessW > fontH * 0.15 &&
              itemW / Math.max(1, expectedNaturalW) <= 2.4;

            if (useJustifiedModel) {
              const extraPerSpace = excessW / spaceCount;
              let spacesBefore = 0;
              let lastIdx = 0;
              for (let ti = 0; ti < tokens.length; ti++) {
                const tok = tokens[ti];
                for (let ci = lastIdx; ci < tok.start; ci++) {
                  if (rawStr[ci] === ' ' || rawStr[ci] === '\\u00A0') spacesBefore++;
                }
                const prefixNatural = measureTextWidth(rawStr.slice(0, tok.start), fontH, fontFamily) * fontScale;
                const endNatural = measureTextWidth(rawStr.slice(0, tok.end), fontH, fontFamily) * fontScale;
                const tokX0 = x + prefixNatural + spacesBefore * extraPerSpace;
                const tokX1 = x + endNatural + spacesBefore * extraPerSpace;
                const px0 = clamp01(tokX0 / vp.width);
                const px1 = clamp01(Math.max(px0 + 0.002, tokX1 / vp.width));
                pieces.push({
                  text: tok.text,
                  x0: px0,
                  x1: px1,
                  y0,
                  y1,
                  baselineY,
                  fontHNorm,
                  fontWUnit,
                  touchedStart: tok.start === 0,
                  touchedEnd: tok.end === rawStr.length,
                  isCustom: false,
                });
                lastIdx = tok.end;
              }
            } else {
              for (let ti = 0; ti < tokens.length; ti++) {
                const tok = tokens[ti];
                const fracStart = measureTextWidth(rawStr.slice(0, tok.start), fontH, fontFamily) / measuredFull;
                const fracEnd = measureTextWidth(rawStr.slice(0, tok.end), fontH, fontFamily) / measuredFull;
                const px0 = clamp01((x + fracStart * itemW) / vp.width);
                const px1 = clamp01(Math.max(px0 + 0.002, (x + fracEnd * itemW) / vp.width));
                pieces.push({
                  text: tok.text,
                  x0: px0,
                  x1: px1,
                  y0,
                  y1,
                  baselineY,
                  fontHNorm,
                  fontWUnit,
                  touchedStart: tok.start === 0,
                  touchedEnd: tok.end === rawStr.length,
                  isCustom: false,
                });
              }
            }
          } else {
            for (let ti = 0; ti < tokens.length; ti++) {
              const tok = tokens[ti];
              const fracStart = tok.start / rawStr.length;
              const fracEnd = tok.end / rawStr.length;
              const px0 = clamp01((x + fracStart * itemW) / vp.width);
              const px1 = clamp01(Math.max(px0 + 0.002, (x + fracEnd * itemW) / vp.width));
              pieces.push({
                text: tok.text,
                x0: px0,
                x1: px1,
                y0,
                y1,
                baselineY,
                fontHNorm,
                fontWUnit,
                touchedStart: tok.start === 0,
                touchedEnd: tok.end === rawStr.length,
                isCustom: false,
              });
            }
          }
        }

        if (pieces.length === 0) {
          return { words: [], lines: [], avgLineH: 0.022, avgLineGap: 0.01 };
        }

        // Pass 3: Cluster pieces into visual horizontal lines
        pieces.sort((a, b) => a.baselineY - b.baselineY || a.x0 - b.x0);
        const rawLines = [];
        for (let i = 0; i < pieces.length; i++) {
          const p = pieces[i];
          let targetLine = null;
          for (let j = rawLines.length - 1; j >= 0; j--) {
            const candidate = rawLines[j];
            const tol = Math.max(p.fontHNorm, candidate.fontHNorm) * 0.46;
            if (Math.abs(p.baselineY - candidate.baselineY) <= tol) {
              targetLine = candidate;
              break;
            }
            if (p.baselineY - candidate.baselineY > tol * 2) break;
          }
          if (targetLine) {
            targetLine.pieces.push(p);
            targetLine.baselineSum += p.baselineY;
            targetLine.baselineY = targetLine.baselineSum / targetLine.pieces.length;
            targetLine.fontHNorm = Math.max(targetLine.fontHNorm, p.fontHNorm);
          } else {
            rawLines.push({
              baselineY: p.baselineY,
              baselineSum: p.baselineY,
              fontHNorm: p.fontHNorm,
              pieces: [p],
            });
          }
        }

        rawLines.sort((a, b) => a.baselineY - b.baselineY);

        // Pass 4: Build words and uniform lines
        const words = [];
        const lines = [];
        let lineHeightSum = 0;

        for (let li = 0; li < rawLines.length; li++) {
          const rl = rawLines[li];
          rl.pieces.sort((a, b) => a.x0 - b.x0);
          const lineWords = [];

          for (let pi = 0; pi < rl.pieces.length; pi++) {
            const p = rl.pieces[pi];
            const prev = lineWords.length > 0 ? lineWords[lineWords.length - 1] : null;
            if (prev && !prev.isCustom && !p.isCustom) {
              const gap = p.x0 - prev.x1;
              const emUnit = Math.max(prev.fontWUnit, p.fontWUnit);
              const isAttachPunct = /^[,.;:!?)}\\]”’»]+$/.test(p.text);
              const isOpenPunct = /^[({\\["“‘«]+$/.test(prev.text);
              const shouldGlue =
                (prev.touchedEnd && p.touchedStart && gap <= emUnit * 0.18) ||
                (isAttachPunct && gap <= emUnit * 0.28) ||
                (isOpenPunct && gap <= emUnit * 0.24);

              if (shouldGlue) {
                prev.text += p.text;
                prev.x1 = Math.max(prev.x1, p.x1);
                prev.y0 = Math.min(prev.y0, p.y0);
                prev.y1 = Math.max(prev.y1, p.y1);
                prev.fontWUnit = Math.max(prev.fontWUnit, p.fontWUnit);
                prev.touchedEnd = p.touchedEnd;
                continue;
              }
            }

            lineWords.push({
              idx: 0,
              lineIndex: li,
              text: p.text,
              x0: p.x0,
              x1: p.x1,
              y0: p.y0,
              y1: p.y1,
              fontWUnit: p.fontWUnit,
              touchedEnd: p.touchedEnd,
              isCustom: p.isCustom,
            });
          }

          if (lineWords.length === 0) continue;

          const lineIndex = lines.length;
          let minX = 1;
          let maxX = 0;
          const y0List = [];
          const y1List = [];
          const positiveGaps = [];
          let maxFontWUnit = 0;

          for (let wi = 0; wi < lineWords.length; wi++) {
            const w = lineWords[wi];
            w.idx = words.length;
            w.lineIndex = lineIndex;
            minX = Math.min(minX, w.x0);
            maxX = Math.max(maxX, w.x1);
            y0List.push(w.y0);
            y1List.push(w.y1);
            maxFontWUnit = Math.max(maxFontWUnit, w.fontWUnit);
            if (wi > 0) {
              const g = w.x0 - lineWords[wi - 1].x1;
              if (g > 0.002) positiveGaps.push(g);
            }
            words.push(w);
          }

          const lineY0 = medianOf(y0List);
          const lineY1 = Math.max(lineY0 + 0.006, medianOf(y1List));
          const medGap = positiveGaps.length > 0 ? medianOf(positiveGaps) : maxFontWUnit * 0.45;
          const maxMergeGap = Math.max(0.14, Math.min(0.24, Math.max(medGap * 3.0, maxFontWUnit * 5.2)));

          lineHeightSum += lineY1 - lineY0;
          lines.push({
            lineIndex,
            y0: lineY0,
            y1: lineY1,
            centerY: (lineY0 + lineY1) * 0.5,
            minX,
            maxX,
            maxMergeGap,
            words: lineWords,
          });
        }

        const avgLineH = lines.length > 0 ? Math.max(0.014, lineHeightSum / lines.length) : 0.022;
        const minSeamHalfGap = 0.0004;
        for (let i = 1; i < lines.length; i++) {
          const prev = lines[i - 1];
          const curr = lines[i];
          if (prev.y1 + minSeamHalfGap * 2 > curr.y0) {
            const mid = (prev.y1 + curr.y0) * 0.5;
            if (mid - minSeamHalfGap > prev.y0 + 0.006 && mid + minSeamHalfGap < curr.y1 - 0.006) {
              prev.y1 = mid - minSeamHalfGap;
              prev.centerY = (prev.y0 + prev.y1) * 0.5;
              curr.y0 = mid + minSeamHalfGap;
              curr.centerY = (curr.y0 + curr.y1) * 0.5;
            }
          }
        }
        const lineGaps = [];
        for (let i = 1; i < lines.length; i++) {
          const gap = lines[i].y0 - lines[i - 1].y1;
          if (gap >= 0 && gap < avgLineH * 2.5) lineGaps.push(gap);
        }
        const avgLineGap = lineGaps.length > 0 ? medianOf(lineGaps) : avgLineH * 0.25;

        return { words, lines, avgLineH, avgLineGap };
      }

      function findLineAtPoint(ny, lines, bias) {
        let directBest = -1;
        let directCenterDist = Infinity;
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i];
          if (ny >= ln.y0 && ny <= ln.y1) {
            const d = Math.abs(ny - ln.centerY);
            if (d < directCenterDist) {
              directCenterDist = d;
              directBest = i;
            }
          }
        }
        if (directBest !== -1) return { lineIdx: directBest, distY: 0 };

        if (bias === 'below') {
          for (let i = 0; i < lines.length; i++) {
            if (lines[i].y0 >= ny) return { lineIdx: i, distY: lines[i].y0 - ny };
          }
          const last = lines.length - 1;
          return { lineIdx: last, distY: Math.max(0, ny - lines[last].y1) };
        }
        if (bias === 'above') {
          for (let i = lines.length - 1; i >= 0; i--) {
            if (lines[i].y1 <= ny) return { lineIdx: i, distY: ny - lines[i].y1 };
          }
          return { lineIdx: 0, distY: Math.max(0, lines[0].y0 - ny) };
        }

        let best = 0;
        let bestDist = Infinity;
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i];
          const d = ny < ln.y0 ? ln.y0 - ny : ny > ln.y1 ? ny - ln.y1 : 0;
          if (d < bestDist) {
            bestDist = d;
            best = i;
          }
        }
        return { lineIdx: best, distY: bestDist };
      }

      function findWordOnLine(line, nx, isStart) {
        const ws = line.words;
        if (ws.length === 0) return -1;
        if (nx <= ws[0].x0) return ws[0].idx;
        if (nx >= ws[ws.length - 1].x1) return ws[ws.length - 1].idx;

        for (let i = 0; i < ws.length; i++) {
          const w = ws[i];
          if (nx >= w.x0 && nx <= w.x1) return w.idx;
          if (i + 1 < ws.length && nx > w.x1 && nx < ws[i + 1].x0) {
            return isStart ? ws[i + 1].idx : w.idx;
          }
        }
        return ws[ws.length - 1].idx;
      }

      function mergeWordsToLineRects(selectedWords, lines, avgLineGap) {
        if (!selectedWords || selectedWords.length === 0) return [];
        const padX = 0.0025;
        const padY = (avgLineGap || 0) <= 0.0015 ? 0 : Math.max(0.0004, Math.min(0.0018, avgLineGap * 0.25));
        const rects = [];
        let group = null;

        for (let i = 0; i < selectedWords.length; i++) {
          const w = selectedWords[i];
          const lineMeta = lines[w.lineIndex];
          const mergeLimit = lineMeta ? lineMeta.maxMergeGap : 0.16;
          const targetY0 = lineMeta ? lineMeta.y0 : w.y0;
          const targetY1 = lineMeta ? lineMeta.y1 : w.y1;

          if (
            group &&
            group.lineIndex === w.lineIndex &&
            w.idx === group.lastWordIdx + 1 &&
            w.x0 - group.x1 <= mergeLimit
          ) {
            group.lastWordIdx = w.idx;
            group.x0 = Math.min(group.x0, w.x0);
            group.x1 = Math.max(group.x1, w.x1);
            group.y0 = Math.min(group.y0, targetY0);
            group.y1 = Math.max(group.y1, targetY1);
          } else {
            if (group) rects.push(group);
            group = {
              lineIndex: w.lineIndex,
              lastWordIdx: w.idx,
              x0: w.x0,
              x1: w.x1,
              y0: targetY0,
              y1: targetY1,
            };
          }
        }
        if (group) rects.push(group);

        return rects.map((g) => {
          const x = Math.max(0, g.x0 - padX);
          const y = Math.max(0, g.y0 - padY);
          const x2 = Math.min(1, g.x1 + padX);
          const y2 = Math.min(1, g.y1 + padY);
          return {
            x,
            y,
            w: Math.max(0.006, x2 - x),
            h: Math.max(0.01, y2 - y),
          };
        });
      }

      function isWordCoveredByHighlightRects(w, lineY0, lineY1, existingRects) {
        if (!existingRects || existingRects.length === 0) return false;
        const wh = Math.max(0.004, lineY1 - lineY0);
        const ww = Math.max(0.0015, w.x1 - w.x0);
        for (let i = 0; i < existingRects.length; i++) {
          const er = existingRects[i];
          if (!er || er.w <= 0 || er.h <= 0) continue;
          const erY0 = er.y;
          const erY1 = er.y + er.h;
          const yOverlap = Math.min(lineY1, erY1) - Math.max(lineY0, erY0);
          if (yOverlap <= Math.min(wh, er.h) * 0.3) continue;
          const erX0 = er.x;
          const erX1 = er.x + er.w;
          const xOverlap = Math.min(w.x1, erX1) - Math.max(w.x0, erX0);
          if (xOverlap > ww * 0.35) return true;
        }
        return false;
      }

      function subtractOverlappingPdfRects(candidateRects, existingRects) {
        if (!Array.isArray(candidateRects) || candidateRects.length === 0) return [];
        if (!Array.isArray(existingRects) || existingRects.length === 0) return candidateRects;
        const seamGap = 0.0004;
        const minPieceWidth = 0.004;
        const result = [];

        for (let ci = 0; ci < candidateRects.length; ci++) {
          const c = candidateRects[ci];
          if (!c || c.w <= 0 || c.h <= 0) continue;
          const cy0 = c.y;
          const cy1 = c.y + c.h;
          let segments = [[c.x, c.x + c.w]];

          for (let ei = 0; ei < existingRects.length && segments.length > 0; ei++) {
            const e = existingRects[ei];
            if (!e || e.w <= 0 || e.h <= 0) continue;
            const ey0 = e.y;
            const ey1 = e.y + e.h;
            const yOverlap = Math.min(cy1, ey1) - Math.max(cy0, ey0);
            if (yOverlap <= Math.min(c.h, e.h) * 0.3) continue;

            const cutStart = Math.max(0, e.x - seamGap);
            const cutEnd = Math.min(1, e.x + e.w + seamGap);
            const nextSegments = [];
            for (let si = 0; si < segments.length; si++) {
              const sx0 = segments[si][0];
              const sx1 = segments[si][1];
              if (cutEnd <= sx0 || cutStart >= sx1) {
                nextSegments.push([sx0, sx1]);
              } else {
                if (cutStart - sx0 >= minPieceWidth) nextSegments.push([sx0, cutStart]);
                if (sx1 - cutEnd >= minPieceWidth) nextSegments.push([cutEnd, sx1]);
              }
            }
            segments = nextSegments;
          }

          for (let si = 0; si < segments.length; si++) {
            const sx0 = segments[si][0];
            const sx1 = segments[si][1];
            const w = sx1 - sx0;
            if (w >= minPieceWidth) {
              result.push({ x: sx0, y: c.y, w, h: c.h });
            }
          }
        }
        return result;
      }

      function resolveWordSelection(ox, oy, cx, cy, pageData, existingRects) {
        if (!pageData || !pageData.lines || pageData.lines.length === 0) {
          return null;
        }
        const lines = pageData.lines;
        const avgH = pageData.avgLineH || 0.022;
        const avgLineGap = pageData.avgLineGap || 0.008;
        const maxSnapDistY = Math.max(0.008, avgH * 0.55);
        const tolX = Math.max(0.012, avgH * 0.55);

        const minY = Math.min(oy, cy);
        const maxY = Math.max(oy, cy);
        const minX = Math.min(ox, cx);
        const maxX = Math.max(ox, cx);

        // Strict vertical check: drag must actually intersect at least one text line band
        const touchedLines = [];
        for (let i = 0; i < lines.length; i++) {
          const ln = lines[i];
          if (ln.y1 + maxSnapDistY >= minY && ln.y0 - maxSnapDistY <= maxY) {
            touchedLines.push(ln);
          }
        }
        if (touchedLines.length === 0) return null;

        const isMultiLineVertical = Math.abs(cy - oy) > avgH * 0.65 && touchedLines.length > 1;
        const startBias = isMultiLineVertical ? (oy <= cy ? 'below' : 'above') : 'nearest';
        const endBias = isMultiLineVertical ? (cy >= oy ? 'above' : 'below') : 'nearest';

        const startHit = findLineAtPoint(oy, lines, startBias);
        const endHit = findLineAtPoint(cy, lines, endBias);

        let sLineIdx = startHit.lineIdx;
        let eLineIdx = endHit.lineIdx;
        if (!isMultiLineVertical) {
          const midHit = findLineAtPoint((oy + cy) * 0.5, lines, 'nearest');
          if (midHit.distY > maxSnapDistY) return null;
          sLineIdx = midHit.lineIdx;
          eLineIdx = midHit.lineIdx;
        }

        const isForward = sLineIdx < eLineIdx || (sLineIdx === eLineIdx && ox <= cx);
        let firstLineIdx = isForward ? sLineIdx : eLineIdx;
        let firstX = isForward ? ox : cx;
        let lastLineIdx = isForward ? eLineIdx : sLineIdx;
        let lastX = isForward ? cx : ox;

        const firstTouchedIdx = touchedLines[0].lineIndex;
        const lastTouchedIdx = touchedLines[touchedLines.length - 1].lineIndex;
        firstLineIdx = Math.max(firstLineIdx, firstTouchedIdx);
        lastLineIdx = Math.min(lastLineIdx, lastTouchedIdx);
        if (firstLineIdx > lastLineIdx) return null;

        if (firstLineIdx === lastLineIdx) {
          const ln = lines[firstLineIdx];
          if (maxX < ln.minX - tolX || minX > ln.maxX + tolX) return null;
          const hitsAnyWord = ln.words.some((w) => w.x1 + tolX >= minX && w.x0 - tolX <= maxX);
          if (!hitsAnyWord) return null;
        } else {
          let anyLineHitHorizontally = false;
          for (let li = firstLineIdx; li <= lastLineIdx; li++) {
            const ln = lines[li];
            if (maxX >= ln.minX - tolX && minX <= ln.maxX + tolX) {
              anyLineHitHorizontally = true;
              break;
            }
          }
          if (!anyLineHitHorizontally) return null;

          if (firstX > lines[firstLineIdx].maxX + tolX && firstLineIdx < lastLineIdx) {
            firstLineIdx += 1;
            firstX = lines[firstLineIdx].minX;
          }
          if (lastX < lines[lastLineIdx].minX - tolX && lastLineIdx > firstLineIdx) {
            lastLineIdx -= 1;
            lastX = lines[lastLineIdx].maxX;
          }
          if (firstLineIdx > lastLineIdx) return null;
        }

        let startWordIdx = findWordOnLine(lines[firstLineIdx], firstX, true);
        let endWordIdx = findWordOnLine(lines[lastLineIdx], lastX, false);
        if (startWordIdx < 0 || endWordIdx < 0) return null;

        if (startWordIdx > endWordIdx) {
          const midX = (firstX + lastX) * 0.5;
          const ws = lines[firstLineIdx].words;
          let closest = ws[0];
          let minD = Infinity;
          for (let i = 0; i < ws.length; i++) {
            const w = ws[i];
            const d = midX < w.x0 ? w.x0 - midX : midX > w.x1 ? midX - w.x1 : 0;
            if (d < minD) {
              minD = d;
              closest = w;
            }
          }
          if (minD > tolX) return null;
          startWordIdx = closest.idx;
          endWordIdx = closest.idx;
        }

        const rawSelectedWords = pageData.words.slice(startWordIdx, endWordIdx + 1);
        if (rawSelectedWords.length === 0) return null;

        const hasExisting = Array.isArray(existingRects) && existingRects.length > 0;
        const selectedWords = hasExisting
          ? rawSelectedWords.filter((w) => {
              const lineMeta = lines[w.lineIndex];
              const y0 = lineMeta ? lineMeta.y0 : w.y0;
              const y1 = lineMeta ? lineMeta.y1 : w.y1;
              return !isWordCoveredByHighlightRects(w, y0, y1, existingRects);
            })
          : rawSelectedWords;

        if (selectedWords.length === 0) return null;

        const merged = mergeWordsToLineRects(selectedWords, lines, avgLineGap);
        if (!hasExisting) return merged;
        const clipped = subtractOverlappingPdfRects(merged, existingRects);
        return clipped.length > 0 ? clipped : null;
      }
  `;
}


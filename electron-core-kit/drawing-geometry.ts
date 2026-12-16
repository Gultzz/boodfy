import type {
  BookDrawingStroke,
  DrawingColor,
  DrawingWidthPreset,
  ReadingThemeMode,
} from './types';

export const DRAWING_COLOR_ORDER: DrawingColor[] = [
  'ink',
  'indigo',
  'rose',
  'emerald',
  'amber',
];

export const DRAWING_WIDTH_ORDER: DrawingWidthPreset[] = [
  'thin',
  'medium',
  'thick',
];

/**
 * Curated ink palette calibrated for legibility across Original paper, warm Sepia,
 * and Dark reading surfaces. `'ink'` adapts automatically like real fountain-pen ink / chalk.
 */
export const DRAWING_COLOR_SWATCHES: Record<
  DrawingColor,
  { original: string; sepia: string; dark: string; previewLight: string; previewDark: string }
> = {
  ink: {
    original: '#18181b',
    sepia: '#3b2d1f',
    dark: '#f4f4f5',
    previewLight: '#18181b',
    previewDark: '#f4f4f5',
  },
  indigo: {
    original: '#4f46e5',
    sepia: '#4338ca',
    dark: '#818cf8',
    previewLight: '#4f46e5',
    previewDark: '#818cf8',
  },
  rose: {
    original: '#e11d48',
    sepia: '#be123c',
    dark: '#fb7185',
    previewLight: '#e11d48',
    previewDark: '#fb7185',
  },
  emerald: {
    original: '#059669',
    sepia: '#047857',
    dark: '#34d399',
    previewLight: '#059669',
    previewDark: '#34d399',
  },
  amber: {
    original: '#d97706',
    sepia: '#b45309',
    dark: '#fbbf24',
    previewLight: '#d97706',
    previewDark: '#fbbf24',
  },
};

export const DRAWING_WIDTH_VALUES: Record<
  'pen' | 'marker',
  Record<DrawingWidthPreset, number>
> = {
  pen: {
    thin: 2.0,
    medium: 3.5,
    thick: 6.0,
  },
  marker: {
    thin: 11,
    medium: 17,
    thick: 24,
  },
};

export function resolveDrawingColorHex(
  color: DrawingColor,
  readingTheme: ReadingThemeMode
): string {
  const swatch = DRAWING_COLOR_SWATCHES[color] ?? DRAWING_COLOR_SWATCHES.ink;
  if (readingTheme === 'dark') return swatch.dark;
  if (readingTheme === 'sepia') return swatch.sepia;
  return swatch.original;
}

export function getDrawingStrokeOpacity(tool: 'pen' | 'marker'): number {
  return tool === 'marker' ? 0.34 : 0.96;
}

export function resolveStrokeWidth(
  tool: 'pen' | 'marker',
  preset: DrawingWidthPreset
): number {
  return DRAWING_WIDTH_VALUES[tool][preset] ?? DRAWING_WIDTH_VALUES.pen.medium;
}

/** Scales reference width (calibrated to 360dp page width) cleanly to the actual canvas width. */
export function scaleStrokeWidthForCanvas(
  baseWidth: number,
  canvasWidth: number
): number {
  if (!Number.isFinite(baseWidth) || baseWidth <= 0) return 2.5;
  const factor = Math.max(0.65, Math.min(2.5, canvasWidth / 360));
  return Math.round(baseWidth * factor * 100) / 100;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function round4(v: number): number {
  return Math.round(v * 10000) / 10000;
}

/**
 * Clamps, rounds (4 decimals), and decimates raw normalized `[x, y]` stroke samples
 * so persisted JSON stays tiny (~65% smaller) while preserving smooth corners & taps.
 */
export function decimateNormalizedPoints(
  rawPoints: Array<[number, number]>,
  minDistance = 0.0022,
  maxPoints = 900
): Array<[number, number]> {
  if (!Array.isArray(rawPoints) || rawPoints.length === 0) return [];

  const first: [number, number] = [
    round4(clamp01(rawPoints[0][0])),
    round4(clamp01(rawPoints[0][1])),
  ];
  if (rawPoints.length === 1) return [first];

  const out: Array<[number, number]> = [first];
  const minDistSq = minDistance * minDistance;
  let lastX = first[0];
  let lastY = first[1];

  for (let i = 1; i < rawPoints.length - 1; i += 1) {
    const pt = rawPoints[i];
    if (!pt || pt.length < 2) continue;
    const x = round4(clamp01(pt[0]));
    const y = round4(clamp01(pt[1]));
    const dx = x - lastX;
    const dy = y - lastY;
    if (dx * dx + dy * dy >= minDistSq) {
      out.push([x, y]);
      lastX = x;
      lastY = y;
      if (out.length >= maxPoints - 1) break;
    }
  }

  const lastRaw = rawPoints[rawPoints.length - 1];
  if (lastRaw && lastRaw.length >= 2) {
    const lx = round4(clamp01(lastRaw[0]));
    const ly = round4(clamp01(lastRaw[1]));
    if (lx !== lastX || ly !== lastY || out.length === 1) {
      out.push([lx, ly]);
    }
  }

  return out;
}

/**
 * Converts normalized `[0..1]` stroke points into a smooth quadratic Bézier SVG path
 * using midpoint interpolation (silky ink curves without heavy cubic solvers).
 */
export function buildSmoothSvgPath(
  points: Array<[number, number]>,
  canvasWidth: number,
  canvasHeight: number
): string {
  if (!Array.isArray(points) || points.length === 0) return '';
  if (canvasWidth <= 0 || canvasHeight <= 0) return '';

  const px = (nx: number) => Math.round(nx * canvasWidth * 10) / 10;
  const py = (ny: number) => Math.round(ny * canvasHeight * 10) / 10;

  const x0 = px(points[0][0]);
  const y0 = py(points[0][1]);

  if (points.length === 1) {
    // Micro-segment so round linecap renders a crisp dot (e.g. "i" dots / periods)
    return `M ${x0} ${y0} L ${Math.round((x0 + 0.2) * 10) / 10} ${y0}`;
  }

  if (points.length === 2) {
    const x1 = px(points[1][0]);
    const y1 = py(points[1][1]);
    if (x0 === x1 && y0 === y1) {
      return `M ${x0} ${y0} L ${Math.round((x0 + 0.2) * 10) / 10} ${y0}`;
    }
    return `M ${x0} ${y0} L ${x1} ${y1}`;
  }

  const parts: string[] = [`M ${x0} ${y0}`];
  for (let i = 1; i < points.length - 1; i += 1) {
    const cx = px(points[i][0]);
    const cy = py(points[i][1]);
    const nx = px(points[i + 1][0]);
    const ny = py(points[i + 1][1]);
    const midX = Math.round(((cx + nx) / 2) * 10) / 10;
    const midY = Math.round(((cy + ny) / 2) * 10) / 10;
    parts.push(`Q ${cx} ${cy} ${midX} ${midY}`);
  }

  const last = points[points.length - 1];
  parts.push(`L ${px(last[0])} ${py(last[1])}`);
  return parts.join(' ');
}

/** Euclidean distance from point P to line segment AB. */
export function pointToSegmentDistance(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): number {
  const dx = bx - ax;
  const dy = by - ay;
  const lenSq = dx * dx + dy * dy;
  if (lenSq <= 1e-12) {
    return Math.hypot(px - ax, py - ay);
  }
  let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
  if (t < 0) t = 0;
  else if (t > 1) t = 1;
  const projX = ax + t * dx;
  const projY = ay + t * dy;
  return Math.hypot(px - projX, py - projY);
}

/**
 * Fast aspect-aware hit-tester for the freehand stroke eraser.
 * Uses a bounding-box early exit before testing exact point-to-segment distances.
 */
export function findStrokesHitByEraser(
  strokes: BookDrawingStroke[],
  eraserPoints: Array<[number, number]>,
  hitRadiusNormalized = 0.028,
  aspectRatio = 1.4
): string[] {
  if (!strokes.length || !eraserPoints.length) return [];

  const safeAspect = Math.max(0.4, Math.min(4, aspectRatio));
  const hitIds: string[] = [];

  // Precompute eraser bounding box for fast rejection
  let eMinX = 1;
  let eMaxX = 0;
  let eMinY = 1;
  let eMaxY = 0;
  for (let i = 0; i < eraserPoints.length; i += 1) {
    const [ex, ey] = eraserPoints[i];
    if (ex < eMinX) eMinX = ex;
    if (ex > eMaxX) eMaxX = ex;
    if (ey < eMinY) eMinY = ey;
    if (ey > eMaxY) eMaxY = ey;
  }

  for (let sIdx = 0; sIdx < strokes.length; sIdx += 1) {
    const stroke = strokes[sIdx];
    const pts = stroke.points;
    if (!pts || pts.length === 0) continue;

    // Wider marker strokes have a slightly more generous hit radius
    const strokeRadiusBonus = stroke.tool === 'marker' ? 0.015 : 0.004;
    const radiusX = hitRadiusNormalized + strokeRadiusBonus;
    const radiusY = radiusX / safeAspect;

    // Stroke bounding box
    let sMinX = 1;
    let sMaxX = 0;
    let sMinY = 1;
    let sMaxY = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const [px, py] = pts[i];
      if (px < sMinX) sMinX = px;
      if (px > sMaxX) sMaxX = px;
      if (py < sMinY) sMinY = py;
      if (py > sMaxY) sMaxY = py;
    }

    if (
      eMaxX < sMinX - radiusX ||
      eMinX > sMaxX + radiusX ||
      eMaxY < sMinY - radiusY ||
      eMinY > sMaxY + radiusY
    ) {
      continue;
    }

    let hit = false;
    for (let eIdx = 0; eIdx < eraserPoints.length && !hit; eIdx += 1) {
      const ex = eraserPoints[eIdx][0];
      const ey = eraserPoints[eIdx][1] * safeAspect;

      if (pts.length === 1) {
        const d = Math.hypot(ex - pts[0][0], ey - pts[0][1] * safeAspect);
        if (d <= radiusX) {
          hit = true;
          break;
        }
        continue;
      }

      for (let i = 0; i < pts.length - 1; i += 1) {
        const d = pointToSegmentDistance(
          ex,
          ey,
          pts[i][0],
          pts[i][1] * safeAspect,
          pts[i + 1][0],
          pts[i + 1][1] * safeAspect
        );
        if (d <= radiusX) {
          hit = true;
          break;
        }
      }
    }

    if (hit) {
      hitIds.push(stroke.id);
    }
  }

  return hitIds;
}

/** Validates and sanitizes strokes loaded from disk or received over the WebView bridge. */
export function sanitizeDrawingStrokes(raw: unknown): BookDrawingStroke[] {
  if (!Array.isArray(raw)) return [];
  const validColors = new Set<string>(DRAWING_COLOR_ORDER);
  const out: BookDrawingStroke[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i] as Partial<BookDrawingStroke> | null;
    if (!item || typeof item !== 'object') continue;
    if (
      typeof item.id !== 'string' ||
      typeof item.bookId !== 'string' ||
      typeof item.page !== 'number' ||
      !Number.isFinite(item.page) ||
      !Array.isArray(item.points) ||
      item.points.length === 0
    ) {
      continue;
    }

    const tool = item.tool === 'marker' ? 'marker' : 'pen';
    const sourceMode = item.sourceMode === 'reflow' ? 'reflow' : 'pdf';
    const color = (
      typeof item.color === 'string' && validColors.has(item.color)
        ? item.color
        : 'ink'
    ) as DrawingColor;
    const width =
      typeof item.width === 'number' && Number.isFinite(item.width) && item.width > 0
        ? Math.min(48, Math.max(0.8, item.width))
        : DRAWING_WIDTH_VALUES[tool].medium;

    const cleanPoints: Array<[number, number]> = [];
    for (let j = 0; j < item.points.length; j += 1) {
      const p = item.points[j];
      if (Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])) {
        cleanPoints.push([round4(clamp01(p[0])), round4(clamp01(p[1]))]);
      }
    }
    if (cleanPoints.length === 0) continue;

    out.push({
      id: item.id,
      bookId: item.bookId,
      page: Math.max(1, Math.floor(item.page)),
      sourceMode,
      tool,
      color,
      width,
      points: cleanPoints,
      createdAt:
        typeof item.createdAt === 'string'
          ? item.createdAt
          : new Date().toISOString(),
    });
  }

  return out;
}


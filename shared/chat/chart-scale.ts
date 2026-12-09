// Geometry and number formatting for the reply charts (src/chat/MessageChart.tsx), kept free of the DOM so it is
// tested on its own.

const clean = (value: number) => Number(value.toPrecision(12));

/** An axis from `min` to `max` rounded outward to steps of 1, 2, 2.5 or 5 times a power of ten. */
export function niceScale(min: number, max: number, count = 5) {
  if (!Number.isFinite(min) || !Number.isFinite(max)) [min, max] = [0, 1];
  if (min > max) [min, max] = [max, min];
  if (min === max) {
    const pad = Math.abs(min) * 0.5 || 1;
    [min, max] = min === 0 ? [0, 1] : min > 0 ? [0, max + pad] : [min - pad, 0];
  }
  const raw = (max - min) / Math.max(1, count),
    power = 10 ** Math.floor(Math.log10(raw)),
    step = [1, 2, 2.5, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw * 0.999)!,
    low = clean(Math.floor(clean(min / step)) * step),
    high = clean(Math.ceil(clean(max / step)) * step),
    ticks: number[] = [];
  for (let value = low; value <= high + step / 2; value = clean(value + step)) ticks.push(value);
  return { min: low, max: high, step, ticks };
}

/**
 * The value range an axis should cover: bars and areas grow from zero, so it is always included; lines include it
 * when their values sit close enough to it that leaving it out would exaggerate the changes.
 */
export function axisDomain(values: number[], options: { zero: boolean; min?: number; max?: number }) {
  let low = values.length ? Math.min(...values) : 0,
    high = values.length ? Math.max(...values) : 1;
  if (options.zero || (low > 0 && low < high * 0.35) || (high < 0 && high > low * 0.35)) {
    low = Math.min(low, 0);
    high = Math.max(high, 0);
  }
  const scale = niceScale(options.min ?? low, options.max ?? high);
  if (options.min === undefined && options.max === undefined) return scale;
  // Bounds the Bot set are kept as they are, with the ticks that fall inside them.
  const min = options.min ?? scale.min,
    max = options.max ?? scale.max;
  return { ...scale, min, max, ticks: scale.ticks.filter((value) => value >= min - 1e-9 && value <= max + 1e-9) };
}

export interface Point {
  x: number;
  y: number;
}
/**
 * A smooth path through points that never overshoots them (monotone cubic interpolation, as Fritsch and Carlson
 * describe it), so a smoothed line still shows no peak or dip the data does not have.
 */
export function monotonePath(points: Point[], move = true): string {
  const count = points.length;
  if (!count) return '';
  const start = `${move ? 'M' : 'L'}${points[0].x},${points[0].y}`;
  if (count < 3)
    return (
      start +
      points
        .slice(1)
        .map((point) => `L${point.x},${point.y}`)
        .join('')
    );
  const slopes: number[] = [],
    tangents: number[] = [];
  for (let index = 0; index < count - 1; index++) {
    const dx = points[index + 1].x - points[index].x;
    slopes.push(dx ? (points[index + 1].y - points[index].y) / dx : 0);
  }
  tangents[0] = slopes[0];
  tangents[count - 1] = slopes[count - 2];
  for (let index = 1; index < count - 1; index++)
    tangents[index] = slopes[index - 1] * slopes[index] <= 0 ? 0 : (slopes[index - 1] + slopes[index]) / 2;
  for (let index = 0; index < count - 1; index++) {
    if (slopes[index] === 0) {
      tangents[index] = tangents[index + 1] = 0;
      continue;
    }
    const a = tangents[index] / slopes[index],
      b = tangents[index + 1] / slopes[index],
      length = a * a + b * b;
    if (length > 9) {
      const scale = 3 / Math.sqrt(length);
      tangents[index] = scale * a * slopes[index];
      tangents[index + 1] = scale * b * slopes[index];
    }
  }
  let path = start;
  for (let index = 0; index < count - 1; index++) {
    const from = points[index],
      to = points[index + 1],
      third = (to.x - from.x) / 3;
    path += `C${from.x + third},${from.y + tangents[index] * third} ${to.x - third},${to.y - tangents[index + 1] * third} ${to.x},${to.y}`;
  }
  return path;
}

/** Splits a series at missing values into the runs a line is drawn through. */
export function runs<T>(values: Array<T | null>): Array<Array<{ index: number; value: T }>> {
  const out: Array<Array<{ index: number; value: T }>> = [];
  let current: Array<{ index: number; value: T }> = [];
  values.forEach((value, index) => {
    if (value === null) {
      if (current.length) out.push(current);
      current = [];
    } else current.push({ index, value });
  });
  if (current.length) out.push(current);
  return out;
}

/** Units written straight after the number rather than after a space. */
const TIGHT_UNIT = /^(%|‰|°|°C|℃|x|×|[一-鿿])/;
/** Units that go before the number. */
const PREFIX_UNIT = /^[$¥€£₩₹]$/;

/** A value with its unit, short for axes (compact) or exact enough for tooltips and labels. */
export function formatValue(value: number, language: string, unit = '', compact = false) {
  const number = new Intl.NumberFormat(language, {
    ...(compact && Math.abs(value) >= 10000 ? { notation: 'compact' as const } : {}),
    maximumFractionDigits: compact ? (Math.abs(value) < 10 ? 2 : 1) : Math.abs(value) < 1 ? 4 : 2,
  }).format(value);
  if (!unit) return number;
  if (PREFIX_UNIT.test(unit)) return value < 0 ? `-${unit}${number.replace(/^-/, '')}` : `${unit}${number}`;
  return TIGHT_UNIT.test(unit) ? `${number}${unit}` : `${number} ${unit}`;
}

/** Roughly how wide a label is drawn at 11px, counting CJK characters as wide. */
export function labelWidth(text: string) {
  let width = 0;
  for (const char of text) width += /[ᄀ-￿]/.test(char) ? 11 : 6.4;
  return width;
}

/** Every how many categories a label fits along an axis this wide. */
export function labelStep(labels: string[], width: number) {
  if (!labels.length) return 1;
  const widest = Math.max(...labels.map(labelWidth)) + 12;
  return Math.max(1, Math.ceil((labels.length * widest) / Math.max(1, width)));
}

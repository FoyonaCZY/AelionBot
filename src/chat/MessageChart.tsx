// The ```chart block: SVG drawn at the width the reply gives it, with rounded axes, smooth lines, hover read-outs and
// series that can be switched off from the legend. Geometry lives in shared/chat/chart-scale.ts.
import { useId, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type RefObject } from 'react';
import type { ChartSeries, ChartSpec } from '../../shared/chat/message-blocks';
import {
  axisDomain,
  formatValue,
  labelStep,
  labelWidth,
  monotonePath,
  niceScale,
  runs,
} from '../../shared/chat/chart-scale';
import { useI18n } from '../i18n';
import './message-chart.css';

const COLORS = 8;
/** The app's chart palette (message-chart.css), unless the Bot chose a colour. */
const seriesColor = (series: { color?: string } | undefined, index: number) =>
  series?.color || `var(--chart-${(index % COLORS) + 1})`;

function useWidth(ref: RefObject<HTMLElement | null>) {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const measure = () => setWidth(Math.floor(node.getBoundingClientRect().width));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [ref]);
  return width;
}

/** Which series are switched off; the last one shown cannot be. */
function useHidden(count: number) {
  const [hidden, setHidden] = useState<number[]>([]);
  const toggle = (index: number) =>
    setHidden((current) =>
      current.includes(index)
        ? current.filter((item) => item !== index)
        : current.length + 1 >= count
          ? current
          : [...current, index],
    );
  return [hidden, toggle] as const;
}

function Legend({
  series,
  hidden,
  onToggle,
  units,
}: {
  series: ChartSeries[];
  hidden: number[];
  onToggle: (index: number) => void;
  units?: string;
}) {
  const { t } = useI18n();
  if (series.length < 2 && !units) return null;
  return (
    <div className="chart-legend">
      {series.length > 1 &&
        series.map((item, index) => (
          <button
            type="button"
            key={`${item.name}-${index}`}
            aria-pressed={!hidden.includes(index)}
            title={
              hidden.includes(index) ? t('显示 {name}', { name: item.name }) : t('隐藏 {name}', { name: item.name })
            }
            onClick={() => onToggle(index)}
          >
            <i
              data-kind={item.type === 'line' ? 'line' : undefined}
              style={{ background: seriesColor(item, index) }}
              aria-hidden="true"
            />
            {item.name}
            {item.axis === 'right' && <small>{t('右轴')}</small>}
          </button>
        ))}
      {units && <em>{units}</em>}
    </div>
  );
}

interface TooltipRow {
  name: string;
  color: string;
  value: string;
}
function Tooltip({ x, width, title, rows }: { x: number; width: number; title: string; rows: TooltipRow[] }) {
  const right = x > width * 0.55;
  return (
    <div
      className="chart-tooltip"
      role="status"
      style={right ? { right: Math.max(4, width - x + 12) } : { left: Math.max(4, x + 12) }}
    >
      <strong>{title}</strong>
      {rows.map((row, index) => (
        <span key={`${row.name}-${index}`}>
          <i style={{ background: row.color }} aria-hidden="true" />
          <span>{row.name}</span>
          <b>{row.value}</b>
        </span>
      ))}
    </div>
  );
}

export function ChartView({ spec, label }: { spec: ChartSpec; label: string }) {
  if (spec.chartType === 'pie' || spec.chartType === 'donut') return <PieChart spec={spec} label={label} />;
  if (spec.chartType === 'horizontal-bar') return <HorizontalBars spec={spec} label={label} />;
  return <CartesianChart spec={spec} label={label} />;
}

type Kind = 'bar' | 'line' | 'area';
/** Units shown with every number (%), rather than once as the axis caption. */
const inlineUnit = (unit?: string) => (unit && /^(%|‰|x|×)$/.test(unit) ? unit : '');

function CartesianChart({ spec, label }: { spec: ChartSpec; label: string }) {
  const { language, t } = useI18n(),
    box = useRef<HTMLDivElement>(null),
    width = useWidth(box),
    gradient = useId().replace(/[^a-zA-Z0-9_-]/g, ''),
    [hidden, toggle] = useHidden(spec.series.length),
    [hover, setHover] = useState<number>();
  const sparkline = spec.chartType === 'sparkline',
    stacked = spec.chartType === 'stacked-bar' || spec.chartType === 'stacked-area',
    baseKind: Kind =
      spec.chartType === 'bar' || spec.chartType === 'stacked-bar'
        ? 'bar'
        : spec.chartType === 'area' || spec.chartType === 'stacked-area'
          ? 'area'
          : 'line',
    count = spec.categories.length;
  const layout = useMemo(() => {
    const entries = spec.series
      .map((series, index) => ({ series, index, kind: series.type ?? baseKind, right: series.axis === 'right' }))
      .filter((entry) => !hidden.includes(entry.index));
    // Stacked charts stack the series of their own kind on the left axis, positives up and negatives down.
    const stack = new Map<number, Array<{ low: number; high: number } | null>>();
    if (stacked) {
      const up = Array.from({ length: count }, () => 0),
        down = Array.from({ length: count }, () => 0);
      for (const entry of entries) {
        if (entry.right || entry.kind !== baseKind) continue;
        stack.set(
          entry.index,
          entry.series.values.map((value, at) => {
            if (value === null) return null;
            const base = value >= 0 ? up : down,
              low = base[at];
            base[at] += value;
            return value >= 0 ? { low, high: base[at] } : { low: base[at], high: low };
          }),
        );
      }
    }
    const axisValues = (right: boolean) =>
      entries
        .filter((entry) => entry.right === right)
        .flatMap((entry) =>
          stack.has(entry.index)
            ? stack.get(entry.index)!.flatMap((span) => (span ? [span.low, span.high] : []))
            : entry.series.values.filter((value): value is number => value !== null),
        )
        .concat((spec.referenceLines || []).filter((line) => (line.axis === 'right') === right).map((l) => l.value));
    const zero = (right: boolean) => entries.some((entry) => entry.right === right && entry.kind !== 'line');
    const left = axisDomain(axisValues(false), { zero: zero(false), min: spec.yAxis?.min, max: spec.yAxis?.max }),
      hasRight = entries.some((entry) => entry.right),
      right = hasRight ? axisDomain(axisValues(true), { zero: zero(true) }) : undefined;
    return { entries, stack, left, right };
  }, [spec, hidden, stacked, baseKind, count]);

  const { entries, stack, left, right } = layout,
    height = sparkline ? 56 : 244,
    tick = (value: number, unit?: string) => formatValue(value, language, inlineUnit(unit), true),
    leftWidth = sparkline ? 4 : Math.max(26, ...left.ticks.map((value) => labelWidth(tick(value, spec.unit)))) + 10,
    rightWidth = sparkline
      ? 4
      : right
        ? Math.max(26, ...right.ticks.map((value) => labelWidth(tick(value, spec.rightUnit)))) + 10
        : 14,
    top = sparkline ? 6 : 16,
    bottom = sparkline ? 6 : 26,
    plotWidth = Math.max(40, width - leftWidth - rightWidth),
    plotHeight = height - top - bottom,
    bars = entries.filter((entry) => entry.kind === 'bar'),
    band = bars.length > 0,
    step = plotWidth / Math.max(1, band ? count : count - 1),
    x = (index: number) => leftWidth + (band ? step * (index + 0.5) : count === 1 ? plotWidth / 2 : step * index),
    scaleY = (domain: { min: number; max: number }) => (value: number) =>
      top + plotHeight * (1 - (value - domain.min) / (domain.max - domain.min || 1)),
    yLeft = scaleY(left),
    yRight = right ? scaleY(right) : yLeft,
    yOf = (rightAxis: boolean) => (rightAxis ? yRight : yLeft);
  const barGroup = stacked
      ? Math.min(step * 0.62, 56)
      : Math.min(step * 0.74, bars.length * Math.max(8, Math.min(34, (step * 0.74) / Math.max(1, bars.length)))),
    barWidth = stacked ? barGroup : Math.max(2, barGroup / Math.max(1, bars.length) - (bars.length > 1 ? 2 : 0)),
    showBarValues =
      !sparkline && !stacked && bars.length === 1 && entries.length === 1 && count <= 14 && barWidth >= 18,
    showDots = !sparkline && count <= 24,
    labels = labelStep(spec.categories, plotWidth),
    pick = (event: PointerEvent<SVGRectElement>) => {
      const rect = event.currentTarget.getBoundingClientRect(),
        offset = event.clientX - rect.left,
        index = band ? Math.floor(offset / step) : Math.round(offset / (step || 1));
      setHover(Math.max(0, Math.min(count - 1, index)));
    };
  const unitOf = (entry: (typeof entries)[number]) => (entry.right ? spec.rightUnit : spec.unit);
  const tooltipRows =
    hover === undefined
      ? []
      : entries
          .filter((entry) => entry.series.values[hover] !== null)
          .map((entry) => ({
            name: entry.series.name,
            color: seriesColor(entry.series, entry.index),
            value: formatValue(entry.series.values[hover] as number, language, unitOf(entry)),
          }));
  if (hover !== undefined && stacked && stack.size > 1) {
    const total = [...stack.keys()].reduce((sum, index) => sum + (spec.series[index].values[hover] ?? 0), 0);
    tooltipRows.push({ name: '∑', color: 'transparent', value: formatValue(total, language, spec.unit) });
  }
  const units = sparkline
    ? undefined
    : [
        spec.unit && !inlineUnit(spec.unit) ? spec.unit : '',
        right && spec.rightUnit && !inlineUnit(spec.rightUnit) ? t('右轴：{unit}', { unit: spec.rightUnit }) : '',
      ]
        .filter(Boolean)
        .join(' · ') || undefined;
  return (
    <div className={`chart ${sparkline ? 'is-sparkline' : ''}`}>
      {!sparkline && <Legend series={spec.series} hidden={hidden} onToggle={toggle} units={units} />}
      <div className="chart-canvas" ref={box} style={{ height }}>
        {width > 0 && (
          <svg width={width} height={height} role="img" aria-label={label} onPointerLeave={() => setHover(undefined)}>
            <defs>
              {entries
                .filter((entry) => entry.kind === 'area' || sparkline)
                .map((entry) => (
                  <linearGradient key={entry.index} id={`${gradient}-${entry.index}`} x1="0" x2="0" y1="0" y2="1">
                    <stop
                      offset="0%"
                      style={{ stopColor: seriesColor(entry.series, entry.index) }}
                      stopOpacity={0.32}
                    />
                    <stop
                      offset="100%"
                      style={{ stopColor: seriesColor(entry.series, entry.index) }}
                      stopOpacity={0.02}
                    />
                  </linearGradient>
                ))}
            </defs>
            {!sparkline &&
              left.ticks.map((value) => (
                <g key={`l${value}`} className="chart-tick">
                  <line
                    className={value === 0 && left.min < 0 ? 'chart-zero' : 'chart-grid'}
                    x1={leftWidth}
                    x2={leftWidth + plotWidth}
                    y1={yLeft(value)}
                    y2={yLeft(value)}
                  />
                  <text x={leftWidth - 8} y={yLeft(value)} dy="0.32em" textAnchor="end">
                    {tick(value, spec.unit)}
                  </text>
                </g>
              ))}
            {!sparkline &&
              right?.ticks.map((value) => (
                <text
                  key={`r${value}`}
                  className="chart-tick"
                  x={leftWidth + plotWidth + 8}
                  y={yRight(value)}
                  dy="0.32em"
                >
                  {tick(value, spec.rightUnit)}
                </text>
              ))}
            {hover !== undefined && !sparkline && (
              <rect
                className="chart-hover-band"
                x={band ? leftWidth + step * hover : x(hover) - 0.5}
                width={band ? step : 1}
                y={top}
                height={plotHeight}
              />
            )}
            {bars.map((entry, order) =>
              entry.series.values.map((value, index) => {
                if (value === null) return null;
                const y = yOf(entry.right),
                  span = stack.get(entry.index)?.[index],
                  from = span ? y(span.low) : y(0),
                  to = span ? y(span.high) : y(value),
                  barX = stacked ? x(index) - barGroup / 2 : x(index) - barGroup / 2 + order * (barWidth + 2),
                  faded = spec.highlight !== undefined && spec.highlight !== index;
                return (
                  <rect
                    key={`${entry.index}-${index}`}
                    className={`chart-bar ${value < 0 ? 'is-negative' : ''} ${faded ? 'is-faded' : ''}`}
                    style={{ fill: seriesColor(entry.series, entry.index), animationDelay: `${index * 18}ms` }}
                    x={barX}
                    y={Math.min(from, to)}
                    width={barWidth}
                    height={Math.max(1, Math.abs(from - to))}
                    rx={stacked ? 1.5 : Math.min(4, barWidth / 4)}
                  />
                );
              }),
            )}
            {showBarValues &&
              bars[0].series.values.map((value, index) =>
                value === null ? null : (
                  <text
                    key={`v${index}`}
                    className="chart-value"
                    x={x(index)}
                    y={value < 0 ? yLeft(value) + 12 : yLeft(value) - 6}
                    textAnchor="middle"
                  >
                    {formatValue(value, language, inlineUnit(spec.unit), true)}
                  </text>
                ),
              )}
            {entries
              .filter((entry) => entry.kind !== 'bar')
              .map((entry) => {
                const y = yOf(entry.right),
                  span = stack.get(entry.index),
                  color = seriesColor(entry.series, entry.index),
                  segments = runs(entry.series.values);
                return (
                  <g key={entry.index}>
                    {segments.map((segment, at) => {
                      const points = segment.map((point) => ({
                        x: x(point.index),
                        y: span ? y(span[point.index]!.high) : y(point.value),
                      }));
                      const line = monotonePath(points);
                      let area = '';
                      if (entry.kind === 'area' || sparkline) {
                        const floor = span
                          ? segment.map((point) => ({ x: x(point.index), y: y(span[point.index]!.low) })).reverse()
                          : [
                              { x: points.at(-1)!.x, y: y(Math.max(left.min, Math.min(0, left.max))) },
                              { x: points[0].x, y: y(Math.max(left.min, Math.min(0, left.max))) },
                            ];
                        area = `${line}${span ? monotonePath(floor, false) : `L${floor[0].x},${floor[0].y}L${floor[1].x},${floor[1].y}`}Z`;
                      }
                      return (
                        <g key={at}>
                          {area && <path className="chart-area" d={area} fill={`url(#${gradient}-${entry.index})`} />}
                          <path className="chart-line" d={line} pathLength={1} style={{ stroke: color }} />
                        </g>
                      );
                    })}
                    {entry.series.values.map((value, index) => {
                      if (value === null) return null;
                      const active = hover === index,
                        marked = spec.highlight === index,
                        last = sparkline && index === count - 1;
                      if (!active && !marked && !last && !showDots) return null;
                      return (
                        <circle
                          key={index}
                          className={`chart-dot ${active || marked || last ? 'is-active' : ''}`}
                          style={{ stroke: color, ...(active || last ? { fill: color } : {}) }}
                          cx={x(index)}
                          cy={span ? y(span[index]!.high) : y(value)}
                          r={active || marked ? 4.5 : last ? 3 : 2.5}
                        />
                      );
                    })}
                  </g>
                );
              })}
            {(spec.referenceLines || []).map((line, index) => {
              const y = yOf(line.axis === 'right')(line.value);
              return (
                <g key={`ref${index}`} className="chart-reference">
                  <line x1={leftWidth} x2={leftWidth + plotWidth} y1={y} y2={y} />
                  {line.label && (
                    <text x={leftWidth + plotWidth - 4} y={y - 5} textAnchor="end">
                      {line.label}
                    </text>
                  )}
                </g>
              );
            })}
            {!sparkline &&
              spec.categories.map((category, index) =>
                index % labels ? null : (
                  <text
                    key={`c${index}`}
                    className={`chart-category ${spec.highlight === index || hover === index ? 'is-active' : ''}`}
                    x={x(index)}
                    y={height - 8}
                    textAnchor={
                      !band && index === 0 && count > 1
                        ? 'start'
                        : !band && index === count - 1 && count > 1
                          ? 'end'
                          : 'middle'
                    }
                  >
                    {category.length > 14 && labels > 1 ? category.slice(0, 12) + '…' : category}
                  </text>
                ),
              )}
            <rect
              className="chart-hit"
              x={leftWidth}
              y={top}
              width={plotWidth}
              height={plotHeight}
              onPointerMove={pick}
              onPointerDown={pick}
            />
          </svg>
        )}
        {hover !== undefined && tooltipRows.length > 0 && (
          <Tooltip x={x(hover)} width={width} title={spec.categories[hover]} rows={tooltipRows} />
        )}
      </div>
    </div>
  );
}

/** Pies merge what lies past this many slices into one. */
const PIE_SLICES = 9;

function PieChart({ spec, label }: { spec: ChartSpec; label: string }) {
  const { language, t } = useI18n(),
    [hover, setHover] = useState<number>(),
    donut = spec.chartType === 'donut';
  const slices = useMemo(() => {
    const all = spec.categories.map((name, index) => ({
      name,
      value: Math.max(0, spec.series[0]?.values[index] ?? 0),
      color: seriesColor(undefined, index),
    }));
    if (all.length <= PIE_SLICES) return all;
    const sorted = [...all].sort((a, b) => b.value - a.value),
      rest = sorted.slice(PIE_SLICES - 1);
    return [
      ...sorted.slice(0, PIE_SLICES - 1),
      { name: t('其他'), value: rest.reduce((sum, item) => sum + item.value, 0), color: 'var(--chart-muted)' },
    ];
  }, [spec, t]);
  const total = slices.reduce((sum, item) => sum + item.value, 0),
    // Values that are already shares need no second share column, and their total says nothing.
    shares = spec.unit === '%' || spec.unit === '％',
    biggest = slices.reduce((best, slice, index) => (slice.value > slices[best].value ? index : best), 0),
    size = 176,
    center = size / 2,
    radius = 80,
    inner = donut ? 52 : 0,
    unit = spec.unit;
  let angle = -Math.PI / 2;
  const at = (r: number, a: number) => `${center + r * Math.cos(a)},${center + r * Math.sin(a)}`;
  const arcs = slices.map((slice) => {
    const sweep = total ? (slice.value / total) * Math.PI * 2 : 0,
      start = angle,
      end = angle + sweep;
    angle = end;
    const large = sweep > Math.PI ? 1 : 0,
      middle = (start + end) / 2;
    // A full circle cannot be one arc; two halves draw it.
    const path =
      sweep >= Math.PI * 2 - 1e-6
        ? inner
          ? `M${at(radius, 0)}A${radius},${radius} 0 1 1 ${at(radius, Math.PI)}A${radius},${radius} 0 1 1 ${at(radius, 0)}M${at(inner, 0)}A${inner},${inner} 0 1 0 ${at(inner, Math.PI)}A${inner},${inner} 0 1 0 ${at(inner, 0)}Z`
          : `M${at(radius, 0)}A${radius},${radius} 0 1 1 ${at(radius, Math.PI)}A${radius},${radius} 0 1 1 ${at(radius, 0)}Z`
        : inner
          ? `M${at(radius, start)}A${radius},${radius} 0 ${large} 1 ${at(radius, end)}L${at(inner, end)}A${inner},${inner} 0 ${large} 0 ${at(inner, start)}Z`
          : `M${center},${center}L${at(radius, start)}A${radius},${radius} 0 ${large} 1 ${at(radius, end)}Z`;
    return { path, middle, sweep };
  });
  const percent = (value: number) =>
    total ? new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(value / total) : '—';
  const focus = hover === undefined ? (shares ? slices[biggest] : undefined) : slices[hover];
  return (
    <div className="chart-pie">
      <div className="chart-pie-figure">
        <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={label}>
          {arcs.map((arc, index) =>
            arc.sweep > 0 ? (
              <path
                key={index}
                className={`chart-slice ${hover !== undefined && hover !== index ? 'is-faded' : ''}`}
                d={arc.path}
                style={{
                  fill: slices[index].color,
                  transform:
                    hover === index && !donut
                      ? `translate(${Math.cos(arc.middle) * 5}px, ${Math.sin(arc.middle) * 5}px)`
                      : undefined,
                  animationDelay: `${index * 40}ms`,
                }}
                onPointerEnter={() => setHover(index)}
                onPointerLeave={() => setHover(undefined)}
              />
            ) : null,
          )}
        </svg>
        {donut && (
          <div className="chart-pie-center" aria-hidden="true">
            <strong>{formatValue(focus ? focus.value : total, language, unit, true)}</strong>
            <span>{focus ? (shares ? focus.name : `${focus.name} · ${percent(focus.value)}`) : t('合计')}</span>
          </div>
        )}
      </div>
      <div className="chart-pie-legend" role="list">
        {slices.map((slice, index) => (
          <div
            role="listitem"
            key={`${slice.name}-${index}`}
            className={hover !== undefined && hover !== index ? 'is-faded' : ''}
            onPointerEnter={() => setHover(index)}
            onPointerLeave={() => setHover(undefined)}
          >
            <i style={{ background: slice.color }} aria-hidden="true" />
            <span title={slice.name}>{slice.name}</span>
            {!shares && <b>{formatValue(slice.value, language, unit)}</b>}
            <small>{percent(slice.value)}</small>
            <span className="chart-pie-share" aria-hidden="true">
              <span style={{ width: total ? `${(slice.value / total) * 100}%` : 0, background: slice.color }} />
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Bars along the reading direction, with room for long names: rankings and comparisons. */
function HorizontalBars({ spec, label }: { spec: ChartSpec; label: string }) {
  const { language } = useI18n(),
    [hidden, toggle] = useHidden(spec.series.length),
    shown = spec.series.map((series, index) => ({ series, index })).filter((entry) => !hidden.includes(entry.index)),
    values = shown.flatMap((entry) => entry.series.values.filter((value): value is number => value !== null)),
    domain = niceScale(Math.min(0, ...values), Math.max(0, ...values), 4),
    span = domain.max - domain.min || 1,
    zero = ((0 - domain.min) / span) * 100;
  return (
    <div className="chart" role="img" aria-label={label}>
      <Legend series={spec.series} hidden={hidden} onToggle={toggle} units={spec.unit} />
      <div className="chart-hbars" style={{ ['--zero' as string]: `${zero}%` }}>
        {spec.categories.map((category, index) => (
          <div
            key={`${category}-${index}`}
            className={`chart-hbar-row ${spec.highlight === index ? 'is-highlight' : ''} ${
              spec.highlight !== undefined && spec.highlight !== index ? 'is-faded' : ''
            }`}
          >
            <span className="chart-hbar-label" title={category}>
              {category}
            </span>
            <span className="chart-hbar-track">
              {shown.map((entry) => {
                const value = entry.series.values[index];
                if (value === null) return <span key={entry.index} className="chart-hbar is-empty" />;
                const start = ((Math.min(0, value) - domain.min) / span) * 100,
                  width = (Math.abs(value) / span) * 100;
                return (
                  <span
                    key={entry.index}
                    className="chart-hbar"
                    title={`${entry.series.name}：${formatValue(value, language, spec.unit)}`}
                    style={{
                      marginLeft: `${start}%`,
                      width: `max(${width}%, 2px)`,
                      background: seriesColor(entry.series, entry.index),
                      animationDelay: `${index * 25}ms`,
                    }}
                  />
                );
              })}
            </span>
            <span className="chart-hbar-value">
              {shown.length === 1
                ? shown[0].series.values[index] === null
                  ? '—'
                  : formatValue(shown[0].series.values[index] as number, language, inlineUnit(spec.unit), true)
                : null}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

import { Component, useMemo, useState, type ReactNode } from 'react';
import {
  blockTsv,
  messageBlockSegments,
  type MessageBlock,
  type MetricsSpec,
  type TableBlock,
  type TableSpec,
} from '../../shared/chat/message-blocks';
import { formatValue, monotonePath } from '../../shared/chat/chart-scale';
import { MentionContent } from '../ui/MentionContent';
import { Icon } from '../ui/Icon';
import { useI18n } from '../i18n';
import { ChartView } from './MessageChart';
import { CalculatorView, ChoicesView, FormView } from './MessageInteractive';
import './message-blocks.css';

class BlockBoundary extends Component<{ fallback: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? (
      <div className="message-block message-block-failed">{this.props.fallback}</div>
    ) : (
      this.props.children
    );
  }
}

export function hasBlockMarkers(content: string) {
  return content.includes('[[block:');
}

/** Text and blocks in the order the model placed them. */
export function MessageBlockContent({ content, blocks }: { content: string; blocks: MessageBlock[] }) {
  const segments = useMemo(() => messageBlockSegments(content, blocks), [content, blocks]);
  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === 'text' ? (
          <div className="markdown message-block-text" key={`text-${index}`}>
            <MentionContent content={segment.text} markdown />
          </div>
        ) : (
          <MessageBlockCard key={segment.block.id} block={segment.block} />
        ),
      )}
    </>
  );
}

export function MessageBlocks({ blocks }: { blocks: MessageBlock[] }) {
  return (
    <>
      {blocks.map((block) => (
        <MessageBlockCard key={block.id} block={block} />
      ))}
    </>
  );
}

/** Copies a chart's or table's numbers as tab-separated text, which spreadsheets paste as cells. */
function CopyData({ block }: { block: MessageBlock }) {
  const { t } = useI18n(),
    [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="message-block-action"
      title={t('复制数据')}
      onClick={() =>
        void navigator.clipboard.writeText(blockTsv(block)).then(
          () => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
          },
          () => setCopied(false),
        )
      }
    >
      <Icon name={copied ? 'check' : 'copy'} size={13} />
      <span>{copied ? t('已复制') : t('复制数据')}</span>
    </button>
  );
}

export function MessageBlockCard({ block }: { block: MessageBlock }) {
  const copyable = block.type === 'chart' || block.type === 'table';
  return (
    <BlockBoundary fallback={block.fallback}>
      <section
        className={`message-block message-block-${block.type}`}
        aria-label={block.title || block.fallback}
        data-tone={block.type === 'callout' ? block.spec.tone : undefined}
      >
        {(block.title || copyable) && block.type !== 'callout' && (
          <header className="message-block-head">
            {block.title && <h4 className="message-block-title">{block.title}</h4>}
            {copyable && <CopyData block={block} />}
          </header>
        )}
        <BlockBody block={block} />
      </section>
    </BlockBoundary>
  );
}

function BlockBody({ block }: { block: MessageBlock }) {
  switch (block.type) {
    case 'chart':
      return <ChartView spec={block.spec} label={block.fallback} />;
    case 'metrics':
      return <MetricsView spec={block.spec} />;
    case 'table':
      return <TableView block={block} />;
    case 'timeline':
      return (
        <div className="block-timeline" role="list">
          {block.spec.items.map((item, index) => (
            <div role="listitem" key={`${item.title}-${index}`} data-state={item.state || 'pending'}>
              <span className="block-timeline-mark" aria-hidden="true">
                {item.state === 'done' && <Icon name="check" size={11} />}
              </span>
              <div>
                <div className="block-timeline-head">
                  <strong>{item.title}</strong>
                  {item.time && <time>{item.time}</time>}
                </div>
                {item.detail && <div className="block-timeline-detail">{item.detail}</div>}
              </div>
            </div>
          ))}
        </div>
      );
    case 'callout':
      return (
        <div className="block-callout">
          <span className="block-callout-icon" aria-hidden="true">
            <Icon
              name={block.spec.tone === 'success' ? 'check' : block.spec.tone === 'info' ? 'info' : 'alert'}
              size={15}
            />
          </span>
          <div>
            {(block.spec.title || block.title) && <strong>{block.spec.title || block.title}</strong>}
            <div className="block-callout-text">{block.spec.text}</div>
          </div>
        </div>
      );
    case 'calculator':
      return <CalculatorView spec={block.spec} />;
    case 'choices':
      return <ChoicesView spec={block.spec} />;
    case 'form':
      return <FormView spec={block.spec} title={block.title} />;
    default:
      return null;
  }
}

/** A delta's direction when the Bot did not say: its sign. */
const deltaTone = (item: MetricsSpec['items'][number]) =>
  item.tone ||
  (item.delta && /^\s*[+＋↑▲]/.test(item.delta)
    ? 'up'
    : item.delta && /^\s*[-−－↓▼]/.test(item.delta)
      ? 'down'
      : 'flat');

function Trend({ values, tone }: { values: number[]; tone: string }) {
  const width = 76,
    height = 26,
    low = Math.min(...values),
    high = Math.max(...values),
    points = values.map((value, index) => ({
      x: 1 + ((width - 2) * index) / (values.length - 1),
      y: 2 + (height - 4) * (1 - (value - low) / (high - low || 1)),
    }));
  return (
    <svg className="block-metric-trend" data-tone={tone} width={width} height={height} aria-hidden="true">
      <path d={monotonePath(points)} />
      <circle cx={points.at(-1)!.x} cy={points.at(-1)!.y} r={2.2} />
    </svg>
  );
}

function MetricsView({ spec }: { spec: MetricsSpec }) {
  return (
    <div className="block-metrics" data-count={spec.items.length}>
      {spec.items.map((item, index) => {
        const tone = deltaTone(item);
        return (
          <div className="block-metric" key={`${item.label}-${index}`}>
            <span className="block-metric-label">{item.label}</span>
            <strong>{item.value}</strong>
            {(item.delta || item.trend) && (
              <div className="block-metric-foot">
                {item.delta && (
                  <span className="block-metric-delta" data-tone={tone}>
                    {tone === 'up' && !/^\s*[+＋↑▲]/.test(item.delta) ? '↑ ' : ''}
                    {tone === 'down' && !/^\s*[-−－↓▼]/.test(item.delta) ? '↓ ' : ''}
                    {item.delta}
                  </span>
                )}
                {item.trend && <Trend values={item.trend} tone={tone} />}
              </div>
            )}
            {item.hint && <small>{item.hint}</small>}
          </div>
        );
      })}
    </div>
  );
}

type Column = TableSpec['columns'][number];
function cellText(value: string | number | null, column: Column, language: string, currency = 'CNY') {
  if (value === null || value === undefined) return '—';
  if (typeof value === 'string') return value;
  switch (column.format) {
    case 'percent':
      return new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(value);
    case 'currency':
      return new Intl.NumberFormat(language, {
        style: 'currency',
        currency,
        maximumFractionDigits: Math.abs(value) >= 100 ? 0 : 2,
      }).format(value);
    case 'delta':
      return (value > 0 ? '+' : '') + formatValue(value, language);
    default:
      return formatValue(value, language);
  }
}

/** Rows shown before the table is opened in full. */
const TABLE_PREVIEW = 10;

function TableView({ block }: { block: TableBlock }) {
  const { language, t } = useI18n(),
    { columns, currency } = block.spec,
    [sort, setSort] = useState<{ index: number; direction: 1 | -1 }>(),
    [open, setOpen] = useState(false);
  const numeric = useMemo(
    () =>
      columns.map((column, index) => {
        const cells = block.spec.rows.map((row) => row[index]).filter((cell) => cell !== null && cell !== undefined);
        return cells.length > 0 && cells.filter((cell) => typeof cell === 'number').length >= cells.length * 0.6;
      }),
    [block.spec.rows, columns],
  );
  const peaks = useMemo(
    () =>
      columns.map((column, index) =>
        column.format === 'bar'
          ? Math.max(0, ...block.spec.rows.map((row) => (typeof row[index] === 'number' ? Math.abs(row[index]) : 0)))
          : 0,
      ),
    [block.spec.rows, columns],
  );
  const rows = useMemo(() => {
    if (!sort) return block.spec.rows;
    return [...block.spec.rows].sort((a, b) => {
      const left = a[sort.index],
        right = b[sort.index];
      if (left === right) return 0;
      if (left === null || left === undefined) return 1;
      if (right === null || right === undefined) return -1;
      return (
        (typeof left === 'number' && typeof right === 'number'
          ? left - right
          : String(left).localeCompare(String(right), language, { numeric: true })) * sort.direction
      );
    });
  }, [block.spec.rows, sort, language]);
  const shown = open || rows.length <= TABLE_PREVIEW + 2 ? rows : rows.slice(0, TABLE_PREVIEW),
    align = (column: Column, index: number) => column.align || (numeric[index] ? 'right' : 'left');
  return (
    <>
      <div className={`block-table-scroll ${open ? 'is-open' : ''}`} tabIndex={0} role="region" aria-label={t('表格')}>
        <table className="block-table">
          <thead>
            <tr>
              {columns.map((column, index) => (
                <th
                  key={`${column.label}-${index}`}
                  style={{ textAlign: align(column, index) }}
                  data-align={align(column, index)}
                  aria-sort={sort?.index === index ? (sort.direction === 1 ? 'ascending' : 'descending') : undefined}
                >
                  <button
                    type="button"
                    onClick={() =>
                      setSort((current) =>
                        current?.index === index
                          ? current.direction === 1
                            ? { index, direction: -1 }
                            : undefined
                          : { index, direction: 1 },
                      )
                    }
                    aria-label={t('按 {column} 排序', { column: column.label })}
                  >
                    {column.label}
                    <span className="block-table-sort" aria-hidden="true" data-active={sort?.index === index}>
                      {sort?.index === index ? (sort.direction === 1 ? '↑' : '↓') : '↕'}
                    </span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((row, rowIndex) => (
              <tr key={rowIndex}>
                {columns.map((column, index) => {
                  const value = row[index] ?? null;
                  return (
                    <td
                      key={index}
                      style={{ textAlign: align(column, index) }}
                      data-sign={
                        column.format === 'delta' && typeof value === 'number'
                          ? value > 0
                            ? 'up'
                            : value < 0
                              ? 'down'
                              : undefined
                          : undefined
                      }
                    >
                      {column.format === 'bar' && typeof value === 'number' && peaks[index] > 0 ? (
                        <span className="block-cell-bar">
                          <span
                            className="block-cell-bar-fill"
                            style={{ width: `${(Math.abs(value) / peaks[index]) * 100}%` }}
                            data-negative={value < 0 || undefined}
                          />
                          <span>{cellText(value, column, language, currency)}</span>
                        </span>
                      ) : (
                        cellText(value, column, language, currency)
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {shown.length < rows.length && (
        <button type="button" className="message-block-more" onClick={() => setOpen(true)}>
          {t('展开全部 {count} 行', { count: rows.length })}
          <Icon name="chevron" size={12} />
        </button>
      )}
    </>
  );
}

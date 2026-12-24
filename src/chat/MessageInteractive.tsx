// The blocks a person answers in place: ```choices (tap an answer), ```form (fill in details) and ```calculator
// (try numbers). An answer goes out through the conversation's composer as the person's own message.
import { useContext, useState } from 'react';
import {
  calculate,
  choicesReply,
  formFieldFilled,
  formReply,
  type CalculatorSpec,
  type ChoicesSpec,
  type FormField,
  type FormSpec,
  type FormValues,
} from '../../shared/chat/message-blocks';
import { Icon } from '../ui/Icon';
import { Select } from '../ui/Select';
import { useI18n } from '../i18n';
import { WidgetMessageContext } from './widget-context';
import { WIDGET_PROMPT_EVENT } from './WidgetSandboxFrame';

/**
 * Hands text to the conversation's composer. `send` sends it at once when the composer is empty; with a draft in
 * it, or without `send`, the text is only placed there.
 */
function replyWith(text: string, send: boolean) {
  if (text.trim()) window.dispatchEvent(new CustomEvent(WIDGET_PROMPT_EVENT, { detail: { text, send } }));
}

/** What was picked in each choices block, so leaving the conversation and coming back does not clear it. */
const picks = new Map<string, { chosen: number[]; sent: boolean }>();

export function ChoicesView({ spec }: { spec: ChoicesSpec }) {
  const { t } = useI18n(),
    message = useContext(WidgetMessageContext),
    key = `${message}:${spec.question || ''}:${spec.options.map((option) => option.label).join('|')}`,
    [{ chosen, sent }, setPick] = useState(() => picks.get(key) || { chosen: [], sent: false });
  const pick = (next: number[], done: boolean) => {
    const value = { chosen: next, sent: done };
    if (message) picks.set(key, value);
    setPick(value);
  };
  const choose = (index: number) => {
    if (spec.multiple) {
      pick(chosen.includes(index) ? chosen.filter((item) => item !== index) : [...chosen, index], false);
      return;
    }
    pick([index], true);
    replyWith(choicesReply(spec, [index]), true);
  };
  return (
    <div className="block-choices">
      {spec.question && <div className="block-choices-question">{spec.question}</div>}
      <div className="block-choices-options" role={spec.multiple ? 'group' : 'radiogroup'}>
        {spec.options.map((option, index) => {
          const active = chosen.includes(index);
          return (
            <button
              type="button"
              key={`${option.label}-${index}`}
              role={spec.multiple ? 'checkbox' : 'radio'}
              aria-checked={active}
              className={`block-choice ${active ? 'is-chosen' : ''} ${option.description ? 'has-detail' : ''}`}
              onClick={() => choose(index)}
            >
              <span className="block-choice-mark" aria-hidden="true">
                {active ? <Icon name="check" size={11} /> : spec.multiple ? null : index + 1}
              </span>
              <span className="block-choice-text">
                <strong>{option.label}</strong>
                {option.description && <small>{option.description}</small>}
              </span>
            </button>
          );
        })}
      </div>
      {spec.multiple && (
        <div className="block-actions">
          <button
            type="button"
            className="primary-button"
            disabled={!chosen.length}
            onClick={() => {
              pick(chosen, true);
              replyWith(
                choicesReply(
                  spec,
                  [...chosen].sort((a, b) => a - b),
                ),
                true,
              );
            }}
          >
            <Icon name="send" size={13} />
            {spec.submit || t('发送')}
          </button>
          {sent && <span className="block-sent">{t('已发送')}</span>}
        </div>
      )}
    </div>
  );
}

const initialValues = (fields: FormField[]): FormValues =>
  Object.fromEntries(
    fields.map((field) => [
      field.id,
      field.value ?? (field.type === 'toggle' ? false : field.type === 'multiselect' ? [] : undefined),
    ]),
  );

export function FormView({ spec, title }: { spec: FormSpec; title?: string }) {
  const { t } = useI18n(),
    [values, setValues] = useState<FormValues>(() => initialValues(spec.fields)),
    [sent, setSent] = useState(false),
    set = (id: string, value: FormValues[string]) => {
      setSent(false);
      setValues((current) => ({ ...current, [id]: value }));
    };
  const missing = spec.fields.filter((field) => field.required && !formFieldFilled(field, values[field.id]));
  const control = (field: FormField) => {
    const value = values[field.id];
    switch (field.type) {
      case 'textarea':
        return (
          <textarea
            rows={3}
            value={typeof value === 'string' ? value : ''}
            placeholder={field.placeholder}
            onChange={(event) => set(field.id, event.target.value)}
          />
        );
      case 'number':
        return (
          <span className="block-input-unit">
            <input
              type="number"
              inputMode="decimal"
              value={typeof value === 'number' && Number.isFinite(value) ? value : ''}
              placeholder={field.placeholder}
              onChange={(event) => set(field.id, event.target.value === '' ? undefined : Number(event.target.value))}
            />
            {field.unit && <em>{field.unit}</em>}
          </span>
        );
      case 'date':
        return (
          <input
            type="date"
            value={typeof value === 'string' ? value : ''}
            onChange={(event) => set(field.id, event.target.value)}
          />
        );
      case 'toggle':
        return (
          <button
            type="button"
            role="switch"
            className="block-switch"
            aria-checked={value === true}
            aria-label={field.label}
            onClick={() => set(field.id, value !== true)}
          >
            <span />
          </button>
        );
      case 'select':
        // A few short options read best side by side; longer lists go in a menu.
        return (field.options || []).length <= 5 ? (
          <span className="block-segments" role="radiogroup" aria-label={field.label}>
            {field.options!.map((option) => (
              <button
                type="button"
                key={option}
                role="radio"
                aria-checked={value === option}
                onClick={() => set(field.id, value === option ? undefined : option)}
              >
                {option}
              </button>
            ))}
          </span>
        ) : (
          <Select
            value={typeof value === 'string' ? value : ''}
            onChange={(event) => set(field.id, event.target.value || undefined)}
          >
            <option value="">{field.placeholder || t('请选择')}</option>
            {field.options!.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </Select>
        );
      case 'multiselect': {
        const list = Array.isArray(value) ? value : [];
        return (
          <span className="block-segments is-multiple" role="group" aria-label={field.label}>
            {(field.options || []).map((option) => (
              <button
                type="button"
                key={option}
                role="checkbox"
                aria-checked={list.includes(option)}
                onClick={() =>
                  set(field.id, list.includes(option) ? list.filter((item) => item !== option) : [...list, option])
                }
              >
                {option}
              </button>
            ))}
          </span>
        );
      }
      default:
        return (
          <input
            type="text"
            value={typeof value === 'string' ? value : ''}
            placeholder={field.placeholder}
            onChange={(event) => set(field.id, event.target.value)}
          />
        );
    }
  };
  return (
    <form
      className="block-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (missing.length) return;
        setSent(true);
        replyWith(formReply(spec, values, title), true);
      }}
    >
      {spec.intro && <div className="block-form-intro">{spec.intro}</div>}
      <div className="block-form-fields">
        {spec.fields.map((field) => (
          <label
            key={field.id}
            className={`block-field is-${field.type}`}
            // Buttons inside a label would all answer a click on the label text.
            onClick={(event) => {
              if (['toggle', 'select', 'multiselect'].includes(field.type)) event.preventDefault();
            }}
          >
            <span className="block-field-label">
              {field.label}
              {field.required && <b aria-label={t('必填')}>*</b>}
            </span>
            {control(field)}
          </label>
        ))}
      </div>
      <div className="block-actions">
        <button type="submit" className="primary-button" disabled={missing.length > 0}>
          <Icon name="send" size={13} />
          {spec.submit || t('提交')}
        </button>
        {missing.length > 0 ? (
          <span className="block-hint">
            {t('还差：{fields}', { fields: missing.map((field) => field.label).join('、') })}
          </span>
        ) : (
          sent && <span className="block-sent">{t('已发送')}</span>
        )}
      </div>
    </form>
  );
}

export function CalculatorView({ spec }: { spec: CalculatorSpec }) {
  const { language, t } = useI18n(),
    [values, setValues] = useState<Record<string, number>>(() =>
      Object.fromEntries(spec.inputs.map((input) => [input.id, input.value])),
    ),
    [copied, setCopied] = useState(false);
  let result: ReturnType<typeof calculate> | undefined;
  try {
    result = calculate(spec, values);
  } catch {
    result = undefined;
  }
  const primary = result?.outputs[0],
    breakdown = result?.outputs.slice(1) || [],
    format = (value: number, unit?: string, kind?: string) => {
      if (kind === 'percent')
        return new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 1 }).format(value);
      const text = new Intl.NumberFormat(language, { maximumFractionDigits: 2 }).format(value);
      return unit ? `${text} ${unit}` : text;
    },
    unitOf = (input: CalculatorSpec['inputs'][number]) =>
      input.unit || (input.type === 'percent' ? '%' : input.type === 'money' ? t('元') : ''),
    lines = () =>
      [primary && `${primary.label}: ${format(primary.value, primary.unit, primary.format)}`]
        .concat(breakdown.map((output) => `${output.label}: ${format(output.value, output.unit, output.format)}`))
        .filter(Boolean)
        .join('\n');
  return (
    <div className="block-calculator">
      <div className="block-calculator-inputs">
        {spec.inputs.map((input) => {
          const value = values[input.id] ?? input.value,
            ranged = input.min !== undefined && input.max !== undefined && input.max > input.min,
            step = input.step ?? (input.type === 'percent' ? 0.1 : 1),
            change = (next: number) =>
              setValues((current) => ({ ...current, [input.id]: Number.isFinite(next) ? next : input.value }));
          return (
            <label key={input.id} className="block-field">
              <span className="block-field-label">{input.label}</span>
              <span className="block-input-unit">
                <input
                  type="number"
                  inputMode="decimal"
                  value={value}
                  min={input.min}
                  max={input.max}
                  step={step}
                  onChange={(event) => change(Number(event.target.value))}
                />
                <em>{unitOf(input)}</em>
              </span>
              {ranged && (
                <input
                  type="range"
                  className="block-range"
                  aria-label={input.label}
                  value={value}
                  min={input.min}
                  max={input.max}
                  step={step}
                  onChange={(event) => change(Number(event.target.value))}
                />
              )}
            </label>
          );
        })}
      </div>
      {primary && (
        <div className="block-calculator-result" aria-live="polite">
          <div>
            <span>{primary.label}</span>
            <strong>{format(primary.value, primary.unit, primary.format)}</strong>
          </div>
          {breakdown.length > 0 && (
            <dl>
              {breakdown.map((output) => (
                <div key={output.label}>
                  <dt>{output.label}</dt>
                  <dd>{format(output.value, output.unit, output.format)}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
      )}
      <div className="block-actions">
        <button
          type="button"
          className="secondary-button"
          disabled={!result}
          onClick={() =>
            void navigator.clipboard.writeText(lines()).then(
              () => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1600);
              },
              () => setCopied(false),
            )
          }
        >
          <Icon name={copied ? 'check' : 'copy'} size={13} />
          {copied ? t('已复制') : t('复制结果')}
        </button>
        {spec.action && result && (
          <button
            type="button"
            className="secondary-button"
            onClick={() =>
              replyWith(
                spec.action!.template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) => {
                  if (name === 'result' && primary) return format(primary.value, primary.unit, primary.format);
                  const input = spec.inputs.find((item) => item.id === name);
                  return input ? `${format(values[name] ?? input.value)}${unitOf(input)}` : match;
                }),
                false,
              )
            }
          >
            {spec.action.label}
          </button>
        )}
        {spec.note && <span className="block-hint">{spec.note}</span>}
      </div>
    </div>
  );
}

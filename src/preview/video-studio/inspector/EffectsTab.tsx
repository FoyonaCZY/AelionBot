// 效果: the clip's effect stack, applied top to bottom. Add from the catalogue, switch each on or off, drag to
// reorder, remove, and set every parameter (with keyframes); the keying colour is one colour picker.
import { useEffect, useRef, useState } from 'react';
import type {
  VideoClipEffect,
  VideoEditOperation,
  VideoEffectPreset,
} from '../../../../shared/types/video-studio-types';
import {
  VIDEO_EFFECT_CATEGORIES,
  VIDEO_EFFECTS,
  videoEffectParams,
  videoEffectSpec,
  type VideoEffectParamSpec,
} from '../../../../shared/video/video-effects-catalog';
import { useI18n } from '../../../i18n';
import { Icon } from '../../../ui/Icon';
import { ColorInput, EmptyNote, KeyframeToggle, PropRow, SliderNumber, Switch } from '../fields';
import { Glyph } from '../glyphs';
import { keyframeControl, type ClipTabProps } from './keyframe-control';

/** The swatch look of an effect, for its tile: a CSS filter close to what it renders. */
export const EFFECT_LOOKS: Partial<Record<VideoEffectPreset, string>> = {
  'warm-film': 'sepia(0.35) saturate(1.3)',
  'soft-glow': 'brightness(1.12) contrast(0.88)',
  cinematic: 'contrast(1.25) saturate(0.8)',
  'teal-orange': 'hue-rotate(-12deg) saturate(1.35) contrast(1.1)',
  'bleach-bypass': 'saturate(0.45) contrast(1.35)',
  vintage: 'sepia(0.5) contrast(0.9) brightness(1.05)',
  cool: 'hue-rotate(18deg) saturate(0.9)',
  noir: 'grayscale(1) contrast(1.5)',
  faded: 'contrast(0.75) brightness(1.12) saturate(0.8)',
  grayscale: 'grayscale(1)',
  sepia: 'sepia(0.9)',
  invert: 'invert(1)',
  'color-adjust': 'saturate(1.15) contrast(1.05)',
  'color-balance': 'hue-rotate(-8deg) saturate(1.1)',
  brightness: 'brightness(1.25)',
  contrast: 'contrast(1.4)',
  saturate: 'saturate(1.6)',
  'hue-rotate': 'hue-rotate(60deg)',
  blur: 'blur(2px)',
  'directional-blur': 'blur(1.5px)',
  'zoom-blur': 'blur(1.5px) brightness(1.05)',
  sharpen: 'contrast(1.25)',
  vignette: 'brightness(0.85) contrast(1.1)',
  grain: 'contrast(1.1) saturate(0.9)',
  pixelate: 'blur(1px) contrast(1.4)',
  'rgb-split': 'hue-rotate(20deg) saturate(1.4)',
  posterize: 'contrast(1.6) saturate(1.3)',
  flip: 'none',
  'chroma-key': 'hue-rotate(90deg)',
  'luma-key': 'grayscale(0.6) contrast(1.5)',
};

/** The parameters a person sets: the hidden ones are the studio's own. */
const shownParams = (preset: VideoEffectPreset) =>
  videoEffectSpec(preset)?.params.filter((param) => !param.hidden) ?? [];

/** The edit that adds an effect at its defaults. */
export function addEffectOperation(clipId: string, preset: VideoEffectPreset): VideoEditOperation {
  const params = Object.fromEntries(
    Object.entries(videoEffectParams(preset)).filter(([id]) => shownParams(preset).some((param) => param.id === id)),
  );
  return {
    op: 'set_effect',
    clipId,
    preset,
    enabled: true,
    params,
    ...(typeof params.intensity === 'number' ? { intensity: params.intensity } : {}),
  };
}

export function EffectsTab(props: ClipTabProps) {
  const { t } = useI18n();
  const { clip, applyEdit, busy } = props;
  const effects = clip.effects ?? [];
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  return (
    <>
      <div className="vs-effects-head">
        <AddEffectMenu
          disabled={busy}
          onPick={(preset) => void applyEdit([addEffectOperation(clip.id, preset)], t('添加效果'))}
        />
      </div>
      {effects.length === 0 ? (
        <EmptyNote icon={<Glyph name="fx" size={18} />}>
          {t('还没有效果。从左侧效果库拖到片段上，或点上面的按钮添加')}
        </EmptyNote>
      ) : (
        <ol
          className="vs-effect-stack"
          onDragOver={(event) => {
            if (!dragging) return;
            event.preventDefault();
            const items = [...event.currentTarget.querySelectorAll<HTMLElement>(':scope > li')];
            const index = items.findIndex((item) => {
              const box = item.getBoundingClientRect();
              return event.clientY < box.top + box.height / 2;
            });
            setOver(index < 0 ? items.length : index);
          }}
          onDrop={(event) => {
            if (!dragging || over === null) return;
            event.preventDefault();
            const from = effects.findIndex((effect) => effect.id === dragging);
            const index = over > from ? over - 1 : over;
            if (from >= 0 && index !== from)
              void applyEdit([{ op: 'reorder_effect', clipId: clip.id, effectId: dragging, index }], t('调整效果顺序'));
            setDragging(null);
            setOver(null);
          }}
        >
          {effects.map((effect, index) => (
            <EffectCard
              key={effect.id}
              {...props}
              effect={effect}
              dropBefore={over === index && dragging !== effect.id}
              dropAfter={over === effects.length && index === effects.length - 1}
              collapsed={collapsed.has(effect.id)}
              onCollapse={() =>
                setCollapsed((current) => {
                  const next = new Set(current);
                  if (next.has(effect.id)) next.delete(effect.id);
                  else next.add(effect.id);
                  return next;
                })
              }
              onDragStart={() => setDragging(effect.id)}
              onDragEnd={() => {
                setDragging(null);
                setOver(null);
              }}
            />
          ))}
        </ol>
      )}
    </>
  );
}

function EffectCard({
  effect,
  dropBefore,
  dropAfter,
  collapsed,
  onCollapse,
  onDragStart,
  onDragEnd,
  ...props
}: ClipTabProps & {
  effect: VideoClipEffect;
  dropBefore: boolean;
  dropAfter: boolean;
  collapsed: boolean;
  onCollapse: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const { t } = useI18n();
  const { clip, applyEdit, busy } = props;
  const spec = videoEffectSpec(effect.preset);
  const values = videoEffectParams(effect.preset, effect.params);
  const enabled = effect.enabled !== false;
  const send = (operation: Partial<Extract<VideoEditOperation, { op: 'set_effect' }>>, label: string) =>
    void applyEdit(
      [{ op: 'set_effect', clipId: clip.id, preset: effect.preset, effectId: effect.id, ...operation }],
      label,
    );
  const paramOperation = (param: VideoEffectParamSpec, value: number): VideoEditOperation => {
    const params = Object.fromEntries(shownParams(effect.preset).map((item) => [item.id, values[item.id]!]));
    params[param.id] = value;
    return {
      op: 'set_effect',
      clipId: clip.id,
      preset: effect.preset,
      effectId: effect.id,
      params,
      ...(param.id === 'intensity' ? { intensity: value } : {}),
    };
  };
  const setParam = (param: VideoEffectParamSpec, value: number) =>
    void applyEdit([paramOperation(param, value)], t(spec?.label ?? '效果'));
  const colorIds: readonly string[] = spec?.colorParams ?? [];
  const hex = colorIds.length
    ? `#${colorIds
        .map((id) =>
          Math.round(values[id] ?? 0)
            .toString(16)
            .padStart(2, '0'),
        )
        .join('')}`
    : '';
  return (
    <li
      className={`vs-effect${enabled ? '' : ' is-off'}${dropBefore ? ' drop-before' : ''}${dropAfter ? ' drop-after' : ''}`}
    >
      <header
        draggable={!busy}
        onDragStart={(event) => {
          event.dataTransfer.effectAllowed = 'move';
          event.dataTransfer.setData('text/plain', effect.id);
          onDragStart();
        }}
        onDragEnd={onDragEnd}
      >
        <span className="vs-effect-grip" aria-hidden="true">
          <Glyph name="handle" size={12} />
        </span>
        <button type="button" className="vs-effect-name" aria-expanded={!collapsed} onClick={onCollapse}>
          <Icon name="chevron" size={12} />
          {t(spec?.label ?? effect.preset)}
        </button>
        <Switch
          checked={enabled}
          label={enabled ? t('停用效果') : t('启用效果')}
          disabled={busy}
          onChange={(next) => send({ enabled: next }, next ? t('启用效果') : t('停用效果'))}
        />
        <button
          type="button"
          className="vc-icon-btn is-sm"
          aria-label={t('删除效果')}
          title={t('删除效果')}
          disabled={busy}
          onClick={() => send({ remove: true }, t('删除效果'))}
        >
          <Icon name="close" size={13} />
        </button>
      </header>
      {!collapsed && (
        <div className="vs-effect-body">
          {colorIds.length === 3 && (
            <PropRow label={t('颜色')}>
              <ColorInput
                label={t('抠像颜色')}
                value={hex}
                disabled={busy}
                onCommit={(next) => {
                  const params = Object.fromEntries(
                    shownParams(effect.preset).map((item) => [item.id, values[item.id]!]),
                  );
                  colorIds.forEach((id, index) => {
                    params[id] = parseInt(next.slice(1 + index * 2, 3 + index * 2), 16);
                  });
                  send({ params }, t('抠像颜色'));
                }}
              />
            </PropRow>
          )}
          {shownParams(effect.preset)
            .filter((param) => !colorIds.includes(param.id))
            .map((param) =>
              param.toggle ? (
                <PropRow key={param.id} label={t(param.label)}>
                  <Switch
                    checked={(values[param.id] ?? 0) >= 0.5}
                    label={t(param.label)}
                    disabled={busy}
                    onChange={(next) => setParam(param, next ? 1 : 0)}
                  />
                </PropRow>
              ) : (
                <ParamRow
                  key={param.id}
                  {...props}
                  effect={effect}
                  param={param}
                  value={values[param.id] ?? param.default}
                  operation={(value) => paramOperation(param, value)}
                />
              ),
            )}
        </div>
      )}
    </li>
  );
}

function ParamRow({
  effect,
  param,
  value,
  operation,
  ...props
}: ClipTabProps & {
  effect: VideoClipEffect;
  param: VideoEffectParamSpec;
  value: number;
  operation: (value: number) => VideoEditOperation;
}) {
  const { t } = useI18n();
  const control = keyframeControl<number>({
    target: props.clip,
    property: 'effect',
    effect: { effectId: effect.id, param: param.id },
    keyframes: effect.keyframes?.[param.id],
    staticValue: value,
    staticOps: (next) => [operation(next)],
    props,
    label: t(param.label),
  });
  const decimals = param.step >= 1 ? 0 : param.step >= 0.1 ? 1 : 2;
  return (
    <PropRow
      label={t(param.label)}
      keyframe={
        <KeyframeToggle
          state={control.state}
          onToggle={control.toggle}
          onPrev={control.prev}
          onNext={control.next}
          disabled={!props.inside || props.busy}
        />
      }
    >
      <SliderNumber
        label={t(param.label)}
        value={control.value}
        min={param.min}
        max={param.max}
        step={param.step}
        precision={decimals}
        unit={param.unit}
        disabled={props.busy}
        onCommit={(next) => control.commit(next)}
      />
    </PropRow>
  );
}

/** The catalogue as a menu, by category. */
function AddEffectMenu({ onPick, disabled }: { onPick: (preset: VideoEffectPreset) => void; disabled: boolean }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [open]);
  return (
    <div className="vs-add-effect" ref={root}>
      <button
        type="button"
        className="vc-btn is-sm"
        disabled={disabled}
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Icon name="plus" size={14} />
        {t('添加效果')}
      </button>
      {open && (
        <div className="vs-menu vs-effect-menu" role="menu">
          {VIDEO_EFFECT_CATEGORIES.map((category) => (
            <div key={category.id} className="vs-menu-group">
              <span className="vs-menu-label">{t(category.label)}</span>
              <div className="vs-menu-grid">
                {VIDEO_EFFECTS.filter((effect) => effect.category === category.id).map((effect) => (
                  <button
                    key={effect.id}
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setOpen(false);
                      onPick(effect.id);
                    }}
                  >
                    {t(effect.label)}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

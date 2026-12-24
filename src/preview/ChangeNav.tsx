import { useEffect, useRef, useState } from 'react';
import { useI18n } from '../i18n';
import { PreviewIcon } from './PreviewIcon';

/** How many places a new version changed, and the way through them. */
export function ChangeNav({
  count,
  onShow,
  onDismiss,
}: {
  count: number;
  onShow: (index: number) => void;
  onDismiss: () => void;
}) {
  const { t } = useI18n(),
    [at, setAt] = useState(-1),
    show = useRef(onShow);
  show.current = onShow;
  useEffect(() => setAt(-1), [count]);
  if (!count) return null;
  const go = (step: number) => {
    const next = at < 0 ? (step > 0 ? 0 : count - 1) : (at + step + count) % count;
    setAt(next);
    show.current(next);
  };
  return (
    <div className="fp-tools fp-changes" role="group" aria-label={t('改动的地方')}>
      <span className="fp-changes-count">
        {at < 0 ? t('{count} 处改动', { count }) : t('改动 {at} / {count}', { at: at + 1, count })}
      </span>
      <button type="button" aria-label={t('上一处改动')} title={t('上一处改动')} onClick={() => go(-1)}>
        <PreviewIcon name="up" />
      </button>
      <button type="button" aria-label={t('下一处改动')} title={t('下一处改动')} onClick={() => go(1)}>
        <PreviewIcon name="down" />
      </button>
      <button type="button" aria-label={t('不再标出改动')} title={t('不再标出改动')} onClick={onDismiss}>
        <PreviewIcon name="close" />
      </button>
    </div>
  );
}

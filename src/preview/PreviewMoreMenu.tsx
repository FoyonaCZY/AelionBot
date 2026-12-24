import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useI18n } from '../i18n';
import { PreviewIcon } from './PreviewIcon';
import { previewMenuVisibility } from './PreviewPicker';

export interface PreviewMenuItem {
  key: string;
  label: string;
  icon?: string;
  shortcut?: string;
  disabled?: boolean;
  onSelect: () => void;
}
/** ⋯ in the preview's header: what is needed now and then. Groups are divided by a line. */
export function PreviewMoreMenu({ groups }: { groups: PreviewMenuItem[][] }) {
  const { t } = useI18n(),
    trigger = useRef<HTMLButtonElement>(null),
    menu = useRef<HTMLDivElement>(null),
    generation = useRef(0),
    [open, setOpen] = useState(false),
    [place, setPlace] = useState({ left: 0, top: 0 });
  const close = () => {
    generation.current++;
    setOpen(false);
    void previewMenuVisibility(false);
  };
  const show = async () => {
    if (open) {
      close();
      return;
    }
    const request = ++generation.current;
    // A web page is drawn over the app; it gives way to a picture of itself while a menu is open.
    await previewMenuVisibility(true);
    if (request !== generation.current || !trigger.current) return;
    const r = trigger.current.getBoundingClientRect();
    setPlace({ left: Math.max(8, Math.min(r.right - 232, innerWidth - 240)), top: r.bottom + 6 });
    setOpen(true);
  };
  useLayoutEffect(() => {
    if (!open) return;
    menu.current?.showPopover();
    menu.current?.querySelector<HTMLButtonElement>('[role=menuitem]:not(:disabled)')?.focus();
  }, [open]);
  useEffect(
    () => () => {
      generation.current++;
      void previewMenuVisibility(false);
    },
    [],
  );
  useEffect(() => {
    if (!open) return;
    window.addEventListener('resize', close);
    return () => window.removeEventListener('resize', close);
  }, [open]);
  return (
    <>
      <button
        ref={trigger}
        type="button"
        className="fp-more"
        aria-label={t('更多')}
        title={t('更多')}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => void show()}
      >
        <PreviewIcon name="more" />
      </button>
      {open &&
        createPortal(
          <div
            ref={menu}
            popover="auto"
            role="menu"
            aria-label={t('更多')}
            className="fp-menu"
            style={place}
            onToggle={(event) => {
              if ((event.nativeEvent as ToggleEvent).newState === 'closed') close();
            }}
            onKeyDown={(event) => {
              event.stopPropagation();
              const items = [...menu.current!.querySelectorAll<HTMLButtonElement>('[role=menuitem]:not(:disabled)')],
                at = items.indexOf(document.activeElement as HTMLButtonElement),
                next = {
                  ArrowDown: (at + 1) % items.length,
                  ArrowUp: (at + items.length - 1) % items.length,
                  Home: 0,
                  End: items.length - 1,
                }[event.key];
              if (next !== undefined) {
                event.preventDefault();
                items[next]?.focus();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                close();
                trigger.current?.focus();
              }
            }}
          >
            {groups
              .filter((group) => group.length)
              .map((group, i) => (
                <Fragment key={i}>
                  {i > 0 && <hr />}
                  {group.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      role="menuitem"
                      disabled={item.disabled}
                      onClick={() => {
                        close();
                        trigger.current?.focus();
                        item.onSelect();
                      }}
                    >
                      {item.icon && <PreviewIcon name={item.icon} />}
                      <span>{item.label}</span>
                      {item.shortcut && <kbd>{item.shortcut}</kbd>}
                    </button>
                  ))}
                </Fragment>
              ))}
          </div>,
          document.body,
        )}
    </>
  );
}

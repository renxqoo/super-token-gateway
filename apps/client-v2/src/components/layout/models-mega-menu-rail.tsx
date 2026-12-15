import {
  ArrowUpRight,
  AudioLines,
  Clapperboard,
  Image as ImageIcon,
  LayoutGrid,
  LetterText,
  Sparkles,
  Tags,
  Terminal,
} from 'lucide-react';
import { useCallback, useEffect, useRef, type KeyboardEvent } from 'react';
import { cn } from '../../lib/cn';
import { useFormatter } from '../../lib/i18n';
import { PublishedLink, usePublishedSite } from '../../modules/site';
import { MEGA_MENU_MODALITIES, type ModalityKey } from './models-mega-menu-data';
import { useHeaderLabels } from './site-header-labels';

const icons = {
  directory: LayoutGrid,
  text: LetterText,
  image: ImageIcon,
  video: Clapperboard,
  audio: AudioLines,
};

function MenuShortcuts({ onClose }: { onClose: () => void }) {
  const shortcuts = usePublishedSite()?.header.quickMenu?.shortcuts ?? [];
  const symbols = { sparkles: Sparkles, terminal: Terminal, tags: Tags };
  if (shortcuts.length === 0) return null;
  return (
    <div className="mt-4 space-y-1 border-t border-border pt-3">
      {shortcuts.map(({ id, link, icon, description }) => {
        const Icon = symbols[icon];
        return (
          <PublishedLink
            key={id}
            link={link}
            onNavigate={onClose}
            className="group flex items-start gap-3 rounded-xl px-3 py-2 text-foreground hover:bg-surface-low motion-safe:transition-colors"
          >
            <Icon className="mt-0.5 size-[18px] shrink-0" aria-hidden="true" />
            <span className="flex-1 wrap-anywhere">
              <span className="block text-sm leading-5 font-semibold">{link.label}</span>
              {description && (
                <span className="mt-1 block text-xs text-on-surface-variant">{description}</span>
              )}
            </span>
            <ArrowUpRight
              className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-foreground rtl:-rotate-90"
              aria-hidden="true"
            />
          </PublishedLink>
        );
      })}
    </div>
  );
}

export function MegaMenuRail({
  modality,
  counts,
  onSelect,
  onClose,
}: {
  modality: ModalityKey;
  counts?: Record<string, number>;
  onSelect: (next: ModalityKey) => void;
  onClose: () => void;
}) {
  const labels = useHeaderLabels();
  const modalities = MEGA_MENU_MODALITIES.flatMap(({ key }) => {
    const label = labels(key);
    return label ? [{ key, label }] : [];
  });
  const format = useFormatter();
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const hover = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelHover = useCallback(() => {
    if (hover.current !== null) clearTimeout(hover.current);
    hover.current = null;
  }, []);

  useEffect(() => cancelHover, [cancelHover]);

  function select(key: ModalityKey) {
    cancelHover();
    onSelect(key);
  }

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = modalities.length;
    let next: number;
    switch (event.key) {
      case 'ArrowDown':
        next = (index + 1) % count;
        break;
      case 'ArrowUp':
        next = (index + count - 1) % count;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = count - 1;
        break;
      default:
        return;
    }
    event.preventDefault();
    select(modalities[next].key);
    buttons.current[next]?.focus();
  }

  return (
    <aside className="flex w-[240px] shrink-0 flex-col justify-between border-e border-border pe-5 xl:w-[280px] xl:pe-7">
      <div>
        <h2 className="mb-4 flex min-h-9 items-center ps-3 text-xs font-semibold tracking-wider text-on-surface-variant uppercase">
          {labels('explore')}
        </h2>
        <div role="group" aria-label={labels('explore')} className="space-y-1.5">
          {modalities.map(({ key, label }, index) => {
            const Icon = icons[key];
            const active = key === modality;
            const count = counts?.[key];
            return (
              <button
                key={key}
                ref={(node) => {
                  buttons.current[index] = node;
                }}
                type="button"
                aria-pressed={active}
                onKeyDown={(event) => navigate(event, index)}
                onPointerEnter={(event) => {
                  cancelHover();
                  if (event.pointerType === 'mouse' && !active)
                    hover.current = setTimeout(() => select(key), 120);
                }}
                onPointerLeave={cancelHover}
                onPointerCancel={cancelHover}
                onClick={() => select(key)}
                className={cn(
                  'flex min-h-11 w-full items-center gap-3 rounded-xl px-3 py-2 text-start text-sm leading-5 motion-safe:transition-colors',
                  active
                    ? 'bg-primary font-semibold text-primary-foreground'
                    : 'font-medium text-on-surface hover:bg-surface-low hover:text-foreground',
                )}
              >
                <Icon className="size-[18px] shrink-0" strokeWidth={1.8} aria-hidden="true" />
                <span className="flex-1 wrap-anywhere">{label}</span>
                {count !== undefined && (
                  <span
                    className={cn(
                      'min-w-7 rounded-full px-1.5 text-center text-xs leading-5 font-medium tabular-nums',
                      active ? 'bg-primary-foreground/15' : 'text-muted-foreground',
                    )}
                  >
                    {format.number(count)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
      <MenuShortcuts onClose={onClose} />
    </aside>
  );
}

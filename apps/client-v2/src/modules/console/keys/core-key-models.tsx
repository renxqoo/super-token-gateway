'use client';

import { Popover } from '@base-ui/react/popover';
import { useContext } from 'react';
import { Button } from '../../../components/ui/button';
import { Icon } from '../../../components/ui/icon';
import { OverlayContainer } from '../../../components/ui/overlay-container';
import { useFormatter, useTranslations } from '../../../lib/i18n';

export function CoreKeyModels({ models }: { models: string[] }) {
  const t = useTranslations('console.keyPage');
  const filters = useTranslations('analytics.filters');
  const creation = useTranslations('keyCreation');
  const format = useFormatter();
  const container = useContext(OverlayContainer);
  if (models.length === 0) {
    return (
      <span className="text-[12.5px] font-medium whitespace-nowrap text-on-surface-variant">
        {filters('allModels')}
      </span>
    );
  }
  return (
    <Popover.Root modal="trap-focus">
      <Popover.Trigger
        render={<Button variant="ghost" />}
        className="h-6.5 min-h-6.5 max-w-52 justify-start gap-1.5 rounded-full bg-secondary-container/70 px-2.5 py-0.5 text-start text-[11.5px] font-medium text-on-secondary-container hover:bg-secondary-container focus-visible:outline-2 focus-visible:outline-ring"
      >
        <code dir="ltr" className="min-w-0 truncate font-mono-tabular">
          {models[0]}
        </code>
        {models.length > 1 && (
          <>
            <span aria-hidden="true" dir="ltr" className="shrink-0 font-semibold tabular-nums">
              +{format.number(models.length - 1)}
            </span>
            <span className="sr-only">{creation('moreModels', { count: models.length - 1 })}</span>
          </>
        )}
        <Icon name="chevron-down" className="ms-0.5 shrink-0 opacity-70 [&_svg]:size-3" />
      </Popover.Trigger>
      <Popover.Portal container={container}>
        <Popover.Positioner
          side="bottom"
          align="start"
          sideOffset={8}
          collisionPadding={12}
          className="z-80 max-w-[calc(100vw-24px)]"
        >
          <Popover.Popup className="flex max-h-[min(80dvh,var(--available-height))] w-96 max-w-[min(calc(100vw-24px),var(--available-width))] flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg outline-none">
            <div className="flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2.5">
              <Popover.Title className="text-sm font-medium">
                {t('models')}{' '}
                <span className="font-normal tabular-nums text-muted-foreground">
                  ({format.number(models.length)})
                </span>
              </Popover.Title>
              <Popover.Close
                render={<Button variant="ghost" size="icon" />}
                className="size-8 min-h-8 rounded-md focus-visible:outline-2 focus-visible:outline-ring"
                aria-label={t('close')}
              >
                <Icon name="x" className="[&_svg]:size-3.5" />
              </Popover.Close>
            </div>
            <ul
              tabIndex={0}
              aria-label={t('models')}
              className="max-h-72 min-h-0 overflow-y-auto overscroll-contain p-2 text-xs focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
            >
              {models.map((model, index) => (
                <li
                  key={`${model}-${index}`}
                  className="rounded-md px-2.5 py-2 even:bg-surface-subtle"
                >
                  <code dir="ltr" className="block leading-5 whitespace-normal wrap-anywhere">
                    {model}
                  </code>
                </li>
              ))}
            </ul>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

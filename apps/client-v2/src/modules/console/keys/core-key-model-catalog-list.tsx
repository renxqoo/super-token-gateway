'use client';

import { cn } from '../../../lib/cn';
import { useTranslations } from '../../../lib/i18n';
import type { KeyModelModality, KeyModelOption } from './core-keys-contract';
import { vendorDotClass } from './key-form-helpers';

export const MODALITY_KEYS: Record<KeyModelModality, string> = {
  text: 'modelTypeText',
  image: 'modelTypeImage',
  video: 'modelTypeVideo',
  audio: 'modelTypeAudio',
  embedding: 'modelTypeEmbedding',
};

export interface GroupedModels {
  vendor: string;
  items: KeyModelOption[];
}

function ModelRow({
  model,
  checked,
  disabled,
  onToggle,
}: {
  model: KeyModelOption;
  checked: boolean;
  disabled: boolean;
  onToggle: (checked: boolean) => void;
}) {
  const t = useTranslations('console.keyPage');
  const creation = useTranslations('keyCreation');
  return (
    <label
      title={model.displayName ? `${model.displayName} (${model.id})` : model.id}
      className={cn(
        'flex min-h-10 cursor-pointer items-center gap-3 border-b border-border/50 px-3.5 py-2 text-xs transition-colors last:border-b-0',
        checked ? 'bg-secondary/70' : 'hover:bg-surface-subtle',
        (!model.available || disabled) && 'cursor-not-allowed opacity-50',
      )}
    >
      <input
        type="checkbox"
        className="size-4 shrink-0 accent-primary"
        aria-label={model.id}
        checked={checked}
        disabled={disabled || !model.available}
        onChange={(event) => onToggle(event.target.checked)}
      />
      <code dir="ltr" className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-foreground">
        {model.id}
      </code>
      <span className="flex shrink-0 items-center gap-2">
        {model.available ? (
          model.modality && (
            <span className="rounded bg-surface px-1.5 py-0.5 text-[11px] text-muted-foreground">
              {t(MODALITY_KEYS[model.modality])}
            </span>
          )
        ) : (
          <span className="rounded bg-rose-50 px-1.5 py-0.5 text-[11px] text-rose-700">
            {creation('unavailable')}
          </span>
        )}
      </span>
    </label>
  );
}

export function CatalogListBody({
  groups,
  showGroupHeaders,
  chosenIds,
  disabled,
  onToggleModel,
  onToggleGroup,
}: {
  groups: GroupedModels[];
  showGroupHeaders: boolean;
  chosenIds: ReadonlySet<string>;
  disabled: boolean;
  onToggleModel: (id: string, checked: boolean) => void;
  onToggleGroup: (ids: string[], check: boolean) => void;
}) {
  const t = useTranslations('console.keyPage');
  return (
    <>
      {groups.map((group) => {
        const selectable = group.items.filter((item) => item.available).map((item) => item.id);
        const checkedCount = selectable.filter((id) => chosenIds.has(id)).length;
        const allChecked = selectable.length > 0 && checkedCount === selectable.length;
        return (
          <div key={group.vendor}>
            {showGroupHeaders && (
              <div className="sticky top-0 z-10 flex items-center justify-between gap-2 border-b bg-surface-subtle/95 px-3.5 py-1.5 text-xs backdrop-blur-xs">
                <div className="flex items-center gap-2 font-semibold text-foreground">
                  <span
                    aria-hidden="true"
                    className={cn('size-2 rounded-full', vendorDotClass(group.vendor))}
                  />
                  <span>{group.vendor}</span>
                  <span className="font-normal text-muted-foreground tabular-nums">
                    {checkedCount}/{group.items.length}
                  </span>
                </div>
                {selectable.length > 0 && (
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => onToggleGroup(selectable, !allChecked)}
                    className="rounded px-2 py-0.5 text-xs font-medium text-blue-700 hover:bg-blue-50 dark:text-brand dark:hover:bg-surface-high disabled:opacity-40"
                  >
                    {allChecked ? t('modelGroupClear') : t('modelGroupSelectAll')}
                  </button>
                )}
              </div>
            )}
            {group.items.map((model) => (
              <ModelRow
                key={model.id}
                model={model}
                checked={chosenIds.has(model.id)}
                disabled={disabled}
                onToggle={(checked) => onToggleModel(model.id, checked)}
              />
            ))}
          </div>
        );
      })}
    </>
  );
}

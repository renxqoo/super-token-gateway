'use client';

import { Select as SelectPrimitive } from '@base-ui/react/select';
import { useContext, type AriaAttributes } from 'react';
import { OverlayContainer } from './overlay-container';
import { Icon } from './icon';
import { cn } from '../../lib/cn';

interface SelectProps extends Pick<AriaAttributes, 'aria-invalid' | 'aria-describedby'> {
  value: string | null;
  onValueChange: (value: string) => void;
  options: { value: string; label: string }[];
  label: string;
  className?: string;
  popupClassName?: string;
  disabled?: boolean;
}

export function Select({
  value,
  onValueChange,
  options,
  label,
  className,
  popupClassName,
  disabled,
  ...feedback
}: SelectProps) {
  const container = useContext(OverlayContainer);
  return (
    <SelectPrimitive.Root
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        if (next !== null) onValueChange(next);
      }}
      items={options}
    >
      <SelectPrimitive.Trigger
        {...feedback}
        aria-label={label}
        className={cn(
          'inline-flex min-h-10 min-w-32 items-center justify-between gap-3 rounded-xl bg-surface-low px-3.5 py-2 text-xs font-medium text-foreground transition-colors hover:bg-surface-container focus-visible:bg-surface-lowest',
          className,
        )}
      >
        <SelectPrimitive.Value />
        <SelectPrimitive.Icon>
          <Icon name="chevron-down" className="text-muted-foreground [&_svg]:size-3.5" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal container={container}>
        <SelectPrimitive.Positioner sideOffset={6} alignItemWithTrigger={false} className="z-110">
          <SelectPrimitive.Popup
            className={cn(
              'max-h-(--available-height) min-w-(--anchor-width) overflow-y-auto rounded-2xl bg-popover p-1.5 text-popover-foreground shadow-popover',
              popupClassName,
            )}
          >
            <SelectPrimitive.List>
              {options.map((option) => (
                <SelectPrimitive.Item
                  key={option.value}
                  value={option.value}
                  className="flex min-h-10 cursor-pointer items-center justify-between gap-6 rounded-xl px-3 text-sm outline-none data-highlighted:bg-surface-low"
                >
                  <SelectPrimitive.ItemText>{option.label}</SelectPrimitive.ItemText>
                  <SelectPrimitive.ItemIndicator>
                    <Icon name="check" className="text-brand-teal [&_svg]:size-3.5" />
                  </SelectPrimitive.ItemIndicator>
                </SelectPrimitive.Item>
              ))}
            </SelectPrimitive.List>
          </SelectPrimitive.Popup>
        </SelectPrimitive.Positioner>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  );
}

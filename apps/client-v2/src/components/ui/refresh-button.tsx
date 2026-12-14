'use client';

import type { ComponentProps } from 'react';
import { Button } from './button';
import { Icon } from './icon';

type RefreshButtonProps = Omit<ComponentProps<typeof Button>, 'aria-busy'> & {
  pending: boolean;
};

export function RefreshButton({ pending, disabled, children, ...props }: RefreshButtonProps) {
  return (
    <Button {...props} disabled={pending || disabled} aria-busy={pending}>
      <Icon
        name="refresh"
        className={pending ? 'motion-safe:animate-spin [&_svg]:size-4' : '[&_svg]:size-4'}
      />
      {children}
    </Button>
  );
}

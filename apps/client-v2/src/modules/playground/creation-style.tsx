'use client';

import { createContext, useContext, type ComponentProps } from 'react';
import { cn } from '../../lib/cn';
import { Dialog } from '../../components/ui/dialog';

export const CreationStyle = createContext(false);

export function MediaDialog(props: ComponentProps<typeof Dialog>) {
  const creation = useContext(CreationStyle);
  return (
    <Dialog
      {...props}
      className={cn(creation && 'rounded-3xl bg-card text-foreground', props.className)}
    />
  );
}

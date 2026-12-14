import { cva } from 'class-variance-authority';

export const buttonVariants = cva(
  'inline-flex min-h-10 max-w-full items-center justify-center gap-2 rounded-full border border-transparent px-5 py-2 text-sm leading-5 font-semibold text-center whitespace-normal active:scale-[.98] [&_svg]:size-4',
  {
    variants: {
      variant: {
        default:
          'bg-primary text-primary-foreground shadow-pill hover:bg-primary-hover focus-visible:bg-primary-hover',
        secondary:
          'bg-surface-low text-foreground hover:bg-surface-container focus-visible:bg-surface-container',
        glass:
          'bg-surface-lowest/90 text-foreground backdrop-blur-xl shadow-pill hover:bg-surface-lowest dark:bg-surface-low/90 dark:hover:bg-surface-container',
        outline:
          'border-border bg-surface-lowest text-foreground shadow-pill hover:bg-surface-low focus-visible:bg-surface-low',
        ghost:
          'bg-transparent text-muted-foreground hover:bg-surface-low hover:text-foreground focus-visible:bg-surface-low focus-visible:text-foreground',
        destructive: 'bg-destructive text-destructive-foreground shadow-pill hover:opacity-90',
      },
      size: {
        sm: 'min-h-8 px-3.5 py-1.5 text-xs',
        default: 'min-h-10 px-5 py-2 text-sm',
        lg: 'min-h-12 px-6 py-3 text-sm',
        icon: 'size-10 shrink-0 rounded-full p-0',
      },
    },
    defaultVariants: { variant: 'default', size: 'default' },
  },
);

'use client';

import { Moon, Sun } from 'lucide-react';
import { cn } from '../../lib/cn';
import { useTheme } from './theme-provider';

export function ThemeToggle({
  className,
  label = 'Toggle theme',
  variant = 'pill',
}: {
  className?: string;
  label?: string;
  variant?: 'pill' | 'console' | 'plain';
}) {
  const { theme, toggleTheme } = useTheme();
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={theme === 'dark'}
      onClick={toggleTheme}
      className={cn(
        'inline-flex size-9 shrink-0 items-center justify-center rounded-full text-[#475569] transition-colors hover:text-[#0B0E14] dark:text-on-surface-variant dark:hover:text-foreground',
        variant === 'pill' &&
          'bg-white/80 backdrop-blur-xl shadow-[0_8px_24px_rgba(15,23,42,0.06)] ring-1 ring-white/70 hover:bg-white dark:bg-obsidian-elevated/85 dark:ring-white/10 dark:hover:bg-surface-container',
        variant === 'console' && 'bg-surface-lowest ambient-card hover:bg-surface-low',
        variant === 'plain' && 'hover:bg-foreground/5',
        className,
      )}
    >
      {theme === 'dark' ? (
        <Moon className="size-4" aria-hidden="true" />
      ) : (
        <Sun className="size-4" aria-hidden="true" />
      )}
    </button>
  );
}

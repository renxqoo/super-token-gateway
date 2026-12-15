import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

const mergeClasses = extendTailwindMerge({
  extend: {
    theme: {
      radius: ['control', 'card', 'panel', 'action', 'tab'],
      font: ['body', 'heading', 'code'],
      text: ['hero', 'section', 'closing'],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return mergeClasses(clsx(inputs));
}

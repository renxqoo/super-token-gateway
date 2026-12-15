import { cn } from '../../lib/cn';

function resolveTowerFill(tone: 'light' | 'dark' | 'monochrome') {
  if (tone === 'dark') return '#FFFFFF';
  return 'currentColor';
}

function resolveDiamondClass(tone: 'light' | 'dark' | 'monochrome') {
  if (tone === 'monochrome') return 'fill-current';
  if (tone === 'dark') return 'fill-[#38BDF8] dark:fill-foreground';
  return 'fill-brand-teal';
}

export function BrandMark({
  className,
  tone = 'light',
}: {
  className?: string;
  tone?: 'light' | 'dark' | 'monochrome';
}) {
  const towerFill = resolveTowerFill(tone);
  const diamondClass = resolveDiamondClass(tone);
  return (
    <svg
      aria-hidden="true"
      className={cn('size-6 shrink-0', className)}
      fill="none"
      viewBox="0 0 100 100"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M 14 85 L 50 13 L 69 51 L 53 51 L 50 45 L 30 85 Z" fill={towerFill} />
      <path d="M 73 59 L 86 85 L 70 85 L 57 59 Z" fill={towerFill} />
      <path d="M 50 61 L 58 69 L 50 77 L 42 69 Z" className={diamondClass} />
    </svg>
  );
}

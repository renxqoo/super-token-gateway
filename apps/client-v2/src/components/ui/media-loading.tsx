import { cn } from '../../lib/cn';
import { Spinner } from './spinner';

export function MediaLoading({ label, className }: { label: string; className?: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      aria-busy="true"
      className={cn(
        'relative grid aspect-square w-full place-items-center overflow-hidden rounded-lg bg-white/5',
        className,
      )}
    >
      <div className="absolute inset-0 bg-linear-to-br from-white/5 via-white/10 to-transparent motion-safe:animate-pulse" />
      <Spinner
        role="presentation"
        aria-label={undefined}
        aria-hidden="true"
        className="relative size-6 text-white/65 motion-reduce:animate-none"
      />
    </div>
  );
}

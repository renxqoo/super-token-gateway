import type { ReactNode } from 'react';

export function ConsolePageHeading({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <h1 className="font-heading text-[28px] leading-tight font-bold tracking-tight text-foreground max-md:text-2xl">
          {title}
        </h1>
        {description && (
          <p className="mt-1 text-sm leading-5 text-on-surface-variant">{description}</p>
        )}
      </div>
      {children && (
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">{children}</div>
      )}
    </div>
  );
}

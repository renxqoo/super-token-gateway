import type { SVGProps } from 'react';
import { iconPaths } from './icon-paths';
import { cn } from '../../lib/cn';

interface IconProps extends SVGProps<SVGSVGElement> {
  name: string;
}

export function Icon({ name, className, ...props }: IconProps) {
  return (
    <span
      data-icon={name}
      className={cn('inline-flex shrink-0 items-center justify-center', className)}
    >
      <svg
        className="block size-[18px]"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        {...props}
      >
        {iconPaths[name] ?? iconPaths['code']}
      </svg>
    </span>
  );
}

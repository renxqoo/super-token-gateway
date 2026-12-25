import { type SVGProps } from 'react'
import { cn } from '../lib/utils'

export function Logo({ className, ...props }: SVGProps<SVGSVGElement>) {
  return (
    <span
      className={cn(
        'inline-flex size-8 shrink-0 items-center justify-center rounded-lg shadow-xs',
        className
      )}
      style={{
        background:
          'linear-gradient(135deg, var(--brand-primary) 0%, var(--brand-gradient-end) 100%)',
      }}
    >
      <svg
        id='super-token-gateway-logo'
        viewBox='0 0 24 24'
        xmlns='http://www.w3.org/2000/svg'
        className='size-4 text-white'
        fill='none'
        stroke='currentColor'
        strokeWidth='1.9'
        strokeLinecap='round'
        strokeLinejoin='round'
        aria-hidden='true'
        {...props}
      >
        <title>Super Token Gateway</title>
        <polygon points='12 2.5 20.5 7.25 20.5 16.75 12 21.5 3.5 16.75 3.5 7.25 12 2.5' />
        <polyline points='3.5 7.25 12 12 20.5 7.25' />
        <line x1='12' y1='21.5' x2='12' y2='12' />
      </svg>
    </span>
  )
}

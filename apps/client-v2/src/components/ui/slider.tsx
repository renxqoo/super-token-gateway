import type { ComponentProps, CSSProperties } from 'react';
import { cn } from '../../lib/cn';

type SliderProps = Omit<
  ComponentProps<'input'>,
  'type' | 'defaultValue' | 'value' | 'min' | 'max'
> & {
  value: number;
  min: number;
  max: number;
};

export function Slider({ value, min, max, className, style, ...props }: SliderProps) {
  const fill = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  const rangeStyle: CSSProperties & { '--range-fill': string } = {
    ...style,
    '--range-fill': `${fill}%`,
  };
  return (
    <input
      type="range"
      min={min}
      max={max}
      value={value}
      style={rangeStyle}
      className={cn(
        '[--range-direction:to_right] rtl:[--range-direction:to_left] block h-7 w-full cursor-pointer appearance-none bg-transparent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40 [&::-moz-range-progress]:h-1.5 [&::-moz-range-progress]:rounded-full [&::-moz-range-progress]:bg-brand-secondary [&::-moz-range-thumb]:size-5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-[3px] [&::-moz-range-thumb]:border-surface-lowest [&::-moz-range-thumb]:bg-foreground [&::-moz-range-thumb]:shadow-sm [&::-moz-range-track]:h-1.5 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-surface-container [&::-webkit-slider-runnable-track]:h-1.5 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-[linear-gradient(var(--range-direction),var(--brand-secondary)_var(--range-fill),var(--surface-container)_var(--range-fill))] [&::-webkit-slider-thumb]:-mt-[7px] [&::-webkit-slider-thumb]:size-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-[3px] [&::-webkit-slider-thumb]:border-surface-lowest [&::-webkit-slider-thumb]:bg-foreground [&::-webkit-slider-thumb]:shadow-[0_2px_8px_rgba(12,15,16,0.25)] [&::-webkit-slider-thumb]:transition-transform hover:[&::-webkit-slider-thumb]:scale-110',
        className,
      )}
      {...props}
    />
  );
}

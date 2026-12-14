import { Info } from 'lucide-react';
import { cn } from '../../lib/cn';
import type { CreationModel } from './contract';

export function ModelMark({ model, large }: { model: CreationModel; large?: boolean }) {
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-4 shrink-0 place-items-center text-base text-on-surface-variant',
        large && 'size-10 overflow-hidden rounded-xl bg-card font-bold',
      )}
    >
      {model.logo ? (
        <img src={model.logo} alt="" className="size-full object-contain" />
      ) : (
        model.name.trim().slice(0, 1)
      )}
    </span>
  );
}

export function ModelBadges({ badges }: { badges: CreationModel['badges'] }) {
  return badges.map(({ kind, label }) => (
    <span
      key={kind}
      className={cn(
        'shrink-0 rounded px-1 py-0.5 text-[10px] leading-none font-semibold text-black',
        kind === 'new' ? 'bg-[#e975f5]' : 'bg-[#ff9138]',
      )}
    >
      {label}
    </span>
  ));
}

export function ModelInformation({ summary }: { summary: string }) {
  return summary ? (
    <span title={summary} className="inline-flex shrink-0 text-[#a3a3a3]">
      <Info aria-hidden className="size-3.5" />
    </span>
  ) : null;
}

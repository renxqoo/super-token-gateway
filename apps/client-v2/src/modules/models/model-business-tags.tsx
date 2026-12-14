import { cn } from '../../lib/cn';
import type { PublishedModelCard } from './published-model-contract';

export function ModelBusinessTags({
  tags,
  presentation = 'default',
}: {
  tags: PublishedModelCard['tags'];
  presentation?: 'default' | 'detail';
}) {
  if (tags.length === 0) return null;
  return (
    <ul className={cn('flex flex-wrap gap-1.5', presentation === 'default' && 'mt-2')}>
      {tags.map((tag) => (
        <li
          key={tag.id}
          title={tag.description ?? undefined}
          className={cn(
            'text-xs leading-5 text-muted-foreground',
            presentation === 'detail'
              ? 'rounded-md border border-border bg-foreground/4 px-2.5 py-0.5 text-on-surface-variant'
              : 'rounded-full bg-muted px-2 py-0.5',
          )}
        >
          {tag.name}
        </li>
      ))}
    </ul>
  );
}

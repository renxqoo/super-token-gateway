import { useTranslations } from '../../lib/i18n';
import { Spinner } from '../../components/ui/spinner';
import { cn } from '../../lib/cn';

export function DeferredPopoverStatus({
  failed,
  className,
}: {
  failed: boolean;
  className?: string;
}) {
  const auth = useTranslations('auth');
  const catalog = useTranslations('catalog');
  return (
    <div
      role="status"
      className={cn(
        'z-80 inline-flex min-w-40 items-center gap-2 rounded-lg border bg-popover p-3 text-xs text-popover-foreground shadow-lg',
        className,
      )}
    >
      {failed ? (
        <>
          <span>{auth('errors.network')}</span>
          <span className="shrink-0">{auth('retry')}</span>
        </>
      ) : (
        <>
          <Spinner className="size-4" aria-hidden="true" role="presentation" />
          <span>{catalog('loadingMore')}</span>
        </>
      )}
    </div>
  );
}

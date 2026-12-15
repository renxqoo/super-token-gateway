import { localizedPath } from '../../../lib/localized-path';
import { useLocale, useTranslations } from '../../../lib/i18n';
import { Spinner } from '../../../components/ui/spinner';
import { PriceAmount } from '../pricing/price-amount';
import type { ModelQuoteResource } from '../model-runtime-contract';

export function PublishedModelPricing({
  modelId,
  quotes,
  showNotice = true,
}: {
  modelId: string;
  quotes: ModelQuoteResource;
  showNotice?: boolean;
}) {
  const catalog = useTranslations('catalog');
  const errors = useTranslations('auth.errors');
  const content = useTranslations('cmsModel');
  const locale = useLocale();
  if (quotes.status === 'pending')
    return (
      <div className="mt-5 min-h-10 text-xs text-inherit">
        <div
          role="status"
          aria-label={catalog('loadingMore')}
          className="grid min-h-10 place-items-center [@media(scripting:none)]:hidden"
        >
          <Spinner aria-hidden="true" role="presentation" className="size-4" />
        </div>
        <noscript>
          <a
            href={localizedPath(locale, '/pricing?pricing=full#model-rates')}
            className="underline underline-offset-4"
          >
            {content('pricing')}
          </a>
        </noscript>
      </div>
    );
  if (quotes.status === 'unavailable')
    return (
      <p role="status" className="mt-5 text-xs text-inherit">
        {errors('network')}
      </p>
    );
  const quote = quotes.quotes.find((entry) => entry.id === modelId);
  if (!quote) return null;
  return (
    <div className="mt-5 space-y-2 text-xs">
      <dl className="space-y-2">
        {[
          { label: catalog('input'), amount: quote.inputPricePerMillion },
          { label: catalog('output'), amount: quote.outputPricePerMillion },
        ].map(({ label, amount }) => (
          <div key={label} className="flex flex-wrap justify-between gap-2">
            <dt className="text-text-tertiary">{label}</dt>
            <dd className="min-w-0 break-all text-end">
              <PriceAmount unit="million_tokens" minimum={amount} />
            </dd>
          </div>
        ))}
      </dl>
      {showNotice && (
        <p className="text-[10px] text-text-tertiary">{catalog('publicQuoteNotice')}</p>
      )}
    </div>
  );
}

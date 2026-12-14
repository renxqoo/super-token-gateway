import { Table } from '../../../components/ui/table';
import { useTranslations } from '../../../lib/i18n';
import { hasPricingConditions, type PricingRate } from './pricing-data';
import { PriceAmount } from './price-amount';
import { PriceCategory, PriceConditions } from './price-rate-labels';

export function RateTable({ rates }: { rates: readonly PricingRate[] }) {
  const content = useTranslations('cmsModel');
  const conditions = rates.some(hasPricingConditions);
  return (
    <Table
      tabIndex={0}
      className="text-sm text-muted-foreground [&_th]:border-border [&_th]:px-3 [&_td]:border-border [&_td]:px-3 [&_thead_th]:bg-surface [&_thead_th]:py-2.5 [&_thead_th]:text-sm [&_thead_th]:font-normal [&_tbody_th]:border-e [&_tbody_th]:bg-transparent [&_tbody_th]:py-2.5 [&_tbody_th]:font-normal [&_tbody_th]:text-foreground [&_tbody_td]:py-2.5 [&_tbody_tr:last-child>*]:border-b-0 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
    >
      <caption className="sr-only">{content('pricing')}</caption>
      <thead>
        <tr>
          <th scope="col" className="border-e text-start">
            {content('priceOption')}
          </th>
          {conditions && (
            <th scope="col" className="text-start">
              {content('priceConditions')}
            </th>
          )}
          <th scope="col" className="text-center">
            {content('priceAmount')}
          </th>
        </tr>
      </thead>
      <tbody>
        {rates.map((rate) => (
          <tr key={rate.id}>
            <th scope="row" className="text-start">
              <PriceCategory category={rate.category} />
            </th>
            {conditions && (
              <td className="text-start whitespace-normal">
                <PriceConditions rate={rate} />
              </td>
            )}
            <td className="text-center">
              <PriceAmount unit={rate.unit} minimum={rate.priceMicro} />
            </td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

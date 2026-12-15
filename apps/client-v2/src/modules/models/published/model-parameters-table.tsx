import { headingModel } from '../model-heading';
import { Layers } from 'lucide-react';
import type { getTranslations } from 'next-intl/server';
import { Table } from '../../../components/ui/table';
import type {
  PlaygroundField,
  VariantInputConstraint,
  ModelPageContent,
} from '../../model-content';

type Translator = Awaited<ReturnType<typeof getTranslations>>;

function bounds({ min, max, step }: Pick<PlaygroundField, 'min' | 'max' | 'step'>, t: Translator) {
  const result: string[] = [];
  if (min !== undefined && max !== undefined)
    result.push(t('cmsModel.fieldRange', { min: String(min), max: String(max) }));
  else if (min !== undefined) result.push(t('cmsModel.minimumValue', { value: String(min) }));
  else if (max !== undefined) result.push(t('cmsModel.maximumValue', { value: String(max) }));
  if (step !== undefined) result.push(t('cmsModel.stepValue', { value: String(step) }));
  return result;
}
function scenarioRules(entry: VariantInputConstraint, t: Translator) {
  if (entry.allowedValues?.length === 0) return t('catalog.unsupported');
  const rules = bounds(entry, t);
  if (entry.required !== undefined)
    rules.unshift(t(entry.required ? 'cmsModel.required' : 'cmsModel.optional'));
  if (entry.allowedValues)
    rules.push(`${t('cmsModel.allowedValues')} ${JSON.stringify(entry.allowedValues)}`);
  return rules.join(' · ');
}
function FieldDetails({
  field,
  variants,
  t,
}: {
  field: PlaygroundField;
  variants: ModelPageContent['variants'];
  t: Translator;
}) {
  const value = field.defaultValue;
  const limits = bounds(field, t);
  return (
    <div className="space-y-2 wrap-anywhere">
      <div>
        <span className="font-semibold text-foreground">{field.label}</span>
        {field.description && field.description !== field.label && (
          <p className="mt-1 whitespace-pre-wrap leading-relaxed">{field.description}</p>
        )}
      </div>
      <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1.5 text-xs">
        {value !== undefined && (
          <span>
            {t('cmsModel.defaultValue')}{' '}
            <code
              dir="ltr"
              className="inline rounded-md bg-surface-low px-1.5 py-0.5 font-mono-tabular whitespace-pre-wrap text-foreground"
            >
              {typeof value === 'string' && value !== '' ? value : JSON.stringify(value)}
            </code>
          </span>
        )}
        {limits.map((rule) => (
          <span key={rule}>{rule}</span>
        ))}
      </div>
      {field.options && field.options.length > 0 && (
        <div className="flex flex-wrap items-baseline gap-1.5 text-xs">
          <span>{t('cmsModel.allowedValues')}</span>
          {field.options.map((option) => (
            <span className="max-w-full rounded-md bg-surface-low px-2 py-1" key={option.value}>
              <code dir="ltr" className="font-mono-tabular text-foreground">
                {option.value}
              </code>
              {option.label.toLowerCase() !== option.value.toLowerCase() && (
                <span className="ms-1.5">{option.label}</span>
              )}
            </span>
          ))}
        </div>
      )}
      {variants.map((variant) => {
        const constraint = variant.inputConstraints?.find((item) => item.field === field.name);
        const rules = constraint && scenarioRules(constraint, t);
        return rules ? (
          <div className="border-s-2 border-brand-secondary/40 ps-2.5 text-xs" key={variant.key}>
            <span className="me-2 font-semibold text-foreground">{variant.label}</span>
            <span>{rules}</span>
          </div>
        ) : null;
      })}
    </div>
  );
}
export function ModelParametersTable({
  modelName,
  documentation,
  messages: t,
}: {
  modelName: string;
  documentation: ModelPageContent | null;
  messages: Translator;
}) {
  if (!documentation || documentation.playground.fields.length === 0) return null;
  return (
    <div className="mt-8">
      <h3
        id="model-input-parameters"
        className="mb-4 flex scroll-mt-14 items-center gap-2 font-heading text-lg font-bold text-foreground"
      >
        <Layers className="size-4 text-brand-secondary" aria-hidden="true" />
        {t('modelSections.parametersTitle', headingModel(modelName))}
      </h3>
      <Table
        aria-labelledby="model-input-parameters"
        tabIndex={0}
        containerClassName="rounded-2xl border border-divider"
        className="table-fixed whitespace-normal focus-visible:-outline-offset-2 focus-visible:outline-ring max-sm:block max-sm:[&_tbody]:block max-sm:[&_tbody_tr]:grid max-sm:[&_tbody_tr]:grid-cols-[1fr_auto] max-sm:[&_tbody_tr]:gap-y-3 max-sm:[&_tbody_tr]:p-4 max-sm:[&_tbody_td]:border-0 max-sm:[&_tbody_th]:border-0 max-sm:[&_tbody_td]:p-0 max-sm:[&_tbody_th]:p-0"
      >
        <thead className="bg-surface-low max-sm:sr-only [&_th]:text-on-surface-variant">
          <tr>
            <th className="w-[26%]" scope="col">
              {t('cmsModel.parameter')}
            </th>
            <th className="w-[17%]" scope="col">
              {t('cmsModel.dataType')}
            </th>
            <th scope="col">{t('docs.description')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-divider">
          {documentation.playground.fields.map((field) => (
            <tr key={field.name} className="align-top">
              <th scope="row" className="min-w-0">
                <code
                  dir="ltr"
                  className="font-mono-tabular font-semibold wrap-anywhere text-foreground"
                >
                  {field.name}
                </code>
                <span
                  className={
                    field.required
                      ? 'ms-2 inline-block rounded-md bg-secondary-container/60 px-1.5 py-0.5 text-[11px] font-medium text-on-secondary-container'
                      : 'ms-2 inline-block text-[11px] font-normal text-on-surface-variant'
                  }
                >
                  {t(field.required ? 'cmsModel.required' : 'cmsModel.optional')}
                </span>
              </th>
              <td className="font-mono-tabular text-xs wrap-anywhere text-brand-secondary">
                <bdi>{field.type}</bdi>
              </td>
              <td className="col-span-2 min-w-0">
                <FieldDetails field={field} variants={documentation.variants} t={t} />
              </td>
            </tr>
          ))}
        </tbody>
      </Table>
    </div>
  );
}

import { readRealPaymentLabels } from './billing-readonly';
import { realServiceConfig } from '../../scripts/real-service-e2e/config';
import {
  realEnvelope,
  realJson,
  realModelIndex,
  realRecord as record,
  realString as string,
} from './content-http';

async function readModel(config: ReturnType<typeof realServiceConfig>, locale: string) {
  let slug = config.modelSlug;
  if (!slug) {
    const catalog = await realEnvelope(config.contentOrigin, '/v1/public/models', {
      locale,
      page: '1',
      pageSize: '20',
      task: 'chat',
    });
    if (!Array.isArray(catalog.data.models) || catalog.data.models.length === 0)
      throw new Error(`The real CMS has no published models for ${locale}`);
    slug = string(record(catalog.data.models[0]).slug, 'model slug');
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new Error('The real model slug is invalid');
  const detail = await realEnvelope(config.contentOrigin, `/v1/public/models/${slug}`, { locale });
  const model = record(detail.data.model);
  if (model.slug !== slug) throw new Error('The real CMS returned another model');
  return {
    slug,
    name: string(model.title, 'model title'),
    modelId: string(model.modelId, 'Core model ID'),
    id: string(model.id, 'model UUID'),
    revision: detail.revision,
  };
}
function readLabels(messages: Record<string, unknown>) {
  function message(path: string) {
    return string(
      path.split('.').reduce<unknown>((current, key) => record(current)[key], messages),
      path,
    );
  }
  return {
    language: message('site.language'),
    modelCopy: message('modelDetail.integration.copy'),
    modelCopyId: message('modelDetail.copyId'),
    integrationLanguage: message('cmsModel.language'),
    walletTitle: message('billing.live.walletTitle'),
    walletBalance: message('billing.live.balance'),
    walletAvailable: message('billing.live.available'),
    walletReserved: message('billing.live.reserved'),
    ledgerEmpty: message('billing.live.empty'),
    refreshKeys: message('console.keyPage.refresh'),
    copied: message('cmsModel.copied'),
    studioMessage: message('studio.messageLabel'),
    studioRun: message('studio.run'),
    studioLoginTitle: message('studio.loginTitle'),
    studioSignIn: message('studio.signIn'),
    studioParameters: message('studio.parameters'),
    studioSystemPrompt: message('studio.systemPrompt'),
    studioMaxOutput: message('studio.maxOutputTokens'),
    studioExpandParameters: message('modelDetail.playground.expandParameters'),
    studioStorageTitle: message('studio.storage.title'),
    studioStorageSaved: message('studio.storage.saved'),
    studioHistoryOpen: message('studio.history.open'),
  };
}
export async function readRealPublication(locale: string) {
  const config = realServiceConfig();
  const publication = await realEnvelope(config.contentOrigin, '/v1/public/interface', {
    locale,
  });
  const { data } = publication;
  if (data.initialized !== true)
    throw new Error('The real CMS interface must contain initialized published messages');
  const languages = record(data.languages);
  if (!Array.isArray(languages.locales)) throw new Error('The real CMS languages are missing');
  const locales = languages.locales.map((entry: unknown) => {
    const language = record(entry);
    const direction = string(language.direction, 'reading direction');
    if (direction !== 'ltr' && direction !== 'rtl')
      throw new Error('Invalid real CMS reading direction');
    return {
      code: string(language.code, 'locale'),
      htmlLang: string(language.htmlLang, 'HTML language'),
      direction,
    };
  });
  const language = locales.find((entry) => entry.code === locale);
  if (!language) throw new Error(`The real CMS has not published requested locale ${locale}`);
  const model = await readModel(config, locale);
  const labels = readLabels(record(data.messages));
  const status = await realJson(config.coreOrigin, '/core/v1/status');
  const core = record(status.value.data);
  if (typeof core.payment_enabled !== 'boolean')
    throw new Error('The real Core status must declare payment_enabled');
  return {
    config,
    language,
    locales,
    model,
    labels,
    interfaceRevision: publication.revision,
    coreVersion: string(core.version, 'Core version'),
    paymentEnabled: core.payment_enabled,
    paymentLabels: readRealPaymentLabels(record(data.messages).payments),
  };
}
export type RealPublication = Awaited<ReturnType<typeof readRealPublication>>;
export async function readRealContent(
  publication: RealPublication,
  path: string,
  locale = publication.language.code,
) {
  return (
    await realEnvelope(publication.config.contentOrigin, path, {
      locale,
    })
  ).data;
}
export async function readRealModelSlugs(publication: RealPublication) {
  const models = await realModelIndex(publication.config.contentOrigin, 'en');
  const slugs = models.map((model) => string(model.slug, 'model slug'));
  if (new Set(slugs).size !== slugs.length)
    throw new Error('The real CMS returned duplicate model subjects');
  return slugs;
}
export async function readRealModelUsage(publication: RealPublication) {
  const data = await readRealContent(publication, `/v1/public/models/${publication.model.slug}`);
  const model = record(data.model);
  if (model.slug !== publication.model.slug || model.modelId !== publication.model.modelId)
    throw new Error('The real integration must match the selected model');
  const examples = Array.isArray(model.requestExamples) ? model.requestExamples : [];
  const generated =
    examples.length > 0
      ? await readRealContent(
          publication,
          `/v1/public/models/${publication.model.slug}/integrations`,
        )
      : null;
  return { playgroundIntro: record(model.content).playgroundIntro, generated };
}

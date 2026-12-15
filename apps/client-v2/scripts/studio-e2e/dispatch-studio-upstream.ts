import { dispatchCoreChatUpstream } from './dispatch-core-chat-upstream';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestAccount } from '../auth-e2e/auth-test-types';
import { respondAuthTest } from '../auth-e2e/respond-auth-test';
import { readConsoleTestKeys } from '../console-e2e/dispatch-console-upstream';
import { readStudioTestIntent } from './read-studio-test-intent';
import { studioTestModels, studioTestPricing } from './studio-test-models';
import { mediaCatalogModel } from '../media-studio-e2e/dispatch-media-generation';
import { mediaGenerationModels } from '../media-studio-e2e/media-generation-state';
import { createStudioTestRun, studioTestRunDetail, studioTestRuns } from './studio-test-runs';

export function dispatchPublicStudioUpstream(request: IncomingMessage, response: ServerResponse) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url ?? '/', 'https://localhost');
  if (url.pathname === '/core/v1/model-catalog') {
    respondPublicCatalog(response);
    return true;
  }
  if (url.pathname === '/core/v1/model-catalog/detail') {
    const model = url.searchParams.get('model');
    if (!model) return false;
    if (!studioTestModels.includes(model)) {
      if (request.headers.authorization) return false;
      const media = [...mediaGenerationModels('image'), ...mediaGenerationModels('video')].find(
        (value) => value.model === model,
      );
      if (!media) return false;
      const detail = mediaCatalogModel(media);
      respondAuthTest(response, {
        ...detail,
        pricing: {
          ...detail.pricing,
          rows: detail.pricing.rows.map((row) => ({
            ...row,
            ...(media.kind === 'video'
              ? { standard_price_micro: '16004', durations: [5, 10] }
              : {}),
          })),
        },
      });
      return true;
    }
    respondAuthTest(response, catalogTextModel(model));
    return true;
  }
  if (url.pathname === '/core/v1/task-models/public') {
    respondAuthTest(response, [
      ...mediaGenerationModels('image'),
      ...mediaGenerationModels('video'),
      ...mediaGenerationModels('music'),
      ...mediaGenerationModels('asr'),
    ]);
    return true;
  }
  if (url.pathname !== '/core/v1/models/public') return false;
  respondAuthTest(response, studioTestModels.map(studioTestPricing));
  return true;
}

function catalogTextModel(model: string) {
  const quote = studioTestPricing(model);
  return {
    model,
    model_name: model,
    kind: 'text',
    available: true,
    pricing: {
      source: 'administrator',
      currency: 'CREDITS',
      micro_per_credit: 10000,
      price_version: quote.price_version,
      quote_locked: false,
      rows: [
        { code: 'input', unit: 'million_tokens', price_micro: quote.input_price_per_million },
        { code: 'output', unit: 'million_tokens', price_micro: quote.output_price_per_million },
      ],
    },
    capabilities: { input_limit: quote.input_limit, output_limit: quote.output_limit },
  };
}

function respondPublicCatalog(response: ServerResponse) {
  const items: Record<string, unknown>[] = studioTestModels.map(catalogTextModel);
  items.push({
    model: 'core-only/public-image',
    kind: 'image',
    available: true,
    pricing: {
      source: 'administrator',
      currency: 'CREDITS',
      micro_per_credit: 10000,
      price_version: 1,
      quote_locked: false,
      rows: [{ code: 'image', unit: 'image', price_micro: '4001' }],
    },
  });
  items.push({
    model: 'core-only/pricing-video',
    kind: 'video',
    available: true,
    pricing: {
      source: 'administrator',
      currency: 'CREDITS',
      micro_per_credit: 10000,
      price_version: 1,
      quote_locked: false,
      rows: [
        {
          code: '720p',
          unit: 'second',
          price_micro: '20003',
          resolution: '720p',
          durations: [5, 10],
          generate_audio: false,
        },
        {
          code: '1080p-audio',
          unit: 'second',
          price_micro: '40000',
          resolution: '1080p',
          durations: [5],
          generate_audio: true,
        },
      ],
    },
  });
  for (let index = 1; index <= 24; index++) items.push(catalogTextModel(`pricing/scroll-${index}`));
  respondAuthTest(response, { items, total: String(items.length), page: 1, size: 100 });
}

function allowedModels(account: AuthTestAccount, tokenId: string | null) {
  const key = readConsoleTestKeys(account).find(
    (value) =>
      value.id === tokenId &&
      value.user_id === account.id &&
      value.enabled &&
      value.status === 'active' &&
      value.revoked_at === null &&
      Date.parse(value.expires_at) > Date.now(),
  );
  return key
    ? studioTestModels
        .filter((model) => key.models.length === 0 || key.models.includes(model))
        .map(studioTestPricing)
    : null;
}

async function submit(
  request: IncomingMessage,
  response: ServerResponse,
  account: AuthTestAccount,
) {
  const intent = await readStudioTestIntent(request);
  if (!intent) return respondAuthTest(response, null, 400);
  if (!allowedModels(account, intent.token_id)?.some((model) => model.id === intent.input.model))
    return respondAuthTest(response, null, 403);
  const runs = studioTestRuns(account);
  const existing = runs.get(intent.id);
  if (existing) {
    if (JSON.stringify(existing.intent) !== JSON.stringify(intent))
      return respondAuthTest(response, null, 409);
    return respondAuthTest(response, { id: intent.id, reused: true }, 200);
  }
  runs.set(intent.id, createStudioTestRun(intent));
  const message = intent.input.messages.at(-1)?.content ?? '';
  if (message.includes('[studio-submit-uncertain]')) return respondAuthTest(response, null, 503);
  return respondAuthTest(response, { id: intent.id }, 202);
}

function history(response: ServerResponse, url: URL, account: AuthTestAccount) {
  const page = Number(url.searchParams.get('page') ?? 1);
  const size = Number(url.searchParams.get('size') ?? 20);
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    page > 100000 ||
    !Number.isSafeInteger(size) ||
    size < 1 ||
    size > 100
  )
    return respondAuthTest(response, null, 400);
  const all = [...studioTestRuns(account).values()]
    .filter((run) => run.intent.input.model === url.searchParams.get('model'))
    .toReversed();
  const items = all
    .slice((page - 1) * size, page * size)
    .map((run) => studioTestRunDetail(run, account.id, false));
  respondAuthTest(response, {
    page,
    size,
    total: String(all.length),
    has_more: page * size < all.length,
    items,
  });
}

function readStudio(response: ServerResponse, url: URL, account: AuthTestAccount) {
  const path = url.pathname;
  if (path === '/oa/api/models/detail') {
    const model = url.searchParams.get('model');
    if (!model || !studioTestModels.includes(model)) respondAuthTest(response, null, 404);
    else respondAuthTest(response, { model, pricing: studioTestPricing(model) });
  } else if (path === '/oa/api/studio/models') {
    const models = allowedModels(account, url.searchParams.get('token_id'));
    respondAuthTest(response, models, models ? 200 : 403);
  } else if (path === '/oa/api/studio/history') history(response, url, account);
  else if (path.startsWith('/oa/api/studio/runs/')) {
    const run = studioTestRuns(account).get(path.slice('/oa/api/studio/runs/'.length));
    respondAuthTest(response, run ? studioTestRunDetail(run, account.id) : null, run ? 200 : 404);
  } else return false;
  return true;
}

export async function dispatchStudioUpstream(
  request: IncomingMessage,
  response: ServerResponse,
  account: AuthTestAccount,
): Promise<boolean> {
  const url = new URL(request.url ?? '/', 'https://localhost');
  if (await dispatchCoreChatUpstream(request, response, account)) return true;
  if (url.pathname === '/oa/api/studio/runs' && request.method === 'POST') {
    await submit(request, response, account);
    return true;
  }
  return request.method === 'GET' && readStudio(response, url, account);
}

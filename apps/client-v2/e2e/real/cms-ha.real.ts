import { isDeepStrictEqual } from 'node:util';
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, type RealServiceJourney } from './real-service-fixture';
import { documentPath, documentRevision, issueRealPreview } from './cms-admin';
import { publishHaModel, editHaDraft, haModel, haStatus } from './cms-ha-publication';
import { haMedia, verifyHaMedia } from './cms-ha-media';
import { openHaSession, closeHaSession, type HaSession } from './cms-ha-session';
import { realRecord, realRequest, realEnvelope } from './content-http';
import {
  readRealDraft,
  requestRealPreview,
  realPreviewCookie,
  REAL_PREVIEW_COOKIE,
} from './preview-requests';

interface Journey {
  page: Page;
  context: BrowserContext;
  real: RealServiceJourney;
}
test('two real CMS processes share native publications, media and revoked preview grants with client SSR', async ({
  page,
  context,
  real,
}) => {
  test.setTimeout(120000);
  const state = await openHaSession(real.publication.model.id, real.locale);
  try {
    await checkHaPublication(state);
    await checkPublicClient({ page, context, real }, state, state.subject.title);
    const draft = await prepareHaDraft(state, real.publication.config.appOrigin);
    await checkPublicClient({ page, context, real }, state, state.subject.title);
    await checkPrivateClient({ page, context, real }, state, draft);
    await revokeHaDraft(state, draft, real.publication.config.appOrigin);
    await context.clearCookies({ name: REAL_PREVIEW_COOKIE });
    await publishHaModel(state.second, state.subject);
    for (const origin of [state.access.cmsOrigin, state.access.peerOrigin])
      expect((await haModel(origin, state.subject)).model.title).toBe(draft.marker);
    await checkPublicClient({ page, context, real }, state, draft.marker);
    await real.checkpoint(page, 'CMS-HA-published-on-peer');
  } finally {
    try {
      await context.clearCookies({ name: REAL_PREVIEW_COOKIE });
    } finally {
      await closeHaSession(state);
    }
  }
});
async function checkHaPublication(state: HaSession) {
  const { access, first, second, subject } = state;
  const shared = await second.json('GET', `${documentPath(subject.id)}?locale=${subject.locale}`);
  expect(realRecord(shared.data).modelId).toBe(subject.modelId);
  expect(await haStatus(access.cmsOrigin, subject)).toBe(404);
  expect(await haStatus(access.peerOrigin, subject)).toBe(404);
  await publishHaModel(first, subject);
  const firstPublished = await haModel(access.cmsOrigin, subject);
  const peerPublished = await haModel(access.peerOrigin, subject);
  expect(peerPublished.revision).toBe(firstPublished.revision);
  expect(peerPublished.headers.get('etag')).toMatch(/^"[a-f0-9]{64}"$/);
  expect(peerPublished.headers.get('etag')).toBe(firstPublished.headers.get('etag'));
  const conditional = await realRequest(access.peerOrigin, `/v1/public/models/${subject.slug}`, {
    query: { locale: subject.locale },
    headers: { 'If-None-Match': firstPublished.headers.get('etag') ?? '' },
  });
  expect(conditional.status).toBe(304);
  expect(await conditional.text()).toBe('');
  expect(peerPublished.model.title).toBe(subject.title);
  const media = haMedia(peerPublished.model);
  expect(await verifyHaMedia(access.cmsOrigin, media)).toBe(
    await verifyHaMedia(access.peerOrigin, media),
  );
}
async function prepareHaDraft(state: HaSession, appOrigin: string) {
  const { access, subject } = state;
  const marker = `HA draft ${subject.slug}`;
  const updated = await editHaDraft(state.second, subject, marker);
  expect(
    realRecord(
      (await state.first.json('GET', `${documentPath(subject.id)}?locale=${subject.locale}`)).data,
    ).title,
  ).toBe(marker);
  for (const origin of [access.cmsOrigin, access.peerOrigin])
    expect((await haModel(origin, subject)).model.title).toBe(subject.title);
  const ticket = await issueRealPreview(state.first, {
    ...subject,
    revision: documentRevision(updated),
    appOrigin,
  });
  state.ticketId = ticket.ticketId;
  const draft = await readRealDraft({
    access: { cmsOrigin: access.peerOrigin, slug: subject.slug, locale: subject.locale },
    grant: ticket.grant,
  });
  expect(draft.model.title).toBe(marker);
  expect(draft.model.translations).toEqual([]);
  expect(realRecord(draft.model.seo).allowIndex).toBe(false);
  const media = haMedia(draft.model, true);
  await verifyHaMedia(access.peerOrigin, media, ticket.grant);
  return { marker, grant: ticket.grant, media };
}
type Draft = Awaited<ReturnType<typeof prepareHaDraft>>;
async function checkPublicClient({ page, real }: Journey, state: HaSession, title: string) {
  const path = real.path(`/models/${state.subject.slug}`);
  const raw = await realRequest(real.publication.config.appOrigin, path);
  expect(raw.status, 'The public client SSR must render the shared native model').toBe(200);
  const html = await raw.text();
  expect(html.includes(title), 'The HTTP response must contain the current published title').toBe(
    true,
  );
  if (title === state.subject.title)
    expect(html.includes(`HA draft ${state.subject.slug}`)).toBe(false);
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
}
async function checkPrivateClient(journey: Journey, state: HaSession, draft: Draft) {
  const { page, context, real } = journey;
  const { subject } = state;
  const { appOrigin } = real.publication.config;
  const entry = await requestRealPreview({
    appOrigin,
    slug: subject.slug,
    locale: subject.locale,
    grant: draft.grant,
  });
  expect(entry.status).toBe(303);
  await context.addCookies([realPreviewCookie({ response: entry, grant: draft.grant, appOrigin })]);
  await entry.body?.cancel();
  await page.goto(real.path(`/models/${subject.slug}`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(draft.marker);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
  await verifyIntegration(state, draft.grant, appOrigin);
  await real.checkpoint(page, 'CMS-HA-private-native-draft');
}
async function verifyIntegration({ subject, access }: HaSession, grant: string, appOrigin: string) {
  const privateCode = await realRequest(
    access.peerOrigin,
    `/v1/preview/models/${subject.slug}/integrations`,
    { query: { locale: subject.locale }, headers: { Authorization: `Bearer ${grant}` } },
  );
  expect(privateCode.status).toBe(200);
  const upstream = realRecord(realRecord(await privateCode.json()).data);
  expect(upstream.modelId).toBe(subject.modelId);
  expect(upstream.examples).toHaveLength(7);
  const bff = await realRequest(appOrigin, '/api/content-integrations', {
    query: { slug: subject.slug, locale: subject.locale, preview: '1' },
    headers: { Cookie: `${REAL_PREVIEW_COOKIE}=${grant}` },
  });
  expect(bff.status).toBe(200);
  expect(
    isDeepStrictEqual(realRecord(await bff.json()), upstream),
    'Private generated code must match the fixed grant revision',
  ).toBe(true);
  const publicCode = await realEnvelope(
    access.peerOrigin,
    `/v1/public/models/${subject.slug}/integrations`,
    { locale: subject.locale },
  );
  expect(publicCode.data.modelId).toBe(subject.modelId);
}
async function revokeHaDraft(state: HaSession, draft: Draft, appOrigin: string) {
  const exit = await realRequest(appOrigin, '/api/content-preview/exit', {
    method: 'POST',
    headers: { Origin: appOrigin, Cookie: `${REAL_PREVIEW_COOKIE}=${draft.grant}` },
  });
  expect(exit.status).toBe(200);
  expect(await exit.json()).toMatchObject({ exited: true, revoked: true });
  for (const origin of [state.access.cmsOrigin, state.access.peerOrigin])
    for (const path of [
      `/v1/preview/models/${state.subject.slug}`,
      `/v1/preview/models/${state.subject.slug}/integrations`,
      draft.media.path,
    ]) {
      const rejected = await realRequest(origin, path, {
        query: path === draft.media.path ? {} : { locale: state.subject.locale },
        headers: { Authorization: `Bearer ${draft.grant}` },
      });
      expect(
        rejected.status,
        'Revocation must reject model, code and media on both CMS processes',
      ).toBe(401);
      await rejected.body?.cancel();
    }
}

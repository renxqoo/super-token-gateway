import type { BrowserContext, Page } from '@playwright/test';
import { readRealPreviewConfig } from '../../scripts/real-service-e2e/config';
import { test, expect, type RealServiceJourney } from './real-service-fixture';
import { readRealContent, readRealPublication, type RealPublication } from './service-publication';
import { realCmsAdmin, documentPath, documentRevision, issueRealPreview } from './cms-admin';
import { realRecord, realRequest } from './content-http';
import { captureRealPreviewExit } from './preview-exit';
import {
  REAL_PREVIEW_COOKIE,
  privateRecord,
  previewPrivacy,
  readRealDraft,
  realPreviewCookie,
  requestRealPreview,
} from './preview-requests';

type PreviewAccess = ReturnType<typeof readRealPreviewConfig>;
test('opaque draft preview protects its grant, displays unpublished content and revokes every copy on exit', async ({
  page,
  context,
  real,
}) => {
  test.setTimeout(60000);
  const access = readRealPreviewConfig();
  const publication =
    access.locale === real.locale ? real.publication : await readRealPublication(access.locale);
  if (access.cmsOrigin !== publication.config.contentOrigin)
    throw new Error('Preview and public acceptance must target the same CMS deployment');
  const published = realRecord(
    (await readRealContent(publication, `/v1/public/models/${access.slug}`, access.locale)).model,
  );
  const id = String(published.id);
  const admin = await realCmsAdmin(access);
  let ticketId: string | undefined;
  try {
    const ticket = await issueExistingPreview(admin, access, {
      id,
      appOrigin: publication.config.appOrigin,
    });
    ({ ticketId } = ticket);
    test.info().annotations.push({
      type: 'preview-subject',
      description: `${access.locale}/models/${access.slug}`,
    });
    const draft = await readRealDraft({ access, grant: ticket.grant });
    test.info().annotations.push({ type: 'preview-revision', description: draft.revision });
    checkDraftSource(published, draft.model, access);
    await checkRejectedEntries(real, access, ticket.grant);
    const cookie = await establishPreview(real, access, ticket.grant);
    await context.addCookies([cookie]).catch(() => {
      throw new Error('The browser could not accept the private preview cookie');
    });
    await checkBrowserPreview({ page, context, real }, { access, publication });
    await checkRevokedPreview(access, ticket.grant);
  } finally {
    await context.clearCookies({ name: REAL_PREVIEW_COOKIE });
    try {
      if (ticketId) await admin.json('DELETE', `${documentPath(id)}/preview-tickets/${ticketId}`);
    } finally {
      await admin.close();
    }
  }
});
async function issueExistingPreview(
  admin: Awaited<ReturnType<typeof realCmsAdmin>>,
  access: PreviewAccess,
  subject: { id: string; appOrigin: string },
) {
  const source = await admin.json('GET', `${documentPath(subject.id)}?locale=${access.locale}`);
  return issueRealPreview(admin, {
    ...subject,
    slug: access.slug,
    locale: access.locale,
    revision: documentRevision(source),
  });
}
async function checkRevokedPreview(access: PreviewAccess, grant: string) {
  const rejected = await realRequest(access.cmsOrigin, `/v1/preview/models/${access.slug}`, {
    query: { locale: access.locale },
    headers: { Authorization: `Bearer ${grant}` },
  });
  expect(rejected.status, 'The original opaque grant must stop working after exit').toBe(401);
  await rejected.body?.cancel();
}
async function establishPreview(real: RealServiceJourney, access: PreviewAccess, grant: string) {
  const response = await requestRealPreview({
    appOrigin: real.publication.config.appOrigin,
    slug: access.slug,
    locale: access.locale,
    grant,
  });
  expect(response.status, 'A valid opaque preview must establish a redirect').toBe(303);
  expect(previewPrivacy(response)).toEqual({ cache: true, robots: true, referrer: true });
  const canonical = new URL(
    `/${access.locale}/models/${access.slug}`,
    real.publication.config.appOrigin,
  ).href;
  expect(
    response.headers.get('Location') === canonical,
    'The preview redirect must contain only the canonical model path',
  ).toBe(true);
  const cookie = realPreviewCookie({
    response,
    grant,
    appOrigin: real.publication.config.appOrigin,
  });
  await response.body?.cancel();
  return cookie;
}
function checkDraftSource(
  published: Record<string, unknown>,
  draft: Record<string, unknown>,
  access: PreviewAccess,
) {
  expect(
    published.slug === access.slug && draft.slug === access.slug,
    'Both sources must match the selected model',
  ).toBe(true);
  expect(
    published.id === draft.id && published.modelId === draft.modelId,
    'Preview preserves the model identity',
  ).toBe(true);
  expect(
    JSON.stringify(published).includes(access.draftText),
    'The acceptance marker must not appear anywhere in public model content',
  ).toBe(false);
  expect(
    JSON.stringify(draft).includes(access.draftText),
    'The native draft must contain the supplied marker',
  ).toBe(true);
  expect(draft.translations).toEqual([]);
  expect(realRecord(draft.seo).allowIndex).toBe(false);
}
async function checkRejectedEntries(
  real: RealServiceJourney,
  access: PreviewAccess,
  grant: string,
) {
  const inputs = [
    { grant: 'x'.repeat(43), slug: access.slug, locale: access.locale },
    { grant: access.expiredGrant, slug: access.slug, locale: access.locale },
    {
      grant,
      slug: access.slug === 'another-model' ? 'different-model' : 'another-model',
      locale: access.locale,
    },
    { grant, slug: access.slug, locale: access.locale === 'en' ? 'zh' : 'en' },
  ];
  for (const input of inputs) {
    const response = await requestRealPreview({
      appOrigin: real.publication.config.appOrigin,
      ...input,
    });
    expect(
      response.status,
      'Invalid, actually expired, cross-model and cross-locale grants must be rejected',
    ).toBe(401);
    expect(previewPrivacy(response)).toEqual({ cache: true, robots: true, referrer: true });
    expect(response.headers.has('Set-Cookie'), 'Rejected entries cannot establish cookies').toBe(
      false,
    );
    const body = await privateRecord(response);
    expect(body.error === 'invalid_preview', 'The public failure must not expose credentials').toBe(
      true,
    );
  }
}
async function checkBrowserPreview(
  journey: { page: Page; context: BrowserContext; real: RealServiceJourney },
  subject: { access: PreviewAccess; publication: RealPublication },
) {
  const { page, context, real } = journey;
  const { access, publication } = subject;
  const messages = await readRealContent(publication, '/v1/public/interface', access.locale);
  const cms = realRecord(realRecord(messages.messages).cmsModel);
  const canonical = new URL(`/${access.locale}/models/${access.slug}`, publication.config.appOrigin)
    .href;
  const response = await page.goto(canonical);
  expect(response?.status()).toBe(200);
  expectBrowserPreviewPrivacy(await response?.allHeaders());
  expect(new URL(page.url()).search, 'The browser URL cannot contain the opaque grant').toBe('');
  await expect(page.locator('html')).toHaveAttribute('lang', publication.language.htmlLang);
  await expect(page.locator('html')).toHaveAttribute('dir', publication.language.direction);
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).not.toBeEmpty();
  await expect(page.getByText(String(cms.previewNotice), { exact: true })).toBeVisible();
  await expect(
    page.getByRole('main').getByText(access.draftText, { exact: false }).first(),
  ).toBeVisible();
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/i);
  await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
  expect(
    (await context.cookies()).some(
      (cookie) => cookie.name === REAL_PREVIEW_COOKIE && cookie.httpOnly,
    ),
  ).toBe(true);
  await real.checkpoint(page, `${access.slug}-unpublished-preview`);
  const exit = await captureRealPreviewExit(page, () =>
    page.getByRole('button', { name: String(cms.exitPreview), exact: true }).click(),
  );
  expect(exit.status, 'Exiting must confirm revocation before returning to public content').toBe(
    200,
  );
  expect(exit.body).toMatchObject({ exited: true, revoked: true });
  await expect(page.getByText(String(cms.previewNotice), { exact: true })).toHaveCount(0);
  await expect(page.getByRole('main').getByText(access.draftText, { exact: false })).toHaveCount(0);
  expect((await context.cookies()).some((cookie) => cookie.name === REAL_PREVIEW_COOKIE)).toBe(
    false,
  );
  await expect(page).toHaveURL(canonical);
  await real.checkpoint(page, `${access.slug}-public-after-preview`);
}
function expectBrowserPreviewPrivacy(headers: Record<string, string> | undefined) {
  expect(headers?.['cache-control']).toContain('no-store');
  expect(headers?.['x-robots-tag']).toBe('noindex, nofollow');
  expect(headers?.['referrer-policy']).toBe('no-referrer');
  expect(headers?.vary).toMatch(/(?:^|,)\s*rsc(?:,|$)/i);
}

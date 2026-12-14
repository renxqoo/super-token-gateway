import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs, parseEnv } from 'node:util';
const {values}=parseArgs({options:{origin:{type:'string',default:'http://127.0.0.1:4191'},'cms-origin':{type:'string',default:'http://127.0.0.1:4192'},output:{type:'string',default:'output/model-release-preview'}}});
for(const origin of [values.origin,values['cms-origin']]) assert.ok(['127.0.0.1','localhost'].includes(new URL(origin).hostname));
const output=path.resolve(values.output);await mkdir(output,{recursive:true});
const require=createRequire(path.join(process.cwd(),'package.json'));
const {chromium,expect,request}=require('@playwright/test');
const environments={client:parseEnv(await readFile('.env','utf8'))};
const draftSlug='veo-3-1'; const publicSlug='seedance-2-5'; const cookieName='oneaster.cms-preview'; const demoName='release';
const route=(slug,locale)=>`${locale==='en'?'':`/${locale}`}/${slug}`;
function token(slug,locale,expiresIn=300){const claims={v:1,slug,locale,exp:Math.floor(Date.now()/1000)+expiresIn};const encoded=Buffer.from(JSON.stringify(claims)).toString('base64url');return `${encoded}.${createHmac('sha256',environments.client.CMS_PREVIEW_SECRET).update(encoded).digest('base64url')}`;}
async function cmsPage(api,{slug,locale,previewToken}){const response=await api.get(`/api/model-pages/preview/${slug}?language=${locale}`,{headers:{Authorization:`Bearer ${previewToken}`}});assert.equal(response.status(),200);return (await response.json()).page;}
const browser=await chromium.launch();
const cms=await request.newContext({baseURL:values['cms-origin']});
async function authorizePreview(page,context,{origin,valid}) {
    for (const invalid of ['', token(draftSlug, 'en', -1), `${valid.slice(0, -8)}AAAAAAAA`]) {
      const result = await page.request.get(`${origin}/api/cms-preview?token=${encodeURIComponent(invalid)}`, { maxRedirects: 0 });
      assert.equal(result.status(), 401);
    }
    const duplicated = await page.request.get(`${origin}/api/cms-preview?token=${valid}&token=${valid}`, { maxRedirects: 0 });
    assert.equal(duplicated.status(), 401);
    const authorization = await page.request.get(`${origin}/api/cms-preview?token=${valid}`, { maxRedirects: 0 });
    assert.equal(authorization.status(), 303);
    assert.equal(authorization.headers().location, `${origin}${route(draftSlug, 'en')}`);
    assert.match(authorization.headers()['cache-control'], /private.*no-store/);
    assert.match(authorization.headers()['x-robots-tag'], /noindex/);
    const cookie = (await context.cookies()).find((item) => item.name === cookieName);
    assert.ok(cookie?.httpOnly);
    assert.equal(cookie.sameSite, 'Lax');
}

async function previewApi(page, origin) {
    const previewSchemaResponse = await page.request.get(`${origin}/api/model-playground/mock?slug=${draftSlug}&locale=en`);
    assert.equal(previewSchemaResponse.status(),200);
    const previewContract = await previewSchemaResponse.json();
    const previewRun = await page.request.post(`${origin}/api/model-playground/mock`,{data:previewContract.requestExample});
    assert.equal(previewRun.status(),200);
    assert.equal((await previewRun.json()).generated,false);
}

async function previewAcceptance(origin, cmsApi) {
  const context = await browser.newContext();
  const page = await context.newPage();
  try {
    const publicDraft = await cmsApi.get(`/api/model-pages/public/${draftSlug}?language=en`);
    assert.equal(publicDraft.status(), 404);
    const anonymousPage = await page.goto(`${origin}${route(draftSlug, 'en')}`);
    assert.equal(anonymousPage.status(), 404);
    const hiddenSchema = await page.request.get(`${origin}/api/model-playground/mock?slug=${draftSlug}&locale=en`);
    assert.equal(hiddenSchema.status(), 404);
    const hiddenRun = await page.request.post(`${origin}/api/model-playground/mock`, {data:{slug:draftSlug,locale:'en',variantKey:'default',inputs:{}}});
    assert.equal(hiddenRun.status(),404);
    const valid = token(draftSlug, 'en');
    const draft = await cmsPage(cmsApi,{slug:draftSlug,locale:'en',previewToken:valid});
    await authorizePreview(page,context,{origin,valid});
    const response = await page.goto(`${origin}${route(draftSlug, 'en')}`, { waitUntil: 'networkidle' });
    assert.equal(response.status(), 200);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(draft.hero.title);
    await previewApi(page, origin);

    await expect(page.locator('a[href="/api/cms-preview/exit"]')).toBeVisible();
    assert.match(await page.locator('meta[name="robots"]').getAttribute('content'), /noindex/);
    assert.equal(await page.locator('link[rel="canonical"]').count(), 0);
    assert.equal(await page.locator('script[type="application/ld+json"]').count(), 0);
    await page.screenshot({ path: path.join(output, `${demoName}-draft-preview.png`), fullPage: true, animations: 'disabled' });
    const crossLanguage = await page.goto(`${origin}${route(draftSlug, 'zh')}`);
    assert.equal(crossLanguage.status(), 404);
    const crossCms = await cmsApi.get(`/api/model-pages/preview/${draftSlug}?language=zh`, { headers: { Authorization: `Bearer ${valid}` } });
    assert.equal(crossCms.status(), 401);
    const crossModel = await cmsApi.get(`/api/model-pages/preview/${publicSlug}?language=en`, { headers: { Authorization: `Bearer ${valid}` } });
    assert.equal(crossModel.status(), 401);
    await page.goto(`${origin}${route(publicSlug, 'en')}`, { waitUntil: 'networkidle' });
    assert.equal(await page.locator('a[href="/api/cms-preview/exit"]').count(), 0, 'A draft token cannot make a different public page a preview');
    await page.goto(`${origin}${route(draftSlug, 'en')}`, { waitUntil: 'networkidle' });
    const exit = await page.request.get(`${origin}/api/cms-preview/exit`, { maxRedirects: 0 });
    assert.equal(exit.status(), 303);
    assert.equal((await context.cookies()).some((item) => item.name === cookieName), false);
    const afterExit = await page.goto(`${origin}${route(draftSlug, 'en')}`);
    assert.equal(afterExit.status(), 404);
    return { draftPublicStatus: 404, previewStatus: 200, crossLanguageStatus: 401, exitStatus: 303 };
  } finally { await context.close(); }
}

try {const detail=await previewAcceptance(values.origin,cms);await writeFile(path.join(output,'preview-acceptance.json'),JSON.stringify({passed:true,generatedAt:new Date().toISOString(),detail},null,2));process.stdout.write('PASS unpublished fixture, API draft isolation, signed preview, cookie scope and exit\n');}
finally{await cms.dispose();await browser.close();}

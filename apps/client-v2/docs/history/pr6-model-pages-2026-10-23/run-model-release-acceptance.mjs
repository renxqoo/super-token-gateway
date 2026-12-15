import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { reviewReleaseAccessibility } from './review-release-accessibility.mjs';

const { values } = parseArgs({ options: {
  origin: { type: 'string', default: 'http://127.0.0.1:4191' },
  'cms-origin': { type: 'string', default: 'http://127.0.0.1:4192' },
  'disabled-origin': { type: 'string' },
  'cms-root': { type: 'string', default: '../oneaster-cms' },
  output: { type: 'string', default: 'output/model-release-acceptance' },
  'axe-module': { type: 'string', default: '@axe-core/playwright' },
} });
for (const origin of [values.origin, values['cms-origin'], values['disabled-origin']].filter(Boolean)) assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname));
const root = process.cwd();
const cmsRoot = path.resolve(values['cms-root']);
const output = path.resolve(values.output);
await mkdir(output, { recursive: true });
const require = createRequire(path.join(root, 'package.json'));
const { chromium, expect } = require('@playwright/test');
const { default: AxeBuilder } = require(values['axe-module']);
const locales = ['en','zh','zh-TW','ja','ko','de','fr','es','pt','ru','ar','id','it','nl','pl','tr','hi','vi'];
const sources = Object.fromEntries(await Promise.all(locales.map(async locale => [locale, JSON.parse(await readFile(path.join(cmsRoot, 'data/model-pages', `${locale}.json`), 'utf8'))])));
const reports = [];
const contracts = new Map();
const buildId = (await readFile('.next/BUILD_ID', 'utf8')).trim();
const browser = await chromium.launch({ headless: true });
const endpoint = '/api/model-playground/mock';
const route = (slug, locale) => `${locale === 'en' ? '' : `/${locale}`}/${slug}`;
async function check(name, action) {
  try { reports.push({name, status:'passed', detail:await action()}); process.stdout.write(`PASS ${name}\n`); }
  catch(error) { reports.push({name, status:'failed', error:String(error.stack ?? error)}); process.stderr.write(`FAIL ${name}: ${error.message}\n`); }
  await writeFile(path.join(output, 'release-acceptance.json'), JSON.stringify({generatedAt:new Date().toISOString(), buildId, source:'Production-built client and Payload CMS backed by Docker PostgreSQL; no intercepted CMS responses', passed:reports.filter(r=>r.status==='passed').length, failed:reports.filter(r=>r.status==='failed').length, reports},null,2));
}
async function getJson(url) {
  const result = await fetch(url,{signal:AbortSignal.timeout(30000)}); assert.equal(result.status,200,url); return result.json();
}
async function post(body, origin=values.origin) {
  const response = await fetch(origin+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:AbortSignal.timeout(30000)});
  return {status:response.status,body:await response.json()};
}
function requestFor(page, example) {
  const inputs = Object.fromEntries(page.playground.fields.filter(f=>f.defaultValue!==undefined).map(f=>[f.name,f.defaultValue]));
  Object.assign(inputs, example.settings);
  if(page.playground.fields.some(f=>f.name==='prompt')) inputs.prompt=example.prompt;
  return {slug:page.slug,locale:page.locale,variantKey:example.variantKey??page.defaultVariantKey,inputs};
}
async function overflow(page) {
  const size=await page.evaluate(()=>({width:innerWidth,body:document.documentElement.scrollWidth}));
  assert.ok(size.body<=size.width+1,JSON.stringify(size)); return size;
}
async function verifyPageInteractions({page,copy:t,expected}) {
  const {locale,slug}=expected;
      await expect(page.getByRole('button',{name:'Python',exact:true})).toBeVisible();
      await page.getByRole('button',{name:'Python',exact:true}).click();
      await expect(page.getByRole('region',{name:`${t.apiRequestExamples} · Python`,exact:true})).toContainText('urllib.request');
      const downloadPromise=page.waitForEvent('download'); await page.getByRole('link',{name:t.apiSchema,exact:true}).click();
      const download=await downloadPromise; const file=path.join(output,`${locale}-${slug}-schema.json`);await download.saveAs(file);
      assert.equal(JSON.parse(await readFile(file,'utf8')).requestExampleValid,true);
      const resultPromise=page.waitForResponse(response=>response.url().endsWith(endpoint)&&response.request().method()==='POST');
      await page.locator('#model-playground button[type="submit"]').click();
      const mockResponse=await resultPromise;assert.equal(mockResponse.status(),200);const mockResult=await mockResponse.json();assert.equal(mockResult.generated,false);
      for(const field of expected.playground.fields.filter(candidate=>candidate.type==='number')) if(Object.hasOwn(mockResult.request.inputs,field.name)) assert.equal(typeof mockResult.request.inputs[field.name],'number');
 }
async function executeBrowserExample(page,source) {
  const outputEvent=page.waitForEvent('console',{predicate:message=>message.type()==='log'&&message.text().includes('mode')});
  await page.addScriptTag({type:'module',content:source});
  const message=await outputEvent;
  const [argument]=message.args();
  const value=await argument.jsonValue();
  assert.equal(value.mode,'mock');assert.equal(value.generated,false);
}
try {
  await check('702 published records preserve structured defaults, prices, sources and private boundaries', async()=>{
    let records=0,priceRows=0;
    for(const locale of locales) {
      const {pages}=await getJson(`${values['cms-origin']}/api/model-pages/public?language=${locale}`);
      assert.equal(pages.length,39,locale);
      for(const expected of sources[locale]) {
      const page=pages.find(item=>item.slug===expected.slug); assert.ok(page,expected.slug);
      assert.equal(page.publishedTranslations.length,18); assert.equal(page.locale,locale); assert.equal(page.serviceStatus,'available');
      for(const field of expected.playground.fields) assert.deepEqual(page.playground.fields.find(f=>f.name===field.name)?.defaultValue,field.defaultValue,`${locale}/${page.slug}/${field.name}`);
      for(const [i,row] of expected.pricing.rows.entries()) {
        const actual=page.pricing.rows[i];
        for(const key of ['amount','listAmount','unitCode','unitQuantity','currency','sourceLabel','sourceUrl','conditions']) assert.deepEqual(actual[key],row[key],`${locale}/${page.slug}/price${i}/${key}`);
        assert.equal(Date.parse(actual.observedAt),Date.parse(row.observedAt));
        assert.ok(Math.abs(actual.amount*10-actual.listAmount*9)<1e-8); priceRows++;
      }
      for(const key of ['editorialNotes','evidence','translationReview','sharedFactsHash','reviewStatus']) assert.ok(!(key in page));
      records++;
    }}
    assert.equal(records,702);assert.equal(priceRows,4158);return {records,priceRows};
  });
  await check('39 API schemas and 47 variant examples execute their documented mock contract',async()=>{
    let examples=0;
    for(const page of sources.en) {
      const contract=await getJson(`${values.origin}${endpoint}?slug=${page.slug}&locale=en`);
      contracts.set(page.slug,contract); assert.equal(contract.requestExampleValid,true,page.slug);assert.equal(contract.execution.providerCalls,false);
      const response=await post(contract.requestExample);assert.equal(response.status,200,JSON.stringify(response));assert.equal(response.body.generated,false);
      for(const example of page.examples) {
        const result=await post(requestFor(page,example));assert.equal(result.status,200,`${page.slug}/${example.key}: ${JSON.stringify(result)}`);
        assert.equal(result.body.mode,'mock');assert.equal(result.body.generated,false);assert.equal(result.body.example.variantKey,example.variantKey);examples++;
      }
    }
    assert.equal(examples,47);return {schemas:contracts.size,variantExamples:examples};
  });
  await check('invalid envelope, unsupported options and oversized request fail without invoking providers',async()=>{
    const base=contracts.get('gpt-image-2').requestExample;
    assert.equal((await post({...base,stream:true})).status,400);
    assert.equal((await post({...base,inputs:{...base.inputs,unknown_parameter:true}})).status,400);
    const seedance=contracts.get('seedance-2-0').requestExample;
    assert.equal((await post({...seedance,variantKey:'fast',inputs:{...seedance.inputs,resolution:'4k'}})).status,400);
    const oversized=await fetch(values.origin+endpoint,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...base,inputs:{prompt:'a'.repeat(70000)}})});
    assert.equal(oversized.status,400);
    return {cases:4};
  });
  await check('all packaged image, audio and video assets have valid media bytes and range delivery',async()=>{
    const paths=new Set(sources.en.flatMap(p=>p.examples.flatMap(e=>[e.mediaUrl,e.posterUrl].filter(Boolean))));
    for(const asset of paths) {
      const response=await fetch(values.origin+asset);assert.equal(response.status,200,asset);assert.ok((await response.arrayBuffer()).byteLength>1000);
      assert.match(response.headers.get('content-type'),/^(image|audio|video)\//);
      if(/\.(mp3|mp4)$/.test(asset)) {const range=await fetch(values.origin+asset,{headers:{Range:'bytes=0-1023'}});assert.equal(range.status,206);assert.equal((await range.arrayBuffer()).byteLength,1024);}
    }
    return {assets:paths.size};
  });
  for(const [index,locale] of locales.entries()) await check(`${locale}: responsive page, translation, semantic structure, JSON download and accessibility`,async()=>{
    const slug=['gpt-image-2','veo-3-1','suno-api','gpt-5-6','gemini-3-8-flash-tts'][index%5];
    const expected=sources[locale].find(p=>p.slug===slug);
    const t=JSON.parse(await readFile(path.join(root,'src/modules/cms-model-page/messages',`${locale}.json`),'utf8'));
    const context=await browser.newContext({viewport:{width:1440,height:1000}}); const page=await context.newPage(); const errors=[];
    page.on('pageerror',error=>errors.push(error.message));
    try {
      assert.equal((await page.goto(values.origin+route(slug,locale),{waitUntil:'networkidle'})).status(),200);
      await expect(page.locator('html')).toHaveAttribute('lang',locale);await expect(page.locator('html')).toHaveAttribute('dir',locale==='ar'?'rtl':'ltr');
      await expect(page.getByRole('heading',{level:1})).toHaveText(expected.hero.title);
      const nav=page.getByRole('navigation',{name:t.pageContents,exact:true});
      for(const href of await nav.getByRole('link').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('href')))) await expect(page.locator(href)).toHaveCount(1);
      await expect(page.locator('#model-parameters').getByRole('table').getByRole('row')).toHaveCount(expected.playground.fields.length+1);
      await expect(page.locator('link[rel="alternate"][hreflang]')).toHaveCount(18);
      await verifyPageInteractions({page,copy:t,expected});
      await overflow(page);
      await page.screenshot({path:path.join(output,`${locale}-desktop.png`),fullPage:true,animations:'disabled'});
      await page.setViewportSize({width:390,height:844});await overflow(page);
      await page.screenshot({path:path.join(output,`${locale}-mobile.png`),fullPage:true,animations:'disabled'});
      const axe=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
      assert.deepEqual(axe.violations,[],JSON.stringify(axe.violations));
      const reviewedVideo=expected.examples.find(example=>example.mediaType==='video');
      await reviewReleaseAccessibility({page,analysis:axe,AxeBuilder,output,name:locale,root,reviewedVideoAlt:reviewedVideo?.alt,reviewedVideoTitle:reviewedVideo?.title});
      assert.deepEqual(errors,[]);return {slug,desktop:1440,mobile:390,axeViolations:0};
    } finally {await context.close();}
  });
  for(const slug of ['gpt-image-2','veo-3-1','suno-api','gpt-5-6','gemini-3-8-flash-tts']) await check(`${slug}: execute visible cURL, Python and JavaScript documentation`,async()=>{
    const page=await browser.newPage();
    try {
      await page.goto(values.origin+route(slug,'en'),{waitUntil:'networkidle'});
      for(const language of ['cURL','Python','JavaScript']) {
        await page.getByRole('button',{name:language,exact:true}).click();
        const code=await page.getByRole('region',{name:`Request examples · ${language}`,exact:true}).locator('code').textContent();
        if(language==='JavaScript') {
          await executeBrowserExample(page,code);
        } else {
          const suffix=language==='Python'?'py':'sh'; const file=path.join(output,`${slug}.${suffix}`);await writeFile(file,code);
          const result=spawnSync(language==='Python'?'python3':'bash',[file],{env:{...process.env,ONEASTER_ORIGIN:values.origin},encoding:'utf8',timeout:45000});
          assert.equal(result.status,0,result.stderr);assert.match(result.stdout,/["']mode["']:\s*["']mock["']/);
        }
      }
      return {languages:3};
    } finally {await page.close();}
  });
  await check('disabled execution keeps documentation readable and rejects POST',async()=>{
    assert.ok(values['disabled-origin'],'--disabled-origin is required for final acceptance');
    const contract=await getJson(`${values['disabled-origin']}${endpoint}?slug=gpt-image-2&locale=en`);assert.equal(contract.executionEnabled,false);
    const result=await post(contract.requestExample,values['disabled-origin']);assert.equal(result.status,404);assert.equal(result.body.error,'mock_disabled');
    const page=await browser.newPage();try {assert.equal((await page.goto(`${values['disabled-origin']}/gpt-image-2`)).status(),200);await expect(page.locator('#model-playground form button[type="submit"]')).toHaveCount(0);} finally {await page.close();}
    return {schema:200,post:404,page:200};
  });
} finally {await browser.close();}
if(reports.some(r=>r.status==='failed')) process.exitCode=1;

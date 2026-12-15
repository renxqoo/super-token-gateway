import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {reviewScrollableContrast} from './review-scrollable-contrast.mjs';
import {reviewSolidTextContrast} from './review-solid-text-contrast.mjs';

async function reviewVideo({page,node,root,reviewedVideoAlt,reviewedVideoTitle}) {
  const video=page.locator(node.target[0]);assert.equal(await video.count(),1);
  const media=await video.evaluate(el=>({src:el.getAttribute('src'),label:el.getAttribute('aria-label')}));
  assert.equal(media.src,'/assets/model-pages/pottery-camera-study.mp4');
  assert.equal(typeof reviewedVideoAlt,'string','The scene description must have an explicitly reviewed source');
  assert.ok(reviewedVideoAlt.trim().length>10,'The reviewed description must not be empty');
  assert.notEqual(reviewedVideoAlt,reviewedVideoTitle,'A title is not a scene and motion alternative');
  assert.equal(media.label,reviewedVideoAlt,'The rendered text must exactly match the reviewed complete scene description');
  const probe=spawnSync('ffprobe',['-v','error','-show_streams','-of','json',path.join(root,'public',media.src)],{encoding:'utf8'});
  assert.equal(probe.status,0,probe.stderr);const {streams}=JSON.parse(probe.stdout);
  assert.equal(streams.filter(stream=>stream.codec_type==='audio').length,0,'Only independently verified silent video can use this review');
  assert.equal(streams.filter(stream=>stream.codec_type==='video').length,1);
  return {rule:'video-caption',target:node.target,kind:'video-only',media:media.src,alternative:media.label,audioStreams:0,result:'No speech or audio needs captions; the accessible text exactly matches the reviewed complete silent scene and camera-motion description.'};
}

async function reviewText({page,node,output,name,bidi}) {
  assert.equal(node.target.length,1);
  const target=page.locator(node.target[0]);assert.equal(await target.count(),1);
  if(bidi)assert.equal(await target.evaluate(el=>el.tagName),'BDI','Only the independently inspected multiline BDI shape is eligible');
  else assert.ok(Array.from((await target.textContent()).trim()).length<=2,'Only short text that axe cannot classify is reviewed here');
  await target.evaluate(el=>el.scrollIntoView({block:'center',inline:'center',behavior:'instant'}));
  const evidence=await reviewSolidTextContrast(target);
  if(bidi)await page.screenshot({path:path.join(output,`${name}-bidi-contrast.png`)});
  return {rule:'color-contrast',target:node.target,original:node,evidence};
}

async function reviewNode({rule,node,...context}) {
  if(rule.id==='video-caption')return reviewVideo({...context,node});
  if(rule.id!=='color-contrast')return null;
  if(node.any.some(item=>item.data?.messageKey==='elmPartiallyObscuring'))return reviewText({...context,node,bidi:true});
  if(node.any.some(item=>item.data?.messageKey==='shortTextContent'))return reviewText({...context,node,bidi:false});
  return null;
}

export async function reviewReleaseAccessibility(context) {
  const {page,analysis,AxeBuilder,output,name}=context;
  assert.deepEqual(analysis.violations,[],JSON.stringify(analysis.violations));
  const manual=[];const remaining=[];
  for(const rule of analysis.incomplete) {
    const pending=[];
    for(const node of rule.nodes) {
      const review=await reviewNode({...context,rule,node});
      if(review)manual.push(review);else pending.push(node);
    }
    if(pending.length>0)remaining.push({...rule,nodes:pending});
  }
  await writeFile(path.join(output,`${name}-manual-accessibility-review.json`),JSON.stringify({originalIncomplete:analysis.incomplete.map(rule=>({id:rule.id,nodes:rule.nodes.length})),manual},null,2));
  return reviewScrollableContrast({page,analysis:{...analysis,incomplete:remaining},AxeBuilder,output,name});
}

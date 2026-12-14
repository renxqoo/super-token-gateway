import assert from 'node:assert/strict';

const parse=color=>{const values=color.match(/^rgba?\(([^)]+)\)$/)?.[1].split(/[,\s/]+/).filter(Boolean).map(Number);assert.ok(values?.length>=3&&values.every(Number.isFinite),color);return [...values.slice(0,3),values[3]??1];};
const composite=(fg,bg)=>fg.slice(0,3).map((value,index)=>value*fg[3]+bg[index]*(1-fg[3]));
const luminance=color=>color.map(value=>{value/=255;return value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4;}).reduce((sum,value,index)=>sum+value*[0.2126,0.7152,0.0722][index],0);

function readTextEvidence(element) {
    const layers=[];
    for(let current=element;current;current=current.parentElement) {
      const style=getComputedStyle(current);
      layers.push({tag:current.tagName,background:style.backgroundColor,image:style.backgroundImage,opacity:style.opacity,filter:style.filter,backdropFilter:style.backdropFilter,mixBlendMode:style.mixBlendMode,overflowX:style.overflowX,overflowY:style.overflowY,rect:current.getBoundingClientRect().toJSON()});
    }
    const style=getComputedStyle(element);
    const glyphs=[];
    const segmenter=new Intl.Segmenter(document.documentElement.lang,{granularity:'grapheme'});
    for(const node of element.childNodes) {
      if(node.nodeType!==Node.TEXT_NODE)continue;
      for(const {segment,index} of segmenter.segment(node.textContent)) {
        if(!segment.trim())continue;
        const range=document.createRange();range.setStart(node,index);range.setEnd(node,index+segment.length);
        for(const rect of range.getClientRects()) {
          if(!rect.width||!rect.height)continue;
          const hits=[0.25,0.5,0.75].map(fraction=>{
            const hit=document.elementFromPoint(rect.left+rect.width*fraction,rect.top+rect.height/2);
            return {fraction,tag:hit?.tagName,unobscured:!!hit&&element.contains(hit)};
          });
          glyphs.push({text:segment,rect:rect.toJSON(),hits});
        }
      }
    }
    return {tag:element.tagName,text:element.textContent,childElements:element.children.length,color:style.color,textFill:style.webkitTextFillColor,textShadow:style.textShadow,visibility:style.visibility,before:getComputedStyle(element,'::before').content,after:getComputedStyle(element,'::after').content,layers,glyphs,viewport:{width:innerWidth,height:innerHeight},pageWidth:document.documentElement.scrollWidth};
}

function assertTextVisibility(evidence) {
  assert.equal(evidence.childElements,0,'Solid-text review requires direct text without unreviewed child styling');
  assert.equal(evidence.visibility,'visible');assert.equal(evidence.textShadow,'none');
  assert.ok(['none','normal','""'].includes(evidence.before)&&['none','normal','""'].includes(evidence.after),'Pseudo content requires separate inspection');
  assert.ok(!evidence.textFill||evidence.textFill===evidence.color,'Text fill must equal the measured foreground');
  assert.ok(evidence.glyphs.length>0,'Actual non-whitespace text must be measured');
  assert.ok(evidence.pageWidth<=evidence.viewport.width+1,'Page overflow cannot be accepted');
  for(const glyph of evidence.glyphs) {
    assert.ok(glyph.rect.left>=-1&&glyph.rect.right<=evidence.viewport.width+1&&glyph.rect.top>=-1&&glyph.rect.bottom<=evidence.viewport.height+1,'Every text grapheme must be visible in the viewport');
    assert.ok(glyph.hits.every(hit=>hit.unobscured),`Text is occluded: ${glyph.text}`);
    for(const layer of evidence.layers.slice(1)) {
      if(['auto','scroll','hidden','clip'].includes(layer.overflowX))assert.ok(glyph.rect.left>=layer.rect.left-1&&glyph.rect.right<=layer.rect.right+1,'Text is horizontally clipped');
      if(['auto','scroll','hidden','clip'].includes(layer.overflowY))assert.ok(glyph.rect.top>=layer.rect.top-1&&glyph.rect.bottom<=layer.rect.bottom+1,'Text is vertically clipped');
    }
  }
}

function measureContrast(evidence) {
  let background=[255,255,255];let opaque=false;
  for(const layer of evidence.layers.toReversed()) {
    assert.equal(layer.image,'none');assert.equal(Number(layer.opacity),1);assert.equal(layer.filter,'none');assert.equal(layer.backdropFilter,'none');assert.equal(layer.mixBlendMode,'normal');
    const rgba=parse(layer.background);opaque ||= rgba[3]===1;background=composite(rgba,background);
  }
  assert.ok(opaque,'An explicit opaque solid background must be present');
  const foreground=composite(parse(evidence.color),background);
  const a=luminance(foreground),b=luminance(background),contrast=(Math.max(a,b)+0.05)/(Math.min(a,b)+0.05);
  assert.ok(contrast>=4.5,`Measured normal-text contrast ${contrast} is below WCAG AA`);
  return {foreground,background,contrast};
}

export async function reviewSolidTextContrast(target) {
  const evidence=await target.evaluate(readTextEvidence);
  assertTextVisibility(evidence);
  const colors=measureContrast(evidence);
  return {...evidence,...colors,required:4.5,result:'Every non-whitespace grapheme is visible and unobscured; solid computed foreground/background contrast passes WCAG AA.'};
}

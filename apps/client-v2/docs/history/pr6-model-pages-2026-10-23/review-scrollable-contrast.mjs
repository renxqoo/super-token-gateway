import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { reviewSolidTextContrast } from './review-solid-text-contrast.mjs';

const readBefore = element => {
        let clip = element.parentElement;
        while (clip && !['auto', 'scroll'].includes(getComputedStyle(clip).overflowX)) clip = clip.parentElement;
        if (!clip) return { scope: 'unknown' };
        clip.scrollLeft = 0;
        const nav = clip.closest('nav');
        const isNamedNavigation = nav && !!(nav.getAttribute('aria-label') ?? nav.getAttribute('aria-labelledby'));
        const isNamedRegion = clip.getAttribute('role') === 'region' && clip.tabIndex >= 0 && !!(clip.getAttribute('aria-label') ?? clip.getAttribute('aria-labelledby'));
        const rect = element.getBoundingClientRect();
        const bounds = clip.getBoundingClientRect();
        let scope = 'unknown';
        if (isNamedRegion) scope = 'region';
        if (isNamedNavigation && element.tagName === 'A') scope = 'navigation';
        return {
          tag: element.tagName, text: element.textContent,
          scope,
          clip: { left: bounds.left, right: bounds.right, width: clip.clientWidth, scrollWidth: clip.scrollWidth, scrollLeft: clip.scrollLeft },
          rect: { left: rect.left, right: rect.right, width: rect.width }, color: getComputedStyle(element).color,
        };

};

const readAfter = element => {
        let clip = element.parentElement;
        while (clip && !['auto', 'scroll'].includes(getComputedStyle(clip).overflowX)) clip = clip.parentElement;
        const rect = element.getBoundingClientRect();
        const bounds = clip.getBoundingClientRect();
        const centerX = (Math.max(rect.left, bounds.left) + Math.min(rect.right, bounds.right)) / 2;
        const centerY = (Math.max(rect.top, 0) + Math.min(rect.bottom, innerHeight)) / 2;
        const hit = document.elementFromPoint(centerX, centerY);
        return {
          clip: { left: bounds.left, right: bounds.right, scrollLeft: clip.scrollLeft },
          rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
          focusTag: document.activeElement.tagName,
          centerUnobscured: hit !== null && [element.contains(hit), hit.contains(element)].some(Boolean),
          scrollWidth: document.documentElement.scrollWidth, viewport: innerWidth,
        };

};

async function retestRevealed({ page, node, target, review, AxeBuilder, output, name, index }) {
      const revealed = await new AxeBuilder({ page }).include(node.target[0]).withRules(['color-contrast']).analyze();
      const file = `${name}-contrast-node-${index + 1}.json`;
      await writeFile(path.join(output, file), JSON.stringify(revealed, null, 2));
      review.retested = {
        report: file,
        violations: revealed.violations.map(item => ({ id: item.id, nodes: item.nodes })),
        incomplete: revealed.incomplete.map(item => ({ id: item.id, nodes: item.nodes })),
        passes: revealed.passes.map(item => ({ id: item.id, nodes: item.nodes.map(resultNode => ({ target: resultNode.target, checks: resultNode.any.map(check => ({ id: check.id, data: check.data })) })) })),
      };
      assert.deepEqual(review.retested.violations, [], 'The visible target must pass contrast');
      assert.deepEqual(review.retested.incomplete, [], 'The revealed target must be fully testable');
      if (revealed.passes.some(item => item.id === 'color-contrast' && item.nodes.length > 0)) {
        review.status = 'resolved-after-reveal';
      } else {
        assert.ok(revealed.inapplicable.some(item => item.id === 'color-contrast'), 'Axe must explicitly report the visible target inapplicable');
        review.solidTextEvidence = await reviewSolidTextContrast(target);
        review.status = 'resolved-after-reveal-solid-contrast';
      }
}

async function reviewClippedNode({ page, rule, node, review, AxeBuilder, output, name, index, capturedScopes }) {
      assert.equal(rule.id, 'color-contrast', 'Only proven clipped contrast findings can enter this review');
      assert.ok(node.any.some(check => check.id === 'color-contrast' && check.data?.messageKey === 'elmPartiallyObscured'), 'Only elmPartiallyObscured is supported');
      assert.equal(node.target.length, 1, 'Nested frames and shadow selectors need independent review');
      assert.equal(typeof node.target[0], 'string');
      const target = page.locator(node.target[0]);
      assert.equal(await target.count(), 1, 'The reported target must identify exactly one element');
      review.before = await target.evaluate(readBefore);
      assert.notEqual(review.before.scope, 'unknown', 'The target must belong to a named navigation or keyboard-accessible scroll region');
      assert.ok(review.before.clip.scrollWidth > review.before.clip.width + 1, 'The enclosing container must genuinely scroll horizontally');
      assert.ok(review.before.rect.left < review.before.clip.left - 1 || review.before.rect.right > review.before.clip.right + 1, 'The incomplete target must actually be clipped horizontally');
      if (review.before.scope === 'navigation') {
        await target.focus();
        assert.ok(await target.evaluate(element => element === document.activeElement), 'The link must receive keyboard focus');
      } else {
        assert.ok(await target.evaluate(element => {
          let clip = element.parentElement;
          while (clip && !['auto', 'scroll'].includes(getComputedStyle(clip).overflowX)) clip = clip.parentElement;
          clip?.focus();
          return clip === document.activeElement;
        }), 'The scrolling region must receive keyboard focus');
      }
      await target.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
      review.after = await target.evaluate(readAfter);
      assert.ok(review.after.rect.left >= review.after.clip.left - 1 && review.after.rect.right <= review.after.clip.right + 1, 'The entire target must become horizontally visible');
      assert.ok(review.after.centerUnobscured, 'The revealed target must not be occluded');
      assert.ok(review.after.scrollWidth <= review.after.viewport + 1, 'A page overflow regression cannot be accepted as a clipped contrast finding');
      await retestRevealed({ page, node, target, review, AxeBuilder, output, name, index });
      if (!capturedScopes.has(review.before.scope)) {
        await page.screenshot({ path: path.join(output, `${name}-contrast-visible-${review.before.scope}.png`) });
        capturedScopes.add(review.before.scope);
      }
}

export async function reviewScrollableContrast({ page, analysis, AxeBuilder, output, name }) {
  const reviews = [];
  const capturedScopes = new Set();
  for (const rule of analysis.incomplete) for (const node of rule.nodes) {
    const review = { rule: rule.id, target: node.target, originalSummary: node.failureSummary };
    try {
      await reviewClippedNode({ page, rule, node, review, AxeBuilder, output, name, index: reviews.length, capturedScopes });
    } catch (error) {
      review.status = 'unresolved';
      review.error = String(error.stack ?? error);
    }
    reviews.push(review);
  }
  const result = {
    originalIncompleteRules: analysis.incomplete.length,
    reviewedNodes: reviews.length,
    resolvedNodes: reviews.filter(item => item.status.startsWith('resolved-after-reveal')).length,
    unresolvedNodes: reviews.filter(item => item.status === 'unresolved').length,
    method: 'Preserve original axe findings; reveal and focus each legally clipped target, verify unclipped geometry and rerun the same contrast rule on that exact target. No rules or nodes are excluded from the original page scan.',
    reviews,
  };
  const report = `${name}-scrollable-contrast-review.json`;
  await writeFile(path.join(output, report), JSON.stringify(result, null, 2));
  assert.equal(result.unresolvedNodes, 0, `Unresolved incomplete findings require investigation: ${report}`);
  return { originalIncompleteRules: result.originalIncompleteRules, reviewedNodes: result.reviewedNodes, resolvedNodes: result.resolvedNodes, unresolvedNodes: result.unresolvedNodes, report };
}

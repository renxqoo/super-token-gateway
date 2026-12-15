import { expect, test } from 'vitest';
import { modelPageFixture } from '../../../model-content/testing';
import { modelDocumentationDateLabels } from '../model-documentation-date-labels';

test('documentation dates stay in UTC across the Singapore midnight boundary', () => {
  const page = modelPageFixture();
  page.updatedAt = '2026-01-01T23:30:00Z';
  expect(modelDocumentationDateLabels(page, 'en')[page.updatedAt]).toBe('Jan 1, 2026');
});

test('invalid or missing documentation evidence dates do not break the model page', () => {
  const page = modelPageFixture();
  page.updatedAt = 'not-a-date';
  page.pricing.observedAt = undefined;
  page.publicSources = [{ label: 'Source', url: 'https://example.com', checkedAt: 'not-a-date' }];
  page.examples[0].provenance = { kind: 'illustration', sourceLabel: 'Editorial' };
  expect(modelDocumentationDateLabels(page, 'zh')).not.toHaveProperty('not-a-date');
});

import { render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import { TestModelDocumentation } from './render-model-documentation';

import { createModelPage } from './model-page-fixture';

test('CMS text is escaped and executable link or media schemes are never mounted', () => {
  const page = createModelPage();
  page.examples[0].description = '<script>alert("content")</script>';
  page.integration.docsUrl = 'javascript:alert(1)';
  page.publicSources = [{ label: 'Unsafe source', url: 'data:text/html,unsafe', checkedAt: '' }];
  page.examples[0].mediaType = 'image';
  page.examples[0].mediaUrl = 'javascript:alert(2)';
  page.relatedModels = [
    { slug: '//outside.example/path', label: 'Unsafe related', description: '' },
  ];
  const { container } = render(<TestModelDocumentation page={page} />);
  expect(screen.getByText('<script>alert("content")</script>')).toBeVisible();
  expect(container.querySelector('script')).not.toBeInTheDocument();
  expect(
    container.querySelector(
      'a[href^="javascript:"], a[href^="data:"], img[src^="javascript:"], img[src^="data:"]',
    ),
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Unsafe source' })).not.toBeInTheDocument();
  expect(screen.queryByRole('link', { name: 'Unsafe related' })).not.toBeInTheDocument();
});

test('publishing revised documentation updates scenarios without starting asynchronous execution', () => {
  const page = createModelPage();
  const fetcher = vi.spyOn(globalThis, 'fetch');
  const { rerender } = render(<TestModelDocumentation page={page} />);
  const next = structuredClone(page);
  next.updatedAt = '2026-10-23T10:00:00.000Z';
  next.variants[0].description = 'Revised published scenario';
  rerender(<TestModelDocumentation page={next} />);
  expect(screen.getByText('Revised published scenario')).toBeVisible();
  expect(fetcher).not.toHaveBeenCalled();
});

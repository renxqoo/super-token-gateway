import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { BlogDetailPage } from '..';
import { BlogFeaturedModelCard } from '../blog-featured-model-card';
import { createBlogDetail, createBlogSummary } from '../testing';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('BlogDetailPage', () => {
  it.each([0, 1])('returns focus to the exact opener when image %i is repeated', async (index) => {
    const { post } = createBlogDetail();
    const image = post.body.children.find((node) => node.type === 'media');
    if (!image) throw new Error('Expected the article fixture to contain an image');
    const user = userEvent.setup();
    render(
      <TestLocaleProvider>
        <BlogDetailPage
          post={{ ...post, body: { version: 1, children: [image, image] } }}
          related={[]}
          locale="en"
        />
      </TestLocaleProvider>,
    );
    const openers = screen.getAllByRole('button', { name: 'Open image preview: Latency chart' });
    expect(openers).toHaveLength(2);
    await user.click(openers[index]);
    expect(await screen.findByRole('dialog', { name: 'Image preview' })).toBeVisible();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(openers[index]).toHaveFocus());
  });

  it('renders stitch editorial header, TOC, CTA buttons, code copy, natural-ratio inline image lightbox, featured model card, and compact related posts', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(window, 'isSecureContext', {
      configurable: true,
      value: true,
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const detail = createBlogDetail({}, [
      createBlogSummary(2, { title: 'Related Guide', slug: 'related-guide' }),
    ]);

    const { container } = render(
      <TestLocaleProvider>
        <BlogDetailPage
          post={detail.post}
          related={detail.related}
          locale="en"
          preview
          sidebarCard={
            <BlogFeaturedModelCard
              model={{
                modelId: 'openai/gpt-image-2-2k',
                displayName: 'GPT Image 2 · 2K',
                priceLabel: '$0.05 / image',
                referencePriceLabel: '$0.428',
                discountLabel: '-88.3%',
              }}
            />
          }
        />
      </TestLocaleProvider>,
    );

    const breadcrumb = screen.getByRole('navigation', { name: 'Breadcrumb' });
    expect(breadcrumb).toHaveTextContent('Blog');

    expect(screen.getByRole('heading', { level: 1, name: detail.post.title })).toBeInTheDocument();
    expect(screen.getByText(detail.post.summary)).toBeInTheDocument();
    expect(screen.queryByText(/share:/i)).not.toBeInTheDocument();
    expect(container.querySelector('header img')).toBeNull();

    const copyModelBtn = screen.getByRole('button', { name: 'Copy Model ID' });
    await user.click(copyModelBtn);
    expect(writeText).toHaveBeenCalledWith('openai/gpt-image-2-2k');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied!' })).toBeVisible());

    const tocNavs = screen.getAllByRole('navigation', { name: 'On this page' });
    expect(tocNavs.length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector('#section-1')).toHaveTextContent('Architecture Overview');
    expect(container.querySelector('#section-2')).toHaveTextContent('Next Steps');

    const internalCta = screen.getByRole('link', { name: 'Explore Models' });
    expect(internalCta).toHaveAttribute('href', '/models');
    const externalCta = screen.getByRole('link', { name: 'Read API Docs' });
    expect(externalCta).toHaveAttribute('href', 'https://docs.oneaster.ai/quickstart');
    expect(externalCta).toHaveAttribute('target', '_blank');
    expect(externalCta).toHaveAttribute('rel', 'noopener noreferrer');

    const copyButton = screen.getByRole('button', { name: 'Copy code' });
    await user.click(copyButton);
    expect(writeText).toHaveBeenCalledWith(
      'const response = await oneaster.chat.create({ model: "gpt-5" });',
    );
    await waitFor(() => expect(screen.getByText('Copied')).toBeInTheDocument());

    const inlineImgButton = screen.getByRole('button', {
      name: 'Open image preview: Latency chart',
    });
    expect(inlineImgButton.querySelector('img')).not.toHaveClass('aspect-square');
    await user.click(inlineImgButton);
    await waitFor(() =>
      expect(screen.getByRole('dialog', { name: 'Image preview' })).toBeInTheDocument(),
    );
    await user.click(screen.getByRole('button', { name: 'Close preview' }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Image preview' })).not.toBeInTheDocument(),
    );

    expect(screen.getByRole('heading', { level: 2, name: 'Continue reading' })).toBeInTheDocument();
    expect(container.querySelectorAll('[data-related-card="true"]')).toHaveLength(1);
    expect(screen.getByRole('link', { name: 'Related Guide' })).toHaveAttribute(
      'href',
      '/blog/related-guide',
    );
    expect(screen.getByRole('button', { name: /exit preview/i })).toBeInTheDocument();
  });
});

describe('BlogDetailPage rich text blocks', () => {
  it('renders blog themed code blocks, sized aligned media, and semantic tables', () => {
    const detail = createBlogDetail({
      body: {
        version: 1,
        children: [
          {
            type: 'media',
            collection: 'media',
            id: '55555555-5555-4555-8555-555555555555',
            width: 50,
            align: 'center',
            asset: {
              url: '/media/diagram.png',
              mimeType: 'image/png',
              alt: 'Sized diagram',
              width: 1200,
              height: 600,
            },
          },
          {
            type: 'codeBlock',
            language: 'typescript',
            theme: 'dracula',
            code: 'export const ready = true;',
          },
          {
            type: 'table',
            children: [
              {
                type: 'tableRow',
                children: [
                  {
                    type: 'tableCell',
                    header: true,
                    children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Plan' }] }],
                  },
                  {
                    type: 'tableCell',
                    header: true,
                    children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Quota' }] }],
                  },
                ],
              },
              {
                type: 'tableRow',
                children: [
                  {
                    type: 'tableCell',
                    colSpan: 2,
                    children: [
                      { type: 'paragraph', children: [{ type: 'text', text: 'Unlimited' }] },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    });
    const { container } = render(
      <TestLocaleProvider>
        <BlogDetailPage post={detail.post} related={[]} locale="en" preview />
      </TestLocaleProvider>,
    );
    const figure = container.querySelector('figure');
    expect(figure).toHaveStyle({ width: '50%' });
    expect(figure?.className).toContain('mx-auto');
    const codeRegion = container.querySelector('[data-code-theme="dracula"]');
    expect(codeRegion).not.toBeNull();
    expect(codeRegion).toHaveTextContent('export const ready = true;');
    expect(container.querySelector('table thead th')).toHaveTextContent('Plan');
    expect(container.querySelector('table tbody td')).toHaveAttribute('colspan', '2');
  });
});

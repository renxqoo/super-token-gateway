import { render, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { ContentRichText, countRichTextWords, parsePublicRichText, richTextToPlainText } from '..';
import { document, element, link, text } from './fixtures';
function content(...children: unknown[]) {
  const parsed = parsePublicRichText(document(...children));
  if (!parsed) throw new Error('Expected document');
  return parsed;
}
test('server rendering escapes source HTML and preserves text whitespace', () => {
  const rich = content(
    element('paragraph', [
      text('<script>alert("x")</script>  & <img src=x onerror=alert(1)>\t  tail\nnext'),
    ]),
  );
  const html = renderToStaticMarkup(<ContentRichText content={rich} />);
  expect(html).toContain('&lt;script&gt;');
  expect(html).toContain('&lt;img');
  expect(html).not.toContain('<script>');
  const { container } = render(<ContentRichText content={rich} />);
  expect(container.querySelector('script, img')).toBeNull();
  expect(container.querySelector('p')?.textContent).toContain('\t  tail\nnext');
});

test('native links preserve safe destinations without adding executable attributes', () => {
  const { container } = render(
    <ContentRichText
      content={content(
        element('paragraph', [
          link('/docs?mode=api#usage'),
          link('https://example.test/reference'),
        ]),
      )}
    />,
  );
  const links = screen.getAllByRole('link', { name: 'Link' });
  expect(links[0]).toHaveAttribute('href', '/docs?mode=api#usage');
  expect(links[1]).toHaveAttribute('href', 'https://example.test/reference');
  expect(links[1]).not.toHaveAttribute('target');
  expect(container.querySelector('[onclick]')).toBeNull();
});

test('renders editorial quote, horizontalRule, codeBlock, checklist, button link and custom slots', () => {
  const rich = content(
    { type: 'quote', children: [element('paragraph', [text('Design note')])] },
    { type: 'horizontalRule' },
    { type: 'codeBlock', language: 'bash', code: 'curl https://api.oneaster.ai' },
    {
      type: 'list',
      kind: 'check',
      children: [{ type: 'listItem', checked: true, children: [text('Completed step')] }],
    },
    element('paragraph', [
      { type: 'link', presentation: 'button', url: '/models', children: [text('Open models')] },
    ]),
  );
  const { container } = render(
    <ContentRichText
      content={rich}
      variant="editorial"
      renderButton={({ href, children }) => (
        <a data-testid="custom-cta" href={href}>
          {children}
        </a>
      )}
      renderCodeBlock={({ code, language }) => (
        <div data-testid="custom-code" data-lang={language}>
          {code}
        </div>
      )}
    />,
  );
  expect(container.querySelector('blockquote')?.textContent).toBe('Design note');
  expect(container.querySelector('hr')).not.toBeNull();
  expect(screen.getByTestId('custom-code')).toHaveAttribute('data-lang', 'bash');
  expect(screen.getByTestId('custom-code')).toHaveTextContent('curl https://api.oneaster.ai');
  expect(screen.getByTestId('custom-cta')).toHaveAttribute('href', '/models');
  expect(container.querySelector('input[type="checkbox"]')).toBeChecked();
});

test('renders themed highlighted codeBlock, sized aligned media, and semantic tables', () => {
  const mediaId = '44444444-4444-4444-8444-444444444444';
  const parsed = parsePublicRichText(
    document(
      {
        type: 'codeBlock',
        language: 'typescript',
        theme: 'one-dark',
        code: 'const count = 42;',
      },
      { type: 'media', collection: 'media', id: mediaId, width: 50, align: 'right' },
      {
        type: 'table',
        children: [
          {
            type: 'tableRow',
            children: [
              {
                type: 'tableCell',
                header: true,
                children: [element('paragraph', [text('Column A')])],
              },
              {
                type: 'tableCell',
                header: true,
                children: [element('paragraph', [text('Column B')])],
              },
            ],
          },
          {
            type: 'tableRow',
            children: [
              {
                type: 'tableCell',
                colSpan: 2,
                children: [element('paragraph', [text('Merged cell')])],
              },
            ],
          },
        ],
      },
    ),
    {
      media: new Map([
        [
          mediaId,
          {
            url: '/media/sample.png',
            mimeType: 'image/png',
            alt: 'Sample diagram',
            width: 600,
            height: 400,
          },
        ],
      ]),
    },
  );
  if (!parsed) throw new Error('Expected parsed document');
  const { container } = render(<ContentRichText content={parsed} variant="editorial" />);
  const codeBlock = container.querySelector('[data-code-theme="one-dark"]');
  expect(codeBlock).not.toBeNull();
  expect(codeBlock).toHaveTextContent('const count = 42;');
  expect(codeBlock?.querySelectorAll('code span').length).toBeGreaterThan(0);

  const image = screen.getByRole('img', { name: 'Sample diagram' });
  expect(image).toHaveStyle({ width: '50%' });
  expect(image.className).toContain('ms-auto');

  const table = container.querySelector('table');
  expect(table).not.toBeNull();
  const headers = table?.querySelectorAll('thead th');
  expect(headers).toHaveLength(2);
  expect(headers?.[0]).toHaveAttribute('scope', 'col');
  const mergedCell = table?.querySelector('tbody td');
  expect(mergedCell).toHaveAttribute('colspan', '2');
  expect(mergedCell).toHaveTextContent('Merged cell');
});

test('clamps rich-text level-1 headings to h2 and extracts plain text and word counts', () => {
  const rich = content(
    { type: 'heading', level: 1, children: [text('Embedded Title')] },
    element('paragraph', [text('Fast unified AI API gateway.')]),
  );
  const { container } = render(<ContentRichText content={rich} />);
  expect(container.querySelector('h1')).toBeNull();
  expect(container.querySelector('h2')).toHaveTextContent('Embedded Title');
  expect(richTextToPlainText(rich)).toBe('Embedded Title Fast unified AI API gateway.');
  expect(countRichTextWords(rich)).toBe(7);
});

import { describe, expect, it } from 'vitest';
import { parsePublicRichText } from '..';
import { document, element, link, text } from './fixtures';

describe('native public rich text protocol boundary', () => {
  it('accepts only explicit nullable content or the versioned native document', () => {
    expect(parsePublicRichText(null)).toBeNull();
    for (const value of [
      undefined,
      false,
      '',
      [],
      {},
      new Date(),
      { root: null },
      { version: 2, children: [] },
      { ...document(), extra: true },
    ])
      expect(() => parsePublicRichText(value)).toThrow();
    expect(parsePublicRichText(document())?.children).toEqual([]);
  });
  it.each(['script', 'iframe', 'upload', 'html', 'code', 'tab', 'linebreak', 'unknown'])(
    'rejects unregistered node %s without silently dropping it',
    (type) => {
      expect(() => parsePublicRichText(document(element(type)))).toThrow();
    },
  );
  it('rejects extra attributes, malformed children and non-string text', () => {
    for (const node of [
      null,
      [],
      'text',
      { ...text(), text: 42 },
      { ...text(), format: 1 },
      { ...text(), version: 1 },
      element('paragraph', [], { onclick: 'alert(1)' }),
      element('paragraph', [], { children: null }),
      element('heading', [], { tag: 'h1' }),
      { ...link('/docs'), newTab: true },
    ])
      expect(() => parsePublicRichText(document(node))).toThrow();
  });
  it('rejects invalid HTML nesting and nested links', () => {
    for (const node of [
      text(),
      link('/docs'),
      element('listItem'),
      element('paragraph', [element('heading')]),
      element('list', [element('paragraph')]),
      element('paragraph', [{ type: 'link', url: '/outer', children: [link('/inner')] }]),
    ])
      expect(() => parsePublicRichText(document(node))).toThrow();
  });
  it.each([
    'javascript:alert(1)',
    'JaVaScRiPt:alert(1)',
    'data:text/html,test',
    '//evil.test/path',
    '/\\evil.test',
    'https://user:password@example.test/',
    'https://user@example.test/',
    'https://example.test/\npath',
    '/path\tname',
    '/path\u0000name',
    '/path\u007fname',
    '/path\u0085name',
    ' https://example.test',
    'https://example.test/a b',
    'http://',
    'https://[',
    'ftp://example.test',
    'models/example',
    '#fragment',
    '',
    '/'.repeat(2049),
    null,
    42,
  ])('rejects unsafe or non-contract link URL %j', (url) => {
    expect(() => parsePublicRichText(document(element('paragraph', [link(url)])))).toThrow();
  });

  it.each([
    '/models/example?source=docs#usage',
    '/',
    'https://example.test/docs#intro',
    'HTTP://example.test:8080/a',
    'mailto:editor@example.test?subject=Article',
    'tel:+6565550100',
    `/${'a'.repeat(2047)}`,
  ])('preserves safe URL %s', (url) => {
    const parsed = parsePublicRichText(document(element('paragraph', [link(url)])));
    expect(parsed?.children).toMatchObject([{ children: [{ url }] }]);
  });

  it('accepts maximum-size CMS bodies after block normalization and rejects oversized trees', () => {
    expect(
      parsePublicRichText(
        document(
          element(
            'paragraph',
            Array.from({ length: 19_999 }, () => text()),
          ),
        ),
      )?.children,
    ).toHaveLength(1);
    const oversized = Array.from({ length: 20_000 }, () => text());
    expect(() => parsePublicRichText(document(element('paragraph', oversized)))).toThrow();
  });
  it('accepts depth 32 then rejects deeper native lists and cycles', () => {
    let child = element('listItem', [element('paragraph', [text()])]);
    for (let depth = 0; depth < 14; depth++)
      child = element('listItem', [element('list', [child])]);
    expect(parsePublicRichText(document(element('list', [child])))).not.toBeNull();
    expect(() =>
      parsePublicRichText(
        document(element('list', [element('listItem', [element('list', [child])])])),
      ),
    ).toThrow();
    const cycle = element('listItem');
    cycle.children.push(element('list', [cycle]));
    expect(() => parsePublicRichText(document(element('list', [cycle])))).toThrow();
  });
  it('returns an independent tree instead of mutable source aliases', () => {
    const sourceText = text('Original');
    const source = document(element('paragraph', [sourceText]));
    const parsed = parsePublicRichText(source);
    sourceText.text = 'Changed';
    source.children.length = 0;
    expect(parsed?.children).toMatchObject([{ children: [{ text: 'Original' }] }]);
  });
  it('parses quote, horizontalRule, codeBlock, checklist, button links, reference links and block layout', () => {
    const relationId = '11111111-1111-4111-8111-111111111111';
    const parsed = parsePublicRichText(
      document(
        {
          type: 'quote',
          align: 'center',
          indent: 1,
          children: [element('paragraph', [text('Quoted insight')])],
        },
        { type: 'horizontalRule' },
        { type: 'codeBlock', language: 'ts', theme: 'one-dark', code: 'const x = 1;' },
        {
          type: 'list',
          kind: 'check',
          children: [
            { type: 'listItem', checked: true, children: [text('Done')] },
            { type: 'listItem', checked: false, children: [text('Todo')] },
          ],
        },
        element('paragraph', [
          { type: 'link', presentation: 'button', url: '/models', children: [text('Try models')] },
        ]),
        element('paragraph', [
          {
            type: 'link',
            reference: { collection: 'articles', id: relationId },
            children: [text('Related article')],
          },
        ]),
      ),
      {
        relations: new Map([
          [`articles:${relationId}`, { title: 'Related', url: '/en/blog/related-article' }],
        ]),
      },
    );
    expect(parsed?.children).toEqual([
      {
        type: 'quote',
        align: 'center',
        indent: 1,
        children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Quoted insight' }] }],
      },
      { type: 'horizontalRule' },
      { type: 'codeBlock', language: 'ts', theme: 'one-dark', code: 'const x = 1;' },
      {
        type: 'list',
        kind: 'check',
        children: [
          { type: 'listItem', checked: true, children: [{ type: 'text', text: 'Done' }] },
          { type: 'listItem', checked: false, children: [{ type: 'text', text: 'Todo' }] },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            url: '/models',
            presentation: 'button',
            children: [{ type: 'text', text: 'Try models' }],
          },
        ],
      },
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            reference: {
              collection: 'articles',
              id: relationId,
              target: { title: 'Related', url: '/en/blog/related-article' },
            },
            children: [{ type: 'text', text: 'Related article' }],
          },
        ],
      },
    ]);
  });

  it('parses media layout attributes and structured tables with headers and spans', () => {
    const mediaId = '22222222-2222-4222-8222-222222222222';
    const asset = {
      url: '/media/demo.png',
      mimeType: 'image/png',
      alt: 'Demo',
      width: 800,
      height: 600,
    };
    const parsed = parsePublicRichText(
      document(
        { type: 'media', collection: 'media', id: mediaId, width: 50, align: 'center' },
        {
          type: 'table',
          children: [
            {
              type: 'tableRow',
              children: [
                {
                  type: 'tableCell',
                  header: true,
                  children: [element('paragraph', [text('Model')])],
                },
                {
                  type: 'tableCell',
                  header: true,
                  children: [element('paragraph', [text('Latency')])],
                },
              ],
            },
            {
              type: 'tableRow',
              children: [
                {
                  type: 'tableCell',
                  colSpan: 2,
                  rowSpan: 2,
                  children: [element('paragraph', [text('Summary')])],
                },
              ],
            },
          ],
        },
      ),
      { media: new Map([[mediaId, asset]]) },
    );
    expect(parsed?.children).toEqual([
      { type: 'media', collection: 'media', id: mediaId, asset, width: 50, align: 'center' },
      {
        type: 'table',
        children: [
          {
            type: 'tableRow',
            children: [
              {
                type: 'tableCell',
                header: true,
                children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Model' }] }],
              },
              {
                type: 'tableCell',
                header: true,
                children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Latency' }] }],
              },
            ],
          },
          {
            type: 'tableRow',
            children: [
              {
                type: 'tableCell',
                colSpan: 2,
                rowSpan: 2,
                children: [{ type: 'paragraph', children: [{ type: 'text', text: 'Summary' }] }],
              },
            ],
          },
        ],
      },
    ]);
  });

  it('rejects malformed table nesting, root table children and relationship media attributes', () => {
    const relationId = '33333333-3333-4333-8333-333333333333';
    const cell = { type: 'tableCell', children: [element('paragraph', [text('A')])] };
    const row = { type: 'tableRow', children: [cell] };
    const nestedTable = { type: 'table', children: [row] };
    for (const node of [
      row,
      cell,
      { type: 'table', children: [] },
      { type: 'table', children: [cell] },
      { type: 'table', children: [{ type: 'tableRow', children: [] }] },
      { type: 'table', children: [{ type: 'tableRow', children: [element('paragraph')] }] },
      {
        type: 'table',
        children: [{ type: 'tableRow', children: [{ type: 'tableCell', children: [] }] }],
      },
      {
        type: 'table',
        children: [
          { type: 'tableRow', children: [{ type: 'tableCell', children: [nestedTable] }] },
        ],
      },
      {
        type: 'table',
        children: [
          {
            type: 'tableRow',
            children: [
              {
                type: 'tableCell',
                children: [element('list', [element('listItem', [nestedTable])])],
              },
            ],
          },
        ],
      },
      element('list', [element('listItem', [row])]),
      { type: 'relationship', collection: 'articles', id: relationId, width: 50 },
      { type: 'relationship', collection: 'articles', id: relationId, align: 'center' },
    ])
      expect(() => parsePublicRichText(document(node))).toThrow();

    const mediaId = '44444444-4444-4444-8444-444444444444';
    const mediaMap = new Map([
      [
        mediaId,
        { url: '/media/demo.png', mimeType: 'image/png', alt: 'Demo', width: 100, height: 100 },
      ],
    ]);
    for (const node of [
      { type: 'media', collection: 'media', id: mediaId, width: 9 },
      { type: 'media', collection: 'media', id: mediaId, width: 101 },
      { type: 'media', collection: 'media', id: mediaId, width: 50.5 },
      { type: 'media', collection: 'media', id: mediaId, width: '50' },
      { type: 'media', collection: 'media', id: mediaId, align: 'justify' },
    ])
      expect(() => parsePublicRichText(document(node), { media: mediaMap })).toThrow();
  });
});

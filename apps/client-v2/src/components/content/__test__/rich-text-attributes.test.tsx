import { expect, it } from 'vitest';

import { parsePublicRichText } from '..';

it.each([
  { type: 'heading', level: 0, children: [] },
  { type: 'heading', level: 7, children: [] },
  { type: 'list', kind: 'bullet', start: 2, children: [] },
  { type: 'list', kind: 'number', start: 2147483648, children: [] },
  { type: 'list', kind: 'number', start: 0, children: [] },
  { type: 'list', kind: 'check', start: 2, children: [] },
  { type: 'list', kind: 'other', children: [] },
  { type: 'list', kind: 'check', children: [{ type: 'listItem', checked: 'yes', children: [] }] },
  { type: 'paragraph', align: 'middle', children: [] },
  { type: 'paragraph', indent: -1, children: [] },
  { type: 'paragraph', indent: 9, children: [] },
  { type: 'horizontalRule', children: [] },
  { type: 'codeBlock', code: 123 },
  { type: 'codeBlock', code: 'x', language: 'bad lang' },
  { type: 'codeBlock', code: 'x', theme: 'unknown-theme' },
  { type: 'codeBlock', code: 'x', theme: 123 },
  { type: 'codeBlock', code: 'x'.repeat(50_001) },
  {
    type: 'table',
    children: [
      {
        type: 'tableRow',
        children: [
          { type: 'tableCell', header: false, children: [{ type: 'paragraph', children: [] }] },
        ],
      },
    ],
  },
  {
    type: 'table',
    children: [
      {
        type: 'tableRow',
        children: [
          { type: 'tableCell', colSpan: 1, children: [{ type: 'paragraph', children: [] }] },
        ],
      },
    ],
  },
  {
    type: 'table',
    children: [
      {
        type: 'tableRow',
        children: [
          { type: 'tableCell', colSpan: 25, children: [{ type: 'paragraph', children: [] }] },
        ],
      },
    ],
  },
  {
    type: 'table',
    children: [
      {
        type: 'tableRow',
        children: [
          { type: 'tableCell', rowSpan: 1, children: [{ type: 'paragraph', children: [] }] },
        ],
      },
    ],
  },
  {
    type: 'table',
    children: [
      {
        type: 'tableRow',
        children: [
          { type: 'tableCell', rowSpan: 101, children: [{ type: 'paragraph', children: [] }] },
        ],
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        type: 'link',
        url: '/models',
        presentation: 'badge',
        children: [{ type: 'text', text: 'Go' }],
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        type: 'link',
        url: '/models',
        presentation: 'button',
        children: [{ type: 'text', text: '   ' }],
      },
    ],
  },
  {
    type: 'paragraph',
    children: [
      {
        type: 'link',
        url: '/models',
        reference: { collection: 'articles', id: '11111111-1111-4111-8111-111111111111' },
        children: [{ type: 'text', text: 'Conflict' }],
      },
    ],
  },
  ...[[], ['bold', 'bold'], ['subscript', 'superscript'], ['unknown']].map((format) => ({
    type: 'paragraph',
    children: [{ type: 'text', text: 'x', format }],
  })),
])('rejects malformed rich text attribute %j', (node) => {
  expect(() => parsePublicRichText({ version: 1, children: [node] })).toThrow();
});

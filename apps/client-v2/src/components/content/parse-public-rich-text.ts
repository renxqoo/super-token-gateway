import type {
  CodeBlockTheme,
  PublicRichText,
  PublicRichTextExtension,
  PublicRichTextNode,
  RichTextAlign,
  RichTextFormat,
  RichTextMedia,
  RichTextMediaAlign,
  RichTextRelation,
} from './public-rich-text';
import { choice, invalid, keys, record, safeUrl } from './rich-text-guards';
import { isContentId } from '../../lib/content/content-id';

interface ParseBindings {
  media: ReadonlyMap<string, RichTextMedia>;
  relations: ReadonlyMap<string, RichTextRelation>;
}

interface ElementContext {
  bindings: ParseBindings;
  inTable: boolean;
}

const MAX_CODE_LENGTH = 50_000;
const MAX_PUBLIC_NODES = 20_000;
const MAX_TABLE_ROWS = 100;
const MAX_TABLE_COLS = 24;
const LANGUAGE_PATTERN = /^[a-z0-9_+#.-]{1,40}$/iu;
const CODE_BLOCK_THEMES: readonly CodeBlockTheme[] = [
  'github-light',
  'github-dark',
  'one-dark',
  'dracula',
  'tokyo-night',
  'nord',
  'monokai',
  'solarized-light',
];
const MEDIA_ALIGNMENTS: readonly RichTextMediaAlign[] = ['left', 'center', 'right'];
const ROOT_DISALLOWED = new Set(['text', 'listItem', 'link', 'tableRow', 'tableCell']);
const TABLE_CELL_DISALLOWED = new Set(['table', 'tableRow', 'tableCell', 'listItem']);

export function parsePublicRichText<Extension extends PublicRichTextExtension = never>(
  input: unknown,
  {
    media = new Map(),
    relations = new Map(),
    parseExtension,
  }: Partial<ParseBindings> & {
    parseExtension?: (node: Readonly<Record<string, unknown>>) => Extension | undefined;
  } = {},
): PublicRichText<Extension> | null {
  if (input === null) return null;
  const document = record(input);
  keys(document, ['version', 'children']);
  if (document.version !== 1 || !Array.isArray(document.children)) return invalid();
  const bindings: ParseBindings = { media, relations };
  let count = 0;
  function visit(inputNode: unknown, depth: number, inTable: boolean): PublicRichTextNode {
    if (++count > MAX_PUBLIC_NODES || depth > 32) return invalid();
    const node = record(inputNode);
    if (node.type === 'text') return parseTextNode(node);
    if (node.type === 'horizontalRule') return parseHorizontalRule(node);
    if (node.type === 'codeBlock') return parseCodeBlock(node);
    if (node.type === 'relationship' || node.type === 'media') return reference(node, bindings);
    if (!Array.isArray(node.children)) return invalid();
    const childInTable = inTable || node.type === 'table';
    const children = node.children.map((child: unknown) => visit(child, depth + 1, childInTable));
    return parseElementNode(node, children, { bindings, inTable });
  }
  const children = document.children.map((child: unknown) => {
    const extension = parseExtension?.(record(child));
    if (extension === undefined) return visit(child, 1, false);
    if (++count > MAX_PUBLIC_NODES) return invalid();
    return extension;
  });
  if (children.some((node) => ROOT_DISALLOWED.has(node.type))) return invalid();
  return { version: 1, children };
}

function parseTextNode(node: Record<string, unknown>): PublicRichTextNode {
  keys(node, ['type', 'text', 'format']);
  if (typeof node.text !== 'string') return invalid();
  return {
    type: 'text',
    text: node.text,
    ...(node.format === undefined ? {} : { format: parseFormat(node.format) }),
  };
}

function parseHorizontalRule(node: Record<string, unknown>): PublicRichTextNode {
  keys(node, ['type']);
  return { type: 'horizontalRule' };
}

function parseCodeBlock(node: Record<string, unknown>): PublicRichTextNode {
  keys(node, ['type', 'code', 'language', 'theme']);
  if (typeof node.code !== 'string' || node.code.length > MAX_CODE_LENGTH) return invalid();
  if (
    node.language !== undefined &&
    (typeof node.language !== 'string' || !LANGUAGE_PATTERN.test(node.language))
  )
    return invalid();
  const theme =
    node.theme === undefined ? undefined : choice<CodeBlockTheme>(node.theme, CODE_BLOCK_THEMES);
  return {
    type: 'codeBlock',
    code: node.code,
    ...(node.language === undefined ? {} : { language: node.language }),
    ...(theme === undefined ? {} : { theme }),
  };
}

function parseLayout(node: Record<string, unknown>) {
  const align =
    node.align === undefined
      ? undefined
      : choice<RichTextAlign>(node.align, ['left', 'center', 'right', 'justify']);
  const { indent } = node;
  if (
    indent !== undefined &&
    (typeof indent !== 'number' || !Number.isInteger(indent) || indent < 0 || indent > 8)
  )
    return invalid();
  return {
    ...(align === undefined ? {} : { align }),
    ...(indent === undefined ? {} : { indent }),
  };
}

function parseLinkNode(
  node: Record<string, unknown>,
  children: PublicRichTextNode[],
  bindings: ParseBindings,
): PublicRichTextNode {
  keys(node, ['type', 'url', 'reference', 'presentation', 'children']);
  if (children.some((child) => child.type !== 'text')) return invalid();
  if (node.reference !== undefined) {
    if (node.url !== undefined || node.presentation !== undefined) return invalid();
    const ref = record(node.reference);
    keys(ref, ['collection', 'id']);
    if (typeof ref.collection !== 'string' || !ref.collection.trim() || !isContentId(ref.id))
      return invalid();
    const target = bindings.relations.get(`${ref.collection}:${ref.id}`);
    return {
      type: 'link',
      reference: {
        collection: ref.collection,
        id: ref.id,
        target: target ? { title: target.title, url: safeUrl(target.url) } : null,
      },
      children,
    };
  }
  const url = safeUrl(node.url);
  if (node.presentation !== undefined) {
    if (node.presentation !== 'button') return invalid();
    const hasLabel = children.some(
      (child) => child.type === 'text' && child.text.trim().length > 0,
    );
    if (!hasLabel) return invalid();
    return { type: 'link', url, presentation: 'button', children };
  }
  return { type: 'link', url, children };
}

function parseElementNode(
  node: Record<string, unknown>,
  children: PublicRichTextNode[],
  context: ElementContext,
): PublicRichTextNode {
  if (node.type === 'link') return parseLinkNode(node, children, context.bindings);
  if (node.type === 'table') return parseTableNode(node, children, context.inTable);
  if (node.type === 'tableRow') return parseTableRowNode(node, children);
  if (node.type === 'tableCell') return parseTableCellNode(node, children);
  const type = choice(node.type, ['paragraph', 'quote', 'heading', 'list', 'listItem']);
  validateChildren(type, children);
  if (type === 'heading') return parseHeading(node, children);
  if (type === 'list') return parseList(node, children);
  if (type === 'listItem') return parseListItem(node, children);
  keys(node, ['type', 'children', 'align', 'indent']);
  return { type, children, ...parseLayout(node) };
}

function parseTableNode(
  node: Record<string, unknown>,
  children: PublicRichTextNode[],
  inTable: boolean,
): PublicRichTextNode {
  if (inTable) return invalid();
  keys(node, ['type', 'children']);
  if (
    children.length === 0 ||
    children.length > MAX_TABLE_ROWS ||
    children.some((child) => child.type !== 'tableRow')
  )
    return invalid();
  return { type: 'table', children };
}

function parseTableRowNode(
  node: Record<string, unknown>,
  children: PublicRichTextNode[],
): PublicRichTextNode {
  keys(node, ['type', 'children']);
  if (
    children.length === 0 ||
    children.length > MAX_TABLE_COLS ||
    children.some((child) => child.type !== 'tableCell')
  )
    return invalid();
  return { type: 'tableRow', children };
}

function parseTableSpan(value: unknown, max: number): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 2 || value > max)
    return invalid();
  return value;
}

function parseTableCellNode(
  node: Record<string, unknown>,
  children: PublicRichTextNode[],
): PublicRichTextNode {
  keys(node, ['type', 'children', 'header', 'colSpan', 'rowSpan']);
  if (children.length === 0 || children.some((child) => TABLE_CELL_DISALLOWED.has(child.type)))
    return invalid();
  if (node.header !== undefined && node.header !== true) return invalid();
  const colSpan = parseTableSpan(node.colSpan, MAX_TABLE_COLS);
  const rowSpan = parseTableSpan(node.rowSpan, MAX_TABLE_ROWS);
  return {
    type: 'tableCell',
    children,
    ...(node.header === true ? { header: true } : {}),
    ...(colSpan === undefined ? {} : { colSpan }),
    ...(rowSpan === undefined ? {} : { rowSpan }),
  };
}

function parseHeading(
  node: Record<string, unknown>,
  children: PublicRichTextNode[],
): PublicRichTextNode {
  keys(node, ['type', 'children', 'level', 'align', 'indent']);
  const layout = parseLayout(node);
  if (node.level === undefined) return { type: 'heading', children, ...layout };
  const level = ([1, 2, 3, 4, 5, 6] as const).find((value) => value === node.level);
  if (level === undefined) return invalid();
  return { type: 'heading', children, level, ...layout };
}

function parseList(
  node: Record<string, unknown>,
  children: PublicRichTextNode[],
): PublicRichTextNode {
  keys(node, ['type', 'children', 'kind', 'start', 'align', 'indent']);
  const kind =
    node.kind === undefined ? undefined : choice(node.kind, ['bullet', 'number', 'check']);
  const { start } = node;
  if (
    start !== undefined &&
    (kind !== 'number' ||
      typeof start !== 'number' ||
      !Number.isInteger(start) ||
      start < 1 ||
      start > 2147483647)
  )
    return invalid();
  return {
    type: 'list',
    children,
    ...(kind === undefined ? {} : { kind }),
    ...(start === undefined ? {} : { start }),
    ...parseLayout(node),
  };
}

function parseListItem(
  node: Record<string, unknown>,
  children: PublicRichTextNode[],
): PublicRichTextNode {
  keys(node, ['type', 'children', 'checked', 'align', 'indent']);
  if (node.checked !== undefined && typeof node.checked !== 'boolean') return invalid();
  return {
    type: 'listItem',
    children,
    ...(node.checked === undefined ? {} : { checked: node.checked }),
    ...parseLayout(node),
  };
}

function parseMediaNode(
  node: Record<string, unknown>,
  bindings: ParseBindings,
): PublicRichTextNode {
  keys(node, ['type', 'collection', 'id', 'width', 'align']);
  if (typeof node.collection !== 'string' || !isContentId(node.id)) return invalid();
  const asset = bindings.media.get(node.id);
  if (!asset) return invalid();
  const { width } = node;
  if (
    width !== undefined &&
    (typeof width !== 'number' || !Number.isInteger(width) || width < 10 || width > 100)
  )
    return invalid();
  const align =
    node.align === undefined ? undefined : choice<RichTextMediaAlign>(node.align, MEDIA_ALIGNMENTS);
  return {
    type: 'media',
    collection: node.collection,
    id: node.id,
    asset,
    ...(width === undefined ? {} : { width }),
    ...(align === undefined ? {} : { align }),
  };
}

function reference(node: Record<string, unknown>, bindings: ParseBindings): PublicRichTextNode {
  if (node.type === 'media') return parseMediaNode(node, bindings);
  keys(node, ['type', 'collection', 'id']);
  if (typeof node.collection !== 'string' || !isContentId(node.id)) return invalid();
  const target = bindings.relations.get(`${node.collection}:${node.id}`);
  return {
    type: 'relationship',
    collection: node.collection,
    id: node.id,
    target: target ? { title: target.title, url: safeUrl(target.url) } : null,
  };
}

function validateChildren(type: string, children: PublicRichTextNode[]) {
  if (children.some((child) => child.type === 'tableRow' || child.type === 'tableCell')) invalid();
  if (type === 'list' && children.some((child) => child.type !== 'listItem')) invalid();
  if (type !== 'list' && children.some((child) => child.type === 'listItem')) invalid();
  if (
    (type === 'paragraph' || type === 'heading') &&
    children.some((child) => !['text', 'link', 'relationship'].includes(child.type))
  )
    invalid();
  if (
    type === 'quote' &&
    children.some((child) => !['text', 'link', 'relationship', 'paragraph'].includes(child.type))
  )
    invalid();
}

function parseFormat(value: unknown): RichTextFormat[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 7) return invalid();
  const formats = value.map((item) =>
    choice<RichTextFormat>(item, [
      'bold',
      'italic',
      'underline',
      'strikethrough',
      'subscript',
      'superscript',
      'code',
    ]),
  );
  if (
    new Set(formats).size !== formats.length ||
    (formats.includes('subscript') && formats.includes('superscript'))
  )
    return invalid();
  return formats;
}

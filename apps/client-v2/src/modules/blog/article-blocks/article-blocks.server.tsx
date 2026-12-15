import 'server-only';

import type { ReactNode } from 'react';
import type { PublicRichTextExtension } from '../../../components/content';
import type {
  ArticleBlock,
  ArticleBlockContext,
  ArticleBlockDefinition,
  ArticleBlockSlots,
  ArticleBlockType,
  BlogBody,
  RegisteredArticleBlock,
} from './article-block-contract';
import { modelPriceBlock, renderModelPriceEntries } from './model-price-block.server';

interface Registration<Type extends ArticleBlockType> {
  version: string;
  parse: (payload: unknown) => RegisteredArticleBlock<Type> | { type: 'invalid' };
  render: (body: BlogBody, context: ArticleBlockContext) => ArticleBlockSlots;
}

function register<Type extends ArticleBlockType>(
  type: Type,
  definition: ArticleBlockDefinition<Type>,
): Registration<Type> {
  function matches(block: ArticleBlock): block is ArticleBlock & RegisteredArticleBlock<Type> {
    return block.type === type;
  }

  return {
    version: definition.version,
    parse(input) {
      const payload = definition.parse(input);
      return payload === null ? { type: 'invalid' } : { type, payload };
    },
    render(body, context) {
      const blocks = body.children.flatMap((node, index) =>
        node.type === 'extension' && matches(node.block)
          ? [{ index, payload: node.block.payload }]
          : [],
      );
      return blocks.length > 0 ? definition.render(blocks, context) : {};
    },
  };
}

const registry: { [Type in ArticleBlockType]: Registration<Type> } = {
  'article-block-model-price': register('article-block-model-price', modelPriceBlock),
};

function registeredType(type: string): type is ArticleBlockType {
  return Object.hasOwn(registry, type);
}

export function parseArticleBlock(
  node: Readonly<Record<string, unknown>>,
): PublicRichTextExtension<ArticleBlock> | undefined {
  const block = readArticleBlock(node);
  return block ? { type: 'extension', block } : undefined;
}

function readArticleBlock(node: Readonly<Record<string, unknown>>): ArticleBlock | undefined {
  const { type, version, payload } = node;
  if (typeof type !== 'string' || !type.startsWith('article-block-')) return undefined;
  if (
    !/^article-block-[a-z0-9]+(?:-[a-z0-9]+)*$/.test(type) ||
    typeof version !== 'string' ||
    !Object.hasOwn(node, 'payload') ||
    Object.keys(node).length !== 3
  )
    return { type: 'invalid' };
  if (!registeredType(type) || registry[type].version !== version) return { type: 'unsupported' };
  return registry[type].parse(payload);
}

function renderPreviewWarnings(body: BlogBody, context: ArticleBlockContext) {
  const slots: Record<number, ReactNode> = {};
  if (!context.preview) return slots;
  body.children.forEach((node, index) => {
    if (node.type !== 'extension') return;
    const { type } = node.block;
    if (type !== 'invalid' && type !== 'unsupported') return;
    slots[index] = (
      <p className="my-6 rounded-lg border border-border bg-muted px-4 py-2 text-sm text-muted-foreground">
        {type === 'invalid'
          ? context.copy.articleBlockInvalid
          : context.copy.articleBlockUnsupported}
      </p>
    );
  });
  return slots;
}

export function renderArticleBlocks(
  body: BlogBody,
  context: ArticleBlockContext,
): ArticleBlockSlots {
  const slots = renderPreviewWarnings(body, context);
  for (const registration of Object.values(registry)) {
    Object.assign(slots, registration.render(body, context));
  }
  return slots;
}

export function renderArticleContent(
  body: BlogBody,
  context: ArticleBlockContext,
): { articleBlocks: ArticleBlockSlots; sidebarCard?: ReactNode } {
  const slots = renderPreviewWarnings(body, context);
  const priceBlocks = body.children.flatMap((node, index) =>
    node.type === 'extension' && node.block.type === 'article-block-model-price'
      ? [{ index, payload: node.block.payload }]
      : [],
  );
  if (priceBlocks.length === 0) return { articleBlocks: slots };
  const rendered = renderModelPriceEntries(priceBlocks, context);
  Object.assign(slots, rendered.slots);
  return { articleBlocks: slots, sidebarCard: rendered.sidebarCard };
}

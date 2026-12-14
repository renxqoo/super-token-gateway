import type { ReactNode } from 'react';
import type { PublicRichText, PublicRichTextExtension } from '../../../components/content';
import type { BlogMessages } from '../messages';

export interface ArticleBlockPayloads {
  'article-block-model-price': { modelIds: readonly string[] };
}

export type ArticleBlockType = keyof ArticleBlockPayloads;

export interface RegisteredArticleBlock<Type extends ArticleBlockType> {
  type: Type;
  payload: ArticleBlockPayloads[Type];
}

export type ArticleBlock =
  | { [Type in ArticleBlockType]: RegisteredArticleBlock<Type> }[ArticleBlockType]
  | { type: 'unsupported' | 'invalid' };

export type BlogBody = PublicRichText<PublicRichTextExtension<ArticleBlock>>;
export type ArticleBlockSlots = Readonly<Record<number, ReactNode>>;

export interface ArticleBlockContext {
  locale: string;
  formattingLocale: string;
  copy: BlogMessages;
  preview: boolean;
}

export interface ArticleBlockDefinition<Type extends ArticleBlockType> {
  version: string;
  parse: (payload: unknown) => ArticleBlockPayloads[Type] | null;
  render: (
    blocks: readonly { index: number; payload: ArticleBlockPayloads[Type] }[],
    context: ArticleBlockContext,
  ) => ArticleBlockSlots;
}

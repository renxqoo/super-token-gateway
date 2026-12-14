export interface RichTextMedia {
  url: string;
  mimeType: string;
  alt: string;
  width: number | null;
  height: number | null;
}

export interface RichTextRelation {
  title: string;
  url: string;
}

export type RichTextAlign = 'left' | 'center' | 'right' | 'justify';

export type RichTextMediaAlign = 'left' | 'center' | 'right';

export type CodeBlockTheme =
  | 'github-light'
  | 'github-dark'
  | 'one-dark'
  | 'dracula'
  | 'tokyo-night'
  | 'nord'
  | 'monokai'
  | 'solarized-light';

interface BlockLayout {
  align?: RichTextAlign;
  indent?: number;
}

interface ElementNode<Type extends string> {
  type: Type;
  children: PublicRichTextNode[];
}

export type RichTextFormat =
  | 'bold'
  | 'italic'
  | 'underline'
  | 'strikethrough'
  | 'subscript'
  | 'superscript'
  | 'code';

export interface RichTextLinkReference {
  collection: string;
  id: string;
  target: RichTextRelation | null;
}

export type PublicRichTextLinkNode =
  | (ElementNode<'link'> & { url: string; presentation?: 'button' })
  | (ElementNode<'link'> & { reference: RichTextLinkReference });

export type PublicRichTextNode =
  | { type: 'text'; text: string; format?: RichTextFormat[] }
  | { type: 'horizontalRule' }
  | { type: 'codeBlock'; code: string; language?: string; theme?: CodeBlockTheme }
  | (ElementNode<'paragraph'> & BlockLayout)
  | (ElementNode<'quote'> & BlockLayout)
  | (ElementNode<'heading'> & BlockLayout & { level?: 1 | 2 | 3 | 4 | 5 | 6 })
  | (ElementNode<'list'> & BlockLayout & { kind?: 'bullet' | 'number' | 'check'; start?: number })
  | (ElementNode<'listItem'> & BlockLayout & { checked?: boolean })
  | ElementNode<'table'>
  | ElementNode<'tableRow'>
  | (ElementNode<'tableCell'> & { header?: true; colSpan?: number; rowSpan?: number })
  | PublicRichTextLinkNode
  | { type: 'relationship'; collection: string; id: string; target: RichTextRelation | null }
  | {
      type: 'media';
      collection: string;
      id: string;
      asset: RichTextMedia;
      width?: number;
      align?: RichTextMediaAlign;
    };

export interface PublicRichTextExtension<Block = unknown> {
  type: 'extension';
  block: Block;
}

export interface PublicRichText<Extension extends PublicRichTextExtension = never> {
  version: 1;
  children: (PublicRichTextNode | Extension)[];
}

import type { PublicRichText, PublicRichTextNode } from '../../../components/content';

function hasContent(node: PublicRichTextNode): boolean {
  if (node.type === 'text') return node.text.trim().length > 0;
  if (node.type === 'codeBlock') return node.code.trim().length > 0;
  if (node.type === 'relationship') return Boolean(node.target);
  if ('children' in node) return node.children.some(hasContent);
  return node.type === 'media';
}

export function visibleModelRichText(content: PublicRichText | null) {
  return content?.children.some(hasContent) ? content : null;
}

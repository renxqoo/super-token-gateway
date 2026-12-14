import type {
  PublicRichText,
  PublicRichTextExtension,
  PublicRichTextNode,
} from './public-rich-text';

function collectNodeText(node: PublicRichTextNode, parts: string[]) {
  if (node.type === 'text') {
    parts.push(node.text);
    return;
  }
  if (node.type === 'codeBlock') {
    parts.push(node.code);
    return;
  }
  if (node.type === 'relationship') {
    if (node.target?.title) parts.push(node.target.title);
    return;
  }
  if (node.type === 'media' || node.type === 'horizontalRule') return;
  for (const child of node.children) collectNodeText(child, parts);
  if (
    node.type === 'paragraph' ||
    node.type === 'heading' ||
    node.type === 'quote' ||
    node.type === 'listItem' ||
    node.type === 'tableRow'
  )
    parts.push(' ');
}

export function richTextToPlainText(content: PublicRichText<PublicRichTextExtension>) {
  const parts: string[] = [];
  for (const node of content.children) {
    if (node.type !== 'extension') collectNodeText(node, parts);
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}

export function countRichTextWords(content: PublicRichText<PublicRichTextExtension>) {
  const plain = richTextToPlainText(content);
  if (!plain) return 0;
  const cjk = plain.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0;
  const latin = plain
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length > 0).length;
  return cjk + latin;
}

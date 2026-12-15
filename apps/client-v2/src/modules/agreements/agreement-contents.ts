import type { PublicRichText } from '../../components/content';
import type { PublicRichTextNode } from '../../components/content';

function readableText(node: PublicRichTextNode): string {
  if (node.type === 'text') return node.text;
  return 'children' in node ? node.children.map(readableText).join('') : '';
}
export function agreementContents(content: PublicRichText) {
  const headings: { id: string; title: string; level: number }[] = [];
  const headingIds: Record<string, string> = {};
  function visit(node: PublicRichTextNode, path: string) {
    if (node.type === 'heading') {
      const id = `section-${headings.length + 1}`;
      headingIds[path] = id;
      headings.push({ id, title: readableText(node), level: node.level ?? 2 });
    }
    if ('children' in node)
      node.children.forEach((child, index) => visit(child, `${path}.${index}`));
  }
  content.children.forEach((node, index) => visit(node, String(index)));
  return { headings, headingIds };
}

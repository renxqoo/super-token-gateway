import type { PublicRichTextNode } from '../../components/content';
import type { BlogBody } from './article-blocks/article-block-contract';
import type { BlogHeading, BlogToc } from './blog-contract';

function readableText(node: PublicRichTextNode): string {
  if (node.type === 'text') return node.text;
  if (node.type === 'relationship') return node.target?.title ?? '';
  return 'children' in node ? node.children.map(readableText).join('') : '';
}

export function extractBlogToc(content: BlogBody): BlogToc {
  const headings: BlogHeading[] = [];
  const headingIds: Record<string, string> = {};
  function visit(node: PublicRichTextNode, path: string) {
    if (node.type === 'heading') {
      const level = node.level ?? 2;
      if (level === 2 || level === 3) {
        const title = readableText(node).trim();
        if (title) {
          const id = `section-${headings.length + 1}`;
          headingIds[path] = id;
          headings.push({ id, title, level });
        }
      }
    }
    if ('children' in node)
      node.children.forEach((child, index) => visit(child, `${path}.${index}`));
  }
  content.children.forEach((node, index) => {
    if (node.type !== 'extension') visit(node, String(index));
  });
  return { headings, headingIds };
}

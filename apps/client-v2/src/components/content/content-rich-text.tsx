import type { CSSProperties, ReactNode } from 'react';
import { Fragment } from 'react';
import { cn } from '../../lib/cn';
import { renderDefaultCodeBlock, renderDefaultMedia } from './content-rich-text-defaults';
import { renderRichTextTable } from './content-rich-text-table';
import type {
  CodeBlockTheme,
  PublicRichText,
  PublicRichTextExtension,
  PublicRichTextNode,
  RichTextAlign,
  RichTextFormat,
  RichTextMedia,
  RichTextMediaAlign,
} from './public-rich-text';

type LinkRenderer = (props: { href: string; className: string; children: ReactNode }) => ReactNode;
type ButtonRenderer = (props: { href: string; children: ReactNode }) => ReactNode;
type CodeBlockRenderer = (props: {
  code: string;
  language?: string;
  theme?: CodeBlockTheme;
}) => ReactNode;
type MediaRenderer = (props: {
  id: string;
  asset: RichTextMedia;
  width?: number;
  align?: RichTextMediaAlign;
}) => ReactNode;

export interface ContentRichTextProps<Extension extends PublicRichTextExtension = never> {
  content: PublicRichText<Extension>;
  headingIds?: Readonly<Record<string, string>>;
  variant?: 'default' | 'editorial';
  renderLink?: LinkRenderer;
  renderButton?: ButtonRenderer;
  renderCodeBlock?: CodeBlockRenderer;
  renderMedia?: MediaRenderer;
  renderExtension?: (block: Extension['block'], index: number) => ReactNode;
}

interface RenderingOptions {
  headingIds: Readonly<Record<string, string>>;
  editorial: boolean;
  renderLink?: LinkRenderer;
  renderButton?: ButtonRenderer;
  renderCodeBlock?: CodeBlockRenderer;
  renderMedia?: MediaRenderer;
}

const ALIGN_CLASS: Record<RichTextAlign, string> = {
  left: 'text-left',
  center: 'text-center',
  right: 'text-right',
  justify: 'text-justify',
};

function blockStyle(indent?: number): CSSProperties | undefined {
  return indent && indent > 0 ? { paddingInlineStart: `${indent * 1.5}rem` } : undefined;
}

function headingClass(level: 1 | 2 | 3 | 4 | 5 | 6, editorial: boolean) {
  if (!editorial) return 'scroll-mt-28 mt-7 mb-3 text-xl font-semibold tracking-tight first:mt-0';
  if (level <= 2)
    return 'scroll-mt-28 mt-11 mb-3 font-heading text-2xl font-bold tracking-[-0.02em] text-foreground first:mt-0 sm:text-[28px] sm:leading-[1.2]';
  if (level === 3)
    return 'scroll-mt-28 mt-8 mb-2.5 font-heading text-lg font-bold tracking-[-0.015em] text-foreground first:mt-0 sm:text-xl';
  return 'scroll-mt-28 mt-6 mb-2 font-heading text-base font-bold tracking-tight text-foreground first:mt-0';
}

function renderLinkHref(
  input: { href: string; children: ReactNode; path: string },
  options: RenderingOptions,
) {
  const props = {
    href: input.href,
    className: options.editorial
      ? 'text-brand-secondary underline decoration-brand-secondary/35 underline-offset-4 transition-colors hover:decoration-brand-secondary focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring'
      : 'text-primary underline decoration-primary/40 underline-offset-4 transition-colors hover:decoration-primary focus-visible:rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
    children: input.children,
  };
  return (
    <Fragment key={input.path}>
      {options.renderLink ? options.renderLink(props) : <a {...props} />}
    </Fragment>
  );
}

function renderButtonLink(
  input: { href: string; children: ReactNode; path: string },
  options: RenderingOptions,
) {
  if (options.renderButton)
    return (
      <Fragment key={input.path}>
        {options.renderButton({ href: input.href, children: input.children })}
      </Fragment>
    );
  return (
    <a
      key={input.path}
      href={input.href}
      className="inline-flex min-h-10 items-center justify-center rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground no-underline transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {input.children}
    </a>
  );
}

function paragraphSpacing(buttonOnly: boolean, editorial: boolean) {
  if (buttonOnly) return 'my-5';
  return editorial ? 'my-4 min-h-[1.5em]' : 'my-3 min-h-[1.5em]';
}

function renderBlockNode(
  node: Extract<
    PublicRichTextNode,
    { type: 'heading' | 'quote' | 'paragraph' | 'list' | 'listItem' }
  >,
  input: { path: string; children: ReactNode },
  options: RenderingOptions,
): ReactNode {
  const { path, children } = input;
  const align = node.align ? ALIGN_CLASS[node.align] : undefined;
  const style = blockStyle(node.indent);
  if (node.type === 'heading') {
    const level = node.level === 1 ? 2 : (node.level ?? 2);
    const Heading: 'h2' | 'h3' | 'h4' | 'h5' | 'h6' = `h${level}`;
    return (
      <Heading
        id={options.headingIds[path]}
        key={path}
        style={style}
        className={cn(headingClass(level, options.editorial), align)}
      >
        {children}
      </Heading>
    );
  }
  if (node.type === 'quote')
    return (
      <blockquote
        key={path}
        style={style}
        className={cn(
          'my-7 rounded-2xl bg-[#F4F8FA] p-5 text-sm leading-relaxed text-on-surface-variant dark:bg-surface-low [&>p:first-child]:mt-0 [&>p:last-child]:mb-0',
          align,
        )}
      >
        {children}
      </blockquote>
    );
  if (node.type === 'paragraph') {
    const [first] = node.children;
    const buttonOnly =
      node.children.length === 1 &&
      first?.type === 'link' &&
      'url' in first &&
      first.presentation === 'button';
    return (
      <p
        key={path}
        style={style}
        className={cn(paragraphSpacing(buttonOnly, options.editorial), align)}
      >
        {children}
      </p>
    );
  }
  if (node.type === 'list')
    return renderListNode(node, { path, children, align, style, editorial: options.editorial });
  return renderListItemNode(node, { path, children, align, style });
}

function renderListNode(
  node: Extract<PublicRichTextNode, { type: 'list' }>,
  input: {
    path: string;
    children: ReactNode;
    align?: string;
    style?: CSSProperties;
    editorial: boolean;
  },
) {
  const { path, children, align, style, editorial } = input;
  const spacing = editorial ? 'my-4 space-y-1.5' : 'my-3';
  if (node.kind === 'number')
    return (
      <ol
        key={path}
        start={node.start}
        style={style}
        className={cn('list-decimal ps-6', spacing, align)}
      >
        {children}
      </ol>
    );
  if (node.kind === 'check')
    return (
      <ul key={path} style={style} className={cn('my-4 list-none space-y-2 ps-1', align)}>
        {children}
      </ul>
    );
  return (
    <ul key={path} style={style} className={cn('list-disc ps-6', spacing, align)}>
      {children}
    </ul>
  );
}

function renderListItemNode(
  node: Extract<PublicRichTextNode, { type: 'listItem' }>,
  input: { path: string; children: ReactNode; align?: string; style?: CSSProperties },
) {
  const { path, children, align, style } = input;
  if (node.checked !== undefined)
    return (
      <li key={path} style={style} className={cn('flex items-start gap-2.5', align)}>
        <input
          type="checkbox"
          checked={node.checked}
          disabled
          readOnly
          aria-hidden="true"
          className="mt-1.5 size-4 shrink-0 accent-primary"
        />
        <span className={cn(node.checked && 'text-muted-foreground line-through')}>{children}</span>
      </li>
    );
  return (
    <li key={path} style={style} className={cn('my-1', align)}>
      {children}
    </li>
  );
}

function renderRelationshipNode(
  node: Extract<PublicRichTextNode, { type: 'relationship' }>,
  path: string,
  options: RenderingOptions,
) {
  if (!node.target) return null;
  if (options.editorial)
    return renderLinkHref({ href: node.target.url, children: node.target.title, path }, options);
  return (
    <a
      key={path}
      href={node.target.url}
      className="underline underline-offset-4 focus-visible:outline-2"
    >
      {node.target.title}
    </a>
  );
}

function renderLinkNode(
  node: Extract<PublicRichTextNode, { type: 'link' }>,
  input: { path: string; children: ReactNode },
  options: RenderingOptions,
) {
  const { path, children } = input;
  if ('reference' in node)
    return node.reference.target ? (
      renderLinkHref({ href: node.reference.target.url, children, path }, options)
    ) : (
      <span key={path}>{children}</span>
    );
  if (node.presentation === 'button')
    return renderButtonLink({ href: node.url, children, path }, options);
  return renderLinkHref({ href: node.url, children, path }, options);
}

function renderNode(node: PublicRichTextNode, path: string, options: RenderingOptions): ReactNode {
  if (node.type === 'text') return <span key={path}>{formattedText(node, options.editorial)}</span>;
  if (node.type === 'horizontalRule')
    return <hr key={path} className="my-8 border-0 border-t border-border/80" />;
  if (node.type === 'codeBlock')
    return options.renderCodeBlock ? (
      <Fragment key={path}>
        {options.renderCodeBlock({
          code: node.code,
          language: node.language,
          theme: node.theme,
        })}
      </Fragment>
    ) : (
      renderDefaultCodeBlock(node, path)
    );
  if (node.type === 'relationship') return renderRelationshipNode(node, path, options);
  if (node.type === 'media')
    return options.renderMedia ? (
      <Fragment key={path}>
        {options.renderMedia({
          id: node.id,
          asset: node.asset,
          width: node.width,
          align: node.align,
        })}
      </Fragment>
    ) : (
      renderDefaultMedia(node, path)
    );
  if (node.type === 'table')
    return renderRichTextTable(node, path, (child, childPath) =>
      renderNode(child, childPath, options),
    );
  if (node.type === 'tableRow' || node.type === 'tableCell') return null;
  const children = node.children.map((child, index) =>
    renderNode(child, `${path}.${index}`, options),
  );
  if (node.type === 'link') return renderLinkNode(node, { path, children }, options);
  return renderBlockNode(node, { path, children }, options);
}

export function ContentRichText<Extension extends PublicRichTextExtension>({
  content,
  headingIds = {},
  variant = 'default',
  renderLink,
  renderButton,
  renderCodeBlock,
  renderMedia,
  renderExtension,
}: ContentRichTextProps<Extension>) {
  const editorial = variant === 'editorial';
  const options: RenderingOptions = {
    headingIds,
    editorial,
    renderLink,
    renderButton,
    renderCodeBlock,
    renderMedia,
  };
  return (
    <div
      className={cn(
        'whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-foreground',
        editorial
          ? 'text-[16px] leading-[1.75] text-on-surface-variant [&_strong]:font-semibold [&_strong]:text-foreground'
          : 'text-sm leading-7',
      )}
    >
      {content.children.map((node, index) =>
        node.type === 'extension' ? (
          <Fragment key={index}>{renderExtension?.(node.block, index)}</Fragment>
        ) : (
          renderNode(node, String(index), options)
        ),
      )}
    </div>
  );
}

function formattedText(
  node: { text: string; format?: RichTextFormat[] },
  editorial: boolean,
): ReactNode {
  let text: ReactNode = node.text;
  const formats = [
    ['code', 'code'],
    ['superscript', 'sup'],
    ['subscript', 'sub'],
    ['strikethrough', 'del'],
    ['underline', 'u'],
    ['italic', 'em'],
    ['bold', 'strong'],
  ] as const;
  for (const [format, Tag] of formats) {
    if (!node.format?.includes(format)) continue;
    if (Tag === 'code' && editorial) {
      text = (
        <code className="font-mono-tabular rounded bg-surface-low px-1.5 py-0.5 text-[14px] text-foreground">
          {text}
        </code>
      );
    } else {
      text = <Tag>{text}</Tag>;
    }
  }
  return text;
}

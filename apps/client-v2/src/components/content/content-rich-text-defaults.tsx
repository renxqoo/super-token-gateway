import type { CSSProperties, ReactNode } from 'react';
import { cn } from '../../lib/cn';
import { HighlightedCode, codeBlockThemePalette } from './code-block-theme';
import type { PublicRichTextNode, RichTextMediaAlign } from './public-rich-text';

export function mediaAlignClass(align?: RichTextMediaAlign) {
  if (align === 'left') return 'me-auto';
  if (align === 'right') return 'ms-auto';
  return 'mx-auto';
}

export function renderDefaultCodeBlock(
  node: Extract<PublicRichTextNode, { type: 'codeBlock' }>,
  path: string,
) {
  const palette = codeBlockThemePalette(node.theme);
  const style: CSSProperties | undefined = palette
    ? {
        backgroundColor: palette.bg,
        color: palette.fg,
        borderColor: palette.border,
        colorScheme: palette.mode,
      }
    : undefined;
  const headerStyle: CSSProperties | undefined = palette
    ? { backgroundColor: palette.headerBg, color: palette.headerFg, borderColor: palette.border }
    : undefined;
  return (
    <div
      key={path}
      dir="ltr"
      data-code-theme={node.theme ?? 'default'}
      style={style}
      className={cn(
        'my-6 overflow-hidden rounded-xl border text-left',
        !palette && 'border-border bg-card/90 text-foreground',
      )}
    >
      {node.language ? (
        <div
          style={headerStyle}
          className={cn(
            'border-b px-4 py-2 font-mono text-xs uppercase tracking-wider',
            !palette && 'border-border/70 text-muted-foreground',
          )}
        >
          {node.language}
        </div>
      ) : null}
      <pre className="overflow-x-auto p-4 font-mono text-xs leading-6">
        <code>
          <HighlightedCode code={node.code} language={node.language} theme={node.theme} />
        </code>
      </pre>
    </div>
  );
}

export function renderDefaultMedia(
  node: Extract<PublicRichTextNode, { type: 'media' }>,
  path: string,
): ReactNode {
  const { asset, width, align } = node;
  const style: CSSProperties | undefined = width === undefined ? undefined : { width: `${width}%` };
  const layout = width !== undefined || align !== undefined ? mediaAlignClass(align) : undefined;
  if (asset.mimeType === 'application/pdf')
    return (
      <a key={path} href={asset.url} className="my-6 block underline underline-offset-4">
        {asset.alt || 'PDF'}
      </a>
    );
  if (asset.mimeType.startsWith('image/'))
    return (
      <img
        key={path}
        src={asset.url}
        alt={asset.alt}
        width={asset.width ?? undefined}
        height={asset.height ?? undefined}
        loading="lazy"
        decoding="async"
        style={style}
        className={cn('my-4 block max-w-full rounded-lg', layout)}
      />
    );
  if (asset.mimeType.startsWith('video/'))
    return (
      <video
        key={path}
        src={asset.url}
        controls
        preload="metadata"
        aria-label={asset.alt}
        style={style}
        className={cn('my-4 block max-w-full rounded-lg', layout)}
      />
    );
  return (
    <audio
      key={path}
      src={asset.url}
      controls
      preload="metadata"
      aria-label={asset.alt}
      style={style}
      className={cn('my-4 block max-w-full', layout)}
    />
  );
}

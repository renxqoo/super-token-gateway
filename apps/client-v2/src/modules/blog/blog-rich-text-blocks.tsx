'use client';

import { ArrowUpRight, Maximize2 } from 'lucide-react';
import { useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import {
  ContentRichText,
  type PublicRichTextNode,
  type RichTextMedia,
  type RichTextMediaAlign,
} from '../../components/content';
import { buttonVariants } from '../../components/ui/button-variants';
import { MediaLightbox } from '../../components/ui/media-lightbox';
import type { MediaPreviewItem } from '../../components/ui/media-preview-types';
import { cn } from '../../lib/cn';
import { useFormattingLocale, useLocaleSwitch, useTranslations } from '../../lib/i18n';
import Link from 'next/link';
import { localizedPath } from '../../lib/localized-path';
import type { ArticleBlockSlots, BlogBody } from './article-blocks/article-block-contract';
import { BlogCodeBlock } from './blog-code-block';

function collectInlineImages(content: BlogBody): MediaPreviewItem[] {
  const items: MediaPreviewItem[] = [];
  const seen = new Set<string>();
  function visit(node: PublicRichTextNode) {
    if (node.type === 'media' && node.asset.mimeType.startsWith('image/')) {
      const key = `${node.id}:${node.asset.url}`;
      if (!seen.has(key)) {
        seen.add(key);
        items.push({
          id: key,
          kind: 'image',
          src: node.asset.url,
          alt: node.asset.alt,
        });
      }
      return;
    }
    if ('children' in node) node.children.forEach(visit);
  }
  content.children.forEach((node) => {
    if (node.type !== 'extension') visit(node);
  });
  return items;
}

function BlogRichTextLink({
  href,
  locale,
  children,
  className,
  button = false,
}: {
  href: string;
  locale: string;
  children: ReactNode;
  className?: string;
  button?: boolean;
}) {
  const { locales } = useLocaleSwitch();
  const style = button
    ? cn(
        buttonVariants({ variant: 'default', size: 'default' }),
        'gap-2 rounded-full px-5 no-underline',
      )
    : className;
  if (href.startsWith('/')) {
    const [prefix] = href.slice(1).split(/[/?#]/);
    if (prefix === locale || !locales.some((entry) => entry.value === prefix)) {
      const suffix = prefix === locale ? href.slice(locale.length + 1) : href;
      const path = suffix.startsWith('/') ? suffix : `/${suffix}`;
      return (
        <Link href={localizedPath(locale, path)} className={style}>
          {children}
        </Link>
      );
    }
  }
  const external = /^https?:\/\//i.test(href);
  return (
    <a
      href={href}
      target={external ? '_blank' : undefined}
      rel={external ? 'noopener noreferrer' : undefined}
      className={style}
    >
      {children}
      {button && external ? <ArrowUpRight aria-hidden="true" className="size-4 shrink-0" /> : null}
    </a>
  );
}

function mediaAlignmentClass(align?: RichTextMediaAlign) {
  if (align === 'left') return 'me-auto';
  if (align === 'right') return 'ms-auto';
  return 'mx-auto';
}

function BlogRichTextMedia({
  asset,
  width,
  align,
  imageIndex,
  onOpenImage,
}: {
  asset: RichTextMedia;
  width?: number;
  align?: RichTextMediaAlign;
  imageIndex: number;
  onOpenImage: (index: number, trigger: HTMLButtonElement | null) => void;
}) {
  const t = useTranslations('blogPage');
  const buttonRef = useRef<HTMLButtonElement>(null);
  const figureStyle: CSSProperties | undefined =
    width === undefined ? undefined : { width: `${width}%` };
  const figureClass = cn('my-7 max-w-full', mediaAlignmentClass(align));

  if (!asset.mimeType.startsWith('image/')) {
    if (asset.mimeType === 'application/pdf')
      return (
        <a href={asset.url} className="my-7 block underline underline-offset-4">
          {asset.alt || 'PDF'}
        </a>
      );
    if (asset.mimeType.startsWith('video/'))
      return (
        <figure style={figureStyle} className={figureClass}>
          <video
            src={asset.url}
            controls
            preload="metadata"
            aria-label={asset.alt}
            className="w-full max-w-full rounded-2xl bg-black"
          />
        </figure>
      );
    return (
      <figure style={figureStyle} className={figureClass}>
        <audio
          src={asset.url}
          controls
          preload="metadata"
          aria-label={asset.alt}
          className="w-full max-w-full"
        />
      </figure>
    );
  }

  return (
    <figure style={figureStyle} className={figureClass}>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => onOpenImage(imageIndex, buttonRef.current)}
        aria-label={asset.alt ? `${t('openImagePreview')}: ${asset.alt}` : t('openImagePreview')}
        className="group relative block w-full overflow-hidden rounded-2xl bg-surface-container text-start shadow-[0_6px_20px_rgba(15,23,42,0.05)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      >
        <img
          src={asset.url}
          alt={asset.alt}
          width={asset.width ?? undefined}
          height={asset.height ?? undefined}
          loading="lazy"
          className="block h-auto w-full max-w-full transition-transform duration-500 group-hover:scale-[1.02]"
        />
        <span
          aria-hidden="true"
          className="pointer-events-none absolute end-3 top-3 grid size-9 place-items-center rounded-full bg-card/85 text-foreground opacity-0 backdrop-blur-md transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        >
          <Maximize2 className="size-4" />
        </span>
      </button>
      {asset.alt ? (
        <figcaption className="font-mono-tabular mt-2.5 text-xs text-on-surface-variant">
          {asset.alt}
        </figcaption>
      ) : null}
    </figure>
  );
}

export function BlogBodyRenderer({
  content,
  headingIds,
  locale,
  articleBlocks,
}: {
  content: BlogBody;
  headingIds: Readonly<Record<string, string>>;
  locale: string;
  articleBlocks?: ArticleBlockSlots;
}) {
  const t = useTranslations('blogPage');
  const formattingLocale = useFormattingLocale();
  const images = useMemo(() => collectInlineImages(content), [content]);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const activeTriggerRef = useRef<HTMLButtonElement | null>(null);

  function openImage(index: number, trigger: HTMLButtonElement | null) {
    activeTriggerRef.current = trigger;
    setLightboxIndex(index);
    setLightboxOpen(true);
  }

  return (
    <>
      <ContentRichText
        content={content}
        headingIds={headingIds}
        variant="editorial"
        renderExtension={(_, index) => articleBlocks?.[index]}
        renderLink={({ href, className, children }) => (
          <BlogRichTextLink href={href} locale={locale} className={className}>
            {children}
          </BlogRichTextLink>
        )}
        renderButton={({ href, children }) => (
          <BlogRichTextLink href={href} locale={locale} button>
            {children}
          </BlogRichTextLink>
        )}
        renderCodeBlock={({ code, language, theme }) => (
          <BlogCodeBlock code={code} language={language} theme={theme} />
        )}
        renderMedia={({ id, asset, width, align }) => {
          const imageIndex = images.findIndex((item) => item.id === `${id}:${asset.url}`);
          return (
            <BlogRichTextMedia
              asset={asset}
              width={width}
              align={align}
              imageIndex={imageIndex >= 0 ? imageIndex : 0}
              onOpenImage={openImage}
            />
          );
        }}
      />
      {images.length > 0 ? (
        <MediaLightbox
          items={images}
          index={lightboxIndex}
          open={lightboxOpen}
          onOpenChange={setLightboxOpen}
          onIndexChange={setLightboxIndex}
          locale={formattingLocale}
          finalFocus={() => activeTriggerRef.current ?? false}
          labels={{
            title: t('lightboxTitle'),
            close: t('lightboxClose'),
            loading: t('lightboxLoading'),
            error: t('lightboxError'),
          }}
        />
      ) : null}
    </>
  );
}

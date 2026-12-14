'use client';

import Markdown, { type Components } from 'react-markdown';
import { HighlightedCode } from '../../components/content';
import { CopyText } from './copy-text';
import { createContext, isValidElement, memo, useContext, type ReactNode } from 'react';
import remarkGfm from 'remark-gfm';

const CodeContext = createContext<{ copy?: string; studio?: boolean; highlight: boolean }>({
  highlight: true,
});

export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  copyInHeader,
  studio,
  highlight = true,
}: {
  text: string;
  copyInHeader?: boolean;
  studio?: boolean;
  highlight?: boolean;
}) {
  return (
    <div className="space-y-3 [&_a]:text-sky-300 dark:[&_a]:text-brand [&_a]:underline [&_blockquote]:border-s-2 [&_blockquote]:border-white/30 [&_blockquote]:ps-3 [&_h1]:text-xl [&_h1]:font-semibold [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:font-semibold [&_li]:ms-5 [&_ol]:list-decimal [&_p]:whitespace-pre-wrap [&_td]:border [&_td]:border-white/15 [&_td]:p-2 [&_th]:border [&_th]:border-white/15 [&_th]:p-2 [&_ul]:list-disc">
      <CodeContext value={{ copy: copyInHeader ? text : undefined, highlight, studio }}>
        <Markdown
          remarkPlugins={[remarkGfm]}
          skipHtml
          disallowedElements={['img', 'input']}
          components={components}
        >
          {text}
        </Markdown>
      </CodeContext>
    </div>
  );
});

const components: Components = {
  pre: CodeBlock,
  a: ({ href, children }) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  ),
  table: ({ children }) => (
    <div className="max-w-full overflow-x-auto">
      <table>{children}</table>
    </div>
  ),
};

function CodeBlock({ children }: { children?: ReactNode }) {
  const { copy, highlight, studio } = useContext(CodeContext);
  const { code, language } = codeInfo(children);
  const snippet = studio && highlight && typeof code === 'string' ? code : copy;
  return (
    <div
      dir="ltr"
      className={
        studio
          ? 'min-w-0 rounded-2xl bg-obsidian px-4 font-mono-tabular text-[12.5px] text-white'
          : 'min-w-0 rounded-xl bg-[#1c2021] px-4 font-mono text-xs text-[#d7dee6] dark:bg-code-subtle dark:text-code-foreground'
      }
    >
      {(language ?? snippet) && (
        <div className="flex min-h-11 items-center justify-between gap-2 border-b border-white/10 text-white/60">
          <span className="truncate">{language}</span>
          {snippet && <CopyText text={snippet} showLabel />}
        </div>
      )}
      <pre className="max-w-full overflow-x-auto py-3 leading-5 whitespace-pre">
        {highlight && typeof code === 'string' && code.length <= 16384 ? (
          <code>
            <HighlightedCode code={code} language={language} theme="github-dark" />
          </code>
        ) : (
          children
        )}
      </pre>
    </div>
  );
}

function codeInfo(children: ReactNode) {
  const props = isValidElement<{ children?: ReactNode; className?: string }>(children)
    ? children.props
    : null;
  const code = props?.children;
  const language = props?.className?.match(/(?:^|\s)language-(\S+)/)?.[1];
  return { code, language };
}

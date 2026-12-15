'use client';

import { cn } from '../../../lib/cn';

export function PublishedModelCode({
  code,
  label,
  appearance = 'default',
}: {
  code: string;
  label: string;
  appearance?: 'default' | 'subtle';
}) {
  const tokens = code.split(
    /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|\b(?:import|from|const|let|await|async|return|export|def|class|new|function|if|else|true|false|null)\b)/g,
  );
  return (
    <div
      dir="ltr"
      className={cn(
        'relative min-w-0 text-code-foreground',
        appearance === 'subtle' ? 'bg-code-subtle' : 'bg-code-surface',
      )}
    >
      <span className="sr-only">{label}</span>
      <div
        className={cn(
          'relative min-h-72 overflow-auto py-5 pe-5 ps-14 [scrollbar-width:thin] sm:py-6 sm:pe-6 sm:ps-16',
          appearance === 'subtle'
            ? 'max-h-[360px] [scrollbar-color:var(--code-scrollbar)_var(--code-subtle)]'
            : 'max-h-[480px] [scrollbar-color:var(--code-scrollbar)_var(--code-surface)]',
        )}
      >
        <ol
          aria-hidden="true"
          className="pointer-events-none absolute start-0 top-5 w-10 select-none text-end font-code text-xs leading-[1.375rem] text-code-muted sm:top-6 sm:w-12"
        >
          {code.split('\n').map((_, index) => (
            <li key={index}>{index + 1}</li>
          ))}
        </ol>
        <pre
          dir="ltr"
          className="w-max min-w-full font-code text-xs leading-[1.375rem] whitespace-pre text-code-text focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
          aria-label={label}
          tabIndex={0}
        >
          <code>
            {tokens.map((token, index) =>
              index % 2 === 0 ? (
                token
              ) : (
                <span
                  key={index}
                  className={
                    token.startsWith('"') || token.startsWith("'")
                      ? 'text-code-string'
                      : 'text-code-keyword'
                  }
                >
                  {token}
                </span>
              ),
            )}
          </code>
        </pre>
      </div>
    </div>
  );
}
